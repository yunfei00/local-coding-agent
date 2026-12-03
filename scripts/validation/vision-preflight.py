"""Read independent synthetic pixels with the only authorized Ollama model."""
import base64
import io
import json
import secrets
import time
from pathlib import Path
from urllib.request import Request, urlopen

from PIL import Image, ImageDraw, ImageFont


def fixture(color="blue", shape="rectangle"):
    code = str(secrets.randbelow(9000) + 1000)
    image = Image.new("RGB", (640, 400), "white")
    canvas = ImageDraw.Draw(image)
    canvas.text((35, 24), code, fill="black", font=ImageFont.load_default(size=110))
    getattr(canvas, shape)((100, 190, 410, 350), fill=color)
    output = io.BytesIO()
    image.save(output, format="PNG")
    return code, output.getvalue()


def run():
    base = "http://127.0.0.1:11435"
    model = "gemma4:31b"
    prompt = "Read the large four-digit code and identify the color and shape. Return only the code, color, and shape in English."
    report = {}
    for native, route in [(True, "/api/chat"), (False, "/v1/chat/completions")]:
        code, pixels = fixture()
        encoded = base64.b64encode(pixels).decode("ascii")
        message = {"role": "user", "content": prompt, "images": [encoded]} if native else {
            "role": "user", "content": [{"type": "text", "text": prompt},
            {"type": "image_url", "image_url": {"url": f"data:image/png;base64,{encoded}"}}],
        }
        body = {"model": model, "messages": [message], "stream": False}
        body.update({"think": False, "options": {"num_predict": 384, "temperature": 0}} if native else {"max_tokens": 1024, "temperature": 0})
        started = time.monotonic()
        proof = report[route] = {"status": "FAIL", "model": model, "requests": 1, "image_bytes": len(pixels)}
        try:
            with urlopen(Request(base + route, json.dumps(body).encode(),
                                 {"Content-Type": "application/json"}), timeout=220) as response:
                data = json.load(response)
            reply = (data["message"] if native else data["choices"][0]["message"])["content"].strip()
            checks = {"code": code in reply, "color": "blue" in reply.lower(), "shape": "rectangle" in reply.lower()}
            proof.update(status="PASS" if all(checks.values()) else "FAIL", checks=checks,
                         synthetic_code=code, reply=reply[:160], usage=data.get("usage"))
        except Exception as error:
            proof["error"] = type(error).__name__
        proof["seconds"] = round(time.monotonic() - started, 2)
        print(json.dumps(proof), flush=True)
    destination = Path("validation-reports/v2.3.0-vision-preflight.json")
    destination.parent.mkdir(exist_ok=True)
    destination.write_text(json.dumps(report, indent=2), encoding="utf-8")
    return all(item["status"] == "PASS" for item in report.values())


if __name__ == "__main__":
    raise SystemExit(0 if run() else 1)
