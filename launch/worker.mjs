import { parentPort, workerData } from "node:worker_threads";
import { startMonitor } from "../watch-sessions/deferred.mjs";
import { createActions } from "../open-session/actions.mjs";
import { createPullUpdates } from "../open-session/pull-updates.mjs";
import { createReadyPulls, trustedPullHost } from "../open-session/ready-pulls.mjs";
import { startServer } from "./server.mjs";
import { nativeSettings, watchAlerts } from "./alerts.mjs";
import { regular, settingsFile, themes } from "../watch-sessions/settings.mjs";
import { timingSettings } from "../watch-sessions/timing.mjs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import os from "node:os";
import { createRecorder, runContext, threadLoad } from "./performance.mjs";
import { troubleshooting } from "./troubleshooting.mjs";
import { errorFacts } from "../board/problem-record.js";

// Reads sessions and serves the board away from the main process, so the window stays responsive while a scan runs.
// It also owns performance recording (docs/ux/performance.md): aggregation and storage live here, apart from board publication.
const { dataDir, desktopInstalled } = workerData, env = process.env, waiting = new Map();
const post = message => parentPort.postMessage(message);
let asked = 0, monitor, stopping, problemsChanged, appUpdateChanged;

// Only the main process may use native controls, so ask it and wait for its answer.
function ask(type, payload) {
    if (stopping) return Promise.reject(new Error("Control Tower is closing."));
    const id = ++asked;
    return new Promise((resolve, reject) => { waiting.set(id, { resolve, reject }); post({ type, id, ...payload }); });
}

const actions = createActions({ desktopInstalled, openExternal: url => ask("open", { url }), copyText: text => ask("copy", { text }) });
const pullHost = (env.CONTROL_TOWER_PR_HOST || "").toLowerCase(), paths = { dataDir, home: env.COPILOT_HOME, desktopDb: env.CONTROL_TOWER_DESKTOP_DB };
let theme = "dark", quitOnClose = false, timing = timingSettings(), recording = true;
try {
    const { settingsPath } = await settingsFile(paths);
    if (await regular(settingsPath)) {
        const saved = JSON.parse(await readFile(settingsPath, "utf8"));
        if (themes.includes(saved.theme)) theme = saved.theme;
        quitOnClose = saved.preferences?.quitOnClose === true;
        timing = timingSettings(saved);
        recording = saved.preferences?.recordPerformance !== false;
    }
} catch { /* An unreadable profile still opens with the default frame. */ }
actions.setTiming(timing);
// Both pull request readers share the saved result lifetime, so their results expire together.
const pullUpdates = createPullUpdates(trustedPullHost(pullHost, env.CONTROL_TOWER_GITHUB_HOST) ? pullHost : "",
    { ...actions, lifetime: timing.pullLifetime, retry: timing.pullRetry, onChange: () => monitor?.refresh(), onError: message => console.warn(message) });
const readyPulls = createReadyPulls({ host: pullHost, extraHost: env.CONTROL_TOWER_GITHUB_HOST, linkedHost: pullUpdates ? pullHost : "",
    pullLifetime: timing.pullLifetime, readPullQuery: actions.readPullQuery, readPullHosts: actions.readPullHosts, onChange: () => monitor?.refresh() });
const options = { ...paths, readPullState: pullUpdates?.read, getReadyPulls: readyPulls.get, getPullStatus: cards => readyPulls.status(pullUpdates?.status(cards)), timing,
    log: message => console.warn(message) };
