"""Run with Python and pass a receipt filename and a verification marker."""
import sys
from pathlib import Path

if len(sys.argv) != 3:
    raise SystemExit("Usage: python receipt.py RECEIPT MARKER")

target, marker = sys.argv[1:]
Path(target).write_text(marker + "\n", encoding="utf-8")
print(marker)
print("fixture stderr", file=sys.stderr)
