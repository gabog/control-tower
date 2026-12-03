/** Defaults approved for 0.1.6. Each one equals the value Control Tower used before the Board menu could change it. */
export const timingDefaults = Object.freeze({ stillWaiting: 15000, reconcileEvery: 60000, fullReread: 600000, pullLifetime: 300000, pullRetry: 60000,
    backgroundInterval: 30000, backgroundFresh: 90000, backgroundRetry: 30000, backgroundRetryMax: 240000, cliVisibleDays: 3 });

/** Smallest and largest accepted value for each timing, in milliseconds except cliVisibleDays, which is whole days. */
export const timingBounds = Object.freeze({ stillWaiting: [1000, 300000], reconcileEvery: [5000, 1800000], fullReread: [60000, 86400000],
    pullLifetime: [30000, 3600000], pullRetry: [15000, 3600000], backgroundInterval: [5000, 600000], backgroundFresh: [5000, 1800000],
    backgroundRetry: [5000, 600000], backgroundRetryMax: [5000, 3600000], cliVisibleDays: [1, 365] });

// The first of each pair may never be shorter than the second, or a full reread, a fresh check or the longest retry would come sooner than its shorter partner.
const pairs = [["fullReread", "reconcileEvery", "Reread all sessions cannot come more often than the check for missed session changes."],
    ["backgroundFresh", "backgroundInterval", "A check must stay current at least as long as the minimum time between checks."],
    ["backgroundRetryMax", "backgroundRetry", "Maximum retry delay cannot be shorter than the first retry delay."]];
const inRange = (key, value) => Number.isSafeInteger(value) && value >= timingBounds[key][0] && value <= timingBounds[key][1];
const plain = value => value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * Reads the board's timing from the saved settings, keeping each valid saved value and the default for the rest.
 * @remarks Every reader and the Board updates panel take their times from here. An older profile's fullEvery count becomes fullReread.
 */
export function timingSettings(saved) {
    const timing = saved?.timing, result = { ...timingDefaults };
    if (!plain(timing)) return result;
    for (const key of Object.keys(timingDefaults)) if (inRange(key, timing[key])) result[key] = timing[key];
    const every = timing.fullEvery * result.reconcileEvery;
    if (!Object.hasOwn(timing, "fullReread") && Number.isSafeInteger(timing.fullEvery) && timing.fullEvery > 0) result.fullReread = Math.min(Math.max(every, timingBounds.fullReread[0]), timingBounds.fullReread[1]);
    for (const [longer, shorter] of pairs) result[longer] = Math.max(result[longer], result[shorter]);
    return result;
}

/** Applies one Board menu change, or throws without changing anything when a value is unknown, out of range or contradicts its partner. */
export function updateTiming(current, patch) {
    if (!plain(patch) || !Object.keys(patch).length) throw new Error("Choose a timing setting.");
    const next = { ...timingSettings({ timing: current }) };
    for (const [key, value] of Object.entries(patch)) {
        if (!Object.hasOwn(timingDefaults, key) || !inRange(key, value)) throw new Error("Invalid timing setting.");
        next[key] = value;
    }
    const broken = pairs.find(([longer, shorter]) => next[longer] < next[shorter]);
    if (broken) throw new Error(broken[2]);
    return next;
}