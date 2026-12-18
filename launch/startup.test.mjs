import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { registerHooks } from "node:module";
import { nativeFixture } from "./native-fixture.test-support.mjs";

test("a reader that exits during startup reports the cause once and quits", { skip: process.platform !== "win32", timeout: 5000 }, async t => {
    const root = await nativeFixture(t), errors = [], noop = () => {};
    let quit = 0;
    const reader = new EventEmitter(), ready = Promise.withResolvers();
    const app = Object.assign(new EventEmitter(), { setName: noop, setAppUserModelId: noop, setPath: noop,
        getPath: () => root, getApplicationNameForProtocol: () => "", requestSingleInstanceLock: () => true,
        whenReady: async () => {}, getVersion: () => "0.1.6", quit() { quit++; } });
    globalThis.startupFixture = { app, startWorker() { ready.resolve(); return reader; }, powerMonitor: new EventEmitter(), dialog: { showErrorBox: (...args) => errors.push(args) } };
    const hooks = registerHooks({ resolve(specifier, ctx, next) {
        const names = specifier === "electron" ? "app,BrowserWindow,clipboard,dialog,Menu,nativeImage,nativeTheme,Notification,powerMonitor,screen,session,shell,Tray,WebContentsView" :
            specifier === "./start-worker.mjs" ? "startWorker" : null;
        return names ? { shortCircuit: true, url: `data:text/javascript,export const {${names}}=globalThis.startupFixture` } : next(specifier, ctx);
    } });
    t.after(() => { hooks.deregister(); delete globalThis.startupFixture; });
    const outputs = [process.stdout, process.stderr], before = outputs.map(stream => stream.listeners("error"));
    await import("./main.mjs"); await ready.promise;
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
    assert.deepEqual(errors, [["Control Tower could not start", "The session reader stopped unexpectedly (exit code 7)."]]);
    assert.equal(quit, 1);
});
