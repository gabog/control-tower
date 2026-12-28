import test from "node:test";
import assert from "node:assert/strict";
import { EDGES as LAUNCH_EDGES, KINDS, histogram, record, validate } from "../launch/performance.mjs";
import { EDGES, createRendererOps, performanceView } from "./performance-view.js";

const at = 1_800_000_000_000, time = t => `T${t - at}`;
const proc = (cpu, cpuSamples, privateKiB, residentKiB = 2048, ordinal = 1) => ({ ordinal, cpu, cpuSamples, cpuMax: cpuSamples ? cpu : null, residentKiB, privateKiB, residentMaxKiB: residentKiB, privateMaxKiB: privateKiB });
function summary(extra = {}) {
    return { recording: true, state: "focused", run: "3b241101-e2bb-4255-8caf-4136c566a962", build: "0.1.6", at, observedMs: 300000, excludedMs: 0, samples: 60, expected: 60,
        ops: {}, processes: { main: [proc(3, 2, 102400)], renderer: [proc(1.5, 3, 51200)] }, heap: {}, unsupported: [], failure: null, lastWrite: at - 1000, dropped: 0, rejected: 0, malformed: 0, ...extra };
}
const view = s => performanceView(s, { time });
const values = v => v.tiles.map(t => t.value);

test("the renderer copies the collector's bucket edges and its reports pass the privacy check", () => {
    assert.deepEqual(EDGES, LAUNCH_EDGES);
    const ops = createRendererOps();
    assert.equal(ops.take(), null, "nothing measured means nothing to send");
    ops.add("render.update", 4, { cards: 3, created: 1 }); ops.add("render.update", 70); ops.add("input.ack", 12); ops.add("not.a.kind", 5); ops.add("render.ack", NaN);
    const taken = ops.take();
    assert.deepEqual(Object.keys(taken).sort(), ["input.ack", "render.update"]);
    const expected = record(record(histogram(), 4, { cards: 3, created: 1 }), 70);
    assert.deepEqual(taken["render.update"], expected);
    assert.ok(Object.keys(taken).every(k => KINDS.includes(k)) && validate({ ops: taken }));
    assert.equal(ops.take(), null, "taking empties the batch");
});

test("recording shows processor, memory and slowest work with units, coverage and the window state", () => {
    const ops = { "scan.change": record(record(histogram(), 3), 120), "render.update": record(histogram(), 8), "loop.main": record(histogram(), 900) };
    const v = view(summary({ ops, observedMs: 150000, samples: 29, expected: 30, excludedMs: 5000 }));
    assert.equal(v.kind, "recording"); assert.equal(v.title, "Recording on this computer");
    assert.deepEqual([v.statePill, v.windowPill], ["Visible, focused", "Last 2 min 30 s"]);
    assert.deepEqual(v.tiles.map(t => t.label), ["Control Tower CPU use", "Private memory", "Slowest measured work"]);
    // 3/2 + 1.5/3: each process's average over its own counted samples, then summed for the app.
    assert.deepEqual(values(v), ["2.0%", "150.0 MiB", "120 ms"]);
    assert.deepEqual(v.tiles.map(t => t.sub), ["Relative to one logical processor, not the whole computer", "Current window", "Scan after a change, 2 runs, 3 ms to 120 ms"]);
    // One run has no range, so the tile's value is not repeated under it.
    assert.equal(view(summary({ ops: { "scan.change": record(histogram(), 545) } })).tiles[2].sub, "Scan after a change, 1 run");
    assert.match(v.note, /29 of 30 samples over 2 min 30 s/); assert.match(v.note, /5 s excluded/); assert.match(v.note, /Last saved T-1000/);
    assert.equal(view(summary({ observedMs: 300000 })).windowPill, "Last 5 minutes");
    assert.equal(v.observed, "Observed from T-150000 to T0 in this window state.");
});

test("Control Tower CPU use can exceed one logical processor without being capped or divided across the machine", () => {
    const v = view(summary({ processes: { main: [proc(172, 2, 1024)], renderer: [proc(60, 3, 2048)] } }));
    assert.deepEqual(v.tiles[0], { label: "Control Tower CPU use", value: "106.0%", sub: "Relative to one logical processor, not the whole computer" });
});

test("duration details show median, approximate 95th percentile and maximum from 20 runs, and a range below that", () => {
    const many = histogram(); for (let i = 1; i <= 40; i++) record(many, i < 38 ? 4 : 300, { outcome: i === 40 ? "failed" : "ok" });
    const few = record(record(histogram(), 2), 9);
    const v = view(summary({ ops: { "read.events": many, "search.title": few } }));
    const [events, title] = v.work;
    // Bucket edges, capped by the observed maximum, exactly as launch/performance.mjs percentile().
    assert.deepEqual(events, { name: "Reading session events", count: "40", typical: "5 ms", slow: "300 ms", max: "300 ms", failures: "1" });
    assert.deepEqual(title, { name: "Title search", count: "2", typical: "2 ms to 9 ms", slow: "Not enough samples", max: "9 ms", failures: "0" });
});

