import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from contextlib import closing
from pathlib import Path

from agent.persistence.backup import DataLock
from agent.persistence.store import SCHEMA_VERSION


class DataServiceStartupTests(unittest.TestCase):
    def run_failed_service(self, directory: Path):
        result = subprocess.run(
            [sys.executable, "-m", "agent.server.main", "--data-service", "--port", "0"],
            env={**os.environ, "LCA_DATA_DIR": str(directory), "PYTHONUTF8": "1"},
            capture_output=True,
            encoding="utf-8",
            timeout=20,
        )
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertNotIn("LCA_AGENT_READY", result.stdout)
        self.assertIn("Traceback (startup, details redacted)", result.stderr)
        prefix = "LCA_AGENT_STARTUP_ERROR "
        records = [line[len(prefix):] for line in result.stderr.splitlines() if line.startswith(prefix)]
        self.assertEqual(len(records), 1, result.stderr)
        return json.loads(records[0])

    def test_locked_data_directory_has_a_recoverable_diagnosis(self):
        with tempfile.TemporaryDirectory(prefix="lca 启动 ") as temporary:
            directory = Path(temporary)
            with DataLock(directory):
                failure = self.run_failed_service(directory)
            self.assertEqual((failure["stage"], failure["code"]), ("data_lock", "DATA_LOCK_FAILED"))
            self.assertFalse((directory / "local-coding-agent.sqlite3").exists())

    def test_newer_schema_reports_failure_without_modifying_database(self):
        with tempfile.TemporaryDirectory(prefix="lca 启动 ") as temporary:
            directory = Path(temporary)
            database = directory / "local-coding-agent.sqlite3"
            with closing(sqlite3.connect(database)) as connection:
                connection.execute(f"PRAGMA user_version = {SCHEMA_VERSION + 1}")
            original = database.read_bytes()
            failure = self.run_failed_service(directory)
            self.assertEqual((failure["stage"], failure["code"]), ("database", "DATABASE_NEWER_SCHEMA"))
            self.assertEqual(database.read_bytes(), original)

    def test_corrupt_database_reports_sqlite_error_without_recreating_file(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            database = directory / "local-coding-agent.sqlite3"
            original = b"not a SQLite database"
            database.write_bytes(original)
            failure = self.run_failed_service(directory)
            self.assertEqual((failure["stage"], failure["code"]), ("database", "SQLITE_NOTADB"))
            self.assertEqual(database.read_bytes(), original)
