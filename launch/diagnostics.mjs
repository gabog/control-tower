import { randomUUID } from "node:crypto";
import { appendFile, lstat, mkdir, open, readFile, readdir, rm } from "node:fs/promises";
import { release } from "node:os";
import { join } from "node:path";
import { errorFacts, validErrorFacts } from "../board/problem-record.js";
import { preferences } from "../watch-sessions/preferences.mjs";
import { regular, settingsFile } from "../watch-sessions/settings.mjs";

const root = new URL("../", import.meta.url).href;
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const version = /^\d{1,6}(?:\.\d{1,9}){1,3}(?:-[a-zA-Z0-9]{1,16}(?:\.[a-zA-Z0-9]{1,16}){0,3})?$/;
const fileName = /^problems-(\d{13})\.jsonl$/;
const maxAge = 14 * 86400000, maxFiles = 5, maxFileBytes = 1000000, maxPending = 128;
const kinds = ["startup-error", "app-error", "main-exception", "main-rejection", "board-error", "board-rejection",
    "process-exit", "reader-error", "reader-exit", "board-freeze"];
const stages = ["prepare-profile", "start-session-reader", "start-server", "open-window", "load-board", "read-sessions", "running"];
const reasons = ["abnormal-exit", "killed", "crashed", "oom", "launch-failed", "integrity-failure", "memory-eviction", "unknown"];
const roles = ["main", "reader", "board", "graphics", "helper"];
const fields = ["kind", "observedAtUtc", "stage", "process", "category", "code", "reason", "outcome", "exitCode", "durationMs"];
const localFields = ["schema", "app", "launch", "run", "performance", "startupFinished", "freezeId", "frames"];
const appFields = ["version", "electronVersion", "platform", "osVersion", "architecture"];
const inList = (value, keys) => value != null && Object.getPrototypeOf(value) === Object.prototype && Object.keys(value).every(k => keys.includes(k));
const validVersion = v => v === null || (typeof v === "string" && version.test(v));
const validId = v => typeof v === "string" && uuid.test(v);
const exitCode = code => Number.isSafeInteger(code) && code >= -2147483648 && code <= 4294967295;
const isoTime = value => typeof value === "string" && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const sameLaunch = (a, b) => a.launch === b.launch && appFields.every(key => a.app[key] === b.app[key]);
const publicProblem = record => Object.fromEntries(fields.filter(k => record[k] !== undefined).map(k => [k, record[k]]));

/** The complete structured record contract. Native memory dumps never enter these records. */
export const problemContract = { kinds, fields, localFields, appFields, stages, reasons, roles };

/** Rejects extra fields, raw strings and invalid nested records both before writing and after reading. */
export function validProblem(r) {
    if (!inList(r, [...localFields, ...fields]) || r.schema !== 1 || !validId(r.launch) || !isoTime(r.observedAtUtc) ||
        typeof r.startupFinished !== "boolean" || !kinds.includes(r.kind) || !stages.includes(r.stage) || !roles.includes(r.process) ||
        !["unknown", "recording", "off"].includes(r.performance) || (r.performance === "recording" ? !validId(r.run) : r.run !== null)) return false;
    const app = r.app;
    if (!inList(app, appFields) || !app.version || ![app.version, app.electronVersion, app.osVersion].every(validVersion) ||
        !["win32", "darwin", "linux", "other"].includes(app.platform) || !["x64", "arm64", "ia32", "other"].includes(app.architecture)) return false;
    if (!validErrorFacts(r, r.process === "board") || (r.exitCode !== undefined && !exitCode(r.exitCode)) ||
        (r.reason !== undefined && !reasons.includes(r.reason))) return false;
    if (r.kind !== "board-freeze") return r.freezeId === undefined && r.durationMs === undefined && r.outcome === undefined;
    return r.process === "board" && validId(r.freezeId) && (r.outcome === "recovered" ? Number.isSafeInteger(r.durationMs) && r.durationMs >= 0 :
        r.outcome === "recovery-not-recorded" && r.durationMs === undefined);
}

