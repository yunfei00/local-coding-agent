"""Exercise production data-service admission and real independent worktree verification."""
import asyncio
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from uuid import uuid4
from unittest.mock import patch

from aiohttp import web
from aiohttp.test_utils import TestClient, TestServer

from agent.server.main import AgentServer
from test_agent_reliability import FakeWebSocket
from test_m4_diagnostics import CONNECTION, PROFILE


ROOT = Path(__file__).resolve().parent.parent


class OpenCodeDataServiceTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        environment = {key:value for key,value in os.environ.items() if not key.startswith("GIT_CONFIG_")}
        env = patch.dict(os.environ, {**environment, "LCA_DATA_DIR": str(root / "data")}, clear=True)
        env.start()
        self.addCleanup(env.stop)
        self.repo = root / "project"
        self.repo.mkdir()
        (self.repo / "value.py").write_text("value = 1\n", encoding="utf-8")
        (self.repo / "test_value.py").write_text(
            "import unittest\nfrom value import value\n"
            "class ProjectTest(unittest.TestCase):\n"
            "    def test_value(self):\n        self.assertEqual(value, 2)\n", encoding="utf-8",
        )
        for args in (["init", "-q", "-b", "main"], ["add", "."],
                     ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "commit", "-qm", "Fixture"]):
            result = subprocess.run(["git", *args], cwd=self.repo, capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
        self.server = AgentServer("fixture", data_service=True)
        self.addCleanup(self.server.close)
        self.addAsyncCleanup(self.server.close_async)
        self.project, self.thread, _ = self.server.projects.open(str(self.repo), active_model="fixture")
        self.ws = FakeWebSocket()
        self.server.permissions.set_mode("workspace")
        self.request_approval = self.server.approvals.request

        async def approve(*_args, **_kwargs):
            return "allow_once"
        self.server.approvals.request = approve

    async def request(self, kind, **payload):
        await self.server.handle_message(self.ws, {
            "type":kind, "request_id":"fixture", "thread_id":self.thread.id, "payload":payload,
        }, set())
        return self.ws.messages[-1]

    async def test_desktop_protocol_blocks_old_agent_execution(self):
        for operation in ("turn.start", "turn.append", "task.start", "task.resume", "task.continue", "task.append"):
            result = await self.request(operation, prompt="fixture")
            self.assertEqual(result["payload"]["code"], "OPENCODE_REQUIRED")
        self.assertFalse(self.server.active_turns)
        result = await self.request("turn.record_external", role="assistant", content="OpenCode result", project_id=self.project.id)
        self.assertEqual(result["type"], "turn.recorded")
        self.assertEqual(self.project.state.get_messages(self.thread.id)[-1]["content"], "OpenCode result")

    async def test_chat_transfer_persists_in_target_without_replaying_or_duplicating(self):
        folder = self.repo.parent / "other"
        folder.mkdir()
        other, _, _ = self.server.projects.open(str(folder), active_model="fixture", defer_thread=True)
        messages = [{"role": "user", "content": "先聊方案"}, {"role": "assistant", "content": "**第一步：**检查"}]
        payload = dict(project_id=self.project.id, chat_id=str(uuid4()), model="profile:fixture", messages=messages)
        result = await self.request("thread.import_chat", **payload)
        self.assertEqual(result["type"], "thread.imported", result)
        thread = result["payload"]["active_thread"]
        self.assertEqual(thread["title"], "先聊方案")
        self.assertEqual(thread["active_model"], "profile:fixture")
        stored = [messages[0], dict(messages[1], receipt={"tools": [], "source": "personal_chat"})]
        self.assertEqual(result["payload"]["messages"], stored)
        self.assertEqual(self.server.store.list_messages(thread["id"]), stored)
        self.assertEqual(self.server.projects.active.id, self.project.id)
        self.assertFalse(self.server.active_turns)
        self.assertEqual(self.project.state.get_messages(self.thread.id), [])
        retry = await self.request("thread.import_chat", **payload)
        self.assertEqual(retry["payload"]["active_thread"]["id"], thread["id"])
        self.assertEqual(len(self.project.state.list_threads()), 2)
        for invalid in (dict(project_id=other.id), dict(project_id="missing"),
                        dict(messages=messages[:1]), dict(messages=[messages[0], {"role":"tool","content":"bad"}]),
                        dict(messages=[messages[0], dict(messages[1], receipt={"tools":[]})])):
            self.assertEqual((await self.request("thread.import_chat", **(payload | invalid)))["type"], "error")
        self.assertEqual(self.server.store.list_messages(thread["id"]), stored)
        self.assertFalse(other.state.list_threads())

    async def test_chat_transfer_rolls_back_on_database_error(self):
        self.server.store.connection.execute(
            "CREATE TRIGGER reject_answer BEFORE INSERT ON messages WHEN NEW.role='assistant' "
            "BEGIN SELECT RAISE(ABORT, 'fail'); END")
        result = await self.request("thread.import_chat", project_id=self.project.id, chat_id=str(uuid4()),
                                    model="fixture", messages=[{"role":"user","content":"q"},{"role":"assistant","content":"a"}])
        self.assertEqual(result["type"], "error")
        self.assertEqual(len(self.server.store.list_threads(self.project.id)), 1)
        self.assertEqual(len(self.project.state.list_threads()), 1)
        self.assertEqual(self.server.store.connection.execute("SELECT count(*) FROM messages").fetchone()[0], 0)

    async def test_file_links_require_active_registered_project_and_matching_thread(self):
        result = await self.request("task.external.file_root", project_id=self.project.id)
        self.assertEqual(Path(result["payload"]["root"]), self.repo.resolve())
        wrong = await self.request("task.external.file_root", project_id="different")
        self.assertEqual(wrong["type"], "error")
        missing = await self.request("task.external.file_root", project_id=self.project.id, task_id="unknown")
        self.assertEqual(missing["type"], "error")

    async def prepare_shell(self, command, *, workdir=".", call="call_fixture"):
        return await self.request("task.external.shell.prepare", project_id=self.project.id,
                                  turn="turn_fixture", session="session_fixture", message="message_fixture",
                                  call=call, command=command, cwd=workdir, seconds=15, goal="Check fixture")

    async def test_shell_timeout_follows_saved_task_budget(self):
        for seconds in (300, 86400):
            result = await self.request("task.external.shell.prepare", project_id=self.project.id,
                turn="turn_fixture", session="session_fixture", message="message_fixture", call=f"call_{seconds}",
                command="Write-Output ok", cwd=".", seconds=seconds, goal="Check fixture")
            self.assertEqual(result["payload"]["seconds"], min(seconds, self.server.tasks.settings()["budget"]["task_seconds"]))

    async def test_open_code_reports_only_changes_from_the_bound_turn(self):
        (self.repo / "existing.md").write_text("already here\n", encoding="utf-8")
        scope = {"project_id": self.project.id, "turn": "turn_changes_fixture"}
        before = await self.request("task.external.changes.before", **scope)
        self.assertTrue(before["payload"]["available"], before)

        (self.repo / "value.py").write_text("value = 2\n", encoding="utf-8")
        (self.repo / "test_value.py").unlink()
        (self.repo / "新增.txt").write_text("new\n", encoding="utf-8")
        (self.repo / ".env").write_text("LOCAL_ONLY_FIXTURE=1\n", encoding="utf-8")
        unrelated = await self.request("task.external.changes.after", **{**scope, "turn": "turn_other"})
        self.assertFalse(unrelated["payload"]["available"])
        after = await self.request("task.external.changes.after", **scope)
        self.assertEqual(after["payload"], {"available": True, "total": 3, "limited": False,
            "files": [{"path": "test_value.py", "kind": "deleted"},
                      {"path": "value.py", "kind": "modified"}, {"path": "新增.txt", "kind": "added"}]})
        used = await self.request("task.external.changes.after", **scope)
        self.assertFalse(used["payload"]["available"])

    async def test_receipts_round_trip_without_arguments_or_private_files(self):
        receipt = {"tools":[{"name":"shell","status":"completed","durationMs":1201,"exitCode":0,
                             "arguments":{"command":"do-not-store"},"stdout":"do-not-store"}],
                   "file_changes":{"files":[{"path":"dist/report.pptx","kind":"added"},
                                            {"path":".env","kind":"added"}]}}
        await self.request("turn.record_external",project_id=self.project.id,role="assistant",content="done",receipt=receipt)
        self.project.state.refresh_messages(self.thread.id)
        saved = self.project.state.get_messages(self.thread.id)[-1]["receipt"]
        self.assertEqual(saved["tools"],[{"name":"shell","status":"completed","durationMs":1201,"exitCode":0}])
        self.assertEqual(saved["file_changes"]["files"],[{"path":"dist/report.pptx","kind":"added"}])

    async def test_chat_includes_office_deliverables_and_rejects_invalid_pptx(self):
        scope = {"project_id": self.project.id,"turn":"turn_deck"}
        await self.request("task.external.changes.before", **scope)
        for name in ("dist","build","release"):
            (self.repo/name).mkdir()
            (self.repo/name/"report.pptx").write_bytes(b"broken")
            (self.repo/name/"junk.js").write_text("generated")
        result = (await self.request("task.external.changes.after",**scope))["payload"]
        self.assertEqual(result["total"],3)
        self.assertFalse(result["presentation"]["ok"])

    async def test_unrelated_tests_cannot_pass_broken_or_missing_deck(self):
        response = await self.request("task.external.prepare",goal="Create report.pptx")
        task = response["payload"]["task"]
        folder = Path(task["workspace"])
        (folder/"value.py").write_text("value = 2\n")
        for attempt in range(2):
            if attempt:
                await self.request("task.external.prepare",task_id=task["id"],confirm_workspace=True)
                (folder/"report.pptx").write_bytes(b"not a presentation")
            result = (await self.request("task.external.finish",task_id=task["id"],outcome="succeeded"))["payload"]["task"]
            self.assertEqual(result["status"],"paused")
            self.assertTrue(result["verification"][0]["ok"])
            self.assertFalse(result["report"]["passed"])
            self.assertEqual(result["verification"][-1]["command"],"PPTX structure")

    async def test_verification_preferences_do_not_run_project_tests(self):
        for level in ("none","manual","basic"):
            response = await self.request("task.external.prepare",goal="edit",config={"verification_level":level})
            task = response["payload"]["task"]
            (Path(task["workspace"])/"value.py").write_text("value = 3\n")
            result = (await self.request("task.external.finish",task_id=task["id"],outcome="succeeded"))["payload"]["task"]
            if level=="basic":
                self.assertEqual(result["verification"][0]["command"],"Python / JSON syntax")
                self.assertTrue(result["report"]["passed"])
            else:
                self.assertEqual(result["status"],"paused")
                self.assertFalse(result["report"]["verified"])
                self.assertEqual(result["verification"],[])

    async def test_bom_manifest_is_discovered_and_frozen(self):
        from agent.core.verification import acceptance_snapshot, acceptance_changes, discover_commands
        manifest = self.repo/"package.json"
        manifest.write_text('{"scripts":{"test":"node test.js"}}',encoding="utf-8-sig")
        self.assertIn("npm run test",discover_commands(self.repo,[]))
        baseline = acceptance_snapshot(self.repo)
        manifest.write_text('{"scripts":{"test":"echo changed"}}',encoding="utf-8-sig")
        self.assertIn("package.json",acceptance_changes(self.repo,baseline))

    async def test_opencode_shell_executes_bound_command_in_approved_directory_once(self):
        nested = self.repo / "work space"
        nested.mkdir()
        command = ("[IO.File]::WriteAllText('proof.txt','approved')" if os.name == "nt"
                   else "printf approved > proof.txt")
        request = await self.prepare_shell(command, workdir=nested.name)
        self.assertEqual(request["type"], "task.loaded", request)
        payload = request["payload"]
        self.assertEqual(payload["command"], command)
        self.assertEqual(Path(payload["cwd"]), nested.resolve())
        scope = {"project_id": self.project.id, "turn": "turn_fixture", "receipt": payload["receipt"]}
        changed = await self.request("task.external.shell.execute", **scope, command="echo altered")
        self.assertEqual(changed["type"], "error")
        wrong_turn = await self.request("task.external.shell.execute", **{**scope, "turn":"other_turn"})
        self.assertEqual(wrong_turn["type"], "error")
        self.assertFalse((nested / "proof.txt").exists())
        result = await self.request("task.external.shell.execute", **scope)
        self.assertEqual(result["payload"].get("exitCode"), 0, result)
        self.assertEqual((nested / "proof.txt").read_text().strip(), "approved")
        self.assertFalse((self.repo / "proof.txt").exists())
        self.assertEqual((await self.request("task.external.shell.execute", **scope))["type"], "error")

    async def test_opencode_shell_denies_outside_directory_and_revoked_permission(self):
        outside = await self.prepare_shell("echo safe", workdir="..")
        self.assertEqual(outside["type"], "error", outside)
        prepared = await self.prepare_shell("echo safe")
        self.assertEqual(prepared["type"], "task.loaded", prepared)
        self.server.authorizations.configure("read_only", scope="project", target=self.project.id)
        args = {"project_id": self.project.id, "turn": "turn_fixture", "receipt": prepared["payload"]["receipt"]}
        self.assertEqual((await self.request("task.external.shell.execute", **args))["type"], "error")
        self.assertEqual((await self.prepare_shell("echo safe", call="call_read_only"))["type"], "error")

    async def test_opencode_shell_commit_requires_current_request_and_single_approval(self):
        args = {"project_id": self.project.id, "session": "session_fixture", "cwd": ".", "seconds": 15}
        command = "git commit -m fixture"
        ordinary = await self.request("task.external.shell.prepare", **args, turn="turn_first",
                                      message="message_first", call="call_status", command="git status --short", goal="检查项目")
        self.assertEqual(ordinary["type"], "task.loaded")
        resumed = await self.request("task.external.shell.prepare", **args, turn="turn_second",
                                     message="message_second", call="call_commit", command=command, goal="继续")
        self.assertEqual(resumed["payload"]["code"], "SHELL_POLICY_GIT_COMMIT_INTENT")
        self.assertNotIn(command, resumed["payload"]["message"])
        self.assertNotIn("receipt", resumed["payload"])
        authorized = await self.request("task.external.shell.prepare", **args, turn="turn_third",
                                         message="message_third", call="call_commit", command=command,
                                         goal="请提交当前改动，不要推送。")
        self.assertEqual(authorized["type"], "task.loaded", authorized)
        self.assertEqual(authorized["payload"]["command"], command)
        self.assertTrue(authorized["payload"]["requires_approval"])

    async def test_opencode_shell_full_access_executes_requested_plain_commit_without_extra_approval(self):
        self.server.authorizations.configure("full_access", scope="project", target=self.project.id, confirmed=True)
        hooks = self.repo / ".git" / "empty-fixture-hooks"
        hooks.mkdir()
        for key, value in (("user.name", "Fixture"), ("user.email", "fixture@example.test"),
                           ("commit.gpgSign", "false"), ("core.hooksPath", str(hooks))):
            subprocess.run(["git", "config", key, value], cwd=self.repo, check=True, capture_output=True)
        (self.repo / "value.py").write_text("value = 2\n", encoding="utf-8")
        subprocess.run(["git", "add", "value.py"], cwd=self.repo, check=True, capture_output=True)
        scope = {"project_id": self.project.id, "turn": "turn_full", "session": "session_fixture",
                 "message": "message_full", "cwd": ".", "seconds": 30}

        async def prepare(command, call, goal):
            return await self.request("task.external.shell.prepare", **scope, command=command, call=call, goal=goal)

        commit = 'git commit -m "save fixture"'
        self.assertEqual((await prepare(commit, "missing_intent", "继续"))["payload"]["code"],
                         "SHELL_POLICY_GIT_COMMIT_INTENT")
        for prompt in ("现在别提交", "为什么 git commit 失败了？"):
            denied = await prepare(commit, "denied", prompt)
            self.assertEqual(denied["payload"]["code"], "SHELL_POLICY_GIT_COMMIT_INTENT")
            self.assertNotIn("receipt", denied["payload"])
        self.assertEqual((await prepare("git push origin main", "no_publish", "直接提交到 main"))["payload"]["code"],
                         "SHELL_POLICY_GIT_PUBLISH_INTENT")
        for command, call, goal in (
            (commit + "; echo extra", "compound", "请提交代码"),
            ('git commit --no-verify -m "save fixture"', "extra_option", "请提交代码"),
            ("git push origin HEAD", "publish", "请推送到远程"),
        ):
            with self.subTest(call=call):
                response = await prepare(command, call, goal)
                self.assertEqual(response["type"], "task.loaded", response)
                self.assertTrue(response["payload"]["requires_approval"])
        approved = await prepare(commit, "authorized", "请提交当前改动，不要推送。")
        self.assertEqual(approved["type"], "task.loaded", approved)
        self.assertFalse(approved["payload"]["requires_approval"])
        result = await self.request("task.external.shell.execute", project_id=self.project.id,
                                    turn=scope["turn"], receipt=approved["payload"]["receipt"])
        self.assertEqual(result["payload"].get("exitCode"), 0, result)
        saved = subprocess.check_output(["git", "log", "-1", "--format=%s"], cwd=self.repo, text=True)
        self.assertEqual(saved.strip(), "save fixture")
        # A later user message can request a new commit without giving permission to push.
        (self.repo / "value.py").write_text("value = 3\n", encoding="utf-8")
        subprocess.run(["git", "add", "value.py"], cwd=self.repo, check=True, capture_output=True)
        next_commit = await prepare('git commit -m "second fixture"', "later", "直接提交到main吧")
        self.assertEqual(next_commit["payload"]["git_intent"], "commit")
        self.assertFalse(next_commit["payload"]["requires_approval"])
        args = dict(project_id=self.project.id, turn=scope["turn"], receipt=next_commit["payload"]["receipt"])
        executed = await self.request("task.external.shell.execute", **args)
        self.assertEqual(executed["payload"].get("exitCode"), 0, executed)
        self.assertEqual((await self.request("task.external.shell.execute", **args))["type"], "error")
        saved = subprocess.check_output(["git", "log", "-2", "--format=%s"], cwd=self.repo, text=True)
        self.assertEqual(saved.splitlines(), ["second fixture", "save fixture"])

    async def test_push_intent_binds_current_branch_and_configured_remote(self):
        self.server.authorizations.configure("full_access", scope="project", target=self.project.id, confirmed=True)
        def git(*args):
            return subprocess.check_output(["git", *args], cwd=self.repo, text=True).strip()

        remote = str(self.repo.parent / "local.git")
        git("init", "--bare", "-q", remote)
        git("remote", "add", "origin", remote)
        scope = {"project_id":self.project.id, "turn":"turn_push"}
        async def prepare(command, ident, goal="推送"):
            response = await self.request("task.external.shell.prepare", **scope, session="session_fixture",
                message="message_push", cwd=".", seconds=30, command=command, call=ident, goal=goal)
            self.assertEqual(response["type"], "task.loaded", response)
            return response["payload"]

        commit = await prepare('git commit -m "fixture"', "local")
        self.assertFalse(commit["requires_approval"])
        for i, command in enumerate(("git push --force origin main", "git push origin :main",
                                     "git push origin other", "git push origin main --tags",
                                     "git push origin main; echo more","git push origin HEAD:other")):
            self.assertTrue((await prepare(command, "extra_"+str(i)))["requires_approval"], command)
        self.assertTrue((await prepare("git push origin main","wrong_target","推送到 dev"))["requires_approval"])
        git("config","remote.origin.mirror","true")
        self.assertTrue((await prepare("git push origin main","mirror"))["requires_approval"])
        git("config","--unset","remote.origin.mirror")
        before = await prepare("git push origin main","changed")
        self.assertFalse(before["requires_approval"])
        git("remote","set-url","origin",str(self.repo.parent / "untrusted.git"))
        self.assertEqual((await self.request("task.external.shell.execute", **scope, receipt=before["receipt"]))["type"], "error")
        git("remote","set-url","origin",remote)
        self.assertEqual(git("--git-dir",remote,"for-each-ref","refs/heads"),"")
        allowed = await prepare("git push -u origin main","authorized")
        self.assertFalse(allowed["requires_approval"])
        result = await self.request("task.external.shell.execute", **scope, receipt=allowed["receipt"])
        self.assertEqual(result["payload"].get("exitCode"),0,result)
        self.assertEqual(git("--git-dir",remote,"rev-parse","refs/heads/main"),git("rev-parse","HEAD"))
        self.assertFalse((await prepare("git push","default"))["requires_approval"])
        self.server.authorizations.configure("workspace", scope="project", target=self.project.id)
        self.assertTrue((await prepare("git push origin main","workspace"))["requires_approval"])

    async def test_opencode_shell_cancellation_waits_for_owned_process(self):
        command = ("[IO.File]::WriteAllText('shell.pid',[string]$PID); [Threading.Thread]::Sleep(60000); "
                   "[IO.File]::WriteAllText('late.txt','unexpected')") if os.name == "nt" else (
                   "echo $$ > shell.pid; sleep 60; echo unexpected > late.txt")
        prepared = await self.prepare_shell(command)
        self.assertEqual(prepared["type"], "task.loaded", prepared)
        broker = self.server.tasks.opencode_shell
        operation = (self.ws, self.thread.id, self.project.id, "turn_fixture", prepared["payload"]["receipt"])
        running = asyncio.create_task(broker.execute(*operation))
        try:
            # Wait for the actual in-command marker within the operation's own
            # deadline. Cancellation before startup would not exercise cleanup.
            async with asyncio.timeout(prepared["payload"]["seconds"]):
                while not (self.repo / "shell.pid").is_file() or not (self.repo / "shell.pid").stat().st_size:
                    if running.done():
                        self.fail(f"Shell ended before its readiness marker: {await running}")
                    await asyncio.sleep(.05)
            pid = int((self.repo / "shell.pid").read_text())
        finally:
            await asyncio.wait_for(broker.cancel(*operation), 20)
        self.assertTrue((await running)["interrupted"])
        self.assertFalse((self.repo / "late.txt").exists())
        if os.name == "nt":
            import ctypes
            from ctypes import wintypes
            kernel = ctypes.WinDLL("kernel32", use_last_error=True)
            kernel.OpenProcess.restype = wintypes.HANDLE
            kernel.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
            kernel.CloseHandle.argtypes = [wintypes.HANDLE]
            handle = kernel.OpenProcess(0x00100000, False, pid)
            if handle:
                try:
                    self.assertEqual(kernel.WaitForSingleObject(handle, 0), 0)
                finally:
                    kernel.CloseHandle(handle)
        else:
            status = Path(f"/proc/{pid}/stat")
            self.assertTrue(not status.exists() or status.read_text().rsplit(")", 1)[1].split()[0] == "Z")

    async def test_online_reservations_enforce_turn_and_global_caps(self):
        response = await self.request("task.catalog.update", catalog={"connections": [CONNECTION], "profiles": [PROFILE]},
                                      config={"budget": {"api_calls": 1, "global_api_calls": 2}})
        self.assertEqual(response["type"], "task.loaded", response)
        payload = {"profile_id": PROFILE["model_profile_id"], "input_bytes": 100, "max_output": 64}
        first = "turn_" + "a" * 32
        self.assertTrue((await self.request("task.external.reserve", turn_id=first, **payload))["payload"]["reserved"])
        denied = await self.request("task.external.reserve", turn_id=first, **payload)
        self.assertIn("api_calls", denied["payload"]["message"])
        second = "turn_" + "b" * 32
        self.assertTrue((await self.request("task.external.reserve", turn_id=second, **payload))["payload"]["reserved"])
        denied = await self.request("task.external.reserve", turn_id="turn_" + "c" * 32, **payload)
        self.assertIn("global_api_calls", denied["payload"]["message"])
        self.assertEqual(self.server.tasks.runtime.usage()["reserved_tokens"], 840)
        self.assertFalse(self.server.tasks.runtime.usage()["actual_cost_known"])

    async def test_foreground_token_accounting_keeps_call_cost_and_explicit_off_limits(self):
        directory = self.repo.parent / "desktop-budget"
        directory.mkdir()
        os.environ["LCA_DESKTOP_DATA_DIR"] = str(directory)
        policy = directory / "agent-execution-settings.json"
        profile = {**PROFILE, "pricing": {"input_price": 1, "output_price": 1}}
        catalog = {"connections": [CONNECTION], "profiles": [profile]}
        limits = {"api_calls": 2, "global_api_calls": 10, "api_tokens": 100, "global_api_tokens": 200}
        request = {"project_id": self.project.id, "profile_id": profile["model_profile_id"],
                   "input_bytes": 20_000, "max_output": 64}

        async def configure(**changes):
            saved = await self.request("task.catalog.update", catalog=catalog, config={"budget": {**limits, **changes}})
            self.assertEqual(saved["type"], "task.loaded", saved)

        async def reserve(marker, **options):
            return await self.request("task.external.reserve", **request, turn_id="turn_"+marker*32, **options)

        await configure()
        first = await reserve("a", foreground=True)
        self.assertTrue(first["payload"]["reserved"], first)
        self.assertTrue((await reserve("a", foreground=True))["payload"]["reserved"])
        self.assertIn("api_calls", (await reserve("a", foreground=True))["payload"]["message"])
        self.assertEqual(self.server.tasks.runtime.usage()["reserved_tokens"], 40_640)
        self.assertIn("api_tokens", (await reserve("b"))["payload"]["message"])

        policy.write_text('{"mode":"custom"}', encoding="utf-8")
        denied = await reserve("c", foreground=True)
        self.assertEqual(denied["payload"]["code"], "OPENCODE_BUDGET_EXHAUSTED")
        self.assertIn("api_tokens", denied["payload"]["message"])
        policy.write_text('{"mode":"unlimited"}', encoding="utf-8")

        for field in ("api_cost", "global_api_cost", "api_tokens", "global_api_tokens"):
            with self.subTest(field=field):
                await configure(**{field: 0})
                denied = await reserve("d", foreground=True)
                self.assertEqual(denied["payload"]["code"], "OPENCODE_BUDGET_EXHAUSTED")
                self.assertIn(field, denied["payload"]["message"])
        self.assertEqual(self.server.tasks.runtime.usage()["api_calls"], 2)

    async def test_unmetered_reservation_requires_durable_scoped_approval(self):
        await self.request("task.catalog.update", catalog={"connections":[CONNECTION],"profiles":[PROFILE]},
                           config={"budget":{"api_calls":1,"global_api_calls":1}})
        directory = self.repo.parent / "desktop"
        directory.mkdir()
        os.environ["LCA_DESKTOP_DATA_DIR"] = str(directory)
        policy = directory / "agent-execution-settings.json"
        policy.write_text('{"mode":"unlimited-online"}', encoding="utf-8")
        profile = PROFILE["model_profile_id"]
        key = f"{self.project.id}:{profile}:foreground:" + "a"*64
        approvals = directory / "agent-online-execution-approvals.json"
        approvals.write_text(json.dumps([key]), encoding="utf-8")
        payload = {"project_id":self.project.id,"profile_id":profile,"input_bytes":100,"max_output":64,"turn_id":"turn_"+"a"*32}
        self.assertTrue((await self.request("task.external.reserve", **payload))["payload"]["reserved"])
        self.assertNotIn("reserved", (await self.request("task.external.reserve", unmetered=True, **payload))["payload"])
        self.assertTrue((await self.request("task.external.reserve", approval=key, **payload))["payload"]["reserved"])
        modified = {**payload, "project_id":"other"}
        self.assertNotIn("reserved", (await self.request("task.external.reserve", approval=key, **modified))["payload"])
        approvals.write_text("[]", encoding="utf-8")
        self.assertNotIn("reserved", (await self.request("task.external.reserve", approval=key, **payload))["payload"])
        self.assertEqual(self.server.tasks.runtime.usage()["reserved_tokens"], 840)

    async def test_real_socket_can_reply_to_task_workspace_approval(self):
        self.server.approvals.request = self.request_approval
        app = web.Application()
        app.router.add_get("/ws", self.server.websocket)
        async with TestClient(TestServer(app)) as client:
            async with client.ws_connect("/ws", headers={"Authorization": "Bearer fixture"}) as socket:
                async def read_until(predicate):
                    for _ in range(25):
                        event = await socket.receive_json(timeout=10)
                        if predicate(event):
                            return event
                    self.fail("Expected Task protocol event was not received")

                await socket.send_json({"type": "task.external.prepare", "request_id": "prepare", "thread_id": self.thread.id,
                                        "payload": {"goal": "Fix test", "config": {"verification_commands": ["python -m unittest discover -v"]}}})
                approval = await read_until(lambda event: event["type"] == "approval.requested" or event.get("request_id") == "prepare")
                self.assertEqual(approval["type"], "approval.requested", approval)
                await socket.send_json({"type": "approval.respond", "request_id": "reply", "thread_id": self.thread.id,
                                        "turn_id": approval["turn_id"], "payload": {"approval_id": approval["payload"]["approval_id"], "decision": "allow_once"}})
                opened = await read_until(lambda event: event.get("request_id") == "prepare")
                self.assertEqual(opened["type"], "task.loaded", opened)
                task = opened["payload"]["task"]
                workspace = Path(task["workspace"])
                self.assertTrue(workspace.is_dir())
                (workspace / "test_wait.py").write_text(
                    "import time\nimport unittest\nclass SlowTest(unittest.TestCase):\n"
                    "    def test_wait(self):\n        time.sleep(45)\n", encoding="utf-8",
                )
                await socket.send_json({"type": "task.external.finish", "request_id": "verify", "thread_id": self.thread.id,
                                        "payload": {"task_id": task["id"], "outcome": "succeeded"}})
                async with asyncio.timeout(8):
                    while task["id"] not in self.server.tasks.external_verifications:
                        await asyncio.sleep(.02)
                await socket.send_json({"type": "task.external.stop", "request_id": "stop", "thread_id": self.thread.id,
                                        "payload": {"task_id": task["id"], "pause": True}})
                stopped = await read_until(lambda event: event.get("request_id") == "stop")
                self.assertTrue(stopped["payload"]["stopping"], stopped)
                finished = await read_until(lambda event: event.get("request_id") == "verify")
                self.assertEqual(finished["payload"]["task"]["status"], "paused", finished)
                self.assertNotIn(task["id"], self.server.tasks.external_verifications)
                self.assertTrue((workspace / "test_wait.py").is_file())

    async def test_open_code_task_keeps_worktree_and_independent_verification(self):
        response = await self.request("task.external.prepare", goal="修复测试",
                                      config={"verification_commands":["python -m unittest discover -v"]})
        self.assertEqual(response["type"], "task.loaded", response.get("payload"))
        task = response["payload"]["task"]
        workspace = Path(task["workspace"])
        self.assertNotEqual(workspace, self.repo)
        self.assertEqual(task["engine"], "opencode")
        self.assertFalse(self.server.active_turns)
        failed = (await self.request("task.external.finish", task_id=task["id"], outcome="succeeded"))["payload"]["task"]
        self.assertEqual(failed["status"], "paused")
        self.assertFalse(failed["verification"][0]["ok"])
        resumed = (await self.request("task.external.prepare", task_id=task["id"], confirm_workspace=True))["payload"]["task"]
        self.assertEqual(resumed["workspace"], str(workspace))
        (workspace / "value.py").write_text("value = 2\n", encoding="utf-8")
        finished = (await self.request("task.external.finish", task_id=task["id"], outcome="succeeded"))["payload"]["task"]
        self.assertEqual(finished["status"], "awaiting_approval", finished)
        self.assertIn("value = 2", finished["report"]["diff"])
        self.assertEqual((self.repo / "value.py").read_text(encoding="utf-8"), "value = 1\n")

    async def test_verifier_cleanup_failure_never_enters_review_or_allows_resume(self):
        from agent.tools.processes import ProcessManager
        from agent.tools.base import ToolError
        task = (await self.request("task.external.prepare", goal="Fix test",
                                   config={"verification_commands":["python -m unittest discover -v"]}))["payload"]["task"]
        workspace = Path(task["workspace"])
        (workspace / "value.py").write_text("value = 2\n", encoding="utf-8")
        original = ProcessManager.close_owner
        observed = []
        async def fail_after_cleanup(manager, owner):
            await original(manager, owner)
            if owner.startswith("opencode_verify"):
                observed.append(self.server.tasks.runtime.get(task["id"])["status"])
                raise ToolError("PROCESS_CLEANUP_FAILED", "injected confirmation failure")
        with patch.object(ProcessManager, "close_owner", fail_after_cleanup):
            await self.request("task.external.finish", task_id=task["id"], outcome="succeeded")
        self.assertEqual(observed, ["verifying"])
        current = self.server.tasks.runtime.get(task["id"])
        self.assertNotEqual(current["status"], "awaiting_approval")
        self.assertEqual(current["cleanup_error"]["code"], "PROCESS_CLEANUP_FAILED")
        response = await self.request("task.external.prepare", task_id=task["id"], confirm_workspace=True)
        self.assertNotIn("task", response["payload"])

    async def test_native_cleanup_failure_blocks_verification_and_resume(self):
        task = (await self.request("task.external.prepare", goal="Fix test",
                                   config={"verification_commands":["python -m unittest discover -v"]}))["payload"]["task"]
        result = await self.request("task.external.finish", task_id=task["id"], outcome="cleanup_failed")
        current = self.server.tasks.runtime.get(task["id"])
        self.assertEqual(current["status"], "paused")
        self.assertEqual(current["cleanup_error"]["code"], "PROCESS_CLEANUP_FAILED")
        self.assertFalse(current["verification"])
        self.assertNotIn("task", (await self.request("task.external.prepare", task_id=task["id"], confirm_workspace=True))["payload"])

    async def test_partial_open_code_task_preserves_worktree_without_claiming_verification(self):
        opened = await self.request("task.external.prepare", goal="Create calculator",
                                    config={"verification_commands": ["python -m unittest discover -v"]})
        task = opened["payload"]["task"]
        workspace = Path(task["workspace"])
        artifact = workspace / "calculator.html"
        artifact.write_text("<!doctype html><title>Calculator</title>", encoding="utf-8")
        reason = "部分完成（未验收）：上游模型额度已耗尽。已保留文件。"
        paused = (await self.request("task.external.finish", task_id=task["id"], outcome="partial",
                                     interruption_reason=reason))["payload"]["task"]
        self.assertEqual(paused["status"], "paused")
        self.assertEqual(paused["reason"], reason)
        self.assertFalse(paused.get("verification"))
        before = artifact.stat().st_mtime_ns
        resumed = (await self.request("task.external.prepare", task_id=task["id"],
                                      confirm_workspace=True))["payload"]["task"]
        self.assertEqual(resumed["workspace"], str(workspace))
        self.assertEqual(artifact.stat().st_mtime_ns, before)

    @unittest.skipUnless(sys.platform == "win32", "Requires real Windows desktop APIs")
    async def test_open_code_observer_upload_requires_consent_and_receives_jpeg(self):
        import base64
        from io import BytesIO
        from PIL import Image
        from agent.llm.base import ProviderChunk
        from windows_desktop_support import require_test_desktop
        require_test_desktop()
        self.server.permissions.set_mode("full_access")
        profile = {**PROFILE, "supports_vision":True}
        await self.request("task.catalog.update",catalog={"connections":[CONNECTION],"profiles":[profile]})
        received = []
        class Observer:
            provider_name = "observer-fixture"
            supports_vision = True
            async def stream_chat(self, *, model, messages, tools=None):
                image = messages[-1]["content"][-1]["image_url"]["url"]
                with Image.open(BytesIO(base64.b64decode(image.split(",")[1]))) as decoded:
                    decoded.load()
                    received.append((model, tools, decoded.format))
                yield ProviderChunk(content='{"observations":["Settings"],"errors":[]}',done=True)

        self.server.tasks.provider_factory_override = lambda route, selected: Observer()
        consent = []
        async def approve(*args, **kwargs):
            if kwargs["arguments"].get("share_with_model"):
                consent.append(kwargs["arguments"]["upload_destination"]["model_id"])
                if len(consent) == 1:
                    return "deny"
            return "allow_once"
        self.server.approvals.request = approve
        title = "Vision " + self.repo.parent.name
        gui = {"command":'powershell.exe -NoProfile -STA -File app.ps1 -StatePath "' + str(self.repo.parent/"state.json") +
               '" -Title "' + title + '"', "window_title":title,"timeout_seconds":90,
               "steps":[{"tool":"desktop_click","arguments":{"selector":{"automation_id":"SettingsButton"}}},
                        {"tool":"desktop_wait","arguments":{"selector":{"automation_id":"StatusLabel"},
                         "state":"name","expected":"Settings ready","seconds":3}}]}
        response = await self.request("task.external.prepare", goal="Verify settings", config={
            "vision_profile_id":profile["model_profile_id"],"gui_verification":gui,"verification_commands":["git diff --check"]})
        task = response["payload"]["task"]
        (Path(task["workspace"])/"app.ps1").write_bytes((ROOT/"manual-fixtures/m3-windows-gui/app.ps1").read_bytes())
        denied = (await self.request("task.external.finish",task_id=task["id"],outcome="succeeded"))["payload"]["task"]
        self.assertEqual(denied["verification"][-1]["error_code"], "APPROVAL_DENIED",denied["verification"])
        self.assertFalse(received)
        await self.request("task.external.prepare",task_id=task["id"],confirm_workspace=True)
        done = (await self.request("task.external.finish",task_id=task["id"],outcome="succeeded"))["payload"]["task"]
        self.assertTrue(done["report"]["passed"], done["verification"])
        self.assertEqual(received, [(profile["model_id"],None,"JPEG")])
        self.assertEqual(consent,[profile["model_id"]]*2)
        self.assertEqual(done["usage"]["api_calls"],1)

    @unittest.skipUnless(sys.platform == "win32", "Requires real Windows desktop APIs")
    async def test_open_code_task_verifies_owned_real_gui_after_repair(self):
        from windows_desktop_support import require_test_desktop
        from test_m4_gui import alive

        require_test_desktop()
        self.server.permissions.set_mode("full_access")
        app = (ROOT / "manual-fixtures/m3-windows-gui/app.ps1").read_text(encoding="utf-8")
        broken = app.replace('Status.Text="Settings ready"', 'Status.Text="Settings broken"')
        self.assertNotEqual(app, broken)
        (self.repo / "app.ps1").write_text(broken, encoding="utf-8")
        (self.repo / "value.py").write_text("value = 2\n", encoding="utf-8")
        (self.repo / ".gitignore").write_text("__pycache__/\n", encoding="utf-8")
        subprocess.run(["git", "add", "."], cwd=self.repo, check=True, capture_output=True)
        subprocess.run(["git", "-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "commit", "-qm", "GUI fixture"],
                       cwd=self.repo, check=True, capture_output=True)
        state = Path(self.temp.name) / "state.json"
        title = "OpenCode fixture " + self.repo.parent.name
        gui = {"command": f'powershell.exe -NoProfile -STA -File app.ps1 -StatePath "{state}" -Title "{title}"',
               "window_title": title, "timeout_seconds": 90, "steps": [
                   {"tool": "desktop_click", "arguments": {"selector": {"automation_id": "SettingsButton"}}},
                   {"tool": "desktop_wait", "arguments": {"selector": {"automation_id": "StatusLabel"}, "state": "name",
                                                         "expected": "Settings ready", "seconds": 1}},
               ]}
        response = await self.request("task.external.prepare", goal="Fix Settings", config={"gui_verification": gui,
                                      "verification_commands": ["python -m unittest discover -v"]})
        self.assertEqual(response["type"], "task.loaded", response)
        task = response["payload"]["task"]
        failed = (await self.request("task.external.finish", task_id=task["id"], outcome="succeeded"))["payload"]["task"]
        self.assertEqual(failed["status"], "paused", failed)
        self.assertEqual(failed["report"]["gui_verification"], "FAIL", failed)
        self.assertFalse(alive(json.loads(state.read_text(encoding="utf-8-sig"))["pid"]))
        resumed = await self.request("task.external.prepare", task_id=task["id"], confirm_workspace=True)
        self.assertEqual(resumed["payload"]["task"]["workspace"], task["workspace"])
        (Path(task["workspace"]) / "app.ps1").write_text(app, encoding="utf-8")
        finished = (await self.request("task.external.finish", task_id=task["id"], outcome="succeeded"))["payload"]["task"]
        self.assertEqual(finished["status"], "awaiting_approval", finished)
        self.assertEqual(finished["report"]["gui_verification"], "PASS", finished)
        observed = json.loads(state.read_text(encoding="utf-8-sig"))
        self.assertEqual(observed["status"], "Settings ready")
        self.assertFalse(alive(observed["pid"]))
        self.assertEqual((self.repo / "app.ps1").read_text(encoding="utf-8"), broken)
