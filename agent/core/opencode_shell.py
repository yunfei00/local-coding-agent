"""Execute only the exact, once-approved jobs admitted by the desktop shell broker."""
import asyncio
from dataclasses import dataclass
import os
from pathlib import Path
import re
from tempfile import TemporaryDirectory
from time import monotonic
from uuid import uuid4

from agent.core.diagnostics import redact_text
from agent.permissions.authorization import continuous_verdict
from agent.permissions.policy import explicit_git_intent, project_command_risk
from agent.tools.base import ToolError
from agent.tools.processes import ProcessManager
from agent.tools.workspace import Workspace


# Only a standalone commit with an optional literal message qualifies. Git
# options, shell expansion and additional commands retain the standard gate.
PLAIN_GIT_COMMIT = re.compile(
    r"""[ \t]*git(?:\.exe)?[ \t]+commit(?:[ \t]+(?:-m[ \t]+|--message(?:[ \t]+|=))"""
    r"""(?:[\w.-]+|'[^'\r\n`$;&|<>%\\!]*'|"[^"\r\n`$;&|<>%\\!]*"))?[ \t]*""",
    re.IGNORECASE,
)


def shell_policy_error(risk):
    reasons = {
        "git_commit_intent": ("GIT_COMMIT_INTENT", "当前指令未明确允许本地 Git 提交。要提交请发送“请提交已暂存的改动，不要推送”。完全访问下可直接执行单独的 git commit -m 命令。"),
        "git_publish_intent": ("GIT_PUBLISH_INTENT", "向远程推送前，需要你在当前任务中明确授权。"),
        "system_admin": ("SYSTEM", "这条命令被识别为会修改或关闭操作系统。"),
        "system_protection": ("SYSTEM", "这条命令被识别为提权或修改系统保护。"),
        "credential_access": ("CREDENTIAL", "这条命令可能读取受保护的凭据。"),
        "credential_transport": ("CREDENTIAL", "这条命令可能通过工具参数传递凭据。"),
        "read_only": ("READ_ONLY", "当前工程或任务处于只读权限。"),
    }
    suffix, message = reasons.get(risk, ("DENIED", "这条命令未获当前工作区权限允许。"))
    return ToolError("SHELL_POLICY_" + suffix, message)


@dataclass
class ShellJob:
    owner: object
    thread: str
    project: str
    identity: tuple[str, str, str, str]
    task_id: str | None
    revision: int
    root: Path
    cwd: Path
    command: str
    seconds: int
    proxy: dict[str, str]
    deadline: float
    execution: asyncio.Task | None = None
    consumed: bool = False
    cancelling: bool = False
    uncertain: bool = False


