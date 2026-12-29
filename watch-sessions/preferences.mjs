// recordPerformance keeps the local performance measurements of docs/ux/performance.md on by default. An older profile without it
// gets the default, and a saved false stays false, because only absent fields take a default.
/** Defaults apply only to fields absent from an older profile. */
export const preferences = Object.freeze({ archiveDays: 3, finishedHours: 24, snoozeHours: 1, animateMoves: true,
    finishedAlerts: false, needsSound: "copilot:notification.mp3", finishedSound: "copilot:success.mp3", quitOnClose: false, startAtLogin: false,
    appSessions: true, cliSessions: false, visualEffects: "windows", notificationDays: 7,
    recordPerformance: true, // Added: 2026-12-03
    recordProblems: true, keepCrashDumps: false }); // Added: 2026-12-28. Dumps require separate consent, even when problem recording is on.
/** Match Windows follows the system's reduced-motion setting; Full and Reduced apply to Control Tower only. */
export const visualEffects = Object.freeze(["windows", "full", "reduced"]);
export const emptyView = Object.freeze({ status: "all", projects: [], locations: [], chats: false, withPr: false, query: "", wide: false, folds: {}, searchFolds: {} });
const groupNames = new Set("needs ready failed stopped pinned working done waiting unknown archive quiet snoozed dismissed".split(" "));
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const duration = n => Number.isFinite(n) && n >= 0 && n <= Number.MAX_SAFE_INTEGER / 86400000;
const folds = values => object(values) && Object.entries(values).every(([k, v]) => groupNames.has(k) && typeof v === "boolean");

/** Accept a partial settings change without allowing unknown fields into the saved profile. */
export function updatePreferences(current, patch) {
    if (!object(patch)) throw new Error("Choose a setting.");
    for (const [k,v] of Object.entries(patch)) {
        const valid = Object.hasOwn(preferences, k) && (typeof preferences[k] === "boolean" ? typeof v === "boolean" :
            k.endsWith("Sound") ? typeof v === "string" && /^(?:none|custom|(?:windows|copilot):[^\\/:*?"<>|\x00-\x1f]{1,200}\.(?:wav|mp3|ogg))$/i.test(v) :
            k === "visualEffects" ? visualEffects.includes(v) :
            k === "notificationDays" ? Number.isSafeInteger(v) && v >= 1 && v <= 365 :
            k === "snoozeHours" && v === "tomorrow" ||
            k === "archiveDays" && v === null || duration(v) && (v > 0 || k === "finishedHours"));
        if (!valid) throw new Error("Invalid board setting.");
    }
    return { ...current, ...patch };
}

/** When a Snooze chosen at now ends: after the saved hours, or at the next local midnight for Until tomorrow. */
export function snoozeDeadline(snoozeHours, now) {
    if (snoozeHours !== "tomorrow") return now + snoozeHours * 3600000;
    const next = new Date(now); next.setHours(24, 0, 0, 0);
    return next.getTime();
}

/** Validate the renderer's saved filters and search without changing their meaning. */
export function checkedView(value) {
    if (!object(value)) throw new Error("Invalid board view.");
    const v = { ...emptyView, ...value };
    if (!Object.keys(value).every(k => Object.hasOwn(emptyView, k)) || !(v.status === "all" || groupNames.has(v.status))
        || ![v.projects,v.locations].every(list => Array.isArray(list) && list.every(s => typeof s === "string" && s.length > 0 && s.length <= 512))
        || ["chats","withPr","wide"].some(k => typeof v[k] !== "boolean") || typeof v.query !== "string" || v.query.length > 512
        || !folds(v.folds) || !folds(v.searchFolds)) throw new Error("Invalid board view.");
    return { ...v, projects: [...new Set(v.projects)], locations: [...new Set(v.locations)] };
}
