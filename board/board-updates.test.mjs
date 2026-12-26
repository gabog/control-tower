import test from "node:test";
import assert from "node:assert/strict";
import { boardUpdates, copyText, retryOutcome, stillWaitingText, timingText, shortTime, feedbackText, updateTiming } from "./board-updates.js";

const now = new Date(2026, 10, 25, 12, 55, 0).getTime(), min = 60000;
const defaults = { stillWaiting: 15000, reconcileEvery: 60000, fullReread: 600000, pullLifetime: 300000 };
const host = (name, over = {}) => ({ name, attemptAt: now - min, successAt: now - min, failure: "", cause: "", ...over });
function board(over = {}, pull = {}) {
  return { cards: [{ id: "a" }], desktopDbStatus: "ok", desktopDbDuplicates: 0, activityError: "", timing: defaults,
    sessionRead: { attemptAt: now - 20000, successAt: now - 20000, failure: "" },
    pullStatus: { outcome: "ok", pending: false, discovery: { attemptAt: now - min, successAt: now - min, failure: false, cause: "" },
      checkedAt: now - 2 * min, expiresAt: now + 3 * min, lifetime: 300000, hosts: [host("github.com")], ...pull },
    readyPulls: { items: [{ id: "p1", status: "ready" }], notices: [] }, ...over };
}
const live = { connected: true };
const view = (b, client = live) => boardUpdates(b, client, now);
const t = (at, sec = false) => shortTime(at, now, sec);

test("healthy board says Live with separate session and pull request success times", () => {
  const v = view(board());
  assert.equal(v.label, "Live"); assert.equal(v.severity, "normal"); assert.equal(v.dot, ""); assert.equal(v.dotText, "");
  assert.equal(v.intro, "The board is receiving updates.");
  assert.equal(v.sbadge, "Updating"); assert.equal(v.stext, "Session changes appear automatically after Copilot saves them.");
  assert.equal(v.stime, `Last successful session read: ${t(now - 20000, true)}.`);
  assert.equal(v.pbadge, "Checked");
  assert.equal(v.ptext, "Your pull request information was read successfully. This does not mean every pull request is ready to merge.");
  assert.equal(v.ptime, `Last successful pull request check: ${t(now - 2 * min)}.`);
  assert.match(v.sfull, /^Date and timezone: /); assert.equal(v.reason, ""); assert.equal(v.copyHidden, true);
  assert.equal(v.retryText, "Check again"); assert.equal(v.retryHidden, false); assert.equal(v.retryDisabled, false);
  assert.equal(v.aria, "Live. Sessions: Updating. Pull request checks: Checked. Open board update details.");
  assert.deepEqual(v.tip, { head: "The board is receiving updates.", session: "Sessions: updating.", pull: "Pull request checks: checked.", action: "Click for details and actions." });
  assert.equal(v.safety, "This retries reads using existing access. No sign-in window opens and no Copilot records are changed.");
  assert.equal(v.conditionHidden, true);
});

test("the board scan time is never used as a success time", () => {
  const v = view(board({ lastScanAt: now, sessionRead: { attemptAt: now, successAt: 0, failure: "" } }, { checkedAt: 0 }));
  assert.equal(v.stime, "No successful session read recorded."); assert.equal(v.ptime, "No successful check recorded."); assert.equal(v.sfull, "");
});

test("a failed linked pull request batch names its host without calling confirmed ready rows unknown", () => {
  const v = view(board({}, {outcome:"partial", hosts:[host("github.com",{failure:"list",cause:"denied",linkedOnly:true})]}));
  assert.equal(v.label,"Check updates");
  assert.match(v.ptext,/github\.com: could not check some linked pull requests\./);
  assert.doesNotMatch(v.ptext,/not marked ready/);
  assert.match(v.reason,/read all linked pull requests\. The recorded cause is that access was denied/);
  assert.match(v.impact,/Confirmed Ready to merge rows are unchanged/);
});

