"""Scheduled offline Windows UIA verification and Windows Sandbox guest runner."""
import argparse
import ctypes
import datetime
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time
import uuid
import xml.etree.ElementTree as ET


def cli(argv):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["observe","sandbox","demo"])
    parser.add_argument("--exe", type=Path)
    parser.add_argument("--title", default="")
    parser.add_argument("--expected", default="")
    parser.add_argument("--tab", default="")
    parser.add_argument("--seconds", type=int, default=60)
    parser.add_argument("--failure-image", action="store_true")
    args = parser.parse_args(argv)
    if not 5 <= args.seconds <= 300:
        parser.error("seconds must be 5..300")
    if args.mode != "demo":
        if not args.exe or not args.exe.is_absolute() or args.exe.suffix.lower() != ".exe":
            parser.error("specify an absolute EXE path")
        if not args.title.strip() or not args.expected.strip():
            parser.error("exact window title and expected text required")
    if any(len(v)>180 or not v.isprintable() for v in (args.title,args.expected,args.tab) if v):
        parser.error("invalid target text")
    if args.mode != "sandbox" and args.tab:
        parser.error("tab selection requires sandbox")
    if args.mode == "observe" and args.failure_image:
        parser.error("no host screenshots")
    return args


def report_root():
    return Path(os.environ["LOCALAPPDATA"]) / "LocalCodingAgent" / "ComputerUseJobs"


def native_path(pid):
    import win32api
    handle = win32api.OpenProcess(0x1000,False,pid)
    try:
        buf = ctypes.create_unicode_buffer(32768)
        size = ctypes.c_ulong(len(buf))
        if not ctypes.windll.kernel32.QueryFullProcessImageNameW(
                ctypes.c_void_p(int(handle)),0,buf,ctypes.byref(size)):
            raise OSError("process unavailable")
        return Path(buf.value).resolve(strict=True)
    finally:
        handle.Close()


def window_matches(hwnd, exe, title, pid=None):
    import win32gui as g
    import win32process
    if not g.IsWindowVisible(hwnd) or g.GetWindowText(hwnd) != title:
        return False
    actual = win32process.GetWindowThreadProcessId(hwnd)[1]
    return (pid is None or actual == pid) and native_path(actual) == exe


def find_window(exe, title, pid=None):
    import win32gui as g
    matches = []
    def collect(hwnd, _):
        try:
            if window_matches(hwnd,exe,title,pid):
                matches.append(hwnd)
        except Exception:
            pass
        return True
    g.EnumWindows(collect,None)
    if len(matches)>1:
        raise RuntimeError("ambiguous_window")
    return matches[0] if matches else None


def sample(window, expected, tab):
    """Read only UIA. Never request focus or use physical input on host."""
    tabs = []
    found = False
    for element in window.descendants(depth=14)[:800]:
        try:
            info = element.element_info
            if info.control_type not in ("Text","Edit","TabItem","StatusBar","Document","Button"):
                continue
            if info.element.CurrentIsPassword not in (False,0) or not element.is_visible():
                continue
            if tab:
                if info.control_type=="TabItem" and info.name==tab and element.is_enabled():
                    tabs.append(element)
                continue
            value = element.iface_value.CurrentValue if info.control_type=="Edit" else info.name
            if any(line.strip()==expected for line in str(value or "")[:8192].splitlines()):
                found = True
        except Exception:
            continue
    if len(tabs)>1:
        raise RuntimeError("ambiguous_tab")
    return found, tabs[0] if tabs else None


def observe(exe,title,expected,seconds,pid=None,tab="",failure=None):
    from pywinauto import Desktop
    import win32process
    if pid is None and (tab or failure):
        raise ValueError("host_read_only")
    deadline = time.monotonic()+seconds
    bound = None
    desktop = Desktop(backend="uia")
    hits = 0
    selected = None
    while time.monotonic()<deadline:
        hwnd = find_window(exe,title,pid)
        if hwnd:
            identity = (hwnd,win32process.GetWindowThreadProcessId(hwnd)[1])
            if bound and bound != identity:
                raise RuntimeError("target_changed")
            bound = identity
            window = desktop.window(handle=hwnd).wrapper_object()
            found, target = sample(window,expected,tab)
            if time.monotonic() >= deadline:
                break
            if not window_matches(hwnd,exe,title,identity[1]):
                raise RuntimeError("target_changed")
            if tab and target is not None:
                if target.element_info.process_id != pid:
                    raise RuntimeError("wrong_tab_owner")
                target.iface_selection_item.Select()
                selected = target
                tab = ""
            if selected is not None and not selected.iface_selection_item.CurrentIsSelected:
                found = False
            hits = hits+1 if found else 0
            if hits >= 2:
                return "matched"
        elif bound:
            raise RuntimeError("target_lost")
        time.sleep(.6)
    if bound and failure and window_matches(bound[0],exe,title,pid):
        try:
            from PIL import ImageGrab
            import win32gui
            if win32gui.GetForegroundWindow()==bound[0]:
                shot = ImageGrab.grab(bbox=win32gui.GetWindowRect(bound[0]),all_screens=True)
                shot.thumbnail((960,540))
                shot.save(failure,"PNG")
        except Exception:
            pass
    return ("tab_not_found" if tab else "timeout") if bound else "window_not_found"


