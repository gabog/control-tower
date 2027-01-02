import test from "node:test";
import assert from "node:assert/strict";
import { startServer } from "./server.mjs";
import { troubleshooting } from "./troubleshooting.mjs";
import manifest from "../package.json" with { type: "json" };

const id = "39d6be05-8862-472d-9abd-9305e2c283e1";
async function setup(t, scan = () => {}, problems, appUpdate) {
    let cards = [{ id }]; const actionsTaken = [];
    const monitor = { getBoard: () => ({ cards }), subscribe: () => () => {}, scan, setPinned: () => {},
        searchMessages: (query, session) => ({ sessions: [{ id: session, hits: [{ excerpt: query }] }] }) };
    const server = await startServer({ monitor, problems, appUpdate, actions: { prepare: () => {}, flags: c => ({ ...c, actions: {} }), perform: (c, a) => {
        if (!c) throw new Error("Session no longer available."); actionsTaken.push(a);
    } } });
    t.after(() => server.close());
    const post = (route, body, origin = new URL(server.url).origin) => fetch(server.url + route, {
        method: "POST", headers: { Origin: origin, "content-type": "application/json", "x-monitor-request": "1" }, body: JSON.stringify(body) });
    return { url: server.url, post, actionsTaken, remove: () => { cards = []; } };
}
test("only the private address serves the operating board", async t => {
    const { url } = await setup(t);
    assert.equal((await fetch(new URL("/api/board", url))).status, 404);
    const board = await (await fetch(url + "api/board")).json();
    assert.deepEqual(board.cards, [{ id, actions: {} }]);
    assert.equal(board.appVersion, manifest.version);
    const updates = await fetch(url + "board-updates.js");
    assert.equal(updates.status, 200);
    assert.match(updates.headers.get("content-type"), /text\/javascript/);
    assert.equal((await fetch(url + "command-search.js")).status, 200, "Board updates can load the public command search locations");
    for (const file of ["timing-rows.js", "settings.css", "settings.js", "troubleshooting.js", "problem-record.js", "start-board.js", "sound-choice.js", "app-update-view.js"])
        assert.equal((await fetch(url + file)).status, 200, `Settings can load ${file}`);
});
test("the updater accepts only a current version action from the private window, never a URL, path or command", async t => {
    const calls = [];
    const { post, url } = await setup(t, undefined, undefined, (action, input) => {
        calls.push({ action, ...input });
        if (action === "notes") throw new Error("Private destination");
        return { supported: true, state: "downloading" };
    });
    const download = "api/app-update/download", version = "0.1.8", revision = 12, request = { version, revision };
    assert.equal((await fetch(url + download)).status, 404);
    assert.equal((await post(download, request, "https://example.test")).status, 403);
    for (const body of [{ ...request, url: "https://example.test" }, { ...request, path: "C:\\Setup.exe" }, { ...request, command: "launch" },
        { revision, version: null }, { revision, version: "older" }, { version }, { version, revision: "12" }, {}])
        assert.equal((await post(download, body)).status, 400);
    assert.equal((await post("api/app-update/cancel", request)).status, 400);
    assert.equal((await post("api/app-update/cancel", { revision: 0 })).status, 400);
    assert.equal((await post("api/app-update/check", { version })).status, 400);
    assert.equal((await post("api/app-update/unknown", {})).status, 400);
    assert.deepEqual(calls, []);
    assert.deepEqual(await (await post(download, request)).json(), { supported: true, state: "downloading" });
    assert.equal((await post("api/app-update/cancel", { revision })).status, 200);
    const refused = await post("api/app-update/notes", { version });
    assert.equal(refused.status, 400);
    assert.doesNotMatch(await refused.text(), /Private destination/);
    assert.deepEqual(calls, [{ action: "download", ...request }, { action: "cancel", revision }, { action: "notes", version }]);
});
test("problem reports accept reduced board errors only from this window and keep filesystem failures private", async t => {
    const seen = [], problems = troubleshooting({ ask(type, data) {
        if (type === "openProblems") throw new Error("Cannot open C:\\private\\logs");
        seen.push({ type, data });
        return { accepted: true };
    } });
    const { post, url } = await setup(t, undefined, problems);
    const route = "api/problems/event", event = { kind: "board-error", category: "type-error", frames: [{ file: "app.js", line: 8 }] };
    assert.equal((await fetch(url + route)).status, 404);
    assert.equal((await post(route, event, "https://example.org")).status, 403);
    for (const extra of [{ message: "title" }, { kind: "process-exit" }, { frames: [{ file: "main.mjs", line: 8 }] }, { code: "private" }])
        assert.equal((await post(route, { ...event, ...extra })).status, 400);
    assert.deepEqual(await (await post(route, event)).json(), { accepted: true });
    assert.deepEqual(seen, [{ type: "boardProblem", data: { problem: event } }]);
    const failure = await post("api/problems/folder", {});
    assert.equal(failure.status, 400);
    assert.doesNotMatch(await failure.text(), /private|logs/);
});
test("an incomplete preview that loses the displayed problem returns a conflict without report bytes", async t => {
    const current = { kind: "process-exit", process: "board", observedAtUtc: "2026-12-18T19:16:44.000Z" };
    let data = { latest: current };
    const { post } = await setup(t, undefined, troubleshooting({ ask: () => data }));
    assert.deepEqual((await (await post("api/problems/latest", {})).json()).latest, current);
    for (const latest of [null, { ...current, observedAtUtc: "2026-12-18T19:15:44.000Z" }]) {
        data = { incomplete: true, latest, performance: "off" };
        const response = await post("api/problems/preview", {});
        assert.equal(response.status, 409);
        assert.deepEqual(Object.keys(await response.json()), ["error"]);
    }
});

