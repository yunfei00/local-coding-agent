"""Short-lived Windows process owner for the pinned native OpenCode server.

The Electron parent owns the lease. This helper owns the Windows Job. EOF on
its private stdin means stop (including Electron crash). A root exit alone
never produces a clean receipt.
"""
from __future__ import annotations

import argparse
import ctypes
from ctypes import wintypes
import json
import os
from pathlib import Path
import subprocess
import sys
import threading
import time

from agent.tools.windows_job import WindowsJob


def _creation_identity(handle):
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.GetProcessTimes.argtypes = [wintypes.HANDLE] + [ctypes.POINTER(wintypes.FILETIME)] * 4
    fields = [wintypes.FILETIME() for _ in range(4)]
    if not kernel.GetProcessTimes(int(handle), *(ctypes.byref(value) for value in fields)):
        raise ctypes.WinError(ctypes.get_last_error())
    return (fields[0].dwHighDateTime << 32) | fields[0].dwLowDateTime


def run_owned(argv, cwd, receipt_path, token):
    """Only called by the native host launcher (or isolated Windows tests)."""
    if os.name != "nt":
        raise RuntimeError("Windows Job ownership required")
    receipt_path = Path(receipt_path)
    stop = threading.Event()
    child = job = None
    state = {"token":token, "host_pid":os.getpid(), "host_started_ns":time.time_ns(),
             "state":"starting", "confirmed_exit":False, "active_processes":None}

    def write_state(**updates):
        state.update(updates)
        temp = receipt_path.with_suffix(".tmp")
        # Unique filename allocated by Electron; no old receipt can be consumed.
        with temp.open("x", encoding="utf-8") as file:
            json.dump(state, file)
            file.flush()
            os.fsync(file.fileno())
        os.replace(temp, receipt_path)

    def listen():
        try:
            os.read(sys.stdin.fileno(), 1)
        finally:
            stop.set()

    write_state()
    threading.Thread(target=listen, daemon=True).start()
    try:
        if not stop.is_set():
            child = subprocess.Popen(argv, cwd=cwd, stdin=subprocess.DEVNULL,
                                     stdout=sys.stdout, stderr=sys.stderr,
                                     creationflags=subprocess.CREATE_NO_WINDOW |
                                                   subprocess.CREATE_NEW_PROCESS_GROUP | 4)
            write_state(child_pid=child.pid, child_creation_time=_creation_identity(child._handle))
            job = WindowsJob(child.pid)
            job.resume(child.pid)
            write_state(state="running")
            while child.poll() is None and not stop.wait(.05):
                pass
    except Exception as exc:
        # No command lines, credentials or configuration in ownership evidence.
        write_state(error=type(exc).__name__)
    finally:
        try:
            if job is not None:
                job.terminate_and_wait_sync()
                if not job.last_cleanup.get("confirmed_exit") or job.last_cleanup.get("active_processes") != 0:
                    raise RuntimeError("Job exit cannot be confirmed")
                child.wait(timeout=5)
            elif child is not None:
                # Job assignment never completed; the original process is still
                # suspended and therefore cannot have started descendants.
                child.kill()
                child.wait(timeout=5)
            write_state(state="clean", confirmed_exit=True, active_processes=0)
        except Exception as exc:
            write_state(state="unknown", error=type(exc).__name__,
                        job_cleanup=job.last_cleanup if job is not None else {})
        finally:
            if job is not None:
                job.close()
    return 0 if state["state"] == "clean" else 2


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--binary", required=True)
    parser.add_argument("--cwd", required=True)
    parser.add_argument("--receipt", required=True)
    parser.add_argument("--token", required=True)
    args = parser.parse_args()
    if not all(Path(value).is_absolute() for value in (args.binary,args.cwd,args.receipt)):
        parser.error("absolute paths required")
    if len(args.token) != 32 or any(c not in "0123456789abcdef" for c in args.token):
        parser.error("invalid owner token")
    raise SystemExit(run_owned([args.binary,"serve","--hostname","127.0.0.1","--port","0"],
                               args.cwd,args.receipt,args.token))


if __name__ == "__main__":
    main()
