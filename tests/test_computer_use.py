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


    def integrated_run(self, actions, mode="confirm"):
        self.args.mode = mode
        self.args.desktop = True
        self.args.url = "http://127.0.0.1:11434"
        with patch.object(cu, "plan", side_effect=actions), patch.object(cu, "preview"), \
                patch.object(cu.time, "sleep"), patch("builtins.print"):
            return cu.run(self.args, self.desktop)

    def test_switch_contract(self):
        switch = dict(action="switch", target="notepad", result="42")
        self.assertEqual(cu.validate(switch, (1, 1), [], True), switch)
        with self.assertRaises(ValueError):
            cu.validate(switch, (1, 1))
        for bad in (dict(switch, result="abc"), dict(switch, target="cmd"),
                    dict(switch, extra="x"), dict(action="control", id="unknown")):
            with self.assertRaises(ValueError):
                cu.validate(bad, (1,1), [], True)

    def test_switch_requires_new_consent(self):
        self.desktop.controls.return_value = {}
        self.desktop.approve.side_effect = [True, False]
        result = self.integrated_run([dict(action="switch", target="notepad", result="42")])
        self.assertIn("未发送", result)
        self.desktop.choose.assert_called_once_with("notepad", "42")
        self.desktop.controls.assert_called_once()
        self.desktop.execute.assert_not_called()

    def test_observation_never_switches_or_executes(self):
        self.desktop.controls.return_value = {}
        result = self.integrated_run([dict(action="switch", target="choose")], "observe")
        self.assertIn("仅观察", result)
        self.desktop.choose.assert_not_called()
        self.desktop.execute.assert_not_called()

    def test_automatic_calculator_invoke(self):
        item = dict(point=(135, 172), pid=47, element=Mock(), role="Button")
        self.desktop.controls.return_value = {"num1Button": item}
        self.desktop.calculator.return_value = True
        actions = [dict(action="control", id="num1Button"), dict(action="done", evidence="1")]
        self.assertIn("done", self.integrated_run(actions, "calculator"))
        item["element"].iface_invoke.Invoke.assert_called_once()
        self.desktop.approve.assert_called_once()
        self.desktop.execute.assert_not_called()
        self.assertEqual(self.desktop.calculator.call_count, 2)

    def test_untrusted_process_requires_approval(self):
        item = dict(point=(135, 172), pid=47, element=Mock(), role="Button")
        self.desktop.controls.return_value = {"num1Button": item}
        self.desktop.calculator.return_value = False
        self.desktop.approve.side_effect = [True, False]
        self.assertIn("取消", self.integrated_run([dict(action="control", id="num1Button")], "calculator"))
        self.desktop.execute.assert_not_called()
        item["element"].iface_invoke.Invoke.assert_not_called()

    def test_changed_control_aborts(self):
        item = dict(point=(135, 172), pid=47, element=Mock(), role="Button")
        self.desktop.controls.side_effect = [{"c7":item},{"c7":dict(item, pid=48)}]
        self.assertIn("变化", self.integrated_run([dict(action="control", id="c7")]))
        self.desktop.execute.assert_not_called()

    def test_preview_protocol(self):
        with patch("builtins.print") as output:
            cu.preview(self.frame)
        import io
        import base64
        prefix, encoded = output.call_args.args[0].split(":")
        self.assertEqual(prefix, "@frame")
        thumb = Image.open(io.BytesIO(base64.b64decode(encoded)))
        self.assertLessEqual(thumb.width, 480)
        self.assertLessEqual(thumb.height, 270)

    def test_bounded_scroll_always_requires_consent(self):
        scroll = dict(action="scroll", x=20, y=60, ticks=-3)
        self.assertEqual(cu.validate(scroll, (120, 80), [], True), scroll)
        for bad in (dict(scroll, ticks=0), dict(scroll, ticks=6), dict(scroll, ticks=True),
                    dict(scroll, y=80), dict(scroll, x=-1)):
            with self.assertRaises(ValueError):
                cu.validate(bad, (120, 80), [], True)
        self.desktop.controls.return_value = {}
        self.desktop.approve.side_effect = [True, False]
        self.assertIn("取消", self.integrated_run([scroll], "calculator"))
        self.desktop.execute.assert_not_called()

    def test_switch_result_reaches_next_observation(self):
        self.desktop.controls.return_value = {}
        switch = dict(action="switch", target="notepad", result="42")
        with patch.object(cu, "plan", side_effect=[switch, dict(action="done", evidence="ok")]) as model, \
                patch.object(cu, "preview"), patch("builtins.print"):
            self.args.desktop = True
            self.args.url = "http://127.0.0.1:11434"
            cu.run(self.args, self.desktop)
            self.assertEqual(model.call_args_list[1].args[2], [switch])
        self.assertEqual(self.desktop.approve.call_count, 2)
