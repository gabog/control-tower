import { randomUUID } from "node:crypto";
import { appendFile, lstat, mkdir, open, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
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
const otherErrors = new Set(["board-error", "board-rejection", "main-rejection"]);
const maxRejections = 20;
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
    // A refused profile is not an unreadable preference. No writer may start there.
    const { settingsPath } = await settingsFile({ dataDir, home: process.env.COPILOT_HOME, desktopDb: process.env.CONTROL_TOWER_DESKTOP_DB });
    let saved;
    try {
        if (await regular(settingsPath)) saved = JSON.parse(await readFile(settingsPath, "utf8"))?.preferences;
    } catch {
        console.warn("Recording settings could not be read. Using the defaults without crash dumps.");
    }
    return { recordProblems: typeof saved?.recordProblems === "boolean" ? saved.recordProblems : preferences.recordProblems,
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

async function retain(files, now, remove = true) {
    files.sort((a, b) => b.time - a.time);
    const kept = [];
    for (const file of files) {
        if (now - Math.max(file.time, file.modified ?? 0) < maxAge && kept.length < maxFiles) kept.push(file);
        else if (remove) await rm(file.path, { force: true });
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

function parseRecord(line) {
    let record;
    try { record = JSON.parse(line); } catch { return null; }
    return validProblem(record) ? record : null;
}

/** Keeps a bounded local error log independent of the reader and notifies About after a batch of writes. */
export function createDiagnostics({ directory, version: build, clock = Date.now, monotonic = () => performance.now(), onChange, readLog = readFile }) {
    const app = { version: build, electronVersion: process.versions.electron ?? null, platform: process.platform,
        osVersion: version.test(release()) ? release() : null, architecture: ["x64", "arm64", "ia32"].includes(process.arch) ? process.arch : "other" };
    const launch = randomUUID();
    const rejections = new Set();
    let enabled = false, stage = "prepare-profile", measurement = "unknown", run = null, freeze = null;
    let queue = Promise.resolve(), pending = 0, incomplete = false, activeFile;

    // Readers and retention must not see an unfinished append or remove its destination.
    function schedule(work) {
        const result = queue.then(work);
        // Return the error to the caller, but let Retry read again. Only a lost write leaves a lasting gap.
        queue = result.catch(() => {});
        return result;
    }

    async function logs(now, readStatus) {
        const files = [];
        for (const item of await entries(directory)) {
            const match = fileName.exec(item.name);
            if (!match || !item.isFile()) continue;
            const path = join(directory, item.name);
            try {
                const file = await regular(path);
                if (file) files.push({ path, time: Number(match[1]), modified: Number(file.mtimeMs), bytes: Number(file.size) });
            } catch (error) {
                if (!readStatus) throw error;
                readStatus.incomplete = true;
            }
        }
        return retain(files, now, !readStatus);
    }

    async function prune() {
        const now = clock();
        for (const file of await logs(now)) {
            // A new append can keep an older file alive. Remove just the expired lines at scheduled cleanup.
            if (now - file.time < maxAge || file.bytes > maxFileBytes) continue;
            const text = await readLog(file.path, "utf8"), kept = [];
            for (const line of text.split("\n")) {
                if (!line.trim()) continue;
                const record = parseRecord(line);
                if (!record) incomplete = true;
                else if (Date.parse(record.observedAtUtc) > now - maxAge) kept.push(line);
            }
            if (!kept.length) { await rm(file.path, { force: true }); continue; }
            const remaining = kept.join("\n") + "\n";
            if (remaining === text) continue;
            const temp = `${file.path}.${randomUUID()}.tmp`;
            try {
                await writeFile(temp, remaining, { flag: "wx", mode: 0o600 });
                await rename(temp, file.path);
            } finally { await rm(temp, { force: true }); }
        }
    }

    async function append(line, otherError) {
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
        const fits = last && last.bytes + Buffer.byteLength(line) <= maxFileBytes;
        // Reserve the final file for incidents, including the write that would create it.
        const destination = files.length + (fits ? 0 : 1);
        if (otherError && destination >= maxFiles) { incomplete = true; return false; }
        if (fits) {
            await appendFile(last.path, line, { mode: 0o600 });
            activeFile = last.path;
            return true;
        }
        const stamp = Math.max(now, (last?.time ?? 0) + 1);
        if (files.length === maxFiles) await rm(files[0].path);
        const path = join(directory, `problems-${stamp}.jsonl`);
        await appendFile(path, line.trimStart(), { flag: "wx", mode: 0o600 });
        activeFile = path;
        return true;
    }

    function enqueue(event) {
        if (!enabled) return false;
        const r = { schema: 1, app, launch, performance: measurement, run, startupFinished: stage === "running",
            observedAtUtc: new Date(clock()).toISOString(), stage, ...event };
        if (!validProblem(r)) { incomplete = true; return false; }
        const otherError = otherErrors.has(r.kind);
        if (pending >= (otherError ? maxPending / 2 : maxPending)) { incomplete = true; return false; }
        let signature;
        if (r.kind === "main-rejection") {
            signature = JSON.stringify([r.category, r.code, r.frames?.map(({ file, line }) => [file, line])]);
            if (rejections.has(signature)) return false;
            if (rejections.size >= maxRejections) { incomplete = true; return false; }
            rejections.add(signature);
        }
        const line = `${JSON.stringify(r)}\n`;
        pending++;
        return schedule(async () => {
            let saved = false;
            try { saved = await append(line, otherError); }
            catch {
                incomplete = true; activeFile = null;
                console.warn("A problem record could not be saved.");
            } finally {
                if (!saved && signature) rejections.delete(signature);
                pending--;
                if (!pending) onChange?.();
            }
            return saved;
        });
    }

    // Freeze pairing needs the queue decision immediately. The board waits for the actual write.
    const record = event => Boolean(enqueue(event));

    async function latest() {
        const now = clock(), rows = [], freezes = new Map();
        const status = { incomplete };
        for (const file of await logs(now, status)) {
            if (file.bytes > maxFileBytes) { status.incomplete = true; continue; }
            let text;
            try { text = await readLog(file.path, "utf8"); }
            catch { status.incomplete = true; continue; }
            for (const line of text.split("\n")) {
                if (!line.trim()) continue;
                const r = parseRecord(line);
                if (!r) { status.incomplete = true; continue; }
                const time = Date.parse(r.observedAtUtc);
                if (time <= now - maxAge || time > now) continue;
                if (r.kind === "board-freeze") {
                    const id = `${r.launch}:${r.freezeId}`;
                    if (freezes.has(id)) {
                        const index = freezes.get(id);
                        if (r.outcome === "recovered" && r.observedAtUtc === rows[index].observedAtUtc) rows[index] = r;
                        else status.incomplete = true;
                        continue;
                    }
                    freezes.set(id, rows.length);
                }
                rows.push(r);
            }
        }
        const last = rows.findLast(r => !otherErrors.has(r.kind));
        status.recordCount = rows.length;
        if (!last && rows.length) status.lastErrorAtUtc = rows.at(-1).observedAtUtc;
        if (!last) return { latest: null, ...status };
        const at = Date.parse(last.observedAtUtc);
        const related = rows.filter(r => r !== last && sameLaunch(r, last) &&
            Date.parse(r.observedAtUtc) >= at - 300000 && Date.parse(r.observedAtUtc) <= at + 60000).reverse();
        return { latest: publicProblem(last), app: last.app, performance: last.performance, run: last.run, ...status,
            problemRecords: [last, ...related.slice(0, 19)].map(publicProblem), omittedProblemRecords: Math.max(0, related.length - 19) };
    }

    return {
        get recording() { return enabled; },
        get pending() { return pending !== 0; },
        record,
        /** Returns true only when the board error was appended to the log. */
        async recordBoard(problem) { return enqueue({ ...problem, process: "board" }); },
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
        prune: () => schedule(prune),
        flush: () => queue,
    };
}
