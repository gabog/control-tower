// Builds everything the Live indicator, its hover summary and its panel show, from the board, the update connection
// and the Check again request. Pure so every approved state can be tested without a window.
import { commandSearch } from "./command-search.js";

const timingDefaults = { stillWaiting: 15000, reconcileEvery: 60000, fullReread: 600000, pullLifetime: 300000 };
const boardKeys = new Set(["starting", "firstfail", "reconnect", "invalid"]), problemBoard = new Set(["firstfail", "reconnect", "invalid"]);
const sessionFailures = new Set(["session", "database"]), pullFailures = new Set(["partial", "failed", "account", "discovery", "cli"]);
const restartKeys = new Set(["cli", "unsupported", "untrusted"]), pullOutcomes = new Set(["partial", "failed", "account", "discovery", "cli", "unsupported", "untrusted"]);
const neutral = new Set(["Reading", "Waiting", "Checking", "Not connected", "Last known"]);
const pullWarn = new Set(["Unknown", "Unavailable", "Partly checked", "Not confirmed", "Not checked", "Expired", "Incomplete"]);
const causes = { auth: "The recorded cause is an authentication failure.", denied: "The recorded cause is that access was denied.", timeout: "The recorded cause is that the command timed out.",
  start: "The recorded cause is that the GitHub command line was found but could not start." };
const resolvedRecovery = "This problem has resolved. The original explanation stays here until you close it.";
const partialReadinessImpact = "Some pull requests could not be checked. Others already confirmed ready stay ready. Local session updates still work.";

const impacts = {
  partial: "Local session updates still work. Readiness from the failed GitHub host is unknown.",
  account: "Local session monitoring still works. Ready to merge cannot be confirmed from GitHub.",
  discovery: "An account-read failure is not proof that you are signed out. Local sessions still update.",
  cli: "Local sessions still update. Pull request checking needs a working GitHub command line.",
  session: "Pull request checks still work. Some session changes may be missing.",
  database: "Session files still update. Copilot app membership and some details cannot be confirmed.",
  duplicates: "Only affected app records are ambiguous. Do not remove their cards or guess which record to open.",
  stale: "Old pull request facts cannot confirm readiness. Session updates still work.",
  unknownPull: "Only the pull request with missing facts is unconfirmed. A successful GitHub read is not proof it is ready.",
  unsupported: "Session updates still work. This provider is not supported by pull request checking.",
  untrusted: "No request is sent to the blocked host. Session updates still work.",
  both: "Last known information is shown. Neither source can confirm that it is current.",
  reconnect: "The displayed board may be old. New activity and merge readiness cannot be confirmed.",
  firstfail: "There is no confirmed board yet.",
  invalid: "The last valid board stays visible. The unreadable update cannot confirm current status."
};
impacts.failed = impacts.partial;

export const feedbackText = {
  start: "Rereading sessions and checking pull requests. Previous errors remain visible.",
  requestFailed: "The request failed. No fresh result was confirmed. You can try again.",
  boardPending: "The read finished, but a fresh valid board has not arrived. The error stays visible.",
  success: "Session reads and pull request checks both succeeded.",
  late: "A late successful read and a fresh valid board arrived. Both source failures cleared without a second request.",
  sessionsOnly: "The session read succeeded. The GitHub outcome and its recorded reason are unchanged.",
  pullsOnly: "The GitHub read succeeded. The session outcome and its recorded reason are unchanged.",
  same: "The same source problems remain. No recovery was assumed.",
  copied: "Problem details copied. No session content, local paths or account identity included.",
  copyFailed: "Could not copy. Select the safe problem details shown below and copy them manually.",
  manualCopy: "Copying was blocked. Select this text and copy it manually:"
};

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
// Whole minutes read as minutes; anything shorter or uneven reads as seconds so the panel never rounds a saved value.
function span(ms) {
  const seconds = Math.round(ms / 1000);
  return seconds % 60 === 0 ? plural(seconds / 60, "minute") : plural(seconds, "second");
}
const every = ms => { const words = span(ms); return words.startsWith("1 ") ? `every ${words.slice(2)}` : `every ${words}`; };
const settings = timing => ({ ...timingDefaults, ...(timing || {}) });
/** The saved session timing the board carries, with the defaults for any value not yet saved. */
export const updateTiming = board => settings(board?.timing);

