import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { appendFile, readFile, truncate, writeFile } from "node:fs/promises";
import { nativeFixture } from "./native-fixture.test-support.mjs";
import { createCollector, LIMITS, runContext } from "./performance.mjs";
import { createDiagnostics } from "./diagnostics.mjs";
import { nearbyMeasurements, troubleshooting } from "./troubleshooting.mjs";
import { latestProblem, measurementCoverage, reviewProblemReport } from "../board/troubleshooting.js";

const at = Date.UTC(2026, 11, 28, 10), build = "0.1.7";
const incident = run => ({ app: { version: build }, latest: { observedAtUtc: new Date(at).toISOString() }, performance: "recording", run });
const processSamples = () => [{ cpuMax: 7, cpuSamples: 12, privateMaxKiB: 80, unsupported: [] }];
const interval = (run, start, extra = {}) => ({ schema: 1, kind: "summary", build, run, start, end: start + 60000, state: "focused",
    processes: { main: processSamples(), renderer: processSamples() }, ops: { "loop.main": { count: 12, max: 10 }, "loop.worker": { count: 12, max: 3 } },
    samples: 12, expected: 12, excludedMs: 0, gaps: 0, dropped: 0, ...extra });

test("a real saved interval is reused without reopening, flushing or changing its recorder", async t => {
    const directory = await nativeFixture(t);
    let time = at - 5000;
    const context = runContext({ build, os: "10.0.1", logical: 4, memoryBytes: 8192 });
    const collector = createCollector({ dir: directory, context, now: () => time });
    collector.setState("focused");
    collector.tick({ state: "focused", processes: [{ role: "main", ordinal: 1, cpu: 12, privateKiB: 60 }] });
    collector.add("loop.main", 15); collector.add("render.longtask", 58);
    time = at + 5000;
    await collector.flush();
    const original = collector.summary();
    const result = await nearbyMeasurements(directory, incident(collector.run), time);
    assert.equal(result.state, "partial");
    assert.equal(result.intervals.length, 1);
    const [i] = result.intervals;
    assert.deepEqual([i.mainProcessorPeakPercentOfOneCore, i.mainPrivateMemoryPeakKiB, i.mainQueueDelayMaxMs, i.boardLongTaskMaxMs, i.boardLongTaskCount],
        [12, 60, 15, 58, 1]);
    assert.equal(i.boardPrivateMemoryPeakKiB, undefined);
    assert.ok(!JSON.stringify(result).includes(collector.run));
    assert.deepEqual(collector.summary(), original);
    await collector.close();
});

test("the report matches the exact run, build, retention and window, limiting and ordering saved intervals", async t => {
    const directory = await nativeFixture(t), run = randomUUID(), file = join(directory, `perf-${at}-1.jsonl`);
    const records = [interval(run, at - 360000), interval(run, at + 60000), interval(run, at, { build: "0.1.8" }), interval(randomUUID(), at),
        ...Array.from({ length: 6 }, (_, i) => interval(run, at - i * 60000))];
    await writeFile(file, records.map(x => JSON.stringify(x)).join("\n") + "\n");
    const problem = incident(run), read = now => nearbyMeasurements(directory, problem, now);
    const full = await read(at + 120000);
    assert.equal(full.state, "matched");
    assert.equal(full.intervals.length, 6);
    assert.equal(full.intervals[0].fromUtc, full.requestedFromUtc);
    assert.equal(full.intervals.at(-1).toUtc, full.requestedToUtc);
    assert.deepEqual([full.intervals[0].mainProcessorSamples, full.intervals[0].boardProcessorSamples, full.intervals[0].readerQueueDelaySamples], [12, 12, 12]);
    assert.equal((await read(at + 8 * 86400000)).state, "no-match");
    assert.equal((await nearbyMeasurements(directory, { ...problem, performance: "off" })).state, "off-at-problem");
    assert.equal((await nearbyMeasurements(directory, incident(null))).state, "no-match");
    for (let n = 1; n <= 4; n++) await appendFile(file, JSON.stringify(interval(run, at - n * 5000)) + "\n");
    const partial = await read(at + 120000);
    assert.equal(partial.state, "partial");
    assert.equal(partial.omittedIntervals, 2);
    assert.equal(partial.intervals.length, 8);
    assert.ok(partial.intervals.every((r, i, all) => !i || all[i - 1].fromUtc <= r.fromUtc));
    await writeFile(file, 'null\n{"kind":"summary","extra":"private"}\n');
    assert.equal((await read(at + 120000)).state, "unavailable");
    await writeFile(file, JSON.stringify(records.at(-1)) + "\n");
    await truncate(file, LIMITS.maxBytes + 1);
    assert.equal((await read(at + 120000)).state, "unavailable", "An oversized file must not enter the review");
});

