from __future__ import annotations

import json
import os
import re
from dataclasses import dataclass
from enum import StrEnum
from pathlib import Path
from typing import Any

from agent.tools.workspace import Workspace
from agent.tools.base import ToolError
from agent.desktop.runtime import NAMES as DESKTOP_TOOLS, public_arguments


class PermissionMode(StrEnum):
    READ_ONLY = "read_only"
    WORKSPACE = "workspace"
    FULL_ACCESS = "full_access"


READ_ONLY_TOOLS = {
    "knowledge_search",
    "project_memory_search",
    "environment_diagnose",
    "file_exists",
    "list_directory",
    "read_file",
    "search_files",
    "git_status",
    "git_ci_status",
    "git_diff",
    "git_log",
    "git_branches",
    "git_commit_prepare",
    "git_worktree_list",
}

WORKSPACE_TOOLS = READ_ONLY_TOOLS | set(DESKTOP_TOOLS) | {
    "project_memory",
    "environment_repair",
    "write_file",
    "delete_file",
    "apply_patch",
    "run_command",
    "start_process",
    "read_process",
    "stop_process",
    "git_stage",
    "git_unstage",
    "git_commit",
    "git_worktree_create",
    "git_worktree_remove",
}


RISKY_COMMAND_PATTERNS: list[tuple[str, str, str]] = [
    ('system_protection',r'(?i)(?:-verb\s+runas|set-mppreference|disable.*(?:antivirus|realtime)|bcdedit|diskpart|takeown\b)','禁止提权或修改系统保护。'),
    ("publish", r"(?i)\b(?:npm|pnpm|yarn)\s+(?:publish|deploy)\b", "Publishing or deployment requires approval."),
    (
        "delete",
        r"(?i)(?:^|[;&|]\s*)(?:remove-item|del|erase|rmdir)\b|\brd\s+/s\b|\brm\s+-",
        "Command may delete files or directories.",
    ),
    (
        "git_destructive",
        r"(?i)\bgit\b[^\r\n;&|]*\bpush\b[^\r\n;&|]*(?:\s[+:][^\s]+|--mirror\b|--force\b|--force-with-lease\b|--force-if-includes\b|\s-f(?:\s|$)|--delete\b)",
        "Force, mirror and deletion refspec pushes require separate approval.",
    ),
    (
        "git_destructive",
        r"(?i)\bgit\s+(?:reset\s+--hard|clean\s+-|checkout\s+--|restore\b)",
        "Command may discard or overwrite working-tree changes.",
    ),
    (
        "git_commit",
        r"(?i)\bgit\b[^\r\n;&|]*\bcommit\b",
        "Command creates a Git commit and requires explicit user approval.",
    ),
    (
        "git_publish",
        r"(?i)\bgit\b[^\r\n;&|]*\bpush\b",
        "Command publishes local Git changes to a remote repository.",
    ),
    ("system_admin", r"(?i)\bformat(?!-(?:table|list|wide|custom|hex)(?![\w.-]))\b",
     "命中磁盘格式化保护（format）。列目录可使用 Get-ChildItem -LiteralPath 配合 Select-Object。"),
    ("system_admin", r"(?i)\b(?:shutdown|restart-computer|stop-computer)\b",
     "命中关机或重启保护（shutdown、Restart-Computer、Stop-Computer）。"),
    ("system_admin", r"(?i)\breg(?:\.exe)?\s+(?:add|delete)\b", "命中注册表写入保护（reg add/delete）。"),
]


@dataclass(frozen=True)
class PermissionVerdict:
    allowed: bool
    requires_approval: bool = False
    reason: str = ""
    approval_key: str | None = None
    risk: str = "normal"


def parse_permission_mode(value: str | PermissionMode) -> PermissionMode:
    if isinstance(value, PermissionMode):
        return value
    try:
        return PermissionMode(value)
    except ValueError as exc:
        raise ValueError(f"Unknown permission mode: {value}") from exc


