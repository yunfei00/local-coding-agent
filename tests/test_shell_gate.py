"""Decision-only tests for the existing Python shell entry; no risky commands run."""
import tempfile
import unittest
from pathlib import Path
from agent.permissions.policy import PermissionPolicy, PermissionMode, command_risk
from agent.tools.workspace import Workspace


class ShellGateTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.workspace = Workspace(folder.name)
        self.policy = PermissionPolicy(PermissionMode.FULL_ACCESS, continuous=True)

    def judge(self, command, prompt="Fix and test the project", tool="run_command"):
        return self.policy.evaluate(tool_name=tool, arguments={"command": command, "cwd": "."},
                                    workspace=self.workspace, user_prompt=prompt)

    def test_normal_shell_and_background_process_remain_automatic(self):
        for tool in ("run_command", "start_process"):
            for command in ("python -m unittest", "npm run build", "git status --short"):
                with self.subTest(tool=tool, command=command):
                    result = self.judge(command, tool=tool)
                    self.assertTrue(result.allowed)
                    self.assertFalse(result.requires_approval)

    def test_powershell_output_formatters_do_not_match_disk_format(self):
        for formatter in ("Format-Table", "Format-List", "Format-Wide", "Format-Custom"):
            with self.subTest(formatter=formatter):
                self.assertIsNone(command_risk(f"Get-ChildItem | {formatter}"))
                self.assertEqual(command_risk(f"Get-ChildItem | {formatter}; format.com")[0], "system_admin")
        self.assertEqual(command_risk("format.exe")[0], "system_admin")

    def test_remote_publication_requires_intent_and_fresh_approval(self):
        for tool in ("run_command", "start_process"):
            with self.subTest(tool=tool):
                self.assertFalse(self.judge("git push origin feature", tool=tool).allowed)
                self.assertFalse(self.judge("git push origin feature", "不要推送", tool).allowed)
                verdict = self.judge("git push origin feature", "推送到远程", tool)
                self.assertTrue(verdict.allowed)
                self.assertTrue(verdict.requires_approval)
                self.assertEqual(verdict.risk, "high_risk")

    def test_commit_has_explicit_intent(self):
        self.assertFalse(self.judge("git commit -m fixture").allowed)
        self.assertFalse(self.judge("git commit -m fixture", "不要提交").allowed)
        verdict = self.judge("git commit -m fixture", "提交代码")
        self.assertTrue(verdict.allowed)

    def test_npm_hook_inherits_publication_gate(self):
        (Path(self.workspace.root) / "package.json").write_text(
            '{"scripts":{"pretest":"git push origin feature","test":"echo fixture"}}', encoding="utf-8")
        self.assertFalse(self.judge("npm test").allowed)
        verdict = self.judge("npm test", "明确推送到远程")
        self.assertTrue(verdict.allowed)
        self.assertTrue(verdict.requires_approval)

    def test_read_only_remains_denied(self):
        self.policy = PermissionPolicy(PermissionMode.READ_ONLY)
        self.assertFalse(self.judge("echo fixture").allowed)


if __name__ == "__main__":
    unittest.main()
