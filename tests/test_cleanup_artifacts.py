import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

from scripts.maintenance.cleanup_artifacts import inventory, run, scan


class CleanupArtifactsTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()
        subprocess.run(["git", "init", "-q", str(self.root)], check=True)
        for name in ("agent", "desktop", "scripts", "build", "validation-reports"):
            (self.root / name).mkdir()
        (self.root / "pyproject.toml").write_text("[project]\n")
        (self.root / ".gitignore").write_text("/build/\n/validation-reports/\n/desktop/release/\n")
        self.addCleanup(patch.stopall)
        patch.dict(os.environ, {key: "" for key in (
            "LCA_DATA_DIR", "LCA_DESKTOP_DATA_DIR", "LCA_OPENCODE_BINARY", "LCA_PYTHON", "LCA_AGENT_EXECUTABLE"
        )}).start()

    def file(self, name, value="fixture"):
        target = self.root / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(value)
        return target

    def names(self, entries):
        return {entry.path.relative_to(self.root).as_posix() for entry in entries}

    def test_protect_runtime_tracked_nested_repo_and_configured_data(self):
        self.file("build/opencode-runtime/opencode.exe")
        self.file("build/agent-dist/lca-agent.exe")
        self.file("build/opencode-p0/verified-bin/opencode.exe")
        self.file("build/history/artifact.exe")
        self.file("build/worktree/.git", "gitdir: fixture")
        self.file("build/active/engine-execution.lock/owner")
        tracked = self.file("build/tracked/source.txt")
        subprocess.run(["git", "-C", str(self.root), "add", "-f", str(tracked)], check=True)
        custom = self.file("validation-reports/custom-data/data.sqlite3")
        with patch.dict(os.environ, {"LCA_DATA_DIR": str(custom.parent)}):
            candidates, retained = inventory(self.root, 0)
        self.assertEqual(self.names(candidates), {"build/history"})
        self.assertIn("build/tracked", self.names(retained))
        self.assertIn("validation-reports/custom-data", self.names(retained))
        self.assertIn("build/worktree", self.names(retained))
        self.assertIn("build/active", self.names(retained))

    def test_keep_recent_groups_and_report_pairs(self):
        paths = []
        for i in range(5):
            paths.append(self.file(f"validation-reports/run{i}.json"))
            paths.append(self.file(f"validation-reports/run{i}.log"))
        for i, path in enumerate(paths):
            os.utime(path, (1000 + i, 1000 + i))
        candidates, retained = inventory(self.root, 3)
        self.assertEqual(self.names(candidates), {
            "validation-reports/run0.json", "validation-reports/run0.log",
            "validation-reports/run1.json", "validation-reports/run1.log",
        })
        self.assertEqual(len(retained), 6)

    def test_preview_cancel_and_confirm(self):
        self.file("build/history/cache.bin")
        self.file("agent/source.py")
        with patch("builtins.input", side_effect=AssertionError("preview must not prompt")):
            self.assertEqual(run(self.root, 0, True, False), 0)
        self.assertTrue((self.root / "build/history").exists())
        with patch("builtins.input", return_value="no"):
            self.assertEqual(run(self.root, 0, False, False), 0)
        self.assertTrue((self.root / "build/history").exists())
        with patch("builtins.input", return_value="CLEAN"):
            self.assertEqual(run(self.root, 0, False, False), 0)
        self.assertFalse((self.root / "build/history").exists())
        self.assertTrue((self.root / "agent/source.py").exists())

    def test_changed_inventory_stops_before_deleting(self):
        target = self.file("build/history/cache.bin")
        def change(_):
            target.write_text("changed during confirmation")
            return "CLEAN"
        with patch("builtins.input", side_effect=change):
            self.assertEqual(run(self.root, 0, False, False), 1)
        self.assertTrue(target.exists())

    def test_symlink_is_never_followed(self):
        outside = self.file("agent/important.py")
        history = self.root / "build/history"
        history.mkdir()
        try:
            (history / "link").symlink_to(outside)
        except (OSError, NotImplementedError):
            self.skipTest("symlink creation unavailable")
        self.assertEqual(scan(history)[2], "link/junction")
        self.assertEqual(inventory(self.root, 0)[0], [])

    def test_installer_cleanup_is_opt_in_and_only_versioned_exes(self):
        for name in ("Local-Coding-Agent-1.0.0-x64-Setup.exe",
                     "Local-Coding-Agent-1.0.0-x64-Portable.exe", "SHA256SUMS.txt"):
            self.file("desktop/release/" + name)
        self.assertEqual(inventory(self.root, 0)[0], [])
        candidates, _ = inventory(self.root, 0, True)
        self.assertEqual(len(candidates), 2)


if __name__ == "__main__":
    unittest.main()
