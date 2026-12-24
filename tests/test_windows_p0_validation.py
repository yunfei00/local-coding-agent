"""Portable tests of runner/report logic. They do not claim Windows validation."""
import importlib.util
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import Mock, patch
import zipfile

PATH = Path(__file__).resolve().parents[1] / "scripts/validation/windows_p0_validation.py"
spec=importlib.util.spec_from_file_location("p0_validation",PATH)
p0=importlib.util.module_from_spec(spec)
spec.loader.exec_module(p0)


class RunnerTests(unittest.TestCase):
    def test_environment_isolated_and_no_credentials_inherited(self):
        with tempfile.TemporaryDirectory() as temp:
            env=p0.clean_environment(Path(temp),{"Path":"test-path","APPDATA":"REAL_USER","HOME":"REAL_HOME",
                "OPENAI_API_KEY":"SECRET","ANTHROPIC_API_KEY":"SECRET","HTTP_PROXY":"http://secret:pass@host",
                "LCA_AGENT_EXECUTABLE":"real","OPENCODE_CONFIG_CONTENT":"real","GIT_CONFIG_GLOBAL":"real"})
            self.assertEqual(env["PATH"],"test-path")
            for bad in ("REAL_USER","REAL_HOME","SECRET","secret:pass","real"):
                self.assertNotIn(bad,env.values())
            self.assertEqual(env["LCA_OPENAI_API_KEY"],"")
            self.assertTrue(Path(env["APPDATA"]).is_relative_to(Path(temp)))
            self.assertTrue(Path(env["LCA_DATA_DIR"]).is_relative_to(Path(temp)))

    def test_redaction(self):
        raw=r'C:\Users\Private\AppData\x password=secret Bearer 123456789 API_KEY="sk-secret" https://user:pass@host/x'
        result=p0.redact(raw,[(r"C:\Users\Private","<user-home>")])
        for secret in ("Private","password=secret","123456789","sk-secret","user:pass"):
            self.assertNotIn(secret,result)

    def test_not_run_and_failed_never_pass(self):
        self.assertEqual(p0.overall({"one":{"status":"PASS"}}),"PASS")
        self.assertEqual(p0.overall({"one":{"status":"PASS"},"two":{"status":"NOT_RUN"}}),"BLOCKED")
        self.assertEqual(p0.overall({"one":{"status":"FAIL"}}),"FAIL")

    def test_per_case_unexpected_skip_fails_but_known_posix_skip_allowed(self):
        runner=p0.Validation.__new__(p0.Validation)
        runner.replacements=[]
        runner.report={"steps":{"s":{"status":"PASS"}}}
        runner.save=lambda:None
        runner.cases("s",[{"name":"test_windows_required","status":"SKIP"}])
        self.assertEqual(runner.report["steps"]["s"]["status"],"FAIL")
        runner.report["steps"]["s"]["status"]="PASS"
        expected=next(iter(p0.EXPECTED_SKIP))
        runner.cases("s",[{"name":expected,"status":"SKIP"},{"name":"native","status":"PASS"}])
        self.assertEqual(runner.report["steps"]["s"]["status"],"PASS")
        self.assertEqual(runner.report["steps"]["s"]["counts"]["SKIP"],1)

    def test_cleanup_unknown_blocks_following_step(self):
        runner=p0.Validation.__new__(p0.Validation)
        runner.uncertain=False
        runner.env={}
        runner.checkout=Path(".")
        runner.replacements=[]
        runner.log=lambda *a:"logs/test.log"
        runner.mark=Mock()
        process=Mock(pid=101,returncode=0)
        process.communicate.return_value=(b"fixture",None)
        job=Mock(last_cleanup={"confirmed_exit":False,"active_processes":2})
        runner.job_type=Mock(return_value=job)
        with patch.object(p0.subprocess,"CREATE_NO_WINDOW",0,create=True),patch.object(p0.subprocess,"CREATE_NEW_PROCESS_GROUP",0,create=True),patch.object(p0.subprocess,"Popen",return_value=process) as popen:
            self.assertFalse(runner.command("one",["fixture"]))
            self.assertTrue(runner.uncertain)
            self.assertFalse(runner.command("two",["never-start"]))
            popen.assert_called_once()
        self.assertEqual(runner.mark.call_args.args[:2],("two","NOT_RUN"))

    def test_timeout_fails_even_if_cleanup_confirmed(self):
        runner=p0.Validation.__new__(p0.Validation)
        runner.uncertain=False
        runner.env={}
        runner.checkout=Path(".")
        runner.replacements=[]
        runner.log=lambda *a:"logs/test.log"
        runner.mark=Mock()
        process=Mock(pid=101,returncode=1)
        process.communicate.side_effect=[subprocess.TimeoutExpired("fixture",1),(b"fixture",None)]
        job=Mock(last_cleanup={"confirmed_exit":True,"active_processes":0})
        runner.job_type=Mock(return_value=job)
        with patch.object(p0.subprocess,"CREATE_NO_WINDOW",0,create=True),patch.object(p0.subprocess,"CREATE_NEW_PROCESS_GROUP",0,create=True),patch.object(p0.subprocess,"Popen",return_value=process):
            self.assertFalse(runner.command("one",["fixture"],timeout=1))
        self.assertFalse(runner.uncertain)
        self.assertTrue(runner.mark.call_args.kwargs["timed_out"])

    def test_bundle_contains_only_report_and_sanitized_logs(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp)
            runner=p0.Validation.__new__(p0.Validation)
            runner.output=root/"report"
            runner.logs=runner.output/"logs"
            runner.logs.mkdir(parents=True)
            runner.sandbox=root/"private-worktree"
            runner.sandbox.mkdir()
            (runner.sandbox/"private.txt").write_text("never share")
            runner.replacements=[(str(root),"<root>")]
            runner.report={"steps":{k:{"status":"NOT_RUN","title":v} for k,v in p0.STEPS.items()},
                           "branch":p0.BRANCH,"commit":"fixture","versions":{},"windows":{}}
            runner.log("test","Bearer secret")
            self.assertEqual(runner.finish(),1)
            with zipfile.ZipFile(runner.output/"p0-validation.zip") as z:
                self.assertEqual(set(z.namelist()),{"report.json","report.md","logs/test.log"})
                self.assertNotIn(b"secret",z.read("logs/test.log"))
                self.assertEqual(json.loads(z.read("report.json"))["overall"],"BLOCKED")


if __name__=="__main__":
    unittest.main()