test("complete tick counts do not hide missing or unsupported measurements", async t => {
    const directory = await nativeFixture(t), run = randomUUID(), file = join(directory, `perf-${at}-2.jsonl`);
    for (const [label, change, expected, explanation] of [
        ["one board CPU sample", r => { r.processes.renderer[0].cpuSamples = 1; },
            { boardProcessorSamples: 1, boardProcessorPeakPercentOfOneCore: 7 }, /Board window CPU: 61 of 72 samples/],
        ["no CPU baseline", r => Object.assign(r.processes.main[0], { cpuSamples: 0, cpuMax: null }),
            { mainProcessorSamples: 0, mainProcessorPeakPercentOfOneCore: undefined }, /Main process CPU: 60 of 72 samples/],
        ["missing process", r => { delete r.processes.main; }, { mainProcessorSamples: undefined }, /Not available .*Main process CPU/],
        ["unsupported memory", r => { r.processes.renderer[0].unsupported.push("privateMemory"); },
            { boardUnsupported: ["privateMemory"] }, /Board window private memory/],
        ["unsupported CPU", r => { r.processes.main[0].unsupported.push("processor"); }, { mainUnsupported: ["processor"] }, /Main process CPU/],
        ["unsupported long tasks", r => { r.unsupported = ["longTasks"]; }, { unsupported: ["longTasks"] }, /long board tasks/],
        ["partial queue delay", r => { r.ops["loop.worker"].count = 2; },
            { readerQueueDelaySamples: 2, readerQueueDelayMaxMs: 3 }, /Reader queue delay: 62 of 72 samples/],
    ]) await t.test(label, async () => {
        const rows = Array.from({ length: 6 }, (_, i) => interval(run, at - (5 - i) * 60000));
        change(rows[1]);
        await writeFile(file, rows.map(r => JSON.stringify(r)).join("\n"));
        const result = await nearbyMeasurements(directory, incident(run), at + 60000);
        assert.equal(result.state, "partial");
        const actual = result.intervals[1];
        for (const [key, value] of Object.entries(expected)) assert.deepEqual(actual[key], value, key);
        assert.match(measurementCoverage(result).detail, explanation);
    });
});

test("missing samples and fractional sleep gaps keep the measured values without claiming full coverage", async t => {
    const directory = await nativeFixture(t), run = randomUUID();
    const rows = Array.from({ length: 6 }, (_, i) => interval(run, at - (5 - i) * 60000));
    Object.assign(rows[2], { samples: 0, expected: 0, excludedMs: 17562.125, gaps: 1 });
    await writeFile(join(directory, `perf-${at}-2.jsonl`), rows.map(row => JSON.stringify(row)).join("\n"));
    const saved = await nearbyMeasurements(directory, incident(run), at + 60000);
    assert.equal(saved.state, "partial");
    assert.equal(saved.intervals[2].excludedMs, 17562.125);
    assert.equal(saved.intervals[2].boardLongTaskCount, undefined);
    assert.match(measurementCoverage(saved).summary, /incomplete/);
});