export function shortTime(at, now = Date.now(), seconds = false) {
  const date = new Date(at), options = { hour: "numeric", minute: "2-digit", ...(seconds ? { second: "2-digit" } : {}) };
  if (date.toDateString() === new Date(now).toDateString()) return date.toLocaleTimeString(undefined, options);
  return date.toLocaleString(undefined, { month: "short", day: "numeric", ...options });
}
const fullTime = at => at ? `Date and timezone: ${new Date(at).toLocaleString(undefined, { dateStyle: "full", timeStyle: "long" })}` : "";

export function stillWaitingText(ms) {
  return `Still waiting after ${plural(Math.round(ms / 1000), "second")}. The request has not failed and will not be sent twice.`;
}

export function timingText(timing) {
  const t = settings(timing);
  return ["Session changes normally appear automatically after Copilot saves them.",
    `Control Tower checks for missed session changes ${every(t.reconcileEvery)} and rereads all session records ${every(t.fullReread)}.`,
    `Pull request results are kept for up to ${span(t.pullLifetime)} before another check. Check again requests a full session read and new pull request checks.`,
    "Change these times in Board menu > Session timing > Advanced. The panel shows your saved values. A successful read does not prove that Copilot has saved every recent change."];
}

function sessionKeyOf(b) {
  if (b.activityError || b.sessionRead?.failure) return "session";
  if (b.desktopDbStatus === "unavailable") return "database";
  return b.desktopDbDuplicates > 0 ? "duplicates" : "";
}
const unknownCount = b => (b.readyPulls?.items || []).filter(i => i.status === "unconfirmed" && !i.pending && !i.stale).length;
// The pull request state: a problem outcome keeps its case even while a background check runs, so its reason stays visible.
function pullKeyOf(b, now) {
  const ps = b.pullStatus;
  if (!ps) return { key: "waiting" };
  if (pullOutcomes.has(ps.outcome)) return { key: ps.outcome, background: !!ps.pending };
  if (ps.pending) return { key: "checking" };
  if (ps.outcome !== "ok") return { key: "waiting" };
  if (ps.checkedAt && ps.expiresAt && ps.expiresAt <= now) return { key: "stale" };
  return { key: unknownCount(b) ? "unknownPull" : "" };
}

function hostRows(ps, tm) {
  const hosts = ps.hosts || [], failed = hosts.filter(h => h.failure);
  const linked = failed.some(h => h.linkedOnly), partial = failed.some(h => h.partialReadiness);
  const own = failed.filter(h => !h.linkedOnly && !h.partialReadiness);
  const text = hosts.map(h => `${h.name}: ${h.linkedOnly ? "could not check some linked pull requests." :
    h.partialReadiness ? "could not confirm readiness for some pull requests." : h.failure ? "could not check." : "checked successfully."}`);
  if (own.length) text.push(`Pull requests from the failed host${own.length > 1 ? "s" : ""} are not marked ready.`);
  if (partial) text.push("The incomplete read leaves only those pull requests unconfirmed.");
  if (linked) text.push("Linked pull requests that could not be checked are not confirmed.");
  const time = hosts.map(h => h.linkedOnly ? `${h.name}: your pull requests checked ${tm(h.successAt)}.` :
    !h.failure ? `${h.name}: checked ${tm(h.successAt)}.` : h.successAt ? `${h.name}: last succeeded ${tm(h.successAt)}.` : `${h.name}: no successful check recorded.`).join(" ");
  const reason = failed.map(h => `${h.name}: Control Tower could not read all ${h.linkedOnly ? "linked " : ""}pull requests. ${causes[h.cause] || "The current error does not identify whether access or the connection caused the failure."}`).join(" ");
  const impact = partial && !own.length ? partialReadinessImpact :
    linked && !own.length ? "Local session updates still work. Confirmed Ready to merge rows are unchanged." :
    own.length > 1 ? "Local session updates still work. Readiness from the failed GitHub hosts is unknown." : impacts.partial;
  return { text: text.join(" "), time, reason, impact, cannotStart: failed.length > 0 && failed.every(h => h.cause === "start") };
}