test("actions require the board origin and a session still present", async t => {
    const { post, remove, actionsTaken } = await setup(t), body = { action: "open-session", id };
    assert.equal((await post("api/action", body, "https://example.org")).status, 403);
    assert.equal((await post("api/action", body)).status, 200); remove();
    assert.equal((await post("api/action", body)).status, 400);
    assert.deepEqual(actionsTaken, ["open-session"]);
});
for(const override of ["github.com",""]) test(`ready pull actions use the current item's host with override ${override || "unset"}`, async t => {
    const pull = { id: "c".repeat(64), host:"github.com", url: "https://github.com/example/project/pull/42", sessionIds: [] };
    const opened = [], cards = [{ id }], snapshot = { items: [pull], notices: [] }, scans = [];
    const monitor = { getBoard: () => ({ cards, readyPulls: snapshot }), subscribe: () => () => {}, scan: () => scans.push("local") };
    const actions = { prepare() {}, flags: c => c, pullUrl: () => pull.url, openReadyPull: (...args) => opened.push(args) };
    const readyPulls = { get: () => snapshot, refresh: () => scans.push("host") };
    const server = await startServer({ monitor, actions, readyPulls, pullHost: override }); t.after(() => server.close());
    const origin = new URL(server.url).origin, route = "api/ready-pull/open";
    const post = (body, target = origin, path = route) => fetch(server.url + path, { method: "POST",
        headers: { Origin: target, "content-type": "application/json", "x-monitor-request": "1" }, body: JSON.stringify(body) });
    const board = await (await fetch(server.url + "api/board")).json();
    assert.deepEqual(board.readyPulls.items[0].sessionIds, [id]);
    assert.equal((await fetch(server.url + route)).status, 404);
    assert.equal((await post({id:pull.id},"https://example.net")).status,403);
    for (const body of [{id:pull.id, url:pull.url}, {url:pull.url}, {id:"unknown"}, {id:"d".repeat(64)}]) assert.equal((await post(body)).status,400);
    assert.deepEqual(await (await post({ id: pull.id })).json(), { ok:true, opened:true });
    snapshot.items = [];
    assert.equal((await post({ id:pull.id })).status,400);
    assert.deepEqual(opened, [[pull,"github.com"]]);
    assert.equal((await post({}, origin, "api/refresh")).status,200); assert.deepEqual(scans.sort(), ["host","local"]);
});
test("opening a session does not wait for a scan of every session", { timeout: 3000 }, async t => {
    const { post, actionsTaken } = await setup(t, () => new Promise(() => {}));
    const res = await post("api/action", { action: "open-session", id });
    assert.equal(res.status, 200);
    assert.deepEqual(actionsTaken, ["open-session"]);
});
test("display facts follow verified addresses and do not overwrite a newer override, a failed read or a recorded close", async t => {
    const urls = [1,2,3,4,5].map(number=>`https://github.com/sample/workshop/pull/${number}`);
    const fresh = (review,checkedAt) => ({status:"fresh",review,checkedAt});
    const unconfirmed = {status:"unconfirmed",checkedAt:3000};
    const cards = [["waiting","open",fresh("required",1000)],["working","open",fresh("changes",3000)],["archive","merged",fresh("required",1000)],
        ["done","open",fresh("required",1000)],["waiting","open",unconfirmed],["waiting","open",fresh("required",1000)]]
        .map(([lane,state,mark],i)=>({id:`c${i}`,lane,pr:{number:i+1,state,mark}}));
    const marks = new Map([[urls[0],fresh("approved",2000)],[urls[1],fresh("approved",2000)],[urls[2],fresh("changes",2000)],[urls[4],fresh("approved",2000)]]);
    const linked = [];
    const monitor = { getBoard:()=>({cards}), subscribe:()=>()=>{} };
    const actions = { prepare(){}, flags:c=>c, pullUrl:c=>urls[c.pr.number-1] };
    const readyPulls = { link: value=>linked.push(value), markFor: value=>marks.get(value) };
    const server = await startServer({monitor,actions,readyPulls}); t.after(()=>server.close());
    const drawn = (await (await fetch(server.url+"api/board")).json()).cards;
    assert.deepEqual(linked,[[urls[0],urls[1],urls[3],urls[4]]],"recorded terminal pulls and unverified addresses are not queued");
    assert.deepEqual(drawn.map(c=>[c.lane,c.pr.state,c.pr.mark]),[
        ["waiting","open",fresh("approved",2000)],["working","open",fresh("changes",3000)],["archive","merged",fresh("required",1000)],
        ["done","open",fresh("required",1000)],["waiting","open",unconfirmed],["waiting","open",fresh("required",1000)]]);
    assert.equal(cards[0].pr.mark.review,"required","adding a display mark does not mutate the monitor's card");
});
test("a newer linked mark survives an own first or failed read without replacing a final mark", async t => {
    const fresh = (review,checkedAt) => ({status:"fresh",review,checkedAt});
    const cases = [
        [{status:"first"},fresh("changes",3000),fresh("changes",3000)],
        [{status:"unconfirmed",checkedAt:2000},fresh("changes",3000),fresh("changes",3000)],
        [{status:"unconfirmed",checkedAt:4000},fresh("changes",3000),{status:"unconfirmed",checkedAt:4000}],
        [{status:"fresh",state:"merged",checkedAt:2000},fresh("changes",3000),{status:"fresh",state:"merged",checkedAt:2000}],
        [fresh("approved",3000),fresh("changes",3000),fresh("approved",3000)]
    ];
    const addresses = cases.map((_,i)=>`https://github.com/sample/workshop/pull/${i+1}`);
    const cards = cases.map(([,mark],i)=>({id:`c${i}`,pr:{number:i+1,state:"open",mark}}));
    const actions = {prepare(){},flags:c=>c,pullUrl:c=>addresses[c.pr.number-1]};
    const readyPulls = {markFor:url=>cases[addresses.indexOf(url)]?.[0]};
    const monitor = {getBoard:()=>({cards}),subscribe:()=>()=>{}};
    const server = await startServer({monitor,actions,readyPulls}); t.after(()=>server.close());
    const board = await (await fetch(server.url+"api/board")).json();
    assert.deepEqual(board.cards.map(c=>c.pr.mark),cases.map(([, , expected])=>expected));
});
test("the window hears about a theme only after the theme is saved", async t => {
    const heard = [];
    const monitor = { getBoard: () => ({ cards: [] }), subscribe: () => () => {},
        setTheme: async theme => { if (theme !== "breeze") throw new Error("Unknown theme."); } };
    const server = await startServer({ monitor, actions: { prepare() {}, flags: c => c }, onTheme: theme => heard.push(theme) });
    t.after(() => server.close());
    const post = theme => fetch(server.url + "api/theme", { method: "POST", body: JSON.stringify({ theme }),
        headers: { Origin: new URL(server.url).origin, "content-type": "application/json", "x-monitor-request": "1" } });
    assert.equal((await post("sepia")).status, 400);
    assert.deepEqual(heard, []);
    assert.equal((await post("breeze")).status, 200);
    assert.deepEqual(heard, ["breeze"]);
});
test("a timing change from Settings is saved through the monitor, and a rejected value returns its message with status 400", async t => {
    const saved = [];
    const monitor = { getBoard: () => ({ cards: [], timing: saved.at(-1) }), subscribe: () => () => {},
        setTiming: async patch => { if (patch.reconcileEvery < 5000) throw new Error("Invalid timing setting."); saved.push(patch); } };
    const server = await startServer({ monitor, actions: { prepare() {}, flags: c => c } });
    t.after(() => server.close());
    const post = body => fetch(server.url + "api/timing", { method: "POST", body: JSON.stringify(body),
        headers: { Origin: new URL(server.url).origin, "content-type": "application/json", "x-monitor-request": "1" } });
    const bad = await post({ reconcileEvery: 1 });
    assert.deepEqual([bad.status, (await bad.json()).error, saved], [400, "Invalid timing setting.", []]);
    const good = await post({ reconcileEvery: 120000 });
    assert.deepEqual([good.status, (await good.json()).timing], [200, { reconcileEvery: 120000 }]);
});test("the page opens in the saved theme and ignores anything else", async t => {
    let theme = "breeze";
    const monitor = { getBoard: () => ({ cards: [], theme }), subscribe: () => () => {} };
    const server = await startServer({ monitor, actions: { prepare() {}, flags: c => c } });
    t.after(() => server.close());
    assert.match(await (await fetch(server.url)).text(), /<html lang="en" data-theme="breeze">/);
    theme = '"><script>';
    assert.match(await (await fetch(server.url)).text(), /<html lang="en" data-theme="dark">/);
});
test("malformed input does not mark the entire history read", async t => {
    const { post } = await setup(t);
    assert.equal((await post("api/inbox/read", {})).status, 400);
    assert.equal((await post("api/inbox/read", null)).status, 400);
});

