import { lanes } from "./cards.mjs";
import { createStandaloneMonitor } from "./index.mjs";
import { timingDefaults } from "./timing.mjs";

const waiting = ["markSeen", "markInboxRead", "setTheme", "setNotificationsEnabled", "setPinned", "movePin", "setPreferences", "setTiming", "setView", "snooze", "dismiss", "restore", "searchMessages", "setMeasure"];

/** Returns the empty board the window shows, in the saved theme, while the first scan runs. */
export function loadingBoard(theme = "dark", startedAt = Date.now(), timing = timingDefaults) {
    return { loading: true, cards: [], counts: Object.fromEntries(lanes.map(lane => [lane, 0])), totalOnDisk: 0,
        desktopDbStatus: "unknown", desktopDbVersion: null, desktopDbReason: "", desktopDbDuplicates: 0, usageDbStatus: "unknown", activityError: "", snapshotAt: 0, hasSnapshot: false, hasAppRecords: false,
        service: { startedAt, hostSessionId: null, hostName: "" }, pinned: [], theme, notificationsEnabled: false,
        projects: [], locations: [], projectMembershipIncomplete: true, lastScanAt: 0, readyPulls: {items:[], notices:[]}, sessionRead: { attemptAt: 0, successAt: 0, failure: "" }, pullStatus: null, timing,
        inbox: { unread: 0, items: [] }, generatedAt: 0 };
}

/**
 * Starts the monitor in the background and returns a stand-in for it at once.
 * @remarks The stand-in serves the loading board until the first scan ends, then passes every call to the real monitor
 * and tells its listeners once with the real board. Changes made before then wait for the real monitor.
 */
export function startMonitor(options, { theme = "dark", create = createStandaloneMonitor } = {}) {
    const listeners = new Set(), loading = loadingBoard(theme, Date.now(), options?.timing);
    let real = null, stopped = false, stopping = null;
    function notify(board) {
        for (const listener of listeners) {
            try { listener(board); } catch { /* One failing listener must not hide the board from the others. */ }
        }
    }
    const ready = Promise.resolve().then(() => create(options)).then(created => {
        if (!stopped) { real = created; real.subscribe(notify); notify(real.getBoard()); }
        return created;
    });
    // The owner learns about a failure through ready; this keeps it from also being reported as unhandled.
    ready.catch(() => {});
    const monitor = {
        ready,
        getBoard: () => real ? real.getBoard() : loading,
        refresh: () => real ? real.refresh() : loading,
        scan: options => real ? real.scan(options) : ready.then(() => undefined),
        subscribe(listener) {
            if (stopped) throw new Error("The monitor is stopped.");
            listeners.add(listener); return () => listeners.delete(listener);
        },
        archiveCandidates: () => real ? real.archiveCandidates() : [],
        summary: () => real ? real.summary() : { counts: loading.counts, snapshotAt: null, sessionsShown: 0, sessionsOnDisk: 0, watchers: 0 },
        stop() {
            if (stopping) return stopping;
            stopped = true; listeners.clear();
            return stopping = ready.then(created => created.stop(), () => {});
        },
    };
    for (const name of waiting) monitor[name] = async (...args) => (await ready)[name](...args);
    return monitor;
}