test("incomplete readiness details do not disqualify other pulls on the same host", () => {
  const pulls = board().readyPulls;
  pulls.items.push({ id:"p2", status:"unconfirmed" });
  const partial = host("github.com",{failure:"list",cause:"denied",partialReadiness:true});
  const v = view(board({readyPulls:pulls},{outcome:"partial",hosts:[partial]}));
  assert.equal(v.pbadge,"Partly checked");
  assert.equal(v.ptext,"github.com: could not confirm readiness for some pull requests. The incomplete read leaves only those pull requests unconfirmed.");
  assert.match(v.reason,/The recorded cause is that access was denied/);
  assert.equal(v.impact,"Some pull requests could not be checked. Others already confirmed ready stay ready. Local session updates still work.");
  const mixed = view(board({readyPulls:pulls},{outcome:"partial",hosts:[partial,host("example.ghe.com",{failure:"account"})]}));
  assert.match(mixed.ptext,/example\.ghe\.com: could not check\. Pull requests from the failed host are not marked ready\./);
  assert.match(mixed.ptext,/github\.com: could not confirm readiness for some pull requests\./);
  assert.equal(mixed.impact,"Local session updates still work. Readiness from the failed GitHub host is unknown.");
  const retry = view(board({readyPulls:pulls},{outcome:"partial",pending:true,hosts:[partial]}));
  assert.equal(retry.pbadge,"Checking");
  assert.equal(retry.impact,"Local session updates still work. Pull request readiness is being checked again.");
  assert.equal(retry.reason,v.reason,"a retry keeps the earlier reason until the read succeeds");
});

test("checking only linked pulls keeps Ready to merge confirmed, including when retrying", () => {
  const b = board({}, {pending:true,checkingLinked:true});
  for (const retrying of [false,true]) {
    const v = view(b,{...live,retrying});
    assert.equal(v.pbadge,"Checking");
    assert.match(v.ptext,/Confirmed Ready to merge rows are unchanged\./);
    assert.doesNotMatch(v.ptext,/do not confirm readiness/);
  }
});

test("times from another day show the date and the full time names the timezone", () => {
  const old = now - 3 * 24 * 60 * min;
  assert.notEqual(shortTime(old, now), new Date(old).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }));
  const v = view(board({ sessionRead: { attemptAt: old, successAt: old, failure: "" } }));
  assert.ok(v.sfull.startsWith("Date and timezone: ") && v.sfull.includes(new Date(old).getFullYear()));
});

test("starting and first failure never show sessions or success times", () => {
  for (const v of [view(null, {}), view({ ...board(), loading: true, pullStatus: null })]) {
    assert.equal(v.key, "starting"); assert.equal(v.label, "Reading"); assert.equal(v.busy, true); assert.equal(v.dot, "wait");
    assert.equal(v.sbadge, "Reading"); assert.equal(v.stext, "No first result yet."); assert.equal(v.boardText, "Reading sessions..."); assert.equal(v.stime, "No successful session read recorded."); assert.equal(v.pbadge, "Waiting");
    assert.equal(v.retryDisabled, true); assert.equal(v.retryText, "Checking...");
  }
  const f = view(null, { boardError: true });
  assert.equal(f.label, "Updates failed"); assert.equal(f.severity, "error"); assert.equal(f.dot, "bad"); assert.equal(f.dotText, "!");
  assert.equal(f.reason, "The initial board request failed before a usable response arrived.");
  assert.equal(f.impact, "There is no confirmed board yet."); assert.equal(f.stext, "There is no usable board to display yet."); assert.equal(f.recovery, "Select Check again.");
  assert.equal(f.conditionTitle, "Updates need attention"); assert.equal(f.boardText, "No usable board yet. Check again to retry.");
  assert.equal(f.ptime, "No successful check recorded."); assert.deepEqual(f.problems.map(p => p.source), ["board"]);
});

test("checking, waiting, empty and Copilot CLI only are normal states", () => {
  const c = view(board({}, { pending: true }));
  assert.equal(c.label, "Live"); assert.equal(c.intro, "Sessions are updating. Pull request checks are in progress."); assert.equal(c.pbadge, "Checking");
  assert.equal(c.ptext, "Current pull request status is not confirmed until this check finishes."); assert.equal(c.ptime, `Last successful check: ${t(now - 2 * min)}.`);
  assert.equal(c.busy, true); assert.equal(c.pullTone, "neutral");
  const w = view(board({}, { outcome: null, checkedAt: 0 }));
  assert.equal(w.pbadge, "Waiting"); assert.equal(w.ptext, "No pull request check has finished."); assert.equal(w.busy, false); assert.equal(w.label, "Live");
  const e = view(board({ cards: [], readyPulls: { items: [], notices: [] } }));
  assert.equal(e.intro, "The available records were read successfully."); assert.equal(e.stext, "No sessions match the current visibility settings.");
  assert.equal(e.ptext, "No open pull requests were found for the checked GitHub accounts. This is different from a failed check.");
  const o = view(board({ desktopDbStatus: "missing" }));
  assert.equal(o.intro, "Copilot CLI sessions are updating."); assert.equal(o.severity, "normal");
  assert.equal(o.stext, "No Copilot desktop database is expected on this computer. Available Copilot CLI sessions are monitored normally.");
  assert.equal(view(board({ desktopDbStatus: "disabled" })).severity, "normal");
  assert.equal(view({ ...board(), pullStatus: null }).pbadge, "Waiting");
});

