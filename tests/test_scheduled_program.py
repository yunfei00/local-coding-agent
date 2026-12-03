from contextlib import closing
import os
from pathlib import Path
import shutil
import sys
import tempfile
import unittest

from agent.persistence.store import SQLiteStore
from agent.persistence.scheduler import TaskSchedulerStore
from agent.tools.scheduled_program import run_program


class ScheduledProgramTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.temp=self.enterContext(tempfile.TemporaryDirectory(prefix="定时任务 测试 "))
        self.root=Path(self.temp)
        self.store=self.enterContext(closing(SQLiteStore(self.root/"data")))
        self.clock=1_800_000_000_000
        self.scheduler=TaskSchedulerStore(self.store,lambda:self.clock,lambda:{})

    def save(self, target, runtime="python", **options):
        return self.scheduler.save({
            "kind":"program","title":"测试程序","body":"运行验证脚本","enabled":True,
            "zone":"UTC","rule":{"type":"interval","at":self.clock,"minutes":5},
            "missed":"coalesce","retries":0,"timeout":5,
            "options":{"runtime":runtime,"program":target,"cwd":str(self.root),**options},
        }, authorize=True)

    async def test_due_program_executes_without_model_and_keeps_actual_outputs(self):
        (self.root/"校验脚本.py").write_text(
            "import os,sys\nfrom pathlib import Path\n"
            "assert sys.argv[1:] == ['参数 含空格']\nassert os.environ['FIXTURE_MODE'] == 'stable'\n"
            "Path('结果.txt').write_text('actual result')\nprint('STDOUT_MARKER')\nprint('STDERR_MARKER',file=sys.stderr)\n",
            encoding="utf-8",
        )
        task=self.save("校验脚本.py",executable=sys.executable,args=["参数 含空格"],env={"FIXTURE_MODE":"stable"},
                       output_file="结果.txt",output_marker="STDOUT_MARKER")
        run=self.scheduler.claim(smart_available=False)
        self.assertEqual(run["id"],task["id"])
        duplicate=self.scheduler.run_now(task["id"])
        self.assertIsNone(self.scheduler.claim(smart_available=False))
        result=await run_program(run,lambda:self.scheduler.active(run["run_id"]))
        self.assertEqual(result["state"],"succeeded")
        self.assertEqual((self.root/"结果.txt").read_text(),"actual result")
        self.assertTrue(self.scheduler.finish(run["run_id"],**result))
        records={r["id"]:r for r in self.scheduler.list()["runs"]}
        details=records[run["run_id"]]["details"]
        self.assertEqual(details["exit_code"],0)
        self.assertGreater(details["pid"],0)
        self.assertIn("STDOUT_MARKER",details["stdout"])
        self.assertIn("STDERR_MARKER",details["stderr"])
        self.assertEqual(records[duplicate]["code"],"TASK_ALREADY_ACTIVE")

    async def test_fixed_changes_require_authorization_and_path_grant_can_be_revoked(self):
        script=self.root/"script.py"
        script.write_text("print('one')",encoding="utf-8")
        fixed=self.save("script.py",executable=sys.executable)
        path_grant=self.save("script.py",executable=sys.executable,script_policy="path")
        script.write_text("print('two')",encoding="utf-8")
        run=self.scheduler.claim(smart_available=False)
        self.assertEqual(run["id"],path_grant["id"])
        statuses={r["task_id"]:r["state"] for r in self.scheduler.list()["runs"]}
        self.assertEqual(statuses[fixed["id"]],"waiting_approval")
        self.scheduler.revoke(path_grant["id"])
        self.assertFalse(self.scheduler.active(run["run_id"]))
        result=await run_program(run,lambda:self.scheduler.active(run["run_id"]))
        self.assertEqual(result["code"],"AUTHORIZATION_REQUIRED")

    @unittest.skipUnless(os.name=="nt","Windows cmd/PowerShell")
    async def test_windows_real_cmd_and_powershell(self):
        (self.root/"批处理 空格.cmd").write_text("@echo off\nif not \"%~1\"==\"two words\" exit /b 7\necho CMD_MARKER\n",encoding="ascii")
        (self.root/"PowerShell 空格.ps1").write_text("param([string]$Label)\nif ($Label -ne 'two words') {exit 8}\nWrite-Output PS_MARKER\n",encoding="utf-8")
        expected={"cmd":"CMD_MARKER","powershell":"PS_MARKER"}
        for runtime,filename in [("cmd","批处理 空格.cmd"),("powershell","PowerShell 空格.ps1")]:
            self.save(filename,runtime=runtime,args=["two words"],output_marker=expected[runtime])
            run=self.scheduler.claim(smart_available=False)
            result=await run_program(run,lambda:self.scheduler.active(run["run_id"]))
            self.assertEqual(result["state"],"succeeded",result)
            self.assertIn(expected[runtime],result["details"]["stdout"])
            self.scheduler.finish(run["run_id"],**result)

    @unittest.skipUnless(shutil.which("node"),"Node.js is not installed")
    async def test_independent_due_jobs_claim_without_waiting_for_another_program(self):
        (self.root/"fixture.js").write_text("console.log('NODE_MARKER')",encoding="utf-8")
        for _ in range(2):
            self.save("fixture.js", runtime="node",output_marker="NODE_MARKER")
        first=self.scheduler.claim(smart_available=False)
        second=self.scheduler.claim(smart_available=False)
        self.assertNotEqual(first["run_id"],second["run_id"])
        result=await run_program(second,lambda:self.scheduler.active(second["run_id"]))
        self.assertEqual(result["state"],"succeeded")