function missingCommand(mac) {
  const { file, folders } = commandSearch("gh", !mac);
  const places = folders.map(({ variable, path }) => !path ? `in the folders on its ${variable}` : variable ? `in %${variable}%\\${path}` : `in ${path}`);
  return `Control Tower looked for ${file} ${places.slice(0, -1).join(", ")} and ${places.at(-1)}. A gh that works in a Copilot terminal can be the Copilot app's own copy, which Control Tower cannot use.`;
}

function sessionRow(key, b, client, tm) {
  const sr = b?.sessionRead || {}, done = sr.successAt ? `Last successful session read: ${tm(sr.successAt, true)}.` : "No successful session read recorded.";
  const attempt = `${sr.attemptAt ? `Last attempt: ${tm(sr.attemptAt, true)}. ` : ""}${sr.successAt ? `Last complete read: ${tm(sr.successAt, true)}.` : "No successful session read recorded."}`;
  const row = { sbadge: "Updating", stext: "Session changes appear automatically after Copilot saves them.", stime: done, sfullAt: sr.successAt || 0 };
  const cliOnly = b && b.desktopDbStatus === "missing";
  if (cliOnly) row.stext = "No Copilot desktop database is expected on this computer. Available Copilot CLI sessions are monitored normally.";
  if (b && !b.loading && !(b.cards || []).length) row.stext = "No sessions match the current visibility settings.";
  switch (key) {
    case "starting": return { sbadge: "Reading", stext: "No first result yet.", stime: "No successful session read recorded.", sfullAt: 0 };
    case "firstfail": return { sbadge: "Read failed", stext: "There is no usable board to display yet.", stime: "No successful session read recorded.", sfullAt: 0 };
    case "reconnect": return { ...row, sbadge: "Not connected", stext: "Showing the last information received. Session updates cannot be confirmed." };
    case "invalid": return { sbadge: "Not confirmed", stext: "Showing the last valid board. The new response was not applied.", stime: client.lastValidAt ? `Last valid board received: ${tm(client.lastValidAt, true)}.` : "No valid board received.", sfullAt: client.lastValidAt || 0 };
    case "session": return { ...row, sbadge: "Read incomplete", stext: "Some local session records could not be read. Other session updates can still arrive.", stime: attempt };
    case "database": return { ...row, sbadge: "Read incomplete", stext: "Control Tower cannot read the Copilot app's session list. Available session files can still be read; app membership cannot be confirmed.", stime: sr.successAt ? `Last complete session read: ${tm(sr.successAt, true)}.` : "No successful session read recorded." };
    case "duplicates": return { ...row, sbadge: "Read incomplete", stext: "The Copilot app lists duplicate records for some sessions. Affected sessions remain visible, but Control Tower cannot safely choose one to open." };
    case "bothSession": return { ...row, sbadge: "Read failed", stext: "Showing the last usable session records. Current changes may be missing.", stime: attempt };
    default: return row;
  }
}