test("one failed host is named and the other host stays checked", () => {
  const v = view(board({}, { outcome: "partial", hosts: [host("github.com"), host("x.ghe.com", { failure: "list", successAt: now - 7 * min })] }));
  assert.equal(v.label, "Check updates"); assert.equal(v.severity, "warning"); assert.equal(v.dot, "warn");
  assert.equal(v.intro, "Sessions are updating, but some pull request information is unavailable."); assert.equal(v.pbadge, "Partly checked");
  assert.equal(v.ptext, "github.com: checked successfully. x.ghe.com: could not check. Pull requests from the failed host are not marked ready.");
  assert.equal(v.ptime, `github.com: checked ${t(now - min)}. x.ghe.com: last succeeded ${t(now - 7 * min)}.`);
  assert.equal(v.reason, "x.ghe.com: Control Tower could not read all pull requests. The current error does not identify whether access or the connection caused the failure.");
  assert.equal(v.recovery, "Try Check again. If it keeps failing, check access to this host with the GitHub command line. Control Tower will not start sign-in.");
  assert.equal(v.impact, "Local session updates still work. Readiness from the failed GitHub host is unknown.");
  assert.equal(v.conditionTitle, "Some information is unavailable"); assert.equal(v.sbadge, "Updating"); assert.equal(v.copyHidden, false);
  assert.equal(v.pullTone, "warn");
});

test("a cause is named only when it was recorded", () => {
  const cases = { auth: "The recorded cause is an authentication failure.", denied: "The recorded cause is that access was denied.", timeout: "The recorded cause is that the command timed out." };
  for (const [cause, words] of Object.entries(cases)) {
    const v = view(board({}, { outcome: "failed", hosts: [host("github.com", { failure: "account", cause, successAt: 0 })] }));
    assert.equal(v.reason, `github.com: Control Tower could not read all pull requests. ${words}`);
    assert.equal(v.pbadge, "Not confirmed"); assert.equal(v.ptime, "github.com: no successful check recorded.");
    const d = view(board({}, { outcome: "discovery", discovery: { attemptAt: now, successAt: 0, failure: true, cause } }));
    assert.equal(d.reason, `The account-read command failed. ${words}`);
  }
  const two = view(board({}, { outcome: "failed", hosts: [host("a.ghe.com", { failure: "list" }), host("b.ghe.com", { failure: "list" })] }));
  assert.match(two.ptext, /from the failed hosts are not marked ready\.$/);
});

