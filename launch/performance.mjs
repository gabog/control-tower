import { appendFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { getHeapStatistics } from "node:v8";

// One bounded local collector for docs/ux/performance.md. The worker owns aggregation and storage; main samples processes and the
// board sends bounded summaries. Records hold only numbers, booleans, fixed categories, version strings and one random run ID.
export const SCHEMA = 1;
export const STATES = ["startup", "focused", "unfocused", "minimized", "tray"];
export const ROLES = ["main", "renderer", "graphics", "helper"];
export const OUTCOMES = ["ok", "failed", "cancelled", "partial", "empty", "unavailable", "timeout"];
export const KINDS = ["scan.startup", "scan.change", "scan.reconcile", "scan.full", "scan.manual", "scan.queue", "read.events", "read.workspace",
    "db.desktop", "db.usage", "cards.build", "save.settings", "server.serialize", "server.deliver", "github.discovery", "github.batch",
    "search.message", "search.title", "render.update", "render.ack", "render.longtask", "input.ack", "startup.window", "startup.worker",
    "startup.board", "startup.usable", "loop.main", "loop.worker"];
// Summed per operation kind; every other numeric field name is rejected.
export const SUMS = ["bytes", "records", "reads", "reused", "rows", "sessions", "results", "cards", "created", "updated", "removed", "streams",
    "backpressure", "queueMs", "openMs", "queryMs", "closeMs", "parseMs", "elements", "notifications", "hits", "misses"];
// Duration bucket upper edges in milliseconds; the last bucket is open ended. Percentiles taken from them are approximate.
export const EDGES = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 30000, Infinity];
export const LIMITS = { sampleMs: 5000, summaryMs: 60000, maxAgeMs: 7 * 86400000, maxBytes: 10 * 1048576, pendingBytes: 1048576, fileBytes: 1048576, gapMs: 12500, windowMs: 300000 };
const CATEGORIES = ["write", "full", "access", "read", "clear", "collector", "worker", "renderer"];
const THEMES = ["light", "dark", "breeze", "unknown"], MOTION = ["full", "reduced", "unknown"];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const version = /^\d{1,6}(?:\.\d{1,9}){1,3}(?:-[0-9A-Za-z]{1,16}(?:\.[0-9A-Za-z]{1,16}){0,3})?$/;
const strings = { run: v => uuid.test(v), build: v => version.test(v), electron: v => version.test(v), node: v => version.test(v), chrome: v => version.test(v),
    os: v => version.test(v), platform: v => ["win32", "darwin", "linux", "other"].includes(v), arch: v => ["x64", "arm64", "ia32", "other"].includes(v),
    state: v => STATES.includes(v), role: v => ROLES.includes(v), outcome: v => OUTCOMES.includes(v), category: v => CATEGORIES.includes(v),
    theme: v => THEMES.includes(v), motion: v => MOTION.includes(v), kind: v => v === "summary" || v === "report", source: v => ["ordinary", "fixture"].includes(v),
    unsupported: v => ["processor", "privateMemory", "residentMemory", "heap", "longTasks", "loopDelay"].includes(v) };
const fields = new Set(["schema", "theme", "motion", "start", "end", "excludedMs", "gaps", "samples", "expected", "ops", "count", "failures", "cancelled", "totalMs", "min", "max",
    "buckets", "sums", "processes", "ordinal", "cpu", "cpuMax", "cpuSamples", "residentKiB", "residentMaxKiB", "privateKiB", "privateMaxKiB", "exited",
    "heap", "worker", "mainHeapMiB", "workerHeapMiB", "rendererHeapMiB", "heapLimitMiB", "util", "workload", "context", "logical", "memoryMiB", "width", "height",
    "scale", "sampleMs", "summaryMs", "dropped", "malformed", "rejected", "errors", "unclean", "firstLaunch", "uncleanPrior", "last", "unsupported",
    "sessionsKnown", "sessionsScanned", "cardsShown", "cardsFiltered", "notifications", "watchers", "batches", "bytes", "remote",
    ...Object.keys(strings), ...KINDS, ...SUMS, ...CATEGORIES, ...ROLES]);

