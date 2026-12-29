import test from "node:test";
import assert from "node:assert/strict";
import { appendFile, mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { nativeFixture } from "./native-fixture.test-support.mjs";
import { createDiagnostics } from "./diagnostics.mjs";
import { EDGES, LIMITS, createCollector, createRecorder, createSampler, definitions, histogram, merge, percentile, prune, readRecords, record, runContext, startSampling, threadLoad, validate } from "./performance.mjs";

const fs = { appendFile, mkdir, readdir, readFile, rename, rm, stat, writeFile };
const context = runContext({ build: "0.1.6", versions: { electron: "45.3.2", node: "24.1.0", chrome: "142.0.1.2" }, platform: "win32", arch: "x64", os: "10.0.26100", logical: 8, memoryBytes: 32 * 1073741824 });
function clock(start = 1_800_000_000_000) { const c = { t: start, now: () => c.t }; return c; }

test("the privacy check accepts bounded measurement values and rejects every private field type", () => {
    const good = { schema: 1, kind: "summary", run: "3b241101-e2bb-4255-8caf-4136c566a962", build: "0.1.6", state: "focused", context,
        ops: { "scan.change": record(histogram(), 12, { bytes: 400, records: 3 }) }, processes: { main: [{ ordinal: 1, cpu: 2.5, residentKiB: 1024, privateKiB: null, unsupported: ["privateMemory"] }] } };
    assert.equal(validate(good), true);
    const banned = {
        "session title": { title: "Fix login" }, "session ID": { sessionId: "3b241101-e2bb-4255-8caf-4136c566a962" }, "search text": { query: "secret" },
        "path": { path: "C:\\Users\\someone\\x" }, "URL": { url: "https://github.com/o/r/pull/1" }, "host": { host: "github.com" }, "account": { user: "someone" },
        "repository": { repository: "o/r" }, "branch": { branch: "main" }, "command line": { command: "gh pr list" }, "command output": { output: "text" },
        "raw error": { error: "ENOENT: no such file C:\\x" }, "stack": { stack: "Error\n at x" }, "screenshot": { screenshot: "iVBORw0KGgo" }, "heap dump": { heapSnapshot: [1, 2] },
        "hashed identifier": { hash: "a94a8fe5ccb19ba61c4c0873d391e987982fbbd3" }, "private string in an allowed field": { state: "C:\\Users\\someone" },
        "text in a version field": { build: "0.1.6 on DESKTOP-1234" }, "non-random run": { run: "my-run" }, "text in a numeric field": { count: "12" },
        "infinite number": { count: Infinity }, "not a number": { totalMs: NaN }, "negative number": { totalMs: -1 }, "huge number": { bytes: 1e13 },
        "oversize array": { unsupported: Array(33).fill("processor") }, "class instance": { context: new Date() }, "deep nesting": [[[[[[[[[[1]]]]]]]]]],
        "unknown operation kind": { ops: { "file.C:\\x": histogram() } },
    };
    for (const [name, extra] of Object.entries(banned)) assert.equal(validate(Array.isArray(extra) ? { ...good, buckets: extra } : { ...good, ...extra }), false, name);
});

test("histograms count outcomes, merge across intervals and give approximate percentiles capped by the maximum", () => {
    const h = histogram();
    for (const ms of [3, 4, 7, 60, 0.5]) record(h, ms, { bytes: 10, ignored: 5 });
    record(h, 30, { outcome: "cancelled" }); record(h, 40, { outcome: "failed" }); record(h, NaN, { outcome: "empty" });
    assert.deepEqual([h.count, h.failures, h.cancelled, h.min, h.max, h.sums], [8, 1, 1, 0, 60, { bytes: 50 }]);
    assert.equal(percentile(h, 0.5), 5); assert.equal(percentile(h, 0.95), 60); assert.equal(percentile(histogram(), 0.5), null);
    const m = merge(histogram(), h); merge(m, record(histogram(), 90000));
    assert.equal(m.count, 9); assert.equal(m.max, 90000); assert.equal(m.buckets.at(-1), 1); assert.equal(m.buckets.length, EDGES.length);
    assert.equal(merge(histogram(), histogram()).min, null);
});

test("the sampler treats the first read as a baseline, reports one-processor percentages and keeps unsupported values null", () => {
    let t = 0, list = [];
    const sampler = createSampler({ metrics: () => list, boardPid: () => 20, now: () => t });
    const proc = (pid, type, cpu, mem = { workingSetSize: 1000, privateBytes: 800 }) => ({ pid, type, creationTime: pid * 10, cpu: cpu === undefined ? {} : { cumulativeCPUUsage: cpu }, memory: mem });
    list = [proc(1, "Browser", 1), proc(20, "Tab", 2), proc(21, "Tab", 0.1), proc(3, "GPU", undefined, { workingSetSize: 50 })];
    t = 1000; let r = sampler.read();
    assert.deepEqual(r.processes.map(p => [p.role, p.ordinal, p.cpu]), [["main", 1, null], ["renderer", 1, null], ["helper", 1, null], ["graphics", 1, null]]);
    assert.equal(r.processes[3].privateKiB, null); assert.equal(r.processes[3].counted, false);
    list = [proc(1, "Browser", 1.5), proc(20, "Tab", 2), proc(3, "GPU", undefined, { workingSetSize: 50 }), proc(4, "Utility", 0.4)];
    t = 6000; r = sampler.read();
    assert.equal(r.processes[0].cpu, 10); assert.equal(r.processes[1].cpu, 0); assert.equal(r.processes[2].cpu, null); assert.equal(r.exited, 1);
    assert.equal(r.processes[3].cpu, null, "a process seen for the first time mid-run is a baseline too");
    t = 30000; list = [proc(1, "Browser", 2)]; r = sampler.read();
    assert.equal(r.gap, true); assert.equal(r.processes[0].cpu, null, "a missed interval starts a new baseline");
    t = 35000; list = [proc(1, "Browser", 2.25)]; assert.equal(sampler.read().processes[0].cpu, 5);
    sampler.reset(); t = 40000; list = [proc(1, "Browser", 3)]; assert.equal(sampler.read().processes[0].cpu, null, "resume starts a new baseline");
    t = 45000; list = [proc(1, "Browser", 1)]; assert.equal(sampler.read().processes[0].cpu, null, "a reset counter is not negative use");
});

test("pruning removes files past seven days, then the oldest until everything including temporary files fits in 10 MiB", async t => {
    const dir = await nativeFixture(t), now = Date.now(), day = 86400000;
    const file = async (name, bytes, age) => { await writeFile(join(dir, name), Buffer.alloc(bytes)); const when = (now - age) / 1000; await utimes(join(dir, name), when, when); };
    await file("perf-0000000000001-1.jsonl", 10, 8 * day);
    await file("perf-0000000000002-1.jsonl", 6 * 1048576, 2 * day);
    await file("perf-0000000000003-1.jsonl", 3 * 1048576, day);
    await file("perf-0000000000004-1.jsonl", 2 * 1048576, 0);
    await file("state.json.x.tmp", 1048576, 2 * day);
    await file("fresh.tmp", 10, 0);
    await writeFile(join(dir, "settings.json"), "{}");
    const result = await prune(dir, now);
    assert.deepEqual((await readdir(dir)).sort(), ["fresh.tmp", "perf-0000000000003-1.jsonl", "perf-0000000000004-1.jsonl", "settings.json"]);
    assert.equal(result.removed, 3); assert.ok(result.bytes <= LIMITS.maxBytes);
    assert.deepEqual(await prune(join(dir, "missing"), now), { removed: 0, bytes: 0 });
    await file("perf-0000000000005-1.jsonl", 10, 8 * day);
    assert.equal((await prune(dir, now)).removed, 1, "age alone removes a small old file");
    let fail = 0;
    const flaky = { readdir, stat: async p => { if (p.endsWith("3-1.jsonl")) throw new Error("gone"); return stat(p); }, rm: async () => { fail++; throw new Error("locked"); } };
    assert.equal((await prune(dir, now + 9 * day, { fs: flaky })).removed, 0); assert.ok(fail > 0);
});

test("reading saved records skips torn, malformed, private and expired lines without exposing their text", async t => {
    const dir = await nativeFixture(t), run = "3b241101-e2bb-4255-8caf-4136c566a962";
    const rec = end => JSON.stringify({ schema: 1, kind: "summary", run, build: "0.1.6", state: "focused", start: end - 60000, end, samples: 12, expected: 12, excludedMs: 0, gaps: 0, ops: {} });
    await writeFile(join(dir, "perf-0000000000001-1.jsonl"), `${rec(5000)}\n${rec(200000)}\n{"schema":1,"title":"secret"}\nnot json\n${rec(300000).slice(0, 40)}`);
    await writeFile(join(dir, "notes.txt"), "ignored");
    const read = await readRecords(dir, 100000);
    assert.equal(read.records.length, 1); assert.equal(read.malformed, 4); assert.equal(JSON.stringify(read).includes("secret"), false);
    assert.equal((await readRecords(join(dir, "missing"))).failed, true);
    const unreadable = await readRecords(dir, 0, { readdir, readFile: async () => { throw new Error("busy"); } });
    assert.equal(unreadable.malformed, 1);
});

test("the collector summarizes, writes asynchronously, splits on state change and gaps, and recovers after an interrupted write", async t => {
    const dir = join(await nativeFixture(t), "performance"), c = clock();
    let fail = null;
    const io = { ...fs, appendFile: async (...a) => { if (fail) { const e = new Error("disk"); e.code = fail; throw e; } return appendFile(...a); } };
    const col = createCollector({ dir, context, now: c.now, fs: io });
    await col.ready;
    assert.equal(JSON.parse(await readFile(join(dir, "state.json"), "utf8")).clean, false);
    col.add("scan.change", 12, { bytes: 1000, records: 4 }); col.add("not.a.kind", 1);
    col.tick({ state: "focused", processes: [{ role: "main", ordinal: 1, cpu: null, counted: true, residentKiB: 1000, privateKiB: null }] });
    c.t += 5000; col.tick({ state: "focused", elapsedMs: 5000, processes: [{ role: "main", ordinal: 1, cpu: 4, counted: true, residentKiB: 1200, privateKiB: 900 }, { role: "nobody", ordinal: 1 }], heap: { mainHeapMiB: 30 }, util: { main: 0.02 }, workload: { sessionsKnown: 3 } });
    let s = col.summary();
    assert.equal(s.state, "focused"); assert.equal(s.samples, 2); assert.equal(s.processes.main[0].cpu, 4); assert.equal(s.processes.main[0].privateKiB, 900);
    assert.equal(s.rejected, 1); assert.equal(s.failure, null);
    fail = "ENOSPC";
    c.t += 60000; col.tick({ state: "focused", elapsedMs: 5000 });
    await col.flush();
    s = col.summary(); assert.equal(s.failure.category, "full"); assert.equal(s.lastWrite, 0);
    fail = null; c.t += 1000; col.setState("minimized"); await col.flush();
    s = col.summary(); assert.equal(s.failure, null); assert.ok(s.lastWrite > 0);
    c.t += 30000; col.gap(30000); c.t += 5000; col.tick({ state: "minimized", gap: true, elapsedMs: 20000 });
    col.error("worker"); col.error("C:\\private");
    await col.close(); await col.close();
    col.add("scan.change", 1); col.tick({ state: "focused" }); assert.equal(col.report({ ops: {} }), false);
    const { records, malformed } = await readRecords(dir);
    assert.equal(malformed, 0);
    assert.deepEqual(records.map(r => r.state), ["startup", "focused", "minimized", "minimized", "minimized"]);
    assert.equal(records[1].ops["scan.change"], undefined); assert.equal(records[0].ops["scan.change"].sums.bytes, 1000);
    const minimized = records.filter(r => r.state === "minimized");
    assert.equal(minimized.reduce((n, r) => n + r.gaps, 0), 2); assert.equal(minimized.reduce((n, r) => n + r.excludedMs, 0), 50000);
    assert.equal(records.at(-1).errors.worker, 1); assert.equal(Object.keys(records.at(-1).errors).length, 1);
    assert.equal(records[0].context.logical, 8); assert.equal(records[0].firstLaunch, true);
    assert.equal(JSON.parse(await readFile(join(dir, "state.json"), "utf8")).clean, true);
    const next = createCollector({ dir, context, now: c.now }); await next.ready; next.tick({ state: "focused" }); c.t += 61000; next.tick({ state: "focused" }); await next.close();
    const later = (await readRecords(dir)).records.at(-1); assert.equal(later.firstLaunch, undefined); assert.equal(later.uncleanPrior, undefined);
});

test("an unclean previous exit is recorded and pending data stays under 1 MiB with drops counted", async t => {
    const dir = await nativeFixture(t), c = clock();
    await writeFile(join(dir, "state.json"), JSON.stringify({ schema: 1, clean: false }));
    let release;
    const stuck = new Promise(r => { release = r; });
    const io = { ...fs, appendFile: async (...a) => { await stuck; return appendFile(...a); } };
    const col = createCollector({ dir, context, now: c.now, fs: io, limits: { ...LIMITS, pendingBytes: 4000 } });
    for (let i = 0; i < 20; i++) { col.add("cards.build", i); col.tick({ state: i % 2 ? "focused" : "unfocused" }); }
    assert.ok(col.summary().dropped > 0);
    release(); await col.close();
    const { records } = await readRecords(dir);
    assert.equal(records[0].uncleanPrior, true); assert.equal(records.filter(r => r.uncleanPrior).length, 1);
    assert.ok(records.length < 21);
});

test("a write refused for access is reported by category and retried with the next summary, not in a loop", async t => {
    const dir = await nativeFixture(t), c = clock();
    let calls = 0;
    const io = { ...fs, appendFile: async () => { calls++; const e = new Error("denied C:\\secret"); e.code = "EPERM"; throw e; } };
    const col = createCollector({ dir, context, now: c.now, fs: io });
    col.tick({ state: "focused" }); c.t += 61000; col.tick({ state: "focused" }); await col.flush();
    const first = calls;
    await new Promise(r => setTimeout(r, 50));
    assert.equal(calls, first, "no retry until the next summary");
    const s = col.summary(); assert.deepEqual(s.failure, { category: "access", at: c.t }); assert.equal(JSON.stringify(s).includes("secret"), false);
    const other = createCollector({ dir: join(dir, "x"), context, now: c.now, fs: { ...fs, appendFile: async () => { throw new Error("odd"); } } });
    other.tick({ state: "focused" }); await other.flush(); assert.equal(other.summary().failure.category, "write");
    const blocked = createCollector({ dir: join(dir, "y"), context, now: c.now, fs: { ...fs, mkdir: async () => { const e = new Error("x"); e.code = "EACCES"; throw e; } } });
    await blocked.ready; assert.equal(blocked.summary().failure.category, "access");
});

test("renderer reports are merged only when every field is allowlisted", async t => {
    const dir = await nativeFixture(t), c = clock(), col = createCollector({ dir, context, now: c.now });
    const h = record(histogram(), 70, { elements: 3 });
    assert.equal(col.report({ ops: { "render.longtask": h }, heap: { rendererHeapMiB: 40 }, unsupported: ["longTasks"] }), true);
    assert.equal(col.report({ ops: { "render.longtask": h }, query: "secret" }), false);
    assert.equal(col.report({ ops: { "file.read": h } }), false);
    assert.equal(col.report({ ops: { "render.update": { ...h, buckets: [1] } } }), false);
    assert.equal(col.report({}), false); assert.equal(col.report(null), false);
    const s = col.summary();
    assert.equal(s.ops["render.longtask"].count, 1); assert.equal(s.heap.rendererHeapMiB, 40); assert.deepEqual(s.unsupported, ["longTasks"]); assert.equal(s.rejected, 5);
    await col.close();
});

test("About covers only the last five minutes of the current window state and reports the actual observed time", async t => {
    const dir = await nativeFixture(t), c = clock(), col = createCollector({ dir, context, now: c.now });
    col.tick({ state: "focused" });
    for (let i = 0; i < 100; i++) { c.t += 5000; col.add("scan.change", 1); col.tick({ state: "focused", processes: [{ role: "main", ordinal: 1, cpu: 1, residentKiB: 10, privateKiB: 5 }] }); }
    let s = col.summary();
    assert.ok(s.observedMs <= 300000 && s.observedMs >= 240000, String(s.observedMs)); assert.ok(s.ops["scan.change"].count <= 72);
    c.t += 5000; col.tick({ state: "unfocused" }); s = col.summary();
    assert.equal(s.state, "unfocused"); assert.equal(s.samples, 1); assert.equal(s.observedMs, 0);
    await col.close();
});

test("export holds every retained interval of this build with runs and states separate, and clear removes only measurements", async t => {
    const root = await nativeFixture(t), dir = join(root, "performance"), c = clock();
    await mkdir(dir, { recursive: true });
    await writeFile(join(root, "settings.json"), "{\"recordPerformance\":true}");
    // The older build's file is named for the injected clock so start-up retention keeps it and only the build filter can exclude it.
    await writeFile(join(dir, `perf-${c.t - 1000}-1.jsonl`), JSON.stringify({ schema: 1, kind: "summary", run: "3b241101-e2bb-4255-8caf-4136c566a962", build: "0.1.5", state: "focused", start: c.t - 1000, end: c.t, samples: 1, expected: 1, excludedMs: 0, gaps: 0, ops: {} }) + "\n");
    await writeFile(join(dir, "notes.txt"), "kept");
    const col = createCollector({ dir, context, now: c.now });
    col.tick({ state: "focused" }); col.add("search.message", 30, { outcome: "partial" }); c.t += 5000; col.tick({ state: "minimized" });
    const report = await col.exportReport();
    assert.equal(report.kind, "report"); assert.equal(report.build, "0.1.6"); assert.equal(report.runs.length, 1);
    assert.deepEqual(Object.keys(report.runs[0].states).sort(), ["focused", "minimized"].filter(s => report.runs[0].states[s]).sort());
    assert.ok(report.runs[0].states.focused); assert.equal(report.definitions, definitions); assert.equal(report.coverage.malformed, 0);
    assert.equal(JSON.stringify(report).includes("0.1.5\",\"state"), false);
    await col.clear();
    assert.deepEqual(await readdir(root).then(n => n.sort()), ["performance", "settings.json"]);
    assert.deepEqual((await readdir(dir)).sort(), ["notes.txt", "state.json"]);
    const after = col.summary(); assert.notEqual(after.run, report.runs[0].run); assert.equal(after.dropped, 0);
    assert.equal((await col.exportReport()).coverage.intervals, 0);
    await col.close();
});

test("clear and export report failures instead of claiming success", async t => {
    const dir = await nativeFixture(t), c = clock();
    await writeFile(join(dir, "perf-0000000000001-1.jsonl"), "");
    const col = createCollector({ dir, context, now: c.now, fs: { ...fs, rm: async p => { if (p.endsWith(".jsonl")) throw new Error("locked"); return rm(p, { force: true }); } } });
    await col.ready;
    await assert.rejects(col.clear(), /could not be cleared/); assert.equal(col.summary().failure.category, "clear");
    const unreadable = createCollector({ dir, context, now: c.now, fs: { ...fs, readdir: async () => { throw new Error("x"); } } });
    await unreadable.ready; await assert.rejects(unreadable.exportReport(), /could not be read/);
    const listFails = createCollector({ dir, context, now: c.now, fs: { ...fs, readdir: async () => { const e = new Error("x"); e.code = "EIO"; throw e; } } });
    await listFails.ready; await assert.rejects(listFails.clear(), /could not be cleared/);
    const missing = createCollector({ dir: join(dir, "gone"), context, now: c.now, fs: { ...fs, mkdir: async () => {}, writeFile: async () => {}, rename: async () => {} } });
    await missing.ready; await missing.clear(); await col.close(); await unreadable.close(); await listFails.close();
});

test("the run context keeps only versions, fixed categories and bounded numbers", () => {
    const odd = runContext({ build: "dev build", versions: {}, platform: "aix", arch: "mips", os: "Windows 11 Pro", logical: 4, memoryBytes: 1048576 * 3, source: "fixture" });
    assert.deepEqual([odd.build, odd.electron, odd.os, odd.platform, odd.arch, odd.memoryMiB, odd.source], [null, null, null, "other", "other", 3, "fixture"]);
    assert.equal(validate({ context }), true); assert.equal(validate({ context: odd }), true);
});

test("with recording off at launch the recorder only prunes old files, collects nothing and reports off", async t => {
    const dir = await nativeFixture(t), c = clock(), posts = [], attached = [];
    await writeFile(join(dir, "perf-0000000000001-1.jsonl"), "{}\n"); await utimes(join(dir, "perf-0000000000001-1.jsonl"), 1, 1);
    await writeFile(join(dir, "keep.txt"), "not ours");
    const rec = createRecorder({ dir, context, now: c.now, post: m => posts.push(m), attach: fn => attached.push(fn), workload: () => ({ sessionsKnown: 3 }) });
    await rec.start(false);
    assert.deepEqual(await readdir(dir), ["keep.txt"]); assert.deepEqual(posts, [{ type: "perfRecording", on: false }]); assert.deepEqual(attached, []);
    assert.equal(rec.recording, false); assert.deepEqual(await rec.summary(), { recording: false, saved: null });
    for (const m of [{ type: "perfTick", sentAt: c.t, lateMs: 1, state: "focused", sample: { elapsedMs: 5000, processes: [] } }, { type: "perfState", state: "minimized" }, { type: "perfGap", ms: 9000 }, { type: "perfStartup", stages: { "startup.window": 30 } }])
        assert.equal(rec.handle(m), true);
    assert.equal(rec.report({ ops: {} }), false); assert.equal(rec.handle({ type: "reply" }), false);
    await rec.close(); assert.deepEqual(await readdir(dir), ["keep.txt"]);
});

test("turning recording on attaches timing, records main's samples and worker delay, and turning it off starts a new run next time", async t => {
    const dir = await nativeFixture(t), c = clock(), posts = [], attached = [];
    const rec = createRecorder({ dir, context: { ...context }, now: c.now, post: m => posts.push(m), attach: fn => attached.push(fn), workload: () => ({ sessionsKnown: 4, cardsShown: 2 }),
        heap: () => ({ workerHeapMiB: 12 }), util: () => ({ worker: 0.1 }) });
    await rec.start(true);
    assert.equal(rec.recording, true); assert.deepEqual(posts, [{ type: "perfRecording", on: true }]); assert.equal(typeof attached[0], "function");
    attached[0]("scan.change", 8, { bytes: 100 });
    rec.handle({ type: "perfStartup", stages: { "startup.window": 40, "startup.usable": 900, "not.a.stage": 5 } });
    rec.handle({ type: "perfTick", sentAt: c.t - 3, lateMs: 7, state: "focused", sample: { elapsedMs: 0, gap: false, processes: [{ role: "main", ordinal: 1, cpu: null, counted: true, residentKiB: 2048, privateKiB: 1024 }], exited: 0 }, heap: { mainHeapMiB: 30 }, util: { main: 0.2 } });
    const s = rec.summary();
    assert.equal(s.recording, true); assert.equal(s.state, "focused"); assert.equal(s.heap.workerHeapMiB, 12); assert.equal(s.heap.mainHeapMiB, 30);
    assert.equal(s.ops["loop.worker"].max, 3); assert.equal(s.ops["loop.main"].max, 7); assert.equal(s.processes.main[0].residentKiB, 2048);
    assert.equal(rec.report({ ops: { "render.update": record(histogram(), 4) }, heap: { rendererHeapMiB: 9 }, context: { theme: "breeze", motion: "reduced", width: 981, height: 700, scale: 1.5 } }), true);
    assert.equal(rec.report({ ops: { "render.update": record(histogram(), 4) }, title: "secret" }), false);
    rec.handle({ type: "perfGap", ms: 20000 }); rec.handle({ type: "perfState", state: "tray" }); assert.equal(rec.summary().state, "tray");
    const first = rec.summary().run;
    await rec.setRecording(false);
    assert.equal(attached.at(-1), null); assert.deepEqual(posts.at(-1), { type: "perfRecording", on: false });
    const files = (await readdir(dir)).filter(n => n.endsWith(".jsonl")); assert.equal(files.length, 1);
    const lines = (await readFile(join(dir, files[0]), "utf8")).trim().split("\n").map(l => JSON.parse(l));
    // Off, About dates the newest saved interval as historical rather than showing it as current.
    assert.deepEqual(await rec.summary(), { recording: false, saved: { build: "0.1.6", end: Math.max(...lines.map(r => r.end)) } });
    assert.ok(lines.some(r => r.ops["startup.usable"]?.max === 900)); assert.ok(lines.every(r => !r.ops["not.a.stage"]));
    const focused = lines.find(r => r.state === "focused");
    assert.deepEqual([focused.util, focused.workload, focused.heap.rendererHeapMiB, focused.context.theme, focused.context.width], [{ main: 0.2, worker: 0.1 }, { sessionsKnown: 4, cardsShown: 2 }, 9, "breeze", 981]);
    assert.equal(context.theme, undefined);
    assert.equal(JSON.parse(await readFile(join(dir, "state.json"), "utf8")).clean, true);
    await rec.setRecording(false); assert.equal(posts.length, 2);
    await rec.setRecording(true); assert.notEqual(rec.summary().run, first); assert.equal(attached.length, 3);
    await rec.close(); assert.equal(rec.recording, false);
});

test("a problem during the final performance write does not inherit the stopped run", async t => {
    const root = await nativeFixture(t), started = Promise.withResolvers(), finish = Promise.withResolvers();
    const log = createDiagnostics({ directory: join(root, "problems"), version: context.build });
    log.setRecording(true);
    const rec = createRecorder({ dir: join(root, "performance"), context, attach() {}, post: message => log.setPerformance(message.on, rec.run),
        fs: { ...fs, async appendFile(...args) { started.resolve(); await finish.promise; await appendFile(...args); } } });
    await rec.start(true);
    rec.measure("scan.change", 5);
    const closing = rec.setRecording(false);
    try {
        await started.promise;
        log.freeze();
        const result = await log.latest();
        assert.deepEqual([result.performance, result.run], ["off", null]);
    } finally { finish.resolve(); await closing; }
});

test("a problem during Clear uses the new run before the state write finishes and after a failed deletion", async t => {
    const root = await nativeFixture(t), started = Promise.withResolvers(), finish = Promise.withResolvers();
    const log = createDiagnostics({ directory: join(root, "problems"), version: context.build });
    log.setRecording(true);
    const runs = [];
    let writes = 0, locked = false;
    const rec = createRecorder({ dir: join(root, "performance"), context, attach() {},
        post(message) { runs.push(rec.run); log.setPerformance(message.on, rec.run); },
        fs: { ...fs, async writeFile(...args) {
            if (++writes === 2) { started.resolve(); await finish.promise; }
            await writeFile(...args);
        }, async rm(path, options) {
            if (locked && path.endsWith("state.json")) throw new Error("Locked");
            await rm(path, options);
        } } });
    await rec.start(true);
    t.after(() => rec.close());
    const initial = rec.run, clearing = rec.clear();
    try {
        await started.promise;
        log.freeze();
        assert.notEqual(rec.run, initial);
        assert.equal((await log.latest()).run, rec.run, "The freeze still points to the cleared run");
    } finally { finish.resolve(); await clearing; }
    const previous = rec.run;
    locked = true;
    await assert.rejects(rec.clear(), /could not be cleared/);
    log.exited("helper", { reason: "crashed" });
    assert.notEqual(rec.run, previous);
    assert.equal((await log.latest()).run, rec.run, "The crash still points to the previous run");
    assert.deepEqual(runs, [initial, previous, rec.run]);
});

test("the export preview is what gets saved, cancel writes nothing, a failed save is not success, and clear works on or off", async t => {
    const root = await nativeFixture(t), dir = join(root, "performance"), c = clock(), saved = [];
    await writeFile(join(root, "settings.json"), "{}");
    const rec = createRecorder({ dir, context, now: c.now, post: () => {}, attach: () => {} });
    await rec.start(true);
    await assert.rejects(rec.save(async () => ({ saved: true })), /Review the report first/);
    rec.handle({ type: "perfTick", sentAt: c.t, lateMs: 0, state: "focused", sample: { elapsedMs: 0, processes: [] } });
    const preview = await rec.preview();
    assert.equal(JSON.parse(preview.text).kind, "report"); assert.equal(preview.intervals, 1); assert.equal(preview.bytes, Buffer.byteLength(preview.text));
    assert.deepEqual(await rec.save(async text => { saved.push(text); return { saved: false }; }), { saved: false });
    assert.deepEqual(await rec.save(async text => { saved.push(text); return { saved: true }; }), { saved: true });
    assert.deepEqual(saved, [preview.text, preview.text]);
    await assert.rejects(rec.save(async () => ({ saved: true })), /Review the report first/);
    await rec.preview(); await assert.rejects(rec.save(async () => { throw new Error("disk full"); }), /disk full/);
    await rec.setRecording(false);
    const historical = await rec.preview(); assert.equal(historical.intervals, 1);
    assert.equal((await rec.summary()).saved.build, "0.1.6");
    await rec.clear();
    assert.deepEqual(await rec.summary(), { recording: false, saved: null });
    assert.deepEqual(await readdir(root).then(n => n.sort()), ["performance", "settings.json"]); assert.deepEqual(await readdir(dir), []);
    assert.equal((await rec.preview()).intervals, 0);
    await rec.setRecording(true); await rec.clear(); assert.deepEqual(await readdir(dir), ["state.json"]);
    await rec.close();
});

test("main samples once per interval with its own lateness, resets the processor baseline after sleep, and stops completely", async () => {
    let fire, cleared = 0, at = 1000, resets = 0;
    const sent = [], timers = { setInterval: (fn, ms) => { assert.equal(ms, LIMITS.sampleMs); fire = fn; return 7; }, clearInterval: id => { assert.equal(id, 7); cleared++; } };
    const sampler = { read: () => ({ elapsedMs: 5000, gap: false, processes: [], exited: 0 }), reset: () => { resets++; } };
    const loop = startSampling({ sampler, send: m => sent.push(m), state: () => "focused", clock: () => at, timers, heap: () => ({ mainHeapMiB: 5 }), util: () => ({ main: 0.3 }) });
    at += 5000; fire(); at += 5040; fire();
    assert.deepEqual(sent.map(m => [m.type, m.lateMs, m.state]), [["perfTick", 0, "focused"], ["perfTick", 40, "focused"]]);
    assert.deepEqual(sent[0].heap, { mainHeapMiB: 5 }); assert.deepEqual(sent[0].util, { main: 0.3 }); assert.equal(typeof sent[0].sentAt, "number");
    at += 60000; loop.gap(); assert.equal(resets, 1); assert.deepEqual(sent.at(-1), { type: "perfGap", ms: 60000 });
    at += 5000; fire(); assert.equal(sent.at(-1).lateMs, 0);
    loop.stop(); loop.stop(); assert.equal(cleared, 1);
});

test("main's lateness is measured from the previous firing, so a steadily late timer does not add up over time", () => {
    let fire, at = 0;
    const sent = [], timers = { setInterval: (fn) => { fire = fn; return 1; }, clearInterval: () => {} };
    startSampling({ sampler: { read: () => ({}), reset() {} }, send: m => sent.push(m), state: () => "focused", clock: () => at, timers });
    // Node and Electron rearm an interval from the time its callback ran, so each firing is late only by its own delay.
    for (let i = 0; i < 50; i++) { at += 5010; fire(); }
    assert.deepEqual([...new Set(sent.map(m => m.lateMs))], [10]);
});

test("each thread reports its own heap in MiB and a 0 to 1 busy share", () => {
    const load = threadLoad("worker"), h = load.heap(), u = load.util();
    assert.ok(h.workerHeapMiB > 0 && h.heapLimitMiB > h.workerHeapMiB); assert.ok(u.worker >= 0 && u.worker <= 1); assert.ok(validate({ heap: h, util: u }));
});