for (const [platform, mac, places, install] of [
  ["Windows", false, "gh.exe in the folders on its PATH, in %LOCALAPPDATA%\\Microsoft\\WindowsApps, in %ProgramFiles%\\GitHub CLI and in %ProgramFiles%\\Git\\cmd", "winget install --id GitHub.cli"],
  ["macOS", true, "gh in the folders on its PATH, in /opt/homebrew/bin and in /usr/local/bin", "brew install gh"]
]) {
  test(`${platform}: a missing command shows only public search places and requires a restart`, () => {
    const v = view(board({}, {outcome:"cli", hosts:[], checkedAt:0}), {mac});
    assert.equal(v.pbadge, "Unavailable");
    assert.equal(v.safety, "Resolve this limitation outside the panel. Control Tower will not install, sign in, change hosts or restart for you.");
    assert.equal(v.ptext, "Control Tower did not find the GitHub command line.");
    assert.equal(v.reason, `Control Tower looked for ${places}. A gh that works in a Copilot terminal can be the Copilot app's own copy, which Control Tower cannot use.`);
    assert.equal(v.recovery, `Install the GitHub command line from cli.github.com, or run ${install} in a terminal. Sign in there with gh auth login, then restart Control Tower. Check again cannot find a program installed after Control Tower started.`);
    assert.equal(v.ptime, "No successful check recorded.");
    assert.ok(v.retryHidden && v.restart);
    assert.ok(copyText(v).includes(places));
  });
  test(`${platform}: suggest reinstalling only when every failed host records a start failure`, () => {
    const start = host("github.com", {failure:"account", cause:"start"});
    const other = host("example.ghe.com", {failure:"account", cause:"start"});
    const reason = "github.com: Control Tower could not read all pull requests. The recorded cause is that the GitHub command line was found but could not start.";
    for (const second of [other, host("example.ghe.com")]) {
      const v = view(board({}, {outcome:second.failure?"failed":"partial",hosts:[start,second]}), {mac});
      assert.ok(v.reason.startsWith(reason));
      assert.equal(v.recovery, `Reinstall the GitHub command line from cli.github.com, or run ${install} in a terminal, then restart Control Tower.`);
      assert.equal(v.retryHidden, false);
    }
    const mixed = view(board({}, {outcome:"failed", hosts:[start,{...other,cause:"auth"}]}), {mac});
    assert.equal(mixed.reason, `${reason} example.ghe.com: Control Tower could not read all pull requests. The recorded cause is an authentication failure.`);
    assert.equal(mixed.impact, "Local session updates still work. Readiness from the failed GitHub hosts is unknown.");
    assert.equal(mixed.recovery, "Try Check again. If it keeps failing, check access to this host with the GitHub command line. Control Tower will not start sign-in.");
    assert.equal(mixed.retryHidden, false);
  });
}

test("GitHub configuration states use the approved words and hide retry when retrying cannot help", () => {
  const a = view(board({}, { outcome: "account", checkedAt: 0 }));
  assert.equal(a.intro, "Sessions are updating. Pull request information is unavailable."); assert.equal(a.pbadge, "Not checked");
  assert.equal(a.ptext, "No active signed-in GitHub account was found."); assert.equal(a.ptime, "No successful check recorded.");
  assert.equal(a.reason, "No active account was found for github.com or a supported GitHub Enterprise host."); assert.equal(a.retryHidden, false);
  const d = view(board({}, { outcome: "discovery", discovery: { attemptAt: now, successAt: 0, failure: true, cause: "" } }));
  assert.equal(d.pbadge, "Unknown"); assert.equal(d.ptext, "Control Tower could not read the saved GitHub accounts. This does not prove that you are signed out.");
  assert.equal(d.reason, "The account-read command failed. The current source does not preserve a more specific reason.");
  assert.equal(d.impact, "An account-read failure is not proof that you are signed out. Local sessions still update.");
  for (const [outcome, ptime, reason] of [
    ["unsupported", "No supported check recorded for this host.", "dev.azure.com is not a supported pull request provider for this feature."],
    ["untrusted", "No check was sent to this host.", "The configured host failed Control Tower's trusted-host validation."]]) {
    const v = view(board({}, { outcome, checkedAt: 0, hosts: [] }));
    assert.equal(v.ptime, ptime); assert.equal(v.reason, reason); assert.equal(v.restart, true); assert.equal(v.retryHidden, true);
    assert.equal(v.pbadge, "Unavailable");
    assert.equal(v.safety, "Resolve this limitation outside the panel. Control Tower will not install, sign in, change hosts or restart for you.");
  }
});

test("session, database and duplicate problems stay on the session row", () => {
  const s = view(board({ activityError: "Some local session records could not be read.", sessionRead: { attemptAt: now - 10000, successAt: now - 7 * min, failure: "x" } }));
  assert.equal(s.intro, "Some session information may be out of date."); assert.equal(s.sbadge, "Read incomplete");
  assert.equal(s.stime, `Last attempt: ${t(now - 10000, true)}. Last complete read: ${t(now - 7 * min, true)}.`); assert.equal(s.sessionTone, "warn");
  assert.equal(s.recovery, "Select Check again to reread the session records. A successful pull request check does not resolve this session-read failure.");
  assert.equal(s.pbadge, "Checked"); assert.equal(s.impact, "Pull request checks still work. Some session changes may be missing.");
  assert.equal(view(board({ activityError: "x", sessionRead: { attemptAt: now, successAt: 0, failure: "x" } })).stime, `Last attempt: ${t(now, true)}. No successful session read recorded.`);
  const d = view(board({ desktopDbStatus: "unavailable" }));
  assert.equal(d.intro, "Some information from the Copilot app may be out of date."); assert.equal(d.db, true);
  assert.equal(d.stime, `Last complete session read: ${t(now - 20000, true)}.`);
  assert.equal(d.reason, "Copilot app records are unavailable. About Control Tower contains the database-read reason.");
  const u = view(board({ desktopDbDuplicates: 2 }));
  assert.equal(u.intro, "Some Copilot app session records are ambiguous."); assert.equal(u.db, true); assert.equal(u.label, "Check updates");
  assert.equal(u.impact, "Only affected app records are ambiguous. Do not remove their cards or guess which record to open.");
});

