"""Compare recording on and off with a blank Electron reference on one synthetic workload (docs/ux/performance.md).

Every arm uses a fresh disposable profile under the scratch folder. Nothing here reads or changes real session data.
Usage: python -B baseline.py --out <raw dir> --scratch <scratch dir> [--quick]
"""

import argparse
import ctypes as c
import ctypes.wintypes as w
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import platform
import shutil
import socket
import subprocess
import sys
import time
import winreg

sys.dont_write_bytecode = True
HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
COVERAGE_MIN = 0.95  # same floor as report.py: below this a state is not a measurement of that state


class Disturbed(Exception):
    """A window state fell below the coverage floor, so the arm is stopped and run again later."""
sys.path.insert(0, str(REPO / "test" / "pilot"))
from fixture import COUNT, generate  # noqa: E402
import window_job as wj  # noqa: E402
from pilot import _close_window, _env, _second_launch  # noqa: E402

k, u = wj.k, wj.u
psapi = c.WinDLL("psapi", use_last_error=True)
OPEN = k.OpenProcess; OPEN.restype, OPEN.argtypes = w.HANDLE, (w.DWORD, w.BOOL, w.DWORD)
CLOSE = k.CloseHandle; CLOSE.argtypes = (w.HANDLE,)
FG = u.GetForegroundWindow; FG.restype = w.HWND
TID = u.GetWindowThreadProcessId; TID.restype, TID.argtypes = w.DWORD, (w.HWND, c.POINTER(w.DWORD))
ATTACH = u.AttachThreadInput; ATTACH.argtypes = (w.DWORD, w.DWORD, w.BOOL)
SETFG = u.SetForegroundWindow; SETFG.argtypes = (w.HWND,)
TOP = u.BringWindowToTop; TOP.argtypes = (w.HWND,)
AWAKE = k.SetThreadExecutionState; AWAKE.restype, AWAKE.argtypes = w.DWORD, (w.DWORD,)
k.QueryFullProcessImageNameW.argtypes = (w.HANDLE, w.DWORD, w.LPWSTR, c.POINTER(w.DWORD))
wts = c.WinDLL("wtsapi32")
wts.WTSQuerySessionInformationW.argtypes = (w.HANDLE, w.DWORD, c.c_int, c.POINTER(c.c_void_p), c.POINTER(w.DWORD))
wts.WTSFreeMemory.argtypes = (c.c_void_p,)


def desktop_connected():
    """True when this Windows session has a connected display; a disconnected Remote Desktop has no foreground window."""
    p, n = c.c_void_p(), w.DWORD()
    if not wts.WTSQuerySessionInformationW(None, 0xFFFFFFFF, 8, c.byref(p), c.byref(n)):
        return True  # unknown: leave the other state checks to decide
    try:
        return c.cast(p, c.POINTER(c.c_int))[0] == 0  # WTSActive
    finally:
        wts.WTSFreeMemory(p)


class _LastInput(c.Structure):
    _fields_ = [("cb", w.UINT), ("time", w.DWORD)]


def idle_seconds():
    """Seconds since the last keyboard or mouse input in this session; someone using the computer takes the foreground."""
    li = _LastInput(c.sizeof(_LastInput), 0)
    if not u.GetLastInputInfo(c.byref(li)):
        return 0.0
    return ((k.GetTickCount() - li.time) & 0xFFFFFFFF) / 1000


class _Mem(c.Structure):
    _fields_ = [("cb", w.DWORD), ("faults", w.DWORD), ("peakWS", c.c_size_t), ("ws", c.c_size_t),
                ("qpp", c.c_size_t), ("qp", c.c_size_t), ("qpnp", c.c_size_t), ("qnp", c.c_size_t),
                ("pagefile", c.c_size_t), ("peakPagefile", c.c_size_t), ("private", c.c_size_t)]


class _Power(c.Structure):
    _fields_ = [("ac", c.c_ubyte), ("battery", c.c_ubyte), ("percent", c.c_ubyte), ("saver", c.c_ubyte),
                ("life", w.DWORD), ("full", w.DWORD)]


