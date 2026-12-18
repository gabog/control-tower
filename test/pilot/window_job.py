"""Own one Windows process tree and measure it without sampling unrelated processes."""

import _winapi
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
import ctypes as c
from ctypes import wintypes as w
import re
import socket
import struct
import subprocess
import sys
from threading import Event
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
in_job = _api(k, "IsProcessInJob", w.BOOL, w.HANDLE, w.HANDLE, c.POINTER(w.BOOL))
query = _api(k, "QueryInformationJobObject", w.BOOL, w.HANDLE, c.c_int, ptr, w.DWORD, ptr)
create_port = _api(k, "CreateIoCompletionPort", w.HANDLE, w.HANDLE, w.HANDLE, size, w.DWORD)
get_completion = _api(k, "GetQueuedCompletionStatus", w.BOOL, w.HANDLE, ptr, ptr, ptr, w.DWORD)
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


class _CompletionPort(c.Structure):
    _fields_ = [("key", ptr), ("port", w.HANDLE)]


class _Accounting(c.Structure):
    _fields_ = [("user", i64), ("kernel", i64), ("periodUser", i64), ("periodKernel", i64),
                ("faults", w.DWORD), ("processes", w.DWORD), ("active", w.DWORD), ("terminated", w.DWORD)]


def _check(value):
    if not value:
        raise c.WinError(c.get_last_error())
    return value


class IncompleteProcessList(RuntimeError):
    """Windows did not return all process IDs before the deadline."""


