import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { LIMITS, readRecords, SCHEMA, STATES } from "./performance.mjs";
import { validBoardProblem } from "../board/problem-record.js";
import { lostObservation } from "../board/troubleshooting.js";
import { regular } from "../watch-sessions/settings.mjs";

const stamp = ms => new Date(ms).toISOString();
const nonnegative = value => Number.isFinite(value) && value >= 0;
const count = value => nonnegative(value) && Number.isSafeInteger(value);
const unsupported = values => Array.isArray(values) ? values.filter(value => typeof value === "string") : [];

// Copy only named numbers and validated metric names, never a saved object, file name, run ID or stack frame.
function project(r) {
    const interval = { fromUtc: stamp(r.start), toUtc: stamp(r.end), windowState: r.state,
        samples: r.samples, expectedSamples: r.expected, excludedMs: r.excludedMs, gaps: r.gaps, droppedSoFar: r.dropped };
    const missing = unsupported(r.unsupported);
    if (missing.length) interval.unsupported = missing;
    for (const [role, name] of [["main", "main"], ["renderer", "board"]]) {
        const rows = r.processes?.[role];
        if (!Array.isArray(rows) || !rows.length) continue;
        const flags = new Set(rows.flatMap(row => unsupported(row?.unsupported)));
        if (flags.size) interval[name + "Unsupported"] = [...flags];
        if (rows.every(row => count(row?.cpuSamples))) interval[name + "ProcessorSamples"] = rows.reduce((sum, row) => sum + row.cpuSamples, 0);
        for (const [source, field] of [["cpuMax", "ProcessorPeakPercentOfOneCore"], ["privateMaxKiB", "PrivateMemoryPeakKiB"]]) {
            const values = rows.map(row => row?.[source]).filter(nonnegative);
            if (values.length) interval[name + field] = Math.max(...values);
        }
    }
    for (const [kind, field] of [["loop.main", "mainQueueDelay"], ["loop.worker", "readerQueueDelay"], ["render.longtask", "boardLongTask"]]) {
        const op = r.ops?.[kind];
        if (!count(op?.count)) continue;
        interval[field + (kind === "render.longtask" ? "Count" : "Samples")] = op.count;
        if (op.count > 0 && nonnegative(op.max)) interval[field + "MaxMs"] = op.max;
    }
    return interval;
}

function missingMeasurements(interval) {
    if (interval.unsupported || interval.mainUnsupported || interval.boardUnsupported) return true;
    const counts = [interval.mainProcessorSamples, interval.boardProcessorSamples, interval.mainQueueDelaySamples, interval.readerQueueDelaySamples];
    const peaks = [interval.mainProcessorPeakPercentOfOneCore, interval.boardProcessorPeakPercentOfOneCore,
        interval.mainPrivateMemoryPeakKiB, interval.boardPrivateMemoryPeakKiB, interval.mainQueueDelayMaxMs, interval.readerQueueDelayMaxMs];
    return counts.some(n => n !== interval.samples) || !peaks.every(nonnegative) || (interval.boardLongTaskCount > 0 && !nonnegative(interval.boardLongTaskMaxMs));
}

