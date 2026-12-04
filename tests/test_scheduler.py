import sqlite3
import asyncio
import hashlib
import sys
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace

from agent.persistence.scheduler import TaskSchedulerStore, next_after, validate_rule
from agent.persistence.store import SCHEMA_VERSION, SQLiteStore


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
                self.assertEqual(upgraded.connection.execute("PRAGMA user_version").fetchone()[0], SCHEMA_VERSION)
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


class SchedulerQueueTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.store = SQLiteStore(self.root)
        self.addCleanup(self.store.close)
        self.now = 3_600_000
        self.catalog = {"connections": [], "profiles": []}
        self.scheduler = self.new_scheduler(self.store)

    def new_scheduler(self, store):
        return TaskSchedulerStore(store, lambda: self.now, lambda: self.catalog)

    def task(self, **changes):
        return self.scheduler.save({
            "title":"reminder", "body":"test", "kind":"reminder", "zone":"UTC",
            "rule":{"type":"interval","at":self.now,"minutes":1},
            "enabled":True,"missed":"coalesce","retries":1,"timeout":60, **changes,
        })

    def test_workflow_reopen_preserves_verified_artifact_and_budget(self):
        with self.store.connection:
            self.store.connection.execute("INSERT INTO projects(id,path,created_at,updated_at) VALUES(?,?,?,?)",
                                          ("proj",str(self.root),"now","now"))
        policy = {"mode":"fixed","profiles":["local"],"requests":1,"tokens":512,"seconds":30,
                  "allowOnline":False,"allowCharges":False}
        task = self.scheduler.save({"title":"website","body":"Analyze the download","kind":"smart","zone":"UTC",
            "rule":{"type":"interval","at":self.now,"minutes":1},"enabled":False,"missed":"coalesce",
            "retries":0,"timeout":60,"project_id":"proj","profile_id":"local","options":{"report_dir":"out","workflow":{
                "skill":"release-notes","scope":"global","digest":"a"*64,"credential_id":"a"*36,
                "credential_revision":1,"profile_digest":"b"*64,"policy":policy,
            }}}, authorize=True)
        run = self.scheduler.run_now(task["id"])
        self.assertEqual(self.scheduler.claim(smart_available=False)["run_id"], run)
        artifact = {"version":"1","sha256":"b"*64,"phase":"downloading"}
        with self.assertRaisesRegex(ValueError, "顺序"):
            self.scheduler.workflow_checkpoint(run, {**artifact,"phase":"reported"})
        self.scheduler.workflow_checkpoint(run, artifact)
        with self.assertRaisesRegex(ValueError, "已核验"):
            self.scheduler.reserve_workflow_model(run,"local",100,128,online=False)
        verified = {**artifact,"phase":"downloaded"}
        self.scheduler.workflow_checkpoint(run, verified)
        with self.assertRaisesRegex(ValueError, "授权"):
            self.scheduler.reserve_workflow_model(run,"local",100,128,online=True)
        self.scheduler.reserve_workflow_model(run,"local",100,128,online=False)
        with closing(SQLiteStore(self.root)) as reopened:
            scheduler = self.new_scheduler(reopened)
            scheduler.recover()
            self.assertIsNone(scheduler.claim(smart_available=False))
            replacement = scheduler.run_now(task["id"])
            self.assertEqual(scheduler.claim(smart_available=False)["run_id"], replacement)
            self.assertEqual(scheduler.workflow_checkpoint(replacement), verified)
            with self.assertRaisesRegex(ValueError, "已用尽"):
                scheduler.reserve_workflow_model(replacement,"local",100,128,online=False)

    def test_workflow_executes_real_script_and_never_replays_uncertain_or_completed_steps(self):
        from agent.tools.scheduled_workflow import execute_step

        with self.store.connection:
            self.store.connection.execute("INSERT INTO projects(id,path,created_at,updated_at) VALUES(?,?,?,?)",
                                          ("proj",str(self.root),"now","now"))
        script = self.root / "process.py"
        script.write_text("import os\nfrom pathlib import Path\np = Path(os.environ['LCA_WORKFLOW_ARTIFACT'])\n"
                          "with p.with_name('runs.txt').open('a', encoding='utf8') as f:\n"
                          "    f.write(p.read_text(encoding='utf8') + '\\n')\nprint('verified-program-output')\n", encoding="utf8")
        base = {"zone":"UTC","rule":{"type":"interval","at":self.now+60_000,"minutes":1},
                "enabled":True,"missed":"coalesce","retries":0,"timeout":45,"project_id":"proj"}
        program = self.scheduler.save({**base,"kind":"program","title":"program","body":"Convert the file","options":{
            "runtime":"python","program":script.name,"cwd":".","executable":sys.executable,
        }}, authorize=True)
        task = self.scheduler.save({**base,"kind":"smart","title":"website","body":"Analyze","profile_id":"local","timeout":0,
            "options":{"report_dir":"out","workflow":{
                "skill":"release-notes","scope":"global","digest":"a"*64,"credential_id":"a"*36,
                "credential_revision":1,"profile_digest":"b"*64,"policy":{},
                "steps":[{"id":step,"kind":"program","task":program["id"],"revision":program["revision"]}
                         for step in ("convert","uncertain")],
            }}}, authorize=True)
        run = self.scheduler.run_now(task["id"])
        claimed = self.scheduler.claim(smart_available=False)
        self.assertEqual(claimed["run_id"], run)
        self.assertEqual(claimed["timeout"], 0)
        digest = hashlib.sha256(b"verified-input").hexdigest()
        out = self.root / "out"
        out.mkdir()
        artifact = out / f"artifact-{digest}.txt"
        artifact.write_bytes(b"verified-input")
        checkpoint = {"version":"1","sha256":digest,"phase":"downloading"}
        self.scheduler.workflow_checkpoint(run, checkpoint)
        self.scheduler.workflow_checkpoint(run, {**checkpoint,"phase":"downloaded"})
        context = self.scheduler.workflow_step(run, "convert")
        self.scheduler.workflow_step(run, "convert", "begin")
        result = asyncio.run(execute_step(self.scheduler, None, run, context, str(artifact), ()))
        self.assertEqual(result["state"], "succeeded", result)
        self.assertIn("verified-program-output", result["output"])
        self.scheduler.workflow_step(run, "convert", "finish", result["output"])
        self.scheduler.workflow_step(run, "uncertain", "begin")
        with closing(SQLiteStore(self.root)) as reopened:
            scheduler = self.new_scheduler(reopened)
            scheduler.recover()
            replacement = scheduler.run_now(task["id"])
            self.assertEqual(scheduler.claim(smart_available=False)["run_id"], replacement)
            self.assertEqual(scheduler.workflow_step(replacement, "convert")["record"]["evidence"], result["output"])
            self.assertEqual(scheduler.workflow_step(replacement, "uncertain")["record"]["state"], "running")
            for step in ("convert", "uncertain"):
                with self.assertRaisesRegex(ValueError, "需要人工检查"):
                    scheduler.workflow_step(replacement, step, "begin")
        self.assertEqual((out / "runs.txt").read_text(encoding="utf8"), "verified-input\n")

    def test_workflow_invokes_real_authorized_readonly_mcp(self):
        from agent.mcp.settings import MCPSettingsManager
        from agent.tools.scheduled_workflow import execute_step, mcp_target
        from jsonschema import ValidationError

        settings = MCPSettingsManager(self.store)
        fixture = Path(__file__).parent / "fixtures" / "mcp_test_server.py"
        config = {"name":"workflow-test","transport":"stdio","command":sys.executable,
                  "args":[str(fixture)],"enabled":True,"trusted":True,"timeout_seconds":20}
        server = settings.upsert(config)
        runtime = SimpleNamespace(settings=settings, secret_env={})
        _, fingerprint = mcp_target(runtime, "proj", server.id)
        active = SimpleNamespace(active=lambda _run_id: True)
        query = {"kind":"mcp","server":server.id,"fingerprint":fingerprint,
                 "tool":"echo","arguments":{"message":"WORKFLOW_MCP_VERIFIED_MARKER"}}

        async def invoke(step, previous=None):
            return await execute_step(active, runtime, "test", {"step":step,"project_id":"proj","previous":previous}, "", ())

        result = asyncio.run(invoke(query))
        self.assertEqual(result["state"], "succeeded")
        self.assertIn("WORKFLOW_MCP_VERIFIED_MARKER", result["output"])
        reference = {**query,"arguments":{},"usePreviousOutput":"message","ifPreviousContains":"PROGRAM_OUTPUT"}
        skipped = asyncio.run(invoke(reference, "different result"))
        self.assertIn("已跳过", skipped["output"])
        matched = asyncio.run(invoke(reference, "PROGRAM_OUTPUT verified"))
        self.assertIn("PROGRAM_OUTPUT verified", matched["output"])
        with self.assertRaises(ValidationError):
            asyncio.run(invoke({**query,"arguments":{"message":123}}))
        with self.assertRaisesRegex(ValueError, "未声明只读"):
            asyncio.run(invoke({**query,"tool":"unknown_tool"}))
        settings.upsert({**config,"id":server.id,"trusted":False})
        with self.assertRaisesRegex(ValueError, "未在当前工程授权"):
            asyncio.run(invoke(query))

    def test_concurrent_claims_followed_by_backwards_clock_do_not_duplicate(self):
        task = self.task()
        def worker():
            with closing(SQLiteStore(self.root)) as store:
                return self.new_scheduler(store).claim(smart_available=True)
        with ThreadPoolExecutor(2) as executor:
            results = list(executor.map(lambda _: worker(), range(2)))
        runs = [row for row in results if row]
        self.assertEqual(len(runs), 1)
        self.assertEqual(runs[0]["id"], task["id"])
        self.scheduler.finish(runs[0]["run_id"], "succeeded")
        self.now -= 100000
        self.assertIsNone(self.scheduler.claim(smart_available=True))
        self.assertEqual(len(self.scheduler.list()["runs"]), 1)

    def test_sleep_coalesces_one_and_skip_records_one(self):
        self.task()
        self.task(title="skip", missed="skip")
        self.now += 100 * 60_000
        with closing(SQLiteStore(self.root)) as reopened:
            scheduler = self.new_scheduler(reopened)
            scheduler.recover()
            one = scheduler.claim(smart_available=False)
            scheduler.finish(one["run_id"], "succeeded")
        self.assertIsNone(self.scheduler.claim(smart_available=False))
        self.assertEqual({r["state"] for r in self.scheduler.list()["runs"]}, {"succeeded","skipped"})

    def test_safe_retry_once_and_crash_does_not_replay(self):
        task = self.task(enabled=False)
        run = self.scheduler.run_now(task["id"])
        self.assertEqual(self.scheduler.claim(smart_available=False)["attempt"], 1)
        self.assertTrue(self.scheduler.finish(run, "failed", "UNAVAILABLE", retryable=True))
        self.assertIsNone(self.scheduler.claim(smart_available=False))
        self.now += 15_000
        self.assertEqual(self.scheduler.claim(smart_available=False)["attempt"], 2)
        self.scheduler.recover()
        self.assertFalse(self.scheduler.finish(run, "succeeded"))
        self.assertIsNone(self.scheduler.claim(smart_available=False))
        self.assertEqual(self.scheduler.list()["runs"][0]["state"], "interrupted")

    def test_edit_and_delete_preserve_history_and_cancellation_wins(self):
        task = self.task()
        run = self.scheduler.run_now(task["id"])
        self.scheduler.claim(smart_available=False)
        self.scheduler.cancel(run)
        self.assertFalse(self.scheduler.finish(run, "succeeded"))
        updated = self.task(id=task["id"],revision=task["revision"],title="edited")
        self.assertEqual(updated["revision"], 2)
        self.scheduler.revoke(task["id"], delete=True)
        state = self.scheduler.list()
        self.assertEqual(state["tasks"], [])
        self.assertEqual(next(row for row in state["runs"] if row["id"]==run)["state"], "cancelled")
        self.assertTrue(any(row["state"]=="skipped" and row["code"]=="TASK_ALREADY_ACTIVE" for row in state["runs"]))

    def test_history_retention_removes_success_details_and_keeps_failure_evidence(self):
        task = self.task(enabled=False)
        success = self.scheduler.run_now(task["id"])
        self.scheduler.claim(smart_available=False)
        self.scheduler.finish(success, "succeeded", result="verified", model="test")
        failure = self.scheduler.run_now(task["id"])
        self.scheduler.claim(smart_available=False)
        self.scheduler.finish(failure, "failed", "TIMEOUT", "diagnostic")
        self.now += 8 * 86_400_000
        self.scheduler.retain(7)
        runs = {run["id"]: run for run in self.scheduler.list()["runs"]}
        self.assertEqual(runs[success]["state"], "succeeded")
        self.assertIsNone(runs[success]["result"])
        self.assertIsNone(runs[success]["model"])
        self.assertEqual(runs[failure]["code"], "TIMEOUT")
        self.assertEqual(runs[failure]["result"], "diagnostic")

    def test_failed_preflight_recovers_once_without_replaying_completed_work(self):
        task = self.task(enabled=False, retries=1)
        run = self.scheduler.run_now(task["id"])
        self.scheduler.claim(smart_available=False)
        self.scheduler.finish(run, "failed", "MODEL_UNAVAILABLE", retryable=True)
        self.assertEqual(self.scheduler.list()["runs"][0]["state"], "retry_wait")
        self.now += 15_000
        self.assertEqual(self.scheduler.claim(smart_available=False)["attempt"], 2)
        self.scheduler.finish(run, "succeeded")
        self.now += 60_000
        self.assertIsNone(self.scheduler.claim(smart_available=False))
        self.assertEqual(len(self.scheduler.list()["runs"]), 1)

    def test_auth_fingerprint_connection_changes_and_scope(self):
        self.store.connection.execute("INSERT INTO projects(id,path,created_at,updated_at) VALUES(?,?,?,?)",
                                      ("fixture",str(self.root),"x","x"))
        self.store.connection.commit()
        connection = {"connection_id":"c","enabled":True,"provider_type":"ollama","base_url":"http://127.0.0.1:11435"}
        self.catalog["connections"].append(connection)
        self.catalog["profiles"].append({"model_profile_id":"p","connection_id":"c","model_id":"fixture"})
        data = dict(title="smart",body="inspect",kind="smart",project_id="fixture",profile_id="p",
                    target_file="result.txt",expected="CANARY",rule={"type":"once","at":self.now},
                    zone="UTC",enabled=True,missed="coalesce",timeout=60,retries=0)
        task = self.scheduler.save(data)
        self.assertFalse(task["enabled"])
        with self.assertRaises(ValueError):
            self.scheduler.run_now(task["id"])
        task = self.scheduler.save(data, authorize=True)
        self.assertIsNone(self.scheduler.claim(smart_available=False))
        self.assertTrue(self.scheduler.claim(smart_available=True))
        connection["base_url"] += "/different"
        self.assertFalse(self.scheduler.active(self.scheduler.list()["runs"][0]["id"]))
        with self.assertRaises(ValueError):
            self.scheduler.run_now(task["id"])
        with self.assertRaises(ValueError):
            self.scheduler.save({**data,"target_file":"../result.txt"}, authorize=True)
