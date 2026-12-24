"""Real Windows Job descendant acceptance; never run against user projects."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest


@unittest.skipUnless(os.name == "nt", "Windows Job Object native acceptance")
class OpenCodeHostTests(unittest.TestCase):
    def test_eof_produces_kernel_empty_receipt_after_root_or_descendant_exit(self):
        for root_exits in (False, True):
            with self.subTest(root_exits=root_exits), tempfile.TemporaryDirectory() as temp:
                folder = Path(temp)
                receipt = folder / "receipt.json"
                marker = folder / "child-ready"
                child = ("import subprocess,sys,time,pathlib;"
                         "subprocess.Popen([sys.executable,'-c','import time;time.sleep(120)']);"
                         f"pathlib.Path({str(marker)!r}).write_text('ready');"
                         + ("sys.exit(0)" if root_exits else "time.sleep(120)"))
                wrapper = ("from agent.tools.opencode_host import run_owned;import sys;"
                           f"sys.exit(run_owned([sys.executable,'-c',{child!r}],{temp!r},{str(receipt)!r},'a'*32))")
                host = subprocess.Popen([sys.executable,"-c",wrapper], stdin=subprocess.PIPE,
                                        stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
                try:
                    deadline=time.monotonic()+15
                    while not marker.exists() and host.poll() is None and time.monotonic()<deadline:
                        time.sleep(.05)
                    self.assertTrue(marker.exists())
                    host.stdin.close()
                    self.assertEqual(host.wait(timeout=45),0)
                    proof=json.loads(receipt.read_text())
                    self.assertEqual(proof["host_pid"],host.pid)
                    self.assertTrue(proof["confirmed_exit"])
                    self.assertEqual(proof["active_processes"],0)
                    self.assertGreater(proof["child_creation_time"],0)
                finally:
                    if host.poll() is None:
                        host.kill()
                        host.wait(timeout=10)


if __name__ == "__main__":
    unittest.main()