/** True when a value holds only allowlisted keys, finite numbers from 0 to 4e12 (a millisecond time before 2096), booleans, null and approved strings. */
export function validate(value, key = "", depth = 0) {
    if (depth > 8) return false;
    if (value === null || typeof value === "boolean") return true;
    if (typeof value === "number") return Number.isFinite(value) && value >= 0 && value <= 4e12;
    if (typeof value === "string") return Boolean(strings[key]?.(value));
    if (Array.isArray(value)) return value.length <= 32 && value.every(v => validate(v, key, depth + 1));
    if (typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype) return false;
    return Object.entries(value).every(([k, v]) => fields.has(k) && validate(v, k, depth + 1));
}

/** An empty duration distribution with fixed buckets. */
export function histogram() { return { count: 0, failures: 0, cancelled: 0, totalMs: 0, min: null, max: null, buckets: EDGES.map(() => 0), sums: {} }; }

/** Adds one operation; outcome and named counts are optional. */
export function record(h, ms, { outcome = "ok", ...sums } = {}) {
    const value = Math.max(0, Number.isFinite(ms) ? ms : 0);
    h.count++; h.totalMs += value; h.min = h.min === null ? value : Math.min(h.min, value); h.max = h.max === null ? value : Math.max(h.max, value);
    h.buckets[EDGES.findIndex(edge => value <= edge)]++;
    if (outcome === "cancelled") h.cancelled++; else if (outcome !== "ok" && outcome !== "empty") h.failures++;
    for (const [k, v] of Object.entries(sums)) if (SUMS.includes(k) && Number.isFinite(v) && v >= 0) h.sums[k] = (h.sums[k] || 0) + v;
    return h;
}

/** Combines distributions from separate intervals without averaging percentiles. */
export function merge(into, from) {
    into.count += from.count; into.failures += from.failures; into.cancelled += from.cancelled; into.totalMs += from.totalMs;
    if (from.min !== null) into.min = into.min === null ? from.min : Math.min(into.min, from.min);
    if (from.max !== null) into.max = into.max === null ? from.max : Math.max(into.max, from.max);
    from.buckets.forEach((n, i) => { into.buckets[i] += n; });
    for (const [k, v] of Object.entries(from.sums || {})) into.sums[k] = (into.sums[k] || 0) + v;
    return into;
}

/** The upper edge of the bucket holding the given fraction of operations, capped by the observed maximum; null when empty. */
export function percentile(h, fraction) {
    if (!h.count) return null;
    let seen = 0;
    for (let i = 0; i < EDGES.length; i++) { seen += h.buckets[i]; if (seen >= fraction * h.count) return Math.min(EDGES[i], h.max); }
    return h.max;
}

/** Reads Electron's process list once per call; CPU is the change in cumulative seconds over monotonic elapsed time, times 100. */
export function createSampler({ metrics, boardPid = () => 0, now = () => performance.now() }) {
    const known = new Map(), ordinals = {};
    let last = 0;
    const roleOf = m => m.type === "Browser" ? "main" : m.type === "GPU" ? "graphics" : m.type === "Tab" && m.pid === boardPid() ? "renderer" : "helper";
    return {
        /** Forgets every CPU baseline, after sleep or a missed sample, so the next read is a baseline rather than a spike. */
        reset() { last = 0; for (const p of known.values()) p.cpu = null; },
        read() {
            const at = now(), elapsedMs = last ? at - last : 0, gap = elapsedMs > LIMITS.gapMs, seen = new Set(), processes = [];
            last = at;
            for (const m of metrics()) {
                const key = `${m.pid}:${m.creationTime}`, role = roleOf(m);
                seen.add(key);
                let p = known.get(key);
                if (!p) known.set(key, p = { ordinal: ordinals[role] = (ordinals[role] || 0) + 1, cpu: null });
                const total = m.cpu?.cumulativeCPUUsage, counted = typeof total === "number" && Number.isFinite(total);
                const cpu = counted && p.cpu !== null && !gap && elapsedMs > 0 && total >= p.cpu ? (total - p.cpu) / (elapsedMs / 1000) * 100 : null;
                p.cpu = counted ? total : null;
                const kib = v => typeof v === "number" && Number.isFinite(v) ? v : null;
                processes.push({ role, ordinal: p.ordinal, cpu, counted, residentKiB: kib(m.memory?.workingSetSize), privateKiB: kib(m.memory?.privateBytes) });
            }
            let exited = 0;
            for (const key of known.keys()) if (!seen.has(key)) { known.delete(key); exited++; }
            return { elapsedMs, gap, processes, exited };
        },
    };
}

