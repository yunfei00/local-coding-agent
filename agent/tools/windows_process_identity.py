"""Bind a trusted launcher to its actual Host, including Windows trampolines.

Hold kernel handles throughout ownership. A PID alone is never an identity.
This is a process/lifecycle proof, not a sandbox against same-user tampering.
"""
from __future__ import annotations

import ctypes
from ctypes import wintypes
import os
from contextlib import contextmanager


def creation_identity(handle):
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.GetProcessTimes.argtypes = [wintypes.HANDLE] + [ctypes.POINTER(wintypes.FILETIME)] * 4
    fields = [wintypes.FILETIME() for _ in range(4)]
    if not kernel.GetProcessTimes(int(handle), *(ctypes.byref(value) for value in fields)):
        raise ctypes.WinError(ctypes.get_last_error())
    return (fields[0].dwHighDateTime << 32) | fields[0].dwLowDateTime


def validate_chain(chain, owner_pid, host_pid):
    """Owner -> launcher -> zero or more intermediates -> actual Host."""
    if not 2 <= len(chain) <= 16 or chain[0]["pid"] != owner_pid or chain[-1]["pid"] != host_pid:
        raise RuntimeError("Unexpected process ancestry")
    if len({item["pid"] for item in chain}) != len(chain):
        raise RuntimeError("Repeated process identity")
    times = [int(item["creation_time"]) for item in chain]
    if any(t <= 0 for t in times) or any(a > b for a, b in zip(times, times[1:])):
        raise RuntimeError("Process ancestry creation time mismatch")


@contextmanager
def bind_host(owner_pid):
    if os.name != "nt":
        raise RuntimeError("Windows process identity required")
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel.OpenProcess.restype = wintypes.HANDLE
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    kernel.WaitForSingleObject.restype = wintypes.DWORD
    kernel.CreateToolhelp32Snapshot.argtypes = [wintypes.DWORD, wintypes.DWORD]
    kernel.CreateToolhelp32Snapshot.restype = wintypes.HANDLE

    class ProcessEntry(ctypes.Structure):
        _fields_ = [("size", wintypes.DWORD), ("usage", wintypes.DWORD), ("pid", wintypes.DWORD),
                    ("heap", ctypes.c_size_t), ("module", wintypes.DWORD), ("threads", wintypes.DWORD),
                    ("parent", wintypes.DWORD), ("priority", wintypes.LONG), ("flags", wintypes.DWORD),
                    ("exe", wintypes.WCHAR * 260)]

    kernel.Process32FirstW.argtypes = kernel.Process32NextW.argtypes = [
        wintypes.HANDLE, ctypes.POINTER(ProcessEntry)]
    snapshot = kernel.CreateToolhelp32Snapshot(2, 0)
    if snapshot in (None, ctypes.c_void_p(-1).value):
        raise ctypes.WinError(ctypes.get_last_error())
    parents = {}
    try:
        entry = ProcessEntry()
        entry.size = ctypes.sizeof(entry)
        more = kernel.Process32FirstW(snapshot, ctypes.byref(entry))
        while more:
            parents[entry.pid] = entry.parent
            more = kernel.Process32NextW(snapshot, ctypes.byref(entry))
    finally:
        kernel.CloseHandle(snapshot)

    handles = []
    chain = []
    try:
        pid = os.getpid()
        while len(chain) < 16:
            if pid <= 0 or pid in [item["pid"] for item in chain]:
                raise RuntimeError("Process ancestry unavailable")
            handle = kernel.OpenProcess(0x101000, False, pid)
            if not handle:
                raise ctypes.WinError(ctypes.get_last_error())
            handles.append(handle)
            if kernel.WaitForSingleObject(handle, 0) != 258:
                raise RuntimeError("Launcher or owner already exited")
            # Keep exact FILETIME as a decimal string across Python/JS.
            chain.append({"pid": pid, "creation_time": str(creation_identity(handle))})
            if pid == owner_pid:
                break
            pid = parents.get(pid, 0)
        chain.reverse()
        validate_chain(chain, owner_pid, os.getpid())
        yield chain
    finally:
        for handle in handles:
            kernel.CloseHandle(handle)
