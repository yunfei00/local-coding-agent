"""Real Windows Job descendant acceptance; never run against user projects."""
import ctypes
from ctypes import wintypes
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest


# Each generation has a finite lifetime even if the test harness is interrupted.
TREE_FIXTURE = """
import json, pathlib, subprocess, sys, time, os
root=pathlib.Path(sys.argv[1])
role=sys.argv[2]
if role == "grandchild":
    (root/"grandchild.json").write_text(json.dumps({"grandchild":os.getpid()}))
    time.sleep(120)
elif role == "child":
    proc=subprocess.Popen([sys.executable,__file__,str(root),"grandchild"])
    (root/"child.json").write_text(json.dumps({"child":os.getpid(),"grandchild":proc.pid}))
    time.sleep(120)
else:
    proc=subprocess.Popen([sys.executable,__file__,str(root),"child"])
    (root/"parent.json").write_text(json.dumps({"parent":os.getpid(),"child":proc.pid}))
    deadline=time.monotonic()+120
    while time.monotonic()<deadline:
        gate=root/"exit.json"
        if gate.exists():
            sys.exit(json.loads(gate.read_text())["code"])
        time.sleep(.05)
"""


@unittest.skipUnless(os.name == "nt", "Windows Job Object native acceptance")
class OpenCodeHostTests(unittest.TestCase):
    def _exercise(self, mode):
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            receipt = folder / "receipt.json"
            script = folder / "tree.py"
            script.write_text(TREE_FIXTURE, encoding="utf-8")
            wrapper = ("from agent.tools.opencode_host import run_owned;import sys;"
                       f"sys.exit(run_owned([sys.executable,{str(script)!r},{temp!r},'parent'],"
                       f"{temp!r},{str(receipt)!r},'a'*32))")
            host = subprocess.Popen([sys.executable, "-c", wrapper], stdin=subprocess.PIPE,
                                    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            kernel = ctypes.WinDLL("kernel32", use_last_error=True)
            kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
            kernel.OpenProcess.restype = wintypes.HANDLE
            kernel.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
            kernel.WaitForSingleObject.restype = wintypes.DWORD
            kernel.CloseHandle.argtypes = [wintypes.HANDLE]
            kernel.GetExitCodeProcess.argtypes=[wintypes.HANDLE,ctypes.POINTER(wintypes.DWORD)]
            handles = {}
            evidence = {"case": mode, "confirmed_exit": False, "active_processes": None, "generations": {}}
            try:
                deadline = time.monotonic()+20
                pids = None
                while time.monotonic() < deadline and host.poll() is None:
                    try:
                        parent, child, grand = [json.loads((folder / name).read_text())
                                                 for name in ("parent.json","child.json","grandchild.json")]
                        if parent["child"] == child["child"] and child["grandchild"] == grand["grandchild"]:
                            pids = {**parent, **child}
                            break
                    except (OSError, ValueError, KeyError):
                        pass
                    time.sleep(.05)
                self.assertIsNotNone(pids, "three generations did not become ready")
                self.assertEqual(len(set(pids.values())), 3)
                # Keep actual kernel handles before exit; no PID reuse inference.
                for role, pid in pids.items():
                    handle = kernel.OpenProcess(0x101000, False, pid)  # SYNCHRONIZE | QUERY_LIMITED_INFORMATION
                    self.assertTrue(handle, f"could not open {role}")
                    handles[role] = handle
                    self.assertEqual(kernel.WaitForSingleObject(handle,0), 258, f"{role} already exited")
                if mode == "cancel_eof":
                    host.stdin.close()
                else:
                    gate=folder/"exit.tmp"
                    gate.write_text(json.dumps({"code": 0 if mode=="parent_exit" else 7}))
                    gate.replace(folder/"exit.json")
                self.assertEqual(host.wait(timeout=45),0)
                proof=json.loads(receipt.read_text())
                evidence.update(confirmed_exit=proof.get("confirmed_exit"), active_processes=proof.get("active_processes"),
                                receipt_state=proof.get("state"))
                evidence["generations"]={role:kernel.WaitForSingleObject(handle,0)==0 for role,handle in handles.items()}
                self.assertEqual(proof["host_pid"],host.pid)
                self.assertEqual(proof["child_pid"],pids["parent"])
                self.assertTrue(proof["confirmed_exit"])
                self.assertEqual(proof["active_processes"],0)
                self.assertGreater(proof["child_creation_time"],0)
                self.assertTrue(all(evidence["generations"].values()), evidence)
                code=wintypes.DWORD()
                self.assertTrue(kernel.GetExitCodeProcess(handles["parent"],ctypes.byref(code)))
                evidence["root_exit_code"]=code.value
                if mode!="cancel_eof":
                    self.assertEqual(code.value,0 if mode=="parent_exit" else 7)
            finally:
                print("P0_JOB_EVIDENCE "+json.dumps(evidence,sort_keys=True), flush=True)
                if host.stdin and not host.stdin.closed:
                    host.stdin.close()
                if host.poll() is None:
                    # Kill the owned host handle only; kill-on-close is fallback.
                    host.kill()
                    host.wait(timeout=10)
                for handle in handles.values():
                    kernel.CloseHandle(handle)

    def test_cancel_eof_cleans_three_generations(self):
        self._exercise("cancel_eof")

    def test_normal_root_exit_cleans_three_generations(self):
        self._exercise("parent_exit")

    def test_abnormal_root_exit_cleans_three_generations(self):
        self._exercise("parent_error")


if __name__ == "__main__":
    unittest.main()
