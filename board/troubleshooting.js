const date = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", dateStyle: "medium" });
const at = value => value.slice(11, 19);
const minutes = value => `${value.slice(11, 16)} UTC`;
const timestamp = value => `${date.format(new Date(value))}, ${minutes(value)}.`;
const seconds = ms => `${Number((ms / 1000).toFixed(3))} ${ms === 1000 ? "second" : "seconds"}`;
const parts = { main: "Control Tower", reader: "Session reader", board: "Board window", graphics: "Graphics process", helper: "Helper process" };
const steps = { "prepare-profile": "prepare the local profile", "start-session-reader": "start the session reader",
  "start-server": "start the local server", "open-window": "open the board window", "load-board": "load the board", "read-sessions": "read sessions" };

/** Checks whether a partial read would replace a known problem with older or less complete information. */
export function lostObservation(known, { latest: next, incomplete }) {
  if (!known || !incomplete) return false;
  if (!next) return true;
  const difference = Date.parse(next.observedAtUtc) - Date.parse(known.observedAtUtc);
  if (difference) return difference < 0;
  return known.kind !== next.kind || known.process !== next.process || (known.outcome === "recovered" && next.outcome !== "recovered");
}

/** Describes observations without inferring a cause or an unobserved recovery. */
export function problemDescription(event) {
  const part = parts[event.process];
  switch (event.kind) {
    case "board-freeze":
      return { title: "Board window froze", detail: event.outcome === "recovered" ?
        `It responded again after ${seconds(event.durationMs)}.` : "Recovery not recorded. Duration unknown." };
    case "process-exit":
      return { title: `${part} ${event.reason === "crashed" ? "crashed" : "stopped"}`,
        detail: event.reason === "oom" ? "The process ran out of memory." :
          event.reason === "killed" ? "The process was ended." : event.process === "board" ? "The process that draws the board stopped." : "The process stopped unexpectedly." };
    case "board-error": return { title: "Board window error", detail: "" };
    case "board-rejection": return { title: "Board window request failed", detail: "" };
    case "main-exception": return { title: "Control Tower error", detail: event.stage === "running" ? "" : "The main process reported an error during startup." };
    case "main-rejection": return { title: "Application request failed", detail: "" };
    default:
      return event.stage !== "running" ? { title: "Control Tower could not start", detail: `It could not ${steps[event.stage]}.` } :
        { title: `${part} stopped working`, detail: "" };
  }
}

/** Returns the text of the latest problem and the recording state to show alongside it. */
export function latestProblem(event, recording, { recordCount, lastErrorAtUtc } = {}) {
  const off = recording ? "" : " Saved before recording was turned off.";
  if (!event && recordCount) return { title: `${recordCount} other ${recordCount === 1 ? "error" : "errors"} recorded`,
    detail: `Latest: ${timestamp(lastErrorAtUtc)} The log contains only board errors or failed requests.${off}` };
  if (!event) return recording ? { title: "No recorded problem", detail: "No startup error, crash or freeze to review." } :
    { title: "Problem recording is off", detail: "No saved problem records are available." };
  const { title, detail } = problemDescription(event);
  return { title, detail: `${timestamp(event.observedAtUtc)}${detail ? ` ${detail}` : ""}${off}` };
}

function measurementGaps(intervals, samples) {
  const names = { processor: "CPU", privateMemory: "private memory", residentMemory: "resident memory",
    heap: "JavaScript memory", longTasks: "long board tasks", loopDelay: "queue delay" };
  const missing = new Set(), counts = [];
  for (const interval of intervals) {
    for (const [field, prefix] of [["unsupported", ""], ["mainUnsupported", "Main process "], ["boardUnsupported", "Board window "]])
      for (const key of interval[field] || []) missing.add(prefix + names[key]);
    if (interval.samples && interval.mainPrivateMemoryPeakKiB == null) missing.add("Main process private memory");
    if (interval.samples && interval.boardPrivateMemoryPeakKiB == null) missing.add("Board window private memory");
    if (interval.boardLongTaskCount && interval.boardLongTaskMaxMs == null) missing.add("long board tasks");
  }
  for (const [field, peak, label] of [
    ["mainProcessorSamples", "mainProcessorPeakPercentOfOneCore", "Main process CPU"],
    ["boardProcessorSamples", "boardProcessorPeakPercentOfOneCore", "Board window CPU"],
    ["mainQueueDelaySamples", "mainQueueDelayMaxMs", "Main process queue delay"],
    ["readerQueueDelaySamples", "readerQueueDelayMaxMs", "Reader queue delay"],
  ]) {
    if (intervals.some(i => i.samples && (!Number.isInteger(i[field]) || i[field] > i.samples || (i[field] && i[peak] == null)))) {
      missing.add(label);
      continue;
    }
    const valid = intervals.reduce((sum, i) => sum + (i[field] ?? 0), 0);
    if (valid < samples) {
      counts.push(`${label}: ${valid} of ${samples} samples.`);
      missing.delete(label);
    }
  }
  if (missing.size) counts.push(`Not available for all samples: ${[...missing].join(", ")}.`);
  return counts.join(" ");
}

