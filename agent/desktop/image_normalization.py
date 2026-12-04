"""Decode a single chat attachment from a binary pipe, without profile access."""
from __future__ import annotations

import io
import json
import math
import sys

from PIL import Image, ImageOps, UnidentifiedImageError

MAX_INPUT = 50 * 1024 * 1024
MAX_SOURCE_PIXELS = 64_000_000
MAX_SOURCE_SIDE = 32_768
MAX_PIXELS = 16_000_000
MAX_SIDE = 8192


def check_source_dimensions(width: int, height: int) -> None:
    if min(width, height) < 1 or max(width, height) > MAX_SOURCE_SIDE or width * height > MAX_SOURCE_PIXELS:
        raise ValueError("PIXELS")


def inspect_webp(data: bytes) -> None:
    def integer(start: int, end: int) -> int:
        return int.from_bytes(data[start:end], "little")

    end = integer(4, 8) + 8
    if end > len(data):
        raise ValueError("DAMAGED")
    offset = 12
    has_frame = False
    for _ in range(1024):
        if offset == end and has_frame:
            return
        if offset + 8 > end:
            break
        kind = data[offset:offset + 4]
        size = integer(offset + 4, offset + 8)
        start = offset + 8
        offset = start + size + (size & 1)
        if offset > end:
            break
        if kind in {b"ANIM", b"ANMF"}:
            raise ValueError("ANIMATED")
        if kind == b"VP8X" and size == 10:
            if data[start] & 0x02:
                raise ValueError("ANIMATED")
            check_source_dimensions(integer(start + 4, start + 7) + 1, integer(start + 7, start + 10) + 1)
        if kind == b"VP8 " and size >= 10 and data[start + 3:start + 6] == b"\x9d\x01\x2a":
            check_source_dimensions(integer(start + 6, start + 8) & 0x3fff, integer(start + 8, start + 10) & 0x3fff)
            has_frame = True
        if kind == b"VP8L" and size >= 5 and data[start] == 0x2f:
            packed = integer(start + 1, start + 5)
            check_source_dimensions((packed & 0x3fff) + 1, ((packed >> 14) & 0x3fff) + 1)
            has_frame = True
    raise ValueError("DAMAGED")


def normalized_image(data: bytes) -> tuple[dict[str, int], Image.Image]:
    if not data:
        raise ValueError("DAMAGED")
    if len(data) > MAX_INPUT:
        raise ValueError("BYTES")
    webp = data.startswith(b"RIFF") and data[8:12] == b"WEBP"
    if webp:
        inspect_webp(data)
    try:
        with Image.open(io.BytesIO(data), formats=["JPEG", "WEBP", "BMP", "GIF"]) as image:
            width, height = image.size
            check_source_dimensions(width, height)
            if getattr(image, "is_animated", False):
                raise ValueError("ANIMATED")
            if image.format == "GIF":
                raise ValueError("FORMAT")
            factor = min(1, MAX_SIDE / max(width, height), math.sqrt(MAX_PIXELS / (width * height)))
            target = (max(1, int(width * factor)), max(1, int(height * factor)))
            if image.getexif().get(274) in {5, 6, 7, 8}:
                target = target[::-1]
            if image.format == "JPEG" and factor < 1:
                image.draft("RGB", (math.ceil(width * factor), math.ceil(height * factor)))
            oriented = ImageOps.exif_transpose(image)
            oriented.thumbnail(target, Image.Resampling.LANCZOS)
            transparent = "A" in oriented.getbands() or "transparency" in oriented.info
            result = oriented.convert("RGBA" if transparent else "RGB")
            result.info.clear()
            return {"width": width, "height": height}, result
    except Image.DecompressionBombError as exc:
        raise ValueError("PIXELS") from exc
    except UnidentifiedImageError as exc:
        supported_header = webp or data.startswith((b"BM", b"\xff\xd8"))
        raise ValueError("DAMAGED" if supported_header else "FORMAT") from exc
    except (OSError, SyntaxError) as exc:
        raise ValueError("DAMAGED") from exc


def main() -> None:
    try:
        source, pixels = normalized_image(sys.stdin.buffer.read(MAX_INPUT + 1))
    except ValueError as exc:
        print(str(exc), file=sys.stderr)
        raise SystemExit(1) from None
    with pixels:
        sys.stdout.buffer.write(json.dumps(source).encode("ascii") + b"\n")
        pixels.save(sys.stdout.buffer, format="PNG", compress_level=1)


if __name__ == "__main__":
    main()
