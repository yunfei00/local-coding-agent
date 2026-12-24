"""Conservative cross-process engine execution gate.

A single atomic directory excludes all engine execution within one application
data directory. Never reclaim automatically: an orphan may still be executing.
"""
from pathlib import Path
import os
import json
import re
import uuid
from contextlib import contextmanager


class EngineLeaseOccupied(RuntimeError):
    pass


@contextmanager
def engine_lease(data_dir):
    root = Path(data_dir).resolve()
    root.mkdir(parents=True, exist_ok=True)
    lock = root / "engine-execution.lock"
    token = uuid.uuid4().hex
    try:
        lock.mkdir()
    except FileExistsError as exc:
        raise EngineLeaseOccupied("Engine execution lease occupied; verify previous execution stopped") from exc
    owner = lock / "owner"
    cleanup_uncertain = False
    try:
        owner.write_text(f"{os.getpid()}:{token}", encoding="ascii")
        yield
    except BaseException as exc:
        cleanup_uncertain = getattr(exc, "code", None) == "PROCESS_CLEANUP_FAILED"
        if cleanup_uncertain:
            try:
                with (lock / "diagnostic.json").open("x", encoding="utf-8") as file:
                    json.dump({"reason":"Python owned process cleanup unconfirmed"}, file)
            except OSError:
                pass  # retaining the owner is mandatory even if diagnostics fail
        raise
    finally:
        # Fail closed if ownership cannot be established.
        if not cleanup_uncertain and owner.is_file() and owner.read_text(encoding="ascii") == f"{os.getpid()}:{token}":
            owner.unlink()
            lock.rmdir()

def engine_owner_snapshot(data_dir):
    """A lock already present at data-service startup is not proof of liveness."""
    lock = Path(data_dir).resolve() / "engine-execution.lock"
    if not lock.exists():
        return None
    try:
        return (lock / "owner").read_text(encoding="ascii")
    except (OSError, UnicodeError):
        return ""


def engine_cleanup_blocked(data_dir, startup_owner=None):
    lock = Path(data_dir).resolve() / "engine-execution.lock"
    current = engine_owner_snapshot(data_dir)
    return current is not None and (
        not re.fullmatch(r"[1-9][0-9]*:[a-f0-9]{32}", current)
        or current == startup_owner or (lock / "diagnostic.json").exists())