test("a preview cannot undo a known freeze recovery when just the recovery file becomes unreadable", async t => {
    const directory = await nativeFixture(t), first = join(directory, `problems-${at}.jsonl`), recovery = join(directory, `problems-${at + 1}.jsonl`);
    let time = at, locked = false;
    const log = createDiagnostics({ directory, version: build, clock: () => time, monotonic: () => time,
        readLog(path, encoding) {
            if (locked && path === recovery) throw new Error("Locked");
            return readFile(path, encoding);
        } });
    log.setRecording(true);
    log.freeze(); await log.flush();
    time += 6500; log.resume(); await log.flush();
    const [start, end] = (await readFile(first, "utf8")).trim().split("\n");
    await writeFile(first, start + "\n");
    await writeFile(recovery, end + "\n");
    const reports = troubleshooting({ directory, ask(type) { assert.equal(type, "problemRecords"); return log.latest(); } });
    const read = action => reports.request(action, {});
    assert.equal((await read("latest")).latest.durationMs, 6500);
    const previous = await read("preview");
    locked = true;
    await assert.rejects(read("preview"), { code: "STALE_PROBLEM" });
    await assert.rejects(reports.request("export", { id: previous.id }), /Review the report first/);
    locked = false;
    assert.equal(JSON.parse((await read("preview")).text).problemRecords[0].durationMs, 6500);
});

test("a delayed read cannot replace or save a different preview while another save is open", async t => {
    const directory = await nativeFixture(t);
    const log = createDiagnostics({ directory, version: build });
    log.setRecording(true);
    log.failure("startup-error", "main", new Error("private"), "start-session-reader");
    const ready = await log.latest(), delayed = Promise.withResolvers(), dialog = Promise.withResolvers();
    let first = true;
    const reports = troubleshooting({ directory, ask(type) {
        if (type === "saveProblems") return dialog.promise;
        if (!first) return ready;
        first = false;
        return delayed.promise;
    } });
    const stale = reports.request("preview", {});
    const current = await reports.request("preview", {});
    delayed.resolve(ready);
    await assert.rejects(stale, /Review/);
    const saving = reports.request("export", { id: current.id });
    await assert.rejects(reports.request("preview", {}));
    await assert.rejects(reports.request("export", { id: current.id }));
    dialog.resolve({ saved: false });
    assert.deepEqual(await saving, { saved: false });
    assert.match(reviewProblemReport(current.text).incident, /could not start/);
});

test("cancel and write failure retain the exact preview; save, clear and close invalidate it", async t => {
    const root = await nativeFixture(t);
    const log = createDiagnostics({ directory: join(root, "logs"), version: build });
    log.setRecording(true); log.setStage("running"); log.setPerformance(false);
    log.exited("board", { reason: "crashed", exitCode: 1 });
    const saved = [];
    let outcome = "cancel";
    const reports = troubleshooting({ directory: join(root, "perf"), ask: async (type, data) => {
        if (type === "problemRecords") return log.latest();
        if (type === "saveProblems") {
            if (outcome === "error") throw new Error("private");
            if (outcome === "save") saved.push(data.text);
            return { saved: outcome === "save" };
        }
        throw new Error("Unexpected native call");
    } });
    const request = (action, body = {}) => reports.request(action, body);
    assert.equal((await request("latest")).latest.reason, "crashed");
    await assert.rejects(request("export", { id: "fake" }));
    await assert.rejects(request("folder", { path: "C:\\private" }));
    const { text, id } = await request("preview");
    assert.equal(JSON.parse(text).incomplete, false);
    const view = reviewProblemReport(text);
    assert.match(view.incident, /Board window crashed/);
    assert.equal(view.included, "Problem records only.");
    assert.match(view.coverage.detail, /off when this happened/);
    assert.equal((await request("export", { id })).saved, false);
    log.exited("helper", { reason: "oom" });
    outcome = "error"; await assert.rejects(request("export", { id }));
    outcome = "save";
    assert.equal((await request("export", { id })).saved, true);
    assert.deepEqual(saved, [text]);
    await assert.rejects(request("export", { id }));
    const next = await request("preview");
    assert.notEqual(next.text, text);
    await request("discard", { id: next.id });
    await assert.rejects(request("export", { id: next.id }));
    const last = await request("preview");
    reports.discard();
    await assert.rejects(request("export", { id: last.id }));
    assert.doesNotMatch(JSON.stringify(saved), /private|frame|file:|launch|stack|dump/i);
});

