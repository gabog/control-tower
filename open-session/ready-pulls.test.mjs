import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { createReadyPulls, failureCause, linkReadyPulls, pullMarkFacts } from "./ready-pulls.mjs";
import { createActions } from "./actions.mjs";
import { createPullUpdates } from "./pull-updates.mjs";

const host = "sample.ghe.com", account = { id: "U_nondefault", login: "different-person" };
const base = (number = 4) => ({ id: `PR_${number}`, number, title: `Change ${number}`, repository: { nameWithOwner: "Team/Project", viewerPermission: "WRITE", isArchived: false },
    url: `https://${host}/Team/Project/pull/${number}`, state: "OPEN", isDraft: false, viewerDidAuthor: true });
const review = (login, state = "APPROVED") => ({ author: { login }, state });
const facts = (number = 4) => ({ ...base(number), updatedAt:"2026-04-04T15:40:00Z", headRefOid:"1122334455667788990011223344556677889900", autoMergeRequest: null, isInMergeQueue: false, mergeable: "MERGEABLE",
    mergeStateStatus: "CLEAN", reviewDecision: "APPROVED", statusCheckRollup: { state: "SUCCESS" },
    latestOpinionatedReviews: { nodes: [review("one"), review("two"), review("ONE")], pageInfo: { hasNextPage: false } } });
const page = (nodes, next = null) => ({ data: { viewer: { ...account, pullRequests: { nodes, pageInfo: { hasNextPage: !!next, endCursor: next } } } } });
const detail = nodes => ({ data: { viewer: account, nodes } });
function setup(replies, options = {}) {
    const calls = [], changes = [];
    const service = createReadyPulls({ host, readPullQuery: async (target, query) => {
        calls.push([target, query]); const value = await replies.shift();
        if (value instanceof Error) throw value;
        return { stdout: JSON.stringify(value) };
    }, onChange: () => changes.push(true), ...options });
    return { service, calls, changes };
}
test("signed-in viewer discovers standalone and linked pulls across pages, counts current reviewers once, and links only matching host, repository and number", async () => {
    const uncertain = { ...facts(12), statusCheckRollup: undefined };
    const { service, calls } = setup([page([base(12), base(9)], "next page"), detail([uncertain, facts(9)]), page([base(6), base(9)]), detail([facts(6), facts(9)])]);
    await service.refresh();
    const result = service.get(), [a, b, c] = result.items;
    assert.deepEqual(result.notices, []);
    assert.equal(result.items.length, 3, "both pages should contribute unique pull requests");
    assert.deepEqual([a.status, b.status, c.status], ["ready", "ready", "unconfirmed"]);
    assert.equal(new Set(result.items.map(p => p.id)).size, 3);
    assert.deepEqual([a.checks, a.review, a.approvalCount, a.autoMerge], ["passed", "approved", 2, "off"]);
    assert.match(c.warning, /checks/i);
    assert.ok(calls.every(([h, query]) => h === host && query.startsWith("query") && !/mutation|different-person/.test(query)));
    assert.match(calls[0][1], /viewer\s*\{[^}]*pullRequests/); assert.match(calls[2][1], /next page/);
    const cards = [{ id: "first", address: a.url }, { id: "second", address: a.url.toLowerCase() }, { id: "wrong", address: a.url.replace(host, "github.com") }];
    const linked = linkReadyPulls(result, cards, card => card.address);
    assert.deepEqual(linked.items.map(p => p.sessionIds), [["first","second"], [], []]);
    assert.deepEqual(a.sessionIds, []);
});