/** Reads recording and dump choices before starting the reader or any native crash capture. */
export async function savedRecordingChoices(dataDir) {
    const { settingsPath } = await settingsFile({ dataDir, home: process.env.COPILOT_HOME, desktopDb: process.env.CONTROL_TOWER_DESKTOP_DB });
    const saved = await regular(settingsPath) ? JSON.parse(await readFile(settingsPath, "utf8"))?.preferences : undefined;
    return { recordProblems: saved?.recordProblems === undefined ? preferences.recordProblems : saved.recordProblems === true,
        keepCrashDumps: saved?.keepCrashDumps === true, recordPerformance: saved?.recordPerformance !== false };
}

async function entries(directory) {
    try {
        if (!(await lstat(directory)).isDirectory()) throw new Error("The diagnostics folder is not a directory.");
        return await readdir(directory, { withFileTypes: true });
    } catch (error) {
        if (error.code === "ENOENT") return [];
        throw error;
    }
}

async function retain(files, now) {
    files.sort((a, b) => b.time - a.time);
    const kept = [];
    for (const file of files) {
        if (now - file.time >= maxAge || kept.length >= maxFiles) await rm(file.path, { force: true });
        else kept.push(file);
    }
    return kept.reverse();
}

/** Prunes only Electron dump files, never its database, other application files or linked directories. */
export async function pruneDumps(directory, now = Date.now()) {
    const dumps = [];
    async function collect(dir, depth) {
        for (const item of await entries(dir)) {
            const path = join(dir, item.name);
            if (depth === 0 && item.isDirectory() && ["reports", "completed", "pending", "new"].includes(item.name)) await collect(path, 1);
            if (!item.isFile() || !/\.dmp$/i.test(item.name)) continue;
            const info = await regular(path);
            if (info) dumps.push({ path, time: Number(info.mtimeMs) });
        }
    }
    await collect(directory, 0);
    await retain(dumps, now);
}

/** Starts Electron's one-way crash reporter only for a previously saved opt-in. */
export async function startDumps(app, reporter, directory) {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    if (!(await lstat(directory)).isDirectory()) throw new Error("The crash dump folder is not available.");
    app.setPath("crashDumps", directory);
    reporter.start({ uploadToServer: false });
}

