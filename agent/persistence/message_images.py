import re


def valid_image_references(images, binding):
    def hex_id(value, size):
        return isinstance(value, str) and len(value) == size and re.fullmatch(r"[a-f0-9]+", value)

    if not hex_id(binding, 64) or not isinstance(images, list) or not 1 <= len(images) <= 4:
        return False
    total = 0
    seen = set()
    for image in images:
        if not isinstance(image, dict) or set(image) != {"id", "name", "mime", "width", "height", "size", "sha256"}:
            return False
        identifier, name, mime = image["id"], image["name"], image["mime"]
        if not hex_id(identifier, 32) or identifier in seen or not hex_id(image["sha256"], 64):
            return False
        if not isinstance(name, str) or not name or len(name) > 140 or mime not in ("image/png", "image/jpeg"):
            return False
        width, height, size = image["width"], image["height"], image["size"]
        if any(type(value) is not int or not 1 <= value <= 8192 for value in (width, height)):
            return False
        if width * height > 16_000_000 or type(size) is not int or not 1 <= size <= 3 * 1024 * 1024:
            return False
        seen.add(identifier)
        total += size
    return total <= 6 * 1024 * 1024
