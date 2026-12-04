import os
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from scripts.validation.check import commands, extract_failures, validation_environment


class LocalValidationTests(unittest.TestCase):
    def test_prefers_uv_and_resolves_npm_executable(self):
        def which(name):
            return {"uv": "uv-resolved", "npm": "npm-resolved", "npm.cmd": "npm-cmd-resolved"}.get(name)
        with patch("scripts.validation.check.shutil.which", side_effect=which):
            selected = commands()
        self.assertEqual(selected[0][1][:4], ["uv-resolved", "run", "--locked", "python"])
        self.assertIn(selected[1][1][0], ("npm-resolved", "npm-cmd-resolved"))

    def test_unrecognized_failure_keeps_useful_output(self):
        failures = extract_failures("Unable to launch compiler: missing binary", "BUILD", 1)
        self.assertIn("missing binary", failures[0]["detail"])
        self.assertEqual(failures[0]["stage"], "BUILD")

    def test_python_failure_has_test_name_and_error(self):
        failures = extract_failures("ERROR: test_cancel (ShellTests)\nTraceback\nPermissionError: locked directory", "PYTHON", 1)
        self.assertIn("test_cancel", failures[0]["detail"])
        self.assertIn("locked directory", failures[0]["detail"])

    @unittest.skipUnless(shutil.which("git"), "Git is required for the nested process fixture")
    def test_nested_git_initializes_with_a_missing_parent_config_slot(self):
        with TemporaryDirectory() as folder:
            root = Path(folder)
            profile = root / "global.gitconfig"
            profile.write_text("[user]\n  name = Parent config\n", encoding="utf-8")
            parent = {
                **os.environ, "GIT_CONFIG_COUNT": "1", "GIT_CONFIG_KEY_0": "user.email",
                "GIT_CONFIG_GLOBAL": str(profile), "GIT_DIR": str(root / "unrelated.git"),
            }
            parent.pop("GIT_CONFIG_VALUE_0", None)
            isolated = validation_environment(parent)
            subprocess.run(
                [sys.executable, "-c",
                 "import subprocess; subprocess.run(['git', 'init', '-q'], check=True)"],
                cwd=root, env=isolated, check=True, timeout=15,
            )
            self.assertTrue((root / ".git").is_dir())
            self.assertFalse((root / "unrelated.git").exists())
            self.assertEqual(parent["GIT_CONFIG_COUNT"], "1")
            result = subprocess.run(
                ["git", "config", "--get", "user.name"], cwd=root, env=isolated,
                capture_output=True, check=False, timeout=10,
            )
            self.assertEqual(result.returncode, 1)