test("waiting shows no zero: the first processor read is a baseline", () => {
    const v = view(summary({ samples: 1, expected: 1, processes: { main: [proc(0, 0, null)] } }));
    assert.equal(v.kind, "waiting"); assert.equal(v.title, "Waiting for measurements");
    assert.equal(v.note, "No valid interval yet. The first processor read is a baseline, not zero.");
    assert.deepEqual(values(v), ["Not available", "Not available", "None measured"]);
    assert.ok(!JSON.stringify(v).includes("0.0%"));
    assert.equal(view(summary({ samples: 0, expected: 0, processes: {} })).kind, "waiting");
});

test("off says nothing new is collected and dates any saved results as historical", () => {
    const v = view({ recording: false, saved: { build: "0.1.5", end: at - 60000 } });
    assert.equal(v.kind, "off"); assert.equal(v.title, "Recording off");
    assert.equal(v.note, "No new measurements are collected. Any saved results are historical. Newest saved results: version 0.1.5, T-60000.");
    assert.deepEqual(values(v), ["Historical only", "Historical only", "Historical only"]);
    assert.deepEqual([v.statePill, v.windowPill, v.processes, v.work], [null, null, [], []]);
    assert.equal(view({ recording: false, saved: null }).note, "No new measurements are collected. Any saved results are historical. No saved results.");
    assert.deepEqual(values(view({ recording: false })), ["Not available", "Not available", "Not available"]);
});

test("incomplete names the failed part and what is missing but keeps the available results", () => {
    const v = view(summary({ failure: { category: "full", at }, dropped: 4, malformed: 2, lastWrite: 0, samples: 50 }));
    assert.equal(v.kind, "incomplete"); assert.equal(v.title, "Measurements incomplete");
    assert.equal(v.note, "Failed part: saving (the disk is full). Missing samples: 10 of 60. Dropped measurements: 4. Unreadable saved lines: 2. Last saved: never.");
    assert.equal(values(v)[0], "2.0%");
    assert.equal(view(summary({ dropped: 1 })).kind, "incomplete");
    assert.match(view(summary({ failure: { category: "renderer", at } })).note, /^Failed part: board window measurements\./);
});

test("not supported names the missing metric, keeps supported ones and never shows zero for it", () => {
    const v = view(summary({ unsupported: ["privateMemory"], processes: { main: [proc(3, 2, null)], renderer: [proc(1.5, 3, null)] } }));
    assert.equal(v.kind, "unsupported"); assert.equal(v.title, "Measurement not supported");
    assert.equal(v.note, "Not available on this computer: private memory. Supported measurements stay visible.");
    assert.deepEqual(values(v).slice(0, 2), ["2.0%", "Not available"]);
    assert.deepEqual(v.processes[0], { name: "Main process and session reader", cpu: "1.5%", cpuMax: "3.0%", private: "Not available", resident: "2.0 MiB" });
    const cpuless = view(summary({ unsupported: ["processor"], processes: { main: [proc(0, 0, 1024)] } }));
    assert.deepEqual([cpuless.kind, values(cpuless)[0]], ["unsupported", "Not available"]);
});

test("process details name every process with numbered extras, and heap rows only for measured threads", () => {
    const v = view(summary({ processes: { main: [proc(3, 2, 1024)], helper: [proc(2, 1, 1024, 1024, 1), proc(0, 0, null, null, 2)] }, heap: { mainHeapMiB: 30.2, rendererHeapMiB: 9 } }));
    assert.deepEqual(v.processes.map(p => p.name), ["Main process and session reader", "Helper process", "Helper process 2"]);
    assert.deepEqual(v.processes[2], { name: "Helper process 2", cpu: "Not available", cpuMax: "Not available", private: "Not available", resident: "Not available" });
    assert.deepEqual(v.heap, ["Main JavaScript memory: 30.2 MiB", "Board window JavaScript memory: 9.0 MiB"]);
    assert.equal(values(v)[1], "Not available", "a total is not shown when any process's private memory is missing");
});

test("startup, other window states and long durations read in plain words", () => {
    const ops = { "startup.usable": record(histogram(), 2500), "github.batch": record(histogram(), 65000) };
    const v = view(summary({ state: "tray", observedMs: 45000, ops }));
    assert.deepEqual([v.statePill, v.windowPill], ["Closed to tray", "Last 45 s"]);
    assert.deepEqual(v.work.map(w => [w.name, w.max]), [["Board usable after launch", "2.5 s"], ["GitHub batch", "1 min 5 s"]]);
    assert.equal(values(v)[2], "1 min 5 s");
    for (const [state, label] of [["startup", "Starting"], ["unfocused", "Visible, not focused"], ["minimized", "Minimized"]]) assert.equal(view(summary({ state })).statePill, label);
});