def sandbox_xml(bundle, request, output):
    root = ET.Element("Configuration")
    for option in ("Networking","ClipboardRedirection","PrinterRedirection","AudioInput","VideoInput","vGPU"):
        ET.SubElement(root,option).text="Disable"
    mappings = ET.SubElement(root,"MappedFolders")
    for folder, name, readonly in ((bundle,"Worker",True),(request,"Input",True),(output,"Result",False)):
        entry = ET.SubElement(mappings,"MappedFolder")
        ET.SubElement(entry,"HostFolder").text=str(folder)
        ET.SubElement(entry,"SandboxFolder").text="C:\\LCA\\"+name
        ET.SubElement(entry,"ReadOnly").text=str(readonly).lower()
    ET.SubElement(ET.SubElement(root,"LogonCommand"),"Command").text=r"C:\LCA\Worker\DesktopJob.exe --guest"
    return ET.tostring(root,encoding="unicode")


def guest():
    # Only the frozen guest entry can start programs. There is no native host fallback.
    if not getattr(sys,"frozen",False) or Path(sys.executable)!=Path(r"C:\LCA\Worker\DesktopJob.exe"):
        raise RuntimeError("invalid_guest")
    root = Path(r"C:\LCA")
    output = root/"Result"
    result = "guest_error"
    child = None
    try:
        config = json.loads((root/"Input"/"job.json").read_text(encoding="utf8"))
        if config["demo"]:
            result = demo()
        else:
            exe = Path(os.environ["TEMP"])/"LcaPortable.exe"
            shutil.copyfile(root/"Input"/"Target.exe",exe)
            child = subprocess.Popen([str(exe)],cwd=exe.parent)
            result = observe(exe.resolve(),config["title"],config["expected"],config["seconds"],child.pid,
                             config["tab"],output/"failure.png" if config["failure_image"] else None)
    except RuntimeError as error:
        result = str(error) if str(error) in {"target_lost","wrong_tab_owner","ambiguous_tab","ambiguous_window","target_changed"} else "guest_error"
    except Exception:
        result = "guest_error"
    finally:
        if child and child.poll() is None:
            child.terminate()
        (output/"status.tmp").write_text(result,encoding="ascii")
        (output/"status.tmp").replace(output/"status.txt")


def demo():
    # Exercise a native control in an isolated, disposable process.
    import win32gui as g
    import win32con as wc
    import win32api
    import threading
    from pywinauto import Desktop
    ready = threading.Event()
    state = {}
    def fixture():
        module = win32api.GetModuleHandle(None)
        hwnd = g.CreateWindow("STATIC","LCA isolated fixture",wc.WS_OVERLAPPEDWINDOW,
                              60,60,420,210,0,0,module,None)
        check = g.CreateWindow("BUTTON","Desktop check",wc.WS_VISIBLE|wc.WS_CHILD|wc.BS_AUTOCHECKBOX,
                               20,30,220,50,hwnd,101,module,None)
        g.ShowWindow(hwnd,wc.SW_SHOW)
        state.update(hwnd=hwnd,check=check)
        ready.set()
        g.PumpMessages()
    threading.Thread(target=fixture,daemon=True).start()
    if not ready.wait(10):
        return "fixture_error"
    item = Desktop(backend="uia").window(handle=state["check"]).wrapper_object()
    item.iface_toggle.Toggle()
    time.sleep(.4)
    return "matched" if g.SendMessage(state["check"],0xF0,0,0)==1 else "fixture_error"


def result_code(path):
    if path.is_symlink() or not path.is_file() or path.stat().st_size > 64:
        return "invalid_result"
    with path.open("rb") as stream:
        raw = stream.read(65)
    for code in ("matched","timeout","window_not_found","guest_error","fixture_error","tab_not_found","target_lost","wrong_tab_owner","ambiguous_tab","ambiguous_window","target_changed"):
        if raw == code.encode("ascii"):
            return code
    return "invalid_result"


