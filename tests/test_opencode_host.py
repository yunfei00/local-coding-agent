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
from agent.tools.windows_process_identity import creation_identity, validate_chain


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
    def _exercise(self, mode, launcher="venv", wrong_owner=False):
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            receipt = folder / "receipt.json"
            script = folder / "tree.py"
            script.write_text(TREE_FIXTURE, encoding="utf-8")
            base = getattr(sys, "_base_executable", sys.executable)
            wrapper = ("from agent.tools.opencode_host import run_owned;import sys;"
                       f"sys.exit(run_owned([{base!r},{str(script)!r},{temp!r},'parent'],"
                       f"{temp!r},{str(receipt)!r},'a'*32,{0 if wrong_owner else os.getpid()}))")
            launch = [sys.executable if launcher == "venv" else base, "-c", wrapper]
            if launcher == "trampoline":
                # Explicit deterministic trampoline, in addition to actual uv launcher.
                trampoline = "import subprocess,sys;sys.exit(subprocess.call(sys.argv[1:],stdin=sys.stdin,stdout=sys.stdout,stderr=sys.stderr))"
                launch = [base, "-c", trampoline, *launch]
            host = subprocess.Popen(launch, stdin=subprocess.PIPE,
                                    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            kernel = ctypes.WinDLL("kernel32", use_last_error=True)
            kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
            kernel.OpenProcess.restype = wintypes.HANDLE
            kernel.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
            kernel.WaitForSingleObject.restype = wintypes.DWORD
            kernel.CloseHandle.argtypes = [wintypes.HANDLE]
            kernel.GetExitCodeProcess.argtypes=[wintypes.HANDLE,ctypes.POINTER(wintypes.DWORD)]
            handles = {}
            evidence = {"case": mode, "launcher": launcher, "identity_verified":False, "confirmed_exit": False, "active_processes": None, "generations": {}}
            try:
                if wrong_owner:
                    self.assertNotEqual(host.wait(timeout=20),0)
                    self.assertFalse(receipt.exists())
                    evidence["rejected_before_spawn"]=True
                    return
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
                # Compare the receipt with independent kernel observations while live.
                deadline=time.monotonic()+5
                while True:
                    proof=json.loads(receipt.read_text())
                    if proof.get("state")=="running": break
                    self.assertLess(time.monotonic(),deadline)
                    time.sleep(.05)
                chain=proof["identity_chain"]
                validate_chain(chain,os.getpid(),proof["host_pid"])
                self.assertEqual(proof["launcher_pid"],host.pid)
                self.assertEqual(chain[1]["pid"],host.pid)
                for index,item in enumerate(chain):
                    handle=kernel.OpenProcess(0x101000,False,item["pid"])
                    self.assertTrue(handle)
                    handles["identity_"+str(index)]=handle
                    self.assertEqual(str(creation_identity(handle)),item["creation_time"])
                if launcher=="trampoline":
                    self.assertNotEqual(host.pid,proof["host_pid"])
                self.assertEqual(proof["child_pid"],pids["parent"])
                self.assertEqual(str(creation_identity(handles["parent"])),proof["child_creation_time"])
                evidence.update(identity_verified=True,host_differs_from_launcher=host.pid!=proof["host_pid"],
                                chain_length=len(chain),launcher_matches=True,creation_times_match=True)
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
                evidence["generations"]={role:kernel.WaitForSingleObject(handle,0)==0 for role,handle in handles.items() if not role.startswith("identity_")}
                evidence["launcher_exited"]=kernel.WaitForSingleObject(handles["identity_1"],5000)==0
                evidence["host_exited"]=kernel.WaitForSingleObject(handles["identity_"+str(len(chain)-1)],5000)==0
                self.assertTrue(evidence["launcher_exited"])
                self.assertTrue(evidence["host_exited"])
                self.assertEqual(proof["identity_chain"],chain)
                self.assertEqual(proof["job_state"],"empty")
                self.assertEqual(proof["job_cleanup"]["active_processes"],0)
                self.assertEqual(proof["child_pid"],pids["parent"])
                self.assertTrue(proof["confirmed_exit"])
                self.assertEqual(proof["active_processes"],0)
                self.assertGreater(int(proof["child_creation_time"]),0)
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

    def test_base_python_cleans_three_generations(self):
        self._exercise("cancel_eof", "base")

    def test_explicit_trampoline_cleans_three_generations(self):
        self._exercise("cancel_eof", "trampoline")

    def test_wrong_owner_rejected_before_native_spawn(self):
        self._exercise("invalid_owner", "base", wrong_owner=True)


if __name__ == "__main__":
    unittest.main()
