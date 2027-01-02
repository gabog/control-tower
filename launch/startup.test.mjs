import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { join } from "node:path";
import { settingsFile } from "../watch-sessions/settings.mjs";
import { createDiagnostics, savedRecordingChoices, startDumps } from "./diagnostics.mjs";
import { nativeFixture } from "./native-fixture.test-support.mjs";

test("a saved dump opt-in precedes the window and the reader's startup failure survives Quit exactly once", { skip: process.platform !== "win32", timeout: 5000 }, async t => {
    const root = await nativeFixture(t), errors = [], noop = () => {};
    const dataDir = join(root, "board"), logs = join(root, "logs");
    await mkdir(dataDir);
    const { settingsPath } = await settingsFile({ dataDir, desktopDb: process.env.CONTROL_TOWER_DESKTOP_DB });
    await writeFile(settingsPath, JSON.stringify({ preferences: { keepCrashDumps: true, recordPerformance: false } }));
    const reader = new EventEmitter(), ready = Promise.withResolvers(), initialized = Promise.withResolvers();
    const consent = Promise.withResolvers(), quit = Promise.withResolvers(), paths = {};
    const cleanup = Promise.withResolvers();
    let blocked = true;
    reader.postMessage = message => reader.emit(message.type, message);
    const app = Object.assign(new EventEmitter(), { setName: noop, setAppUserModelId: noop, setPath(key, path) { paths[key] = path; },
        getPath: key => key === "logs" ? logs : root, getApplicationNameForProtocol: () => "", requestSingleInstanceLock: () => true,
        whenReady: () => initialized.promise, getVersion: () => "0.1.6", quit() {
            let prevented = false;
            app.emit("before-quit", { preventDefault() { prevented = true; } });
            if (!prevented) quit.resolve();
        } });
    globalThis.startupFixture = { app, startWorker() { ready.resolve(); return reader; }, powerMonitor: new EventEmitter(),
        createDiagnostics, savedRecordingChoices, startDumps,
        async pruneDumps() { await cleanup.promise; if (blocked) throw new Error("Locked"); },
        crashReporter: { start: consent.resolve }, dialog: { showErrorBox: (...args) => errors.push(args) } };
    const hooks = registerHooks({ resolve(specifier, ctx, next) {
        const names = specifier === "electron" ? "app,BrowserWindow,clipboard,crashReporter,dialog,Menu,nativeImage,nativeTheme,net,Notification,powerMonitor,screen,session,shell,Tray,WebContentsView" :
            specifier === "./diagnostics.mjs" ? "createDiagnostics,pruneDumps,savedRecordingChoices,startDumps" :
            specifier === "./start-worker.mjs" ? "startWorker" : null;
        return names ? { shortCircuit: true, url: `data:text/javascript,export const {${names}}=globalThis.startupFixture` } : next(specifier, ctx);
    } });
    t.after(() => { hooks.deregister(); delete globalThis.startupFixture; });
    const outputs = [process.stdout, process.stderr], before = outputs.map(stream => stream.listeners("error"));
    await import("./main.mjs");
    assert.deepEqual(await consent.promise, { uploadToServer: false });
    assert.equal(paths.crashDumps, join(root, "problem-dumps"));
    initialized.resolve(); await ready.promise;
    await t.test("About hears a late startup cleanup failure and its recovery after a process exit", async () => {
        const warning = async () => {
            const reply = once(reader, "reply");
            reader.emit("message", { type: "problemRecords", id: 1 });
            return (await reply)[0].value.dumpCleanupFailed;
        };
        assert.equal(await warning(), false);
        const failed = once(reader, "problemsChanged", { signal: AbortSignal.timeout(1000) });
        cleanup.resolve();
        await failed;
        assert.equal(await warning(), true);
        blocked = false;
        const recovered = once(reader, "problemsChanged", { signal: AbortSignal.timeout(1000) });
        app.emit("child-process-gone", {}, { type: "Utility", reason: "clean-exit" });
        await recovered;
        assert.equal(await warning(), false);
    });
    for (const [index, stream] of outputs.entries()) {
        await t.test(`${index ? "stderr" : "stdout"} ignores only a closed pipe`, () => {
            const handlers = stream.listeners("error").filter(fn => !before[index].includes(fn));
            assert.equal(handlers.length, 1);
            stream.off("error", handlers[0]);
            const output = new EventEmitter().on("error", handlers[0]);
            output.emit("error", Object.assign(new Error("Console closed"), { code: "EPIPE" }));
            const other = Object.assign(new Error("Write failed"), { code: "EIO" });
            assert.throws(() => output.emit("error", other), error => error === other);
        });
    }
    reader.emit("exit", 7); reader.emit("error", Error("secondary"));
    await quit.promise;
    assert.deepEqual(errors, [["Control Tower could not start", "The session reader stopped unexpectedly (exit code 7)."]]);
    const directory = join(logs, "problems"), files = await readdir(directory);
    assert.equal(files.length, 1);
    const entry = JSON.parse(await readFile(join(directory, files[0]), "utf8"));
    assert.deepEqual([entry.kind, entry.stage, entry.exitCode, entry.startupFinished, entry.performance],
        ["reader-exit", "start-session-reader", 7, false, "off"]);
});