const threads = (unresolved, resolved = 0, more = false) => ({
    nodes: [...Array(unresolved).fill({isResolved:false}), ...Array(resolved).fill({isResolved:true})], pageInfo: {hasNextPage:more}
});
const requested = (...people) => ({nodes:people.map(requestedReviewer=>({requestedReviewer}))});
const replyToLinks = (query, changes = {}) => ({data:{viewer:account, ...Object.fromEntries(
    [...query.matchAll(/(r\d+):repository\(owner:"Team",name:"Project"\)\{pullRequest\(number:(\d+)\)/gi)].map(([, alias, number]) =>
        [alias, {pullRequest:{...facts(+number),viewerDidAuthor:false,...changes[number]}}]))}});

test("card facts distinguish confirmed values, missing fields, and a lower bound from an incomplete thread page", () => {
    const pulled = pullMarkFacts({ ...facts(), reviewRequests:requested({login:"Kit"},{name:"Workshop"}), reviewThreads:threads(3,97,true),
        autoMergeRequest:{enabledAt:"today"} }, "kit", 1000);
    assert.deepEqual(pulled, { state:"open", status:"fresh", review:"approved", approvalCount:2,
        approvedBy:["ONE","two"], changesBy:[], requested:["Kit","Workshop"], viewer:"kit", checks:"passed",
        unresolved:3, unresolvedMore:true, autoMerge:"on", checkedAt:1000, title:"Change 4" });
    for (const [decision, review] of [["REVIEW_REQUIRED","required"],["CHANGES_REQUESTED","changes"],[null,"none"],[undefined,"unknown"]]) {
        assert.equal(pullMarkFacts({...base(),reviewDecision:decision}, "kit", 0).review, review);
    }
    for (const [rollup, checks] of [[{state:"FAILURE"},"failing"],[{state:"ERROR"},"failing"],[{state:"PENDING"},"running"],
        [{state:"EXPECTED"},"running"],[null,"none"],[undefined,"unknown"],[{state:"something else"},"unknown"]]) {
        assert.equal(pullMarkFacts({...base(),statusCheckRollup:rollup}, "kit", 0).checks, checks);
    }
    for (const [connection, count, more] of [[threads(0),0,false],[threads(100,0,true),100,true],[undefined,null,false]]) {
        const marked = pullMarkFacts({...base(),isDraft:true,reviewThreads:connection}, "kit", 0);
        assert.deepEqual([marked.state,marked.unresolved,marked.unresolvedMore,marked.autoMerge,marked.requested],["draft",count,more,"unknown",null]);
    }
    assert.equal(pullMarkFacts({...base(),isDraft:null},"kit",0),null);
});

test("own drafts and unready pulls get facts inside the existing calls and cannot enter Ready to merge", async () => {
    const draft = { ...base(5), isDraft: true }, unready = { ...facts(6), reviewDecision:"CHANGES_REQUESTED" };
    const {service,calls} = setup([page([base(),draft,base(6)]),detail([facts(),{...facts(5),isDraft:true},unready]),page([draft]),detail([{...facts(5),isDraft:true}])]);
    service.link([base().url, draft.url, unready.url]);
    assert.deepEqual(service.markFor(draft.url),{status:"first"});
    await service.refresh();
    assert.equal(calls.length,2);
    assert.match(calls[1][1],/reviewRequests\(first:20\)/); assert.match(calls[1][1],/reviewThreads\(first:100\)/);
    assert.deepEqual([service.markFor(draft.url).state,service.markFor(unready.url).review,service.get().items.map(i=>i.number)],["draft","changes",[4]]);
    service.link([draft.url]);
    await service.refresh();
    assert.equal(calls.filter(([,query])=>query.includes("nodes(ids")).length,2,"a draft-only page still gets its details");
    assert.deepEqual(service.get().items,[]);
});

test("new linked pulls use one bounded host batch at a time, never read an unsupported host, and keep final results", async () => {
    const calls = [], final = {40:{state:"MERGED"},41:{state:"CLOSED"}};
    const {service} = setup([], {host:"", readPullHosts:async()=>[host], readPullQuery:async (name, query)=>{
        calls.push([name,query]); return {stdout:JSON.stringify(query.includes("pullRequests(") ? page([]) : replyToLinks(query,final))};
    }});
    const links = Array.from({length:41},(_,i)=>base(i+1).url);
    await service.refresh();
    assert.equal(calls.length,1,"an empty link set does not read other people's pulls");
    service.link([...links,links[0].toLowerCase(),base(42).url.replace(host,"github.com"),"https://dev.azure.com/Team/Project/pull/42",
        `https://${host}/Team/Project/pull/42?wrong=1`, `https://${host}/../Project/pull/42`]);
    await setImmediate();
    assert.deepEqual(calls.slice(1).map(([name,q])=>[name,[...q.matchAll(/:repository/g)].length]),[[host,40],[host,1]]);
    assert.deepEqual([service.markFor(links[0]).review,service.markFor(links[39]).state,service.markFor(links[40]).state],["approved","merged","closed"]);
    assert.equal(service.markFor("https://github.com/Team/Project/pull/42"),null,"a trusted host without a saved account stays number-only");
    assert.equal(service.markFor("https://dev.azure.com/Team/Project/pull/42"),null);
    await service.refresh();
    assert.equal([...calls.at(-1)[1].matchAll(/:repository/g)].length,39);
    service.link([]); await service.refresh();
    assert.match(calls.at(-1)[1],/pullRequests\(/,"unlinked pulls are no longer checked");
    service.link(links.slice(39)); await setImmediate();
    assert.equal(calls.length,6,"closed and merged results are not reread when a card reappears");
});

test("an explicit linked reader supplies other authors on that host without a duplicate call", async () => {
    const draft = {...base(5),isDraft:true};
    const {service,calls} = setup([page([base(),draft]),detail([facts()]),page([draft])], {linkedHost:host});
    service.link([base().url,base(9).url,draft.url]);
    await service.refresh();
    assert.deepEqual([calls.length,service.markFor(base().url).review,service.markFor(base(9).url),service.markFor(draft.url)],[2,"approved",null,null]);
    assert.match(calls[1][1],/nodes\(ids:\["PR_4"\]\)/);
    await service.refresh();
    assert.deepEqual([calls.length,service.get().items,service.markFor(draft.url)],[3,[],null],"a draft-only list needs no own details on this host");
});

test("an explicit linked read failure appears in shared status without changing own readiness", async () => {
    const {service,calls} = setup([page([base()]),detail([facts()])], {linkedHost:host,now:()=>1000});
    const {number,repository,url} = base(8), card = { pr: { number, repo: repository.nameWithOwner, url } };
    const explicit = createPullUpdates(host, { pullUrl: c => c.pr.url, onChange() {}, onError() {}, now:()=>1000,
        readPullQuery: async () => { throw Object.assign(Error("private error"), {stderr:"HTTP 403"}); } });
    await service.refresh();
    explicit.read(card);
    assert.equal(service.status(explicit.status([card])).checkingLinked,true);
    await setImmediate();
    const {outcome,hosts} = service.status(explicit.status([card]));
    assert.deepEqual([outcome,hosts[0].linkedOnly,hosts[0].cause,service.get().items[0].status],["partial",true,"denied","ready"]);
    assert.equal(service.status(explicit.status([])).outcome,"ok","a link no longer on the board does not keep its warning");
    assert.equal(calls.length,2);
});

test("own readiness expires while a slow linked read is still running", async () => {
    let clock = 1000, ownReads = 0, linkedReads = 0, finishLinked;
    const linked = base(8).url, wait = new Promise(resolve=>{finishLinked=resolve;});
    const {service} = setup([], { now:()=>clock, pullLifetime:1000, readPullQuery: async (_, query) => {
        if (query.includes("pullRequests(")) { ownReads++; return {stdout:JSON.stringify(page([base()]))}; }
        if (query.includes("nodes(ids:")) return {stdout:JSON.stringify(detail([facts()]))};
        if (++linkedReads === 1) await wait;
        return {stdout:JSON.stringify(replyToLinks(query))};
    } });
    service.link([linked]); const first = service.refresh(); await setImmediate();
    assert.deepEqual([service.get().items[0].status,linkedReads],["ready",1]);
    clock = 2000;
    assert.deepEqual([service.get().items[0].status,service.get().items[0].pending],["unconfirmed",true]);
    const second = service.refresh(); await setImmediate();
    assert.deepEqual([service.get().items[0].status,ownReads,linkedReads],["ready",2,1]);
    const third = service.refresh(); await setImmediate();
    finishLinked();
    await Promise.all([first,second,third]);
    assert.deepEqual([ownReads,linkedReads,service.markFor(linked).review],[3,2,"approved"],"overlapping refreshes share one queued linked recheck");
});

test("the shared own snapshot deadline does not change what time each page was checked", async () => {
    let clock = 1000, finishPage;
    const later = new Promise(resolve=>{finishPage=resolve;});
    const {service} = setup([page([base()],"next"),detail([facts()]),page([base(5)]),later],{now:()=>clock,pullLifetime:1000});
    const pending = service.refresh(); await setImmediate();
    clock = 1200; finishPage(detail([facts(5)])); await pending;
    clock = 2000;
    assert.equal(service.status().expiresAt,2200);
    assert.deepEqual([service.markFor(base().url).review,service.markFor(base().url).checkedAt,service.markFor(base(5).url).checkedAt],["approved",1000,1200]);
    service.setLifetime(5000);
    clock = 2200;
    assert.deepEqual(service.markFor(base().url),{status:"unconfirmed",checkedAt:1000},"extending the timing does not revive a snapshot");
});

test("display facts survive an in-flight recheck, lose certainty on failure and recover without changing ready rows", async () => {
    let clock = 1000, complete, completeLinked;
    const linked = base(8).url;
    const replies = [page([base()]),detail([facts()]),replyToLinks(`r0:repository(owner:"Team",name:"Project"){pullRequest(number:8)`)];
    const {service} = setup(replies,{now:()=>clock, pullLifetime:1000});
    service.link([linked]); await service.refresh();
    clock = 2000;
    const error = Object.assign(Error("blocked"),{stderr:"HTTP 403: private failure"});
    replies.push(new Promise(resolve=>{complete=resolve;}),detail([facts()]),new Promise(resolve=>{completeLinked=resolve;}));
    const pending = service.refresh();
    assert.deepEqual([service.markFor(linked).review, service.get().items[0].pending],["approved",true]);
    complete(page([base()])); await setImmediate();
    assert.deepEqual([service.get().items[0].status,service.status().checkingLinked,service.markFor(linked).review],["ready",true,"approved"]);
    completeLinked(error); await pending;
    assert.deepEqual(service.markFor(linked),{status:"unconfirmed",checkedAt:1000});
    assert.deepEqual([service.get().items[0].status,service.markFor(base().url).checks],["ready","passed"]);
    assert.deepEqual(service.status().hosts.map(h=>[h.failure,h.cause,h.linkedOnly]),[["list","denied",true]]);
    assert.doesNotMatch(JSON.stringify(service.get()), /private failure/);
    clock = 2500;
    replies.push(page([base()]),detail([facts()]),{data:{viewer:account,r0:{pullRequest:{...facts(8),reviewDecision:"CHANGES_REQUESTED"}}}});
    await service.refresh();
    assert.deepEqual([service.markFor(linked).review,service.status().hosts[0].failure],["changes",""]);
    clock = 3500;
    assert.deepEqual(service.markFor(linked),{status:"unconfirmed",checkedAt:2500},"expired data is not confirmed without a fresh read");
    replies.push(Error("offline")); await service.refresh();
    assert.deepEqual(service.markFor(base().url),{status:"unconfirmed",checkedAt:2500});
    assert.equal(service.get().items[0].stale,true);
});

for (const source of ["host", "discovery"]) test(`${source} recovery does not confirm linked marks before their own successful read`, async () => {
    const url = base(8).url;
    let clock = 1000, failed = false, finish, linkedReads = 0;
    const wait = new Promise(resolve=>{finish=resolve;});
    const {service} = setup([], { host:"", now:()=>clock, pullLifetime:1000, readPullHosts:async()=>{
        if (failed && source === "discovery") throw Error("account file unavailable");
        return [host];
    }, readPullQuery:async (_,query)=>{
        if (query.includes("pullRequests(")) {
            if (failed && source === "host") throw Error("host unavailable");
            return {stdout:JSON.stringify(page([base()]))};
        }
        if (query.includes("nodes(ids:")) return {stdout:JSON.stringify(detail([facts()]))};
        const next = ++linkedReads > 1;
        if (next) await wait;
        return {stdout:JSON.stringify(replyToLinks(query,next ? {8:{reviewDecision:"CHANGES_REQUESTED"}} : {}))};
    } });
    service.link([url]); await service.refresh();
    assert.equal(service.markFor(url).review,"approved");
    clock = 2000; failed = true; await service.refresh();
    assert.deepEqual(service.markFor(url),{status:"unconfirmed",checkedAt:1000});
    clock = 2100; failed = false;
    const recovery = service.refresh(); await setImmediate();
    assert.deepEqual([service.get().items[0].status,service.status().checkingLinked,service.markFor(url)],
        ["ready",true,{status:"unconfirmed",checkedAt:1000}]);
    finish(); await recovery;
    assert.deepEqual([service.markFor(url).review,service.markFor(url).checkedAt],["changes",2100]);
});

for (const [cause, error] of [
    ["denied", Object.assign(Error("private details"), { stderr:"HTTP 403" })],
    ["timeout", Object.assign(Error("private details"), { killed:true, signal:"SIGTERM", stdout:"not a complete reply" })]
]) test(`a draft details ${cause} appears in Board updates and leaves confirmed rows ready`, async () => {
    const draft = {...base(5),isDraft:true};
    const {service} = setup([page([base()],"next"),detail([facts()]),page([draft]),error,
        page([base(),draft]),detail([facts(),{...facts(5),isDraft:true}])],{now:()=>1000});
    await service.refresh();
    assert.equal(service.status().outcome,"ok","an unlinked draft cannot create a linked warning");
    service.link([draft.url]); await setImmediate();
    const status = service.status();
    assert.deepEqual([status.outcome,status.hosts[0].linkedOnly,status.hosts[0].cause],["partial",true,cause]);
    assert.doesNotMatch(JSON.stringify(status),/private/);
    assert.deepEqual([service.get().items.map(item=>[item.number,item.status]),service.markFor(draft.url).status],[[[4,"ready"]],"unconfirmed"]);
    await service.refresh();
    assert.deepEqual([service.status().outcome,service.markFor(draft.url).state],["ok","draft"]);
});

test("an own details failure affecting readiness is reported even without a linked card", async () => {
    const response = detail([facts(),facts(5)]);
    response.errors = [{path:["nodes",0,"statusCheckRollup"],type:"FORBIDDEN"}];
    const {service} = setup([page([base(),base(5)]),response]);
    await service.refresh();
    const status=service.status();
    assert.deepEqual([status.outcome,status.hosts[0].linkedOnly,status.hosts[0].partialReadiness,status.hosts[0].cause],["partial",false,true,"denied"]);
    assert.deepEqual(service.get().items.map(item=>[item.number,item.status]),[[5,"ready"],[4,"unconfirmed"]]);
});

test("removing the last failed linked pull publishes the cleared Board updates warning", async () => {
    const url = base(8).url, {service,changes} = setup([page([]),Error("forbidden")]);
    service.link([url]); await service.refresh();
    assert.equal(service.status().outcome,"partial");
    const before=changes.length;
    service.link([]);
    await setImmediate();
    assert.deepEqual([service.status().outcome,changes.length],["ok",before+1]);
    service.link([]); await setImmediate();
    assert.equal(changes.length,before+1,"the same board cannot repeatedly trigger another update");
});

test("saved timing can shorten a linked mark's deadline but cannot revive an expired approval", async () => {
    const url=base(8).url, linked=replyToLinks('r0:repository(owner:"Team",name:"Project"){pullRequest(number:8)');
    let clock=1000;
    const {service} = setup([page([]),linked,page([]),linked],{now:()=>clock,pullLifetime:2000});
    service.link([url]); await service.refresh();
    clock=2500; service.setLifetime(1000);
    assert.deepEqual(service.markFor(url),{status:"unconfirmed",checkedAt:1000});
    service.setLifetime(5000);
    assert.deepEqual(service.markFor(url),{status:"unconfirmed",checkedAt:1000});
    await service.refresh();
    assert.deepEqual([service.markFor(url).review,service.markFor(url).checkedAt],["approved",2500]);
});

test("partial linked failures keep safe facts and the recorded cause until that pull recovers", async () => {
    const [a,b] = [8,9].map(n=>base(n).url);
    const body = {data:{viewer:account,r0:{pullRequest:facts(8)},r1:{pullRequest:facts(9)}},
        errors:[{path:["r0","pullRequest","statusCheckRollup","state"],type:"FORBIDDEN",message:"private details"}]};
    const denied = Object.assign(Error("partial reply"),{stdout:JSON.stringify(body)});
    const {service} = setup([page([]),denied,page([]),{data:body.data}],{now:()=>1000});
    service.link([a,b]); await service.refresh();
    assert.deepEqual([service.markFor(a).checks,service.markFor(a).review,service.markFor(b).checks],["unknown","approved","passed"]);
    const status = service.status();
    assert.deepEqual([status.outcome,status.hosts[0].linkedOnly,status.hosts[0].cause],["partial",true,"denied"]);
    assert.doesNotMatch(JSON.stringify(status),/private/);
    await service.refresh();
    assert.deepEqual([service.markFor(a).checks,service.status().outcome],["passed","ok"]);
});

test("a missing or denied linked field cannot supply a fact from another pull", async () => {
    const partial = {data:{viewer:account,r0:{pullRequest:facts(8)},r1:{pullRequest:facts(8)},r2:{pullRequest:null}},
        errors:[{path:["r0","pullRequest","statusCheckRollup","state"]}]};
    const {service} = setup([page([]),partial],{now:()=>1000});
    const [a,b,c] = [8,9,10].map(n=>base(n).url);
    service.link([a,b,c]); await service.refresh();
    assert.equal(service.markFor(a).checks,"unknown");
    assert.equal(service.markFor(a).review,"approved","an unaffected field is still confirmed");
    for (const url of [b,c]) assert.deepEqual(service.markFor(url),{status:"unconfirmed",checkedAt:0});
    assert.equal(service.status().hosts[0].linkedOnly,true);
});

test("linked facts are checked for the newly selected account and removed when no account remains", async () => {
    let active = [host], viewer = account, stamp = 1000, fail = false, batchCalls = 0;
    const url = base(8).url;
    const {service} = setup([], {host:"",now:()=>stamp,readPullHosts:async()=>active,readPullQuery:async (_host,query)=>{
        if (query.includes("pullRequests(")) {
            const response = page([]); response.data.viewer = { ...response.data.viewer, ...viewer };
            return {stdout:JSON.stringify(response)};
        }
        batchCalls++;
        if (fail) throw Object.assign(Error("Cannot run GitHub CLI"),{syscall:"spawn gh",code:"EACCES"});
        const response = replyToLinks(query);
        response.data.viewer = viewer;
        return {stdout:JSON.stringify(response)};
    }});
    service.link([url]); await service.refresh();
    assert.deepEqual([service.markFor(url).viewer,batchCalls],[account.login,1]);
    viewer = {id:"new_account",login:"kit"}; stamp = 2000; fail = true;
    await service.refresh();
    assert.deepEqual(service.markFor(url),{status:"unconfirmed",checkedAt:0},"the earlier account's facts do not survive an account change");
    assert.deepEqual([service.status().hosts[0].cause,service.status().hosts[0].linkedOnly],["start",true]);
    active = []; await service.refresh();
    assert.equal(service.markFor(url),null,"having no signed-in host leaves only the number");
    assert.equal(service.status().outcome,"account");
    assert.equal(batchCalls,2);
});

test("closing while a linked command is in flight does not publish its result", async () => {
    let finish;
    const {service,changes} = setup([page([]),new Promise(resolve=>{finish=resolve;})]);
    const url = base(8).url;
    await service.refresh();
    service.link([url]); await setImmediate();
    assert.equal(service.status().checkingLinked,true);
    service.close(); const count = changes.length;
    finish({data:{viewer:account,r0:{pullRequest:facts(8)}}}); await setImmediate();
    assert.equal(service.markFor(url),null);
    assert.equal(changes.length,count);
});

for (const [label, change] of [
    ["draft", { isDraft: true }], ["closed", { state: "MERGED" }], ["other author", { viewerDidAuthor: false }],
    ["different URL", { url: base().url.replace(host, "other.ghe.com") }], ["auto-merge", { autoMergeRequest: { enabledAt: "today" } }],
    ["queued", { isInMergeQueue: true }], ["conflicts", { mergeable: "CONFLICTING" }], ["behind", { mergeStateStatus: "BEHIND" }],
    ["blocked", { mergeStateStatus: "BLOCKED" }], ["changes requested", { reviewDecision: "CHANGES_REQUESTED" }],
    ["waiting for review", { reviewDecision: "REVIEW_REQUIRED" }], ["checks pending", { statusCheckRollup: { state: "PENDING" } }],
    ["checks failed", { statusCheckRollup: { state: "FAILURE" } }], ["cannot merge", { repository: { ...base().repository, viewerPermission: "READ" } }],
    ["archived repository", { repository: { ...base().repository, isArchived:true } }],
]) test(`confirmed exclusion: ${label}`, async () => {
    const { service } = setup([page([base()]), detail([{ ...facts(), ...change }])]);
    await service.refresh(); assert.deepEqual(service.get().items, []);
});

for (const [label, change, key, expected, warning] of [
    ["checks missing", { statusCheckRollup: undefined }, "checks", "unknown", /checks/i],
    ["review permission missing", { reviewDecision: undefined }, "review", "unknown", /review/i],
    ["approval list cut short", { latestOpinionatedReviews: { nodes: [review("one")], pageInfo: { hasNextPage: true } } }, "approvalCount", null, /approval/i],
    ["unknown reviewer", { latestOpinionatedReviews: { nodes: [review(null)], pageInfo: { hasNextPage: false } } }, "approvalCount", null, /approval/i],
    ["contradictory reviews", { latestOpinionatedReviews: { nodes: [review("one"),review("one","DISMISSED")], pageInfo: { hasNextPage: false } } }, "approvalCount", null, /approval/i],
    ["auto-merge unreadable", { autoMergeRequest: undefined }, "autoMerge", "unknown", /auto-merge/i],
    ["mergeability unknown", { mergeable: "UNKNOWN" }, "status", "unconfirmed", /merge/i],
    ["queue state unreadable", { isInMergeQueue: undefined }, "status", "unconfirmed", /queue/i],
    ["repository permission unknown", { repository: { nameWithOwner: "Team/Project" } }, "status", "unconfirmed", /permission/i],
]) test(`own open pull remains visible but not counted as ready: ${label}`, async () => {
    const { service } = setup([page([base()]), detail([{ ...facts(), ...change }])]);
    await service.refresh(); const [item] = service.get().items;
    assert.equal(item.status, "unconfirmed"); assert.equal(item[key], expected); assert.match(item.warning, warning);
});

test("no required review or reported checks differs from passing checks and approval", async () => {
    const { service } = setup([page([base()]), detail([{ ...facts(), reviewDecision: null, statusCheckRollup: null,
        latestOpinionatedReviews: { nodes: [], pageInfo: { hasNextPage: false } } }])]);
    await service.refresh(); const [item] = service.get().items;
    assert.deepEqual([item.status, item.checks, item.review, item.approvalCount], ["ready","none","not-required",0]);
});

test("count reviewers across pages, but never mix accounts, revisions, incomplete pages or unavailable responses", async () => {
    const first = { ...facts(), latestOpinionatedReviews:{nodes:Array.from({length:100},(_,i)=>review(`reviewer-${i}`)),pageInfo:{hasNextPage:true,endCursor:"more"}} };
    const last = {...facts(), latestOpinionatedReviews:{nodes:[review("reviewer-99"),review("last")], pageInfo:{hasNextPage:false}}};
    for (const [response, expected] of [
        [{data:{viewer:account,node:last}},101],
        [{data:{viewer:account,node:{...last,headRefOid:"different"}}},null],
        [{data:{viewer:account,node:{...last,latestOpinionatedReviews:null}}},null],
        [{data:{viewer:account,node:first}},null],
        [Error("unavailable"),null],
        [{data:{viewer:{id:"other"},node:last}},"no-account"],
    ]) {
        const { service, calls } = setup([page([base()]),detail([first]),response]);
        await service.refresh(); assert.equal(calls.length,3); assert.match(calls[2][1],/after:"more"/);
        const result = service.get();
        if (expected === "no-account") { assert.equal(result.items.length,0); assert.match(result.notices[0].message,/account/); }
        else { assert.equal(result.items[0].approvalCount,expected); assert.equal(result.items[0].status,expected===null?"unconfirmed":"ready"); }
    }
});

test("partially denied fields never turn null into auto-merge off or no checks; other pulls keep their facts", async () => {
    const response = detail([facts(), facts(5)]);
    response.errors = [{ path: ["nodes",0,"autoMergeRequest"], message: "private error" }];
    const { service } = setup([page([base(), base(5)]), response]);
    await service.refresh(); const [ready, uncertain] = service.get().items;
    assert.equal(ready.number, 5); assert.equal(uncertain.number, 4); assert.equal(uncertain.autoMerge, "unknown");
    assert.doesNotMatch(JSON.stringify(service.get()), /private error/);
});

test("unreadable detail query does not discard an identified viewer's pull", async () => {
    const { service } = setup([page([base()]), Error("Unavailable")]);
    await service.refresh(); assert.deepEqual(service.get().items.map(p => p.status), ["unconfirmed"]);
});

test("the command's partial JSON on failure is still read, with only the denied fields unknown", async () => {
    const response = detail([facts()]);
    response.errors = [{path:["nodes",0,"statusCheckRollup","state"]}];
    const { service } = setup([page([base()]), Object.assign(Error("partial"), {stdout:JSON.stringify(response)})]);
    await service.refresh(); const [item] = service.get().items;
    assert.equal(item.status,"unconfirmed"); assert.equal(item.checks,"unknown"); assert.equal(item.approvalCount,2);
});

test("do not pair readiness with another pull after its ID or destination changes", async () => {
    const { service } = setup([page([base(),base(5)]), detail([{...facts(),id:"other"}, {...facts(5),url:base(6).url}])]);
    await service.refresh(); assert.deepEqual(service.get().items, []);
});

test("a host without confirmed account access, changed account, or an incomplete list never reports an empty success", async () => {
    for (const replies of [[Error("secret detail")], [{ data: { viewer: {} } }], [page([base()]), { data: { viewer: { id: "another" }, nodes: [facts()] } }],
        [{ data: { viewer: account } }], [page([], "repeated"), page([], "repeated")], [page([null])],
        [page([{...base(),isDraft:null}])], [page([{...base(),url:base().url+"?next=offsite"}])]]) {
        const { service } = setup(replies);
        await service.refresh(); assert.deepEqual(service.get().items, []);
        const [notice] = service.get().notices; assert.equal(notice.host, host); assert.ok(notice.message); assert.doesNotMatch(notice.message, /secret detail/);
    }
});

test("only trusted GitHub hosts are queried; unsupported access has a next step and starts no sign-in", async () => {
    for (const name of ["", "dev.azure.com", "unapproved.test", "https://github.com", "github.com/path", "127.0.0.1"]) {
        const { service, calls } = setup([], { host: name }); await service.refresh(); assert.equal(calls.length, 0);
        assert.ok(service.get().notices[0].message);
    }
    for (const name of ["github.com", "example.ghe.com", "git.example.test"]) {
        const { service, calls } = setup([page([])], { host: name, extraHost: "git.example.test" });
        await service.refresh(); assert.deepEqual(calls.map(c => c[0]), [name]); assert.deepEqual(service.get(), { items: [], notices: [] });
    }
    const { service } = setup([], { readPullQuery: null }); await service.refresh();
    assert.equal(service.get().notices[0].message, "Control Tower did not find the GitHub command line.");
});

test("default discovery combines active saved cloud hosts, deduplicates them and keeps a failed host separate", async () => {
    const calls = [];
    const { service } = setup([], { host:"", readPullHosts:async()=>["GITHUB.COM",host,host,"dev.azure.com","unapproved.test"],
        readPullQuery:async (name,query)=>{
            calls.push([name,query]);
            if(name==="github.com") throw Error("private account failure");
            return {stdout:JSON.stringify(query.includes("pullRequests(")?page([base()]):detail([facts()]))};
        } });
    await service.refresh();
    assert.deepEqual(calls.map(c=>c[0]),["github.com",host,host]);
    assert.equal(service.get().items[0].host,host);
    assert.equal(service.get().notices[0].host,"github.com");
    assert.doesNotMatch(JSON.stringify(service.get()),/private account failure/);
});

const startError = code => Object.assign(Error("authentication"), {code, syscall:"spawn C:\\Tools\\gh.exe"});
for (const code of ["EACCES","ENOENT","EPERM","UNKNOWN"]) test(`failureCause identifies ${code} during command startup`, () => {
    assert.equal(failureCause(startError(code)), "start");
});
test("a saved host records a command start failure without exposing the path or misreporting authentication", async () => {
    const error = startError("EACCES");
    const {service} = setup([error], {host:"", readPullHosts:async()=>[host]});
    await service.refresh();
    assert.equal(service.status().hosts[0].cause, "start");
    assert.doesNotMatch(service.get().notices[0].message, /C:\\|authentication/);
});
test("numeric exit codes and file reads do not mean the GitHub command line could not start", () => {
    assert.equal(failureCause({code:1, syscall:"spawn gh"}), "");
    assert.equal(failureCause({code:"ENOENT", syscall:"open", message:"authentication"}), "auth");
});
for (const step of ["details","reviews"]) test(`a command that stops launching during ${step} still names the failed host`, async () => {
    const replies = [page([base()])];
    if (step === "reviews") replies.push(detail([{...facts(),latestOpinionatedReviews:{nodes:[],pageInfo:{hasNextPage:true,endCursor:"more"}}}]));
    replies.push(Object.assign(Error("spawn gh"), {code:"ENOENT",syscall:"spawn gh"}));
    const {service} = setup(replies);
    await service.refresh();
    assert.equal(service.status().hosts[0].cause,"start");
});

for(const [label,readPullHosts,pattern] of [
    ["no supported account",async()=>["dev.azure.com","private.example.test"],/No active signed-in/],
    ["no account",async()=>[],/No active signed-in/],
    ["failed saved-host read",async()=>{throw Error("private failure");},/Could not read/],
    ["malformed saved-host read",async()=>({hosts:[]}),/Could not read/],
    ["invalid host value",async()=>[null],/Could not read/],
]) test(`default discovery reports ${label} without querying any host`,async()=>{
    const {service,calls}=setup([],{host:"",readPullHosts});
    await service.refresh();assert.deepEqual(calls,[]);assert.match(service.get().notices[0].message,pattern);
    assert.doesNotMatch(service.get().notices[0].message,/private failure|checks are off/);
});

test("measuring times the existing discovery and batch with closed outcomes and counts, adds no GitHub call, and stops when cleared",async()=>{
    const seen=[],measure=(kind,ms,counts)=>seen.push([kind,ms>=0,counts]);
    const plain=setup([page([base(6)]),detail([facts(6)])],{host:"",readPullHosts:async()=>[host]});
    await plain.service.refresh();
    const {service,calls}=setup([page([base(6)]),detail([facts(6)]),new Error("private failure")],{host:"",readPullHosts:async()=>[host],measure});
    await service.refresh();
    assert.equal(calls.length,plain.calls.length);
    assert.deepEqual(seen,[["github.discovery",true,{outcome:"ok"}],["github.batch",true,{outcome:"ok",streams:1,results:1}]]);
    assert.doesNotMatch(JSON.stringify(seen),/ghe|github\.com|Team|private/);
    service.close(); seen.length=0;
    const failing=setup([],{host:"",readPullHosts:async()=>{throw Error("private failure");},measure});
    await failing.service.refresh(); assert.deepEqual(seen,[["github.discovery",true,{outcome:"failed"}]]);
    const none=setup([],{host:"",readPullHosts:async()=>[],measure}); seen.length=0;
    await none.service.refresh(); assert.deepEqual(seen,[["github.discovery",true,{outcome:"empty"}]]);
    const broken=setup([new Error("private failure")],{host:"",readPullHosts:async()=>[host],measure}); seen.length=0;
    broken.service.setMeasure(null); await broken.service.refresh(); assert.deepEqual(seen,[]);
    broken.service.setMeasure(measure); await broken.service.refresh();
    assert.deepEqual(seen.map(s=>[s[0],s[2].outcome]),[["github.discovery","ok"],["github.batch","failed"]]);
});

test("an explicit override never discovers or reads a different saved host",async()=>{
    const {service,calls}=setup([page([])],{readPullHosts:()=>assert.fail("override must not discover")});
    await service.refresh();assert.deepEqual(calls.map(c=>c[0]),[host]);
});

test("closing during discovery prevents host queries and updates; the pending discovery is shared",async()=>{
    let release,reads=0;
    const {service,calls,changes}=setup([],{host:"",readPullHosts:()=>{reads++;return new Promise(resolve=>{release=resolve;});}});
    const pending=service.refresh();assert.equal(service.refresh(),pending);service.close();
    release([host]);await pending;
    assert.equal(reads,1);assert.deepEqual(calls,[]);assert.deepEqual(changes,[]);
});

test("an invalid target, wrong number, wrong repository and a pull from another host cannot be opened", async () => {
    const { service } = setup([page([base()]), detail([facts()])]); await service.refresh();
    const opened = [], native = createActions({ platform: "linux", git: null, gh: null, terminal: null, openExternal: value => opened.push(value) });
    const [item] = service.get().items;
    for (const value of [undefined, {...item, number: 5}, {...item, repo: "../Project"}, {...item,id:"bad"}, {...item,url:item.url+"?go=other"},
        {...item,url:"https://another.test/somewhere"}]) await assert.rejects(() => native.openReadyPull(value, host));
    await assert.rejects(() => native.openReadyPull(item, "another.ghe.com"));
    await native.openReadyPull(item, host); assert.deepEqual(opened, [item.url]);
});

test("reads coalesce, cache for five minutes, keep failed reads explicitly unknown and stop publishing when closed", async () => {
    let stamp = 0, release;
    const replies = [page([base()]), detail([facts()]), Error("no access")];
    const { service, calls, changes } = setup(replies, { now: () => stamp });
    assert.match(service.get().notices[0].message, /checking/i);
    await Promise.all([service.refresh(), service.refresh()]); assert.equal(calls.length, 2); assert.equal(service.get().items.length, 1);
    stamp = 299999; service.get(); assert.equal(calls.length, 2);
    stamp++; const checking=service.get();
    assert.equal(checking.notices[0].kind,"checking");
    assert.deepEqual(checking.items.map(p=>[p.status,p.pending,p.previousStatus,p.checks,p.review,p.approvalCount,p.autoMerge]),
        [["unconfirmed",true,"ready","unknown","unknown",null,"unknown"]]);
    await service.refresh(); const failed=service.get();
    assert.equal(failed.notices[0].kind,"error");
    assert.deepEqual(failed.items.map(p=>[p.status,p.pending,p.stale]),[["unconfirmed",false,true]]);
    assert.equal(calls.length, 3); assert.equal(changes.length, 4);
    replies.push(page([base()]),detail([facts()]));
    const retry=service.refresh();assert.equal(service.get().items[0].pending,true);await retry;
    assert.deepEqual([service.get().items[0].status,service.get().items[0].previousStatus],["ready",undefined]);
    replies.push(page([]));await service.refresh();assert.deepEqual(service.get(),{items:[],notices:[]});
    const running = setup([], { readPullQuery: () => new Promise(resolve => { release = resolve; }) });
    const waiting = running.service.refresh(); await Promise.resolve(); assert.equal(running.changes.length,1);
    running.service.close(); release({stdout:JSON.stringify(page([]))}); await waiting;
    assert.equal(running.changes.length, 1); running.service.get(); assert.equal(running.changes.length, 1);
});

test("readiness never carries over: before the first read, after account failures, after a not-ready result, or after a reconnect",async()=>{
    let hosts=[host];
    const options={host:"",readPullHosts:async()=>{if(hosts instanceof Error)throw hosts;return hosts;}};
    const {service}=setup([page([base()]),detail([facts()]),page([base()]),detail([{...facts(),mergeable:"UNKNOWN"}])],options);
    const ready=()=>service.get().items.filter(p=>p.status==="ready").length;
    assert.equal(ready(),0,"nothing is ready before the first read finishes");
    await service.refresh(); assert.equal(ready(),1);
    hosts=Error("no account file");
    for (const round of [1,2]) {
        await service.refresh();
        assert.deepEqual(service.get().items.map(p=>[p.status,p.previousStatus,p.stale,p.checks]),[["unconfirmed","ready",true,"unknown"]],`account failure ${round}`);
    }
    hosts=[host]; await service.refresh();
    assert.deepEqual(service.get().items.map(p=>[p.status,p.previousStatus]),[["unconfirmed",undefined]],"a finished not-ready check drops the earlier ready result");
    service.close(); assert.deepEqual(service.get().items,[]);
    const again=setup([page([])],options).service, first=again.refresh();
    assert.deepEqual(again.get().items,[],"a new connection starts with no earlier readiness"); await first;
});

test("a failed host keeps only its own unknown records while successful hosts replace theirs",async()=>{
    let failed=false;
    const {service}=setup([],{host:"",readPullHosts:async()=>[host,"github.com"],readPullQuery:async(name,query)=>{
        if(failed && name===host)throw Error("unavailable");
        const row=n=>({...n,url:n.url.replace(host,name)});
        return {stdout:JSON.stringify(query.includes("pullRequests(")?page(failed?[]:[row(base())]):detail([row(facts())]))};
    }});
    await service.refresh();assert.equal(service.get().items.length,2);
    failed=true;await service.refresh();
    assert.deepEqual(service.get().items.map(p=>[p.host,p.status,p.stale]),[[host,"unconfirmed",true]]);
    assert.deepEqual(service.get().notices.map(n=>[n.host,n.kind]),[[host,"error"]]);
});

test("status keeps the last attempt, last success and current failure for discovery and for each host, with recorded causes only",async()=>{
    let clock=1000, hostsReply=[host,"github.com"], failing=null;
    const {service}=setup([],{host:"",now:()=>clock,readPullHosts:async()=>{if(hostsReply instanceof Error)throw hostsReply;return hostsReply;},readPullQuery:async(name,query)=>{
        if(failing && name===host)throw failing;
        const row=n=>({...n,url:n.url.replace(host,name)});
        return {stdout:JSON.stringify(query.includes("pullRequests(")?page([row(base())]):detail([row(facts())]))};
    }});
    assert.deepEqual(service.status(),{outcome:null,pending:false,discovery:{attemptAt:0,successAt:0,failure:false,cause:""},hosts:[],checkedAt:0,expiresAt:0,lifetime:300000});
    const first=service.refresh(); assert.equal(service.status().pending,true); await first;
    const healthy={attemptAt:1000,successAt:1000,failure:"",cause:""};
    assert.deepEqual(service.status(),{outcome:"ok",pending:false,discovery:{attemptAt:1000,successAt:1000,failure:false,cause:""},
        hosts:[{name:"github.com",...healthy},{name:host,...healthy}],checkedAt:1000,expiresAt:301000,lifetime:300000});
    clock=2000; failing=Object.assign(Error("Command failed"),{killed:true,signal:"SIGTERM",stderr:"secret output"});
    const second=service.refresh(); assert.equal(service.status().outcome,"ok","a check in progress never clears or replaces the last outcome"); await second;
    let status=service.status();
    assert.equal(status.outcome,"partial"); assert.equal(status.checkedAt,1000);
    assert.deepEqual(status.hosts,[{name:"github.com",attemptAt:2000,successAt:2000,failure:"",cause:""},{name:host,attemptAt:2000,successAt:1000,failure:"account",cause:"timeout"}]);
    assert.ok(!JSON.stringify(status).includes("secret"),"raw command output never reaches the status");
    for(const [error,cause] of [[Object.assign(Error("Command failed"),{stderr:"HTTP 401: Bad credentials"}),"auth"],[Error("gh: authentication required"),"auth"],
        [Object.assign(Error("Command failed"),{stderr:"HTTP 403: Resource not accessible"}),"denied"],[Error("Forbidden"),"denied"],[Error("unavailable"),""],[Object.assign(Error("x"),{code:1}),""]]){
        failing=error; await service.refresh(); assert.equal(service.status().hosts[1].cause,cause,error.stderr||error.message);
    }
    clock=3000; failing=null; hostsReply=Object.assign(Error("Command failed"),{stderr:"HTTP 401"});
    await service.refresh(); status=service.status();
    assert.deepEqual([status.outcome,status.discovery],["discovery",{attemptAt:3000,successAt:2000,failure:true,cause:"auth"}]);
    assert.equal(status.hosts.length,2,"a failed discovery keeps the hosts it last knew without inventing new ones");
    hostsReply=Error("unknown"); await service.refresh(); assert.equal(service.status().discovery.cause,"","a generic account-read failure records no cause");
    hostsReply=[]; await service.refresh(); status=service.status();
    assert.deepEqual([status.outcome,status.discovery.failure,status.hosts],["account",false,[]]);
});

test("status reports configuration limits without reading, and the saved lifetime decides when a result expires",async()=>{
    for(const [options,outcome] of [[{host:"dev.azure.com"},"unsupported"],[{host:"example.com"},"untrusted"],[{readPullQuery:null},"cli"],[{host:"",readPullHosts:null},"cli"]]){
        const {service,calls}=setup([],options); await service.refresh(); service.get();
        assert.equal(service.status().outcome,outcome,outcome); assert.equal(calls.length,0);
    }
    let clock=0; const {service,calls}=setup([page([]),page([])],{now:()=>clock,pullLifetime:1000});
    await service.refresh(); let status=service.status();
    assert.deepEqual([status.outcome,status.lifetime,status.expiresAt,status.hosts.map(h=>h.name)],["ok",1000,1000,[host]]);
    clock=999; service.get(); assert.equal(calls.length,1);
    clock=1000; service.get(); assert.equal(calls.length,2,"an expired result asks for a new check when read"); assert.equal(service.status().pending,true);
    const failing=setup([Error("unavailable")]); await failing.service.refresh();
    assert.deepEqual([failing.service.status().outcome,failing.service.status().discovery.attemptAt],["failed",0],"one host that fails is not partly checked, and a single host is never discovered");
});

test("a changed result lifetime shortens the current expiry at once, and a longer one never keeps an old ready result past its original expiry",async()=>{
    let clock=0; const {service,calls}=setup([page([]),page([]),page([])],{now:()=>clock,pullLifetime:1000});
    service.setLifetime(500); assert.equal(service.status().expiresAt,0,"before the first read there is nothing to move");
    await service.refresh(); assert.equal(service.status().expiresAt,500);
    service.setLifetime(5000); assert.deepEqual([service.status().expiresAt,service.status().lifetime],[500,5000]);
    service.setLifetime(200); assert.equal(service.status().expiresAt,200);
    clock=200; service.get(); assert.equal(calls.length,2,"the shorter lifetime asks for a new check");
    await service.refresh(); assert.equal(service.status().expiresAt,400);
});
test("listeners hear that a check started and that it ended, so the board never keeps showing a finished check",async()=>{
    const seen=[]; let service; ({service}=setup([page([])],{onChange:()=>seen.push(service.status().pending)}));
    await service.refresh(); await setImmediate();
    assert.deepEqual(seen,[true,false]);
});
