import json
import io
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
            request = {"task": "test", "model": "mock", "url": f"http://127.0.0.1:{server.server_port}",
                       "num_ctx": 8192, "num_predict": 512, "temperature": 0.25, "think": False}
            self.args = cu.desktop_args(io.StringIO(json.dumps(request)))
            self.args.desktop = False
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
        for _, body in requests:
            self.assertEqual(body["options"], {"num_ctx": 8192, "num_predict": 512, "temperature": 0.25})
            self.assertIs(body["think"], False)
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
        request = dict(task="hello", model="vision", url="http://10.0.0.1:11434")
        args = cu.desktop_args(io.StringIO(json.dumps(request)))
        self.assertEqual(args.steps, 8)
        self.desktop.approve.return_value = False
        with patch.object(cu, "plan") as plan:
            self.assertIn("未发送", cu.run(args, self.desktop))
            plan.assert_not_called()
        for bad in (dict(request, url="http://8.8.8.8"), dict(request, task=" "),
                    dict(request, steps=500), dict(request, model=None), dict(request, num_ctx=True),
                    dict(request, num_ctx=1024, num_predict=1024), dict(request, think="false"),
                    dict(request, temperature=3)):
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

    def audited(self, replies, mode="confirm", **options):
        self.args.mode = mode
        self.args.desktop = True
        self.args.url = "http://127.0.0.1:11434"
        self.args.options = options
        self.args.export_report = True
        with patch.object(cu, "plan", side_effect=replies) as model, patch.object(cu, "preview"), \
                patch.object(cu.time,"sleep"), patch("builtins.print"):
            result = cu.audited_run(self.args, self.desktop)
        self.desktop.export.assert_called_once()
        return result, model

    def test_zoom_at_boundaries_rebases_native_click(self):
        self.desktop.controls.return_value = {}
        zoom = dict(action="zoom",x=1279,y=599)
        click = dict(action="click",x=1279,y=899)
        self.assertEqual(cu.validate(zoom,(1280,600),[],True),zoom)
        with self.assertRaises(ValueError):
            cu.validate(dict(zoom,x=1280),(1280,600),[],True)
        result, model = self.audited([zoom,click,dict(action="done",evidence="ok")])
        self.assertEqual(model.call_args_list[1].args[1].size,(1280,900))
        self.assertEqual(self.desktop.execute.call_args.args[1],(2579,1229))
        self.assertEqual(self.args.audit["zooms"],1)
        self.assertIn("done",result)

    def test_zoom_cannot_type_or_repeat(self):
        self.desktop.controls.return_value = {}
        with self.assertRaises(ValueError):
            self.audited([dict(action="zoom",x=1,y=1),dict(action="type",text="unsafe")])
        self.desktop.execute.assert_not_called()
        self.assertEqual(self.args.audit["outcome"],"error")

    def test_password_is_never_read(self):
        item = Mock()
        item.element_info.element.CurrentIsPassword = True
        self.assertEqual(cu.text_snapshot(item,"Edit"),"")
        item.element_info.element.CurrentIsPassword = False
        item.iface_value.CurrentValue = "  checked  "
        self.assertEqual(cu.text_snapshot(item,"Edit"),"checked")

    def test_ocr_phrase_and_numeric_boundaries(self):
        words = [dict(text="Hello",line=1),dict(text="123",line=1)]
        self.assertEqual(cu.local_match("Hello 123",[],words),"OCR")
        self.assertFalse(cu.local_match("23",[{"text":"123"}],words))
        self.assertEqual(cu.local_match("完成",[],[dict(text=t,line=2) for t in "完成"]),"OCR")

    def test_local_watch_without_model(self):
        item = dict(point=(30,50),role="Text",text="PASS")
        self.desktop.controls.side_effect = [{},{"c1":item},{"c1":item}]
        result, model = self.audited([],mode="watch",text=True,expected="PASS")
        model.assert_not_called()
        self.desktop.execute.assert_not_called()
        self.assertIn("UIA",result)
        self.assertEqual(self.args.audit["verification"],"UIA")

    def test_watch_timeout_without_model(self):
        self.desktop.controls.return_value = {}
        with patch.object(cu.time,"monotonic",side_effect=[0,0,10,10,11]):
            result,model = self.audited([],mode="watch",text=True,expected="PASS",seconds=5)
        model.assert_not_called()
        self.assertIn("超时",result)

    def test_ocr_single_call_when_pixels_identical(self):
        self.desktop.controls.return_value = {}
        with patch.object(cu,"local_ocr",return_value=[dict(text="123",x=100,y=50)]) as engine:
            result,_ = self.audited([self.click,dict(action="done",evidence="ok")],ocr="engine",expected="999")
        engine.assert_called_once()
        self.assertIn("未命中",result)
        self.assertEqual(self.args.audit["outcome"],"unverified")
        self.assertEqual(self.args.words[0]["x"],50)

    def test_tab_automation_requires_stable_runtime_id(self):
        item = dict(point=(30,50),role="TabItem",pid=9,safe_nav=True,runtime=(5,1),element=Mock())
        self.desktop.controls.side_effect = [{"c1":item},{"c1":dict(item,runtime=(5,2))}]
        result,_ = self.audited([dict(action="control",id="c1")],mode="navigate")
        self.assertIn("身份变化",result)
        item["element"].iface_selection_item.Select.assert_not_called()

    def test_automatic_navigation_and_input_confirmation(self):
        item = dict(point=(30,50),role="TabItem",pid=9,safe_nav=True,runtime=(5,1),element=Mock())
        edit = dict(item,role="Edit",runtime=(5,2),element=Mock())
        self.desktop.controls.return_value = {"c1":item,"c2":edit}
        self.desktop.approve.side_effect = [True,False]
        result,_ = self.audited([dict(action="control",id="c1"),dict(action="control",id="c2"),
                                 dict(action="type",text="private")],mode="navigate")
        item["element"].iface_selection_item.Select.assert_called_once()
        edit["element"].element_info.element.SetFocus.assert_called_once()
        self.desktop.execute.assert_not_called()
        self.assertIn("取消",result)
        self.assertEqual(len(self.args.audit["actions"]),2)

    def test_report_excludes_sensitive_input_and_refuses_overwrite(self):
        import tempfile
        self.desktop.controls.return_value = {}
        self.args.task = "private-task"
        self.audited([dict(action="type",text="private-value"),dict(action="done",evidence="private-output")])
        with tempfile.TemporaryDirectory() as tmp:
            path = cu.Path(tmp)/"report.json"
            cu.save_audit(path,self.args.audit)
            body = path.read_text(encoding="utf8")
            self.assertNotIn("private",body)
            self.assertNotIn("127.0.0.1",body)
            self.assertEqual(json.loads(body)["actions"][0]["kind"],"type")
            with self.assertRaises(FileExistsError):
                cu.save_audit(path,self.args.audit)

    def test_navigation_region_ignores_only_external_changes(self):
        rect, original = self.desktop.capture.return_value
        changed = original.copy()
        changed.putpixel((500,500),(255,255,255))
        self.desktop.capture.return_value = rect,changed
        self.assertTrue(cu.stable(self.desktop,rect,original,(0,0,90,90)))
        with patch.object(cu.time,"sleep"):
            self.assertFalse(cu.stable(self.desktop,rect,original))
            changed.putpixel((30,30),(255,255,255))
            self.assertFalse(cu.stable(self.desktop,rect,original,(0,0,90,90)))

    def test_offline_entry_refuses_model_mode(self):
        self.args.offline = True
        with self.assertRaises(ValueError):
            self.audited([self.click])
        self.desktop.capture.assert_not_called()

    def test_keil_count_boundary(self):
        self.assertFalse(cu.local_match("0 Error(s)",[{"text":"10 Error(s), 0 Warning(s)"}],[]))
        self.assertEqual(cu.local_match("0 Error(s)",[{"text":"test - 0 Error(s)"}],[]),"UIA")

    def test_tsv_filter_and_word_positions(self):
        header = "block_num\tpar_num\tline_num\tleft\ttop\twidth\theight\tconf\ttext\n"
        body = "1\t1\t1\t30\t40\t50\t20\t96.2\t12345\n1\t1\t1\t0\t0\t5\t6\t22\tbad\n"
        with patch.object(cu.subprocess,"run",return_value=SimpleNamespace(stdout=(header+body).encode())):
            words = cu.local_ocr(Image.new("RGB",(100,100)),"mock")
        self.assertEqual([(w["text"],w["x"],w["y"]) for w in words],[("12345",55,50)])

    def test_panel_auto_batch_does_not_prompt_on_each_action(self):
        self.desktop.controls.return_value={}
        self.desktop.automatic.return_value=True
        reply,_=self.audited([self.click,dict(action="type",text="Hello"),
                              dict(action="scroll",x=10,y=20,ticks=-1),
                              dict(action="done",evidence="Hello")],mode="auto")
        self.assertIn("done",reply)
        self.assertEqual(self.desktop.execute.call_count,3)
        self.assertEqual(self.desktop.automatic.call_count,6)
        self.assertEqual(self.desktop.approve.call_count,1)
        self.assertTrue(all(row["automatic"] for row in self.args.audit["actions"]))

    def test_panel_blocks_changed_auto_target(self):
        self.desktop.controls.return_value={}
        self.desktop.automatic.side_effect=[True,False]
        reply,_=self.audited([self.click],mode="auto")
        self.assertIn("变化",reply)
        self.desktop.execute.assert_not_called()

    def test_panel_policy(self):
        self.assertTrue(cu.routine_action(self.click,"Button","计算"))
        self.assertTrue(cu.routine_action(dict(action="type",text="abc"),"Edit",""))
        for kind,role,text in [("click","Button","删除文件"),("click","Button","Send"),
                               ("click","Button",""),("click","Custom","button"),
                               ("type","Edit","密码"),("type","Window","")]:
            self.assertFalse(cu.routine_action(dict(action=kind,text="abc"),role,text))
        self.assertFalse(cu.routine_action(self.click,"Edit","",True))
        self.assertFalse(cu.routine_action(dict(action="key",key="enter"),"Edit",""))

    def test_panel_consent_only_covers_selected_windows(self):
        panel=cu.PanelWindows.__new__(cu.PanelWindows)
        panel.authorized={(5,(7,8)):"w1"}
        panel.hwnd,panel.identity,panel.parents=5,(7,8),[]
        panel.ask=Mock(return_value={"approve":False})
        with patch.object(cu,"preview"):
            self.assertTrue(panel.approve(self.frame,{},1,"allow"))
            panel.ask.assert_not_called()
            panel.parents=[(5,(7,8))]
            self.assertFalse(panel.approve(self.frame,{},1,"allow"))
            panel.parents=[]
            panel.hwnd=6
            self.assertFalse(panel.approve(self.frame,{},1,"allow"))
            self.assertEqual(panel.ask.call_count,2)

    def test_panel_options_reject_invalid_limits(self):
        base=dict(mode="auto",steps=24)
        cu.panel_options(self.args,base)
        self.assertEqual(self.args.mode,"auto")
        for invalid in [dict(steps=True),dict(steps=61),dict(mode="unknown"),dict(mode="watch"),dict(seconds=1)]:
            with self.assertRaises(ValueError):
                cu.panel_options(self.args,{**base,**invalid})

    def test_panel_multi_window_selection_keeps_titles_local(self):
        import sys
        desk=cu.PanelWindows.__new__(cu.PanelWindows)
        desk.gui=Mock()
        desk.gui.EnumWindows.side_effect=lambda fn,data:[fn(i,data) for i in (55,66)]
        desk.gui.GetWindowText.side_effect=lambda hwnd:f"private {hwnd}"
        desk.gui.GetClassName.return_value="Test"
        desk.answers=object()
        desk.saved,desk.authorized,desk.parents,desk.apps,desk.launch_once={},{},[],{},set()
        desk.first=True
        desk.args=SimpleNamespace(model="mock",url="http://127.0.0.1:11434",targets={})
        desk.ask=Mock(return_value=dict(ids=[1,0],aliases={"1":"editor","0":"calc"},mode="auto",steps=24))
        desk.activate=Mock()
        processes = SimpleNamespace(GetWindowThreadProcessId=lambda hwnd: [hwnd, 98765])
        with patch.dict(sys.modules,{"win32api":Mock(),"win32process":processes}):
            self.assertTrue(desk.pick("choose",""))
        desk.activate.assert_called_once_with(66,(66,98765))
        self.assertEqual(desk.args.targets,{"w1":"editor","w2":"calc"})
        self.assertEqual(len(desk.authorized),2)

    def test_panel_rejects_wrong_reply_id(self):
        import queue
        desk=cu.PanelWindows.__new__(cu.PanelWindows)
        desk.stopped=threading.Event()
        desk.answers=queue.Queue()
        desk.answers.put('{"token":"old"}')
        with self.assertRaises(ValueError),patch("builtins.print"):
            desk.ask("select")