test("an expired result uses the saved lifetime and never counts as checked", () => {
  const v = view(board({ timing: { ...defaults, pullLifetime: 120000 } }, { expiresAt: now - 1, lifetime: 120000 }));
  assert.equal(v.pbadge, "Expired"); assert.equal(v.intro, "Pull request information is too old to confirm readiness.");
  assert.equal(v.ptext, "The last successful result is older than its 2-minute lifetime. No affected pull request is marked ready until a new check succeeds.");
  assert.equal(v.ptime, `Last successful check: ${t(now - 2 * min)}. Time now: ${t(now)}.`);
  assert.match(view(board({}, { expiresAt: now - 1, lifetime: 90000 })).ptext, /90-second lifetime/);
});

test("pull requests with missing facts are counted without naming examples", () => {
  const one = view(board({ readyPulls: { items: [{ id: "a", status: "unconfirmed" }, { id: "b", status: "unconfirmed", pending: true }, { id: "c", status: "ready" }], notices: [] } }));
  assert.equal(one.intro, "GitHub was read, but one pull request has incomplete readiness information."); assert.equal(one.pbadge, "Incomplete");
  assert.equal(one.ptext, "Required check or merge information is unknown for one pull request. Other confirmed pull requests are unaffected.");
  assert.equal(one.reason, "The GitHub response does not contain every fact needed to establish that this pull request is ready.");
  const two = view(board({ readyPulls: { items: [{ id: "a", status: "unconfirmed" }, { id: "b", status: "unconfirmed" }], notices: [] } }));
  assert.equal(two.intro, "GitHub was read, but 2 pull requests have incomplete readiness information.");
  assert.equal(two.ptext, "Required check or merge information is unknown for 2 pull requests. Other confirmed pull requests are unaffected.");
  assert.equal(two.recovery, "Check again may retrieve more information. Keep these pull requests out of Ready to merge until readiness is confirmed.");
});

test("a lost connection and an unreadable update are errors that keep the last board", () => {
  const r = view(board(), { connected: false, disconnected: true });
  assert.equal(r.label, "Reconnecting"); assert.equal(r.severity, "error"); assert.equal(r.sbadge, "Not connected"); assert.equal(r.sessionTone, "neutral");
  assert.equal(r.stime, `Last successful session read: ${t(now - 20000, true)}.`); assert.equal(r.ptime, `Last successful check: ${t(now - 2 * min)}.`);
  assert.equal(r.reason, "The board's update connection is closed. This does not establish that the Copilot app or internet connection is down.");
  const i = view(board(), { connected: true, invalid: true, lastValidAt: now - 3 * min });
  assert.equal(i.label, "Updates failed"); assert.equal(i.sbadge, "Not confirmed"); assert.equal(i.sessionTone, "bad");
  assert.equal(i.stime, `Last valid board received: ${t(now - 3 * min, true)}.`);
  assert.equal(i.recovery, "Select Check again."); assert.equal(i.impact, "The last valid board stays visible. The unreadable update cannot confirm current status.");
});

