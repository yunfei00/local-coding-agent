import io
import json
import sys
import tempfile
import unittest
from contextlib import redirect_stdout, redirect_stderr
from pathlib import Path
from unittest.mock import Mock,patch
import xml.etree.ElementTree as ET

from scripts.dev import computer_use as cu
from scripts.dev import computer_use_job as job


class Displays(unittest.TestCase):
    layout = [("left",(-1920,0,0,1080)),("primary",(0,0,2560,1440)),
              ("upper",(0,-1080,1920,0))]

    def test_display_coordinates(self):
        for name,rect in self.layout:
            self.assertEqual(cu.display_for(rect,self.layout),name)
        for rect in [(-100,0,25,300),(0,0,0,10),(500,-1100,600,-5),(0,0,900,1800)]:
            with self.assertRaises(ValueError):
                cu.display_for(rect,self.layout)

    def test_capture_signed_bbox(self):
        desk = cu.Windows.__new__(cu.Windows)
        desk.check,desk.gui,desk.user,desk.hwnd = Mock(),Mock(),Mock(),10
        desk.gui.GetClientRect.return_value=(0,0,900,450)
        desk.gui.ClientToScreen.return_value=(-1200,50)
        with patch.object(cu,"monitor_layout",return_value=self.layout), \
                patch.object(cu.ImageGrab,"grab") as grab, patch("builtins.print"):
            grab.return_value.size=(900,450)
            self.assertEqual(desk.capture()[0],(-1200,50,-300,500))
            grab.assert_called_once_with(bbox=(-1200,50,-300,500),all_screens=True)
            grab.return_value.size=(850,450)
            with self.assertRaises(RuntimeError):
                desk.capture()

    def test_mouse_negative_position_and_intervention(self):
        api,con = Mock(),Mock()
        desk = cu.Windows.__new__(cu.Windows)
        desk.check,desk.gui,desk.user,desk.hwnd = Mock(),Mock(),Mock(),10
        desk.user.GetAsyncKeyState.return_value=0
        desk.gui.WindowFromPoint.return_value=10
        api.GetCursorPos.return_value=(-404,70)
        with patch.dict(sys.modules,{"win32api":api,"win32con":con}):
            desk.execute(dict(action="click"),(-404,70))
            api.SetCursorPos.assert_called_once_with((-404,70))
            self.assertEqual(api.mouse_event.call_count,2)
            api.GetCursorPos.return_value=(0,0)
            with self.assertRaises(RuntimeError):
                desk.execute(dict(action="click"),(-404,70))
            self.assertEqual(api.mouse_event.call_count,2)