/** Selects up to eight saved intervals from the same run and build without touching the active collector. */
export async function nearbyMeasurements(directory, problem, now = Date.now()) {
    if (problem.performance === "off") return { state: "off-at-problem" };
    if (!problem.run || !problem.app.version) return { state: "no-match" };
    const at = Date.parse(problem.latest.observedAtUtc), from = at - 300000, to = at + 60000;
    // The normal collector prunes its files. A stopped collector or failed cleanup must not make a review unbounded.
    let remaining = LIMITS.maxBytes;
    const saved = await readRecords(directory, 0, { readdir, async readFile(path) {
        const file = await regular(path);
        if (!file || file.size > remaining) throw new Error("A saved measurement file is unavailable.");
        remaining -= Number(file.size);
        return readFile(path, "utf8");
    } });
    if (saved.failed) return { state: saved.missing ? "no-match" : "unavailable" };
    const eligible = saved.records.filter(r => r.schema === SCHEMA && r.run === problem.run && r.build === problem.app.version &&
        STATES.includes(r.state) && [r.start, r.end, r.samples, r.expected, r.gaps, r.dropped].every(count) && nonnegative(r.excludedMs) &&
        r.start < r.end && r.end > now - LIMITS.maxAgeMs && r.end <= now && r.end > from && r.start < to);
    if (!eligible.length) return { state: saved.malformed ? "unavailable" : "no-match" };
    const distance = r => Math.max(0, r.start - at, at - r.end);
    const selected = eligible.sort((a, b) => distance(a) - distance(b) || a.start - b.start).slice(0, 8).sort((a, b) => a.start - b.start);
    let covered = from, partial = eligible.length > selected.length || saved.malformed > 0;
    for (const r of selected) {
        if (r.start > covered || r.gaps || r.excludedMs || r.dropped || r.rejected || r.malformed || !r.samples || r.samples !== r.expected) partial = true;
        covered = Math.max(covered, r.end);
    }
    const intervals = selected.map(project);
    return { state: partial || covered < to || intervals.some(missingMeasurements) ? "partial" : "matched",
        requestedFromUtc: stamp(from), requestedToUtc: stamp(to), omittedIntervals: eligible.length - selected.length, intervals };
}

/** Owns the exact reviewed troubleshooting snapshot, separately from the performance export. */
export function troubleshooting({ ask, directory }) {
    let preview = null, saving = false, generation = 0, observed = null;
    function discard() { preview = null; generation++; }
    return {
        discard,
        async request(action, input) {
            if (action === "event") {
                if (!validBoardProblem(input)) throw new Error("Invalid board problem.");
                return ask("boardProblem", { problem: input });
            }
            if (action === "export" || action === "discard") {
                if (Object.keys(input).length !== 1 || !preview || input.id !== preview.id || saving) throw new Error("Review the report first.");
                if (action === "discard") { discard(); return { discarded: true }; }
                const snapshot = preview;
                saving = true;
                try {
                    const result = await ask("saveProblems", { text: snapshot.text });
                    if (typeof result?.saved !== "boolean") throw new Error("Save failed.");
                    if (result.saved && preview === snapshot) discard();
                    return { saved: result.saved };
                } finally { saving = false; }
            }
            if (Object.keys(input).length) throw new Error("Unexpected problem request fields.");
            if (action === "folder") return ask("openProblems");
            if (action === "latest") {
                const { latest, recordCount, lastErrorAtUtc, incomplete, dumpsActive, dumpStartFailed, dumpCleanupFailed, recording } = await ask("problemRecords");
                if (!lostObservation(observed, { latest, incomplete })) observed = latest;
                return { latest, recordCount, lastErrorAtUtc, incomplete, dumpsActive, dumpStartFailed, dumpCleanupFailed, recording };
            }
            if (action !== "preview" || saving) throw new Error("Invalid problem request.");
            discard();
            const revision = generation, requested = observed;
            const data = await ask("problemRecords");
            const performance = data.latest && await nearbyMeasurements(directory, data);
            if (revision !== generation) throw new Error("Review the report again.");
            // About can learn of a recovery while this separate read is waiting for measurements.
            if (lostObservation(requested, data) || lostObservation(observed, data))
                throw Object.assign(new Error("The latest problem could not be verified."), { code: "STALE_PROBLEM" });
            if (!data.latest) throw new Error("No problem recorded.");
            const report = { schema: 1, app: data.app, problemRecords: data.problemRecords,
                omittedProblemRecords: data.omittedProblemRecords, incomplete: data.incomplete === true, performance };
            preview = { id: randomUUID(), text: JSON.stringify(report, null, 2) + "\n", incomplete: report.incomplete };
            return preview;
        },
    };
}
