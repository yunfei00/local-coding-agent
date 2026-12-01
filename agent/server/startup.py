"""Bounded, credential-free startup failures for the desktop data service."""

import json
import sqlite3
import sys
import traceback
from contextlib import contextmanager


class StartupFailure(ValueError):
    def __init__(self, stage: str, code: str, detail: str | None = None) -> None:
        super().__init__(detail or code)
        self.stage = stage
        self.code = code


@contextmanager
def startup_stage(stage: str, code: str):
    try:
        yield
    except StartupFailure:
        raise
    except Exception as error:
        if isinstance(error, PermissionError):
            code = "ACCESS_DENIED"
        elif isinstance(error, sqlite3.DatabaseError):
            code = getattr(error, "sqlite_errorname", None) or "SQLITE_ERROR"
        raise StartupFailure(stage, code, str(error)) from error


def report_startup_failure(error: StartupFailure) -> None:
    cause = error.__cause__ or error
    print("Traceback (startup, details redacted):", file=sys.stderr)
    for frame in traceback.extract_tb(cause.__traceback__):
        print(f"  {frame.name} ({frame.lineno})", file=sys.stderr)
    print(
        "LCA_AGENT_STARTUP_ERROR "
        + json.dumps({"stage": error.stage, "code": error.code, "exception": type(cause).__name__}),
        file=sys.stderr,
        flush=True,
    )
