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
        self.desktop.controls.side_effect = [{"c7":item},{"c7":dict(item, pid=48)}] * 3
        self.assertIn("变化", self.integrated_run([dict(action="control", id="c7")] * 3))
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

    def test_stale_action_is_discarded_and_next_proposal_reapproved(self):
        self.desktop.controls.return_value = {}
        second = dict(self.click, x=41)
        with patch.object(cu, "stable", side_effect=[False,True]):
            result = self.integrated_run([self.click, second, dict(action="done", evidence="ok")])
        self.assertIn("done", result)
        self.desktop.execute.assert_called_once_with(second, (103,631))
        self.assertEqual(self.desktop.approve.call_count, 3)

    def test_window_return_requires_new_screenshot_consent(self):
        self.desktop.controls.return_value = {}
        self.desktop.approve.side_effect = [True,False]
        result = self.integrated_run([dict(action="switch", target="w1")])
        self.assertIn("未发送", result)
        self.desktop.revisit.assert_called_once_with("w1")
        self.desktop.choose.assert_not_called()

    def test_dialog_does_not_inherit_screen_consent(self):
        self.desktop.controls.return_value = {}
        self.desktop.follow_dialog.side_effect = [False,False,True]
        self.desktop.approve.side_effect = [True,True,False]
        result = self.integrated_run([self.click])
        self.assertIn("未发送", result)
        self.desktop.controls.assert_called_once()

    def test_only_registered_targets(self):
        action = dict(action="switch", target="app1")
        targets = {"app1":"test.exe"}
        self.assertEqual(cu.validate(action,(1,1),[],True,targets),action)
        for bad in [dict(action,target="app2"),dict(action,target="test.exe"),
                    dict(action,args="--other"),dict(action,target="w1")]:
            with self.assertRaises(ValueError):
                cu.validate(bad,(1,1),[],True,targets)

    def test_executable_change_and_no_shell(self):
        import tempfile
        with tempfile.TemporaryDirectory() as tmp, patch.object(cu.subprocess,"Popen") as spawn:
            exe = cu.Path(tmp) / "example program.exe"
            exe.write_bytes(b"example")
            stamp = cu.executable_stamp(exe)
            cu.launch_allowed(stamp)
            self.assertEqual(spawn.call_args.args, ([str(exe.resolve())],))
            self.assertIs(spawn.call_args.kwargs["shell"], False)
            exe.write_bytes(b"changed file")
            with self.assertRaises(RuntimeError):
                cu.launch_allowed(stamp)
            spawn.assert_called_once()
            with self.assertRaises(ValueError):
                cu.executable_stamp(cu.Path(tmp) / "other.cmd")

    def test_one_shot_approval_expires_before_next_request(self):
        desk = cu.Windows.__new__(cu.Windows)
        desk.launch_once = {"app1"}
        desk.apps = {"app1":"stamp"}
        desk.check = Mock()
        desk.stopped = Mock()
        desk.stopped.wait.return_value = False
        desk.stopped.is_set.return_value = False
        desk.pick = Mock(return_value=True)
        with patch.object(cu,"launch_allowed") as launch, patch("builtins.print"):
            desk.choose("app1")
            desk.choose("app1")
            launch.assert_called_once_with("stamp")

    def test_dialog_owner_and_process_guard(self):
        desk = cu.Windows.__new__(cu.Windows)
        desk.gui, desk.check, desk.stopped = Mock(), Mock(), threading.Event()
        desk.hwnd, desk.identity, desk.parents = 10,(4,123),[]
        desk.process = Mock(return_value=(4,123))
        desk.gui.GetForegroundWindow.return_value = 11
        desk.gui.GetWindow.return_value = 10
        desk.gui.GetClassName.return_value = "#32770"
        self.assertTrue(desk.follow_dialog())
        desk.gui.GetForegroundWindow.return_value = 10
        self.assertTrue(desk.follow_dialog())
        desk.gui.GetForegroundWindow.return_value = 12
        desk.gui.GetWindow.return_value = 99
        with self.assertRaises(RuntimeError):
            desk.follow_dialog()
        desk.process.return_value = (5,567)
        with self.assertRaises(RuntimeError):
            desk.follow_dialog()

    def test_window_identity_change_rejected(self):
        desk = cu.Windows.__new__(cu.Windows)
        desk.check, desk.gui = Mock(), Mock()
        desk.saved = {"w1":(10, (4,123), "title","cls")}
        desk.process = Mock(return_value=(4,123))
        desk.gui.GetWindowText.return_value = "new title"
        with self.assertRaises(RuntimeError):
            desk.revisit("w1")
        desk.gui.SetForegroundWindow.assert_not_called()

    def test_dialog_during_inference_discards_proposal(self):
        self.desktop.controls.return_value = {}
        self.desktop.follow_dialog.side_effect = [False,True,False]
        self.desktop.approve.side_effect = [True,False]
        self.assertIn("未发送", self.integrated_run([self.click]))
        self.desktop.execute.assert_not_called()

    def test_alias_keeps_title_local(self):
        desk = cu.Windows.__new__(cu.Windows)
        desk.gui = Mock()
        desk.gui.GetWindowText.return_value = "private title"
        desk.gui.GetClassName.return_value = "Example"
        desk.saved, desk.args = {}, SimpleNamespace(targets={})
        desk.hwnd, desk.identity, desk.alias = 91,(10,11),"editor"
        desk.reusable = True
        with patch("builtins.print"):
            desk.remember_window()
            desk.remember_window()
        self.assertEqual(desk.args.targets, {"w1":"editor"})
        self.assertEqual(desk.args.current_window, "w1")

    def test_dialog_transition_budget(self):
        self.desktop.controls.return_value = {}
        self.desktop.follow_dialog.return_value = True
        self.assertIn("超过限制", self.integrated_run([self.click]*3))
        self.desktop.execute.assert_not_called()

    def test_model_receives_ids_and_recovery_notice(self):
        import io
        data = dict(task="switch", model="mock", url="http://127.0.0.1:11434")
        args = cu.desktop_args(io.StringIO(json.dumps(data)))
        args.controls = []
        args.targets["app1"] = "example.exe"
        args.current_window = "w1"
        args.recovery = "画面发生变化"
        reply = dict(action="switch",target="app1")
        with patch.object(cu.http.client, "HTTPConnection") as connection:
            response = connection.return_value.getresponse.return_value
            response.status = 200
            response.read.return_value = json.dumps({"message":{"content":json.dumps(reply)}})
            self.assertEqual(cu.plan(args, Image.new("RGB",(10,10)), []),reply)
            body = json.loads(connection.return_value.request.call_args.args[2])
            context = json.loads(body["messages"][1]["content"])
            self.assertEqual(context["targets"],args.targets)
            self.assertEqual(context["recovery"],args.recovery)
            self.assertEqual(context["current_window"],"w1")
