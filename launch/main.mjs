import { app, BrowserWindow, Menu, nativeTheme, net, Notification, Tray, WebContentsView, clipboard, crashReporter, dialog, nativeImage, powerMonitor, screen, session, shell } from "electron";
import { join, resolve } from "node:path";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { startWorker } from "./start-worker.mjs";
import { restoreWindow, trackWindow } from "./window-state.mjs";
import { createSounds } from "./sounds.mjs";
import { noticeMedia, systemDark } from "./notice-media.mjs";
import { createSampler, startSampling, threadLoad } from "./performance.mjs";
import { createDiagnostics, pruneDumps, savedRecordingChoices, startDumps } from "./diagnostics.mjs";
import { errorFacts, validBoardProblem } from "../board/problem-record.js";
import { separateStorageFolders } from "../watch-sessions/settings.mjs";
import { createAppUpdates, updateCheckStore } from "./app-updates.mjs";
import { appId, createWindowsUpdateRequest, installOrSaveUpdate, pruneUpdateInstallers, saveVerifiedDownload, startWindowsSetup, windowsCopyKind } from "./windows-updates.mjs";
import { readUpdateReleases } from "./update-releases.mjs";
import manifest from "../package.json" with { type: "json" };

// The console that launched the app can close while the board is still running.
for (const stream of [process.stdout, process.stderr]) {
    stream.on("error", error => { if (error.code !== "EPIPE") throw error; });
}

// Main owns the resource sampler and both native Save dialogs. The problem writer must survive a reader failure.
// The worker is a thread of this process, so its load is part of main's processor total, never another process.
const entered = performance.now();
// Background and symbol colours of the native frame per theme, so the window matches the board before the page loads.
const frames = { dark: ["#0c1925", "#f4faff"], light: ["#dde8f2", "#172e43"], breeze: ["#cde8e0", "#163b3b"] };
const mac = process.platform === "darwin";
const windows = process.platform === "win32", icon = fileURLToPath(new URL("./assets/control-tower.png", import.meta.url));
// The window controls sit on a transparent strip over the page's top bar. The strip keeps the theme's hue, so hover shading stays readable.
const overlay = theme => { const [background, symbolColor] = frames[theme] ?? frames.dark; return { color: `${background}00`, symbolColor, height: 48 }; };

app.setName("Control Tower");
if (windows) app.setAppUserModelId(appId);
if (process.env.CONTROL_TOWER_USER_DATA) app.setPath("userData", resolve(process.env.CONTROL_TOWER_USER_DATA));
let win = null, worker = null, serverUrl = null, site = null, started = false, failed = false;
let quitting = null, stopped = false, workerGone = false, onStopped = null, relaunching = false, closing = false;
let dataDir, tray, sounds, appUpdates, updateCleanupTimer, quitOnClose = false, saveBounds;
let problems, logs, dumps, cleanupTimer, dumpsActive = false, dumpStartFailed = false, dumpCleanupFailed = false;
// Sampling runs only while recording is on; stages are milliseconds from application entry, sent once.
let sampling = null, stages = {}, stagesSent = false;
const media = noticeMedia({ WebContentsView, nativeImage, session }), notices = new Set();

function fail(error, step, kind = "app-error", facts) {
    if (failed || quitting || closing) return;
    failed = true;
    const origin = kind.startsWith("reader-") || kind === "startup-error" ? "reader" : "main";
    const event = (!started || !pageLoaded) && kind === "app-error" ? "startup-error" : kind;
    if (facts) problems?.record({ ...facts, kind: event, process: origin, stage: step });
    else problems?.failure(event, origin, error, step);
    dialog.showErrorBox(started ? "Control Tower stopped working" : "Control Tower could not start", error?.message || String(error));
    app.quit();
}

