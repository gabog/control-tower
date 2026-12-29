/** Settings rows for every saved duration: the presets, the unit used for a custom value, the default and the accepted range. */
const ms = { second: 1000, minute: 60000, hour: 3600000, day: 86400000 };
const s = ms.second, m = ms.minute;
const timing = (group, key, label, unit, def, min, max, presets) => ({ kind: "timing", group, key, label, unit, scale: 1, def, min, max, presets });
const pref = (group, key, label, unit, def, min, max, presets, extra = {}) => ({ kind: "preferences", group, key, label, unit, scale: ms[unit === "minute" ? "hour" : unit], def, min, max, presets, ...extra });

// Bounds repeat watch-sessions/timing.mjs so Settings can explain a bad value before saving; a test keeps them equal.
export const rows = Object.freeze([
    pref("main", "finishedHours", "Keep completed turns in Finished", "hour", 24, 0, 8760, [0, 12, 24, 48]),
    pref("main", "archiveDays", "Suggest archiving after inactivity", "day", 3, 0, 365, [null, 1, 3, 7], { above: true, extra: null }),
    pref("main", "snoozeHours", "Default Snooze duration", "hour", 1, 0, 8760, [0.25, 1, 4, "tomorrow"], { above: true, extra: "tomorrow" }),
    { kind: "timing", group: "sessions", key: "cliVisibleDays", label: "Show inactive command-line sessions for", unit: "day", scale: ms.day, def: 3, min: 1, max: 365, presets: [1, 3, 7], whole: true },
    pref("alerts", "notificationDays", "Keep read notification history for", "day", 7, 1, 365, [1, 3, 7, 30], { whole: true }),
    timing("checks", "reconcileEvery", "Check for missed session changes", "minute", 60000, 5000, 1800000, [30 * s, m, 2 * m, 5 * m]),
    timing("checks", "fullReread", "Reread all sessions", "minute", 600000, 60000, 86400000, [5 * m, 10 * m, 15 * m, 30 * m]),
    timing("pulls", "pullLifetime", "Refresh pull request results after", "minute", 300000, 30000, 3600000, [m, 5 * m, 10 * m, 15 * m]),
    timing("pulls", "pullRetry", "Retry a failed linked pull request read after", "minute", 60000, 15000, 3600000, [m, 2 * m, 5 * m, 10 * m]),
    timing("background", "backgroundInterval", "Minimum time between checks", "second", 30000, 5000, 600000, [15 * s, 30 * s, 60 * s]),
    timing("background", "backgroundFresh", "How long a check stays current", "second", 90000, 5000, 1800000, [30 * s, 60 * s, 90 * s, 120 * s]),
    timing("background", "backgroundRetry", "First retry delay", "second", 30000, 5000, 600000, [15 * s, 30 * s, 60 * s]),
    timing("background", "backgroundRetryMax", "Maximum retry delay", "minute", 240000, 5000, 3600000, [m, 2 * m, 4 * m, 8 * m]),
    timing("updates", "stillWaiting", "Show Still waiting after", "second", 15000, 1000, 300000, [5 * s, 15 * s, 30 * s, 60 * s]),
]);

const count = (n, unit) => `${+n.toFixed(3)} ${unit}${n === 1 ? "" : "s"}`;
/** A saved value in the row's unit, or Never, Until tomorrow, and the next smaller unit for less than one. */
export function durationText(row, value) {
    if (value === null) return "Never";
    if (value === "tomorrow") return "Until tomorrow";
    const total = value * row.scale, smaller = { hour: "minute", minute: "second" }[row.unit];
    const unit = smaller && total > 0 && total < ms[row.unit] ? smaller : row.unit;
    return count(total / ms[unit], unit);
}
// Range ends use the largest whole unit, but a day only from two days up so 24 hours reads as hours.
function boundText(row, value) {
    const total = value * row.scale;
    if (row.unit === "day" || total === 0) return count(total / ms[row.unit], row.unit);
    const unit = ["day", "hour", "minute", "second"].find(u => total % ms[u] === 0 && (u !== "day" || total > ms.day)) || "second";
    return count(total / ms[unit], unit);
}
const rangeText = row => row.above ? `more than 0 to ${boundText(row, row.max)}` : `from ${boundText(row, row.min)} to ${boundText(row, row.max)}`;

/** The small note under a row's label: its default and what may be chosen. */
export function rowNote(row) {
    const range = rangeText(row).replace(/^from /, "").replace(/^more/, "More");
    const extra = row.extra === null ? ", or Never" : row.extra === "tomorrow" ? ", or Until tomorrow" : row.whole ? ", whole days" : "";
    return `Default ${durationText(row, row.def)}. ${range}${extra}.`;
}

/** The select's options for a saved value; a value that is not a preset stays visible as "(saved)". */
export function rowView(row, saved) {
    const options = row.presets.map(value => ({ value: JSON.stringify(value), label: durationText(row, value), selected: value === saved }));
    if (saved !== undefined && !row.presets.includes(saved)) options.push({ value: JSON.stringify(saved), label: `${durationText(row, saved)} (saved)`, selected: true });
    options.push({ value: "custom", label: "Custom…", selected: false });
    return { options };
}

/** Reads a select value back: Custom, or the saved value it stands for. */
export const choiceValue = text => text === "custom" ? { custom: true } : { value: JSON.parse(text) };

/** Shows the saved number in the field's unit, starting from the default for Never and Until tomorrow. */
export const customStart = (row, saved) => (typeof saved === "number" ? saved : row.def) * row.scale / ms[row.unit];

/** Converts a typed custom value from the row's unit to the saved unit, or throws a message that says what to enter. */
export function customValue(row, text) {
    const raw = String(text).trim(), n = raw === "" ? NaN : Number(raw);
    if (!Number.isFinite(n)) throw new Error(`Enter a number of ${row.unit}s.`);
    if (row.whole && !Number.isInteger(n)) throw new Error("Enter a whole number of days.");
    const value = row.scale === 1 ? Math.round(n * ms[row.unit]) : n * ms[row.unit] / row.scale;
    if ((row.above ? value <= row.min : value < row.min) || value > row.max) throw new Error(`Choose a value ${rangeText(row)}.`);
    return value;
}

/** The values Restore timing defaults saves: every timing, plus the board preferences that are durations. */
export function restoreDefaults() {
    const result = { timing: {}, preferences: {} };
    for (const row of rows) result[row.kind][row.key] = row.def;
    return result;
}

/** The Sessions note, with the saved number of days an inactive command-line session stays visible. */
export const cliNote = days => `A Copilot CLI session shows when a person wrote in it and it is running or was active in the last ${days === 1 ? "day" : `${days} days`}.`;
