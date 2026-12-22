import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { applyPullState, buildCard, decide, existingDirectory, lanes, localPath, settle } from "./cards.mjs";
import { addRelationships, sortedLocations } from "./relationships.mjs";

test("an extended local path finds the same folder as its plain form, while network and device paths stay rejected", { skip: process.platform !== "win32" }, async () => {
    const dir = await mkdtemp(join(tmpdir(), "ct path "));
    try {
        const plain = await existingDirectory(dir);
        assert.ok(plain);
        assert.equal(await existingDirectory(`\\\\?\\${dir}`), plain);
        for (const rejected of ["\\\\?\\UNC\\server\\share", "\\\\.\\C:\\", "\\\\server\\share", "\\\\?\\relative", "\\\\?\\C:\\a\x01b", "relative\\folder"]) {
            assert.equal(await existingDirectory(rejected), "", rejected);
            assert.equal(localPath(rejected), false, rejected);
        }
        assert.equal(await existingDirectory(`\\\\?\\${join(dir, "missing")}`), "");
    } finally { await rm(dir, { recursive: true, force: true }); }
});

test("both forms of one folder give a disk-only session the same Location", { skip: process.platform !== "win32" }, () => {
    const locationOf = cwd => {
        const card = { id: cwd, cwd, project: "example" }, locations = new Map();
        addRelationships(card, null, new Map(), locations, { ancestors: new Map() });
        return [card.locationId, locations.get(card.locationId).path];
    };
    assert.deepEqual(locationOf("\\\\?\\C:\\work\\example"), locationOf("C:\\work\\example"));
    assert.notDeepEqual(locationOf("\\\\?\\UNC\\server\\work\\example"), locationOf("C:\\work\\example"));
});

const H = 3600000, D = 864e5, prefs = { finishedHours: 24, archiveDays: 3 };
const own = (state = "open") => ({ number: 7, repo: "example/project", source: false, state, title: "Change", url: "https://github.com/example/project/pull/7" });
const linked = { ...own(), source: true };
const fresh = (value = {}) => ({ status: "fresh", value: { state: "open", title: "Change", viewerDidAuthor: true, head: "h1", ...value } });
const base = (extra = {}) => ({ lane: "", localLane: "", reason: "", stateSince: 0, action: null, finishedUntil: 0, lastTurnEndAt: 0, lastActivityAt: 1, pr: null, ...extra });
const lane = (card, live = null, now = 10 * D, p = prefs) => decide(card, live, now, p);
const entry = facts => ({ workspace: {}, live: false, events: { facts: { start: {}, questions: new Map(), permissions: new Map(), ...facts } } });

for (const [kind, cwd, display, verified] of [
    ["drive", "\\\\?\\D:\\src\\Sample.Workshop", "D:\\src\\Sample.Workshop", "D:\\verified"],
    ["network", "\\\\?\\UNC\\server\\share", "\\\\?\\UNC\\server\\share", ""]
]) test(`Details and Filters show the ${kind} path without changing the recorded folder or verified action target`, {skip:process.platform !== "win32"}, () => {
    const app = {visible:true,execution_location:"local",worktree_path:cwd};
    const card = buildCard("s", entry({}), app, true, null, 0, D, verified);
    assert.deepEqual([card.displayFolder,card.cwd,card.localDirectory],[display,cwd,verified]);
    const locations = new Map([["a",{id:"a",name:"Workshop",path:cwd}],["b",{id:"b",name:"Workshop",path:""}]]);
    const shown = sortedLocations(locations).find(item=>item.id==="a");
    assert.equal(shown.displayPath, display);
    assert.equal(locations.get("a").path, cwd);
});

test("the reader sorts repeated locations by the drive shown in Filters", {skip:process.platform !== "win32"}, () => {
    const locations = new Map([["a",{id:"a",name:"Kit",path:"\\\\?\\D:\\src"}],["b",{id:"b",name:"kit",path:"C:\\src"}]]);
    assert.deepEqual(sortedLocations(locations).map(item=>item.displayPath), ["C:\\src","D:\\src"]);
});

