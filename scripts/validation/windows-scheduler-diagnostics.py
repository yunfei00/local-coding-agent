"""Compare the real scheduled fixture with direct, equivalently scoped launches."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import time
import unittest
from unittest.mock import patch

from agent.tools import scheduled_program
from agent.tools.processes import ProcessManager
from agent.tools.windows_job import WindowsJob
from tests.test_scheduled_program import ScheduledProgramTests


def emit(**fields):
    print(json.dumps(fields), flush=True)


def resume(job, pid):
    result = original_resume(job, pid)
    emit(stage="resumed", pid=pid, job_member=job.contains(pid))
    return result


def probe(command, cwd, *, environment):
    env = None if environment == "inherited" else {
        key: value for key, value in os.environ.items() if key.upper() in scheduled_program.ENV_ALLOW
    }
    if environment == "module_path":
        env.update({key: value for key, value in os.environ.items() if key.upper() == "PSMODULEPATH"})
    elif environment == "native_paths":
        native_keys = {"PROGRAMFILES", "PROGRAMFILES(X86)", "PROGRAMW6432", "PROGRAMDATA", "ALLUSERSPROFILE",
                       "COMMONPROGRAMFILES", "COMMONPROGRAMFILES(X86)", "COMMONPROGRAMW6432"}
        env.update({key: value for key, value in os.environ.items() if key.upper() in native_keys})
    marker = Path(cwd) / "diagnostic-stage"
    marker.unlink(missing_ok=True)
    started = time.perf_counter()
    try:
        proc = subprocess.run(command, cwd=cwd, env=env, stdin=subprocess.DEVNULL,
                              capture_output=True, timeout=40, creationflags=subprocess.CREATE_NO_WINDOW)
    except subprocess.TimeoutExpired as exc:
        emit(stage="direct", shell=Path(command[0]).name, environment=environment,
             timed_out=True, checkpoint=marker.read_text() if marker.exists() else None,
             duration_ms=round((time.perf_counter() - started) * 1000),
             stdout_bytes=len(exc.stdout or b""), stderr_bytes=len(exc.stderr or b""))
    else:
        emit(stage="direct", shell=Path(command[0]).name, environment=environment,
             exit_code=proc.returncode, checkpoint=marker.read_text() if marker.exists() else None,
             duration_ms=round((time.perf_counter() - started) * 1000),
             stdout_bytes=len(proc.stdout), stderr_bytes=len(proc.stderr))


async def observe_cleanup(job, *args, **kwargs):
    if job.handle:
        emit(stage="before_cleanup", checkpoint=stage_file.read_text() if stage_file and stage_file.exists() else None)
    return await original_cleanup(job, *args, **kwargs)


async def observe_launch(manager, arguments, **kwargs):
    global stage_file
    argv = kwargs.get("argv")
    if not argv or Path(argv[0]).stem.lower() not in {"powershell", "pwsh"}:
        return await original_launch(manager, arguments, **kwargs)
    script = Path(argv[argv.index("-File") + 1])
    stage_file = script.with_name("diagnostic-stage")
    session = await original_launch(manager, arguments, **kwargs)
    await session.task
    emit(stage="scheduled_exit", state=session.state, exit_code=session.process.returncode,
         stdout_chars=len(session.stdout), stderr_chars=len(session.stderr),
         duration_ms=session.result().duration_ms,
         checkpoint=stage_file.read_text() if stage_file.exists() else None)
    cwd = script.parent
    for environment in ("module_path", "native_paths", "isolated", "inherited"):
        probe(argv, cwd, environment=environment)
    if (pwsh := shutil.which("pwsh.exe")) and Path(pwsh) != Path(argv[0]):
        probe([pwsh, *argv[1:]], cwd, environment="isolated")
    return session


original_resume = WindowsJob.resume
original_cleanup = WindowsJob.terminate_and_wait
original_launch = ProcessManager.launch
stage_file = None

if __name__ == "__main__":
    with patch.dict(os.environ, {"LCA_TEST_SCHEDULED_CHECKPOINT": "1"}), \
            patch.object(WindowsJob, "resume", resume), patch.object(WindowsJob, "terminate_and_wait", observe_cleanup), \
            patch.object(ProcessManager, "launch", observe_launch):
        result = unittest.TextTestRunner(verbosity=2).run(unittest.TestSuite([
            ScheduledProgramTests("test_windows_real_cmd_and_powershell"),
        ]))
    raise SystemExit(0 if result.wasSuccessful() else 1)