test("message search is private and rejects file paths and empty or oversized queries", async t => {
    const { post, url } = await setup(t);
    assert.deepEqual(await (await post("api/search", { query: "sample", id })).json(), { sessions: [{ id, hits: [{ excerpt: "sample" }] }] });
    for (const body of [{ query: "x", id: "../history" }, { query: " " }, { query: "x".repeat(513) }])
        assert.equal((await post("api/search", body)).status, 400);
    assert.equal((await post("api/search", { query: "x" }, "https://example.org")).status, 403);
    assert.equal((await fetch(url + "api/search")).status, 404);
});

test("a board larger than the socket buffer keeps delivering live updates on the same connection", { timeout: 5000 }, async t => {
    let revision = 0, update;
    const monitor = { getBoard: () => ({ cards: [], revision, text: "x".repeat(512 * 1024) }), subscribe: fn => { update = fn; return () => {}; } };
    const server = await startServer({ monitor, actions: { prepare() {}, flags: c => c } });
    const stop = new AbortController();
    t.after(async () => { stop.abort(); await server.close(); });
    const res = await fetch(server.url + "api/stream", { signal: stop.signal });
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    async function readRevision() {
        while (!buffer.includes("\n\n")) {
            const { value, done } = await reader.read();
            assert.equal(done, false, "the live stream ended early");
            buffer += value;
        }
        const end = buffer.indexOf("\n\n"), event = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        return JSON.parse(event.slice(event.indexOf("data: ") + 6)).revision;
    }
    assert.equal(await readRevision(), 0);
    revision = 1; update(); assert.equal(await readRevision(), 1);
    revision = 2; update(); assert.equal(await readRevision(), 2);
});

