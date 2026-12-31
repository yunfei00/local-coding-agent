"""Decision-only tests for the existing Python shell entry; no risky commands run."""
import tempfile
import unittest
from pathlib import Path
from agent.permissions.policy import PermissionPolicy, PermissionMode, command_risk, explicit_git_intent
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

    def test_directory_listing_distinguishes_names_and_output_options_from_commands(self):
        prefix = "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; "
        for listing in (
            r"Get-ChildItem -Path 'D:\资料 (2026)\format' -File | Format-Table Name,Length -AutoSize",
            r'Get-ChildItem -Path "C:\资料\shutdown" | Select-Object Name,LastWriteTime',
            r"Get-ChildItem -LiteralPath ..\format | Format-List",
            r"Get-ChildItem | Select-Object @{n='时间';e={Get-Date $_.LastWriteTime -Format yyyyMMdd}}",
            r"""powershell -NoProfile -Command "Get-ChildItem -Path 'D:\资料' | Format-Table" """,
            r"Get-Item a.txt | Format-Hex",
            r"""python -c "print('{}'.format('test'))" """,
        ):
            with self.subTest(listing=listing):
                command = prefix + listing
                self.assertIsNone(command_risk(command))
                self.assertFalse(self.judge(command).requires_approval)
                self.assertEqual(command_risk(command + "; shutdown.exe /s")[0], "system_admin")

    def test_real_system_commands_are_not_hidden_by_read_arguments(self):
        for command in (
            "Get-Date -Format yyyy; format C:", "Get-ChildItem -Path 'D:\\format'; format.com D:",
            "Get-ChildItem | Format-Volume", "Get-ChildItem | Stop-Computer",
            'Get-ChildItem -Path "$(shutdown.exe /s)"', "Get-ChildItem; & 'shutdown.exe'",
            "reg.exe delete HKCU\\Test", "powershell -Command 'Restart-Computer'",
        ):
            self.assertEqual(command_risk(command)[0], "system_admin", command)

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

    def test_push_can_include_preparing_a_commit_but_respects_explicit_limits(self):
        for prompt in ("推送", "请直接推送", "帮我把这些修改推送到 main", "执行push", "请提交并推送",
                       "git push origin main", "修改完成后直接推送到 GitHub", "全部推送", "推送到远端", "全部推送 并合并到main"):
            with self.subTest(prompt=prompt):
                self.assertTrue(explicit_git_intent(prompt, "push"))
                self.assertTrue(explicit_git_intent(prompt, "commit"))
        for prompt in ("只推送", "不要提交，只推送", "推送已有提交", "only push"):
            with self.subTest(prompt=prompt):
                self.assertTrue(explicit_git_intent(prompt, "push"))
                self.assertFalse(explicit_git_intent(prompt, "commit"))
        for prompt in ("请提交，不要推送", "我让它推送的时候报错了", "如何 git push？","看看推送到 main 是否成功",
                       "不要推送", "禁止推送", "先不要 push", "推送？", "查看 git push 日志"):
            self.assertFalse(explicit_git_intent(prompt,"push"),prompt)

    def test_commit_understands_short_and_mixed_language_requests(self):
        for prompt in ("提交", "直接提交到main吧", "请提交已暂存的改动，不要推送", "不要推送，只提交",
                       "请把当前修改提交到 main", "修好后，帮我git commit一下", "提交并推送到 GitHub",
                       "修改完成之后，直接交到main", "请执行 Git commit", "Commit these changes.",
                       "请执行 `git commit` 命令", "把代码提交到 GitHub", "Run tests and commit."):
            with self.subTest(prompt=prompt):
                result = self.judge("git commit -m fixture", prompt)
                self.assertTrue(result.allowed)
                self.assertFalse(result.requires_approval)
        self.assertFalse(self.judge("git push origin main", "直接提交到main").allowed)

    def test_mention_or_negation_is_not_commit_authorization(self):
        for prompt in ("继续", "代码已暂存", "不要提交到main", "先不要执行 git commit", "禁止提交",
                       "如何运行 git commit？", "解释 git commit 的作用", "git comment",
                       "git commit 失败了", "错误日志：git commit", "查看提交记录", "提交表单", "commit message 怎么写",
                       "提交到 main，等等，先别提交", "do not commit", "git commit?"):
            with self.subTest(prompt=prompt):
                self.assertFalse(self.judge("git commit -m fixture", prompt).allowed)

    def test_git_output_formats_are_not_system_operations(self):
        for command in ("git log -1 --format=%s", "git show -s --pretty=format:%h", "git diff --stat"):
            with self.subTest(command=command):
                self.assertIsNone(command_risk(command))
                self.assertEqual(command_risk(command + "; format.exe")[0], "system_admin")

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