class OpenCodeShell:
    def __init__(self, service):
        self.service = service
        self.jobs: dict[str, ShellJob] = {}

    @property
    def authorizations(self):
        return self.service.server.authorizations

    def verify_permission(self, project, task_id, revision=None):
        current = self.authorizations.load()["revision"]
        if (revision is not None and revision != current
                or self.authorizations.effective(project, task_id).mode.value == "read_only"):
            raise ValueError("Shell permission changed or does not allow execution")
        return current

    async def prepare(self, owner, thread, project, payload):
        from agent.core.opencode_tasks import managed_workspace

        identity = tuple(payload.get(key) for key in ("turn", "session", "message", "call"))
        if any(not isinstance(value, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,160}", value)
               for value in identity):
            raise ValueError("Invalid Shell operation identity")
        if len(self.jobs) >= 128 or any(job.owner is owner and job.identity == identity for job in self.jobs.values()):
            raise ValueError("Duplicate Shell operation or per-turn limit reached")
        command, workdir, timeout = (payload.get(key) for key in ("command", "cwd", "seconds"))
        if (not isinstance(command, str) or not command.strip() or len(command) > 8000 or "\0" in command
                or not isinstance(workdir, str) or not workdir or len(workdir) > 2048 or "\0" in workdir
                or type(timeout) is not int or not 1 <= timeout <= 86400):
            raise ValueError("Invalid Shell command, working directory or timeout")
        task_id = payload.get("task_id")
        if task_id:
            task = self.service.runtime.get(task_id)
            if task["thread_id"] != thread or task.get("engine") != "opencode":
                raise ValueError("Shell task is not owned by this conversation")
            project_view = await managed_workspace(self.service, task, project)
        else:
            project_view = project
        budget = task["config"]["budget"] if task_id else self.service.settings()["budget"]
        timeout = min(timeout, budget["task_seconds"])
        root = project_view.workspace.root
        workspace = Workspace(root)
        cwd = workspace.resolve(workdir, must_exist=True)
        if not cwd.is_dir():
            raise ValueError("Shell working directory must be inside the project and exist")
        goal = payload.get("goal", "")
        if not isinstance(goal, str) or len(goal) > 48000:
            raise ValueError("Invalid Shell authorization context")
        risk = project_command_risk(workspace, command, str(cwd))
        action = {"git_commit": "commit", "git_publish": "push"}.get(risk[0]) if risk else None
        if risk:
            if action and not explicit_git_intent(goal, action):
                raise shell_policy_error(risk[0] + "_intent")
            if risk[0] in {"system_protection", "system_admin", "credential_access"}:
                raise shell_policy_error(risk[0])
        policy = self.authorizations.effective(project.id, task_id)
        arguments = {"command": command, "cwd": str(cwd)}
        verdict = policy.evaluate(tool_name="run_command", arguments=arguments, workspace=workspace, user_prompt=goal)
        protection = continuous_verdict(policy, "run_command", arguments, workspace, {}, goal)
        for decision in (verdict, protection):
            if not decision.allowed:
                raise shell_policy_error(decision.risk)
        proxy = payload.get("proxy") or {}
        if not isinstance(proxy, dict) or any(
            key not in {"HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"}
            or not isinstance(value, str) or len(value) > 4000 or "\0" in value
            for key, value in proxy.items()
        ):
            raise ValueError("Invalid scoped Shell proxy")
        revision = self.verify_permission(project.id, task_id)
        plain_commit_allowed = (
            policy.continuous and risk is not None and risk[0] == "git_commit"
            and bool(PLAIN_GIT_COMMIT.fullmatch(command))
            and not verdict.requires_approval and not protection.requires_approval
        )
        receipt = uuid4().hex
        self.jobs[receipt] = ShellJob(owner, thread, project.id, identity, task_id, revision,
                                      root, cwd, command, timeout, dict(proxy), monotonic() + 300)
        return {"receipt": receipt, "command": command, "cwd": str(cwd), "seconds": timeout,
                "git_intent": action,
                "requires_approval": (not policy.continuous or (risk is not None and not plain_commit_allowed)
                                      or verdict.requires_approval or protection.requires_approval)}

    def lookup(self, owner, thread, project, turn, receipt):
        job = self.jobs.get(receipt) if isinstance(receipt, str) else None
        if not job or job.owner is not owner or job.thread != thread or job.project != project or job.identity[0] != turn:
            raise ValueError("Unknown or out-of-scope Shell approval")
        return job

    async def execute(self, owner, thread, project, turn, receipt):
        job = self.lookup(owner, thread, project, turn, receipt)
        if job.consumed or monotonic() > job.deadline:
            raise ValueError("Shell approval was consumed or expired")
        self.verify_permission(project, job.task_id, job.revision)
        if job.task_id:
            task = self.service.runtime.get(job.task_id)
            if (task["thread_id"] != thread or task.get("engine") != "opencode"
                    or Path(task["workspace"]).resolve(strict=True) != job.root):
                raise ValueError("Shell task workspace changed after approval")
        workspace = Workspace(job.root)
        if workspace.root != job.root or workspace.resolve(job.cwd, must_exist=True) != job.cwd:
            raise ValueError("Shell working directory changed after approval")
        job.consumed = True
        mode = self.authorizations.effective(project, job.task_id).mode.value
        self.authorizations.audit(project, job.task_id, "opencode_shell", mode, "admitted", "bound_invocation")
        keys = {"PATH", "PATHEXT", "SYSTEMROOT", "SYSTEMDRIVE", "WINDIR", "COMSPEC",
                "USERPROFILE", "HOME", "APPDATA", "LOCALAPPDATA", "TMPDIR", "TEMP", "TMP",
                "PROGRAMFILES", "PROGRAMFILES(X86)", "PROGRAMDATA", "LANG", "LC_ALL", "VIRTUAL_ENV"}
        env = {key: value for key, value in os.environ.items() if key.upper() in keys}
        env.update(job.proxy)
        env.update(PYTHONUTF8="1", PYTHONUNBUFFERED="1")

        async def run():
            with TemporaryDirectory(prefix="lca-opencode-shell-") as logs:
                manager = ProcessManager(workspace, logs, persist_output=False)
                try:
                    launch = asyncio.create_task(manager.launch(
                        {"command": job.command, "cwd": str(job.cwd), "timeout_seconds": job.seconds},
                        owner=receipt, owned_environment=env))
                    try:
                        session = await asyncio.shield(launch)
                        await asyncio.shield(session.task)
                    except asyncio.CancelledError:
                        # Do not cancel CreateProcess before the suspended child belongs
                        # to its Job. Wait for ownership, then stop the exact session.
                        session = await launch
                        await manager.stop(session.id, owner=receipt)
                        raise
                    result = session.result()
                    if session.state in {"timed_out", "output_error"}:
                        raise ValueError("Shell command timed out or output could not be collected")
                    secrets = self.service.server._exact_secrets()
                    return {"stdout": redact_text(result.stdout[-40000:], exact_secrets=secrets, max_chars=40000),
                            "stderr": redact_text(result.stderr[-40000:], exact_secrets=secrets, max_chars=40000),
                            "exitCode": result.exit_code}
                except ToolError as error:
                    if error.code in {"PROCESS_CLEANUP_FAILED", "PROCESS_ISOLATION_FAILED"}:
                        job.uncertain = True
                    raise ValueError(f"Shell: {error.code}") from error
                finally:
                    try:
                        await manager.close()
                    except Exception:
                        job.uncertain = True
                        raise

        job.execution = asyncio.create_task(run())
        try:
            return await job.execution
        except asyncio.CancelledError:
            if job.uncertain:
                raise ValueError("Shell process cleanup unconfirmed") from None
            return {"interrupted": True}

    async def clear(self, owner, thread=None, project=None, turn=None):
        targets = [(receipt, job) for receipt, job in self.jobs.items() if job.owner is owner and (
            thread is None or (job.thread == thread and job.project == project and job.identity[0] == turn))]
        for _, job in targets:
            job.consumed = True
            if job.execution and not job.execution.done() and not job.cancelling:
                job.cancelling = True
                job.execution.cancel()
        await asyncio.gather(*(job.execution for _, job in targets if job.execution), return_exceptions=True)
        if any(job.uncertain for _, job in targets):
            raise ValueError("Shell process cleanup unconfirmed")
        for receipt, _ in targets:
            self.jobs.pop(receipt, None)

    async def cancel(self, owner, thread, project, turn, receipt):
        job = self.lookup(owner, thread, project, turn, receipt)
        job.consumed = True
        if job.execution and not job.execution.done():
            if not job.cancelling:
                job.cancelling = True
                job.execution.cancel()
            await asyncio.gather(job.execution, return_exceptions=True)
        if job.uncertain:
            raise ValueError("Shell process cleanup unconfirmed")
