"""Check version-controlled text without mistaking source syntax for corruption."""

import re
import subprocess
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
TEXT_SUFFIXES = {
    ".cjs", ".css", ".csv", ".html", ".ini", ".js", ".json", ".jsonc", ".jsx",
    ".lock", ".md", ".mjs", ".ps1", ".psm1", ".py", ".rst", ".sh", ".sql", ".svg",
    ".toml", ".ts", ".tsx", ".txt", ".xml", ".yaml", ".yml",
}
TEXT_NAMES = {".editorconfig", ".gitattributes", ".gitignore", ".npmrc", "license", "makefile"}
MOJIBAKE = re.compile(r"锟斤拷|鏂囦欢|绯荤粺|鐢ㄦ埛|寮€鍙|(?:[\u00e4-\u00e9][\u0080-\u00bf]{2}){2,}")
QUESTION_RUNS = re.compile(r"\?{3,}")


def problems(path: Path, raw: bytes):
    try:
        decoded = raw.decode("utf-8")
    except UnicodeDecodeError as error:
        yield 1, f"invalid UTF-8 at byte {error.start}"
        return
    if decoded.startswith("\ufeff") and path.suffix.lower() not in {".ps1", ".psm1"}:
        yield 1, "unexpected UTF-8 BOM"
    fence = None
    for number, line in enumerate(decoded.splitlines(), 1):
        if path.suffix.lower() == ".md":
            start = re.match(r"^ {0,3}(`{3,}|~{3,})", line)
            if start:
                marker = start.group(1)
                if fence is None:
                    fence = marker
                elif marker.startswith(fence):
                    fence = None
                continue
            if fence is None:
                prose = re.sub(r"`[^`]*`|\]\([^)]*\)", "", line)
                if QUESTION_RUNS.search(prose) and (prose.count("?") >= 6 or re.fullmatch(r"[# >|*-]*\?{3,}[ .]*", prose)):
                    yield number, "ASCII question marks replacing prose"
        if path.parts[:2] == ("tests", "fixtures") or path.name == "check_text_encoding.py":
            continue
        if "\ufffd" in line:
            yield number, "Unicode replacement character"
        if MOJIBAKE.search(line):
            yield number, "known UTF-8 mojibake pattern"


def main() -> int:
    tracked = subprocess.check_output(["git", "ls-files", "-z"], cwd=ROOT).decode("utf-8")
    failures = count = 0
    for name in filter(None, tracked.split("\0")):
        path = Path(name)
        if path.name.lower() not in TEXT_NAMES and path.suffix.lower() not in TEXT_SUFFIXES:
            continue
        file = ROOT / path
        if not file.is_file():
            continue
        count += 1
        for line, issue in problems(path, file.read_bytes()):
            failures += 1
            print(f"{path.as_posix()}:{line}: {issue}")
    print(f"Text encoding: {count} files, {failures} findings")
    return int(failures > 0)


if __name__ == "__main__":
    raise SystemExit(main())