function pullRow(key, b, now, tm, unknown, lifetime) {
  const ps = b?.pullStatus || {}, at = ps.checkedAt || 0;
  const last = at ? `Last successful check: ${tm(at)}.` : "No successful check recorded.";
  const none = { ptime: "No successful check recorded.", pfullAt: 0 };
  const row = { pbadge: "Checked", ptext: "Your pull request information was read successfully. This does not mean every pull request is ready to merge.", ptime: at ? `Last successful pull request check: ${tm(at)}.` : "No successful check recorded.", pfullAt: at };
  if (b && !b.loading && !(b.readyPulls?.items || []).length) row.ptext = "No open pull requests were found for the checked GitHub accounts. This is different from a failed check.";
  const hosts = () => hostRows(ps, tm);
  switch (key) {
    case "waiting": case "starting": return { pbadge: "Waiting", ptext: "No pull request check has finished.", ...none };
    case "firstfail": return { pbadge: "Not confirmed", ptext: "No pull request result can be confirmed.", ...none };
    case "reconnect": return { pbadge: "Not confirmed", ptext: "The last pull request results may be out of date. No unconfirmed result counts as ready to merge.", ptime: last, pfullAt: at };
    case "invalid": return { pbadge: "Not confirmed", ptext: "Readiness cannot be confirmed from an unreadable board response.", ptime: last, pfullAt: at };
    case "checking": return { pbadge: "Checking", ptext: ps.checkingLinked ? "Checking linked pull requests. Confirmed Ready to merge rows are unchanged." :
      "Current pull request status is not confirmed until this check finishes.", ptime: last, pfullAt: at };
    case "partial": case "failed": { const h = hosts(); return { pbadge: key === "partial" ? "Partly checked" : "Not confirmed", ptext: h.text, ptime: h.time, pfullAt: at }; }
    case "account": return { pbadge: "Not checked", ptext: "No active signed-in GitHub account was found.", ...none };
    case "discovery": return { pbadge: "Unknown", ptext: "Control Tower could not read the saved GitHub accounts. This does not prove that you are signed out.", ptime: last, pfullAt: at };
    case "bothPull": return { pbadge: "Not confirmed", ptext: "GitHub account discovery failed. Current pull request readiness is unknown.", ptime: last, pfullAt: at };
    case "cli": return { pbadge: "Unavailable", ptext: "Control Tower did not find the GitHub command line.", ...none };
    case "unsupported": return { pbadge: "Unavailable", ptext: "Control Tower does not check Azure DevOps pull requests.", ptime: "No supported check recorded for this host.", pfullAt: 0 };
    case "untrusted": return { pbadge: "Unavailable", ptext: "Control Tower will not send GitHub requests to a host that has not been explicitly permitted.", ptime: "No check was sent to this host.", pfullAt: 0 };
    case "stale": return { pbadge: "Expired", ptext: `The last successful result is older than its ${span(ps.lifetime || lifetime)} lifetime. No affected pull request is marked ready until a new check succeeds.`.replace(/(\d+) (minute|second)s? lifetime/, "$1-$2 lifetime"), ptime: `${last.slice(0, -1)}. Time now: ${tm(now)}.`, pfullAt: at };
    case "unknownPull": return { ...row, pbadge: "Incomplete", ptext: `Required check or merge information is unknown for ${unknown === 1 ? "one pull request" : `${unknown} pull requests`}. Other confirmed pull requests are unaffected.` };
    default: return row;
  }
}

