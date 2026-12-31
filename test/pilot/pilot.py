"""Run opt-in, offline Windows Electron pilot checks. See README.md for commands."""

import argparse
from contextlib import contextmanager
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path, PurePosixPath, PureWindowsPath
import shutil
import socket
import subprocess
import sys
import time
import uuid
import zipfile

sys.dont_write_bytecode = True
from fixture import COUNT, generate
from window_job import WindowJob, minimized


HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent


def _save(path, value):
    tmp = path.with_suffix(".writing")
    tmp.write_text(json.dumps(value, indent=2) + "\n", encoding="utf-8")
    tmp.replace(path)


def _progress(path, value):
    # Windows can refuse the replacement while a reader has status.json open.
    try:
        _save(path, value)
    except OSError as exc:
        print(f"Skipped status.json update: {exc.strerror}", file=sys.stderr)


def _env(root):
    # Do not inherit credentials, alternate data locations, custom modules, proxies, or Electron switches.
    keep = ("SYSTEMROOT", "WINDIR", "COMSPEC", "PATH", "PATHEXT", "SYSTEMDRIVE",
            "PROGRAMFILES", "PROGRAMFILES(X86)", "PROGRAMW6432", "PROCESSOR_ARCHITECTURE",
            "NUMBER_OF_PROCESSORS", "OS")
    env = {k: os.environ[k] for k in keep if k in os.environ}
    for name, child in (("COPILOT_HOME", "home"), ("CONTROL_TOWER_USER_DATA", "profile"),
                        ("CONTROL_TOWER_DESKTOP_DB", "desktop/pilot.sqlite"), ("USERPROFILE", "user"),
                        ("HOME", "user"), ("APPDATA", "roaming"), ("LOCALAPPDATA", "local"),
                        ("TMP", "temp"), ("TEMP", "temp"), ("GH_CONFIG_DIR", "user"),
                        ("XDG_CONFIG_HOME", "user"), ("PLAYWRIGHT_BROWSERS_PATH", "user")):
        env[name] = str(root / child)
    env.update(CONTROL_TOWER_DISABLE_UPDATES="1", GH_PROMPT_DISABLED="1", GIT_TERMINAL_PROMPT="0", NO_PROXY="127.0.0.1,localhost",
               ALL_PROXY="http://127.0.0.1:9", HTTPS_PROXY="http://127.0.0.1:9", HTTP_PROXY="http://127.0.0.1:9")
    return env


def _sample(job, state, seconds, status):
    points = []
    start = time.monotonic()
    while True:
        counters = job.counters()
        hwnd = job.window() if state != "closed" else None
        correct = counters["active"] == 0 if state == "closed" else (
            hwnd and bool(minimized(hwnd)) == (state == "minimized") and counters["active"] >= 2)
        if not correct:
            raise RuntimeError(f"Native window/process state changed during {state} sample")
        elapsed = time.monotonic() - start
        points.append({"seconds": elapsed, **counters})
        _progress(status, {"phase": state, "seconds": round(elapsed, 2), "targetSeconds": seconds,
                           "timeUtc": datetime.now(timezone.utc).isoformat()})
        if elapsed >= seconds:
            break
        time.sleep(min(5, seconds - elapsed))
    duration = points[-1]["seconds"] - points[0]["seconds"]
    def percent(key):
        return (points[-1][key] - points[0][key]) / 100_000 / duration
    job_pct, main_pct = percent("jobTicks"), percent("mainTicks")
    return {"seconds": duration, "combinedOneCorePercent": job_pct, "mainOneCorePercent": main_pct,
            "childrenOneCorePercent": job_pct-main_pct, "raw": points}


def _check_closed(job, out, report):
    sample = _sample(job, "closed", 5, out / "status.json")
    if sample["combinedOneCorePercent"] or sample["mainOneCorePercent"]:
        # The two counters are read separately. A late update can give a negative child CPU time.
        report["measurements"]["closed"] = {"seconds": sample["seconds"], "raw": sample["raw"]}
        raise RuntimeError("CPU counters changed after native Close; see the raw closed sample")
    report["measurements"]["closed"] = sample


def _close_window(job, out, report, *, sample):
    try:
        report["closeMilliseconds"] = job.close_window()
        if sample:
            _check_closed(job, out, report)
        report["closedNormally"] = True
    except (RuntimeError, OSError) as exc:
        report["closeError"] = str(exc)