class _Status(c.Structure):
    _fields_ = [("len", w.DWORD), ("load", w.DWORD), ("total", c.c_uint64), ("avail", c.c_uint64),
                ("pt", c.c_uint64), ("pa", c.c_uint64), ("vt", c.c_uint64), ("va", c.c_uint64), ("ve", c.c_uint64)]


def job_memory(job):
    """Sum private bytes and working sets over the job's live processes. Resident sums may double-count shared pages."""
    try:
        ids = job.process_ids()
    except OSError:
        return None
    private, ws, missing = 0, 0, 0
    for pid in ids:
        h = OPEN(0x1000, False, pid)
        m = _Mem(); m.cb = c.sizeof(m)
        if h and psapi.GetProcessMemoryInfo(h, c.byref(m), m.cb):
            private += m.private; ws += m.ws
        else:
            missing += 1
        if h:
            CLOSE(h)
    return {"processes": len(ids), "privateMiB": private / 1048576, "workingSetMiB": ws / 1048576, "unreadable": missing}


def focus(hwnd):
    """Bring a window to the foreground once at the start of a focused state; no keystrokes are sent."""
    fg = FG()
    mine, theirs = k.GetCurrentThreadId(), TID(fg, None) if fg else 0
    if theirs and theirs != mine:
        ATTACH(mine, theirs, True)
    try:
        TOP(hwnd); SETFG(hwnd)
    finally:
        if theirs and theirs != mine:
            ATTACH(mine, theirs, False)
    time.sleep(.5)
    return FG() == hwnd


def fg_program(hwnd):
    """Name only the program file of the foreground window, so a lost focus can be explained in the run log."""
    pid = w.DWORD()
    if not hwnd or not TID(hwnd, c.byref(pid)):
        return "none"
    h = OPEN(0x1000, False, pid.value)
    if not h:
        return f"pid {pid.value}"
    try:
        buf, n = c.create_unicode_buffer(520), w.DWORD(520)
        return Path(buf.value).name if k.QueryFullProcessImageNameW(h, 0, buf, c.byref(n)) else f"pid {pid.value}"
    finally:
        CLOSE(h)


HOLDER = r"""
import tkinter as tk, sys
r = tk.Tk(); r.title("Baseline focus holder"); r.geometry("260x90-40-80"); r.attributes("-topmost", True)
tk.Label(r, text="Baseline run: please leave this window focused").pack(expand=True)
r.update(); print(int(r.wm_frame(), 16), flush=True); r.mainloop()
"""