// Label, intro, reason and recovery for one source's problem; empty for a source with nothing to report.
function problemOf(key, b, unknown, mac) {
  const ps = b?.pullStatus || {}, d = ps.discovery || {};
  const install = mac ? "brew install gh" : "winget install --id GitHub.cli";
  const p = (label, intro, reason, recovery, extra = {}) => ({ label, intro, reason, recovery, ...extra });
  switch (key) {
    case "firstfail": return p("Updates failed", "Control Tower could not load the first board.", "The initial board request failed before a usable response arrived.", "Select Check again.");
    case "reconnect": return p("Reconnecting", "The board lost its connection to Control Tower.", "The board's update connection is closed. This does not establish that the Copilot app or internet connection is down.", "Control Tower is trying to reconnect automatically. Select Check again to request a new read. If it still cannot connect, close and reopen the Control Tower window.");
    case "invalid": return p("Updates failed", "The latest board update could not be read.", "Control Tower received a response that was not a valid board update.", "Select Check again.");
    case "session": return p("Check updates", "Some session information may be out of date.", "Some local session records could not be read. The current source does not identify the affected records here.", "Select Check again to reread the session records. A successful pull request check does not resolve this session-read failure.");
    case "database": return p("Check updates", "Some information from the Copilot app may be out of date.", "Copilot app records are unavailable. About Control Tower contains the database-read reason.", "Read the Copilot record explanation below, then select Check again after resolving the reported problem.", { db: true });
    case "duplicates": return p("Check updates", "Some Copilot app session records are ambiguous.", "The app's records contain duplicate session entries. The exact affected sessions and database version are available in About Control Tower.", "Open the affected session from the Copilot app. Check again rereads the records; it does not delete or repair them.", { db: true });
    case "partial": case "failed": {
      const hosts = hostRows(ps, () => "");
      const recovery = hosts.cannotStart ? `Reinstall the GitHub command line from cli.github.com, or run ${install} in a terminal, then restart Control Tower.`
        : "Try Check again. If it keeps failing, check access to this host with the GitHub command line. Control Tower will not start sign-in.";
      return p("Check updates", "Sessions are updating, but some pull request information is unavailable.", hosts.reason, recovery,
        { impact: hosts.impact });
    }
    case "account": return p("Check updates", "Sessions are updating. Pull request information is unavailable.", "No active account was found for github.com or a supported GitHub Enterprise host.", "If you want pull request checks, set up the GitHub command line account outside Control Tower, then select Check again. Local session monitoring still works.");
    case "discovery": return p("Check updates", "Sessions are updating. GitHub account discovery failed.", `The account-read command failed. ${causes[d.cause] || "The current source does not preserve a more specific reason."}`, "Select Check again. If it repeats, check the GitHub command line accounts outside Control Tower. Do not start a sign-in just because this read failed.");
    case "cli": return p("Check updates", "Sessions are updating. Pull request checks are unavailable.", missingCommand(mac),
      `Install the GitHub command line from cli.github.com, or run ${install} in a terminal. Sign in there with gh auth login, then restart Control Tower. Check again cannot find a program installed after Control Tower started.`, { restart: true });
    case "unsupported": return p("Check updates", "Sessions are updating. This pull request host is not supported.", "dev.azure.com is not a supported pull request provider for this feature.", "Check those pull requests in Azure DevOps. Retrying cannot add support for another provider.", { restart: true });
    case "untrusted": return p("Check updates", "Sessions are updating. The configured GitHub host is not permitted.", "The configured host failed Control Tower's trusted-host validation.", "Review the configured host outside this panel, then restart Control Tower. The panel cannot approve a host or send credentials to it.", { restart: true });
    case "stale": return p("Check updates", "Pull request information is too old to confirm readiness.", "The pull request result expired without a new successful result.", "A new check is requested automatically when expired information is read. Check again also requests a new read. If one is already in progress, the button is disabled.");
    case "unknownPull": {
      const one = unknown === 1;
      return p("Check updates", `GitHub was read, but ${one ? "one pull request has" : `${unknown} pull requests have`} incomplete readiness information.`,
        "The GitHub response does not contain every fact needed to establish that this pull request is ready.",
        `Check again may retrieve more information. Keep ${one ? "this pull request" : "these pull requests"} out of Ready to merge until readiness is confirmed.`);
    }
    default: return null;
  }
}

/**
 * Builds the view of the board-updates control from the latest board, the client connection state and the
 * Check again request state. Success times come only from each source's own record, never from the board scan time.
 */