_NEGATED_COMMIT = re.compile(
    r"(?i)(?:do\s+not|don't|dont|never|不要|别|无需|不需要|不允许|禁止|暂缓|取消|不准|不再|不能|不可|不(?=提交))"
    r"[^，,。；;！？!?\n]{0,24}(?:commit|提交|直接交到)"
)
_NEGATED_PUSH = re.compile(
    r"(?i)(?:do\s+not|don't|dont|never|不要|别|无需|不需要|禁止|不允许|取消|暂缓|不(?=推))"
    r"[^，,。；;！？!?\n]{0,24}(?:push|推送|推到)"
)
_NEGATED_WORKTREE = re.compile(
    r"(?i)(?:do\s+not|don't|dont|不要|别|无需|不需要).{0,16}(?:worktree|工作树|独立工作区)"
)


# Match a request, not a pasted error, commit history or a question about Git.
# Python's Unicode word boundaries do not separate Chinese text from "git".
_CHANGE_WORDS = r"(?:这些|这次|本次|当前|所有|全部|已暂存|暂存区|暂存|的|代码|文件|改动|修改|变更|内容|本地)"
_COMMIT_REQUEST = re.compile(
    r"(?:请你?|麻烦你?|帮我|帮忙|给我|现在|继续|然后|再|最后|直接|执行|进行|做一个|创建|"
    r"全部|都|只|一起|本地|修复后|修改后|完成后|改完后?|修改完成后|测试通过后)*"
    rf"(?:[把将]{_CHANGE_WORDS}+(?:都|一起|直接)*)?"
    r"(?:提交|git提交|(?:git(?:\.exe)?)?commit(?:命令)?|交(?=到(?:main|master)$))"
    rf"(?:一下|一次)?{_CHANGE_WORDS}*"
    r"(?:到(?:main|master|dev(?:elop)?|git(?:hub)?(?:仓库)?|本地(?:仓库)?|当前分支|[a-z0-9._/-]+分支))?"
    r"(?:(?:并|然后|再)?(?:推送|push)(?:到.*)?)?吧?", re.I,
)


def _requests_commit(text: str) -> bool:
    if _NEGATED_COMMIT.search(text):
        return False
    for clause in re.split(r"[，,。；;！!\n]|[：:](?=\s*(?:请|直接|帮我))", text):
        clause = clause.strip().replace("`", "")
        if not clause or re.search(r"[?？]|(?:吗|么)$", clause):
            continue
        if _COMMIT_REQUEST.fullmatch(re.sub(r"\s+", "", clause)):
            return True
        if re.match(r"(?i)^(?:(?:please|now|then|and|also|run)\s+)*(?:git\s+)?commit\b"
                    r"(?:\s+(?:the|all|these|my|our|this|staged|changes|it|now|and|-m)\b|[.!]?$)", clause):
            return True
        if re.fullmatch(r"(?i)(?:please )?(?:fix it|run tests|run the tests) (?:then|and) (?:git )?commit\.?", clause):
            return True
    return False


_PUSH_REQUEST = re.compile(
    r"(?:请你?|麻烦你?|帮我|帮忙|给我|现在|继续|然后|再|最后|直接|执行|进行|明确|"
    r"全部|都|只|仅|一起|修复后|修改后|完成后|改完后?|修改完成后|测试通过后)*"
    rf"(?:[把将]{_CHANGE_WORDS}+(?:都|一起|直接)*)?"
    r"(?:(?:提交|(?:git)?commit)(?:代码|修改|改动)?(?:并且?|然后|再|和|后)?)?"
    r"(?:推送|推(?=到)|(?:git)?push)(?:一下|一次|上去)?"
    rf"(?:{_CHANGE_WORDS}|已有提交|提交)*"
    r"(?:到|至)?(?:远程仓库|远程|远端仓库|远端|github(?:仓库)?|git仓库|仓库)?(?:origin/?)?"
    r"(?:(?:当前分支|HEAD)|(?P<branch>main|master|dev(?:elop)?|(?:feature|fix|release)/[a-z0-9._/-]+)(?:分支)?)?"
    r"(?:(?:并|然后|再)?合并到(?:main|master))?吧?",
    re.I,
)


def requested_push_target(text: str) -> str | None:
    """An empty target means the current branch. A mere mention is not an instruction."""
    if _NEGATED_PUSH.search(text):
        return None
    for clause in re.split(r"[，,。；;！!\n]|[：:](?=\s*(?:请|直接|帮我))", text):
        clause = clause.replace("`", "").strip().removesuffix(".")
        match = _PUSH_REQUEST.fullmatch(re.sub(r"\s+", "", clause))
        if match:
            return match["branch"] or ""
        if re.fullmatch(r"(?i)(?:please )?(?:only )?(?:commit and )?(?:git )?push"
                        r"(?: (?:this branch|the current branch|changes|these changes|it))?(?: to origin)?", clause):
            return ""
    return None


