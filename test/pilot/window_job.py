"""Own one Windows process tree and measure it without sampling unrelated processes."""

import _winapi
import ctypes as c
from ctypes import wintypes as w
import re
import socket
import struct
import subprocess
import time


def _api(dll, name, result, *args):
    fn = getattr(dll, name)
    fn.restype, fn.argtypes = result, args
    return fn


k = c.WinDLL("kernel32", use_last_error=True)
u = c.WinDLL("user32", use_last_error=True)
ptr, size, i64 = c.c_void_p, c.c_size_t, c.c_int64
create = _api(k, "CreateJobObjectW", w.HANDLE, ptr, w.LPCWSTR)
configure = _api(k, "SetInformationJobObject", w.BOOL, w.HANDLE, c.c_int, ptr, w.DWORD)
assign = _api(k, "AssignProcessToJobObject", w.BOOL, w.HANDLE, w.HANDLE)
query = _api(k, "QueryInformationJobObject", w.BOOL, w.HANDLE, c.c_int, ptr, w.DWORD, ptr)
resume = _api(k, "ResumeThread", w.DWORD, w.HANDLE)
proc_times = _api(k, "GetProcessTimes", w.BOOL, w.HANDLE, ptr, ptr, ptr, ptr)

enum_proc = c.WINFUNCTYPE(w.BOOL, w.HWND, w.LPARAM)
enum_windows = _api(u, "EnumWindows", w.BOOL, enum_proc, w.LPARAM)
window_pid = _api(u, "GetWindowThreadProcessId", w.DWORD, w.HWND, c.POINTER(w.DWORD))
get_title = _api(u, "GetWindowTextW", c.c_int, w.HWND, w.LPWSTR, c.c_int)
visible = _api(u, "IsWindowVisible", w.BOOL, w.HWND)
minimized = _api(u, "IsIconic", w.BOOL, w.HWND)
show = _api(u, "ShowWindowAsync", w.BOOL, w.HWND, c.c_int)
post = _api(u, "PostMessageW", w.BOOL, w.HWND, w.UINT, w.WPARAM, w.LPARAM)
_tcp = _api(c.WinDLL("iphlpapi"), "GetExtendedTcpTable", w.DWORD, ptr, c.POINTER(w.DWORD),
            w.BOOL, w.DWORD, c.c_int, w.DWORD)


def _listeners(pid):
    for family, fmt in ((socket.AF_INET, "=I4sI4sII"), (socket.AF_INET6, "=16sII16sIIII")):
        size = w.DWORD()
        # A listener can appear between querying the table size and reading it.
        for _ in range(4):
            buf = c.create_string_buffer(size.value) if size.value else None
            result = _tcp(buf, c.byref(size), False, family, 3, 0)
            if result == 0:
                break
            if result != 122:
                raise c.WinError(result)
        else:
            raise RuntimeError("Could not verify listener ownership")
        for i in range(struct.unpack_from("=I", buf)[0]):
            row = struct.unpack_from(fmt, buf, 4+i*struct.calcsize(fmt))
            if row[-1] == pid:
                addr, port = (row[1], row[2]) if family == socket.AF_INET else (row[0], row[2])
                yield socket.inet_ntop(family, addr), socket.ntohs(port & 0xffff)


class _BasicLimits(c.Structure):
    _fields_ = [("processTime", i64), ("jobTime", i64), ("flags", w.DWORD),
                ("minWS", size), ("maxWS", size), ("maxProcesses", w.DWORD),
                ("affinity", size), ("priority", w.DWORD), ("scheduling", w.DWORD)]


class _Limits(c.Structure):
    _fields_ = [("basic", _BasicLimits), ("io", c.c_uint64 * 6), ("memory", size * 4)]


class _Accounting(c.Structure):
    _fields_ = [("user", i64), ("kernel", i64), ("periodUser", i64), ("periodKernel", i64),
                ("faults", w.DWORD), ("processes", w.DWORD), ("active", w.DWORD), ("terminated", w.DWORD)]


def _check(value):
    if not value:
        raise c.WinError(c.get_last_error())
    return value