class Run:
    def __init__(self, args):
        self.args, self.out, self.scratch = args, Path(args.out), Path(args.scratch)
        self.status, self.log = self.scratch / "status.json", self.scratch / "baseline.log"
        self.warmup, self.seconds = (3, 10) if args.quick else (60, 300)
        self.exe = Path(args.exe).resolve(strict=True)
        self.started = time.time()

    def say(self, text):
        line = f"{datetime.now(timezone.utc).isoformat(timespec='seconds')} {text}"
        with self.log.open("a", encoding="utf-8") as f:
            f.write(line + "\n")

    def beat(self, **kw):
        state = {"pid": os.getpid(), "heartbeatUtc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                 "elapsedMinutes": round((time.time() - self.started) / 60, 1), **self.where, **kw}
        tmp = self.status.with_suffix(".writing")
        # A reader holding status.json open blocks the swap on Windows; the status file is a convenience and must never fail a measurement.
        for _ in range(10):
            try:
                tmp.write_text(json.dumps(state, indent=1), encoding="utf-8"); tmp.replace(self.status); return
            except PermissionError:
                time.sleep(0.05)
        try:
            self.say("status write skipped: status.json was held open")
        except OSError:
            pass

    def drive(self, mode, root, env, extra=(), *, job=None, report=None):
        out = root / f"drive-{mode}.json"
        node = shutil.which("node")
        envd = dict(env, BASELINE_QUICK="1" if self.args.quick else "0")
        p = subprocess.run([node, str(HERE / "drive.mjs"), mode, str(root), str(out), str(REPO), *extra],
                           cwd=REPO, env=envd, timeout=900, capture_output=True)
        result = json.loads(out.read_text(encoding="utf-8")) if out.is_file() else {}
        if p.returncode or result.get("ok") is not True:
            error = result.get("error") or (f"exit {p.returncode}" if p.returncode else "no successful check report")
            reason = f"drive {mode} failed: {error}"
            timing = report if report is not None else {}
            if job and result.get("quitOnClose") is True:
                _close_window(job, root, timing, sample=False)
                if "closeError" in timing:
                    reason += f"; native Close failed: {timing['closeError']}"
                else:
                    reason += f"; native Close took {timing['closeMilliseconds']} ms"
            elif result.get("closeError"):
                timing["closeError"] = result["closeError"]
                reason += f"; {result['closeError']}"
            raise RuntimeError(reason)
        return result

    def sample(self, job, state, holder=None, refocus=None):
        """Warm up, then sample CPU and memory every 5 s. A sample whose native state differs is kept but not counted."""
        end_warm = time.monotonic() + self.warmup
        while time.monotonic() < end_warm:
            self.beat(phase=f"{state} warmup", secondsLeft=round(end_warm - time.monotonic()))
            time.sleep(min(5, max(0, end_warm - time.monotonic())))
        # Another program can take the foreground during warmup; set it once more before measuring starts.
        if refocus and FG() != refocus:
            self.say(f"{state}: foreground was {fg_program(FG())} after warmup; set again: {focus(refocus)}")
        points, start, thief = [], time.monotonic(), None
        while True:
            now = time.monotonic()
            cnt, mem, hwnd = job.counters(), job_memory(job), job.window()
            fg = FG()
            connected = desktop_connected()
            if state == "closed-to-tray":
                ok = hwnd is None and cnt["active"] >= 1
            else:
                ok = bool(hwnd) and bool(wj.minimized(hwnd)) == (state == "minimized") and cnt["active"] >= 1
                if state == "visible-focused":
                    ok = ok and fg == hwnd
                if state == "visible-unfocused":
                    ok = ok and fg != hwnd
            # A disconnected Remote Desktop stops drawing, so no window state matches ordinary use.
            ok = ok and connected
            if not ok and refocus and fg != refocus and fg != thief:
                thief = fg
                self.say(f"{state}: foreground taken by {fg_program(fg)} at {round(now - start)} s")
            points.append({"t": now - start, "wall": time.time(), **cnt, "mem": mem, "stateOk": ok, "connected": connected,
                           "appForeground": bool(hwnd) and fg == hwnd})
            bad = sum(not p["stateOk"] for p in points)
            if bad > (1 - COVERAGE_MIN) * (self.seconds / 5 + 1):  # this state can no longer reach the coverage floor
                raise Disturbed(f"{state} held for only {len(points) - bad} of {len(points)} samples")
            self.beat(phase=state, seconds=round(now - start), targetSeconds=self.seconds)
            if now - start >= self.seconds:
                break
            time.sleep(max(0, min(5, start + 5 * len(points) - time.monotonic())))
        gaps = [b["t"] - a["t"] for a, b in zip(points, points[1:])]
        d = points[-1]["t"] - points[0]["t"]
        cpu = (points[-1]["jobTicks"] - points[0]["jobTicks"]) / 100_000 / d
        main = (points[-1]["mainTicks"] - points[0]["mainTicks"]) / 100_000 / d
        mems = [p["mem"] for p in points if p["mem"] and not p["mem"]["unreadable"]]
        good = sum(p["stateOk"] for p in points)
        return {"state": state, "warmupSeconds": self.warmup, "seconds": d, "samples": len(points),
                "stateCorrectFraction": good / len(points), "maxGapSeconds": max(gaps, default=0),
                "possibleSleep": any(g > 15 for g in gaps), "cpuOneProcessorPercent": cpu, "mainProcessPercent": main,
                "privateMiB": sum(m["privateMiB"] for m in mems) / len(mems) if mems else None,
                "workingSetMiB": sum(m["workingSetMiB"] for m in mems) / len(mems) if mems else None,
                "memorySamples": len(mems), "processes": max((m["processes"] for m in mems), default=None), "raw": points}

    def holder(self):
        p = subprocess.Popen([sys.executable, "-c", HOLDER], stdout=subprocess.PIPE, text=True)
        hwnd = int(p.stdout.readline().strip())
        return p, hwnd

    def arm(self, report):
        name, kind = report["arm"], report["kind"]
        root = self.scratch / "arms" / name
        if root.exists():
            shutil.rmtree(root)
        root.parent.mkdir(parents=True, exist_ok=True)
        generate(root)
        env = _env(root)
        flags = [f"--user-data-dir={root / 'profile'}", "--disable-background-networking",
                 "--proxy-server=http://127.0.0.1:9", "--proxy-bypass-list=127.0.0.1;localhost",
                 "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1",
                 "--disable-features=CalculateNativeWinOcclusion"]
        result = {"startedUtc": datetime.now(timezone.utc).isoformat(), "context": context(), "states": {}}
        if kind == "blank":
            exe, app = REPO / "node_modules/electron/dist/electron.exe", [REPO / "test/pilot/blank.cjs"]
        else:
            exe, app = self.exe, []
        def debug():
            with socket.socket() as s:
                s.bind(("127.0.0.1", 0)); port = s.getsockname()[1]
            return port, ["--remote-debugging-address=127.0.0.1", f"--remote-debugging-port={port}"]
        if kind != "blank":
            self.beat(phase="prepare")
            port, dbg = debug()
            with wj.WindowJob([exe, *flags, *dbg], env, REPO) as job:
                job.wait_window(); job.wait_loopback(port)
                env["PILOT_VERIFIED_DEBUG_PORT"] = str(port)
                result["prepare"] = self.drive("prepare", root, env, ["on" if kind == "on" else "off"])
                time.sleep(2)
                job.close_window()
            if result["prepare"].get("recordPerformance") != (kind == "on"):
                raise RuntimeError("Recording preference was not saved as requested")
        self.beat(phase="startup")
        port, dbg = debug()
        t0 = time.time()
        with wj.WindowJob([exe, *flags, *([] if kind == "blank" else dbg), *app], env, REPO) as job:
            hwnd = job.wait_window()
            result["startup"] = {"windowSeconds": time.time() - t0}
            if kind != "blank":
                job.wait_loopback(port)
                env["PILOT_VERIFIED_DEBUG_PORT"] = str(port)
                connect = time.time()
                prepared = ["quit-on-close"] if result["prepare"].get("quitOnClose") is True else []
                act = self.drive("active", root, env, prepared, job=job, report=report)
                ready = act.pop("readyEpochMs") / 1000
                # The driver can only see readiness after it connects, so this is an upper bound when it was already ready.
                result["startup"].update(boardReadySeconds=ready - t0, boardReadyIsUpperBound=ready - connect < .3,
                                         driverConnectSeconds=connect - t0)
                result["active"] = act
            else:
                time.sleep(3)
            hwnd = job.window()
            result["foregroundSet"] = focus(hwnd)
            result["states"]["visible-focused"] = self.sample(job, "visible-focused", refocus=hwnd)
            hp, hh = self.holder()
            try:
                result["holderForeground"] = focus(hh)
                result["states"]["visible-unfocused"] = self.sample(job, "visible-unfocused", refocus=hh)
                job.minimize()
                result["states"]["minimized"] = self.sample(job, "minimized")
            finally:
                hp.kill(); hp.wait()
            if kind != "blank":
                job.request_close()
                until = time.monotonic() + 5
                while job.window() and time.monotonic() < until:
                    time.sleep(.05)
                result["states"]["closed-to-tray"] = self.sample(job, "closed-to-tray")
                report["secondLaunch"] = _second_launch(job, hwnd, [exe, *flags, *app], env)
            launch_error = report.get("secondLaunch", {}).get("error")
            try:
                if kind != "blank":
                    result["exit"] = self.drive("exit", root, env, job=job, report=report)
                    result["summary"] = result["exit"].pop("summary", None)
                report["closeMilliseconds"] = job.close_window()
            except (RuntimeError, OSError, subprocess.TimeoutExpired) as exc:
                if kind == "blank" or "exit" in result:
                    report["closeError"] = str(exc)
                if launch_error:
                    raise RuntimeError(f"Second launch failed: {launch_error}; exit failed: {exc}") from exc
                raise
            if launch_error:
                raise RuntimeError(f"Second launch failed: {launch_error}; native Close took {report['closeMilliseconds']} ms")
        perf = root / "profile" / "performance"
        result["collectorRecords"] = [json.loads(line) for f in sorted(perf.glob("perf-*.jsonl"))
                                      for line in f.read_text(encoding="utf-8").splitlines() if line.strip()] if perf.is_dir() else []
        result["collectorBytes"] = sum(f.stat().st_size for f in perf.iterdir()) if perf.is_dir() else 0
        result["finishedUtc"] = datetime.now(timezone.utc).isoformat()
        result.update(report)
        (self.out / f"{name}.json").write_text(json.dumps(result, indent=1), encoding="utf-8")
        shutil.rmtree(root, ignore_errors=True)
        return result

    def go(self):
        self.scratch.mkdir(parents=True, exist_ok=True); self.out.mkdir(parents=True, exist_ok=True)
        order = ([("t1-off", "off", 1), ("t1-on", "on", 1), ("blank", "blank", 0)] if self.args.quick else
                 [("t1-off", "off", 1), ("t1-on", "on", 1), ("blank", "blank", 0), ("t2-on", "on", 2),
                  ("t2-off", "off", 2), ("t3-off", "off", 3), ("t3-on", "on", 3)])
        if self.args.only:  # rerun named arms, for example one disturbed by other work on the machine
            order = [o for o in order if o[0] in self.args.only.split(",")]
        self.where = {"arms": [a for a, *_ in order], "done": []}
        AWAKE(0x80000000 | 0x1 | 0x2)  # keep system and display awake for the whole run
        try:
            for name, kind, trial in order:
                self.where["arm"] = name
                for attempt in range(1, self.args.attempts + 1):
                    # Nothing can be focused until Remote Desktop is back, and a person using the computer takes the foreground.
                    while not (desktop_connected() and FG() and idle_seconds() >= self.args.idle):
                        self.beat(phase="waiting for a connected, unused desktop", attempt=attempt)
                        time.sleep(30)
                    self.say(f"start {name} (attempt {attempt})")
                    # Keep exit evidence on failure without publishing partial samples as a completed trial.
                    report = {"arm": name, "kind": kind, "trial": trial}
                    try:
                        result = self.arm(report)
                    except Disturbed as e:  # stopped early; nothing written to raw, so wait for an unused desktop and start over
                        self.say(f"disturbed {name}: {e}; stopped, will run again")
                        continue
                    except Exception as e:  # keep the remaining arms; the report shows the failed arm explicitly
                        self.say(f"FAILED {name}: {type(e).__name__}: {e}")
                        report["failed"] = f"{type(e).__name__}: {e}"
                        (self.out / f"{name}.json").write_text(json.dumps(report, indent=1), encoding="utf-8")
                        self.where.setdefault("failed", []).append(name)
                        break
                    low = {s: round(v["stateCorrectFraction"], 3) for s, v in result["states"].items()
                           if v["stateCorrectFraction"] < COVERAGE_MIN}
                    if not low:
                        self.where["done"].append(name)
                        self.say(f"done {name}")
                        break
                    # Kept as evidence, never mixed into the measured set; the arm runs again once the desktop is unused.
                    keep = self.out.parent / "disturbed" / f"{name}-attempt{attempt}-{datetime.now(timezone.utc):%H%MZ}.json"
                    keep.parent.mkdir(exist_ok=True)
                    shutil.move(self.out / f"{name}.json", keep)
                    self.say(f"disturbed {name}: state coverage {low}; kept as {keep.name}")
                else:
                    self.say(f"FAILED {name}: still disturbed after {self.args.attempts} attempts")
                    self.where.setdefault("failed", []).append(name)
            self.beat(phase="finished")
            self.say("finished")
        finally:
            AWAKE(0x80000000)
    def probe(self, pairs, blocks, exe):
        """Investigation only: alternate off and on profiles that run just the repeated-work case in blocks."""
        self.scratch.mkdir(parents=True, exist_ok=True); self.out.mkdir(parents=True, exist_ok=True)
        order = [(f"p{i + 1}-{k}", k) for i in range(pairs) for k in (("off", "on") if i % 2 == 0 else ("on", "off"))]
        self.where = {"arms": [a for a, _ in order], "done": []}
        AWAKE(0x80000000 | 0x1 | 0x2)
        try:
            for name, kind in order:
                self.where["arm"] = name; self.say(f"start {name}")
                root = self.scratch / "arms" / name
                shutil.rmtree(root, ignore_errors=True); root.parent.mkdir(parents=True, exist_ok=True)
                generate(root); env = _env(root)
                flags = [f"--user-data-dir={root / 'profile'}", "--disable-background-networking", "--proxy-server=http://127.0.0.1:9",
                         "--proxy-bypass-list=127.0.0.1;localhost", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1",
                         "--disable-features=CalculateNativeWinOcclusion"]
                result = {"arm": name, "kind": kind}
                for step in ("prepare", "repeat"):
                    with socket.socket() as s:
                        s.bind(("127.0.0.1", 0)); port = s.getsockname()[1]
                    self.beat(phase=step)
                    with wj.WindowJob([exe, *flags, "--remote-debugging-address=127.0.0.1", f"--remote-debugging-port={port}"], env, REPO) as job:
                        hwnd = job.wait_window(); job.wait_loopback(port)
                        env["PILOT_VERIFIED_DEBUG_PORT"] = str(port)
                        if step == "prepare":
                            result["prepare"] = self.drive("prepare", root, env, [kind])
                            time.sleep(2)
                        else:
                            focus(hwnd); time.sleep(3)
                            result["repeat"] = self.drive("repeat", root, env, [str(blocks)])
                        job.close_window()
                (self.out / f"{name}.json").write_text(json.dumps(result, indent=1), encoding="utf-8")
                shutil.rmtree(root, ignore_errors=True)
                self.where["done"].append(name); self.say(f"done {name}")
            self.beat(phase="finished"); self.say("finished")
        finally:
            AWAKE(0x80000000)


def context():
    power, status = _Power(), _Status(); status.len = c.sizeof(status)
    k.GetSystemPowerStatus(c.byref(power)); k.GlobalMemoryStatusEx(c.byref(status))
    try:
        with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"HARDWARE\DESCRIPTION\System\CentralProcessor\0") as key:
            cpu = winreg.QueryValueEx(key, "ProcessorNameString")[0].strip()
    except OSError:
        cpu = None
    return {"os": f"Windows {platform.release()} build {sys.getwindowsversion().build}", "logicalProcessors": os.cpu_count(),
            "processor": cpu, "memoryGiB": round(status.total / 2**30, 1), "memoryLoadPercent": status.load,
            "remoteDesktop": bool(u.GetSystemMetrics(0x1000)), "onAcPower": power.ac == 1, "batterySaver": power.saver == 1,
            "screen": [u.GetSystemMetrics(0), u.GetSystemMetrics(1)], "fixtureSessions": COUNT}


if __name__ == "__main__":
    a = argparse.ArgumentParser()
    a.add_argument("--out", required=True); a.add_argument("--scratch", required=True)
    a.add_argument("--exe", required=True); a.add_argument("--quick", action="store_true")
    a.add_argument("--only", default="")
    a.add_argument("--attempts", type=int, default=20, help="runs of an arm before it is reported failed as disturbed")
    a.add_argument("--idle", type=int, default=120, help="seconds without keyboard or mouse input before an arm starts")
    a.add_argument("--probe", type=int, default=0, help="investigation: number of off/on pairs running only repeated work")
    args = a.parse_args()
    run = Run(args)
    run.probe(args.probe, 3, run.exe) if args.probe else run.go()