export function boardUpdates(board, client = {}, now = Date.now()) {
  const tm = (at, sec) => shortTime(at, now, sec), b = board || null, timing = settings(b?.timing);
  const unknown = b ? unknownCount(b) : 0;
  let boardKey = "";
  if (!b || b.loading) boardKey = client.boardError ? "firstfail" : "starting";
  else if (client.disconnected) boardKey = "reconnect";
  else if (client.invalid) boardKey = "invalid";
  const recovered = new Set(client.recovered || []);
  const sKey = boardKey ? "" : sessionKeyOf(b), pull = boardKey ? { key: "" } : pullKeyOf(b, now), pKey = pull.key;
  const sProblem = sessionKeyOf(b || {}) && !recovered.has("session") ? problemOf(sKey, b) : null;
  const pProblem = !recovered.has("pull") ? problemOf(pKey, b, unknown, client.mac) : null;
  const exactBoth = sKey === "session" && pKey === "discovery" && !b.pullStatus?.discovery?.cause && !recovered.size;

  let v, problems = [];
  if (boardKey) {
    v = { key: boardKey, ...(problemOf(boardKey, b) || { label: "Reading", intro: "Reading the available session records.", reason: "", recovery: "" }),
      ...sessionRow(boardKey, b, client, tm), ...pullRow(boardKey === "starting" ? "starting" : boardKey, b, now, tm, unknown, timing.pullLifetime) };
    if (boardKey === "starting") v.busy = true;
    if (problemBoard.has(boardKey)) problems = [{ source: "board", reason: v.reason, recovery: v.recovery }];
    v.impact = impacts[boardKey] || "";
  } else {
    const sRow = sessionRow(exactBoth ? "bothSession" : sKey || "", b, client, tm);
    const pRow = pullRow(exactBoth ? "bothPull" : pKey, b, now, tm, unknown, timing.pullLifetime);
    if (sProblem) problems.push({ source: "session", reason: sProblem.reason, recovery: sProblem.recovery, db: sProblem.db });
    if (pProblem) problems.push({ source: "pull", reason: pProblem.reason, recovery: pProblem.recovery, restart: pProblem.restart });
    const combined = sessionFailures.has(sKey) && pullFailures.has(pKey);
    v = { key: exactBoth ? "both" : combined ? "combined" : sKey || pKey || "healthy", ...sRow, ...pRow, label: "Live", intro: "The board is receiving updates.", impact: "" };
    if (exactBoth) {
      Object.assign(v, { label: "Updates failed", intro: "Session reads and GitHub checks both failed.", impact: impacts.both,
        reason: "Session records: the read failed. GitHub accounts: the account-read command failed. These are separate failures; the underlying causes are not confirmed.",
        recovery: "Select Check again to retry both reads. If only one succeeds, the other problem remains visible." });
      problems = [{ source: "session", reason: "Session records: the read failed.", recovery: "Check again rereads session records." },
        { source: "pull", reason: "GitHub accounts: the account-read command failed. The underlying cause is not confirmed.", recovery: "Check again retries account discovery using existing access." }];
    } else if (problems.length) {
      const first = sProblem || pProblem;
      Object.assign(v, { label: combined ? "Updates failed" : "Check updates", intro: combined ? "Session reads and GitHub checks both failed." : first.intro,
        impact: combined ? impacts.both : first.impact || impacts[sProblem ? sKey : pKey] || "" });
    } else if (pKey === "checking") v.intro = "Sessions are updating. Pull request checks are in progress.";
    else if (!(b.cards || []).length && !(b.readyPulls?.items || []).length) v.intro = "The available records were read successfully.";
    else if (b.desktopDbStatus === "missing") v.intro = "Copilot CLI sessions are updating.";
    if (!exactBoth) { v.reason = problems.map(p => p.reason).join(" "); v.recovery = problems.map(p => p.recovery).join(" "); }
    v.db = problems.some(p => p.db);
    v.restart = !!pProblem?.restart;
    if (pKey === "checking") v.busy = true;
    if (recovered.size) {
      if (recovered.has("session")) Object.assign(v, sessionRow("", b, client, tm), { db: false });
      if (recovered.has("pull")) Object.assign(v, pullRow("", b, now, tm, unknown, timing.pullLifetime), { restart: false });
      const left = problems.filter(p => !recovered.has(p.source));
      problems = left;
      v.reason = left.map(p => p.reason).join(" "); v.recovery = left.map(p => p.recovery).join(" ");
      v.label = left.length ? "Check updates" : "Live";
      v.intro = left.length ? (recovered.has("session") ? "Sessions were read successfully. Pull request checks still need attention." : "Pull request checks succeeded. Session records still need attention.") : "Both sources have confirmed successful reads.";
      v.impact = left.length ? "The remaining source problem is unchanged. Its actual reason is shown below." : "";
    }
    if (pull.background) client = { ...client, retrying: true, background: true };
  }
  const severityOf = label => label === "Updates failed" || label === "Reconnecting" ? "error" : label === "Check updates" ? "warning" : "normal";
  v.severity = severityOf(v.label);
  if (client.requestFailure) {
    if (v.severity !== "error") v.label = "Check updates";
    v.severity = severityOf(v.label);
    Object.assign(v, { intro: "The request to check again failed.", impact: "No fresh result was confirmed. Previous source problems remain unresolved.",
      reason: [v.reason, "The new read request failed before results were confirmed."].filter(Boolean).join(" "),
      recovery: "Select Check again to retry. A failed request does not prove that the previous source results are current.",
      sbadge: v.sbadge === "Updating" ? "Last known" : v.sbadge, stext: `No fresh session result was confirmed. ${v.stext}`,
      pbadge: "Not confirmed", ptext: "No fresh pull request result was confirmed." });
  }
  if (client.retrying) {
    const linked = b?.pullStatus?.checkingLinked;
    Object.assign(v, { busy: true, pbadge: "Checking", ptext: linked
      ? "Checking linked pull requests. Confirmed Ready to merge rows are unchanged. Any previous problem stays in Problem details until a new result arrives."
      : "Checking current pull request status. Previous results do not confirm readiness. Any previous problem stays in Problem details until a new result arrives." });
    if (!linked && v.impact === partialReadinessImpact) v.impact = "Local session updates still work. Pull request readiness is being checked again.";
  }
  v.busy = !!v.busy;
  v.dot = v.severity === "error" ? "bad" : v.severity === "warning" ? "warn" : v.busy ? "wait" : "";
  v.dotText = v.severity === "normal" ? "" : "!";
  v.sessionTone = ["Read failed", "Not confirmed"].includes(v.sbadge) ? "bad" : v.sbadge === "Read incomplete" ? "warn" : neutral.has(v.sbadge) ? "neutral" : "";
  v.pullTone = pullWarn.has(v.pbadge) ? "warn" : neutral.has(v.pbadge) ? "neutral" : "";
  v.sfull = fullTime(v.sfullAt); v.pfull = fullTime(v.pfullAt);
  v.conditionHidden = v.severity === "normal"; v.conditionTitle = v.severity === "error" ? "Updates need attention" : "Some information is unavailable";
  v.problems = problems;
  // Retry stays available while any problem can still be fixed by reading again.
  v.restart = !!v.restart; v.retryHidden = v.restart && !problems.some(p => p.source !== "pull" || !p.restart);
  v.retryDisabled = v.busy; v.retryText = client.waiting ? "Still waiting..." : v.busy ? "Checking..." : "Check again";
  v.aria = `${v.label}. Sessions: ${v.sbadge}. Pull request checks: ${v.pbadge}. Open board update details.`;
  v.tip = { head: v.intro, session: `Sessions: ${v.sbadge.toLowerCase()}.`, pull: `Pull request checks: ${v.pbadge.toLowerCase()}.`, action: "Click for details and actions." };
  v.safety = v.restart ? "Resolve this limitation outside the panel. Control Tower will not install, sign in, change hosts or restart for you." : "This retries reads using existing access. No sign-in window opens and no Copilot records are changed.";
  v.boardText = v.key === "starting" ? "Reading sessions..." : v.key === "firstfail" ? "No usable board yet. Check again to retry."
    : b && !boardKey && !(b.cards || []).length && !(b.readyPulls?.items || []).length ? "No sessions match the current visibility settings. No open pull requests were found." : "";
  v.timing = timingText(timing);
  const resolved = !v.reason && client.resolvedProblem?.reason ? client.resolvedProblem : null;
  v.resolved = resolved;
  v.problemShown = !!(v.reason || resolved); v.problemSummary = v.reason ? "Problem details" : "Resolved problem details";
  v.problemReason = v.reason || resolved?.reason || ""; v.problemRecovery = v.reason ? v.recovery : resolved ? resolvedRecovery : "";
  v.dbShown = !!(v.db || resolved?.db); v.copyHidden = !v.problemShown;
  return v;
}

