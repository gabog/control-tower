import test from "node:test";
import assert from "node:assert/strict";
import { alertBody, alertGlyph, nativeSettings, watchAlerts } from "./alerts.mjs";
import { preferences } from "../watch-sessions/preferences.mjs";

test("history keys are consumed once, including while alerts are off and across restart", () => {
    const card = { id: "one", lane: "needs", chat: true, name: "Synthetic chat" }, sent = [];
    const board = { cards: [card], inbox: { items: [] }, preferences: { ...preferences }, notificationsEnabled: true };
    const monitor = { subscribe: fn => fn }, start = () => watchAlerts(monitor, n => sent.push(n));
    let update = start();
    const add = (kind, more = {}) => { board.inbox.items.unshift({ key: String(board.inbox.items.length), id: card.id, kind, ...more }); update(board); };
    update({ loading: true }); add("asked"); assert.deepEqual(sent, []);
    for (const kind of ["asked", "permission", "plan", "finished", "failed", "stopped"]) add(kind);
    update(board);
    assert.deepEqual(sent.map(n => n.event), ["Question", "Permission request", "Plan ready"]);
    board.notificationsEnabled = false; add("permission");
    board.notificationsEnabled = true; board.preferences.finishedAlerts = true; update(board);
    assert.equal(sent.length, 3);
    add("finished", { text: "Build passed" }); assert.deepEqual([sent.at(-1).event, sent.at(-1).title, sent.at(-1).body, sent.at(-1).glyph, sent.at(-1).sound], ["Finished a turn", "Synthetic chat", "Finished a turn · Now: Needs you\nBuild passed", "chat", preferences.finishedSound]);
    update = start(); update(board); add("asked", { resolved: true }); add("finished", { read: true });
    assert.equal(sent.length, 4);
    const saved = board.inbox.items.splice(0); update(board); board.inbox.items = saved; update(board);
    assert.equal(sent.length, 4);
});

test("alert body names the event, the card status and a short preview; the icon matches the card type", () => {
    assert.equal(alertBody("asked", { lane: "needs" }, "Which branch?"), "Question · Now: Needs you\nWhich branch?");
    assert.equal(alertBody("plan", { lane: "mystery" }, ""), "Plan ready · Now: Status not confirmed");
    const long = alertBody("finished", { lane: "done" }, "word ".repeat(80)).split("\n")[1];
    assert.equal(long.length, 160); assert.ok(long.endsWith("…"));
    const sent = [], card = { id: "p", lane: "needs", name: "Repair", sessionKind: "project" };
    const board = { cards: [card], preferences, notificationsEnabled: true, inbox: { items: [] } }, update = watchAlerts({ subscribe: fn => fn }, n => sent.push(n));
    update(board); board.inbox.items = [{ key: "k", id: "p", kind: "permission", tool: "run a shell command", text: "A tool is waiting for your permission." }]; update(board);
    assert.deepEqual([sent[0].title, sent[0].body, sent[0].glyph], ["Repair", "Permission request · Now: Needs you\nPermission needed: run a shell command", "project"]);
    assert.deepEqual([["workspace"], ["chat"], ["cli"], [undefined, "cli"], [undefined, undefined, true], []].map(([sessionKind, source, chat]) => alertGlyph({ sessionKind, source, chat })),
        ["folder", "chat", "terminal", "terminal", "chat", "info"]);
});

test("older events returning after the history page advances never play again", () => {
    const sent = [], card = { id: "local", lane: "needs", name: "Synthetic session" };
    const update = watchAlerts({ subscribe: fn => fn }, alert => sent.push(alert.event));
    const snapshot = times => update({ cards: [card], preferences, notificationsEnabled: true,
        inbox: { items: times.map(at => ({ key: `question:${at}`, id: card.id, kind: "asked", at })) } });
    const full = Array.from({ length: 200 }, (_, i) => 200 - i);
    snapshot(full); snapshot([201, ...full.slice(0, -1)]);
    snapshot([201, ...full.slice(0, -1)]); snapshot([1, 0]);
    snapshot([202, 201, ...full.slice(0, -2)]);
    assert.deepEqual(sent, ["Question", "Question"]);
});

test("native settings serialize explicit login changes, validate before applying, and undo failed saves", async () => {
    let prefs = { ...preferences }, failSave = false, failOs = false, picked = false;
    const calls = [], monitor = { getBoard: () => ({ preferences: prefs }), setPreferences: async patch => {
        if (failSave) throw Error("Save refused"); prefs = { ...prefs, ...patch };
    } };
    const native = nativeSettings(monitor, (type, body) => {
        if (type === "sounds") return { choices: [{ value: "windows:test.wav", label: "Windows: test" }], note: "" };
        if (type === "pickSound") return picked;
        calls.push(body.enabled); if (failOs) throw Error("Windows refused");
    });
    await native.preferences({ quitOnClose: true }); await native.preferences({ startAtLogin: false });
    await assert.rejects(native.preferences({ startAtLogin: true, animateMoves: "no" }), /Invalid/);
    assert.deepEqual(calls, []);
    await Promise.all([native.preferences({ startAtLogin: true }), native.preferences({ startAtLogin: true })]);
    assert.deepEqual(calls, [true]);
    failSave = true;
    await assert.rejects(native.preferences({ startAtLogin: false }), /Save refused/);
    assert.deepEqual(calls, [true, false, true]);
    failSave = false; failOs = true;
    await assert.rejects(native.preferences({ startAtLogin: false }), /Windows refused/);
    assert.equal(prefs.startAtLogin, true);
    await assert.rejects(native.preferences({ needsSound: "custom" }), /picker/);
    await assert.rejects(native.preferences({ needsSound: "windows:absent.wav" }), /installed/);
    await native.preferences({ needsSound: "windows:test.wav" });
    assert.deepEqual(await native.pick("needsSound"), { picked: false });
    assert.equal(prefs.needsSound, "windows:test.wav");
    picked = true; assert.deepEqual(await native.pick("needsSound"), { picked: true });
    assert.equal(prefs.needsSound, "custom");
});