const day = 86400000, isRecordFile = name => /^perf-\d{13}-\d{1,6}\.jsonl$/.test(name), isTemp = name => name.endsWith(".tmp");
const ours = name => isRecordFile(name) || isTemp(name) || name === "state.json";

/** Deletes measurement files older than maxAgeMs, then the oldest until all files, temporary ones included, fit in maxBytes. */
export async function prune(dir, now = Date.now(), { maxAgeMs = LIMITS.maxAgeMs, maxBytes = LIMITS.maxBytes, keep = "", fs = { readdir, stat, rm } } = {}) {
    let names;
    try { names = await fs.readdir(dir); } catch { return { removed: 0, bytes: 0 }; }
    const files = [];
    for (const name of names.filter(n => isRecordFile(n) || isTemp(n))) {
        // A record file's age is the later of its last write and the start time in its name, so an injected clock ages files the same way.
        try { const info = await fs.stat(join(dir, name)); files.push({ name, size: info.size, time: Math.max(info.mtimeMs, isRecordFile(name) ? Number(name.slice(5, 18)) : 0), temp: isTemp(name) }); } catch { /* Removed meanwhile. */ }
    }
    // Stale temporary files go first, then the oldest records. The file being written and a temporary file younger than a minute,
    // which may be a save in progress, go last.
    const last = f => f.name === keep || (f.temp && f.time >= now - 60000);
    files.sort((a, b) => (last(a) - last(b)) || (b.temp - a.temp) || a.time - b.time);
    let bytes = files.reduce((n, f) => n + f.size, 0), removed = 0;
    for (const f of files) {
        if (!(f.time < now - maxAgeMs || bytes > maxBytes || (f.temp && f.time < now - 60000))) continue;
        try { await fs.rm(join(dir, f.name), { force: true }); bytes -= f.size; removed++; } catch { /* Counted on the next pass. */ }
    }
    return { removed, bytes };
}

/** Parses every complete valid record; torn, malformed or private records are counted and skipped without exposing their text. */
export async function readRecords(dir, since = 0, fs = { readdir, readFile }) {
    const records = [];
    let malformed = 0, names = [];
    try { names = (await fs.readdir(dir)).filter(isRecordFile).sort(); } catch (error) { return { records, malformed, failed: true, missing: error?.code === "ENOENT" }; }
    for (const name of names) {
        let text;
        try { text = await fs.readFile(join(dir, name), "utf8"); } catch { malformed++; continue; }
        for (const line of text.split("\n")) {
            if (!line.trim()) continue;
            let value;
            try { value = JSON.parse(line); } catch { malformed++; continue; }
            if (value?.kind === "summary" && validate(value) && value.end >= since) records.push(value); else malformed++;
        }
    }
    return { records, malformed, failed: false };
}

/** One versioned report of every retained interval for a build; also used while recording is off, when saved results are historical. */
export async function buildReport(dir, context, { now = () => Date.now(), fs = { readdir, readFile }, limits = LIMITS, dropped = 0, rejected = 0 } = {}) {
    const at = now(), read = await readRecords(dir, at - limits.maxAgeMs, fs);
    if (read.failed && !read.missing) throw new Error("Saved measurements could not be read.");
    const intervals = read.records.filter(r => r.build === context.build), runs = {};
    for (const r of intervals) ((runs[r.run] ??= {})[r.state] ??= []).push(r);
    const start = intervals.length ? Math.min(...intervals.map(r => r.start)) : null, end = intervals.length ? Math.max(...intervals.map(r => r.end)) : null;
    return { schema: SCHEMA, kind: "report", build: context.build, createdAt: at, context: { ...context }, start, end,
        coverage: { intervals: intervals.length, samples: intervals.reduce((n, r) => n + r.samples, 0), expected: intervals.reduce((n, r) => n + r.expected, 0),
            excludedMs: intervals.reduce((n, r) => n + r.excludedMs, 0), gaps: intervals.reduce((n, r) => n + r.gaps, 0), malformed: read.malformed, dropped, rejected },
        runs: Object.entries(runs).map(([id, states]) => ({ run: id, states })), definitions, retention: { ...LIMITS, maxAgeMs: limits.maxAgeMs, maxBytes: limits.maxBytes } };
}

