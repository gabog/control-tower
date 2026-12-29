// Turns the performance summary from api/performance into the About "Performance on this computer" view, and batches the board
// window's own timings for api/performance/report. Pure so node tests cover every state; app.js only renders the result.
// Unsupported or missing values read "Not available", never 0 (docs/ux/performance.md).

/** Bucket upper edges in milliseconds; must equal EDGES in launch/performance.mjs so board reports merge with the collector's. */
export const EDGES = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 30000, Infinity];
const SUMS = ["bytes", "records", "reads", "reused", "rows", "sessions", "results", "cards", "created", "updated", "removed", "streams",
    "backpressure", "queueMs", "openMs", "queryMs", "closeMs", "parseMs", "elements", "notifications", "hits", "misses"];
const RENDERER = ["render.update", "render.ack", "render.longtask", "input.ack", "search.message", "search.title"];
// Display order and plain names; startup first because it is read once per launch.
const LABELS = { "startup.window": "Window shown after launch", "startup.worker": "Session reader ready after launch", "startup.board": "Board drawn after launch",
    "startup.usable": "Board usable after launch", "scan.startup": "Scan at launch", "scan.change": "Scan after a change", "scan.reconcile": "Check for missed changes",
    "scan.full": "Full reread of session records", "scan.manual": "Refresh you asked for", "scan.queue": "Wait before a scan", "read.events": "Reading session events",
    "read.workspace": "Reading session details", "db.desktop": "Copilot app database", "db.usage": "Usage database", "cards.build": "Building cards",
    "save.settings": "Saving settings", "server.serialize": "Preparing board data", "server.deliver": "Sending board data", "search.message": "Message search",
    "search.title": "Title search", "render.update": "Drawing a board update", "render.ack": "Board update shown", "render.longtask": "Long board window task",
    "input.ack": "Response to a click or key", "github.discovery": "Finding pull requests", "github.batch": "GitHub batch", "loop.main": "Queued work delay, main process",
    "loop.worker": "Queued work delay, session reader" };
const STATES = { startup: "Starting", focused: "Visible, focused", unfocused: "Visible, not focused", minimized: "Minimized", tray: "Closed to tray" };
const ROLES = { main: "Main process and session reader", renderer: "Board window", graphics: "Graphics process", helper: "Helper process" };
const HEAP = { mainHeapMiB: "Main JavaScript memory", workerHeapMiB: "Session reader JavaScript memory", rendererHeapMiB: "Board window JavaScript memory" };
const MISSING = { processor: "processor use", privateMemory: "private memory", residentMemory: "resident memory", heap: "JavaScript memory", longTasks: "long task timing", loopDelay: "queued work delay" };
const PARTS = { write: "saving", full: "saving (the disk is full)", access: "saving (access was denied)", read: "reading saved measurements", clear: "clearing",
    collector: "measurement collector", worker: "session reader measurements", renderer: "board window measurements" };
const NA = "Not available", WINDOW = 300000;

/** Plain duration: milliseconds below a second, seconds below a minute, then minutes and seconds. */
export function duration(ms) {
    if (ms < 1000) return `${ms < 10 ? Math.round(ms * 10) / 10 : Math.round(ms)} ms`;
    if (ms < 60000) return `${Math.round(ms / 100) / 10} s`;
    const s = Math.round(ms / 1000), m = Math.floor(s / 60);
    return s % 60 ? `${m} min ${s % 60} s` : `${m} min`;
}
const mib = kib => `${(kib / 1024).toFixed(1)} MiB`, pct = n => `${n.toFixed(1)}%`;
const runs = n => `${n} run${n === 1 ? "" : "s"}`;
const defaultTime = ms => new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

function percentile(h, fraction) {
    let seen = 0;
    for (let i = 0; i < EDGES.length; i++) { seen += h.buckets[i]; if (seen >= fraction * h.count) return Math.min(EDGES[i], h.max); }
    return h.max;
}