class WindowJob:
    """Keep the app and its descendants in a kill-on-close Windows job."""

    def __init__(self, args, env, cwd):
        self.args, self.env, self.cwd = list(map(str, args)), env, cwd
        self.job = self.process = None

    def __enter__(self):
        self.job = _check(create(None, None))
        try:
            limits = _Limits()
            limits.basic.flags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            _check(configure(self.job, 9, c.byref(limits), c.sizeof(limits)))
            self.process, thread, self.pid, _ = _winapi.CreateProcess(
                self.args[0], subprocess.list2cmdline(self.args), None, None, False,
                0x4, self.env, str(self.cwd), subprocess.STARTUPINFO())  # CREATE_SUSPENDED
            try:
                _check(assign(self.job, self.process))
                if resume(thread) == 0xffffffff:
                    raise c.WinError(c.get_last_error())
            except BaseException:
                _winapi.TerminateProcess(self.process, 1)
                raise
            finally:
                _winapi.CloseHandle(thread)
            return self
        except BaseException:
            self.__exit__(None, None, None)
            raise

    def __exit__(self, *_):
        if self.job:
            _winapi.CloseHandle(self.job)
        if self.process:
            _winapi.WaitForSingleObject(self.process, 5000)
            _winapi.CloseHandle(self.process)

    def counters(self):
        """Return cumulative CPU ticks (100 ns), including exited descendants."""
        a = _Accounting()
        _check(query(self.job, 1, c.byref(a), c.sizeof(a), None))
        created, exited, kernel, user = (c.c_uint64() for _ in range(4))
        _check(proc_times(self.process, *(c.byref(x) for x in (created, exited, kernel, user))))
        return {"jobTicks": a.kernel + a.user, "mainTicks": kernel.value + user.value,
                "active": a.active, "totalProcesses": a.processes}

    def wait_loopback(self, port):
        """Verify the new listener belongs to this process before allowing automation to attach."""
        for _ in range(50):
            listeners = list(_listeners(self.pid))
            if any(addr != "127.0.0.1" for addr, _ in listeners):
                raise RuntimeError("Launched app has a listener outside IPv4 loopback")
            if ("127.0.0.1", port) in listeners:
                return
            time.sleep(.1)
        raise TimeoutError("The launched process did not own the requested loopback debug port")

    def window(self):
        """Find this process's pilot window, allowing the unread count in the title."""
        found = []

        @enum_proc
        def visit(hwnd, _):
            pid = w.DWORD()
            window_pid(hwnd, c.byref(pid))
            if pid.value == self.pid and visible(hwnd):
                title = c.create_unicode_buffer(256)
                get_title(hwnd, title, len(title))
                if re.fullmatch(r"(?:\(\d+\) )?Control Tower", title.value):
                    found.append(hwnd)
            return True

        enum_windows(visit, 0)
        if len(found) > 1:
            raise RuntimeError("More than one Control Tower window for the launched process")
        return found[0] if found else None

    def wait_window(self):
        """Wait for a live, non-minimized window belonging to the launched app."""
        until = time.monotonic() + 40
        while time.monotonic() < until:
            hwnd = self.window()
            if hwnd and not minimized(hwnd):
                return hwnd
            if not self.counters()["active"]:
                raise RuntimeError(f"App exited before window; code {_winapi.GetExitCodeProcess(self.process)}")
            time.sleep(.1)
        raise TimeoutError("No matching app window within 40 seconds")

    def minimize(self):
        """Wait for Windows to report that the owned window is minimized."""
        hwnd = self.window()
        if not hwnd or not show(hwnd, 6):
            raise RuntimeError("Could not minimize the owned window")
        for _ in range(50):
            if minimized(hwnd):
                return
            time.sleep(.1)
        raise TimeoutError("Windows did not minimize the owned window")

    def restore(self):
        """Restore the owned window and confirm it is no longer minimized."""
        hwnd = self.window()
        if not hwnd or not show(hwnd, 9):
            raise RuntimeError("Could not restore the owned window")
        self.wait_window()

    def request_close(self):
        """Send Close to this job's visible application window."""
        hwnd = self.window()
        if not hwnd:
            raise RuntimeError("No owned window to close")
        _check(post(hwnd, 0x10, 0, 0))  # WM_CLOSE, not app.quit() or process termination
        return hwnd

    def close_window(self):
        """Send the normal native Close message and wait for every descendant to exit."""
        hwnd = self.request_close()
        start = time.monotonic()
        while time.monotonic() - start < 15:
            if not self.counters()["active"]:
                return round((time.monotonic() - start) * 1000)
            time.sleep(.1)
        # A destroyed window can also disappear while Electron is still exiting.
        pid = w.DWORD()
        if window_pid(hwnd, c.byref(pid)) and pid.value == self.pid and not visible(hwnd):
            raise RuntimeError("Close hid the pilot window to the notification area; check quit-on-close")
        raise TimeoutError("Native Close left pilot processes running after 15 seconds")
