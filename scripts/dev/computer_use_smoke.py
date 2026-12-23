"""Offline Windows interactive smoke check. Creates one disposable native window."""
import ctypes
import os
import subprocess
import sys
import time
import uuid
from types import SimpleNamespace


def fixture(title):
    import win32api
    import win32con as wc
    import win32gui as gui

    module = win32api.GetModuleHandle(None)
    cls = gui.WNDCLASS()
    cls.hInstance = module
    cls.lpszClassName = title
    cls.hbrBackground = wc.COLOR_WINDOW + 1

    def handler(hwnd, msg, wparam, lparam):
        if msg == wc.WM_COMMAND and wparam == 101:
            gui.SetWindowText(hwnd, title + " OK")
            gui.SetFocus(gui.GetDlgItem(hwnd, 102))
            return 0
        if msg == wc.WM_DESTROY:
            gui.PostQuitMessage(0)
            return 0
        return gui.DefWindowProc(hwnd, msg, wparam, lparam)

    cls.lpfnWndProc = handler
    gui.RegisterClass(cls)
    hwnd = gui.CreateWindow(title, title, wc.WS_OVERLAPPEDWINDOW, 80, 80, 410, 230, 0, 0, module, None)
    style = wc.WS_VISIBLE | wc.WS_CHILD | wc.WS_TABSTOP
    gui.CreateWindow("BUTTON", "Test", style | wc.BS_PUSHBUTTON, 20, 15, 160, 42, hwnd, 101, module, None)
    gui.CreateWindow("EDIT", "", style | wc.WS_BORDER, 20, 80, 310, 40, hwnd, 102, module, None)
    gui.ShowWindow(hwnd, wc.SW_SHOW)
    gui.SetForegroundWindow(hwnd)
    gui.PumpMessages()


def smoke():
    from computer_use import Windows
    title = "LCA-" + uuid.uuid4().hex
    # Bind only the exact newly created PID. Never attach to a user's application.
    class Probe(Windows):
        def choose(self, *args):
            for _ in range(100):
                hwnd = self.gui.FindWindow(title, title)
                if hwnd and self.process(hwnd)[1] == child.pid and self.gui.GetForegroundWindow() == hwnd:
                    self.hwnd, self.identity = hwnd, self.process(hwnd)
                    return True
                if self.stopped.wait(.1) or child.poll() is not None:
                    break
            return False

    child = subprocess.Popen([sys.executable, os.path.abspath(__file__), "--fixture", title])
    try:
        desktop = Probe(SimpleNamespace(options={"text":True}))
        g = desktop.gui
        rect, frame = desktop.capture()
        dpi = ctypes.windll.user32.GetDpiForWindow(ctypes.c_void_p(desktop.hwnd))
        print("DPI", dpi, "client pixels", frame.size)
        buttons = [item for item in desktop.controls(rect).values() if item["role"] == "Button"]
        if len(buttons) != 1 or buttons[0]["pid"] != child.pid:
            raise RuntimeError("UIA button lookup failed")
        if g.WindowFromPoint(buttons[0]["point"]) != g.GetDlgItem(desktop.hwnd, 101):
            raise RuntimeError("DPI or hit-test mismatch")
        desktop.execute({"action":"click"}, buttons[0]["point"])
        time.sleep(.3)
        if g.GetWindowText(desktop.hwnd) != title + " OK":
            raise RuntimeError("Button click not received")
        text = "Hello 123"
        desktop.execute({"action":"type", "text":text}, None)
        time.sleep(.3)
        desktop.check()
        edit = g.GetDlgItem(desktop.hwnd, 102)
        buf = ctypes.create_unicode_buffer(128)
        ctypes.windll.user32.SendMessageW(ctypes.c_void_p(edit), 13, len(buf), buf)
        if buf.value != text:
            raise RuntimeError("Text input mismatch")
        edits = [item for item in desktop.controls(rect).values() if item["role"] == "Edit"]
        if not any(item.get("text") == text and item["pid"] == child.pid for item in edits):
            raise RuntimeError("UIA could not read the fixture edit value")
        print("PASS: capture, UIA, physical coordinates, click, focus, text and UIA readback")
    finally:
        if child.poll() is None:
            child.terminate()
        child.wait(timeout=5)


if __name__ == "__main__":
    if sys.platform != "win32":
        sys.exit("Windows interactive desktop required")
    if len(sys.argv) == 3 and sys.argv[1] == "--fixture":
        fixture(sys.argv[2])
    elif input("将临时移动鼠标并输入测试文字，请切到英文输入法。输入 YES 开始：") == "YES":
        smoke()