test("performance routes use the board's request checks, never return or republish the board, and never report a failed save as saved", async t => {
    const calls = [], measured = [];
    let update, published = 0, recording = true, saveResult = { saved: true }, clearError = null;
    const monitor = { getBoard: () => { published++; return { cards: [] }; }, subscribe: fn => { update = fn; return () => {}; } };
    const measurements = { get recording() { return recording; }, measure: (kind, ms, extra) => measured.push({ kind, ms, extra }),
        summary: async () => ({ recording, samples: 3 }), preview: async () => ({ text: "{}\n", bytes: 3, intervals: 1, start: 1, end: 2 }),
        save: async write => write("{}\n"), report: input => input.ok === true, clear: async () => { calls.push("clear"); if (clearError) throw clearError; } };
    const server = await startServer({ monitor, actions: { prepare() {}, flags: c => c }, measurements,
        savePerformance: async text => { calls.push(text); if (saveResult instanceof Error) throw saveResult; return saveResult; } });
    t.after(() => server.close());
    const origin = new URL(server.url).origin;
    const post = (route, body, headers = {}) => fetch(server.url + route, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body),
        headers: { Origin: origin, "content-type": "application/json", "x-monitor-request": "1", ...headers } });
    assert.deepEqual(await (await fetch(server.url + "api/performance")).json(), { recording: true, samples: 3 });
    assert.equal((await fetch(origin + "/api/performance")).status, 404);
    assert.equal((await fetch(server.url + "performance-view.js")).status, 200, "the About performance module is served");
    published = 0;
    assert.equal((await post("api/performance/report", { ok: true }, { Origin: "https://example.org" })).status, 403);
    assert.equal((await post("api/performance/report", { ok: true }, { "content-type": "text/plain" })).status, 403);
    assert.equal((await post("api/performance/report", { ok: true }, { "x-monitor-request": "0" })).status, 403);
    assert.equal((await post("api/performance/report", JSON.stringify({ ok: true, pad: "x".repeat(8200) }))).status, 413);
    const rejected = await post("api/performance/report", { ok: false });
    assert.deepEqual([rejected.status, await rejected.json()], [400, { error: "The measurement was not accepted." }]);
    assert.deepEqual(await (await post("api/performance/report", { ok: true })).json(), { accepted: true });
    recording = false; assert.deepEqual(await (await post("api/performance/report", { ok: true })).json(), { accepted: false }); recording = true;
    assert.deepEqual(await (await post("api/performance/preview", {})).json(), { text: "{}\n", bytes: 3, intervals: 1, start: 1, end: 2 });
    assert.deepEqual(await (await post("api/performance/export", {})).json(), { saved: true });
    saveResult = { saved: false }; assert.deepEqual(await (await post("api/performance/export", {})).json(), { saved: false });
    // A failed write never reaches the window as its raw message, which may hold a path.
    saveResult = new Error("ENOENT: no such file, open 'C:\\Users\\someone\\report.json'");
    const failed = await post("api/performance/export", {});
    assert.deepEqual([failed.status, await failed.json()], [400, { error: "The performance report was not saved." }]);
    measurements.save = async () => { throw new Error("Review the report first."); };
    assert.deepEqual(await (await post("api/performance/export", {})).json(), { error: "Review the report first." });
    assert.deepEqual(await (await post("api/performance/clear", {})).json(), { cleared: true });
    clearError = new Error("Some saved measurements could not be cleared.");
    const unclear = await post("api/performance/clear", {});
    assert.deepEqual([unclear.status, await unclear.json()], [400, { error: "Some saved measurements could not be cleared." }]);
    assert.equal(published, 0, "measurement routes do not build or return the board");
    // Delivery is timed only while recording; a board update reaches each window once either way.
    const stop = new AbortController(); t.after(() => stop.abort());
    const res = await fetch(server.url + "api/stream", { signal: stop.signal }), reader = res.body.getReader();
    await reader.read(); measured.length = 0;
    update(); await reader.read();
    assert.deepEqual(measured.map(m => m.kind), ["server.serialize", "server.deliver"]);
    assert.ok(measured[0].extra.bytes > 0 && measured[0].extra.streams === 1 && measured.every(m => m.ms >= 0));
    recording = false; measured.length = 0; update(); await reader.read(); assert.deepEqual(measured, []);
});

test("without a recorder the performance routes are not found", async t => {
    const server = await startServer({ monitor: { getBoard: () => ({ cards: [] }), subscribe: () => () => {} }, actions: { prepare() {}, flags: c => c } });
    t.after(() => server.close());
    assert.equal((await fetch(server.url + "api/performance")).status, 404);
    const res = await fetch(server.url + "api/performance/clear", { method: "POST", body: "{}",
        headers: { Origin: new URL(server.url).origin, "content-type": "application/json", "x-monitor-request": "1" } });
    assert.equal(res.status, 404);
});