import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdir, readFile, readdir } from "node:fs/promises";
import { registerHooks } from "node:module";
import { join } from "node:path";
import { Readable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { nativeFixture } from "./native-fixture.test-support.mjs";
import { createAppUpdates } from "./app-updates.mjs";
import { appId, createWindowsUpdateRequest, installOrSaveUpdate, saveVerifiedDownload } from "./windows-updates.mjs";

const noop = () => {};
async function until(fn) {
    for (let i = 0; i < 400; i++) { const found = fn(); if (found) return found; await sleep(5); }
    assert.fail("Expected a native update response.");
}

/** Exercises the packaged Windows entry with a disposable profile and fake native actions. */
export async function checkPackagedUpdates(t, disableUpdates) {
    const root = await nativeFixture(t), calls = [], replies = [], scheduled = [], requests = [];
    const downloads = join(root, "Downloads"), staging = join(root, "staging");
    await mkdir(downloads); await mkdir(staging);
    for (const [key, value] of [["CONTROL_TOWER_USER_DATA", root], ["CONTROL_TOWER_DISABLE_UPDATES", disableUpdates ? "1" : undefined]]) {
        const previous = process.env[key];
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
        t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
    }
    const app = Object.assign(new EventEmitter(), { setName: noop, setAppUserModelId: noop, setPath: noop, requestSingleInstanceLock: () => true,
        isPackaged: true, whenReady: async () => {}, getPath: name => name === "downloads" ? downloads : root,
        getVersion: () => "0.1.7", getApplicationNameForProtocol: () => "",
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
    const url = "https://github.com/gabog/control-tower/releases/tag/v0.1.8";
    const name = "Control-Tower-0.1.8-Windows-x64.zip", bytes = Buffer.from("synthetic archive");
    const download = `${url.replace("/tag/", "/download/")}/${name}`;
    const storage = "https://release-assets.githubusercontent.com/sample";
    const release = { tag_name: "v0.1.8", draft: false, prerelease: false, published_at: "2026-01-01T10:00:00Z",
        assets: [{ name, state: "uploaded", size: bytes.length, digest: `sha256:${createHash("sha256").update(bytes).digest("hex")}`, browser_download_url: download }] };
    const net = { request: options => Object.assign(new EventEmitter(), {
        end() {
            requests.push(options);
            if (options.url === download) { this.emit("redirect", 302, "GET", storage); return; }
            const content = options.url === storage ? bytes : Buffer.from(JSON.stringify([release]));
            this.emit("response", Object.assign(Readable.from([content]), { statusCode: 200, headers: {} }));
        },
        abort: noop,
    }) };
    const native = { app, net, powerMonitor: new EventEmitter(),
        dialog: { showSaveDialog: () => assert.fail("Updating must not ask for a destination.") },
        shell: { openExternal: async url => calls.push(["notes", url]) } };
    for (const name of ["BrowserWindow", "Menu", "nativeTheme", "Notification", "Tray", "WebContentsView", "clipboard", "crashReporter", "nativeImage", "screen", "session"])
        native[name] = {};
    let update, startOptions, requestId = 0;
    globalThis.updateFixture = {
        ...native, appId, startWorker: options => { startOptions = options; return worker; },
        windowsCopyKind: async () => "portable", pruneUpdateInstallers: async () => false,
        createWindowsUpdateRequest, installOrSaveUpdate, saveVerifiedDownload, startWindowsSetup: () => assert.fail("A portable update must not open Setup."),
        updateCheckStore: () => ({ directory: async () => staging, read: async () => 0, write: async () => {} }),
        createAppUpdates(options) {
            update = createAppUpdates({ ...options, arch: "x64", later: (_fn, ms) => scheduled.push(ms), clear: () => {} });
            return update;
        },
    };
    const names = new Map([["electron", Object.keys(native)], ["./start-worker.mjs", ["startWorker"]],
        ["./app-updates.mjs", ["updateCheckStore", "createAppUpdates"]], ["./windows-updates.mjs",
            ["appId", "windowsCopyKind", "createWindowsUpdateRequest", "pruneUpdateInstallers", "installOrSaveUpdate", "saveVerifiedDownload", "startWindowsSetup"]]]);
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
        await until(() => startOptions);
        assert.equal(startOptions.build, "0.1.7");
        assert.deepEqual(calls, [], "Startup must not open a Save dialog, notes or Setup.");
        const request = async (action, values) => {
            const id = ++requestId;
            worker.emit("message", { type: "appUpdate", id, action, ...values });
            const reply = await until(() => replies.find(message => message.type === "reply" && message.id === id));
            assert.equal(reply.error, undefined);
            return reply.value;
        };
        if (disableUpdates) {
            assert.equal(update, undefined);
            assert.deepEqual(await request("status"), { supported: false });
            assert.deepEqual(requests, []);
            return;
        }
        const waitFor = async state => {
            for (let i = 0; i < 10; i++) {
                const info = await request("status");
                if (info.state === state) return info;
            }
            assert.fail(`Expected ${state}.`);
        };
        assert.equal((await request("status")).state, "idle");
        assert.deepEqual(requests, []);
        await request("check");
        const offer = await waitFor("available");
        assert.equal(offer.kind, "portable");
        assert.equal(offer.offer.version, "0.1.8");
        await request("notes", { version: "0.1.8" });
        await request("download", { version: "0.1.8", revision: offer.revision });
        assert.equal((await waitFor("opened")).filename, name);
        const beforeResume = scheduled.length;
        native.powerMonitor.emit("resume");
        assert(scheduled.length > beforeResume);
        assert.deepEqual(requests.map(({ url, redirect }) => [url, redirect]), [
            ["https://api.github.com/repos/gabog/control-tower/releases?per_page=100&page=1", "error"], [download, "manual"], [storage, "manual"],
        ]);
        assert(requests.every(request => request.credentials === "omit"));
        assert.deepEqual(await readFile(join(downloads, name)), bytes);
        assert.match(await readFile(`${join(downloads, name)}:Zone.Identifier`, "utf8"), /ZoneId=3/);
        assert.deepEqual(await readdir(staging), []);
        assert.deepEqual(calls, [["notes", url]]);
    } finally { app.quit(); await completed.promise; }
    await assert.rejects(update.request("status"), /closing/);
}