class DesktopJob(unittest.TestCase):
    def args(self,mode="observe"):
        return [mode,"--exe="+str(Path.cwd()/"test.exe"),"--title=Example","--expected=PASS"]

    def test_observe_read_only(self):
        args = job.cli(self.args())
        with patch.object(job,"observe",return_value="matched") as observer, \
                patch.object(job.subprocess,"Popen") as spawn, patch.object(Path,"resolve",return_value=args.exe),patch.object(Path,"is_file",return_value=True):
            self.assertEqual(job.execute(args,Path.cwd()),"matched")
            observer.assert_called_once_with(args.exe,"Example","PASS",60)
            spawn.assert_not_called()
        for extra in ["--failure-image","--tab=Settings","--seconds=301","--seconds=0"]:
            with self.assertRaises(SystemExit),redirect_stderr(io.StringIO()):
                job.cli(self.args()+[extra])

    def test_sandbox_xml_mapping(self):
        root = ET.fromstring(job.sandbox_xml("a&b","c d","out"))
        self.assertEqual(root.findtext("Networking"),"Disable")
        self.assertEqual(root.findtext("ClipboardRedirection"),"Disable")
        entries = root.findall("MappedFolders/MappedFolder")
        self.assertEqual([m.findtext("ReadOnly") for m in entries],["true","true","false"])
        self.assertEqual([m.findtext("HostFolder") for m in entries],["a&b","c d","out"])
        self.assertEqual(root.findtext("LogonCommand/Command"),r"C:\LCA\Worker\DesktopJob.exe --guest")

    def test_no_host_fallback(self):
        with patch.dict("os.environ",{"SystemRoot":"missing"}),patch.object(job.subprocess,"Popen") as spawn, \
                patch.object(job,"observe") as observe,patch.object(Path,"is_file",return_value=False):
            self.assertEqual(job.execute(job.cli(["demo"]),Path.cwd()),"sandbox_unavailable")
            spawn.assert_not_called()
            observe.assert_not_called()
        with self.assertRaises(RuntimeError):
            job.guest()

    def test_report_and_exit_status(self):
        for status,code in (("matched",0),("timeout",1),("target_lost",1)):
            with tempfile.TemporaryDirectory() as root,patch.object(job,"execute",return_value=status), \
                    redirect_stdout(io.StringIO()) as out:
                self.assertEqual(job.job(job.cli(self.args()),Path(root)),code)
                data = json.loads(next(Path(root).glob("*/report.json")).read_text())
                self.assertEqual(data["status"],status)
                self.assertNotIn("Example",json.dumps(data))
                self.assertEqual("LCA_DESKTOP_PASS" in out.getvalue(),code==0)

    def test_guest_result_validation(self):
        with tempfile.TemporaryDirectory() as root:
            path = Path(root)/"status.txt"
            for value,expected in [(b"matched","matched"),(b"fake","invalid_result"),
                                   (b"matched\n","invalid_result"),(b"a"*128,"invalid_result")]:
                path.write_bytes(value)
                self.assertEqual(job.result_code(path),expected)

    def test_no_partial_or_password_match(self):
        node = Mock()
        node.element_info.control_type="Text"
        node.element_info.element.CurrentIsPassword=False
        node.element_info.name="NOT PASS"
        root = Mock()
        root.descendants.return_value=[node]
        self.assertFalse(job.sample(root,"PASS","")[0])
        node.element_info.name="PASS"
        self.assertTrue(job.sample(root,"PASS","")[0])
        node.element_info.element.CurrentIsPassword=True
        self.assertFalse(job.sample(root,"PASS","")[0])

    def test_tab_selection_only_in_bound_guest(self):
        py,win=Mock(),Mock()
        win.GetWindowThreadProcessId.return_value=(4,123)
        item=Mock()
        item.element_info.process_id=123
        with patch.dict(sys.modules,{"pywinauto":py,"win32process":win}), \
                patch.object(job,"find_window",return_value=9),patch.object(job,"window_matches",return_value=True), \
                patch.object(job,"sample",side_effect=[(False,item),(True,None),(True,None)]), \
                patch.object(job.time,"sleep"):
            with self.assertRaises(ValueError):
                job.observe("app","t","ok",10,tab="status")
            self.assertEqual(job.observe("app","t","ok",10,pid=123,tab="status"),"matched")
            item.iface_selection_item.Select.assert_called_once()

    def test_portable_cancel_and_private_url(self):
        with patch("builtins.input",side_effect=["http://127.0.0.1:11434","example","task","NO"]), \
                patch.object(cu,"Windows") as desktop, redirect_stdout(io.StringIO()):
            self.assertEqual(job.portable(),1)
            desktop.assert_not_called()
        with patch("builtins.input",side_effect=["http://8.8.8.8","example","task"]),redirect_stdout(io.StringIO()):
            with self.assertRaises(ValueError):
                job.portable()

    def test_portable_preserves_interactive_authorization(self):
        with patch("builtins.input",side_effect=["http://10.0.0.1:11434","vision","task","YES"]), \
                patch.object(cu,"Windows") as desktop,patch.object(cu,"audited_run") as run,redirect_stdout(io.StringIO()):
            self.assertEqual(job.portable(),0)
            args = desktop.call_args.args[0]
            self.assertTrue(args.portable and args.desktop)
            run.assert_called_once_with(args,desktop.return_value)

    def test_full_sandbox_handshake_in_temporary_directories(self):
        import os
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            system = root/"System32"/"WindowsSandbox.exe"
            system.parent.mkdir()
            system.touch()
            bundle = root/"build"/"computer-sandbox"/"dist"/"DesktopJob"
            bundle.mkdir(parents=True)
            (bundle/"DesktopJob.exe").touch()
            run = root/"result"
            run.mkdir()
            def launch(argv, **kwargs):
                self.assertEqual(argv[0],str(system))
                xml = ET.parse(argv[1])
                paths = xml.findall("MappedFolders/MappedFolder/HostFolder")
                self.assertEqual(Path(paths[0].text).resolve(),bundle.resolve())
                request = Path(paths[1].text)
                config = json.loads((request/"job.json").read_text())
                self.assertTrue(config["demo"])
                self.assertFalse((request/"Target.exe").exists())
                (Path(paths[2].text)/"status.txt").write_text("matched")
                process=Mock()
                process.poll.return_value=None
                return process
            with patch.dict(os.environ,{"SystemRoot":str(root)}), \
                    patch.object(job,"__file__",str(root/"scripts"/"dev"/"computer_use_job.py")), \
                    patch.object(job.subprocess,"STARTUPINFO",create=True,return_value=Mock(dwFlags=0)), \
                    patch.object(job.subprocess,"STARTF_USESHOWWINDOW",1,create=True), \
                    patch.object(job.subprocess,"Popen",side_effect=launch) as spawn:
                self.assertEqual(job.sandbox(job.cli(["demo"]),run),"matched")
                spawn.assert_called_once()
