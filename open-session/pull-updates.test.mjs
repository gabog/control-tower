import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { createPullUpdates, reviewFacts } from "./pull-updates.mjs";
import { decide } from "../watch-sessions/cards.mjs";

const card = { name: "Synthetic private text", pr: { number: 7, repo: "example/project", state: "open", url: "https://github.com/example/project/pull/7" } };
const options = overrides => ({ pullUrl: c => c.pr.url, onChange() {}, onError: assert.fail, readPullQuery: assert.fail, ...overrides });
const reply = (pr, viewer = "me") => ({ stdout: JSON.stringify({ data: { viewer: { login: viewer }, r0: { pullRequest: { number: 7, state: "OPEN", isDraft: false, title: "T", ...pr } } } }) });
const nodes = (...items) => ({ nodes: items });

test("offline default, unconfirmed URLs and other hosts never start a lookup", async () => {
    assert.equal(createPullUpdates(undefined, options()), null);
    const updates = createPullUpdates("github.com", options());
    for (const url of ["", "https://example.ghe.com/example/project/pull/7", "https://github.com/other/project/pull/7", "https://github.com/example/project/pull/8"]) {
        assert.equal(updates.read({ ...card, pr: { ...card.pr, url } }), null);
    }
    await setImmediate(); updates.close();
});