/** Keeps a bounded local error log independent of the reader, which may be the failing component. */
export function createDiagnostics({ directory, version: build, clock = Date.now, monotonic = () => performance.now() }) {
    const app = { version: build, electronVersion: process.versions.electron ?? null, platform: process.platform,
        osVersion: version.test(release()) ? release() : null, architecture: ["x64", "arm64", "ia32"].includes(process.arch) ? process.arch : "other" };
    const launch = randomUUID();
    let enabled = false, stage = "prepare-profile", measurement = "unknown", run = null, freeze = null;
    let queue = Promise.resolve(), pending = 0, incomplete = false, activeFile;

    // Readers and retention must not see an unfinished append or remove its destination.
    function schedule(work) {
        const result = queue.then(work);
        // Return the error to the caller, but let Retry read again. Only a lost write leaves a lasting gap.
        queue = result.catch(() => {});
        return result;
    }

    async function logs(now) {
        const files = [];
        for (const item of await entries(directory)) {
            const match = fileName.exec(item.name);
            if (!match || !item.isFile()) continue;
            const path = join(directory, item.name), file = await regular(path);
            if (file) files.push({ path, time: Number(match[1]), bytes: Number(file.size) });
        }
        return retain(files, now);
    }

    async function append(line) {
        const now = clock();
        await mkdir(directory, { recursive: true, mode: 0o700 });
        const files = await logs(now), last = files.at(-1);
        if (last && last.path !== activeFile && last.bytes) {
            // A previous process may have stopped in the middle of a line.
            const file = await open(last.path, "r");
            try {
                const end = Buffer.alloc(1);
                await file.read(end, 0, 1, last.bytes - 1);
                if (end[0] !== 10) line = "\n" + line;
            } finally { await file.close(); }
        }
        if (last && last.bytes + Buffer.byteLength(line) <= maxFileBytes) {
            await appendFile(last.path, line, { mode: 0o600 });
            activeFile = last.path;
            return;
        }
        const stamp = Math.max(now, (last?.time ?? 0) + 1);
        if (files.length === maxFiles) await rm(files[0].path);
        const path = join(directory, `problems-${stamp}.jsonl`);
        await appendFile(path, line.trimStart(), { flag: "wx", mode: 0o600 });
        activeFile = path;
    }

    function record(event) {
        if (!enabled) return false;
        const r = { schema: 1, app, launch, performance: measurement, run, startupFinished: stage === "running",
            observedAtUtc: new Date(clock()).toISOString(), stage, ...event };
        if (!validProblem(r) || pending >= maxPending) { incomplete = true; return false; }
        const line = `${JSON.stringify(r)}\n`;
        pending++;
        schedule(async () => {
            try { await append(line); }
            catch {
                incomplete = true; activeFile = null;
                console.warn("A problem record could not be saved.");
            } finally { pending--; }
        });
        return true;
    }

    async function latest() {
        const now = clock(), rows = [], freezes = new Map();
        let unreadable = false;
        for (const file of await logs(now)) {
            if (file.bytes > maxFileBytes) { unreadable = true; continue; }
            const text = await readFile(file.path, "utf8");
            for (const line of text.split("\n")) {
                if (!line.trim()) continue;
                let r;
                try { r = JSON.parse(line); } catch { unreadable = true; continue; }
                if (!validProblem(r)) { unreadable = true; continue; }
                const time = Date.parse(r.observedAtUtc);
                if (time <= now - maxAge || time > now) continue;
                if (r.kind === "board-freeze") {
                    const id = `${r.launch}:${r.freezeId}`;
                    if (freezes.has(id)) {
                        const index = freezes.get(id);
                        if (r.outcome === "recovered" && r.observedAtUtc === rows[index].observedAtUtc) rows[index] = r;
                        else unreadable = true;
                        continue;
                    }
                    freezes.set(id, rows.length);
                }
                rows.push(r);
            }
        }
        const last = rows.findLast(r => !["board-error", "board-rejection", "main-rejection"].includes(r.kind));
        if (!last) return { latest: null, incomplete: unreadable || incomplete };
        const at = Date.parse(last.observedAtUtc);
        const related = rows.filter(r => r !== last && sameLaunch(r, last) &&
            Date.parse(r.observedAtUtc) >= at - 300000 && Date.parse(r.observedAtUtc) <= at + 60000).reverse();
        return { latest: publicProblem(last), app: last.app, performance: last.performance, run: last.run, incomplete: unreadable || incomplete,
            problemRecords: [last, ...related.slice(0, 19)].map(publicProblem), omittedProblemRecords: Math.max(0, related.length - 19) };
    }

    return {
        get recording() { return enabled; },
        get pending() { return pending !== 0; },
        record,
        latest: () => schedule(latest),
        setRecording(on) { enabled = on === true; if (!enabled) freeze = null; },
        setStage(next) { stage = next; },
        setPerformance(on, id) {
            run = on && validId(id) ? id : null;
            measurement = run ? "recording" : on ? "unknown" : "off";
        },
        failure(kind, process, error, step = stage) {
            if (!enabled) return;
            record({ kind, process, stage: step, ...errorFacts(error, root) });
        },
        exited(process, details) {
            if (details.reason === "clean-exit") return;
            record({ kind: "process-exit", process, reason: reasons.includes(details.reason) ? details.reason : "unknown",
                ...(exitCode(details.exitCode) && { exitCode: details.exitCode }) });
        },
        freeze() {
            if (!enabled || freeze) return;
            const event = { kind: "board-freeze", process: "board", freezeId: randomUUID(), observedAtUtc: new Date(clock()).toISOString(), stage };
            if (record({ ...event, outcome: "recovery-not-recorded" })) freeze = { event, started: monotonic(), run, measurement };
        },
        resume() {
            if (!freeze) return;
            const pair = freeze;
            freeze = null;
            record({ ...pair.event, startupFinished: pair.event.stage === "running", run: pair.run, performance: pair.measurement,
                outcome: "recovered", durationMs: Math.max(0, Math.round(monotonic() - pair.started)) });
        },
        interrupt() { freeze = null; },
        prune: () => schedule(() => logs(clock())),
        flush: () => queue,
    };
}
