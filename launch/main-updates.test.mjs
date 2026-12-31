import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { registerHooks } from "node:module";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { nativeFixture } from "./native-fixture.test-support.mjs";
import { appId } from "./windows-updates.mjs";

const noop = () => {};
async function until(fn) {
    for (let i = 0; i < 400; i++) { const found = fn(); if (found) return found; await sleep(5); }
    assert.fail("Expected a native update response.");
}

test("the packaged Windows entry keeps update checks in main and uses native prompts only on request", { skip: process.platform !== "win32" }, async t => {
    const root = await nativeFixture(t), previous = process.env.CONTROL_TOWER_USER_DATA, calls = [], replies = [];
    delete process.env.CONTROL_TOWER_USER_DATA;
    t.after(() => { if (previous !== undefined) process.env.CONTROL_TOWER_USER_DATA = previous; });
    const app = Object.assign(new EventEmitter(), { setName: noop, setAppUserModelId: noop, requestSingleInstanceLock: () => true,
        isPackaged: true, whenReady: async () => {}, getPath: () => root, getVersion: () => "0.1.7", getApplicationNameForProtocol: () => "",
        quit() {
            const event = { prevented: false, preventDefault() { this.prevented = true; } };
            app.emit("before-quit", event);
            if (!event.prevented) app.emit("will-quit");
        } });
    const worker = Object.assign(new EventEmitter(), {
        postMessage(message) {
            if (message.type === "stop") queueMicrotask(() => worker.emit("message", { type: "stopped" }));
            else replies.push(message);
        },
        terminate: async () => {},
    });
    const native = { app, powerMonitor: new EventEmitter(), dialog: { showSaveDialog: async (_win, options) => {
        calls.push(["save", options.defaultPath]);
        return { canceled: true };
    } }, shell: { openExternal: async url => calls.push(["notes", url]), openPath: () => assert.fail("A cancelled download must not open Setup.") } };
    for (const name of ["BrowserWindow", "Menu", "nativeTheme", "Notification", "Tray", "WebContentsView", "clipboard", "crashReporter", "nativeImage", "screen", "session"])
        native[name] = {};
    const url = "https://github.com/gabog/control-tower/releases/tag/v0.1.8";
    let update, startOptions;
    globalThis.updateFixture = {
        ...native, appId, startWorker: options => { startOptions = options; return worker; },
        windowsCopyKind: async () => "portable", pruneUpdateInstallers: async () => {},
        installOrSaveUpdate: async options => options.chooseZip("example.zip"),
        updateCheckStore: () => ({ directory: async () => root }),
        createAppUpdates(options) {
            update = { start: async () => assert.equal(await options.readKind(), "portable"), resume: () => calls.push(["resume"]),
                close: () => calls.push(["quit"]),
                async request(action, version) {
                    if (action === "status") return { supported: true, state: "idle" };
                    assert.equal(version, "0.1.8");
                    if (action === "notes") return options.openNotes(url);
                    return options.installOrSave({});
                } };
            return update;
        },
    };
    const names = new Map([["electron", Object.keys(native)], ["./start-worker.mjs", ["startWorker"]],
        ["./app-updates.mjs", ["updateCheckStore", "createAppUpdates"]], ["./windows-updates.mjs", ["appId", "windowsCopyKind", "pruneUpdateInstallers", "installOrSaveUpdate"]]]);
    const hooks = registerHooks({ resolve(specifier, ctx, next) {
        if (names.has(specifier)) return { shortCircuit: true,
            url: `data:text/javascript,${encodeURIComponent(`export const {${names.get(specifier).join(",")}} = globalThis.updateFixture;`)}` };
        return next(specifier, ctx);
    } });
    t.after(() => { hooks.deregister(); delete globalThis.updateFixture; });
    const completed = Promise.withResolvers();
    app.once("will-quit", completed.resolve);
    await import("./main.mjs");
    try {
        await until(() => update);
        assert.equal(startOptions.build, "0.1.7");
        assert.deepEqual(calls, [], "Startup must not open a Save dialog, notes or Setup.");
        const request = async (action, version) => {
            worker.emit("message", { type: "appUpdate", id: 1, action, version });
            return (await until(() => replies.shift())).value;
        };
        assert.deepEqual(await request("status"), { supported: true, state: "idle" });
        await request("notes", "0.1.8");
        assert.equal(await request("download", "0.1.8"), null);
        native.powerMonitor.emit("resume");
        assert.deepEqual(calls, [["notes", url], ["save", join(root, "example.zip")], ["resume"]]);
    } finally { app.quit(); await completed.promise; }
    assert(calls.some(([type]) => type === "quit"));
});