test("the work status order puts Status not confirmed after the active groups and Quiet just before Can be archived", () => {
    assert.deepEqual(lanes, ["needs", "failed", "stopped", "working", "unknown", "waiting", "done", "quiet", "archive"]);
});

test("an own open pull request defaults to Waiting on others and never ages into Finished, Quiet or Can be archived (case 5)", () => {
    const card = base({ pr: own(), lastTurnEndAt: D, finishedUntil: D + 24 * H, lastActivityAt: D });
    for (const now of [D + 1, D + 25 * H, D + 30 * D]) assert.deepEqual([lane(card, null, now).lane, lane(card, fresh(), now).lane], ["waiting", "waiting"], `at ${now}`);
    assert.equal(lane(card, null, D + 30 * D, { finishedHours: 0, archiveDays: 1 }).reason, "Pull request open", "shorter limits change nothing");
    // A restart rebuilds the card from the same recorded completion time.
    const built = buildCard("s", entry({ lastTurnEndAt: D, lastEventAt: D }), null, true, null, 0, D + 30 * D, "", prefs);
    assert.equal(built.lane, "archive", "without a pull request the same card would age");
});

test("the author table is first-match: change requests, checks, conflicts, branch, comments, merge queue, auto-merge, reviewers, checks pending", () => {
    const card = base({ pr: own() });
    const rows = [
        [{ changesRequestedBy: ["Ana", "Bo", "Cy"], requiredCheckFailed: true }, "needs", "Changes requested by Ana, Bo and 1 more", "changes:h1:Ana,Bo,Cy"],
        [{ requiredCheckFailed: true, conflict: true }, "needs", "A required check failed", "check:h1"],
        [{ conflict: true, behind: true }, "needs", "Resolve the merge conflict", "conflict:h1"],
        [{ behind: true, threads: [{ url: "u", mentionsViewer: true }] }, "needs", "Update the branch before it can merge", "behind:h1"],
        [{ threads: [{ url: "u1", mentionsOthers: true }, { url: "u2", mentionsViewer: true }], queued: true }, "needs", "Reply to a review comment", "thread:u2"],
        [{ threads: [{ url: "u3" }], soleAuthor: true }, "needs", "Reply to a review comment", "thread:u3"],
        [{ threads: [{ url: "u4", mentionsOthers: true }], queued: true }, "waiting", "In the merge queue", undefined],
        [{ autoMerge: true, reviewRequests: ["Ana"] }, "waiting", "Auto-merge is on", undefined],
        [{ reviewRequests: ["Ana", "core"], reviewRequired: true }, "waiting", "Waiting for review from Ana and core", undefined],
        [{ reviewRequired: true, checksPending: true }, "needs", "Request a reviewer", "reviewer:h1"],
        [{ checksPending: true }, "waiting", "Waiting for required checks", undefined],
        [{}, "waiting", "Pull request open", undefined]];
    for (const [facts, want, reason, id] of rows) {
        const got = lane(card, fresh(facts));
        assert.deepEqual([got.lane, got.reason, got.action?.id], [want, reason, id], reason);
    }
    assert.equal(lane(card, fresh({ threads: [{ url: "u2", mentionsViewer: true }] })).action.url, "u2", "the action opens the comment");
});

test("an unowned comment on a pull request with more than one author asks who must answer it (case 3)", () => {
    const got = lane(base({ pr: own() }), fresh({ threads: [{ url: "https://github.com/example/project/pull/7#r1", mentionsViewer: false, mentionsOthers: false }], soleAuthor: false }));
    assert.deepEqual([got.lane, got.reason, got.action], ["needs", "Check who must answer this comment", { id: "owner:https://github.com/example/project/pull/7#r1", url: "https://github.com/example/project/pull/7#r1", owner: true }]);
});