test("session and GitHub failures together are one error that keeps both reasons", () => {
  const both = board({ activityError: "x", sessionRead: { attemptAt: now - 10000, successAt: now - 7 * min, failure: "x" } },
    { outcome: "discovery", discovery: { attemptAt: now, successAt: 0, failure: true, cause: "" } });
  const v = view(both);
  assert.equal(v.label, "Updates failed"); assert.equal(v.intro, "Session reads and GitHub checks both failed."); assert.equal(v.sbadge, "Read failed");
  assert.equal(v.stext, "Showing the last usable session records. Current changes may be missing."); assert.equal(v.pbadge, "Not confirmed");
  assert.equal(v.ptext, "GitHub account discovery failed. Current pull request readiness is unknown.");
  assert.equal(v.reason, "Session records: the read failed. GitHub accounts: the account-read command failed. These are separate failures; the underlying causes are not confirmed.");
  assert.equal(v.recovery, "Select Check again to retry both reads. If only one succeeds, the other problem remains visible.");
  assert.equal(v.impact, "Last known information is shown. Neither source can confirm that it is current.");
  assert.deepEqual(v.problems.map(p => p.source), ["session", "pull"]);
  const joined = view(board({ desktopDbStatus: "unavailable" }, { outcome: "partial", hosts: [host("github.com"), host("x.ghe.com", { failure: "list" })] }));
  assert.equal(joined.label, "Updates failed"); assert.equal(joined.sbadge, "Read incomplete"); assert.equal(joined.pbadge, "Partly checked");
  assert.match(joined.reason, /^Copilot app records are unavailable\..* x\.ghe\.com: Control Tower could not read all pull requests\./);
  const warnings = view(board({ desktopDbDuplicates: 1 }, { expiresAt: now - 1 }));
  assert.equal(warnings.label, "Check updates"); assert.equal(warnings.intro, "Some Copilot app session records are ambiguous."); assert.equal(warnings.pbadge, "Expired");
  const restart = view(board({ activityError: "x" }, { outcome: "cli", hosts: [] }));
  assert.equal(restart.retryHidden, false);
});

test("a background check keeps the earlier problem visible while it runs", () => {
  const v = view(board({}, { pending: true, outcome: "account" }));
  assert.equal(v.busy, true); assert.equal(v.pbadge, "Checking"); assert.equal(v.reason, "No active account was found for github.com or a supported GitHub Enterprise host.");
  assert.equal(v.ptext, "Checking current pull request status. Previous results do not confirm readiness. Any previous problem stays in Problem details until a new result arrives.");
});

test("Check again overlays: in progress, still waiting, request failure and recovery", () => {
  const failing = board({}, { outcome: "account" });
  const r = view(failing, { ...live, retrying: true });
  assert.equal(r.busy, true); assert.equal(r.retryDisabled, true); assert.equal(r.retryText, "Checking..."); assert.equal(r.pbadge, "Checking");
  assert.equal(r.reason, "No active account was found for github.com or a supported GitHub Enterprise host.");
  assert.equal(view(failing, { ...live, retrying: true, waiting: true }).retryText, "Still waiting...");
  const f = view(board(), { ...live, requestFailure: true });
  assert.equal(f.label, "Check updates"); assert.equal(f.intro, "The request to check again failed."); assert.equal(f.sbadge, "Last known");
  assert.equal(f.stext, "No fresh session result was confirmed. Session changes appear automatically after Copilot saves them.");
  assert.equal(f.pbadge, "Not confirmed"); assert.equal(f.ptext, "No fresh pull request result was confirmed.");
  assert.equal(f.reason, "The new read request failed before results were confirmed.");
  assert.equal(f.recovery, "Select Check again to retry. A failed request does not prove that the previous source results are current.");
  assert.equal(f.impact, "No fresh result was confirmed. Previous source problems remain unresolved.");
  assert.equal(view(board(), { disconnected: true, requestFailure: true }).label, "Reconnecting");
  const partly = view(failing, { ...live, recovered: ["session"] });
  assert.equal(partly.intro, "Sessions were read successfully. Pull request checks still need attention."); assert.equal(partly.label, "Check updates");
  assert.equal(partly.impact, "The remaining source problem is unchanged. Its actual reason is shown below.");
  assert.equal(view(board({ activityError: "x" }), { ...live, recovered: ["pull"] }).intro, "Pull request checks succeeded. Session records still need attention.");
  const fixed = view(board(), { ...live, recovered: ["session", "pull"] });
  assert.equal(fixed.intro, "Both sources have confirmed successful reads."); assert.equal(fixed.label, "Live"); assert.equal(fixed.impact, "");
});

