import sqlite3
import tempfile
import unittest
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

from agent.persistence.scheduler import next_after, validate_rule
from agent.persistence.store import SQLiteStore


def ts(value):
    return int(datetime.fromisoformat(value).replace(tzinfo=timezone.utc).timestamp() * 1000)


class SchedulerSchemaTests(unittest.TestCase):
    def test_schema_eight_preserves_existing_data_and_backs_up_before_upgrade(self):
        with tempfile.TemporaryDirectory() as temp:
            directory = Path(temp)
            with closing(SQLiteStore(directory)) as original:
                original.set_setting("models.catalog.v1", "original")
                original.connection.executescript("""
                    INSERT INTO projects(id,path,created_at,updated_at) VALUES('proj','test','now','now');
                    INSERT INTO threads(id,project_id,title,created_at,updated_at) VALUES('thread','proj','test','now','now');
                    INSERT INTO messages(thread_id,role,content,created_at) VALUES('thread','user','history','now');
                    DROP TABLE scheduled_runs;
                    DROP TABLE scheduled_grants;
                    DROP TABLE scheduled_tasks;
                    PRAGMA user_version=8;
                """)
            with closing(SQLiteStore(directory)) as upgraded:
                self.assertEqual(upgraded.connection.execute("PRAGMA user_version").fetchone()[0], 9)
                self.assertEqual(upgraded.get_setting("models.catalog.v1"), "original")
                self.assertEqual(upgraded.connection.execute("SELECT content FROM messages").fetchone()[0], "history")
                self.assertEqual(upgraded.connection.execute("SELECT count(*) FROM scheduled_runs").fetchone()[0], 0)
            backup = next(directory.glob("backups/*/local-coding-agent.sqlite3"))
            with closing(sqlite3.connect(backup)) as db:
                self.assertEqual(db.execute("PRAGMA user_version").fetchone()[0], 8)

    def test_calendar_and_daylight_saving(self):
        daily = validate_rule({"type": "daily", "time": "02:30"})
        self.assertEqual(next_after(daily, "America/New_York", ts("2026-03-08T00:00")), ts("2026-03-09T06:30"))
        folded = validate_rule({"type": "daily", "time": "01:30"})
        self.assertEqual(next_after(folded, "America/New_York", ts("2026-11-01T00:00")), ts("2026-11-01T05:30"))
        self.assertEqual(next_after(folded, "America/New_York", ts("2026-11-01T05:30")), ts("2026-11-02T06:30"))
        weekly = validate_rule({"type": "weekly", "time": "09:30", "days": [0], "exclude": ["2026-12-07"]})
        self.assertEqual(next_after(weekly, "Asia/Shanghai", ts("2026-12-06T00:00")), ts("2026-12-14T01:30"))
        weekdays = validate_rule({"type": "weekdays", "time": "08:00"})
        self.assertEqual(next_after(weekdays, "UTC", ts("2026-12-04T08:00")), ts("2026-12-07T08:00"))
        once = validate_rule({"type": "once", "at": 1000})
        self.assertEqual(next_after(once, "UTC", 999), 1000)
        self.assertIsNone(next_after(once, "UTC", 1000))
        interval = validate_rule({"type": "interval", "minutes": 5, "at": 0})
        self.assertEqual(next_after(interval, "UTC", 9_000_000), 9_300_000)
