import test from "node:test";
import assert from "node:assert/strict";
import { timingSettings, timingDefaults, timingBounds, updateTiming } from "./timing.mjs";

const expected = { stillWaiting: 15000, reconcileEvery: 60000, fullReread: 600000, pullLifetime: 300000, pullRetry: 60000,
    backgroundInterval: 30000, backgroundFresh: 90000, backgroundRetry: 30000, backgroundRetryMax: 240000, cliVisibleDays: 3 };

test("timing settings use the approved defaults when nothing valid is saved", () => {
    assert.deepEqual(timingDefaults, expected);
    assert.deepEqual(Object.keys(timingBounds), Object.keys(expected));
    for (const saved of [undefined, null, {}, { timing: null }, { timing: "fast" }, { timing: [] }]) assert.deepEqual(timingSettings(saved), expected);
});

test("timing settings keep each valid saved value and ignore only the invalid ones", () => {
    const saved = { stillWaiting: 20000, reconcileEvery: 30000, fullReread: 900000, pullLifetime: 600000, pullRetry: 120000,
        backgroundInterval: 15000, backgroundFresh: 60000, backgroundRetry: 15000, backgroundRetryMax: 60000, cliVisibleDays: 7 };
    assert.deepEqual(timingSettings({ timing: saved }), saved);
    assert.deepEqual(timingSettings({ timing: { stillWaiting: -1, reconcileEvery: "60000", fullReread: 2.5, pullLifetime: Infinity, cliVisibleDays: 0 } }), expected);
    assert.deepEqual(timingSettings({ timing: { stillWaiting: 0, pullRetry: 3600001, backgroundInterval: 4999 } }), expected);
});

test("an older profile's count of checks between full rereads becomes the same duration", () => {
    assert.equal(timingSettings({ timing: { reconcileEvery: 30000, fullEvery: 4 } }).fullReread, 120000);
    assert.equal(timingSettings({ timing: { fullEvery: 10 } }).fullReread, 600000);
    assert.equal(timingSettings({ timing: { fullEvery: 1, reconcileEvery: 5000 } }).fullReread, 60000);
    assert.equal(timingSettings({ timing: { fullEvery: 4, fullReread: 300000 } }).fullReread, 300000);
    assert.equal(timingSettings({ timing: { fullEvery: 0 } }).fullReread, 600000);
});

test("a saved pair that contradicts itself never makes the longer timing shorter than its partner", () => {
    const t = timingSettings({ timing: { reconcileEvery: 1800000, fullReread: 60000, backgroundInterval: 120000, backgroundFresh: 30000, backgroundRetry: 600000, backgroundRetryMax: 60000 } });
    assert.deepEqual([t.fullReread, t.backgroundFresh, t.backgroundRetryMax], [1800000, 120000, 600000]);
});

test("a Board menu change is applied only when every value is known, in range and consistent", () => {
    const current = timingSettings();
    assert.deepEqual(updateTiming(current, { pullLifetime: 60000 }), { ...expected, pullLifetime: 60000 });
    assert.deepEqual(updateTiming(current, { cliVisibleDays: 365 }), { ...expected, cliVisibleDays: 365 });
    for (const patch of [null, [], {}, { unknown: 1 }, { fullEvery: 4 }, { pullLifetime: 29999 }, { pullLifetime: "60000" }, { stillWaiting: 300001 },
        { cliVisibleDays: 1.5 }, { fullReread: 30000 }]) {
        assert.throws(() => updateTiming(current, patch), /timing setting/, JSON.stringify(patch));
    }
    assert.throws(() => updateTiming(current, { reconcileEvery: 900000, fullReread: 600000 }), { message: "Reread all sessions cannot come more often than the check for missed session changes." });
    assert.throws(() => updateTiming(current, { backgroundFresh: 15000 }), { message: "A check must stay current at least as long as the minimum time between checks." });
    assert.throws(() => updateTiming(current, { backgroundRetryMax: 15000 }), { message: "Maximum retry delay cannot be shorter than the first retry delay." });
    assert.deepEqual(current, expected, "a rejected change leaves the saved values as they were");
    for (const [key, [low, high]] of Object.entries(timingBounds)) {
        assert.equal(updateTiming({ ...expected, fullReread: 86400000, backgroundFresh: 1800000, backgroundRetryMax: 3600000, reconcileEvery: 5000, backgroundInterval: 5000, backgroundRetry: 5000 }, { [key]: high })[key], high);
        assert.throws(() => updateTiming(current, { [key]: low - 1 }), /timing setting/);
    }
});