test("a resolved problem stays readable until its details are closed", () => {
  const before = view(board({}, { outcome: "account" }));
  const v = view(board(), { ...live, resolvedProblem: before });
  assert.equal(v.problemShown, true); assert.equal(v.problemSummary, "Resolved problem details"); assert.equal(v.problemReason, before.reason);
  assert.equal(v.problemRecovery, "This problem has resolved. The original explanation stays here until you close it.");
  assert.equal(v.copyHidden, false);
  assert.equal(copyText(v), ["Control Tower board updates", "Sessions: Updating", "Pull request checks: Not checked", `Resolved: ${before.intro}`, before.reason, before.recovery].join("\n"));
  assert.equal(view(board({ desktopDbStatus: "unavailable" })).problemSummary, "Problem details");
  assert.equal(view(board(), { ...live, resolvedProblem: view(board({ desktopDbStatus: "unavailable" })) }).dbShown, true);
});

test("copied details hold only the summary, reason and recovery", () => {
  const b = board({ desktopDbStatus: "unavailable", desktopDbReason: "C:\\Users\\me\\db locked", cards: [{ id: "a", title: "secret work" }] });
  const text = copyText(view(b));
  assert.equal(text, ["Control Tower board updates", "Sessions: Read incomplete", "Pull request checks: Checked", "Some information from the Copilot app may be out of date.",
    "Copilot app records are unavailable. About Control Tower contains the database-read reason.",
    "Read the Copilot record explanation below, then select Check again after resolving the reported problem."].join("\n"));
  assert.doesNotMatch(text, /Users|secret|locked/);
});

test("How updates work and Still waiting use the saved timing", () => {
  assert.deepEqual(timingText(defaults), ["Session changes normally appear automatically after Copilot saves them.",
    "Control Tower checks for missed session changes every minute and rereads all session records every 10 minutes.",
    "Pull request results are kept for up to 5 minutes before another check. Check again requests a full session read and new pull request checks.",
    "Change these times in Board menu > Session timing > Advanced. The panel shows your saved values. A successful read does not prove that Copilot has saved every recent change."]);
  assert.match(timingText({ ...defaults, reconcileEvery: 30000, fullReread: 120000, pullLifetime: 60000 })[1], /every 30 seconds and rereads all session records every 2 minutes\./);
  assert.match(timingText({ ...defaults, pullLifetime: 60000 })[2], /up to 1 minute before/);
  assert.equal(stillWaitingText(15000), "Still waiting after 15 seconds. The request has not failed and will not be sent twice.");
  assert.equal(stillWaitingText(1000), "Still waiting after 1 second. The request has not failed and will not be sent twice.");
  assert.deepEqual(view(board({ timing: undefined })).timing, timingText(defaults));
  assert.equal(updateTiming(null).stillWaiting, 15000);
  assert.deepEqual(updateTiming(board({ timing: { stillWaiting: 4000 } })), { ...defaults, stillWaiting: 4000 });
});

test("Check again results report each source on its own", () => {
  const both = board({ activityError: "x" }, { outcome: "discovery", discovery: { failure: true, cause: "" } });
  const ok = view(board()), before = view(both);
  assert.deepEqual(retryOutcome(before, ok), { feedback: feedbackText.success, recovered: ["session", "pull"] });
  assert.deepEqual(retryOutcome(before, ok, true), { feedback: feedbackText.late, recovered: ["session", "pull"] });
  assert.deepEqual(retryOutcome(before, view(board({}, { outcome: "discovery", discovery: { failure: true, cause: "" } }))), { feedback: feedbackText.sessionsOnly, recovered: ["session"] });
  assert.deepEqual(retryOutcome(before, view(board({ activityError: "x" }))), { feedback: feedbackText.pullsOnly, recovered: ["pull"] });
  assert.deepEqual(retryOutcome(before, view(both)), { feedback: feedbackText.same, recovered: [] });
  const otherProblem = view(board({ activityError: "x" }));
  assert.deepEqual(retryOutcome(view(board()), otherProblem), { feedback: "", recovered: [] });
  assert.deepEqual(retryOutcome(ok, view(both)), { feedback: "", recovered: [] });
  assert.deepEqual(retryOutcome(ok, ok), { feedback: feedbackText.success, recovered: [] });
  assert.deepEqual(retryOutcome(before, view(board(), { disconnected: true })), { feedback: feedbackText.boardPending, recovered: [] });
  assert.equal(feedbackText.success, "Session reads and pull request checks both succeeded.");
  assert.equal(feedbackText.same, "The same source problems remain. No recovery was assumed.");
});