/** Deletes only measurement records, temporary files and the run state; a missing folder counts as already clear. */
export async function clearFiles(dir, fs = { readdir, rm }) {
    let names = [];
    try { names = (await fs.readdir(dir)).filter(ours); } catch (error) { if (error?.code !== "ENOENT") throw new Error("Saved measurements could not be cleared."); }
    const results = await Promise.allSettled(names.map(name => fs.rm(join(dir, name), { force: true })));
    if (results.some(r => r.status === "rejected")) throw new Error("Some saved measurements could not be cleared.");
}

const category = error => ["ENOSPC", "EDQUOT"].includes(error?.code) ? "full" : ["EACCES", "EPERM", "EROFS"].includes(error?.code) ? "access" : "write";

/**
 * Collects one measurement run in the worker. Only exists while recording is on; off means no collector, timers or observers.
 * @remarks Summaries close every 60 seconds of wall time, on a window state change and on a gap, and are appended to an hourly
 * or 1 MiB file. Writes are serialized; pending data is capped at 1 MiB and drops are counted.
 */
export function createCollector({ dir, context, now = () => Date.now(), fs = { appendFile, mkdir, readdir, readFile, rename, rm, stat, writeFile }, limits = LIMITS }) {
    let run = randomUUID(), current, writing = Promise.resolve(), pending = [], pendingBytes = 0, file = "", fileStart = 0, fileBytes = 0, sequence = 0;
    let dropped = 0, rejected = 0, malformed = 0, failure = null, lastWrite = 0, closed = false, uncleanPrior = false, firstLaunch = false;
    const recent = [];
    const open = (state, at = now()) => ({ schema: SCHEMA, kind: "summary", run, build: context.build, source: context.source, state, start: at, end: at,
        context, excludedMs: 0, gaps: 0, samples: 0, expected: 0, ops: {}, processes: {}, exited: 0, heap: {}, util: {}, workload: {}, errors: {} });
    current = open("startup");

    async function writeState(clean) {
        const target = join(dir, "state.json"), temp = `${target}.${randomUUID()}.tmp`;
        try { await fs.writeFile(temp, JSON.stringify({ schema: SCHEMA, clean, firstLaunchAt: firstLaunch ? current.start : undefined })); await fs.rename(temp, target); }
        finally { await fs.rm(temp, { force: true }).catch(() => {}); }
    }
    const ready = (async () => {
        try {
            await fs.mkdir(dir, { recursive: true });
            try { uncleanPrior = JSON.parse(await fs.readFile(join(dir, "state.json"), "utf8"))?.clean === false; }
            catch (error) { firstLaunch = error?.code === "ENOENT"; }
            await writeState(false);
        } catch (error) { failure = { category: category(error), at: now() }; }
    })();

    function finish(record) {
        record.dropped = dropped; record.rejected = rejected; record.malformed = malformed;
        if (!validate(record)) { rejected++; return; }
        recent.push(record); if (recent.length > 16) recent.shift();
        // The 32 bytes leave room for the launch flags, added at write time because the saved state is read asynchronously.
        const size = Buffer.byteLength(JSON.stringify(record)) + 32;
        if (pendingBytes + size > limits.pendingBytes) { dropped++; return; }
        pending.push({ record, size }); pendingBytes += size;
        write();
    }

    function write() {
        return writing = writing.then(async () => {
            await ready;
            if (!pending.length) return;
            // Records added while this append runs stay queued; in-flight bytes still count toward the 1 MiB cap.
            const batch = pending, at = now(), size = batch.reduce((n, p) => n + p.size, 0);
            pending = [];
            if (uncleanPrior) { batch[0].record.uncleanPrior = true; uncleanPrior = false; }
            if (firstLaunch) for (const p of batch) p.record.firstLaunch = true;
            const text = batch.map(p => `${JSON.stringify(p.record)}\n`).join("");
            if (!file || fileBytes + size > limits.fileBytes || at - fileStart >= 3600000) { file = `perf-${String(at).padStart(13, "0")}-${++sequence}.jsonl`; fileStart = at; fileBytes = 0; }
            try {
                await fs.appendFile(join(dir, file), text);
                pendingBytes -= size; fileBytes += size; lastWrite = at; failure = null;
            } catch (error) {
                // The records stay pending within the 1 MiB cap and are retried with the next summary, never in a tight loop.
                pending = batch.concat(pending);
                failure = { category: category(error), at };
                file = "";
            }
            await prune(dir, at, { maxAgeMs: limits.maxAgeMs, maxBytes: limits.maxBytes, keep: file, fs });
        });
    }

    function roll(state = current.state, at = now()) {
        current.end = at;
        if (current.samples || Object.keys(current.ops).length || current.gaps || Object.keys(current.errors).length) finish(current);
        current = open(state, at);
    }

    function due(at) { if (at - current.start >= limits.summaryMs) roll(current.state, at); }

    return {
        get run() { return run; },
        ready,
        /** Counts one operation of a known kind; unknown kinds are rejected and counted. */
        add(kind, ms, extra) {
            if (closed) return;
            if (!KINDS.includes(kind)) { rejected++; return; }
            record(current.ops[kind] ??= histogram(), ms, extra);
        },
        /** Adds a renderer summary after validation; anything outside the allowlist is rejected whole. */
        report(input) {
            if (closed) return false;
            const ops = input?.ops;
            if (!validate(input) || !ops || typeof ops !== "object" || !Object.entries(ops).every(([k, h]) => KINDS.includes(k) && h && Array.isArray(h.buckets) && h.buckets.length === EDGES.length)) { rejected++; return false; }
            for (const [k, h] of Object.entries(ops)) merge(current.ops[k] ??= histogram(), { ...histogram(), ...h, sums: h.sums || {} });
            if (typeof input.heap?.rendererHeapMiB === "number") current.heap.rendererHeapMiB = input.heap.rendererHeapMiB;
            // The board reports its theme, motion and window size; they apply to the records that close from now on.
            for (const k of ["theme", "motion", "width", "height", "scale"]) if (input.context?.[k] !== undefined) context[k] = input.context[k];
            if (Array.isArray(input.unsupported)) current.unsupported = [...new Set([...(current.unsupported || []), ...input.unsupported])].slice(0, 8);
            return true;
        },
        /** Records one sample from main; a gap or state change ends the interval rather than spreading it over the gap. */
        tick({ state, elapsedMs = 0, gap = false, processes = [], exited = 0, heap = {}, util = {}, workload }) {
            if (closed) return;
            const at = now();
            if (gap) { current.excludedMs += elapsedMs; current.gaps++; roll(current.state, at); }
            if (STATES.includes(state) && state !== current.state) roll(state, at);
            current.samples++; current.expected = Math.max(current.samples, Math.round((at - current.start) / limits.sampleMs) + 1);
            current.exited += exited;
            for (const p of processes) {
                if (!ROLES.includes(p.role)) continue;
                const list = current.processes[p.role] ??= [];
                let row = list.find(r => r.ordinal === p.ordinal);
                if (!row) { if (list.length >= 32) continue; list.push(row = { ordinal: p.ordinal, cpu: null, cpuMax: null, cpuSamples: 0, residentKiB: null, residentMaxKiB: null, privateKiB: null, privateMaxKiB: null, unsupported: [] }); }
                if (typeof p.cpu === "number") { row.cpu = (row.cpu || 0) + p.cpu; row.cpuMax = Math.max(row.cpuMax || 0, p.cpu); row.cpuSamples++; }
                else if (p.counted === false && !row.unsupported.includes("processor")) row.unsupported.push("processor");
                for (const [k, max, name] of [["residentKiB", "residentMaxKiB", "residentMemory"], ["privateKiB", "privateMaxKiB", "privateMemory"]]) {
                    if (typeof p[k] === "number") { row[k] = p[k]; row[max] = Math.max(row[max] || 0, p[k]); }
                    else if (!row.unsupported.includes(name)) row.unsupported.push(name);
                }
            }
            for (const [k, v] of Object.entries(heap)) if (typeof v === "number") current.heap[k] = v;
            for (const [k, v] of Object.entries(util)) if (typeof v === "number") current.util[k] = v;
            if (workload) current.workload = { ...workload };
            due(at);
        },
        /** Counts a failure by fixed category, never by message. */
        error(name) { if (CATEGORIES.includes(name)) current.errors[name] = (current.errors[name] || 0) + 1; },
        /** About's last five minutes of the current window state, with coverage and the actual observed duration. */
        summary() {
            const at = now(), from = at - limits.windowMs, state = current.state;
            const parts = [...recent, { ...current, end: at }].filter(r => r.run === run && r.state === state && r.end > from);
            const ops = {}, processes = {}, unsupported = new Set();
            let samples = 0, expected = 0, observedMs = 0, excludedMs = 0;
            for (const r of parts) {
                samples += r.samples; expected += r.expected; excludedMs += r.excludedMs; observedMs += r.end - Math.max(r.start, from);
                for (const [k, h] of Object.entries(r.ops)) merge(ops[k] ??= histogram(), h);
                for (const [role, rows] of Object.entries(r.processes)) for (const row of rows) {
                    const to = (processes[role] ??= []).find(x => x.ordinal === row.ordinal) ?? (processes[role].push({ ordinal: row.ordinal, cpu: 0, cpuSamples: 0, cpuMax: null, residentKiB: null, privateKiB: null, residentMaxKiB: null, privateMaxKiB: null }), processes[role].at(-1));
                    if (row.cpuSamples) { to.cpu += row.cpu; to.cpuSamples += row.cpuSamples; to.cpuMax = Math.max(to.cpuMax || 0, row.cpuMax); }
                    for (const k of ["residentKiB", "privateKiB"]) if (row[k] !== null) to[k] = row[k];
                    for (const k of ["residentMaxKiB", "privateMaxKiB"]) if (row[k] !== null) to[k] = Math.max(to[k] || 0, row[k]);
                    for (const u of row.unsupported) unsupported.add(u);
                }
                for (const u of r.unsupported || []) unsupported.add(u);
            }
            return { recording: true, state, run, build: context.build, at, observedMs, excludedMs, samples, expected, ops, processes,
                heap: { ...current.heap }, unsupported: [...unsupported], failure: failure && { ...failure }, lastWrite, dropped, rejected, malformed };
        },
        /** Ends the open interval when the window state changes. */
        setState(state) { if (STATES.includes(state) && state !== current.state) roll(state); },
        /** Ends the current interval at sleep or a missed sample; the next CPU read is a new baseline. */
        gap(ms = 0) { current.excludedMs += ms; current.gaps++; roll(); },
        /** Every retained interval for this build, runs and window states separate, as one versioned report. */
        async exportReport() {
            roll(); await write(); await writing;
            return buildReport(dir, context, { now, fs, limits, dropped, rejected });
        },
        /** Clears measurements and notifies the recorder when the run changes, even if deletion fails. */
        async clear(onReset) {
            await ready; await writing.catch(() => {});
            pending = []; pendingBytes = 0; recent.length = 0; file = ""; dropped = rejected = malformed = 0; failure = null;
            try { await clearFiles(dir, fs); }
            catch (error) { failure = { category: "clear", at: now() }; throw error; }
            finally {
                run = randomUUID(); current = open(current.state); firstLaunch = false;
                onReset?.();
            }
            await writeState(false).catch(error => { failure = { category: category(error), at: now() }; });
        },
        /** Writes the open interval and waits for queued writes; Quit gives this at most the existing shutdown allowance. */
        async flush() { roll(); await write(); },
        async close() {
            if (closed) return;
            roll(); closed = true; await write();
            await writeState(true).catch(() => {});
        },
    };
}