@contextmanager
def _record_exit_error(report):
    try:
        yield
    except (RuntimeError, OSError, ValueError, subprocess.TimeoutExpired) as exc:
        # A failed driver can already have triggered a verified Close or reported why it could not.
        if "closeMilliseconds" not in report:
            report.setdefault("closeError", str(exc))
        launch_error = report.get("secondLaunch", {}).get("error")
        if launch_error:
            raise RuntimeError(f"Second launch failed: {launch_error}; exit failed: {exc}") from exc
        raise


def _driver_report(path, mode, returncode):
    result = json.loads(path.read_text(encoding="utf-8")) if path.is_file() else {}
    if not isinstance(result, dict):
        raise ValueError(f"Invalid {mode} report: expected a JSON object")
    if returncode or result.get("ok") is not True:
        return result, result.get("error") or (f"exit {returncode}" if returncode else "no successful check report")
    if mode == "exit" and result.get("quitOnClose") is not True:
        return result, result.get("closeError") or "The driver did not confirm quit-on-close"
    return result, None


def _board_script(root, out, env, mode, job, report):
    node = shutil.which("node")
    if not node:
        raise RuntimeError("Node executable is missing")
    # The board updates checks visit every catalogue state in three themes and three window sizes, which takes several minutes.
    proc = subprocess.run([node, str(HERE / "board.mjs"), mode, str(root), str(out)],
                          cwd=REPO, env=env, timeout=1800, capture_output=True)
    path = out / (f"{mode}.json" if mode in ("hidden", "restored", "exit") else "renderer.json")
    result, reason = _driver_report(path, mode, proc.returncode)
    if reason:
        if result.get("quitOnClose") is True:
            _close_window(job, out, report, sample=mode == "exit")
        elif result.get("closeError"):
            report["closeError"] = result["closeError"]
        raise RuntimeError(f"Renderer {mode} failed: {reason}")


def _second_launch(job, original, args, env):
    # A failure in the second job, including its cleanup, must not skip the original window's final Close.
    launch = {}
    start = time.monotonic()
    try:
        with WindowJob(args, env, REPO) as second:
            try:
                launch["exitMilliseconds"] = second.wait_for_exit()
            except (RuntimeError, OSError) as exc:
                launch["error"] = str(exc)
            counts = second.counters()
            launch.update(secondTreeRemaining=counts["active"], totalProcesses=counts["totalProcesses"])
            if counts["active"]:
                launch.setdefault("error", "The second launch left processes running after 8 seconds")
    except (RuntimeError, OSError) as exc:
        launch["cleanupError" if "error" in launch else "error"] = str(exc)
    # Waiting for the original window must not give the second copy extra time to exit.
    try:
        launch["sameWindow"] = job.wait_window() == original
        if not launch["sameWindow"]:
            raise RuntimeError("The second launch did not restore the original window")
    except (RuntimeError, OSError) as exc:
        launch["restoreError" if "error" in launch else "error"] = str(exc)
    launch["seconds"] = time.monotonic() - start
    return launch


def _check_failed_close(root, out, env, job, report):
    """Require the original board failure and a normal exit of the entire Windows job."""
    try:
        _board_script(root, out, dict(env, PILOT_FAIL_CHECK="1"), "verify", job, report)
    except RuntimeError as exc:
        if str(exc) != "Renderer verify failed: board verification: Intentional verification failure":
            raise
        report["expectedError"] = str(exc)
    else:
        raise RuntimeError("The board did not report the intentional failure")
    if not report.get("closedNormally"):
        raise RuntimeError(report.get("closeError", "The failed check did not trigger native Close"))
    elapsed = report["closeMilliseconds"]
    print(f"{report['expectedError']}; native Close took {elapsed} ms", flush=True)
    _check_closed(job, out, report)
    if elapsed >= 1000:
        raise RuntimeError(f"Native Close after a failed check took {elapsed} ms; expected under 1000 ms")


def _remove_profile(root):
    # Windows can briefly keep the extracted executable or a profile log open after the job ends.
    deadline = time.monotonic() + 5
    while True:
        try:
            shutil.rmtree(root)
            return
        except OSError as exc:
            if exc.winerror not in (5, 32) or time.monotonic() >= deadline:
                raise
            time.sleep(.1)