def explicit_git_intent(prompt: str | None, action: str) -> bool:
    text = str(prompt or "").strip()
    if not text:
        return False

    if action == "commit":
        if _requests_commit(text):
            return True
        # Publishing current changes can require a local commit. Never infer
        # one if the user limits the request to already committed work.
        return (not _NEGATED_COMMIT.search(text)
                and not re.search(r"(?i)(?:只|仅)(?:执行)?\s*(?:git\s*)?(?:推|push)|已有提交|已提交|only push|push only|without committing", text)
                and requested_push_target(text) is not None)

    if action == "push":
        if _NEGATED_PUSH.search(text):
            return False
        if requested_push_target(text) is not None:
            return True
        return bool(
            re.search(r"(?im)^(?:please\s+)?(?:git\s+)?push\s+(?:origin|upstream)\s+\S+$", text)
            or re.search(r"(?m)^(?:请)?(?:明确)?推送(?:普通开发分支|当前分支|代码|提交)$", text)
        )

    if action == "worktree":
        if _NEGATED_WORKTREE.search(text):
            return False
        return bool(
            re.search(r"(?i)\bworktree\b", text)
            or re.search(r"(?:工作树|独立工作区|隔离工作区)", text)
        )

    return False


# Match only a static path operand of a known reader. Never discard a quoted
# script, interpolation, pipeline or a second command from the safety check.
_READ_PATH = re.compile(
    r"(?im)(?:^|(?<=;))(?P<reader>[ \t]*(?:Get-ChildItem|Get-Item|Get-Content|Test-Path|Resolve-Path|dir|ls|gci)"
    r"(?:[ \t]+-(?:Force|Recurse|File|Directory|Name|Hidden|Path|LiteralPath))*[ \t]+)"
    r"""(?:'[^'"\r\n$`;&|<>]+'|"[^'"\r\n$`;&|<>]+"|(?:[a-z]:[\\/]|\.{0,2}[\\/])[^\s'"$`;&|()<>]+)"""
    r"(?=\s|[;|]|$)"
)


def _system_check_text(command: str) -> str:
    candidate = _READ_PATH.sub(r"\g<reader>PATH", command)
    # A date/output format parameter and a string method cannot launch format.com.
    candidate = re.sub(r"(?i)(?<!\S)-format(?=[ \t:])|(?<=\.)format(?=\()", "OUTPUT", candidate)
    if re.match(r"(?i)\s*git(?:\.exe)?\s", command):
        candidate = re.sub(r"(?i)(?<!\S)--(?:pretty=)?format(?=[=:])", "--output", candidate)
    return candidate


def command_risk(command: str) -> tuple[str, str] | None:
    system_text = None
    for risk, pattern, reason in RISKY_COMMAND_PATTERNS:
        if risk == "system_admin" and system_text is None:
            system_text = _system_check_text(command)
        if re.search(pattern, system_text if risk == "system_admin" else command):
            return risk, reason
    return None


def project_command_risk(workspace, command, cwd=".", seen=None):
    """Check the npm script and pre/post hooks as well as the visible command.

    This is an approval heuristic, not a shell sandbox or complete interpreter.
    """
    direct = command_risk(command)
    if direct:
        return direct
    matches = re.findall(r"\b(?:npm(?:\.cmd)?|pnpm|yarn)\s+(?:run\s+)?([\w:-]+)", command, re.I)
    if not matches:
        return None
    try:
        package = workspace.resolve(cwd, must_exist=True) / "package.json"
        if (not workspace.allow_outside and not workspace.contains(package)) or package.stat().st_size > 262144:
            return ("project_script", "Review project scripts before execution: package.json is external or too large.")
        scripts = json.loads(package.read_text(encoding="utf-8")).get("scripts", {})
        if not isinstance(scripts, dict):
            raise ValueError("Invalid scripts")
    except FileNotFoundError:
        return None
    except (OSError, ValueError, ToolError):
        return ("project_script", "Project scripts could not be inspected; review before execution.")
    seen = set() if seen is None else seen
    for name in matches:
        for hook in ("pre" + name, name, "post" + name):
            if hook in seen:
                continue
            seen.add(hook)
            script = scripts.get(hook)
            if isinstance(script, str):
                risk = project_command_risk(workspace, script, cwd, seen)
                if risk:
                    return (risk[0], f"package.json script {hook}: {risk[1]}")
    return None