/** Measurement definitions saved with every export, so later versions compare the same quantities. */
export const definitions = {
    cpu: "Percentage of one logical processor: change in cumulative CPU seconds divided by monotonic elapsed seconds, times 100. Can exceed 100. The first read of each process is a baseline, not zero.",
    residentKiB: "Memory currently in physical RAM, in KiB. Summed resident memory can count shared pages more than once.",
    privateKiB: "Private committed memory in KiB (Windows only). Not necessarily all in physical RAM, and not unique RAM use.",
    durations: "Milliseconds. Buckets have upper edges 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 30000 and open. Percentiles are approximate bucket edges.",
    reads: "Bytes returned by application file reads, not physical disk I/O.",
    frames: "A frame callback after drawing approximates, but does not prove, that pixels reached the display.",
    process: "The session worker is a thread of the main process. External commands such as gh are outside the Electron total.",
    missing: "Unsupported or missing values are null, never zero.",
};

/** Builds the bounded context saved with each run; no host, user, path or display identifiers. */
export function runContext({ build, versions = process.versions, platform = process.platform, arch = process.arch, os, logical, memoryBytes, source = "ordinary" }) {
    const clean = v => typeof v === "string" && version.test(v) ? v : null;
    return { build: clean(build), electron: clean(versions.electron), node: clean(versions.node), chrome: clean(versions.chrome), os: clean(os),
        platform: ["win32", "darwin", "linux"].includes(platform) ? platform : "other", arch: ["x64", "arm64", "ia32"].includes(arch) ? arch : "other",
        logical, memoryMiB: Math.round(memoryBytes / 1048576), sampleMs: LIMITS.sampleMs, summaryMs: LIMITS.summaryMs, source };
}

