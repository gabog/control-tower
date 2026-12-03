import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setImmediate as tick } from "node:timers/promises";
import { timingDefaults } from "./timing.mjs";
import { startMonitor } from "./deferred.mjs";

function fakeMonitor(board) {
    const listeners = new Set(), calls = [];
    let stops = 0;
    return {
        calls, stops: () => stops,
        getBoard: () => board, refresh: () => board,
        scan: async options => { calls.push(["scan", options]); },
        subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
        emit(next) { board = next; for (const listener of listeners) listener(next); },
        markSeen(id) { calls.push(["markSeen", id]); return board; },
        setTheme: async theme => { calls.push(["setTheme", theme]); return board; },
        setTiming: async patch => { calls.push(["setTiming", patch]); return board; },
        archiveCandidates: () => [{ id: "archived" }],
        summary: () => ({ sessionsShown: 1 }),
        stop: async () => { stops++; },
    };
}

function gate() {
    let open, fail;
    const promise = new Promise((resolve, reject) => { open = resolve; fail = reject; });
    return { promise, open, fail };
}

test("the stand-in shows an empty board in the saved theme, then tells listeners once with the real board", async () => {
    const start = gate(), real = fakeMonitor({ generatedAt: 5, cards: [{ id: "a" }], theme: "breeze" });
    let given;
    const m = startMonitor({ home: "h" }, { theme: "breeze", create: options => { given = options; return start.promise; } });
    const loading = m.getBoard();
    assert.deepEqual([loading.loading, loading.theme, loading.cards, loading.generatedAt], [true, "breeze", [], 0]);
    assert.deepEqual(loading.counts, { needs: 0, failed: 0, stopped: 0, working: 0, unknown: 0, done: 0, waiting: 0, archive: 0, quiet: 0 });
    // Nothing has been read yet, so the loading board must not claim the databases are missing.
    assert.deepEqual([loading.desktopDbStatus, loading.usageDbStatus], ["unknown", "unknown"]);
    assert.deepEqual([loading.lastScanAt,loading.projects,loading.locations,loading.projectMembershipIncomplete,loading.readyPulls],
        [0,[],[],true,{items:[],notices:[]}]);
    // Nothing has been attempted yet, so the board says it is starting rather than claiming a failure or a success.
    assert.deepEqual([loading.sessionRead,loading.pullStatus,loading.timing],[{attemptAt:0,successAt:0,failure:""},null,timingDefaults]);
    const timing={...timingDefaults,stillWaiting:5000};
    assert.equal(startMonitor({timing},{create:()=>new Promise(()=>{})}).getBoard().timing,timing,"the loading board carries the saved timing");
    assert.equal(m.refresh(), loading);
    assert.deepEqual([m.archiveCandidates(), m.summary().sessionsShown], [[], 0]);
    const boards = [];
    m.subscribe(board => boards.push(board));
    const scanned = m.scan({ full: true });
    start.open(real); await m.ready;
    assert.deepEqual(given, { home: "h" });
    assert.deepEqual(boards, [real.getBoard()]);
    assert.equal(await scanned, undefined);
    assert.equal(m.getBoard(), real.getBoard());
    real.emit({ generatedAt: 6, cards: [] });
    assert.deepEqual(boards.map(b => b.generatedAt), [5, 6]);
    await m.scan({ full: false });
    assert.deepEqual([real.calls, m.archiveCandidates(), m.summary().sessionsShown], [[["scan", { full: false }]], [{ id: "archived" }], 1]);
});

test("changes made before the first scan ends wait for the real monitor and keep their order", async () => {
    const start = gate(), real = fakeMonitor({ generatedAt: 5, cards: [] }), id = randomUUID();
    const m = startMonitor({}, { create: () => start.promise });
    const seen = m.markSeen(id), themed = m.setTheme("light"), timed = m.setTiming({ stillWaiting: 5000 });
    await tick();
    assert.deepEqual(real.calls, []);
    start.open(real);
    assert.deepEqual([await seen, await themed, await timed], [real.getBoard(), real.getBoard(), real.getBoard()]);
    assert.deepEqual(real.calls, [["markSeen", id], ["setTheme", "light"], ["setTiming", { stillWaiting: 5000 }]]);
});

test("a failed start rejects ready and every waiting call, keeps the empty board and still stops", async () => {
    const m = startMonitor({}, { create: async () => { throw new Error("No Copilot home."); } });
    await assert.rejects(m.ready, /No Copilot home/);
    await assert.rejects(m.scan(), /No Copilot home/);
    await assert.rejects(m.markSeen(randomUUID()), /No Copilot home/);
    assert.equal(m.getBoard().loading, true);
    await m.stop();
    // Nobody waits on this one; an unhandled rejection would fail the test run.
    startMonitor({}, { create: async () => { throw new Error("Unobserved."); } });
    await tick(); await tick();
});

test("stopping before the first scan ends stops the real monitor once it exists and tells no listener", async () => {
    const start = gate(), real = fakeMonitor({ generatedAt: 5, cards: [] });
    const m = startMonitor({}, { create: () => start.promise });
    const boards = [];
    m.subscribe(board => boards.push(board));
    const stopped = m.stop();
    assert.equal(m.stop(), stopped);
    start.open(real); await stopped;
    real.emit({ generatedAt: 6, cards: [] });
    assert.deepEqual([real.stops(), boards, m.getBoard().loading], [1, [], true]);
    assert.throws(() => m.subscribe(() => {}), /stopped/);
});