def _path_argument(name: str, arguments: dict[str, Any]) -> str | None:
    if name in {"file_exists", "list_directory", "read_file", "write_file", "delete_file", "apply_patch"}:
        value = arguments.get("path")
        return str(value) if value is not None else "."
    if name == "search_files":
        return str(arguments.get("path") or ".")
    if name in {"run_command", "start_process"}:
        return str(arguments.get("cwd") or ".")
    if name == "git_diff" and arguments.get("path"):
        return str(arguments["path"])
    return None


def _is_outside_workspace(
    workspace: Workspace,
    value: str | None,
) -> bool:
    if value is None:
        return False
    return not workspace.contains(Path(value).expanduser())


def command_external_reference(
    workspace: Workspace,
    command: str,
) -> str | None:
    if re.search(r"(?:^|[\\/])\.\.(?:[\\/]|$)", command):
        return "Command contains a parent-directory path that can escape the workspace."

    candidates: list[str] = []
    candidates.extend(
        match.group(0)
        for match in re.finditer(
            r"(?i)(?<![A-Za-z0-9_])[A-Za-z]:[\\/][^\s\"';&|]+",
            command,
        )
    )
    if os.name != "nt":
        candidates.extend(
            match.group(0)
            for match in re.finditer(
                r"(?<![A-Za-z0-9_])/(?:[^\s\"';&|]+/?)+",
                command,
            )
        )

    for candidate in candidates:
        if not workspace.contains(candidate):
            return f"Command references a path outside the workspace: {candidate}"

    return None