test("a draft own pull request asks to finish it, and a pull request read that is not current makes the status not confirmed (case 8)", () => {
    assert.deepEqual([lane(base({ pr: own("draft") })).lane, lane(base({ pr: own("draft") })).reason], ["needs", "Finish the draft pull request or mark it ready"]);
    const card = base({ pr: own(), finishedUntil: 20 * D, lastTurnEndAt: 9 * D });
    assert.deepEqual([lane(card, { status: "checking", value: null }).lane, lane(card, { status: "checking", value: null }).reason], ["unknown", "Checking the pull request"]);
    assert.equal(lane(card, { status: "failed", value: { state: "open" } }).reason, "The pull request could not be checked");
    assert.equal(lane(card, fresh()).lane, "waiting");
    const asking = base({ pr: own(), lane: "needs", localLane: "needs", reason: "Question waiting for your answer" });
    assert.equal(settle(asking, { status: "checking", value: null }, 10 * D, prefs).reason, "Question waiting for your answer", "a local question wins over a recheck");
});

test("a change request during a build shows Working, then Needs you, then Waiting once answered (case 6)", () => {
    const building = settle(base({ pr: own(), lane: "working", localLane: "working", reason: "Working" }), fresh({ changesRequestedBy: ["Ana"] }), 10 * D, prefs);
    assert.equal(building.lane, "working", "running work wins");
    const ended = settle(base({ pr: own() }), fresh({ changesRequestedBy: ["Ana"] }), 10 * D, prefs);
    assert.equal(ended.lane, "needs");
    assert.equal(settle(base({ pr: own() }), fresh({ reviewRequests: ["Ana"] }), 10 * D, prefs).lane, "waiting", "a renewed review request means the author is waiting");
});

test("the reviewer flow goes Waiting, Needs you, Waiting and never treats someone else's pull request as the session's delivery (case 7)", () => {
    const card = base({ pr: linked, finishedUntil: 9 * D, lastActivityAt: 9 * D });
    assert.equal(lane(card, fresh({ viewerDidAuthor: false, viewerReviewed: true })).reason, "Waiting for the author");
    const asked = lane(card, fresh({ viewerDidAuthor: false, viewerRequested: true, head: "h2" }));
    assert.deepEqual([asked.lane, asked.reason, asked.action.id, asked.action.url], ["needs", "Review requested", "review:h2", linked.url]);
    const team = lane(card, fresh({ viewerDidAuthor: false, teamRequested: true }));
    assert.deepEqual([team.reason, team.action.owner], ["Check who must answer this comment", true]);
    assert.equal(lane(card, fresh({ viewerDidAuthor: false })).lane, "quiet", "an informational link gets no pull request default");
    assert.equal(lane(card, { status: "checking", value: null }).lane, "quiet", "a linked pull request that is being read gets no default either");
    assert.equal(lane(card, fresh({ viewerDidAuthor: true, changesRequestedBy: ["Ana"] })).lane, "needs", "a source pull request the viewer wrote is an own delivery");
});

test("idle sessions are Quiet at the exact limit, Can be archived just after, and Quiet again when the limit is raised (case 4)", () => {
    const card = base({ lastActivityAt: D });
    assert.equal(lane(card, null, 4 * D).lane, "quiet");
    assert.deepEqual([lane(card, null, 4 * D + 1).lane, lane(card, null, 4 * D + 1).reason], ["archive", "Idle for over 3 days"]);
    assert.equal(lane(card, null, 4 * D + 1, { ...prefs, archiveDays: 7 }).lane, "quiet");
    assert.equal(lane(card, null, 4 * D + 1, { ...prefs, archiveDays: 1 }).reason, "Idle for over 1 day");
    assert.equal(lane(card, null, 99 * D, { ...prefs, archiveDays: null }).lane, "quiet", "Never turns the inactivity suggestion off");
    assert.equal(lane({ ...card, automation: true }, null, 99 * D).lane, "quiet", "a session with an automation is not suggested for archiving");
    assert.equal(lane({ ...card, live: true }, null, 99 * D).lane, "quiet");
    for (const state of ["merged", "closed"]) assert.deepEqual([lane(base({ pr: own(state), lastActivityAt: 9 * D }), null, 9 * D + 1, { ...prefs, archiveDays: null }).lane], ["archive"], `a ${state} delivery is never Quiet`);
});