/** The view model for one summary; time formats a millisecond timestamp for display. */
export function performanceView(s, { time = defaultTime } = {}) {
    if (!s?.recording) {
        const saved = s?.saved, value = saved ? "Historical only" : NA;
        return { kind: "off", title: "Recording off", note: `No new measurements are collected. Any saved results are historical. ${saved ? `Newest saved results: version ${saved.build}, ${time(saved.end)}.` : "No saved results."}`,
            statePill: null, windowPill: null, tiles: tiles([value, value, value]), processes: [], heap: [], work: [], observed: null };
    }
    const rows = Object.keys(ROLES).flatMap(role => (s.processes?.[role] || []).map(p => ({ role, ...p })));
    const counted = rows.length > 0 && rows.every(p => p.cpuSamples > 0);
    const cpu = counted ? pct(rows.reduce((n, p) => n + p.cpu / p.cpuSamples, 0)) : NA;
    const memory = rows.length && rows.every(p => p.privateKiB !== null) ? mib(rows.reduce((n, p) => n + p.privateKiB, 0)) : NA;
    const work = Object.keys(LABELS).filter(k => s.ops?.[k]?.count).map(k => workRow(k, s.ops[k]));
    // Queued-work delay is a gap before work starts, not work, so it does not compete for the slowest tile.
    const slowest = Object.entries(s.ops || {}).filter(([k, h]) => LABELS[k] && !k.startsWith("loop.") && h.count).sort((a, b) => b[1].max - a[1].max)[0];
    const unsupported = (s.unsupported || []).filter(u => MISSING[u]);
    const missing = Math.max(0, (s.expected || 0) - (s.samples || 0));
    const saved = s.lastWrite ? time(s.lastWrite) : "never";
    let kind = "recording", title = "Recording on this computer";
    let note = `${s.samples} of ${s.expected} samples over ${duration(s.observedMs)}${s.excludedMs ? `, ${duration(s.excludedMs)} excluded for sleep or missed samples` : ""}. Last saved ${saved}.`;
    if (s.failure || s.dropped || s.malformed || s.rejected) {
        kind = "incomplete"; title = "Measurements incomplete";
        note = [s.failure && `Failed part: ${PARTS[s.failure.category] || "measurement collector"}.`, missing && `Missing samples: ${missing} of ${s.expected}.`,
            s.dropped && `Dropped measurements: ${s.dropped}.`, s.malformed && `Unreadable saved lines: ${s.malformed}.`, s.rejected && `Rejected measurements: ${s.rejected}.`,
            `Last saved: ${saved}.`].filter(Boolean).join(" ");
    } else if (unsupported.length) {
        kind = "unsupported"; title = "Measurement not supported";
        note = `Not available on this computer: ${unsupported.map(u => MISSING[u]).join(", ")}. Supported measurements stay visible.`;
    } else if (!counted) {
        kind = "waiting"; title = "Waiting for measurements"; note = "No valid interval yet. The first processor read is a baseline, not zero.";
    }
    const values = kind === "waiting" ? [NA, NA] : [cpu, memory];
    return { kind, title, note, statePill: STATES[s.state] || STATES.focused, windowPill: s.observedMs >= WINDOW ? "Last 5 minutes" : `Last ${duration(s.observedMs)}`,
        tiles: tiles([...values, slowest ? duration(slowest[1].max) : "None measured"],
            slowest ? `${LABELS[slowest[0]]}, ${runs(slowest[1].count)}${slowest[1].count > 1 ? `, ${duration(slowest[1].min)} to ${duration(slowest[1].max)}` : ""}` : "Count and range shown"),
        processes: rows.map(p => ({ name: `${ROLES[p.role]}${p.ordinal > 1 ? ` ${p.ordinal}` : ""}`, cpu: p.cpuSamples ? pct(p.cpu / p.cpuSamples) : NA,
            cpuMax: p.cpuSamples && p.cpuMax !== null ? pct(p.cpuMax) : NA, private: p.privateKiB === null ? NA : mib(p.privateKiB), resident: p.residentKiB === null ? NA : mib(p.residentKiB) })),
        heap: Object.keys(HEAP).filter(k => Number.isFinite(s.heap?.[k])).map(k => `${HEAP[k]}: ${s.heap[k].toFixed(1)} MiB`), work,
        observed: Number.isFinite(s.at) ? `Observed from ${time(s.at - s.observedMs)} to ${time(s.at)} in this window state.` : null };
}

function tiles(values, slowSub = "Count and range shown") {
    return [{ label: "Control Tower CPU use", value: values[0], sub: "Relative to one logical processor, not the whole computer" },
        { label: "Private memory", value: values[1], sub: "Current window" },
        { label: "Slowest measured work", value: values[2], sub: slowSub }];
}

// Below 20 runs a percentile is not meaningful, so the range and count are shown instead.
function workRow(kind, h) {
    const enough = h.count >= 20;
    return { name: LABELS[kind], count: String(h.count), typical: enough ? duration(percentile(h, 0.5)) : h.count > 1 ? `${duration(h.min)} to ${duration(h.max)}` : duration(h.max),
        slow: enough ? duration(percentile(h, 0.95)) : "Not enough samples", max: duration(h.max), failures: String(h.failures) };
}

/** Collects board window timings into fixed-bucket distributions; take() returns and clears them, or null when nothing was measured. */
export function createRendererOps() {
    let ops = {};
    return {
        add(kind, ms, { outcome = "ok", ...sums } = {}) {
            if (!RENDERER.includes(kind) || !Number.isFinite(ms)) return;
            const h = ops[kind] ??= { count: 0, failures: 0, cancelled: 0, totalMs: 0, min: null, max: null, buckets: EDGES.map(() => 0), sums: {} };
            const value = Math.max(0, ms);
            h.count++; h.totalMs += value; h.min = h.min === null ? value : Math.min(h.min, value); h.max = h.max === null ? value : Math.max(h.max, value);
            h.buckets[EDGES.findIndex(edge => value <= edge)]++;
            if (outcome === "cancelled") h.cancelled++; else if (outcome !== "ok" && outcome !== "empty") h.failures++;
            for (const [k, v] of Object.entries(sums)) if (SUMS.includes(k) && Number.isFinite(v) && v >= 0) h.sums[k] = (h.sums[k] || 0) + v;
        },
        take() { const out = ops; ops = {}; return Object.keys(out).length ? out : null; },
    };
}
