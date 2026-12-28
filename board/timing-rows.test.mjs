import test from "node:test";
import assert from "node:assert/strict";
import { rows, durationText, rowNote, rowView, customStart, customValue, choiceValue, restoreDefaults, cliNote } from "./timing-rows.js";
import { timingDefaults, timingBounds } from "../watch-sessions/timing.mjs";
import { preferences, updatePreferences } from "../watch-sessions/preferences.mjs";

const row = key => rows.find(item => item.key === key);

test("every timing setting and every board timing preference has exactly one row with the saved default", () => {
    const keys = rows.map(item => item.key);
    assert.deepEqual(new Set(keys).size, keys.length);
    for (const key of Object.keys(timingDefaults)) assert.equal(row(key).def, timingDefaults[key], key);
    for (const key of ["finishedHours", "archiveDays", "snoozeHours", "notificationDays"]) assert.equal(row(key).def, preferences[key], key);
    assert.equal(rows.length, Object.keys(timingDefaults).length + 4);
    for (const key of Object.keys(timingBounds)) assert.deepEqual([row(key).min, row(key).max], timingBounds[key], `${key} bounds match the saved check`);
    assert.deepEqual(rows.filter(item => item.group === "main").map(item => item.key), ["finishedHours", "archiveDays", "snoozeHours"]);
    assert.deepEqual(rows.filter(item => item.group === "background").map(item => item.key), ["backgroundInterval", "backgroundFresh", "backgroundRetry", "backgroundRetryMax"]);
    for (const item of rows) assert.ok(item.presets.some(value => value === item.def), `${item.key} default is a preset`);
});

test("durations read in the row's unit, with Never, Until tomorrow and minutes for part of an hour", () => {
    assert.equal(durationText(row("reconcileEvery"), 60000), "1 minute");
    assert.equal(durationText(row("backgroundFresh"), 90000), "90 seconds");
    assert.equal(durationText(row("pullLifetime"), 90000), "1.5 minutes");
    assert.equal(durationText(row("finishedHours"), 0), "0 hours");
    assert.equal(durationText(row("archiveDays"), null), "Never");
    assert.equal(durationText(row("snoozeHours"), "tomorrow"), "Until tomorrow");
    assert.equal(durationText(row("snoozeHours"), 0.25), "15 minutes");
    assert.equal(durationText(row("cliVisibleDays"), 1), "1 day");
});

test("each row's note gives the default and the allowed range", () => {
    assert.equal(rowNote(row("reconcileEvery")), "Default 1 minute. 5 seconds to 30 minutes.");
    assert.equal(rowNote(row("fullReread")), "Default 10 minutes. 1 minute to 24 hours.");
    assert.equal(rowNote(row("stillWaiting")), "Default 15 seconds. 1 second to 5 minutes.");
    assert.equal(rowNote(row("archiveDays")), "Default 3 days. More than 0 to 365 days, or Never.");
    assert.equal(rowNote(row("snoozeHours")), "Default 1 hour. More than 0 to 365 days, or Until tomorrow.");
    assert.equal(rowNote(row("finishedHours")), "Default 24 hours. 0 hours to 365 days.");
    assert.equal(rowNote(row("cliVisibleDays")), "Default 3 days. 1 day to 365 days, whole days.");
});

test("the select shows presets, keeps a saved value that is not a preset and always offers Custom", () => {
    const view = rowView(row("reconcileEvery"), 60000);
    assert.deepEqual(view.options.map(o => o.label), ["30 seconds", "1 minute", "2 minutes", "5 minutes", "Custom…"]);
    assert.equal(view.options.find(o => o.selected).label, "1 minute");
    const saved = rowView(row("reconcileEvery"), 45000);
    assert.equal(saved.options.find(o => o.selected).label, "45 seconds (saved)");
    assert.equal(saved.options.length, 6);
    assert.deepEqual(rowView(row("archiveDays"), null).options.find(o => o.selected), { value: "null", label: "Never", selected: true });
    assert.equal(rowView(row("snoozeHours"), "tomorrow").options.find(o => o.selected).label, "Until tomorrow");
    assert.deepEqual(rowView(row("notificationDays"), 7).options.map(o => o.label), ["1 day", "3 days", "7 days", "30 days", "Custom…"]);
    assert.equal(rowView(row("snoozeHours"), 0.25).options.find(o => o.selected).label, "15 minutes");
    assert.deepEqual(choiceValue("null"), { value: null });
    assert.deepEqual(choiceValue('"tomorrow"'), { value: "tomorrow" });
    assert.deepEqual(choiceValue("60000"), { value: 60000 });
    assert.deepEqual(choiceValue("custom"), { custom: true });
});

test("Custom starts in the displayed unit and does not change a saved value when accepted unchanged", () => {
    for (const [key, saved, shown] of [["stillWaiting", 15000, 15], ["pullRetry", 90000, 1.5], ["finishedHours", 0, 0],
        ["archiveDays", null, 3], ["snoozeHours", "tomorrow", 1]]) {
        const item = row(key);
        assert.equal(customStart(item, saved), shown, key);
        assert.equal(customValue(item, String(shown)), typeof saved === "number" ? saved : item.def, key);
    }
});

test("a custom value converts from the row's unit and is rejected outside its range or unit", () => {
    assert.equal(customValue(row("reconcileEvery"), "1.5"), 90000);
    assert.equal(customValue(row("stillWaiting"), " 20 "), 20000);
    assert.equal(customValue(row("snoozeHours"), "0.5"), 0.5);
    assert.equal(customValue(row("finishedHours"), "0"), 0);
    assert.equal(customValue(row("notificationDays"), "14"), 14);
    assert.equal(customValue(row("stillWaiting"), "1"), 1000, "the exact lower boundary is accepted");
    assert.throws(() => customValue(row("stillWaiting"), "0.9"), /^Error: Choose a value from 1 second to 5 minutes\.$/);
    assert.equal(customValue(row("reconcileEvery"), "30"), 1800000, "the exact upper boundary is accepted");
    assert.throws(() => customValue(row("reconcileEvery"), "0.08"), /^Error: Choose a value from 5 seconds to 30 minutes\.$/);
    assert.throws(() => customValue(row("reconcileEvery"), "30.1"), /from 5 seconds to 30 minutes/);
    assert.throws(() => customValue(row("archiveDays"), "0"), /more than 0/);
    assert.throws(() => customValue(row("finishedHours"), "-1"), /from 0 hours to 365 days/);
    assert.throws(() => customValue(row("cliVisibleDays"), "2.5"), /^Error: Enter a whole number of days\.$/);
    assert.throws(() => customValue(row("notificationDays"), "1.5"), /whole number of days/);
    for (const text of ["", "abc", "1e400", "Infinity", "5 min"]) assert.throws(() => customValue(row("pullRetry"), text), /^Error: Enter a number of minutes\.$/, text);
    for (const item of rows.filter(r => r.kind === "preferences")) {
        const value = customValue(item, String(item.def));
        assert.doesNotThrow(() => updatePreferences(preferences, { [item.key]: value }), item.key);
    }
});

test("Restore timing defaults covers every timing and the four board timing preferences", () => {
    assert.deepEqual(restoreDefaults(), { timing: { ...timingDefaults }, preferences: { finishedHours: 24, archiveDays: 3, snoozeHours: 1, notificationDays: 7 } });
});

test("the command-line note uses the saved number of days", () => {
    assert.equal(cliNote(3), "A Copilot CLI session shows when a person wrote in it and it is running or was active in the last 3 days.");
    assert.equal(cliNote(1), "A Copilot CLI session shows when a person wrote in it and it is running or was active in the last day.");
});