function exception(error) { problems.failure("main-exception", "main", error); }
function rejection(error) {
    // This listener replaces Electron's warning. Never print arbitrary rejection text or paths.
    process.exitCode = 1;
    const facts = errorFacts(error, new URL("../", import.meta.url).href);
    console.error(`Control Tower: unhandled promise rejection (${facts.category}${facts.code ? `, ${facts.code}` : ""}).`);
    problems.record({ kind: "main-rejection", process: "main", ...facts });
}
function recordProblems(on) {
    if (problems.recording === on) return;
    problems.setRecording(on);
    const method = on ? "on" : "off";
    process[method]("uncaughtExceptionMonitor", exception);
    process[method]("unhandledRejection", rejection);
}
async function pruneCrashFiles(notify = true) {
    let failed = false;
    try { await pruneDumps(dumps); }
    catch { failed = true; console.warn("Old crash dumps could not be removed."); }
    if (failed === dumpCleanupFailed) return;
    dumpCleanupFailed = failed;
    if (notify) notifyProblems();
}
function notifyProblems() {
    if (worker && !closing) tell({ type: "problemsChanged" });
}
async function prepareProfile() {
    const profile = app.getPath("userData");
    dataDir = join(profile, "board");
    const choices = await savedRecordingChoices(dataDir);
    const logRoot = process.env.CONTROL_TOWER_USER_DATA ? join(profile, "logs") : app.getPath("logs");
    // The board, logs and dumps can resolve to different places through directory junctions.
    [logs, dumps] = await separateStorageFolders(join(logRoot, "problems"), join(profile, "problem-dumps"));
    await prepareDiagnostics(choices).catch(() => console.warn("Local problem recording could not be initialized."));
}
async function prepareDiagnostics(choices) {
    if (closing) return;
    problems = createDiagnostics({ directory: logs, version: app.getVersion(), onChange: notifyProblems });
    problems.setPerformance(choices.recordPerformance);
    recordProblems(choices.recordProblems);
    // Electron cannot stop a crash reporter in the same process. Apply the saved choice before creating any windows.
    if (choices.keepCrashDumps) {
        try { await startDumps(app, crashReporter, dumps); dumpsActive = true; }
        catch { dumpStartFailed = true; console.warn("Local crash dumps could not be started."); }
    }
    if (closing) return;
    const pruneLogs = () => problems.prune().catch(() => console.warn("Old problem records could not be removed."));
    void pruneLogs();
    void pruneCrashFiles();
    cleanupTimer = setInterval(async () => {
        // About needs one notice for both expired records and the latest dump warning.
        await Promise.all([pruneLogs(), pruneCrashFiles(false)]);
        notifyProblems();
    }, 3600000);
    cleanupTimer.unref();
    app.on("render-process-gone", (_event, contents, details) => {
        if (closing) return;
        const role = contents === win?.webContents ? "board" : "helper";
        if (role === "board") problems.interrupt();
        problems.exited(role, details);
        if (dumpsActive) void pruneCrashFiles();
    });
    app.on("child-process-gone", (_event, details) => {
        if (closing) return;
        problems.exited(details.type === "GPU" ? "graphics" : "helper", details);
        if (dumpsActive) void pruneCrashFiles();
    });
}

function paint(theme) {
    if (!win || win.isDestroyed()) return;
    win.setBackgroundColor((frames[theme] ?? frames.dark)[0]);
    if (!mac) win.setTitleBarOverlay(overlay(theme));
}

// The worker builds every address from session records; this check keeps anything else from reaching the system.
function openOutside(url) {
    const protocol = URL.canParse(url) ? new URL(url).protocol : "";
    if (protocol !== "ghapp:" && protocol !== "https:") throw new Error("Control Tower opens only Copilot sessions and web pages.");
    return shell.openExternal(url);
}

async function answer(id, work) {
    let value, error;
    try { value = await work(); } catch (e) { error = e?.message || "The request failed."; }
    if (!workerGone) worker.postMessage(error ? { type: "reply", id, error } : { type: "reply", id, value });
}

function restore() {
    if (!win || win.isDestroyed() || closing) return;
    if (win.isMinimized()) win.restore();
    win.show(); win.focus();
}

function login(enabled) {
    if (!windows || !app.isPackaged || process.env.CONTROL_TOWER_USER_DATA || typeof enabled !== "boolean")
        throw new Error("Change start at sign-in in the packaged Windows app using its normal profile.");
    applyLogin(app, enabled);
}

/** Apply an explicit sign-in change and reject a registration Windows has disabled. */
export function applyLogin(desktop, enabled) {
    const previous = desktop.getLoginItemSettings().openAtLogin;
    desktop.setLoginItemSettings({ openAtLogin: enabled });
    const result = desktop.getLoginItemSettings();
    if (result.openAtLogin !== enabled || (enabled && !result.executableWillLaunchAtLogin)) {
        desktop.setLoginItemSettings({ openAtLogin: previous });
        throw new Error("Windows did not apply the start at sign-in setting.");
    }
}

function background() { return windows && !closing && win && !win.isDestroyed() && !win.isFocused(); }

