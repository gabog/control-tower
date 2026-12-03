import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { timingDefaults } from "./timing.mjs";

const run = promisify(execFile);
const limit = 64;

/**
 * Read only direct PowerShell children of the candidate runtimes: managed shells and detached command launchers.
 * Return parent IDs, never command text.
 */
export async function readCommandParents(pids, signal) {
    if (process.platform !== "win32" || !pids.length || pids.length > limit || pids.some(p => !Number.isSafeInteger(p) || p <= 0)) return new Set();
    const filter = pids.map(p => `ParentProcessId=${p}`).join(" OR ");
    const script = `$ErrorActionPreference='Stop'
$children=Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CommandLine -OperationTimeoutSec 5 -Filter "(Name='pwsh.exe' OR Name='powershell.exe') AND (${filter})"
@($children | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -and ($_.CommandLine.Contains('$__copilotCommandFinished') -or ($_.CommandLine.Contains('$__copilotProcess') -and $_.CommandLine.Contains('copilot-detached-'))) } | ForEach-Object { [int]$_.ParentProcessId } | Sort-Object -Unique) | ForEach-Object { $_ }`;
    const exe = join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const { stdout } = await run(exe, ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
        { windowsHide: true, timeout: 8000, maxBuffer: 8192, signal });
    return new Set(stdout.trim().split(/\s+/).map(Number).filter(n => pids.includes(n)));
}

/**
 * Rate-limit the entire monitor, not each session. A negative check retires that candidate until new evidence.
 * A failed check retires nothing and is retried after the first retry delay, doubling up to the maximum retry delay; by default 30, 60, 120, then every 240 seconds.
 * A positive result stays current longer than the timer's check that rechecks it, because a waiting session writes nothing.
 * The four durations come from the Board menu and setTiming applies a change to the next check.
 */
export const backgroundSource = { read: readCommandParents, clock: Date.now, enabled: process.platform === "win32" };
export function backgroundChecks(onResult, { read, clock, enabled } = backgroundSource, timing = timingDefaults) {
    const checked = new Map();
    const abort = new AbortController();
    let since = -Infinity, failures = 0, pending, requested = new Map(), t = timing;
    // The wait is worked out from the saved timing at each check, so a change also moves a retry that is already waiting.
    const wait = () => failures ? Math.min(t.backgroundRetry * 2 ** (failures - 1), t.backgroundRetryMax) : t.backgroundInterval;
    function update(entries, isLocal) {
        const owners = new Map(), wanted = new Map(), now = clock();
        for (const [id, entry] of entries) {
            entry.backgroundRunning = entry.checkingBackground = false;
            for (const pid of entry.locks.keys()) owners.set(pid, owners.has(pid) ? null : id);
        }
        for (const [pid, id] of owners) {
            if (!enabled || !id || !isLocal(id)) continue;
            const entry = entries.get(id), since = entry.locks.get(pid), facts = entry.events?.facts;
            const jobs = [...(facts?.jobs ?? [])].filter(([, at]) => at > 0 && at >= since);
            // A replay window that starts after this process did may miss a command it launched earlier.
            const gap = Boolean(facts) && facts.jobsFrom !== 0 && (facts.jobsFrom == null || facts.jobsFrom >= since);
            if (jobs.length || gap) wanted.set(pid, JSON.stringify([id, since, gap, ...jobs]));
        }
        for (const [pid, rec] of checked) if (wanted.get(pid) !== rec.key) checked.delete(pid);
        if (!pending && now >= since + wait() && wanted.size && !abort.signal.aborted) {
            const pids = [...wanted.keys()].filter(p => !checked.has(p) || checked.get(p).running).sort((a, b) => (checked.get(a)?.at ?? 0) - (checked.get(b)?.at ?? 0)).slice(0, limit);
            if (pids.length) {
                since = now;
                requested = new Map(pids.map(pid => [pid, wanted.get(pid)]));
                pending = read(pids, abort.signal).catch(() => null).then(parents => {
                    if (abort.signal.aborted) return;
                    if (parents) { failures = 0; for (const pid of pids) checked.set(pid, { key: wanted.get(pid), running: parents.has(pid), at: clock() }); }
                    else { failures++; since = clock(); }
                    requested.clear();
                    update(entries, isLocal); // Recheck identity, lock and recorded completion before publishing.
                    onResult();
                }).finally(() => { pending = null; });
            }
        }
        for (const [pid, rec] of checked) if (rec.running && now - rec.at <= t.backgroundFresh) entries.get(owners.get(pid)).backgroundRunning = true;
        for (const [pid, key] of requested) if (wanted.get(pid) === key) entries.get(owners.get(pid)).checkingBackground = true;
    }
    return { update, setTiming(value) { t = value; }, stop() { abort.abort(); return pending; } };
}