def sandbox(args, run):
    import tempfile
    system = Path(os.environ["SystemRoot"])/"System32"/"WindowsSandbox.exe"
    bundle = Path(__file__).resolve().parents[2]/"build"/"computer-sandbox"/"dist"/"DesktopJob"
    if not system.is_file():
        return "sandbox_unavailable"
    if not (bundle/"DesktopJob.exe").is_file():
        return "build_required"
    output = run/"guest"
    output.mkdir()
    with tempfile.TemporaryDirectory(prefix="LcaJob-",ignore_cleanup_errors=True) as tmp:
        inputs = Path(tmp)/"request"
        inputs.mkdir()
        config = dict(demo=args.mode=="demo",title=args.title,expected=args.expected,
                      seconds=args.seconds,tab=args.tab,failure_image=args.failure_image)
        if not config["demo"]:
            shutil.copyfile(args.exe,inputs/"Target.exe")
        (inputs/"job.json").write_text(json.dumps(config),encoding="utf8")
        wsb = Path(tmp)/"job.wsb"
        wsb.write_text(sandbox_xml(bundle,inputs,output),encoding="utf-8-sig")
        startup = subprocess.STARTUPINFO()
        startup.dwFlags |= subprocess.STARTF_USESHOWWINDOW
        startup.wShowWindow = 7  # SW_SHOWMINNOACTIVE, subject to Windows Sandbox
        proc = subprocess.Popen([str(system),str(wsb)],startupinfo=startup)
        deadline = time.monotonic()+args.seconds+100
        try:
            while time.monotonic()<deadline:
                if (output/"status.txt").exists():
                    return result_code(output/"status.txt")
                if proc.poll() not in (None,0):
                    return "sandbox_start_failed"
                time.sleep(.5)
            return "sandbox_timeout"
        finally:
            # Never stop an unrelated sandbox session.
            if proc.poll() is None:
                proc.terminate()
                proc.wait(timeout=10)


def execute(args,run):
    if args.mode!="demo":
        if sys.platform=="win32" and (len(args.exe.drive)!=2 or ctypes.windll.kernel32.GetDriveTypeW(args.exe.anchor)!=3):
            return "invalid_executable"
        if args.exe.is_symlink() or not args.exe.is_file() or args.exe.resolve().suffix.lower()!=".exe":
            return "invalid_executable"
    if args.mode=="observe":
        return observe(args.exe.resolve(strict=True),args.title,args.expected,args.seconds)
    return sandbox(args,run)


def job(args, root):
    started = datetime.datetime.now(datetime.timezone.utc)
    run = root/(started.strftime("%Y%m%d-%H%M%S-")+uuid.uuid4().hex[:12])
    run.mkdir(parents=True)
    start = time.monotonic()
    status = "runner_error"
    try:
        status = execute(args,run)
    except RuntimeError as error:
        if str(error) in {"ambiguous_window","ambiguous_tab","target_changed","target_lost","wrong_tab_owner"}:
            status = str(error)
    except Exception as error:
        status = "error_"+type(error).__name__
    record = {"version":1,"mode":args.mode,"started_utc":started.isoformat(),"status":status,
              "duration_ms":round((time.monotonic()-start)*1000),
              "failure_image_requested":args.failure_image,"tab_requested":bool(args.tab)}
    with (run/"report.json").open("x",encoding="utf8") as f:
        json.dump(record,f,indent=2)
    print("job="+run.name+" status="+status,flush=True)
    if status=="matched":
        print("LCA_DESKTOP_PASS",flush=True)
        return 0
    return 1


def portable():
    import io
    if __package__:
        from . import computer_use as worker
    else:
        import computer_use as worker
    print("This controls the CURRENT interactive Windows session. Start inside your own VM.")
    print("Window captures and selected text go to the specified trusted Ollama server over plain HTTP.")
    data = dict(url=input("HTTP URL (private IPv4): ").strip(),
                model=input("Vision model: ").strip(),task=input("Task: ").strip())
    args = worker.desktop_args(io.StringIO(json.dumps(data)))
    if input(f"Send authorized frames to {args.url} using {args.model}? Type YES: ") != "YES":
        return 1
    args.portable = True
    print(worker.audited_run(args,worker.Windows(args)))
    return 0


def main():
    if sys.platform!="win32":
        sys.exit("Windows required")
    if sys.argv[1:]==["--interactive"]:
        return portable()
    ctypes.windll.user32.SetThreadDpiAwarenessContext(ctypes.c_void_p(-4))
    if sys.argv[1:]==["--guest"]:
        guest()
        return 0
    args = cli(sys.argv[1:])
    import win32api
    import win32event
    lock = win32event.CreateMutex(None,False,"Local\\LCAComputerUseScheduledV1")
    if win32api.GetLastError()==183:
        sys.exit("Another desktop job is running")
    try:
        return job(args,report_root())
    finally:
        lock.Close()


if __name__=="__main__":
    sys.exit(main())