test("one request for duplicate cards, without sending the session text; the read says checking until the result arrives", async () => {
    let queries = 0, changes = 0;
    const updates = createPullUpdates("github.com", options({ onChange: () => { changes++; }, readPullQuery: async (host, query) => {
        queries++; assert.equal(host, "github.com"); assert.ok(!query.includes(card.name));
        assert.match(query, /isRequired\(pullRequestNumber:7\)/); assert.match(query, /viewer\{login\}/);
        assert.match(query, /\.\.\.on CheckRun\{name /); assert.match(query, /\.\.\.on StatusContext\{context /);
        return reply({ title: "Synthetic change", state: "MERGED" });
    } }));
    assert.deepEqual(updates.read(card), { value: null, status: "checking", mark: { status:"first" } }); assert.equal(updates.read(card).status, "checking");
    await setImmediate();
    const { value, status } = updates.read(card);
    assert.deepEqual([status, value.state, value.title], ["fresh", "merged", "Synthetic change"]);
    assert.equal(queries, 1); assert.equal(changes, 1); updates.close();
});

test("linked reads share mark facts but keep the earlier page limits for decisions about session status", async () => {
    let clock = 1000, fail = false, calls = 0;
    const reviews = [null,...Array.from({length:19},(_,i)=>({author:{login:`reviewer-${i}`},state:"APPROVED"})),
        {author:{login:"LateReviewer"},state:"CHANGES_REQUESTED"}];
    const updates = createPullUpdates("github.com", options({ lifetime:1000, now:()=>clock, onError() {}, readPullQuery: async (_, query) => {
        calls++;
        if (fail) throw Error("offline");
        assert.match(query,/\s+latestOpinionatedReviews\(first:20\)\{nodes/);
        assert.match(query,/markReviews:latestOpinionatedReviews\(first:100\)/);
        assert.match(query,/markThreads:reviewThreads\(first:100\)\{nodes\{isResolved\}/);
        assert.match(query,/statusCheckRollup\{contexts\(first:100\)/);
        assert.match(query,/markChecks:statusCheckRollup\{state\}/);
        return reply({ reviewDecision:"CHANGES_REQUESTED", latestOpinionatedReviews:{nodes:reviews.slice(0,20)},
            markReviews:{nodes:reviews,pageInfo:{hasNextPage:false}}, markChecks:{state:"PENDING"},
            reviewThreads:nodes(), markThreads:{nodes:[{isResolved:false}],pageInfo:{hasNextPage:false}},
            tip:nodes({commit:{statusCheckRollup:{contexts:nodes()}}}),autoMergeRequest:null });
    } }));
    updates.read(card); await setImmediate();
    const { mark, value } = updates.read(card);
    assert.deepEqual([mark.review,mark.changesBy,mark.checks,mark.unresolved,mark.autoMerge,mark.checkedAt],["changes",["LateReviewer"],"running",1,"off",1000]);
    assert.deepEqual(value.changesRequestedBy,[],"the additional display facts do not change the lane");
    clock = 2000; fail = true;
    assert.deepEqual(updates.read(card).mark,mark,"a routine recheck keeps the display facts until it finishes");
    await setImmediate();
    assert.deepEqual(updates.read(card).mark,{status:"unconfirmed",checkedAt:1000});
    assert.equal(calls,2,"the display facts add no linked-reader calls");
    updates.close();
});

test("the saved pull request result lifetime decides when a linked pull request is checked again, and setTiming applies a new lifetime", async () => {
    let clock = 0, calls = 0;
    const updates = createPullUpdates("github.com", options({ lifetime: 1000, now: () => clock, readPullQuery: async () => { calls++; return reply({}); } }));
    updates.read(card); await setImmediate();
    clock = 999; assert.equal(updates.read(card).status, "fresh"); await setImmediate();
    assert.equal(calls, 1, "a result younger than the saved lifetime is reused");
    clock = 1000; assert.equal(updates.read(card).status, "checking", "an expired result never counts as current"); await setImmediate();
    assert.equal(calls, 2, "a result at the saved lifetime is checked again");
    updates.setTiming({ pullLifetime: 500, pullRetry: 60000 });
    clock = 1500; updates.read(card); await setImmediate();
    assert.equal(calls, 3, "a shorter saved lifetime applies without restarting");
});

test("a failed read is reported as failed and retried only after the saved retry delay", async () => {
    let clock = 0, calls = 0, errors = 0;
    const updates = createPullUpdates("github.com", options({ now: () => clock, onError: () => { errors++; }, readPullQuery: async () => { calls++; throw new Error("offline"); } }));
    updates.setTiming({ pullLifetime: 300000, pullRetry: 120000 });
    updates.read(card); await setImmediate();
    assert.deepEqual([updates.read(card).status, calls, errors], ["failed", 1, 1]);
    clock = 119999; assert.equal(updates.read(card).status, "failed"); await setImmediate(); assert.equal(calls, 1);
    clock = 120000; assert.equal(updates.read(card).status, "checking"); await setImmediate(); assert.equal(calls, 2);
    const missing = createPullUpdates("github.com", options({ readPullQuery: async () => ({ stdout: JSON.stringify({ data: { viewer: { login: "me" }, r0: { pullRequest: null } } }) }) }));
    missing.read(card); await setImmediate();
    assert.equal(missing.read(card).status, "failed", "a pull the host does not return is not treated as current");
});

test("a fresh approval does not come back while a failed explicit linked read is retrying", async () => {
    let clock = 1000, calls = 0, finish;
    const updates = createPullUpdates("github.com", options({ lifetime:1000, retry:1000, now:()=>clock, onError() {}, readPullQuery: async () => {
        if (++calls === 1) return reply({reviewDecision:"APPROVED"});
        if (calls === 2) {
            const body = JSON.parse(reply({reviewDecision:"APPROVED"}).stdout);
            body.errors = [{type:"FORBIDDEN",path:["r0","pullRequest","tip"]}];
            throw Object.assign(Error("private details"),{stdout:JSON.stringify(body)});
        }
        return new Promise(resolve=>{finish=resolve;});
    } }));
    updates.read(card); await setImmediate();
    assert.equal(updates.read(card).mark.review,"approved");
    clock = 2000; updates.read(card); await setImmediate();
    assert.deepEqual(updates.read(card).mark,{status:"unconfirmed",checkedAt:1000});
    clock = 3000;
    const retry = updates.read(card);
    assert.deepEqual([retry.status,retry.mark],["checking",{status:"unconfirmed",checkedAt:1000}]);
    assert.deepEqual(updates.status([card]),{pending:true,failure:{attemptAt:2000,failure:"list",cause:"denied"}});
    await setImmediate();
    finish(reply({reviewDecision:"CHANGES_REQUESTED"})); await setImmediate();
    assert.deepEqual([updates.read(card).mark.review,updates.status([card])],["changes",{pending:false,failure:null}]);
});

const another = { ...card, pr: { ...card.pr, number:8, url:"https://github.com/example/project/pull/8" } };

for (const [label, paths, expected] of [
    ["thread list", [["markThreads","nodes"]],["passed",21,true,null]],
    ["rollup state", [["markChecks","state"]],["unknown",21,true,1]],
    ["review beyond the lane limit", [["markReviews","nodes",20,"author"]],["passed",null,false,1]],
    ["check and review failures together", [["markChecks","state"],["markReviews","nodes",20,"author"]],["unknown",null,false,1]]
]) test(`a partial explicit batch preserves lane facts after ${label} fails`, async () => {
    const review={state:"APPROVED",author:{login:"me"}};
    const earlyReviews=Array.from({length:20},(_,i)=>({state:"APPROVED",author:{login:`reviewer-${i}`}}));
    earlyReviews[0]=review;
    earlyReviews[1].author.login="Kit";
    const markReviews=[...earlyReviews,{state:"APPROVED",author:{login:"Robin"}}];
    const body=JSON.parse(reply({ reviewDecision:"APPROVED", headRefOid:"head-a", latestOpinionatedReviews:{nodes:earlyReviews},
        markReviews:{nodes:markReviews,pageInfo:{hasNextPage:false}}, markChecks:{state:"SUCCESS"},
        markThreads:{nodes:[{isResolved:false}],pageInfo:{hasNextPage:false}},
        tip:nodes({commit:{statusCheckRollup:{contexts:nodes({name:"Build",status:"IN_PROGRESS",isRequired:true})}}}) }).stdout);
    body.data.r1={pullRequest:{number:8,state:"OPEN",isDraft:false,reviewDecision:"REVIEW_REQUIRED",headRefOid:"head-b"}};
    body.errors=paths.map(path=>({type:"FORBIDDEN",path:["r0","pullRequest",...path]}));
    const updates=createPullUpdates("github.com",options({now:()=>1000,readPullQuery:async()=>{
        throw Object.assign(Error("partial reply"),{stdout:JSON.stringify(body)});
    }}));
    updates.read(card); updates.read(another); await setImmediate();
    const [a,b]=[updates.read(card),updates.read(another)];
    assert.deepEqual([a.status,a.value.head,a.value.viewerReviewed,a.value.checksPending,a.mark.review],["fresh","head-a",true,true,"approved"]);
    assert.deepEqual([a.mark.checks,a.mark.approvalCount,a.mark.approvedBy.includes("Kit"),a.mark.unresolved],expected);
    assert.deepEqual([b.status,b.value.head,b.mark.review],["fresh","head-b","required"]);
    assert.deepEqual(updates.status([card,another]),{pending:false,failure:{attemptAt:1000,failure:"list",cause:"denied"}});
    assert.deepEqual(updates.status([another]),{pending:false,failure:null});
});

test("failed display fields retry on schedule without expiring confirmed placement facts", async () => {
    let clock=1000, calls=0, finish, recover;
    const healthy=reply({reviewDecision:"APPROVED",headRefOid:"head-a",markChecks:{state:"SUCCESS"}});
    const body=JSON.parse(healthy.stdout);
    body.errors=[{type:"FORBIDDEN",path:["r0","pullRequest","markChecks","state"]}];
    const partial={stdout:JSON.stringify(body)};
    const updates=createPullUpdates("github.com",options({lifetime:5000,retry:1000,now:()=>clock,readPullQuery:async()=>{
        calls++;
        if(calls===1) return partial;
        if(calls===2) return new Promise(resolve=>{finish=resolve;});
        return new Promise(resolve=>{recover=resolve;});
    }}));
    updates.read(card); await setImmediate();
    clock=1999;
    assert.equal(updates.read(card).mark.checks,"unknown"); await setImmediate();
    assert.equal(calls,1);
    clock=2000;
    const retry=updates.read(card); await setImmediate();
    assert.deepEqual([calls,retry.status,retry.value.head,retry.mark.checks], [2,"fresh","head-a","unknown"]);
    assert.deepEqual(updates.status([card]),{pending:true,failure:{attemptAt:1000,failure:"list",cause:"denied"}});
    updates.read(card); await setImmediate();
    assert.equal(calls,2,"repeated board reads do not duplicate an in-flight retry");
    finish(partial); await setImmediate();
    clock=2999;
    assert.equal(updates.read(card).mark.checks,"unknown"); await setImmediate();
    assert.equal(calls,2,"another denied reply waits for a new retry deadline");
    clock=3000; updates.read(card); await setImmediate();
    assert.equal(calls,3);
    clock=7000;
    assert.equal(updates.read(card).status,"checking","the original lifetime still expires while the retry runs");
    recover(healthy); await setImmediate();
    assert.deepEqual([updates.read(card).status,updates.read(card).mark.checks,updates.status([card]).failure],["fresh","passed",null]);
    clock=8000; updates.read(card); await setImmediate();
    assert.equal(calls,3,"a successful result does not use the failure retry delay");
});

for (const [label, cause, failedReply] of [
    ["a missing pull", "", () => ({stdout:JSON.stringify({data:{viewer:{login:"me"},r0:{pullRequest:null}}})})],
    ["a required field error", "denied", healthy => {
        const body=JSON.parse(healthy.stdout);
        body.errors=[{type:"FORBIDDEN",path:["r0","pullRequest","tip"]}];
        return {stdout:JSON.stringify(body)};
    }],
    ["a command timeout", "timeout", () => { throw Object.assign(Error("private timeout"), {killed:true}); }]
]) test(`a display retry that ends in ${label} keeps placement only until its original deadline`, async () => {
    let clock=1000, calls=0, finishRetry;
    const healthy=reply({reviewDecision:"APPROVED",headRefOid:"head-a",viewerDidAuthor:true,markChecks:{state:"SUCCESS"}});
    const partial=JSON.parse(healthy.stdout);
    partial.errors=[{type:"FORBIDDEN",path:["r0","pullRequest","markChecks","state"]}];
    const updates=createPullUpdates("github.com",options({lifetime:5000,retry:1000,now:()=>clock,onError(){},readPullQuery:async()=>{
        calls++;
        if(calls===1) return {stdout:JSON.stringify(partial)};
        if(calls===3) return new Promise(resolve=>{finishRetry=resolve;});
        return failedReply(healthy);
    }}));
    updates.read(card); await setImmediate();
    clock=2000; updates.read(card); await setImmediate();
    let live=updates.read(card);
    assert.equal(calls,2);
    assert.deepEqual([live.status,live.value.head,decide(card,live,clock).lane], ["fresh","head-a","waiting"]);
    assert.deepEqual(live.mark,{status:"unconfirmed",checkedAt:1000});
    assert.deepEqual(updates.status([card]),{pending:false,failure:{attemptAt:2000,failure:"list",cause}});
    clock=5999;
    assert.equal(updates.read(card).status,"fresh");
    await setImmediate();
    clock=6000;
    live=updates.read(card);
    assert.deepEqual([live.status,live.mark.status,decide(card,live,clock).lane],["checking","unconfirmed","unknown"]);
    finishRetry({stdout:"{}"});
    await setImmediate();
    assert.equal(updates.read(card).status,"failed");
});

test("a host retry delay cannot revive an expired mark on a different pull", async () => {
    let clock=1000, calls=0;
    const updates=createPullUpdates("github.com",options({lifetime:1000,retry:5000,now:()=>clock,onError(){},readPullQuery:async()=>{
        if (++calls===1) return reply({reviewDecision:"APPROVED"});
        throw Error("forbidden");
    }}));
    updates.read(card); await setImmediate();
    clock=1900; updates.read(another); await setImmediate();
    assert.deepEqual([updates.read(card).mark.review,updates.status([card]).failure],["approved",null]);
    clock=2000;
    assert.deepEqual(updates.read(card).mark,{status:"unconfirmed",checkedAt:1000});
    updates.setTiming({pullLifetime:5000,pullRetry:5000});
    assert.deepEqual(updates.read(card).mark,{status:"unconfirmed",checkedAt:1000});
    assert.deepEqual(updates.status([card]),{pending:false,failure:{attemptAt:1900,failure:"list",cause:"denied"}});
    await setImmediate();
    assert.equal(calls,2,"neither expiration nor a timing change sends a read during the retry delay");
});

test("while a read is open no second request starts, and a result that arrives after close is ignored", async () => {
    let clock = 0, changes = 0;
    const answers = [];
    const updates = createPullUpdates("github.com", options({ lifetime: 1000, now: () => clock, onChange: () => { changes++; }, readPullQuery: () => new Promise(resolve => answers.push(resolve)) }));
    updates.read(card); await setImmediate();
    clock = 5000; assert.equal(updates.read(card).status, "checking"); await setImmediate();
    assert.equal(answers.length, 1, "an open request is never duplicated");
    answers[0](reply({ headRefOid: "old" })); await setImmediate();
    assert.equal(updates.read(card).value.head, "old");
    clock = 7000; updates.read(card); await setImmediate();
    updates.close(); answers[1](reply({ headRefOid: "late" })); await setImmediate();
    assert.equal(updates.read(card), null); assert.equal(changes, 1, "a late answer after close changes nothing");
});
test("review facts follow assignments, threads, required checks and merge state, never comment or approval counts", () => {
    const facts = reviewFacts({ viewerDidAuthor: true, headRefOid: "abc", mergeable: "CONFLICTING", mergeStateStatus: "BEHIND", isInMergeQueue: true, autoMergeRequest: { enabledAt: "x" },
        reviewDecision: "REVIEW_REQUIRED",
        reviewRequests: nodes({ requestedReviewer: { login: "Ana" } }, { requestedReviewer: { name: "core" } }, { requestedReviewer: null }),
        latestOpinionatedReviews: nodes({ state: "CHANGES_REQUESTED", author: { login: "Bo" } }, { state: "CHANGES_REQUESTED", author: { login: "ana" } }, { state: "APPROVED", author: { login: "Cy" } }, { state: "APPROVED" }),
        reviewThreads: nodes(
            { isResolved: false, isOutdated: false, comments: nodes({ url: "u1", body: "@ME please fix", author: { login: "Bo" } }) },
            { isResolved: false, isOutdated: false, comments: nodes({ url: "u2", body: "@dee and @org/team", author: { login: "Bo" } }) },
            { isResolved: false, isOutdated: false, comments: nodes({ url: "u3", body: "email a@b.com", author: { login: "Bo" } }) },
            { isResolved: false, isOutdated: false, comments: nodes({ url: "u4", body: "done", author: { login: "me" } }) },
            { isResolved: true, isOutdated: false, comments: nodes({ url: "u5", body: "x", author: { login: "Bo" } }) },
            { isResolved: false, isOutdated: true, comments: nodes({ url: "u6", body: "x", author: { login: "Bo" } }) }),
        commits: nodes({ commit: { authors: nodes({ user: { login: "me" } }, { user: null }) } }),
        checks: nodes({ status: "COMPLETED", conclusion: "FAILURE", isRequired: false }, { status: "IN_PROGRESS", isRequired: true }, { state: "ERROR", isRequired: true }) }, "Me");
    assert.deepEqual(facts, { viewerDidAuthor: true, head: "abc", changesRequestedBy: ["Bo"],
        threads: [{ url: "u1", mentionsViewer: true, mentionsOthers: false }, { url: "u2", mentionsViewer: false, mentionsOthers: true }, { url: "u3", mentionsViewer: false, mentionsOthers: false }],
        soleAuthor: true, conflict: true, behind: true, queued: true, autoMerge: true, reviewRequired: true, reviewRequests: ["Ana", "core"], viewerRequested: false, teamRequested: true,
        viewerReviewed: false, requiredCheckFailed: true, checksPending: true });
    const empty = reviewFacts({}, "");
    assert.deepEqual([empty.viewerDidAuthor, empty.soleAuthor, empty.threads, empty.requiredCheckFailed, empty.head], [null, false, [], false, ""]);
    const reviewer = reviewFacts({ viewerDidAuthor: false, reviewRequests: nodes({ requestedReviewer: { login: "me" } }), latestOpinionatedReviews: nodes({ state: "APPROVED", author: { login: "ME" } }),
        commits: nodes({ commit: { authors: nodes({ user: { login: "me" } }, { user: { login: "other" } }) } }) }, "me");
    assert.deepEqual([reviewer.viewerDidAuthor, reviewer.viewerRequested, reviewer.viewerReviewed, reviewer.soleAuthor, reviewer.changesRequestedBy], [false, true, true, false, []]);
});
test("a red or pending reviewer policy check means reviewers still have to approve, not a broken build", () => {
    const check = (name, conclusion) => ({ name, status: "COMPLETED", conclusion, isRequired: true });
    const waiting = reviewFacts({ reviewDecision: null, reviewRequests: nodes({ requestedReviewer: { login: "Ana" } }),
        checks: nodes(check("gitops/ownershipenforcer", "FAILURE"), { context: "reviewer-check", state: "PENDING", isRequired: true }, check("Build", "NEUTRAL")) }, "me");
    assert.deepEqual([waiting.requiredCheckFailed, waiting.checksPending, waiting.reviewRequired, waiting.reviewRequests], [false, false, true, ["Ana"]]);
    const broken = reviewFacts({ reviewDecision: null, checks: nodes(check("GitOps/OwnershipEnforcer", "SUCCESS"), check("Build", "FAILURE")) }, "me");
    assert.deepEqual([broken.requiredCheckFailed, broken.reviewRequired], [true, false], "any other red required check is still a failed build");
    const custom = reviewFacts({ checks: nodes(check("GitOps/OwnershipEnforcer", "FAILURE")) }, "me", []);
    assert.deepEqual([custom.requiredCheckFailed, custom.reviewRequired], [true, false], "the policy list decides which checks count as reviews");
});
