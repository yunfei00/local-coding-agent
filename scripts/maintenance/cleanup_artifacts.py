"""Conservative cleanup of local, ignored development artifacts only."""
from __future__ import annotations

import argparse
import os
from pathlib import Path
import shutil
import stat
import subprocess
from dataclasses import dataclass
import sys

ROOT = Path(__file__).resolve().parents[2]
PROTECTED_BUILD = {"opencode-runtime", "agent-dist", "opencode-p0"}
PROTECTED_NAMES = {".git", "engine-execution.lock"}
DATA_ENV = ("LCA_DATA_DIR", "LCA_DESKTOP_DATA_DIR", "LCA_OPENCODE_BINARY", "LCA_PYTHON", "LCA_AGENT_EXECUTABLE")


@dataclass(frozen=True)
class Entry:
    path: Path
    size: int
    modified: float
    group: str
    reason: str = ""


def git(root: Path, *args: str, input_bytes: bytes | None = None, codes=(0,)) -> bytes:
    result = subprocess.run(["git", "-C", str(root), *args], input=input_bytes,
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False)
    if result.returncode not in codes:
        raise RuntimeError("Git check failed: " + result.stderr.decode(errors="replace"))
    return result.stdout


def inside(path: Path, root: Path) -> bool:
    return path == root or path.is_relative_to(root)


def related(path: Path, other: Path) -> bool:
    return inside(path, other) or inside(other, path)


def reparse(info: os.stat_result) -> bool:
    return stat.S_ISLNK(info.st_mode) or bool(
        getattr(info, "st_file_attributes", 0) & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0x400)
    )


def scan(path: Path) -> tuple[int, float, str]:
    """Never descend through a link, junction, nested repository or live lease."""
    total = 0
    latest = 0.0
    pending = [path]
    try:
        while pending:
            current = pending.pop()
            info = current.lstat()
            if reparse(info):
                return total, latest, "link/junction"
            if current.name.lower() in PROTECTED_NAMES:
                return total, latest, "nested Git repository or execution lock"
            latest = max(latest, info.st_mtime)
            if stat.S_ISDIR(info.st_mode):
                with os.scandir(current) as children:
                    pending.extend(Path(child.path) for child in children)
            elif stat.S_ISREG(info.st_mode):
                total += info.st_size
            else:
                return total, latest, "non-regular file"
    except OSError as exc:
        return total, latest, f"unreadable ({type(exc).__name__})"
    return total, latest, ""


def configured_paths(root: Path) -> list[Path]:
    paths = []
    for key in DATA_ENV:
        value = os.environ.get(key)
        if value:
            paths.append((root / value).resolve())
    return paths


def inventory(root: Path, keep_latest: int, include_release: bool = False) -> tuple[list[Entry], list[Entry]]:
    if Path(os.fsdecode(git(root, "rev-parse", "--show-toplevel")).strip()).resolve() != root:
        raise RuntimeError("Not the expected Git checkout root")
    for marker in ("agent", "desktop", "scripts", "pyproject.toml"):
        if not (root / marker).exists():
            raise RuntimeError("Not a Local Coding Agent checkout")
    tracked = [root / os.fsdecode(p) for p in git(root, "ls-files", "-z").split(b"\0") if p]
    protected = configured_paths(root)
    candidates, retained = [], []
    scopes = [root / "build", root / "validation-reports"]
    if include_release:
        scopes.append(root / "desktop" / "release")
    for scope in scopes:
        if not scope.exists():
            continue
        # Check each ancestor up to the checkout; never traverse redirected roots.
        if any(reparse(parent.lstat()) for parent in (scope, *scope.parents) if inside(parent, root)):
            raise RuntimeError(f"Refusing redirected scope: {scope}")
        if not scope.is_dir():
            raise RuntimeError(f"Not a directory: {scope}")
        entries = sorted(scope.iterdir())
        rels = [os.fsencode(p.relative_to(root).as_posix()) for p in entries]
        ignored = set(git(root, "check-ignore", "-z", "--stdin",
                          input_bytes=b"\0".join(rels) + b"\0" if rels else b"", codes=(0, 1)).split(b"\0"))
        scoped = []
        for path, rel in zip(entries, rels):
            reason = ""
            if scope.name == "build" and path.name.lower() in PROTECTED_BUILD:
                reason = "runtime / packaging / pinned validation dependency"
            elif path.name.lower() in {".keep", ".gitkeep", "keep", "cleanup-evidence"}:
                reason = "explicit preservation marker"
            elif rel not in ignored or any(related(path, file) for file in tracked):
                reason = "not Git-ignored or tracked by Git"
            elif any(related(path.resolve(), data) for data in protected):
                reason = "configured data or executable path"
            if reason:
                retained.append(Entry(path, 0, 0, "", reason))
                continue
            size, modified, reason = scan(path)
            # Preserve paired root report files together, and keep a release version together.
            group = path.name if path.is_dir() else path.stem
            if scope.name == "release":
                import re
                match = re.fullmatch(r"Local-Coding-Agent-(.+)-x64-(?:Setup|Portable)\.exe", path.name, re.I)
                if not match:
                    reason = reason or "not a versioned installer"
                else:
                    group = match.group(1)
            entry = Entry(path, size, modified, group, reason)
            if reason:
                retained.append(entry)
            else:
                scoped.append(entry)
        latest = {}
        for entry in scoped:
            latest[entry.group] = max(latest.get(entry.group, 0), entry.modified)
        keep = set(sorted(latest, key=lambda group: (latest[group], group), reverse=True)[:keep_latest])
        for entry in scoped:
            if entry.group in keep:
                retained.append(Entry(entry.path, entry.size, entry.modified, entry.group, "recent artifact group"))
            else:
                candidates.append(entry)
    return sorted(candidates, key=lambda item: item.size, reverse=True), retained


