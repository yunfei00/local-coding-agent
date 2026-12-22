import json
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from types import SimpleNamespace
from unittest.mock import Mock, patch

from PIL import Image

from scripts.dev import computer_use as cu


class ComputerUseTests(unittest.TestCase):
    def setUp(self):
        self.args = SimpleNamespace(task="test", model="mock", steps=3)
        self.desktop = Mock()
        self.frame = Image.new("RGB", (2560, 1200))
        self.desktop.capture.return_value = ((20, 30, 2580, 1230), self.frame)
        self.click = dict(action="click", x=640, y=300)

    def test_reject_unsafe_inputs(self):
        for url in ("http://8.8.8.8", "http://user@127.0.0.1", "http://example.com"):
            with self.assertRaises(ValueError):
                cu.endpoint(url)
        for action in ({"action": "shell"}, {"action": "key", "key": "win+r"},
                       dict(self.click, x=True), dict(self.click, y=600),
                       dict(self.click, x=-1), dict(self.click, command="bad"),
                       {"action": "type", "text": "a\nb"}):
            with self.assertRaises(ValueError):
                cu.validate(action, (1280, 600))

    def test_loopback_vision_and_verification(self):
        replies = [self.click, dict(action="done", evidence="ok")]
        requests = []

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                requests.append((self.path, json.loads(self.rfile.read(int(self.headers["Content-Length"])))))
                self.send_response(200)
                self.end_headers()
                self.wfile.write(json.dumps({"message": {"content": json.dumps(replies.pop(0))}}).encode())

        with HTTPServer(("127.0.0.1", 0), Handler) as server:
            self.args.url = f"http://127.0.0.1:{server.server_port}"
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                self.assertIn("done", cu.run(self.args, self.desktop))
            finally:
                server.shutdown()
                thread.join()
        self.desktop.execute.assert_called_once_with(self.click, (1301, 631))
        self.assertEqual(len(requests), 2)
        self.assertEqual(requests[0][0], "/api/chat")
        msg = requests[1][1]["messages"][1]
        self.assertTrue(msg["images"][0].startswith("iVBOR"))
        self.assertEqual(json.loads(msg["content"])["previous_actions"], [self.click])

    def test_cancel_or_stale(self):
        with patch.object(cu, "plan", return_value=self.click):
            self.desktop.approve.return_value = False
            self.assertIn("取消", cu.run(self.args, self.desktop))
            self.desktop.approve.return_value = True
            self.desktop.capture.side_effect = [self.desktop.capture.return_value,
                                                ((0, 0, 2560, 1200), self.frame)]
            self.assertIn("变化", cu.run(self.args, self.desktop))
        self.desktop.execute.assert_not_called()

    def test_repeat_and_limit(self):
        with patch.object(cu, "plan", return_value=self.click), patch.object(cu.time, "sleep"):
            self.assertIn("重复", cu.run(self.args, self.desktop))
            self.assertEqual(self.desktop.execute.call_count, 2)
            self.args.steps = 1
            self.assertIn("上限", cu.run(self.args, self.desktop))
            self.assertEqual(self.desktop.execute.call_count, 3)

    def test_desktop_consent_before_network(self):
        import io
        request = dict(task="hello", model="vision", url="http://10.0.0.1:11434")
        args = cu.desktop_args(io.StringIO(json.dumps(request)))
        self.assertEqual(args.steps, 8)
        self.desktop.approve.return_value = False
        with patch.object(cu, "plan") as plan:
            self.assertIn("未发送", cu.run(args, self.desktop))
            plan.assert_not_called()
        for bad in (dict(request, url="http://8.8.8.8"), dict(request, task=" "),
                    dict(request, steps=500), dict(request, model=None)):
            with self.assertRaises(ValueError):
                cu.desktop_args(io.StringIO(json.dumps(bad)))