const mib = bytes => Math.round(bytes / 104857.6) / 10;
/** This thread's heap in MiB and its share of busy event loop time since the last call, from 0 to 1. */
export function threadLoad(name) {
    const elu = performance.eventLoopUtilization;
    let previous = elu();
    return { heap: () => { const h = getHeapStatistics(); return { [`${name}HeapMiB`]: mib(h.used_heap_size), heapLimitMiB: mib(h.heap_size_limit) }; },
        util: () => { const at = elu(), d = elu(at, previous); previous = at; return { [name]: Math.round(d.utilization * 1000) / 1000 }; } };
}

/**
 * Owns recording in the worker: a collector only while on, measurement messages from main, the export preview and clear.
 * @remarks Off means no collector and no timing wrapper; saved files are only pruned. A preview is kept so the saved file
 * is exactly the text that was shown; a cancelled Save dialog keeps it so the person can choose again, anything else drops it.
 */
export function createRecorder({ dir, context, post, attach, now = () => Date.now(), fs, limits = LIMITS, workload = () => undefined, heap = () => ({}), util = () => ({}) }) {
    let collector = null, preview = null, changing = Promise.resolve(), saved = null;
    const options = fs ? { now, fs, limits } : { now, limits };
    const measure = (kind, ms, extra) => collector?.add(kind, ms, extra);
    // Off, nothing writes, so the newest saved interval is read once and kept until recording or clear changes the files.
    const newest = async () => {
        const { records } = await readRecords(dir, now() - limits.maxAgeMs, ...(fs ? [fs] : []));
        const last = records.reduce((a, r) => !a || r.end > a.end ? r : a, null);
        return last && { build: last.build, end: last.end };
    };
    function setRecording(on) {
        return changing = changing.then(async () => {
            if (Boolean(collector) === on) return;
            saved = null;
            const ending = collector;
            collector = on ? createCollector({ dir, context, ...options }) : null;
            attach(on ? measure : null);
            // A problem during the final disk write no longer belongs to the stopped run.
            post({ type: "perfRecording", on });
            if (ending) await ending.close();
        });
    }
    return {
        /** The current run, for matching a problem with already saved intervals. Off has no run. */
        get run() { return collector?.run ?? null; },
        get recording() { return Boolean(collector); },
        /** Adds one timed operation from the worker, such as server delivery; nothing while recording is off. */
        measure,
        /** Applies the saved choice at launch; off still removes measurements past the age and size limits. */
        async start(on) {
            if (on) return setRecording(true);
            await prune(dir, now(), { maxAgeMs: limits.maxAgeMs, maxBytes: limits.maxBytes, ...(fs ? { fs } : {}) });
            post({ type: "perfRecording", on: false });
        },
        setRecording,
        /** Takes one measurement message from main; returns false for anything else. */
        handle(message) {
            const type = message?.type;
            if (!["perfTick", "perfState", "perfGap", "perfStartup"].includes(type)) return false;
            if (!collector) return true;
            if (type === "perfTick") {
                // The state change comes first so the delays land in the interval of the window state they were measured in.
                collector.setState(message.state); collector.add("loop.worker", now() - message.sentAt); collector.add("loop.main", message.lateMs);
                collector.tick({ state: message.state, ...message.sample, heap: { ...message.heap, ...heap() }, util: { ...message.util, ...util() }, workload: workload() });
            } else if (type === "perfState") collector.setState(message.state);
            else if (type === "perfGap") collector.gap(message.ms);
            else for (const [kind, ms] of Object.entries(message.stages || {})) if (kind.startsWith("startup.")) collector.add(kind, ms);
            return true;
        },
        /** About's view: the current five minutes while on; off, a promise of the newest saved interval's build and end time, labelled historical. */
        summary: () => collector ? collector.summary() : (saved ??= newest().catch(() => null)).then(last => ({ recording: false, saved: last })),
        report: input => collector ? collector.report(input) : false,
        /** The report as it would be saved, for review before the Save dialog opens. */
        async preview() {
            const report = collector ? await collector.exportReport() : await buildReport(dir, context, { now, limits, ...(fs ? { fs } : {}) });
            const text = `${JSON.stringify(report, null, 2)}\n`;
            preview = text;
            return { text, bytes: Buffer.byteLength(text), intervals: report.coverage.intervals, samples: report.coverage.samples,
                build: report.build, start: report.start, end: report.end };
        },
        /** Hands the previewed text to the native Save dialog; a cancelled dialog writes nothing. */
        async save(write) {
            const text = preview;
            if (text === null) throw new Error("Review the report first.");
            try { const result = await write(text); if (result?.saved) preview = null; return result; }
            catch (error) { preview = null; throw error; }
        },
        /** Discards the preview and tells main about a new run before its state file is written. */
        async clear() {
            preview = null; saved = null;
            const active = collector;
            if (!active) return clearFiles(dir, ...(fs ? [fs] : []));
            await active.clear(() => {
                if (active === collector) post({ type: "perfRecording", on: true });
            });
        },
        async close() { await setRecording(false).catch(() => {}); },
    };
}

/** Main's sampling timer while recording is on: one process read every 5 seconds, plus how late the timer fired. */
export function startSampling({ sampler, send, state, every = LIMITS.sampleMs, clock = () => performance.now(), timers = { setInterval, clearInterval }, heap = () => ({}), util = () => ({}) }) {
    let expected = clock() + every, last = clock(), stopped = false;
    const id = timers.setInterval(() => {
        const at = clock(), lateMs = Math.max(0, Math.round(at - expected));
        // Node rearms an interval from when its callback ran, so the next firing is due one interval from now, not from the missed time.
        expected = at + every; last = at;
        send({ type: "perfTick", sentAt: Date.now(), lateMs, state: state(), sample: sampler.read(), heap: heap(), util: util() });
    }, every);
    // The window keeps Electron alive; the sampler alone must never hold a process open.
    id?.unref?.();
    return {
        /** After sleep the next processor read is a baseline, and the missing time is excluded rather than averaged. */
        gap() { const at = clock(); sampler.reset(); send({ type: "perfGap", ms: Math.round(at - last) }); last = at; expected = at + every; },
        stop() { if (stopped) return; stopped = true; timers.clearInterval(id); },
    };
}