def gib(size: int) -> str:
    return f"{size / 1024**3:.2f} GiB"


def run(root: Path, keep_latest: int, preview_only: bool, include_release: bool) -> int:
    root = root.resolve(strict=True)
    candidates, retained = inventory(root, keep_latest, include_release)
    print(f"Checkout: {root}")
    print(f"Keep latest {keep_latest} eligible groups in each scope.")
    print("Protected / retained:")
    for entry in retained:
        print(f"  KEEP  {entry.path.relative_to(root)}  [{entry.reason}]")
    print("Proposed deletions (logical sizes; ignored local artifacts cannot be recovered from Git):")
    for entry in candidates:
        print(f"  {gib(entry.size):>12}  {entry.path.relative_to(root)}")
    print(f"Total proposed: {gib(sum(item.size for item in candidates))}, {len(candidates)} entries.")
    if preview_only or not candidates:
        print("No files deleted.")
        return 0
    print("Close all Local Coding Agent, OpenCode, build and validation processes first.")
    if input("Permanently delete ONLY the listed entries? Type CLEAN to confirm: ").strip() != "CLEAN":
        print("Cancelled. No files deleted.")
        return 0
    # Rebuild the entire plan after confirmation; changed candidates are not deleted.
    fresh, _ = inventory(root, keep_latest, include_release)
    if fresh != candidates:
        print("Artifact inventory changed. No files deleted. Run the preview again.", file=sys.stderr)
        return 1
    free_before = shutil.disk_usage(root).free
    removed, failed = 0, 0
    for item in candidates:
        try:
            # Refuse any newly introduced nested repo, link, active lock or changed size/time.
            if scan(item.path) != (item.size, item.modified, ""):
                raise RuntimeError("artifact changed after preview")
            if item.path.is_dir():
                shutil.rmtree(item.path)
            else:
                item.path.unlink()
            removed += 1
            print(f"Deleted: {item.path.relative_to(root)}")
        except (OSError, RuntimeError) as exc:
            failed += 1
            print(f"Skipped/failed: {item.path.relative_to(root)} ({exc})", file=sys.stderr)
    free_after = shutil.disk_usage(root).free
    print(f"Deleted {removed}, failed/skipped {failed}. Actual free-space change: {gib(free_after-free_before)}.")
    return int(failed != 0)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--keep-latest", type=int, default=3)
    parser.add_argument("--preview-only", action="store_true")
    parser.add_argument("--include-release", action="store_true")
    args = parser.parse_args()
    if not 0 <= args.keep_latest <= 100:
        parser.error("--keep-latest must be between 0 and 100")
    try:
        return run(ROOT, args.keep_latest, args.preview_only, args.include_release)
    except (OSError, RuntimeError, EOFError, KeyboardInterrupt) as exc:
        print(f"Cleanup stopped: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