test("a saved report distinguishes missing history from records left out by the size limit", async t => {
    const directory = await nativeFixture(t), log = createDiagnostics({ directory, version: build });
    log.setRecording(true);
    log.exited("board", { reason: "crashed" });
    assert.equal(log.record({ kind: "unknown" }), false);
    let saved;
    const reports = troubleshooting({ directory, ask(type, payload) {
        if (type === "problemRecords") return log.latest();
        assert.equal(type, "saveProblems");
        saved = payload.text;
        return { saved: true };
    } });
    const preview = await reports.request("preview", {});
    await reports.request("export", { id: preview.id });
    assert.equal(saved, preview.text);
    const report = JSON.parse(saved);
    assert.deepEqual([preview.incomplete, report.incomplete, report.omittedProblemRecords], [true, true, 0]);
    assert.match(reviewProblemReport(saved).summary, /Some problem records are missing/);
});

test("a monitored main exception is not proof of startup failure", () => {
    const event = { kind: "main-exception", process: "main", stage: "load-board", observedAtUtc: new Date(at).toISOString() };
    assert.equal(latestProblem(event, true).title, "Control Tower error");
    assert.match(latestProblem(event, true).detail, /during startup/);
    assert.equal(latestProblem({ ...event, kind: "startup-error" }, true).title, "Control Tower could not start");
    assert.doesNotMatch(latestProblem({ ...event, stage: "running" }, true).detail, /startup/);
});

test("other saved errors stay distinct from an empty history when recording is off", () => {
    const latest = latestProblem(null, false, { recordCount: 2, lastErrorAtUtc: new Date(at).toISOString() });
    assert.equal(latest.title, "2 other errors recorded");
    assert.match(latest.detail, /Latest: .*10:00 UTC\. The log contains only board errors or failed requests\. Saved before/);
});

test("an unmatched or interrupted freeze is never shown as a measured zero or a proven recovery", () => {
    const event = { kind: "board-freeze", observedAtUtc: new Date(at).toISOString(), outcome: "recovery-not-recorded" };
    assert.match(latestProblem(event, true).detail, /Duration unknown/);
    assert.match(latestProblem({ ...event, outcome: "recovered", durationMs: 6500 }, true).detail, /6\.5 seconds/);
    assert.match(latestProblem(event, false).detail, /Recovery not recorded\. Duration unknown\. Saved before/);
    assert.match(latestProblem({ ...event, outcome: "recovered", durationMs: 6500 }, false).detail, /6\.5 seconds\. Saved before/);
    assert.equal(latestProblem(null, false).title, "Problem recording is off");
    assert.equal(latestProblem(null, true).title, "No recorded problem");
    assert.match(measurementCoverage({ state: "no-match" }).detail, /No saved/);
    const coverage = measurementCoverage({ state: "partial", requestedFromUtc: "2026-12-18T19:11:44Z", requestedToUtc: "2026-12-18T19:17:44Z",
        intervals: [{ fromUtc: "2026-12-18T19:15:40Z", toUtc: "2026-12-18T19:17:40Z", samples: 22, expectedSamples: 24 }] });
    assert.match(coverage.summary, /2 of 6 minutes/);
    assert.match(coverage.detail, /22 of 24/);
    assert.match(coverage.footer, /19:11:44 to 19:15:40 and 19:17:40 to 19:17:44/);
});

test("a fragmented recording lists every gap in the detail without crowding out Save", () => {
    const utc = offset => new Date(at + offset).toISOString();
    const intervals = Array.from({ length: 8 }, (_, i) => ({ fromUtc: utc(i * 40000 + 5000), toUtc: utc(i * 40000 + 15000), samples: 2, expectedSamples: 2 }));
    const view = measurementCoverage({ state: "partial", requestedFromUtc: utc(0), requestedToUtc: utc(360000), intervals });
    assert.match(view.footer, /^9 gaps/);
    assert.equal(view.detail.match(/ to /g).length, 10);
    assert.match(view.detail, /10:04:55 to 10:06:00 UTC/);
});