def _unpack(archive, root, report):
    dest = root / "integrated-package"
    with archive.open("rb") as source:
        report["zipSha256"] = hashlib.file_digest(source, "sha256").hexdigest()
        source.seek(0)
        with zipfile.ZipFile(source) as bundle:
            names = bundle.namelist()
            apps = [name for name in names if PurePosixPath(name).name == "Control Tower.exe"]
            if len(apps) != 1 or len(PurePosixPath(apps[0]).parts) != 2:
                raise ValueError("Expected one packaged Control Tower executable in its bundle folder")
            directory = PurePosixPath(apps[0]).parts[0]
            for name in names:
                p = PurePosixPath(name)
                if (not p.parts or p.parts[0] != directory or ".." in p.parts or "\\" in name
                        or ":" in name or p.is_absolute() or PureWindowsPath(name).drive
                        or any(part.rstrip(" .") != part for part in p.parts)):
                    raise ValueError("Unexpected path in packaged archive")
            bundle.extractall(dest)
    report["zipName"] = archive.name
    return dest / apps[0]


def _run(args, out, root, report):
    manifest = generate(root)
    _save(out / "fixture-summary.json", {"count": COUNT, "first": manifest["records"][0],
                                         "last": manifest["records"][-1], "source": "generated, not copied"})
    packaged = args.exe or (_unpack(args.zip, root, report) if getattr(args, "zip", None) else None)
    exe = (packaged or REPO / "node_modules/electron/dist/electron.exe").resolve(strict=True)
    env = _env(root)
    flags = [f"--user-data-dir={root / 'profile'}", "--disable-background-networking",
             "--proxy-server=http://127.0.0.1:9", "--proxy-bypass-list=127.0.0.1;localhost",
             "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1"]
    if args.mode == "release":
        # Covering a synthetic window must not suspend an interaction midway. Native minimize benchmarks retain their defaults.
        flags.append("--disable-features=CalculateNativeWinOcclusion")
    if args.mode != "blank":
        with socket.socket() as choose:
            choose.bind(("127.0.0.1", 0))
            port = choose.getsockname()[1]
        flags.extend(["--remote-debugging-address=127.0.0.1", f"--remote-debugging-port={port}"])
    app = [HERE / "blank.cjs"] if args.mode == "blank" else ([] if packaged else [REPO])
    report.update(executable=exe.name, executableBytes=exe.stat().st_size,
                  windowsBuild=sys.getwindowsversion().build, logicalCores=os.cpu_count(),
                  sessions=COUNT, requestedSeconds=args.seconds, warmupSeconds=args.warmup,
                  fullLength=args.mode in ("blank", "app") and args.seconds == 300 and args.warmup >= 15, measurements={})
    version = exe.parent / "version"
    if version.is_file():
        report["electronVersion"] = version.read_text(encoding="utf-8").strip()
    if packaged and args.mode != "blank":
        bundle = exe.parent / "resources" / "app.asar"
        if bundle.is_file():
            with bundle.open("rb") as f:
                report["appBundleSha256"] = hashlib.file_digest(f, "sha256").hexdigest()
    with WindowJob([exe, *flags, *app], env, REPO) as job:
        job.wait_window()
        if args.mode != "blank":
            job.wait_loopback(port)
            env["PILOT_VERIFIED_DEBUG_PORT"] = str(port)
            if args.mode == "failed-close":
                return _check_failed_close(root, out, env, job, report)
            # The worker exits (dropping its CDP connection) before collecting idle CPU.
            _board_script(root, out, env, {"app": "verify", "search": "search", "ui": "interact", "release": "release"}[args.mode], job, report)
            if args.mode == "ui":
                job.minimize()
                _board_script(root, out, env, "hidden", job, report)
                job.restore()
                _board_script(root, out, env, "restored", job, report)
            if args.mode in ("release", "ui"):
                original = job.window()
                if args.mode == "release":
                    job.request_close()
                    until = time.monotonic() + 5
                    while job.window() and time.monotonic() < until:
                        time.sleep(.05)
                    if job.window() or not job.counters()["active"]:
                        raise RuntimeError("Default Close did not hide the live pilot window")
                    report["closedToTray"] = True
                second_args = [exe, *(flag for flag in flags if not flag.startswith("--remote-debugging-")), *app]
                report["secondLaunch"] = _second_launch(job, original, second_args, env)
                if args.mode == "release":
                    with _record_exit_error(report):
                        _board_script(root, out, env, "exit", job, report)
        if args.mode in ("blank", "app"):
            for state in ("visible", "minimized"):
                if state == "minimized":
                    job.minimize()
                time.sleep(args.warmup)
                report["measurements"][state] = _sample(job, state, args.seconds, out / "status.json")
                _save(out / "measurement.json", report)
        _close_window(job, out, report, sample=True)
        launch = report.get("secondLaunch", {})
        if "error" in launch:
            raise RuntimeError(launch["error"])
        if "closeError" in report:
            raise RuntimeError(report["closeError"])