function windowState() {
    if (!started) return "startup";
    if (!win || win.isDestroyed() || !win.isVisible()) return "tray";
    return win.isMinimized() ? "minimized" : win.isFocused() ? "focused" : "unfocused";
}
const tell = message => { if (!workerGone) worker.postMessage(message); };
let pageLoaded = false;
// The board is usable once the first scan has finished and the page has loaded, in either order.
function usable() {
    if (started && pageLoaded) { stage("startup.usable"); problems?.setStage("running"); }
}
// A window state change ends the open measurement interval at once instead of at the next sample.
function changed() { if (sampling) tell({ type: "perfState", state: windowState() }); }
function stage(name) {
    if (name) stages[name] ??= Math.round(performance.now() - entered);
    if (!stagesSent && sampling && stages["startup.usable"] !== undefined) { stagesSent = true; tell({ type: "perfStartup", stages }); }
}
function record(on) {
    if (!on) { sampling?.stop(); sampling = null; return; }
    if (sampling || closing) return;
    // Stages belong to the run that saw the launch; a run started later must not claim them.
    if (stages["startup.usable"] !== undefined) stagesSent = true;
    const load = threadLoad("main");
    sampling = startSampling({ send: tell, state: windowState, heap: load.heap, util: load.util,
        sampler: createSampler({ metrics: () => app.getAppMetrics(), boardPid: () => win && !win.isDestroyed() ? win.webContents.getOSProcessId() : 0 }) });
    stage();
}
async function saveReport(text, type = "performance") {
    const result = await dialog.showSaveDialog(win, { title: `Save ${type} report`, defaultPath: join(app.getPath("documents"), `control-tower-${type}-${app.getVersion()}.json`),
        filters: [{ name: "JSON", extensions: ["json"] }], properties: ["createDirectory", "showOverwriteConfirmation"] });
    if (result.canceled || !result.filePath) return { saved: false };
    const temp = `${result.filePath}.${randomUUID()}.tmp`;
    try {
        await writeFile(temp, text, { flag: "wx", mode: 0o600 });
        await rename(temp, result.filePath);
    } finally { await rm(temp, { force: true }); }
    return { saved: true };
}

function startAppUpdates() {
    if (!windows || !app.isPackaged || process.env.CONTROL_TOWER_DISABLE_UPDATES === "1") return;
    const store = updateCheckStore(join(dataDir, "app-updates"));
    const request = createWindowsUpdateRequest(options => net.request(options));
    appUpdates = createAppUpdates({ version: app.getVersion(), arch: process.arch, updateChannel: manifest.updateChannel, store,
        readKind: () => windowsCopyKind(process.execPath), readReleases: signal => readUpdateReleases(signal, request),
        openNotes: url => shell.openExternal(url), notify: () => { if (!closing) tell({ type: "appUpdateChanged" }); },
        installOrSave: async update => installOrSaveUpdate({ ...update, directory: await store.directory(),
            downloadsFolder: () => app.getPath("downloads"), openSetup: startWindowsSetup,
            download: (offer, file, signal, verifying) => saveVerifiedDownload(offer, file, signal, verifying, request) }) });
    void appUpdates.start();
    function cleanUpdates(recheck) {
        if (closing) return;
        void store.directory().then(directory => pruneUpdateInstallers(directory)).then(pending => {
            if (pending && !closing && recheck) updateCleanupTimer = setTimeout(() => cleanUpdates(false), 65000).unref();
        }).catch(() => console.warn("Old app update files could not be removed."));
    }
    cleanUpdates(true);
}

async function alert(message) {
    if (!background() || !Notification.isSupported()) return;
    const dark = await systemDark(nativeTheme.shouldUseDarkColorsForSystemIntegratedUI);
    const image = await media.icon(message.glyph, message.lane, dark).catch(() => icon);
    if (!background()) return;
    const notice = new Notification({ title: message.title, body: message.body, icon: image, silent: true });
    notices.add(notice);
    notice.once("click", () => { if (!closing && !workerGone) worker.postMessage({ type: "alertClick", sessionId: message.sessionId }); });
    notice.once("close", () => notices.delete(notice));
    notice.once("failed", () => { notices.delete(notice); console.warn("Windows could not show a notification."); });
    notice.show();
    await sounds.play(message.key, message.sound, bytes => media.play(bytes, background), () => { if (background()) shell.beep(); });
}