const load = threadLoad("worker");
const performanceDir = join(dirname(dataDir), "performance");
const problems = troubleshooting({ ask, directory: performanceDir });
const recorder = createRecorder({ dir: performanceDir, post: message => post({ ...message, run: recorder.run }), heap: load.heap, util: load.util,
    context: runContext({ build: workerData.build, os: os.release(), logical: os.availableParallelism(), memoryBytes: os.totalmem(), source: env.CONTROL_TOWER_USER_DATA ? "fixture" : "ordinary" }),
    // The startup scan reads options.measure; later changes wait for the first scan and then reach the monitor in order.
    attach: fn => { options.measure = fn; monitor?.setMeasure(fn).catch(() => {}); readyPulls.setMeasure(fn); },
    workload: () => { const s = monitor.summary(); return { sessionsKnown: s.sessionsOnDisk, cardsShown: s.sessionsShown, watchers: s.watchers }; } });
post({ type: "frame", theme, quitOnClose });
// Recording must be set up before the first scan starts so the startup scan is measured; off takes the original path.
if (recording) await recorder.start(true).catch(() => {}); else recorder.start(false).catch(() => {});
monitor = startMonitor(options, { theme });
let recordProblems = workerData.recordProblems;
if (process.platform === "win32") watchAlerts(monitor, notice => post({ type: "alert", ...notice }));
monitor.subscribe(board => {
    // Changing Session timing updates the folder check and both pull request readers without a restart.
    if (board.timing && board.timing !== timing && ["pullLifetime", "pullRetry", "reconcileEvery"].some(key => board.timing[key] !== timing[key])) {
        timing = board.timing; actions.setTiming(timing); pullUpdates?.setTiming(timing); readyPulls.setLifetime(timing.pullLifetime);
        // The board was built before the readers changed, so rebuild it once to show the new pull request status.
        monitor.refresh();
    }
    const record = board.preferences?.recordPerformance !== false;
    if (record !== recording) { recording = record; recorder.setRecording(record).catch(() => {}); }
    if (board.preferences.recordProblems !== recordProblems) {
        recordProblems = board.preferences.recordProblems;
        post({ type: "recordProblems", on: recordProblems });
    }
    if (quitOnClose === board.preferences.quitOnClose) return;
    quitOnClose = board.preferences.quitOnClose;
    post({ type: "closePreference", quitOnClose });
});
const serving = startServer({ monitor, actions, readyPulls, pullHost, native: nativeSettings(monitor, ask), problems,
    appUpdate: (action, version) => ask("appUpdate", { action, version }),
    measurements: recorder, savePerformance: text => ask("savePerformance", { text }), onTheme: chosen => post({ type: "theme", theme: chosen }) });
const failed = (stage, error) => post({ type: "failed", stage, message: error.message, facts: errorFacts(error, new URL("../", import.meta.url).href) });
monitor.ready.then(() => post({ type: "loaded" }), error => failed("read-sessions", error));
serving.then(server => {
    if (stopping) return;
    problemsChanged = server.problemsChanged;
    appUpdateChanged = server.appUpdateChanged;
    post({ type: "ready", url: server.url });
}, error => failed("start-server", error));

function stop() {
    return stopping ??= (async () => {
        pullUpdates?.close();
        readyPulls.close();
        for (const call of waiting.values()) call.reject(new Error("Control Tower is closing."));
        waiting.clear();
        await Promise.allSettled([monitor.stop(), serving.then(server => server.close()), recorder.close()]);
        post({ type: "stopped" });
    })();
}

parentPort.on("message", message => {
    if (message?.type === "stop") { stop(); return; }
    if (message?.type === "problemsChanged") { if (!stopping) problemsChanged?.(); return; }
    if (message?.type === "appUpdateChanged") { if (!stopping) appUpdateChanged?.(); return; }
    if (recorder.handle(message)) return;
    if (message?.type === "alertClick" && !stopping) {
        const card = monitor.getBoard().cards.find(c => c.id === message.sessionId);
        actions.perform(card, "open-session").then(() => monitor.markSeen(card.id)).catch(() => post({ type: "openUnavailable" }));
        return;
    }
    const call = message?.type === "reply" && waiting.get(message.id);
    if (!call) return;
    waiting.delete(message.id);
    if (message.error) call.reject(new Error(message.error)); else call.resolve(message.value);
});