/** The safe text Copy problem details writes: the status summary, reason and recovery only. */
export function copyText(view) {
  const source = !view.reason && view.resolved ? { ...view.resolved, intro: `Resolved: ${view.resolved.intro}` } : view;
  return ["Control Tower board updates", `Sessions: ${source.sbadge}`, `Pull request checks: ${source.pbadge}`, source.intro, source.reason, source.recovery].filter(Boolean).join("\n");
}

/**
 * Compares the view before Check again with the view built from the board it returned, and reports which
 * sources recovered. A source counts as recovered only when it had a problem before and has none now.
 */
export function retryOutcome(before, after, late = false) {
  if (after.problems.some(p => p.source === "board") || after.key === "reconnect" || after.key === "invalid") return { feedback: feedbackText.boardPending, recovered: [] };
  const had = new Set(before.problems.map(p => p.source).filter(s => s !== "board")), has = new Set(after.problems.map(p => p.source));
  const recovered = ["session", "pull"].filter(s => had.has(s) && !has.has(s));
  if (!has.size) return { feedback: late ? feedbackText.late : feedbackText.success, recovered };
  if (!recovered.length) return { feedback: had.size ? feedbackText.same : "", recovered };
  return { feedback: recovered[0] === "session" ? feedbackText.sessionsOnly : feedbackText.pullsOnly, recovered };
}
