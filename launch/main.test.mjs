import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { registerHooks } from "node:module";
import { mkdir, readFile, rm, rmdir, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { runInNewContext } from "node:vm";
import { nativeFixture } from "./native-fixture.test-support.mjs";
import { settingsFile } from "../watch-sessions/settings.mjs";

const noop = () => {}, event = () => ({ prevented: false, preventDefault() { this.prevented = true; } });
async function until(fn) {
    for (let i = 0; i < 400; i++) { const found = fn(); if (found) return found; await sleep(5); }
    assert.fail("Expected a native response.");
}

test("the Windows entry closes to tray, restores, and delivers silent banners and selected audio only when not focused", { skip: process.platform !== "win32" }, async t => {
    const root = await nativeFixture(t), profiles = new Map(), shown = [], played = [], opened = [], errors = [], replies = [];
    let win, tray, focused = true, minimized = false, focusCount = 0, quits = 0, terminated = false, fallback = 0, nextFile, copied, startOptions;
    let relaunches = 0;
    const powerMonitor = new EventEmitter(), saves = [];
    const app = Object.assign(new EventEmitter(), { setName: noop, setAppUserModelId: noop, setPath: noop, isPackaged: false, relaunch() { relaunches++; },
        requestSingleInstanceLock: () => true, whenReady: async () => {}, getPath: () => root, getApplicationNameForProtocol: () => "Fake", getVersion: () => "0.1.6", getAppMetrics: () => [],
        quit() { quits++; const e = event(); app.emit("before-quit", e); if (!e.prevented) app.emit("will-quit"); } });
    const changes = [];
    const worker = Object.assign(new EventEmitter(), { postMessage: m => (m.type === "problemsChanged" ? changes : replies).push(m), terminate: async () => { terminated = true; } });
    const partition = name => {
        const p = Object.assign(new EventEmitter(), { webRequest: { onBeforeRequest(fn) { p.before = fn; } },
            setPermissionRequestHandler(fn) { p.request = fn; }, setPermissionCheckHandler(fn) { p.check = fn; } });
        profiles.set(name, p); return p;
    };
    const strokes = [];
    const context = { Blob, URL, Uint8Array, Audio: class { constructor(src) { this.src = src; } async play() { played.push(this); } pause() { this.paused = true; } },
        Path2D: class {}, document: { createElement: () => ({ getContext: () => ({ scale: noop, fillRect: noop, stroke() { strokes.push(this.strokeStyle); }, beginPath: noop, arc: noop, fill: noop }),
            toDataURL: () => "data:image/png;base64," + strokes.at(-1) }) } };
    const contents = () => Object.assign(new EventEmitter(), { setWindowOpenHandler: noop, loadURL: async () => {}, isDestroyed: () => false, getOSProcessId: () => 7,
        executeJavaScript: async source => runInNewContext(source, context), close: noop });
    const area = { workArea: { x: 0, y: 0, width: 1400, height: 900 } };
    const mock = { app, powerMonitor, crashReporter: { start: () => assert.fail("Dumps need consent") },
        nativeTheme: { shouldUseDarkColorsForSystemIntegratedUI: false }, screen: { getAllDisplays: () => [area], getPrimaryDisplay: () => area }, session: { fromPartition: partition },
        nativeImage: { createFromDataURL: url => "icon " + url }, WebContentsView: class { webContents = contents(); },
        Tray: class extends EventEmitter { constructor() { super(); tray = this; } setToolTip() {} setContextMenu(menu) { this.menu = menu; } destroy() { this.destroyed = true; } },
        Notification: class extends EventEmitter { static isSupported() { return true; } constructor(options) { super(); this.options = options; } show() { shown.push(this); } },
        BrowserWindow: class extends EventEmitter {
            webContents = contents();
            constructor(opts) { super(); win = this; this.options = opts; }
            loadURL(url) { this.loaded = url; return Promise.resolve(); } isDestroyed() { return false; }
            isFocused() { return focused; } isMinimized() { return minimized; } isVisible() { return !this.hidden; } restore() { minimized = false; }
            focus() { focused = true; focusCount++; this.emit("focus"); } show() { this.hidden = false; } hide() { this.hidden = true; focused = false; }
            setBackgroundColor() {} setTitleBarOverlay(overlay) { this.overlay = overlay; } maximize() { this.max = true; }
            isFullScreen() { return false; } isMaximized() { return !!this.max; }
            getBounds() { assert.ok(!this.max); return this.getNormalBounds(); }
            getNormalBounds() { const { width, height, x, y } = this.options; return { width: width + 2, height: height + 4, x, y }; }
        },
        Menu: { setApplicationMenu: noop, buildFromTemplate: x => x }, dialog: { showErrorBox: (...args) => errors.push(args),
            showOpenDialog: async () => ({ canceled: !nextFile, filePaths: [nextFile] }), showSaveDialog: async (owner, options) => { saves.push(options); return saves.result; } }, clipboard: { writeText: value => { copied = value; } },
        shell: { openExternal: url => { opened.push(url); }, openPath: path => { opened.push(path); return ""; }, beep: () => { fallback++; } } };
    let registry = "    SystemUsesLightTheme    REG_DWORD    0x1\r\n";
    const execFile = (file, args, options, done) => {
        if (file.endsWith("\\powershell.exe")) {
            assert.match(args.at(-1), /^\(\[IO\.DriveInfo\]::new\('[A-Z]:'\)\)\.DriveType\.ToString\(\)$/);
            return done(null, "Fixed\r\n");
        }
        assert.equal(file, "reg.exe"); registry instanceof Error ? done(registry) : done(null, registry);
    };
    // Like Node's execFile, the promise form resolves to { stdout, stderr }, which the drive check reads.
    execFile[promisify.custom] = (file, args, options) =>
        new Promise((resolve, reject) => execFile(file, args, options, (error, stdout) => error ? reject(error) : resolve({ stdout, stderr: "" })));
    globalThis.nativeTest = { ...mock, startWorker: opts => { startOptions = opts; return worker; }, execFile };
    const substitute = names => `data:text/javascript,${encodeURIComponent(`export const {${names.join(",")}} = globalThis.nativeTest;`)}`;
    const hooks = registerHooks({ resolve(specifier, ctx, next) {
        if (specifier === "electron") return { shortCircuit: true, url: substitute(Object.keys(mock)) };
        if (specifier === "./start-worker.mjs") return { shortCircuit: true, url: substitute(["startWorker"]) };
        if (specifier === "node:child_process" && ["/notice-media.mjs", "/sounds.mjs"].some(name => ctx.parentURL?.endsWith(name)))
            return { shortCircuit: true, url: substitute(["execFile"]) };
        return next(specifier, ctx);
    } });
    t.after(() => { hooks.deregister(); delete globalThis.nativeTest; });
    const previousMonitors = process.listeners("uncaughtExceptionMonitor"), previousRejections = process.listeners("unhandledRejection");
    const dir = join(root, "board"), dump = join(root, "problem-dumps", "old.dmp");
    await mkdir(dir); await mkdir(join(root, "problem-dumps"));
    const { settingsPath } = await settingsFile({ dataDir: dir, desktopDb: process.env.CONTROL_TOWER_DESKTOP_DB });
    await writeFile(settingsPath, '{"preferences":{"keepCrashDumps":true}');
    await writeFile(dump, "synthetic");
    await utimes(dump, new Date(0), new Date(0));
    let cleanup;
    const interval = globalThis.setInterval;
    const timer = t.mock.method(globalThis, "setInterval", (fn, delay, ...args) => {
        if (delay === 3600000) cleanup = fn;
        return interval(fn, delay, ...args);
    });

    const { applyLogin } = await import("./main.mjs");
    let registered = false, allowed = true;
    const fakeLogin = { getLoginItemSettings: () => ({ openAtLogin: registered, executableWillLaunchAtLogin: registered && allowed }),
        setLoginItemSettings: s => { registered = s.openAtLogin; } };
    applyLogin(fakeLogin, true); assert.equal(registered, true); applyLogin(fakeLogin, false); assert.equal(registered, false);
    allowed = false; assert.throws(() => applyLogin(fakeLogin, true), /did not apply/); assert.equal(registered, false);
    await until(() => startOptions);
    timer.mock.restore();
    await until(() => stat(dump).then(() => false, error => error.code === "ENOENT"));
    const hear = m => worker.emit("message", m);
    assert.deepEqual(startOptions, { dataDir: dir, desktopInstalled: true, build: "0.1.6", recordProblems: true });
    hear({ type: "appUpdate", id: 21, action: "status" });
    assert.deepEqual((await until(() => replies.shift())).value, { supported: false });
    hear({ type: "appUpdate", id: 22, action: "download", version: "0.1.7" });
    assert.match((await until(() => replies.shift())).error, /not available/);
    await writeFile(join(dir, "window.json"), JSON.stringify({ width: 900, height: 650, x: 45, y: 55, maximized: true }));
    hear({ type: "frame", theme: "breeze", quitOnClose: false }); hear({ type: "perfRecording", on: true });
    hear({ type: "ready", url: "http://127.0.0.1:12345/private/" }); hear({ type: "loaded" });
    // Startup stages go once, after both the first scan and the page load, whichever finishes last.
    // The first scan ends the startup window state, so the worker hears the visible state before any stage.
    assert.deepEqual(replies.splice(0), [{ type: "perfState", state: "focused" }]); win.webContents.emit("did-finish-load"); win.webContents.emit("did-finish-load");
    const startup = replies.filter(m => m.type === "perfStartup");
    assert.equal(startup.length, 1); assert.deepEqual(Object.keys(startup[0].stages).sort(), ["startup.board", "startup.usable", "startup.window", "startup.worker"]);
    assert.ok(Object.values(startup[0].stages).every(ms => Number.isInteger(ms) && ms >= 0));
    replies.length = 0; win.emit("blur"); focused = true; win.emit("focus"); minimized = true; win.emit("minimize"); minimized = false;
    assert.deepEqual(replies.map(m => m.state), ["focused", "focused", "minimized"]);
    replies.length = 0; powerMonitor.emit("suspend"); powerMonitor.emit("resume");
    assert.deepEqual(replies.map(m => m.type), ["perfGap", "perfGap"]); replies.length = 0;
    // A cancelled Save dialog writes nothing; a chosen file holds exactly the reviewed text.
    const cancelled = join(root, "cancelled.json"); saves.result = { canceled: true, filePath: cancelled }; hear({ type: "savePerformance", id: 30, text: "{}" });
    assert.deepEqual((await until(() => replies.shift())).value, { saved: false }); await assert.rejects(stat(cancelled));
    const target = join(root, "report.json"); saves.result = { canceled: false, filePath: target };
    hear({ type: "savePerformance", id: 31, text: "{\"schema\":1}\n" });
    assert.deepEqual((await until(() => replies.shift())).value, { saved: true });
    assert.equal(await readFile(target, "utf8"), "{\"schema\":1}\n"); assert.match(saves[0].defaultPath, /control-tower-performance-0\.1\.6\.json$/);
    saves.result = { canceled: false, filePath: join(root, "missing", "report.json") }; hear({ type: "savePerformance", id: 32, text: "{}" });
    assert.ok((await until(() => replies.shift())).error);
    // Off stops the sampler and its window state messages; turning it on later does not claim this launch's startup.
    hear({ type: "perfRecording", on: false }); win.emit("blur"); powerMonitor.emit("resume"); assert.equal(replies.length, 0);
    hear({ type: "perfRecording", on: true }); hear({ type: "perfRecording", on: true }); win.webContents.emit("did-finish-load");
    assert.equal(replies.filter(m => m.type === "perfStartup").length, 0); hear({ type: "perfRecording", on: false }); replies.length = 0;
    await t.test("main records only unexpected stops, captures board recovery and saves the reviewed file through the native owner", async native => {
        const ask = async (type, data) => {
            hear({ type, id: 80, ...data });
            return (await until(() => replies.shift())).value;
        };
        const exception = process.listeners("uncaughtExceptionMonitor").find(fn => !previousMonitors.includes(fn));
        const rejection = process.listeners("unhandledRejection").find(fn => !previousRejections.includes(fn));
        const logRoot = process.env.CONTROL_TOWER_USER_DATA ? join(root, "logs") : root;
        const folder = join(logRoot, "problems"), problem = { kind: "board-rejection", category: "error" };
        await mkdir(logRoot, { recursive: true });
        await writeFile(folder, "blocked");
        assert.deepEqual(await ask("boardProblem", { problem }), { accepted: false }, "Queuing a failed write must not acknowledge it");
        await rm(folder);
        changes.length = 0;
        assert.deepEqual(await ask("boardProblem", { problem }), { accepted: true });
        const onlyErrors = await ask("problemRecords");
        assert.equal(onlyErrors.latest, null);
        assert.equal(onlyErrors.recordCount, 1);
        assert.ok(Number.isFinite(Date.parse(onlyErrors.lastErrorAtUtc)));
        assert.deepEqual(changes.splice(0), [{ type: "problemsChanged" }]);
        assert.deepEqual(await ask("openProblems"), { opened: true });
        assert.equal(opened.pop(), folder);
        exception(new TypeError("private text"));
        const code = process.exitCode;
        const warning = t.mock.method(console, "error", () => {});
        try {
            rejection(Object.assign(new RangeError("private text"), { code: "EACCES" }));
            assert.equal(process.exitCode, 1);
            const output = warning.mock.calls.flatMap(call => call.arguments).join(" ");
            assert.match(output, /unhandled promise rejection.*range-error.*EACCES/i);
            assert.doesNotMatch(output, /private text|file:|Users/);
        } finally { process.exitCode = code; warning.mock.restore(); }
        win.emit("unresponsive"); win.emit("responsive");
        app.emit("render-process-gone", {}, win.webContents, { reason: "crashed", exitCode: 12 });
        app.emit("child-process-gone", {}, { type: "GPU", reason: "oom", exitCode: 8 });
        app.emit("child-process-gone", {}, { type: "Utility", reason: "clean-exit", exitCode: 0 });
        assert.deepEqual(await ask("boardProblem", { problem: { kind: "board-error", category: "type-error" } }), { accepted: true });
        hear({ type: "recordProblems", on: false });
        assert.deepEqual(process.listeners("uncaughtExceptionMonitor"), previousMonitors);
        assert.deepEqual(process.listeners("unhandledRejection"), previousRejections);
        win.emit("unresponsive");
        app.emit("render-process-gone", {}, win.webContents, { reason: "killed", exitCode: 1 });
        const result = await ask("problemRecords");
        assert.deepEqual([result.recording, result.dumpsActive, result.dumpStartFailed, result.dumpCleanupFailed, result.latest.process],
            [false, false, false, false, "graphics"]);
        assert.deepEqual(result.problemRecords.map(r => r.kind), ["process-exit", "board-error", "process-exit", "board-freeze", "main-rejection", "main-exception", "board-rejection"]);
        assert.deepEqual(changes, [{ type: "problemsChanged" }], "one update after the queued writes, including recovery");
        await native.test("hourly cleanup notifies About when dump cleanup fails and recovers", async () => {
            const folder = join(root, "problem-dumps");
            await rmdir(folder);
            await writeFile(folder, "blocked");
            for (const failed of [true, false]) {
                if (!failed) await rm(folder);
                changes.length = 0;
                await cleanup();
                assert.deepEqual(changes, [{ type: "problemsChanged" }]);
                assert.equal((await ask("problemRecords")).dumpCleanupFailed, failed);
            }
        });
        assert.equal(result.problemRecords[3].outcome, "recovered");
        assert.ok(result.problemRecords.every(r => r.stage === "running"));
        assert.doesNotMatch(JSON.stringify(result), /private text/);
        assert.deepEqual(await ask("openProblems"), { opened: true });
        assert.equal(opened.pop(), folder);
        const filePath = join(root, "local-report.json"), text = JSON.stringify(result.problemRecords);
        saves.result = { canceled: false, filePath };
        assert.deepEqual(await ask("saveProblems", { text }), { saved: true });
        assert.equal(await readFile(filePath, "utf8"), text);
        assert.match(saves.at(-1).defaultPath, /control-tower-troubleshooting-0\.1\.6\.json$/);
        hear({ type: "recordProblems", on: true });
    });
    assert.ok(win.max); assert.equal(win.options.x, 45); assert.equal(win.options.backgroundColor, "#cde8e0");
    assert.equal(win.loaded, "http://127.0.0.1:12345/private/");
    const board = profiles.get("control-tower");
    assert.equal(board.check(win.webContents, "notifications", win.loaded), false);
    board.request(win.webContents, "notifications", granted => assert.equal(granted, false));
    // Copy problem details needs a sanitized clipboard write from the board itself; nothing else may write or read the clipboard.
    win.webContents.getURL = () => win.loaded;
    const other = Object.assign(contents(), { getURL: () => win.loaded }), verdicts = [];
    assert.equal(board.check(win.webContents, "clipboard-sanitized-write", "http://127.0.0.1:12345/"), true);
    assert.equal(board.check(other, "clipboard-sanitized-write", "http://127.0.0.1:12345/"), false);
    assert.equal(board.check(win.webContents, "clipboard-sanitized-write", "http://127.0.0.1:9/"), false);
    assert.equal(board.check(win.webContents, "clipboard-read", "http://127.0.0.1:12345/"), false);
    for (const [target, permission] of [[win.webContents, "clipboard-sanitized-write"], [other, "clipboard-sanitized-write"], [win.webContents, "clipboard-read"]]) board.request(target, permission, granted => verdicts.push(granted));
    win.webContents.getURL = () => "https://example.invalid/"; board.request(win.webContents, "clipboard-sanitized-write", granted => verdicts.push(granted));
    win.webContents.getURL = () => win.loaded; assert.deepEqual(verdicts, [true, false, false, false]);
    board.before({ url: win.loaded }, result => assert.equal(result.cancel, false));
    board.before({ url: "file:///private.txt" }, result => assert.equal(result.cancel, true));
    const alert = { type: "alert", sessionId: "test-session", title: "Test session", event: "Question", body: "Question · Now: Needs you\nWhich branch?", key: "needsSound", sound: "none", glyph: "chat", lane: "needs" };
    hear(alert); await sleep(10); assert.equal(shown.length, 0);
    // Windows' own setting wins over Electron's flag; the flag decides only when the setting cannot be read.
    mock.nativeTheme.shouldUseDarkColorsForSystemIntegratedUI = true;
    focused = false; hear(alert); await until(() => shown.length);
    assert.deepEqual(shown[0].options, { title: "Test session", body: "Question · Now: Needs you\nWhich branch?", icon: "icon data:image/png;base64,#1b1b1b", silent: true });
    assert.deepEqual(strokes, ["#1b1b1b", "#1b1b1b"]);
    registry = "    SystemUsesLightTheme    REG_DWORD    0x0\r\n"; hear(alert); await until(() => shown.length === 2);
    assert.deepEqual(strokes.slice(2), ["#ffffff", "#ffffff"]); assert.equal(shown.pop().options.icon, "icon data:image/png;base64,#ffffff");
    registry = new Error("no value"); mock.nativeTheme.shouldUseDarkColorsForSystemIntegratedUI = false; hear(alert); await until(() => shown.length === 2);
    assert.equal(shown.pop().options.icon, "icon data:image/png;base64,#1b1b1b");
    shown[0].emit("click"); assert.deepEqual(replies.pop(), { type: "alertClick", sessionId: alert.sessionId });
    shown[0].emit("close"); assert.equal(played.length + fallback, 0);
    const picker = id => hear({ type: "pickSound", key: "needsSound", id });
    picker(1); assert.equal((await until(() => replies.shift())).value, false);
    nextFile = join(root, "picked.wav"); await writeFile(nextFile, "RIFF\0\0\0\0WAVEdata");
    picker(2); assert.deepEqual(await until(() => replies.shift()), { type: "reply", id: 2, value: true });
    hear({ ...alert, sound: "custom" }); await until(() => played.length);
    win.focus(); assert.equal(played[0].paused, true);
    hear({type:"previewSound", key:"needsSound", sound:"custom", id:20});
    assert.deepEqual((await until(() => replies.shift())).value, {played:true}); assert.equal(played.length,2);
    hear({type:"previewSound", key:"finishedSound", sound:"custom", id:21});
    assert.match((await until(() => replies.shift())).error, /could not be played/);
    const close = event(); win.emit("close", close); assert.ok(close.prevented && win.hidden);
    assert.deepEqual(JSON.parse(await readFile(join(dir, "window.json"), "utf8")), { width: 900, height: 650, x: 45, y: 55, maximized: true });
    hear({ ...alert, sound: "custom", key: "finishedSound" }); await until(() => fallback === 1);
    minimized = true; tray.emit("click"); assert.ok(focused && !win.hidden && !minimized);
    minimized = true; app.emit("second-instance"); assert.ok(focused && !minimized); assert.equal(focusCount, 3);
    const media = profiles.get("control-tower-media"); media.before({ url: "file:///private.txt" }, r => assert.ok(r.cancel));
    hear({ type: "login", enabled: true, id: 3 }); assert.match((await until(() => replies.shift())).error, /packaged Windows/);
    hear({ type: "copy", text: "Test", id: 4 }); hear({ type: "open", url: "file:///wrong", id: 5 }); hear({ type: "open", url: "ghapp://sessions/test", id: 6 });
    await until(() => replies.length === 3); assert.equal(copied, "Test"); assert.deepEqual(opened, ["ghapp://sessions/test"]); replies.length = 0;
    hear({ type: "theme", theme: "light" }); assert.equal(win.overlay.symbolColor, "#172e43");
    hear({ type: "closePreference", quitOnClose: true }); const exit = event(); win.emit("close", exit); assert.equal(exit.prevented, false);
    tray.menu.find(item => item.label === "Quit").click(); assert.deepEqual(replies.pop(), { type: "stop" });
    app.emit("second-instance"); app.emit("second-instance");
    assert.equal(relaunches, 1);
    worker.emit("exit", 0); await until(() => terminated && tray.destroyed);
    assert.equal(quits, 2); assert.deepEqual(errors, []);
});

test("the packaged Windows entry keeps update checks in main and uses native prompts only on request", { skip: process.platform !== "win32" }, async t => {
    const root = await nativeFixture(t), previous = process.env.CONTROL_TOWER_USER_DATA, calls = [], replies = [];
    delete process.env.CONTROL_TOWER_USER_DATA;
    t.after(() => { if (previous !== undefined) process.env.CONTROL_TOWER_USER_DATA = previous; });
    const app = Object.assign(new EventEmitter(), { setName: noop, setAppUserModelId: noop, requestSingleInstanceLock: () => true,
        isPackaged: true, whenReady: async () => {}, getPath: () => root, getVersion: () => "0.1.7", getApplicationNameForProtocol: () => "",
        quit() { const entering = event(); app.emit("before-quit", entering); if (!entering.prevented) app.emit("will-quit"); } });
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
        ...native, startWorker: options => { startOptions = options; return worker; },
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
    await import("./main.mjs?packaged-updates");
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