def _compare(args):
    blank, app = [json.loads(p.read_text(encoding="utf-8")) for p in (args.blank, args.app)]
    if [r.get("mode") for r in (blank, app)] != ["blank", "app"] or not all(
            r.get("ok") and r.get("fullLength") and r.get("closedNormally") for r in (blank, app)):
        raise ValueError("Comparison needs two successful, full-length blank and app measurements")
    for key in ("windowsBuild", "logicalCores", "sessions", "requestedSeconds", "warmupSeconds"):
        if blank[key] != app[key]:
            raise ValueError(f"Non-matching {key}")
    result = {"blankRun": args.blank.parent.name, "appRun": args.app.parent.name, "states": {}}
    for state in ("visible", "minimized", "closed"):
        def summarize(run):
            points = run["measurements"][state]["raw"]
            duration = points[-1]["seconds"] - points[0]["seconds"]
            combined = (points[-1]["jobTicks"] - points[0]["jobTicks"]) / 100_000 / duration
            average = run["measurements"][state]["combinedOneCorePercent"]
            if abs(average-combined) > .00001:
                raise ValueError(f"{state} mean does not match raw CPU")
            peak = max((b["jobTicks"]-a["jobTicks"]) / 100_000 / (b["seconds"]-a["seconds"])
                       for a, b in zip(points, points[1:]))
            return combined, peak
        (b, bp), (a, ap) = map(summarize, (blank, app))
        result["states"][state] = {"blank": b, "app": a, "appMinusBlank": a-b,
                                   "peakSampleBlank": bp, "peakSampleApp": ap,
                                   "combinedAtMost5Percent": a <= 5, "differenceAtMost5Percent": a-b <= 5}
    target = args.app.parent / "comparison.json"
    _save(target, result)
    print(target)
    return 0 if all(x["combinedAtMost5Percent"] for x in result["states"].values()) else 1


def main():
    """Create one fresh bounded run, or compare two completed runs."""
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="mode", required=True)
    for name in ("fixture", "blank", "ui", "search", "release", "app", "failed-close"):
        p = sub.add_parser(name)
        p.add_argument("--out", type=Path, required=True, help="Evidence directory outside the repository")
        p.add_argument("--scratch", type=Path, help="Parent for disposable profiles; default: evidence directory")
        p.add_argument("--seconds", choices=range(1, 301), type=int, default=300, metavar="1..300")
        p.add_argument("--warmup", choices=range(0, 61), type=int, default=15, metavar="0..60")
        target = p.add_mutually_exclusive_group()
        target.add_argument("--exe", type=Path, help="Packaged app executable; Electron runtime for blank")
        if name in ("app", "ui", "release", "failed-close"):
            target.add_argument("--zip", type=Path, help="Extract a local Windows ZIP into this run's scratch folder")
    compare = sub.add_parser("compare")
    compare.add_argument("--blank", type=Path, required=True)
    compare.add_argument("--app", type=Path, required=True)
    args = parser.parse_args()
    if args.mode == "compare":
        return _compare(args)
    parent, scratch = args.out.resolve(), (args.scratch or args.out).resolve()
    if any(p == REPO or REPO in p.parents for p in (parent, scratch)):
        parser.error("Evidence and scratch belong outside the checkout")
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ") + "-" + uuid.uuid4().hex[:8]
    out = parent / (args.mode + "-" + stamp)
    out.mkdir(parents=True, exist_ok=False)
    scratch.mkdir(parents=True, exist_ok=True)
    root = out / "synthetic" if args.mode == "fixture" else scratch / ("profile-" + stamp)
    report = {"mode": args.mode, "ok": False, "timeUtc": datetime.now(timezone.utc).isoformat()}
    print(out, flush=True)
    try:
        if args.mode == "fixture":
            manifest = generate(root)
            report.update(sessions=manifest["count"], eventFiles=len(list((root / "home/session-state").glob("*/events.jsonl"))))
        else:
            _run(args, out, root, report)
        report["ok"] = True
    except Exception as exc:
        report["error"] = str(exc)
    finally:
        if args.mode != "fixture" and root.exists():
            try:
                _remove_profile(root)
            except OSError as exc:
                report.update(ok=False, cleanupError=str(exc))
        _save(out / "measurement.json", report)
        _progress(out / "status.json", {"phase": "finished" if report["ok"] else "failed"})
    print("ok" if report["ok"] else report, flush=True)
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