class WindowJob:
    """Keep the app and its descendants in a kill-on-close Windows job."""

    def __init__(self, args, env, cwd):
        self.args, self.env, self.cwd = list(map(str, args)), env, cwd
        self.job = self.process = self.port = None
        self._children = ExitStack()
        self._stop = Event()
        self._reader = ThreadPoolExecutor(max_workers=1)
        self._tracking = None
        self._exit_deadline = None
        self._original_window = None

    def __enter__(self):
        self.job = _check(create(None, None))
        try:
            limits = _Limits()
            limits.basic.flags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            _check(configure(self.job, 9, c.byref(limits), c.sizeof(limits)))
            self.port = _check(create_port(-1, None, 0, 1))
            events = _CompletionPort(self.job, self.port)
            _check(configure(self.job, 7, c.byref(events), c.sizeof(events)))  # JobObjectAssociateCompletionPortInformation
            self.process, thread, self.pid, _ = _winapi.CreateProcess(
                self.args[0], subprocess.list2cmdline(self.args), None, None, False,
                0x4, self.env, str(self.cwd), subprocess.STARTUPINFO())  # CREATE_SUSPENDED
            try:
                _check(assign(self.job, self.process))
                self._tracking = self._reader.submit(self._track_children)
                if resume(thread) == 0xffffffff:
                    raise c.WinError(c.get_last_error())
            except BaseException:
                _winapi.TerminateProcess(self.process, 1)
                raise
            finally:
                _winapi.CloseHandle(thread)
            return self
        except BaseException:
            self.__exit__(*sys.exc_info())
            raise

    def __exit__(self, exc_type, exc, traceback):
        try:
            if not self._stop.is_set():
                self._stop_tracking()
        except (OSError, RuntimeError) as error:
            if exc is None:
                raise
            print(f"Pilot process tracking also failed: {error}", file=sys.stderr)
        finally:
            self._children.close()
            if self.job:
                _winapi.CloseHandle(self.job)
            if self.port:
                _winapi.CloseHandle(self.port)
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

    def process_ids(self):
        """Return the complete list of process IDs currently in this job."""
        # Allow one tracking interval outside a timed exit. A retry never restarts the exit timer.
        until = time.perf_counter_ns() + 50_000_000
        capacity = 16
        # JobObjectBasicProcessIdList starts with two DWORD counts, then pointer-sized IDs.
        buf = c.create_string_buffer(8 + capacity * c.sizeof(size))
        while True:
            ok = query(self.job, 3, buf, len(buf), None)
            if not ok and c.get_last_error() != _winapi.ERROR_MORE_DATA:
                raise c.WinError(c.get_last_error())
            assigned, count = struct.unpack_from("=II", buf)
            if ok and count == assigned:
                return struct.unpack_from(f"{count}P", buf, 8)
            if time.perf_counter_ns() >= (self._exit_deadline or until):
                raise IncompleteProcessList("Could not read the complete pilot process list")
            if assigned > capacity:
                capacity = assigned
                buf = c.create_string_buffer(8 + capacity * c.sizeof(size))
            else:
                # A process can leave between Windows counting the IDs and copying them.
                time.sleep(.001)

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

    def window(self, *, for_close=False):
        """Find the visible pilot window. Only Close may also find the hidden original."""
        found = []

        @enum_proc
        def visit(hwnd, _):
            pid = w.DWORD()
            window_pid(hwnd, c.byref(pid))
            if pid.value == self.pid and (visible(hwnd) or (for_close and hwnd == self._original_window)):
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
                if self._original_window is None:
                    self._original_window = hwnd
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
        """Send Close and return the owned window and the time the request started."""
        hwnd = self.window(for_close=True)
        if not hwnd:
            raise RuntimeError("No owned window to close")
        if self._original_window is not None and hwnd != self._original_window:
            raise RuntimeError("The original pilot window was replaced")
        start = time.perf_counter_ns()
        _check(post(hwnd, 0x10, 0, 0))  # WM_CLOSE, not app.quit() or process termination
        return hwnd, start

    def close_window(self):
        """Return unrounded milliseconds from native Close until every pilot process exits."""
        with self._children:
            try:
                handles = self._tracked_processes()
            finally:
                # A tracking error invalidates the measurement, not the request to quit.
                hwnd, start = self.request_close()
            self._exit_deadline = start + 15_000_000_000
            return self._wait_for_processes(handles, start, hwnd)

    def wait_for_exit(self):
        """Wait up to eight seconds for the second copy to exit on its own and return milliseconds."""
        with self._children:
            start = time.perf_counter_ns()
            self._exit_deadline = start + 8_000_000_000
            return self._wait_for_processes(self._tracked_processes(), start)

    def _tracked_processes(self):
        handles = self._stop_tracking()
        self._retain_children(handles, self.process_ids())
        return handles

    def _wait_for_processes(self, handles, start, hwnd=None):
        def remaining():
            return max(0, (self._exit_deadline - time.perf_counter_ns() + 999_999) // 1_000_000)

        while True:
            counts = self.counters()
            expected = counts["totalProcesses"]
            if expected > len(handles):
                self._retain_children(handles, self.process_ids())
            if not counts["active"]:
                # A short-lived child may be known only by a queued notification.
                if expected > len(handles) and remaining() and self._wait_for_change(handles, 0):
                    continue
                if expected != len(handles):
                    raise RuntimeError("Could not verify every pilot process during exit")
                # Windows can remove a child from the job before its last thread finishes.
                if all(_winapi.WaitForSingleObject(h, remaining()) == _winapi.WAIT_OBJECT_0 for h in handles.values() if h is not None):
                    end = time.perf_counter_ns()
                    if end < self._exit_deadline:
                        return (end - start) / 1_000_000
                break
            wait = min(10, remaining())
            if not wait:
                break
            self._wait_for_change(handles, wait)
        if hwnd is None:
            raise TimeoutError("The second launch left processes running after 8 seconds")
        # A destroyed window can also disappear while Electron is still exiting.
        pid = w.DWORD()
        if window_pid(hwnd, c.byref(pid)) and pid.value == self.pid and not visible(hwnd):
            raise RuntimeError("The pilot window is still hidden in the notification area; check quit-on-close")
        raise TimeoutError("Native Close left pilot processes running after 15 seconds")

    def _track_children(self):
        # A child can leave the job before Close while its last thread is still running.
        handles = {self.pid: self.process}
        while not self._stop.is_set():
            self._wait_for_change(handles, 50)
            self._retain_children(handles, self.process_ids())
        return handles

    def _stop_tracking(self):
        # Only one reader may consume job notifications. Hand the port to the Close timer.
        self._stop.set()
        self._reader.shutdown()
        if self._tracking is not None:
            return self._tracking.result()

    def _wait_for_change(self, handles, milliseconds):
        # Job notifications can be lost. Recheck after any event or a short timeout.
        message, key, data = w.DWORD(), size(), ptr()
        if not get_completion(self.port, c.byref(message), c.byref(key), c.byref(data), milliseconds):
            if c.get_last_error() != _winapi.WAIT_TIMEOUT:
                raise c.WinError(c.get_last_error())
            return False
        # New process, exit and abnormal exit identify a process. None proves its last thread has finished.
        if key.value == self.job and message.value in (6, 7, 8) and data.value:
            self._retain_children(handles, (data.value,))
        return True

    def _retain_children(self, handles, pids):
        for pid in pids:
            if pid in handles:
                continue
            try:
                handle = _winapi.OpenProcess(_winapi.SYNCHRONIZE | 0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
            except OSError as exc:
                if exc.winerror != 87 or not pid or pid in self.process_ids():
                    raise
                # ERROR_INVALID_PARAMETER for a vanished job PID: no process object remains to wait on.
                handles[pid] = None
                continue
            self._children.callback(_winapi.CloseHandle, handle)
            member = w.BOOL()
            _check(in_job(handle, self.job, c.byref(member)))
            if not member.value:
                raise RuntimeError("Process ID no longer belongs to the pilot job")
            handles[pid] = handle