/** Formats saved coverage separately from missing time and incomplete samples. */
export function measurementCoverage(performance, recording = true) {
  const absent = {
    "off-at-problem": ["No performance measurements", "Performance recording was off when this happened.", "Performance recording was off."],
    "no-match": ["No matching measurements", "No saved measurements match this problem.", "No matching measurements."],
    unavailable: ["Measurements unavailable", "Saved performance measurements could not be read.", "Measurements unavailable."],
  }[performance.state];
  if (absent) return { title: absent[0], summary: absent[2], detail: `${absent[1]} The problem record can still be saved.`, footer: absent[2] };
  const { intervals, requestedFromUtc, requestedToUtc } = performance;
  const missing = [], end = Date.parse(requestedToUtc);
  let cursor = Date.parse(requestedFromUtc), covered = 0, samples = 0, expected = 0;
  const gap = until => missing.push(`${at(new Date(cursor).toISOString())} to ${at(new Date(until).toISOString())}`);
  for (const interval of intervals) {
    const start = Date.parse(interval.fromUtc), finish = Math.min(end, Date.parse(interval.toUtc));
    if (cursor < start) gap(start);
    covered += Math.max(0, finish - Math.max(cursor, start));
    cursor = Math.max(cursor, finish);
    samples += interval.samples;
    expected += interval.expectedSamples;
  }
  if (cursor < end) gap(end);
  const range = `${at(intervals[0].fromUtc)} to ${at(new Date(Math.max(...intervals.map(i => Date.parse(i.toUtc)))).toISOString())} UTC`;
  const partial = performance.state === "partial";
  const counts = expected ? `${samples} of ${expected} expected samples` : "No resource samples";
  let detail = `${counts} across the ${intervals.length} saved ${intervals.length === 1 ? "interval" : "intervals"} (${range}).`;
  const gapsByMeasure = partial && measurementGaps(intervals, samples);
  if (gapsByMeasure) detail += ` ${gapsByMeasure}`;
  const minutesCovered = Math.floor(covered / 600) / 100;
  const summary = missing.length ? `Saved intervals cover ${minutesCovered || "less than 0.01"} of 6 minutes.` :
    partial ? "Some measurements are incomplete." : "All six minutes have saved measurements.";
  let footer = partial ? summary : "All six saved minutes included.";
  if (missing.length) {
    const gaps = `Measurements missing: ${missing.join(" and ")} UTC.`;
    if (missing.length <= 2) { footer = gaps; detail += " Other time in the requested window is not covered."; }
    else { footer = `${missing.length} gaps in the saved measurements.`; detail += ` ${gaps}`; }
  } else if (!recording) detail += " These were saved before performance recording was turned off.";
  if (performance.omittedIntervals) detail += ` ${performance.omittedIntervals} more intervals omitted.`;
  return { title: partial ? "Some measurements included" : "Measurements included", summary, detail, footer };
}

/** Gives the review page a readable explanation of the same bytes that will be saved. */
export function reviewProblemReport(text, recording) {
  const report = JSON.parse(text), event = report.problemRecords[0];
  const coverage = measurementCoverage(report.performance, recording);
  const events = report.problemRecords.map(item => {
    let { title } = problemDescription(item);
    if (item.kind === "board-freeze") title = item.outcome === "recovered" ?
      `Board window froze; recovered after ${seconds(item.durationMs)}` : "Board window stopped responding; duration unknown";
    if (item.kind === "startup-error" && steps[item.stage]) title = `Startup error: could not ${steps[item.stage]}`;
    const reason = [item.code === "EACCES" ? "access denied" : item.code, item.category?.replaceAll("-", " "),
      item.reason === "oom" ? "out of memory" : "", item.exitCode === undefined ? null : `exit code ${item.exitCode}`].filter(Boolean).join(", ");
    return `${title}${reason ? ` (${reason})` : ""}. ${at(item.observedAtUtc)} UTC.`;
  });
  const omitted = report.omittedProblemRecords ? ` ${report.omittedProblemRecords} more records omitted.` : "";
  return { heading: "Review troubleshooting report", incident: problemDescription(event).title,
    summary: ` at ${minutes(event.observedAtUtc)}.${report.incomplete ? " Some problem records are missing." : ""} ${coverage.summary}`,
    included: report.performance.intervals ? "Problem records and saved measurements." : "Problem records only.",
    info: `${date.format(new Date(event.observedAtUtc))}. Recorded with Control Tower ${report.app.version} during one launch.${omitted}`,
    events, coverage, footer: `${coverage.footer} Saved files do not expire.` };
}