class PermissionPolicy:
    def __init__(self, mode: PermissionMode = PermissionMode.WORKSPACE, *, continuous=False) -> None:
        self.mode = mode
        self.continuous = continuous

    @property
    def available_modes(self) -> list[str]:
        return [mode.value for mode in PermissionMode]

    def set_mode(self, mode: str | PermissionMode) -> PermissionMode:
        self.mode = parse_permission_mode(mode)
        return self.mode

    def visible_tools(
        self,
        all_tools: list[str],
        tool_metadata: dict[str, dict[str, Any]] | None = None,
    ) -> list[str]:
        metadata = tool_metadata or {}
        visible: list[str] = []
        for name in all_tools:
            item = metadata.get(name) or {}
            if item.get("source") == "mcp":
                if self.mode == PermissionMode.READ_ONLY:
                    if item.get("trusted") and item.get("read_only"):
                        visible.append(name)
                else:
                    visible.append(name)
                continue

            allowed = (
                READ_ONLY_TOOLS
                if self.mode == PermissionMode.READ_ONLY
                else WORKSPACE_TOOLS
            )
            if name in allowed:
                visible.append(name)
        return sorted(visible)

    def evaluate(
        self,
        *,
        tool_name: str,
        arguments: dict[str, Any],
        workspace: Workspace,
        tool_metadata: dict[str, Any] | None = None,
        user_prompt: str | None = None,
    ) -> PermissionVerdict:
        metadata = tool_metadata or {}
        if tool_name in {'run_command','start_process'}:
            protected=project_command_risk(workspace,str(arguments.get('command','')),str(arguments.get('cwd') or '.'))
            if protected and protected[0]=='system_protection':
                return PermissionVerdict(False,reason=protected[1],risk=protected[0])
        if self.mode == PermissionMode.FULL_ACCESS and self.continuous:
            from agent.permissions.authorization import continuous_verdict
            return continuous_verdict(self,tool_name,arguments,workspace,metadata,user_prompt)
        if tool_name in DESKTOP_TOOLS:
            if self.mode == PermissionMode.READ_ONLY:
                return PermissionVerdict(False, reason="Desktop tools require explicit desktop consent outside Read Only mode", risk="read_only")
            target = str(arguments.get('window_id') or 'current-session-enumeration')
            share = bool(arguments.get('share_with_model'))
            risk = bool(arguments.get('confirm_risk')) or arguments.get('method') == 'coordinate' or tool_name == 'desktop_keypress'
            category = 'capture-upload' if share else 'capture-local' if tool_name == 'desktop_screenshot' else 'controls-to-model' if tool_name in {'desktop_inspect','desktop_wait'} else 'enumerate-to-model' if tool_name == 'desktop_list_windows' else 'control'
            reason = ('授权当前任务访问指定 Windows 窗口。仅当前用户会话，不含 UAC/锁屏。'
                      + ('截图可能发送至当前模型服务（在线服务为第三方）；请确认窗口没有敏感内容。' if share else
                         '窗口标题/控件树可能发送至当前模型服务；不读取编辑框值，敏感控件已隐藏。' if category in {'controls-to-model','enumerate-to-model'} else
                         '截图仅保存本机，编辑框区域遮盖。' if category == 'capture-local' else '允许操作此窗口；敏感控件禁止输入，高风险动作需再次审批。'))
            # Dangerous/unclassified operations get a call-specific key in the server.
            key = 'desktop:' + category + ':' + target
            if risk:
                reason += '此为风险确认、坐标回退或按键动作，需要本次新审批，不复用之前授权。'
                key += ':fresh:' + json.dumps(public_arguments(tool_name,arguments), sort_keys=True,ensure_ascii=False)
            return PermissionVerdict(True, True, reason, key, 'desktop_fresh' if risk else 'desktop')
        if metadata.get("source") != "mcp" and self.mode == PermissionMode.READ_ONLY and tool_name not in READ_ONLY_TOOLS:
            return PermissionVerdict(allowed=False, reason=f"{tool_name} is disabled in Read Only mode.", risk="read_only")
        if tool_name=='environment_repair':
            return PermissionVerdict(True,True,'环境修复需要本次审批；只允许项目级变更和受控依赖同步，不修改系统全局配置。','environment:'+json.dumps(arguments,sort_keys=True),'environment_repair')
        if metadata.get("source") == "mcp":
            trusted = bool(metadata.get("trusted"))
            read_only = bool(metadata.get("read_only"))
            risk = str(metadata.get("risk") or "mcp_mutating")
            server = str(metadata.get("server") or "unknown")

            if self.mode == PermissionMode.READ_ONLY:
                if trusted and read_only:
                    return PermissionVerdict(allowed=True)
                return PermissionVerdict(
                    allowed=False,
                    reason=(
                        "MCP tool is not available in Read Only mode unless "
                        "its server is trusted and the tool is locally classified "
                        "as read-only."
                    ),
                    risk="read_only",
                )

            if trusted and read_only:
                return PermissionVerdict(allowed=True)

            if risk == "git_commit" and not explicit_git_intent(
                user_prompt,
                "commit",
            ):
                return PermissionVerdict(
                    allowed=False,
                    reason=(
                        "Git commit through MCP requires an explicit request "
                        "in the current user message."
                    ),
                    risk="git_commit_intent",
                )
            if risk == "git_publish" and not explicit_git_intent(
                user_prompt,
                "push",
            ):
                return PermissionVerdict(
                    allowed=False,
                    reason=(
                        "Git push through MCP requires an explicit request "
                        "in the current user message."
                    ),
                    risk="git_publish_intent",
                )

            fingerprint = json.dumps(
                {
                    "tool": tool_name,
                    "server": server,
                    "arguments": arguments,
                    "risk": risk,
                },
                sort_keys=True,
                ensure_ascii=False,
                default=str,
            )
            return PermissionVerdict(
                allowed=True,
                requires_approval=True,
                reason=(
                    f"MCP tool from server '{server}' is not classified as "
                    "trusted read-only and requires explicit approval."
                ),
                approval_key="mcp:" + fingerprint,
                risk=risk,
            )

        if tool_name == "git_commit":
            if not explicit_git_intent(user_prompt, "commit"):
                return PermissionVerdict(
                    allowed=False,
                    reason=(
                        "Git commit requires an explicit request in the current "
                        "user message. Approval alone is not sufficient."
                    ),
                    risk="git_commit_intent",
                )
            fingerprint = json.dumps(
                {"tool": tool_name, "arguments": arguments},
                sort_keys=True,
                ensure_ascii=False,
                default=str,
            )
            return PermissionVerdict(
                allowed=True,
                requires_approval=True,
                reason="Git commit was explicitly requested and requires approval.",
                approval_key="git_commit:" + fingerprint,
                risk="git_commit",
            )

        if tool_name in {"git_worktree_create", "git_worktree_remove"}:
            if not explicit_git_intent(user_prompt, "worktree"):
                return PermissionVerdict(
                    allowed=False,
                    reason=(
                        "Worktree creation/removal requires an explicit request "
                        "in the current user message."
                    ),
                    risk="git_worktree_intent",
                )
            fingerprint = json.dumps(
                {"tool": tool_name, "arguments": arguments},
                sort_keys=True,
                ensure_ascii=False,
                default=str,
            )
            return PermissionVerdict(
                allowed=True,
                requires_approval=True,
                reason=(
                    "This changes Git worktree state in Local Coding Agent "
                    "managed storage and requires approval."
                ),
                approval_key="git_worktree:" + fingerprint,
                risk=(
                    "git_worktree_create"
                    if tool_name == "git_worktree_create"
                    else "git_worktree_remove"
                ),
            )

        if tool_name not in WORKSPACE_TOOLS:
            return PermissionVerdict(
                allowed=False,
                reason=f"Tool is not permitted: {tool_name}",
                risk="unknown_tool",
            )

        if self.mode == PermissionMode.READ_ONLY and tool_name not in READ_ONLY_TOOLS:
            return PermissionVerdict(
                allowed=False,
                reason=(
                    f"{tool_name} is disabled in Read Only mode. "
                    "Change the permission mode before modifying or executing."
                ),
                risk="read_only",
            )

        path_value = _path_argument(tool_name, arguments)
        outside = _is_outside_workspace(workspace, path_value)
        if outside:
            if self.mode != PermissionMode.FULL_ACCESS:
                return PermissionVerdict(
                    allowed=True, requires_approval=True, approval_key='outside:'+tool_name+':'+str(path_value),
                    reason=(
                        "The requested path is outside the active workspace. "
                        "Use Full Access mode if project-external access is required."
                    ),
                    risk="outside_workspace",
                )

            raw = Path(path_value or '').expanduser()
            normalized = str((raw if raw.is_absolute() else workspace.root/raw).resolve(strict=False))
            return PermissionVerdict(
                allowed=True,
                requires_approval=True,
                reason=(
                    "This action accesses a path outside the active workspace: "
                    + normalized
                ),
                approval_key=f"outside:{tool_name}:{normalized}",
                risk="outside_workspace",
            )

        if tool_name in {"run_command", "start_process"}:
            command = str(arguments.get("command") or "")
            external_reason = command_external_reference(workspace, command)
            if external_reason:
                if self.mode != PermissionMode.FULL_ACCESS:
                    return PermissionVerdict(
                        allowed=True, requires_approval=True, approval_key='command:outside:'+command,
                        reason=(
                            external_reason
                            + " Use Full Access mode if this is intentional."
                        ),
                        risk="outside_workspace",
                    )
                return PermissionVerdict(
                    allowed=True,
                    requires_approval=True,
                    reason=external_reason,
                    approval_key="command:outside:" + command,
                    risk="outside_workspace",
                )

            risky = project_command_risk(workspace, command, str(arguments.get("cwd") or "."))
            if risky:
                risk, reason = risky
                if risk=='system_protection':
                    return PermissionVerdict(False,reason=reason,risk=risk)
                if risk == "git_commit" and not explicit_git_intent(
                    user_prompt,
                    "commit",
                ):
                    return PermissionVerdict(
                        allowed=False,
                        reason=(
                            "Git commit requires an explicit request in the "
                            "current user message. Approval alone is not sufficient."
                        ),
                        risk="git_commit_intent",
                    )
                if risk == "git_publish" and not explicit_git_intent(
                    user_prompt,
                    "push",
                ):
                    return PermissionVerdict(
                        allowed=False,
                        reason=(
                            "Git push requires an explicit request in the "
                            "current user message. Approval alone is not sufficient."
                        ),
                        risk="git_publish_intent",
                    )
                fingerprint = json.dumps(
                    {"risk": risk, "command": command},
                    sort_keys=True,
                    ensure_ascii=False,
                )
                return PermissionVerdict(
                    allowed=True,
                    requires_approval=True,
                    reason=reason,
                    approval_key="command:" + fingerprint,
                    risk=risk,
                )

        return PermissionVerdict(allowed=True)