test("a closed pull request waits for its Finished window from the original completion time, also after a restart (case 11)", () => {
    const facts = { lastTurnEndAt: D, lastEventAt: D, lastTurnSource: "user" };
    const app = { visible: true, created_pr_number: 7, created_pr_repo_full_name: "example/project", created_pr_state: "closed", created_pr_html_url: own().url, is_running: false };
    const at = now => buildCard("s", entry(facts), app, true, null, 0, now, "", prefs);
    assert.deepEqual([at(D + 1).lane, at(D + 1).stateSince, at(D + 1).finishedUntil], ["done", D, D + 24 * H]);
    assert.deepEqual([at(D + 23 * H).lane, at(D + 24 * H).lane, at(D + 24 * H).reason], ["done", "archive", "Pull request closed"]);
    assert.equal(buildCard("s", entry(facts), app, true, null, 0, D + 1, "", { ...prefs, finishedHours: 0 }).lane, "archive", "zero hours skips Finished");
    assert.equal(at(D + 1).unread, true);
    assert.equal(buildCard("s", entry(facts), app, true, null, D + 5, D + 2, "", prefs).unread, false, "reading keeps the completion time and clears unread");
});

test("Failed and Stopped stay put past the idle limit and a retry shows Working (case 10)", () => {
    const failed = buildCard("s", entry({ lastEventAt: D, failure: { at: D, summary: "x" } }), null, true, null, 0, 30 * D, "", prefs);
    assert.deepEqual([failed.lane, failed.localLane], ["failed", "failed"]);
    const retry = { ...entry({ lastEventAt: 30 * D, openTurn: true, turnStartedAt: 30 * D }), live: true };
    assert.equal(buildCard("s", retry, null, true, null, 0, 30 * D, "", prefs).lane, "working");
    const app = { visible: true, is_running: false, was_interrupted: true, interruption_reason: "user", execution_location: "local", session_updated_at: new Date(D).toISOString() };
    assert.equal(buildCard("s", entry({ lastEventAt: D }), app, true, null, 0, 30 * D, "", prefs).lane, "stopped");
});

test("remote sessions without evidence and duplicate app records are Status not confirmed (case 12)", () => {
    assert.deepEqual([lane(base({ remote: true, pr: own() })).lane, lane(base({ remote: true })).reason], ["unknown", "Remote activity is not available."]);
    assert.deepEqual([lane(base({ duplicateRecords: true, lastActivityAt: D })).lane, lane(base({ duplicateRecords: true })).reason], ["unknown", "Copilot lists this session more than once"]);
});

test("applyPullState takes state and title only from a current read and leaves recorded merged or closed pull requests alone", () => {
    const card = base({ pr: own(), finishedUntil: 0 });
    applyPullState(card, { status: "checking", value: { state: "merged", title: "Old" } }, 10 * D, prefs);
    assert.deepEqual([card.pr.state, card.lane], ["open", "unknown"]);
    applyPullState(card, fresh({ state: "merged", title: "New title" }), 10 * D, prefs);
    assert.deepEqual([card.pr.state, card.pr.title, card.lane, card.reason], ["merged", "New title", "archive", "Pull request merged"]);
    applyPullState(card, fresh({ state: "open" }), 10 * D, prefs);
    assert.equal(card.pr.state, "merged", "a recorded merge is never reopened by a later read");
    const none = base(); applyPullState(none, fresh(), 10 * D, prefs); assert.equal(none.lane, "");
    const keep = base({ pr: own() }); applyPullState(keep, null, 10 * D, prefs); assert.equal(keep.lane, "");
    const reopened = base({ pr: own(), lastActivityAt: D }); applyPullState(reopened, fresh({ state: "open", title: "" }), 10 * D, prefs);
    assert.deepEqual([reopened.lane, reopened.pr.title], ["waiting", "Change"], "a reopened pull request cancels the closure archive suggestion");
});