function hear(message) {
    switch (message?.type) {
        case "frame": if (!closing) { problems?.setStage("open-window"); quitOnClose = message.quitOnClose; createWindow(message.theme); } break;
        case "ready":
            serverUrl = message.url; site = new URL(message.url).origin; stage("startup.worker");
            problems?.setStage("load-board");
            // Closing the window while the page loads cancels the load; that is not a failure to report.
            if (win && !win.isDestroyed()) win.loadURL(serverUrl).catch(error => { if (!closing) fail(error); });
            break;
        case "loaded": started = true; usable(); changed(); break;
        case "perfRecording": problems?.setPerformance(message.on, message.run); record(message.on === true); break;
        case "recordProblems": if (problems && !closing) recordProblems(message.on === true); break;
        case "boardProblem": answer(message.id, async () => {
            if (!validBoardProblem(message.problem)) throw new Error("Invalid board problem.");
            return { accepted: !closing && await problems?.recordBoard(message.problem) === true };
        }); break;
        case "problemRecords": answer(message.id, async () => {
            if (!problems) throw new Error("Problem recording is unavailable.");
            const status = { dumpsActive, dumpStartFailed, dumpCleanupFailed, recording: problems.recording };
            try { return { ...await problems.latest(), ...status }; }
            catch { return { ...status, latest: null, incomplete: true }; }
        }); break;
        case "openProblems": answer(message.id, async () => {
            if (!(await problems?.latest())?.recordCount || await shell.openPath(logs)) throw new Error("The problem records folder could not be opened.");
            return { opened: true };
        }); break;
        case "saveProblems": answer(message.id, () => saveReport(message.text, "troubleshooting")); break;
        case "savePerformance": answer(message.id, () => saveReport(message.text)); break;
        case "appUpdate": answer(message.id, () => {
            if (appUpdates) return appUpdates.request(message.action, message);
            if (message.action === "status") return { supported: false };
            throw new Error("App updates are not available in this copy.");
        }); break;
        case "open": answer(message.id, () => openOutside(message.url)); break;
        case "copy": answer(message.id, () => clipboard.writeText(String(message.text))); break;
        case "theme": paint(message.theme); break;
        case "closePreference": quitOnClose = message.quitOnClose; break;
        case "alert": alert(message).catch(() => console.warn("The notification could not be shown.")); break;
        case "openUnavailable": dialog.showErrorBox("Cannot open session", "This session could not be opened in Copilot."); break;
        case "sounds": answer(message.id, () => sounds.list(message.preferences)); break;
        case "previewSound": answer(message.id, async () => {
            if (message.sound === "none") return { played: false };
            await sounds.play(message.key, message.sound, bytes => media.play(bytes, () => !closing), () => { throw new Error("The selected sound could not be played. Choose another sound."); });
            return { played: true };
        }); break;
        case "pickSound": answer(message.id, () => sounds.pick(message.key, async () => {
            const result = await dialog.showOpenDialog(win, { title: "Choose a sound", properties: ["openFile", "dontAddToRecent"],
                filters: [{ name: "Sound files", extensions: ["wav", "mp3", "ogg"] }] });
            return result.canceled ? null : result.filePaths[0];
        })); break;
        case "login": answer(message.id, () => login(message.enabled)); break;
        case "failed": fail(new Error(message.message), message.stage, "startup-error", message.facts); break;
        case "stopped": onStopped?.(); break;
    }
}

// Lets the worker save its last changes, then ends it; a worker that does not answer within 5 seconds is ended anyway.
function stopWorker() {
    if (workerGone) return Promise.resolve();
    return new Promise(done => {
        const finish = () => { clearTimeout(timer); onStopped = null; worker.terminate().then(done, done); };
        const timer = setTimeout(finish, 5000);
        onStopped = finish;
        worker.postMessage({ type: "stop" });
    });
}

if (!app.requestSingleInstanceLock()) {
    app.quit();
} else {
    app.on("second-instance", () => {
        // A launch while this instance is closing would only show the closing window; start a fresh one after it exits.
        if (quitting || closing) {
            if (!relaunching) { relaunching = true; app.relaunch(); }
            return;
        }
        restore();
    });
    app.on("window-all-closed", () => app.quit());
    app.on("before-quit", event => {
        closing = true; saveBounds?.(); record(false);
        appUpdates?.close();
        clearTimeout(updateCleanupTimer);
        clearInterval(cleanupTimer);
        if (problems) recordProblems(false);
        if (stopped || (!worker && !problems?.pending)) return;
        event.preventDefault();
        if (win && !win.isDestroyed()) win.hide();
        quitting ??= finishQuit();
    });
    app.on("will-quit", () => { tray?.destroy(); media.close(); });
    // Start reading the opt-in as soon as this instance owns the profile. Never create a renderer before it has been applied.
    Promise.all([prepareProfile(), app.whenReady()]).then(async () => {
        if (closing) return;
        await mkdir(dataDir, { recursive: true });
        sounds = createSounds(dataDir);
        problems?.setStage("start-session-reader");
        worker = startWorker({ dataDir, desktopInstalled: Boolean(app.getApplicationNameForProtocol("ghapp://")), build: app.getVersion(), recordProblems: problems?.recording });
        // Time spent asleep is a gap, not processor idle or a late sample.
        powerMonitor.on("suspend", () => { problems?.interrupt(); sampling?.gap(); appUpdates?.suspend(); });
        powerMonitor.on("resume", () => { sampling?.gap(); appUpdates?.resume(); });
        worker.on("message", message => { try { hear(message); } catch (error) { fail(error); } });
        worker.on("error", error => fail(error, started && pageLoaded ? "running" : "start-session-reader", "reader-error"));
        worker.on("exit", code => {
            workerGone = true; onStopped?.();
            fail(new Error(`The session reader stopped unexpectedly (exit code ${code}).`), started && pageLoaded ? "running" : "start-session-reader", "reader-exit", { exitCode: code });
        });
        startAppUpdates();
    }).catch(fail);
}

