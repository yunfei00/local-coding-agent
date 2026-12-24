"""Short-lived Windows process owner for the pinned native OpenCode server.

The Electron parent owns the lease. This helper owns the Windows Job. EOF on
its private stdin means stop (including Electron crash). A root exit alone
never produces a clean receipt.
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import threading

from agent.tools.windows_job import WindowsJob
from agent.tools.windows_process_identity import bind_host, creation_identity


def run_owned(argv, cwd, receipt_path, token, owner_pid):
    """Only called by the native host launcher (or isolated Windows tests)."""
    if os.name != "nt":
        raise RuntimeError("Windows Job ownership required")
    # Bind before starting any native process. Allocation/ancestry failure
    # leaves no valid cleanup receipt and callers retain their lock.
    with bind_host(owner_pid) as chain:
        return _run_bound(argv, cwd, Path(receipt_path), token, chain)


def _run_bound(argv, cwd, receipt_path, token, chain):
    stop = threading.Event()
    child = job = None
    state = {"token":token, "host_pid":os.getpid(), "owner_pid":chain[0]["pid"],
             "launcher_pid":chain[1]["pid"],"identity_chain":chain,"identity_verified":True,
             "job_state":"not_started",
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
            write_state(child_pid=child.pid, child_creation_time=str(creation_identity(child._handle)))
            job = WindowsJob(child.pid)
            if not job.contains(child.pid):
                raise RuntimeError("Native child Job membership unconfirmed")
            write_state(job_state="assigned")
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
                write_state(job_state="empty", job_cleanup=job.last_cleanup)
            elif child is not None:
                # Job assignment never completed; the original process is still
                # suspended and therefore cannot have started descendants.
                child.kill()
                child.wait(timeout=5)
                write_state(job_state="suspended_terminated")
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
    parser.add_argument("--owner-pid", type=int, required=True)
    args = parser.parse_args()
    if not all(Path(value).is_absolute() for value in (args.binary,args.cwd,args.receipt)):
        parser.error("absolute paths required")
    if len(args.token) != 32 or any(c not in "0123456789abcdef" for c in args.token):
        parser.error("invalid owner token")
    raise SystemExit(run_owned([args.binary,"serve","--hostname","127.0.0.1","--port","0"],
                               args.cwd,args.receipt,args.token,args.owner_pid))


if __name__ == "__main__":
    main()