async function finishQuit() {
    const reader = worker ? stopWorker() : Promise.resolve();
    if (problems?.pending) {
        let timeout;
        const limit = new Promise(resolve => { timeout = setTimeout(resolve, 5000); });
        await Promise.race([problems.flush(), limit]);
        clearTimeout(timeout);
    }
    await reader;
    stopped = true;
    app.quit();
}

function createWindow(theme) {
    const profile = session.fromPartition("control-tower");
    // The dashboard may load only its own server. Links are handed to the OS in the main process.
    profile.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !(serverUrl && details.url.startsWith(serverUrl)) && !details.url.startsWith("data:image/") }));
    // Copy problem details writes the board's own safe summary. A sanitized write cannot place files or markup, and reading stays denied.
    profile.setPermissionRequestHandler((contents, permission, callback) => callback(Boolean(serverUrl) && contents === win?.webContents &&
        (permission === "clipboard-sanitized-write" ? contents.getURL().startsWith(serverUrl) : !windows && permission === "notifications" && contents.getURL() === serverUrl)));
    // Electron passes the origin with a trailing slash ("http://127.0.0.1:port/"), so compare parsed origins.
    profile.setPermissionCheckHandler((contents, permission, requestingOrigin) => Boolean(site) && contents === win?.webContents && URL.canParse(requestingOrigin) && new URL(requestingOrigin).origin === site &&
        (permission === "clipboard-sanitized-write" || !windows && permission === "notifications"));
    profile.on("will-download", event => event.preventDefault());
    Menu.setApplicationMenu(Menu.buildFromTemplate([{ label: "Control Tower", submenu: [{ role: "quit" }] },
        { label: "Edit", submenu: [{ role: "copy" },{ role: "paste" },{ role: "selectAll" }] },
        { label: "View", submenu: [{ role: "resetZoom" },{ role: "zoomIn" },{ role: "zoomOut" },{ role: "togglefullscreen" }] }]));
    // The window opens at once in the saved theme; the board fills it when the reader is ready.
    const state = windows ? restoreWindow(dataDir, screen) : { bounds: { width: 1200, height: 800 } };
    win = new BrowserWindow({ ...state.bounds, minWidth: 450, minHeight: 420, title: "Control Tower", icon,
        backgroundColor: (frames[theme] ?? frames.dark)[0], autoHideMenuBar: !mac,
        titleBarStyle: mac ? "hiddenInset" : "hidden", titleBarOverlay: mac ? true : overlay(theme),
        webPreferences: { session: profile, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, spellcheck: false, devTools: false } });
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.on("unresponsive", () => { if (!closing) problems?.freeze(); });
    win.on("responsive", () => { if (!closing) problems?.resume(); });
    win.webContents.on("will-navigate", (event, url) => { if (url !== serverUrl) event.preventDefault(); });
    stage("startup.window");
    win.webContents.on("did-finish-load", () => { if (pageLoaded) return; pageLoaded = true; stage("startup.board"); usable(); });
    for (const name of ["focus", "blur", "minimize", "restore", "hide", "show"]) win.on(name, changed);
    if (windows) {
        const { width, height } = win.getBounds();
        saveBounds = trackWindow(dataDir, win, { width: width - state.bounds.width, height: height - state.bounds.height });
        if (state.maximized) win.maximize();
        tray = new Tray(icon);
        tray.setToolTip("Control Tower");
        tray.setContextMenu(Menu.buildFromTemplate([{ label: "Quit", click: () => app.quit() }]));
        tray.on("click", restore);
        win.on("focus", () => media.silence());
    }
    win.on("close", event => {
        appUpdates?.cancel();
        if (tray && !closing && !quitOnClose) { event.preventDefault(); win.hide(); return; }
        closing = true;
    });
    win.on("closed", () => { win = null; });
}