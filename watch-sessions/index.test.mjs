import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import fsPromises, { appendFile, mkdir, open, readdir, readFile, realpath, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as sleep } from "node:timers/promises";
import { createStandaloneMonitor, desktopNote } from "./index.mjs";
import { parseWorkspace, readEvents } from "./events.mjs";
import { failureReason } from "./stores.mjs";
import { backgroundSource } from "./background.mjs";
import { watchAlerts } from "../launch/alerts.mjs";
import { settingsFile } from "./settings.mjs";
import { timingDefaults, timingSettings } from "./timing.mjs";

const when = Date.now() - 60000;
const event = (type, data = {}, ms = 0, extra = {}) => JSON.stringify({ type, timestamp: new Date(when + ms).toISOString(), data, ...extra }) + "\n";
const ask = (id, ms = 0) => event("tool.execution_start", { toolName: "ask_user", toolCallId: id, arguments: { question: "Which test?", choices: ["A", "B"] } }, ms);
const answer = (id, ms = 0) => event("human_response.recorded", { toolCallId: id }, ms);
const desktopSchema = `PRAGMA user_version=218;
    CREATE TABLE sessions(id TEXT PRIMARY KEY, title TEXT, session_type TEXT, mode TEXT, is_running INTEGER, was_interrupted INTEGER,
        interruption_reason TEXT, execution_location TEXT, archived_at TEXT, model TEXT, reasoning_effort TEXT, updated_at TEXT);
    CREATE TABLE workspaces(id TEXT PRIMARY KEY, session_id TEXT, project_id TEXT, archived_at TEXT, name TEXT, branch TEXT, agent_merge_enabled INTEGER,
        created_pr_repo_full_name TEXT, created_pr_number INTEGER, created_pr_state TEXT, source_pr_repo_full_name TEXT, source_pr_number INTEGER,
        source_pr_title TEXT, created_pr_html_url TEXT, host_id TEXT, updated_at TEXT, workspace_type TEXT, source_path TEXT);
    CREATE TABLE projects(id TEXT PRIMARY KEY, name TEXT, main_repo_path TEXT);
    CREATE TABLE chat_parent_links(session_id TEXT, parent_session_id TEXT);
    CREATE TABLE workspace_parent_links(child_workspace_id TEXT, parent_workspace_id TEXT);
    CREATE TABLE project_repository_bindings(project_id TEXT, remote_url TEXT)`;
const addSession = "INSERT INTO sessions(id,title,session_type,execution_location,model,updated_at) VALUES (?,?, 'general_chat',?, 'auto', ?)";
const sessionValues = (id, location = "local") => [id, "Test chat", location, new Date(when).toISOString()];

async function seedNotifications(f,inbox,notificationDays=7,retiredInbox) {
    await mkdir(f.dataDir,{recursive:true});
    const {settingsPath}=await settingsFile(f);
    await writeFile(settingsPath,JSON.stringify({inbox,retiredInbox,preferences:{notificationDays},startedAt:when}));
    return settingsPath;
}

// The Copilot app writes from its own process. SQLite shares one WAL index per file inside a process,
// so a writer opened in the test process would let the reader write into the index the app owns.
const writerScript = `import { DatabaseSync } from "node:sqlite";
import { createInterface } from "node:readline";
const db = new DatabaseSync(process.argv[1]);
for await (const line of createInterface({ input: process.stdin })) {
    const { sql, params } = JSON.parse(line);
    if (params) db.prepare(sql).run(...params); else db.exec(sql);
    process.stdout.write("ok\\n");
}
db.close();`;

/**
 * A test folder with a Copilot home, a settings folder and the desktop database path.
 * With scratch, the database goes to its own folder under CONTROL_TOWER_TEST_SCRATCH when that is set, so made-up app databases can be kept outside the source tree.
 */
async function fixture(t, { scratch = false } = {}) {
    const work = join(process.env.CONTROL_TOWER_TEST_SCRATCH || import.meta.dirname, ".test-work");
    const root = join(work, randomUUID());
    const dbRoot = scratch && process.env.CONTROL_TOWER_TEST_SCRATCH ? join(process.env.CONTROL_TOWER_TEST_SCRATCH, randomUUID()) : null;
    const home = join(root, "home"), dataDir = join(root, "settings"), desktopDb = join(dbRoot || home, "data.db");
    const monitors = [], dbs = [], writers = [];
    await mkdir(home, { recursive: true });
    if (dbRoot) await mkdir(dbRoot, { recursive: true });
    t.after(async () => {
        await Promise.all(monitors.map(m => m.stop()));
        for (const db of dbs) if (db.isOpen) db.close();
        await Promise.all(writers.map(w => w.close()));
        await rm(root, { force: true, recursive: true });
        if (dbRoot) await rm(dbRoot, { force: true, recursive: true });
        await rmdir(work).catch(e => { if (!["ENOTEMPTY", "ENOENT", "EEXIST"].includes(e.code)) throw e; });
    });
    return {
        root, home, dataDir, desktopDb,
        start: async (args = {}) => {
            const m = await createStandaloneMonitor({ home, dataDir, desktopDb, ...args });
            monitors.push(m); return m;
        },
        async disk(id, yaml = {}, text = "") {
            const folder = join(home, "session-state", id);
            await mkdir(folder, { recursive: true });
            const ws = { id, ...yaml };
            await writeFile(join(folder, "workspace.yaml"), Object.entries(ws).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join("\n"));
            await writeFile(join(folder, "events.jsonl"), text);
            return join(folder, "events.jsonl");
        },
        db(file = desktopDb) { const db = new DatabaseSync(file); dbs.push(db); return db; },
        /** A desktop database in WAL mode, written by another process that keeps it open until close. */
        async walWriter() {
            const child = spawn(process.execPath, ["--input-type=module", "-e", writerScript, desktopDb], { stdio: ["pipe", "pipe", "inherit"] });
            const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
            const send = async (sql, params) => {
                child.stdin.write(JSON.stringify({ sql, params }) + "\n");
                if ((await replies.next()).value !== "ok") throw new Error("The writer process failed");
            };
            const writer = {
                add: (id, location) => send(addSession, sessionValues(id, location)),
                run: (sql, ...params) => send(sql, params),
                async close() { if (child.exitCode === null && child.signalCode === null) { child.stdin.end(); await once(child, "exit"); } },
            };
            writers.push(writer);
            await send(`PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; ${desktopSchema}`);
            return writer;
        },
    };
}

function desktop(db) {
    db.exec(desktopSchema);
    const q = db.prepare(addSession);
    return (id, location) => q.run(...sessionValues(id, location));
}

function byId(m, id) { return m.getBoard().cards.find(c => c.id === id); }

test("local desktop stops, errors and requests stay distinct, with one entry per stop", async t => {
    const f = await fixture(t), db = f.db(), add = desktop(db);
    const [pause, stop, error, remote, awaiting, archived] = Array.from({length:6}, () => randomUUID());
    for (const id of [pause,stop,error,remote,awaiting,archived]) add(id,id === remote ? "cloud" : "local");
    db.exec("UPDATE sessions SET was_interrupted=1");
    db.prepare("UPDATE sessions SET interruption_reason='paused' WHERE id=?").run(pause);
    db.prepare("UPDATE sessions SET interruption_reason='error' WHERE id=?").run(error);
    db.prepare("UPDATE sessions SET archived_at=updated_at WHERE id=?").run(archived);
    await f.disk(awaiting,{},ask("one"));
    await f.disk(error,{},event("user.message",{content:"Test"}));
    const m = await f.start(), lane = id => byId(m,id)?.lane;
    assert.deepEqual([pause,stop,error,awaiting].map(lane),["stopped","stopped","failed","needs"]);
    assert.deepEqual([byId(m,pause).reason,byId(m,stop).reason],["Paused","Interrupted"]);
    assert.notEqual(lane(remote),"stopped"); assert.equal(lane(archived),undefined);
    await m.scan(); await m.setPreferences({archiveDays:0.001});
    assert.deepEqual(m.getBoard().inbox.items.filter(i=>i.kind==="stopped").map(i=>i.id).sort(),[pause,stop].sort());
    assert.equal(lane(stop),"stopped");
    await m.setPinned(stop,true); await m.setPinned(error,true); await m.setPinned(pause,true);
    assert.deepEqual(m.getBoard().pinned,[pause,error,stop]);
    await m.movePin(stop,pause,false); await m.movePin(error,pause,true);
    assert.deepEqual(m.getBoard().pinned,[stop,pause,error]);
    await assert.rejects(m.movePin(stop,awaiting,false));
    db.exec("UPDATE sessions SET was_interrupted=0");
    await m.scan();
    assert.deepEqual([lane(stop),lane(error),m.getBoard().pinned],["quiet","quiet",[stop,pause,error]]);
});

test("timing changes move cards without erasing history and view settings survive restart", async t => {
    const f = await fixture(t), id = randomUUID(), old = randomUUID();
    await f.disk(id,{},event("assistant.turn_end"));
    await f.disk(old,{},event("user.message",{content:"Earlier"},-5*86400000));
    const m = await f.start();
    assert.deepEqual([byId(m,id).lane, byId(m,old).lane, m.getBoard().notificationsEnabled],["done","archive",true]);
    await m.setPreferences({archiveDays:null,finishedHours:0,snoozeHours:0.25,needsSound:"none",finishedAlerts:true,animateMoves:false});
    assert.deepEqual([byId(m,id).lane,byId(m,old).lane],["quiet","quiet"]);
    assert.equal(m.getBoard().inbox.items.filter(i=>i.id===id && i.kind==="finished").length,1);
    await m.setNotificationsEnabled(false);
    const view={ ...m.getBoard().view, query:"a search", locations:["Named location"], withPr:true, wide:true, folds:{archive:true} };
    await m.setView(view);
    const start=Date.now(); await m.snooze(id);
    assert.ok(byId(m,id).snoozedUntil >= start+900000 && byId(m,id).snoozedUntil <= Date.now()+900000);
    await m.stop(); const reopened=await f.start();
    assert.deepEqual([reopened.getBoard().preferences,reopened.getBoard().view,reopened.getBoard().notificationsEnabled],[m.getBoard().preferences,view,false]);
    assert.equal(byId(reopened,id).snoozedUntil,byId(m,id).snoozedUntil);
});

test("message search reads before the activity tail, returns dated excerpts, and excludes tools, attachments and helpers", async t => {
    const f = await fixture(t), id = randomUUID(), other = randomUUID(), s = "Needle[.]";
    const log = event("session.start", { sessionId: id }) + event("user.message", { content: "x".repeat(900) + s }, 1)
        + event("tool.execution_complete", { result: { content: s.repeat(40000) } })
        + event("assistant.message", { content: s, agentId: "helper" })
        + event("user.message", { content: "visible", attachments: [{ content: s }], transformedContent: s })
        + event("assistant.message", { content: "older " + s.toUpperCase() }, 2)
        + event("assistant.message", { content: "current" }) + event("assistant.turn_end");
    const path = await f.disk(id, {}, log);
    await f.disk(other, {}, event("user.message", { content: s }) + "{");
    const m = await f.start(), single = (await m.searchMessages(s, id)).sessions[0];
    assert.deepEqual(single.hits.map(({ role, at }) => [role, at]), [["Assistant", when + 2], ["User", when + 1]]);
    assert.match(single.hits[1].excerpt, /^…x{48}Needle\[\.\]$/);
    const all = (await m.searchMessages(s.toLowerCase())).sessions;
    assert.deepEqual(all.map(r => [r.status, r.total, r.hits.length]).sort(), [["partial", 1, 1], ["recorded", 2, 1]]);
    assert.equal(await readFile(path, "utf8"), log);
    await assert.rejects(m.searchMessages(s, randomUUID()), /no longer on the board/);
    await assert.rejects(m.searchMessages(s, undefined, AbortSignal.abort()));
});

test("message search counts beyond the display limit and distinguishes missing history, empty history and malformed rows", async t => {
    const f = await fixture(t), id = randomUUID(), blank = randomUUID(), missing = randomUUID();
    const path = await f.disk(id, {}, event("session.start", { sessionId: id }) +
        Array.from({ length: 102 }, (_, i) => event("assistant.message", { content: "match " + i }, i)).join("") + "{broken}\n");
    await f.disk(blank, {}, event("session.start", { sessionId: blank }));
    await rm(await f.disk(missing)); const m = await f.start();
    const row = (await m.searchMessages("match", id)).sessions[0];
    assert.deepEqual([row.status, row.total, row.hits.length, row.hits[0].excerpt, row.hits.at(-1).excerpt], ["partial", 102, 100, "match 101", "match 2"]);
    assert.equal((await m.searchMessages("match", missing)).sessions[0].status, "unavailable");
    assert.equal((await m.searchMessages("match", blank)).sessions[0].status, "empty");
    await appendFile(path, event("session.start", { sessionId: missing }));
    assert.equal((await m.searchMessages("match", id)).sessions[0].status, "unavailable");
});

test("message search skips an oversized event without losing the following unterminated message", async t => {
    const f = await fixture(t), id = randomUUID();
    await f.disk(id, {}, event("session.start", { sessionId: id }) + event("assistant.message", { content: "x".repeat(16 * 1024 * 1024) + "marker" }) +
        event("assistant.message", JSON.stringify({ content: "after marker" })).trimEnd());
    const m = await f.start(), row = (await m.searchMessages("marker", id)).sessions[0];
    assert.deepEqual([row.status, row.total, row.hits[0].excerpt], ["partial", 1, "after marker"]);
});

test("measuring times the existing scan, read, database, card, save and search work with counts only, and stopping it adds nothing", async t => {
    const f = await fixture(t), db = f.db(), add = desktop(db), id = randomUUID(), secret = "SeededSecretText";
    add(id); await f.disk(id, { cwd: "C:\\private\\" + secret }, event("user.message", { content: secret }) + event("assistant.turn_end"));
    const calls = [], measure = (kind, ms, counts = {}) => calls.push({ kind, ms, counts });
    const m = await f.start({ measure }), kinds = () => calls.map(c => c.kind), find = k => calls.filter(c => c.kind === k);
    assert.deepEqual(["scan.startup", "db.desktop", "db.usage", "read.events", "read.workspace", "cards.build"].filter(k => !kinds().includes(k)), []);
    assert.deepEqual([find("db.desktop")[0].counts.outcome, find("db.desktop")[0].counts.rows, find("db.usage")[0].counts.outcome], ["ok", 1, "empty"]);
    assert.ok(["openMs", "queryMs", "closeMs"].every(k => find("db.desktop")[0].counts[k] >= 0));
    const read = find("read.events")[0].counts, ws = find("read.workspace")[0].counts;
    assert.ok(read.bytes > 0 && read.reads > 0 && read.sessions === 1 && ws.bytes > 0 && ws.reads === 1);
    assert.equal(find("cards.build").at(-1).counts.cards, 1);
    await m.scan(); await m.scan({ full: true, cause: "reconcile" }); await m.scan({ full: false, cause: "reconcile" });
    assert.ok(["scan.manual", "scan.full", "scan.reconcile", "scan.queue"].every(k => kinds().includes(k)));
    assert.ok(find("read.events").at(-1).counts.reused >= 1 && find("read.workspace").at(-1).counts.reused >= 1);
    await m.setPreferences({ archiveDays: 3 });
    assert.ok(find("save.settings")[0].counts.bytes > 0);
    await m.searchMessages(secret, id);
    assert.deepEqual([find("search.message")[0].counts.outcome, find("search.message")[0].counts.results, find("search.message")[0].counts.sessions, find("search.message")[0].counts.bytes > 0], ["ok", 1, 1, true]);
    await assert.rejects(m.searchMessages(secret, undefined, AbortSignal.abort()));
    assert.equal(find("search.message").at(-1).counts.outcome, "cancelled");
    calls.length = 0; await appendFile(join(f.home, "session-state", id, "events.jsonl"), event("user.message", { content: "more" }));
    for (let i = 0; i < 100 && !kinds().includes("scan.change"); i++) await sleep(50);
    assert.ok(kinds().includes("scan.change"));
    // Only numbers and the closed outcome word leave the monitor, never a path, identity or message.
    for (const c of find("scan.change").concat(calls)) {
        assert.ok(Number.isFinite(c.ms) && c.ms >= 0);
        for (const [k, v] of Object.entries(c.counts)) assert.ok(k === "outcome" ? ["ok", "partial", "failed", "cancelled", "empty", "unavailable"].includes(v) : Number.isFinite(v), k);
    }
    assert.doesNotMatch(JSON.stringify(calls), new RegExp(`${secret}|${id}|private`));
    m.setMeasure(null); calls.length = 0;
    await m.scan(); await m.setPreferences({ archiveDays: 4 }); await m.searchMessages(secret, id);
    assert.deepEqual(calls, []);
    m.setMeasure(measure); await m.scan();
    assert.ok(kinds().includes("scan.manual"));
});

test("a saved choice to stop recording performance survives restart, and an older profile without it starts recording", async t => {
    const f = await fixture(t), m = await f.start();
    assert.equal(m.getBoard().preferences.recordPerformance, true);
    await m.setPreferences({ recordPerformance: false }); await m.stop();
    assert.equal((await f.start()).getBoard().preferences.recordPerformance, false);
    const { settingsPath: file } = await settingsFile(f), saved = JSON.parse(await readFile(file, "utf8"));
    delete saved.preferences.recordPerformance; await writeFile(file, JSON.stringify(saved));
    assert.equal((await f.start()).getBoard().preferences.recordPerformance, true);
});

/** Records the name of every folder the monitor lists from now on, so a test can tell a partial scan from a full one. Set refused to a folder name to make listing it fail. */
function listings(t) {
    const listed = [], original = fsPromises.readdir;
    fsPromises.readdir = (path, ...rest) => {
        const name = basename(String(path));
        listed.push(name);
        return name === listed.refused ? Promise.reject(Object.assign(new Error("Access denied."), { code: "EACCES" })) : original(path, ...rest);
    };
    syncBuiltinESMExports();
    t.after(() => { fsPromises.readdir = original; syncBuiltinESMExports(); });
    return listed;
}

/** Records the latest watch the monitor opens on each folder from now on, by folder name. */
function watches(t) {
    const made = new Map(), original = fs.watch;
    fs.watch = (path, ...rest) => { const watcher = original(path, ...rest); made.set(basename(String(path)), watcher); return watcher; };
    syncBuiltinESMExports();
    t.after(() => { fs.watch = original; syncBuiltinESMExports(); });
    return made;
}

/** Creates the usage table in the Copilot home and a statement that records one call. */
function usage(f) {
    const db = f.db(join(f.home, "session-store.db"));
    db.exec(`CREATE TABLE assistant_usage_events(id INTEGER PRIMARY KEY, session_id TEXT, model TEXT, total_nano_aiu INTEGER,
        input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER)`);
    return { db, add: db.prepare("INSERT INTO assistant_usage_events VALUES(NULL,?,?,?,10,5,3,2)") };
}

test("the desktop database decides registration, project, remote host and recorded pull link; archived sessions and snapshots stay out", async t => {
    const f = await fixture(t);
    const a = randomUUID(), b = randomUUID(), c = randomUUID();
    const db = f.db(), add = desktop(db);
    add(a, JSON.stringify({ kind: "remote", host_id: "fixture-host" })); add(b);
    db.prepare("INSERT INTO projects VALUES ('p','Sample project',?)").run(f.root);
    db.exec("INSERT INTO project_repository_bindings VALUES ('p','https://forge.example/team/sample')");
    db.prepare(`INSERT INTO workspaces(id, session_id, project_id, name, branch, created_pr_repo_full_name, created_pr_number, created_pr_state, created_pr_html_url)
        VALUES ('w',?,'p','Remote work','topic','team/sample',12,'open','https://forge.example/team/sample/pull/12')`).run(a);
    db.prepare("UPDATE sessions SET archived_at = '2025-01-01' WHERE id=?").run(b);
    await f.disk(b);
    await mkdir(f.dataDir, { recursive: true });
    await writeFile(join(f.dataDir, "snapshot.json"), JSON.stringify({ at: Date.now(), sessions: [{ id: c, name: "Stale" }] }));
    const m = await f.start();
    assert.deepEqual(m.getBoard().cards.map(c => c.id), [a]);
    const r = byId(m, a);
    assert.deepEqual([r.source, r.canOpenDesktop, r.localDirectory, r.remote, r.remoteHost, r.live], ["desktop", true, "", true, "fixture-host", false]);
    assert.deepEqual([r.project, r.repositoryUrl, r.pr.url, r.branch], ["Sample project", "https://forge.example/team/sample", "https://forge.example/team/sample/pull/12", "topic"]);
    assert.deepEqual([r.lastActivityAt, r.lastUpdatedAt, r.stateSince, r.selectedModel, r.reasoningEffort, r.lastResponseModel, r.cost], [0, when, 0, "auto", null, null, null]);
    assert.deepEqual([m.getBoard().hasSnapshot, r.inSnapshot, m.getBoard().desktopDbStatus], [false, false, "ok"]);
    db.exec("UPDATE workspaces SET created_pr_html_url='https://other.example/team/other/pull/12'");
    await m.scan(); assert.equal(byId(m, a).pr.url, "");
    db.exec("UPDATE workspaces SET created_pr_state='merged'");
    await m.scan(); assert.deepEqual([byId(m, a).lane, byId(m, a).reason], ["unknown", "Remote activity is not available."], "a remote session may still be working, so a merged pull request alone does not settle it");
    assert.equal(m.getBoard().inbox.items.filter(i => i.kind === "pull-request").length, 1);
});

test("locked, newer, removed and recovered desktop stores change opening rights without losing remote identity", async t => {
    const f = await fixture(t);
    const db = f.db(), id = randomUUID(); desktop(db)(id, "cloud");
    const m = await f.start();
    db.exec("BEGIN EXCLUSIVE");
    await m.scan();
    assert.deepEqual([m.getBoard().desktopDbStatus, byId(m, id).source, byId(m, id).canOpenDesktop, byId(m, id).remote], ["unavailable", "unconfirmed", false, true]);
    db.exec("ROLLBACK; PRAGMA user_version=219");
    await m.scan();
    assert.deepEqual([m.getBoard().desktopDbStatus, m.getBoard().desktopDbVersion, byId(m, id).canOpenDesktop], ["ok", 219, true], "a newer database version is read when every needed column is there");
    db.exec("PRAGMA user_version=218");
    await m.scan(); assert.deepEqual([byId(m, id).canOpenDesktop, m.getBoard().desktopDbVersion], [true, 218]);
    db.close(); await rename(f.desktopDb, f.desktopDb + ".old");
    await m.scan(); assert.equal(m.getBoard().desktopDbStatus, "missing"); assert.equal(byId(m, id).source, "unconfirmed");
    desktop(f.db());
    await m.scan(); assert.equal(m.getBoard().cards.length, 0);
});

test("the first scan works with neither client, reads no saved list and does not create source files", async t => {
    const f = await fixture(t);
    const m = await f.start({ home: join(f.root, "absent"), desktopDb: join(f.root, "absent", "data.db") });
    assert.deepEqual([m.getBoard().cards.length, m.getBoard().desktopDbStatus, m.getBoard().activityError], [0, "missing", ""]);
    await assert.rejects(readdir(join(f.root, "absent")), { code: "ENOENT" });
    await assert.rejects(f.start({ dataDir: join(f.home, "settings") }), /outside Copilot/);
});

test("imported messages do not request help; a producer, a directory and an absent desktop row do not identify a CLI session", async t => {
    const f = await fixture(t);
    const a = randomUUID(), b = randomUUID(), c = randomUUID();
    const text = event("session.start", { producer: "copilot-cli", selectedModel: "auto" }) + event("user.message", { content: "Try it" })
        + event("assistant.message", { content: "Import complete.", model: "fixture-model" });
    await f.disk(a, { cwd: f.root, client_name: "copilot-cli" }, text);
    await f.disk(b, { cwd: f.root }, text);
    await f.disk(c, { cwd: f.root, client_name: "copilot-cli", last_client_name: "some-editor" }, text);
    const m = await f.start();
    for (const id of [a, b, c]) {
        const r = byId(m, id);
        assert.deepEqual([r.lane, r.lastText, r.question, r.selectedModel, r.lastResponseModel], ["quiet", "Import complete.", null, "auto", "fixture-model"]);
        assert.deepEqual([r.source, r.localDirectory], id === a ? ["cli", await realpath(f.root)] : ["unconfirmed", ""]);
    }
    assert.equal(m.getBoard().inbox.items.length, 0);
    const db = f.db(); desktop(db)(a);
    await m.scan(); assert.deepEqual([byId(m, a).source, byId(m, a).canOpenDesktop], ["desktop", true]);
    await f.disk(c, { id: b }, text);
    await m.scan(); assert.equal(byId(m, c), undefined);
});

test("recorded costs include all calls, count new rows once, distinguish missing from zero and never infer the answering model from cost", async t => {
    const f = await fixture(t);
    const a = randomUUID(), b = randomUUID(), c = randomUUID();
    await Promise.all([a, b, c].map(id => f.disk(id)));
    const { db, add } = usage(f);
    add.run(a, "first", null); add.run(b, "free", 0);
    const m = await f.start();
    assert.deepEqual([byId(m, a).cost.dollars, byId(m, b).cost.dollars, byId(m, c).cost], [null, 0, null]);
    add.run(a, "second", 1.5e11); add.run(a, "second", 0.5e11);
    await Promise.all([m.scan(), m.scan(), m.scan()]);
    const r = byId(m, a), cost = r.cost;
    assert.deepEqual([cost.dollars, cost.calls, cost.pricedCalls, cost.input, cost.output, cost.cacheRead, cost.cacheWrite], [2, 3, 2, 30, 15, 9, 6]);
    assert.deepEqual(cost.models.map(m => [m.model, m.dollars, m.calls]), [["second", 2, 2], ["first", null, 1]]);
    assert.equal(r.lastResponseModel, null);
    db.exec("DELETE FROM assistant_usage_events WHERE model='second'");
    await m.scan(); assert.equal(byId(m, a).cost.dollars, null);
    db.exec("UPDATE assistant_usage_events SET total_nano_aiu=100000000000 WHERE model='first'");
    await m.scan(); assert.equal(byId(m, a).cost.dollars, 1);
});

test("a request and failure resolved between two scans remain in the Inbox, not in current counts; delayed tool replays do not reopen them", async t => {
    const f = await fixture(t), id = randomUUID();
    const path = await f.disk(id, {}, event("user.message", { content: "Test" }));
    await writeFile(join(f.home, "session-state", id, `inuse.${process.pid}.lock`), "");
    const m = await f.start();
    await appendFile(path, event("session.error", { message: "Earlier failure." }, 1)
        + event("assistant.turn_start", {}, 2)
        + event("hook.start", { hookType: "preToolUse", input: { toolCalls: [{ id: "q", name: "ask_user", args: { question: "Which test?" } }] } }, 3)
        + answer("q", 4) + ask("q", 3)
        + event("assistant.message", { model: "wrong", content: "Not the parent." }, 5, { agentId: "child" }));
    await m.scan();
    const b = m.getBoard();
    assert.deepEqual([b.counts.working, b.counts.needs, b.counts.failed, byId(m, id).lastResponseModel], [1, 0, 0, null]);
    assert.deepEqual(b.inbox.items.map(i => [i.kind, i.resolved]), [["asked", true], ["failed", true]]);
    assert.equal(b.inbox.items[0].read, true);
    assert.equal(b.inbox.items[1].text, "Earlier failure.");
    await appendFile(path, ask("again", 7));
    await m.scan();
    assert.deepEqual([byId(m, id).question.text, byId(m, id).stateSince], ["Which test?", when + 7]);
    await appendFile(path, event("session.shutdown", {}, 9));
    await m.scan(); assert.equal(m.getBoard().counts.needs, 0);
});

test("changed files wake the reader without a manual scan, coalesce requests and handle split lines, replacement and shrink", async t => {
    const f = await fixture(t);
    const ids = Array.from({ length: 12 }, randomUUID);
    const paths = await Promise.all(ids.map(id => f.disk(id)));
    const m = await f.start();
    let changes = 0;
    const unsubscribe = m.subscribe(() => changes++);
    const until = async predicate => {
        const deadline = Date.now() + 10000;
        while (!predicate() && Date.now() < deadline) await sleep(20);
        assert.ok(predicate(), "file changes reached the board without reconciliation");
    };
    const line = ask("parallel");
    await Promise.all(paths.map(file => appendFile(file, line.slice(0, 45))));
    await Promise.all(paths.map(file => appendFile(file, line.slice(45))));
    await until(() => m.getBoard().counts.needs === ids.length);
    assert.equal(m.getBoard().inbox.unread, ids.length);
    const before = changes, beforeCards = m.getBoard().cards;
    await Promise.all([m.scan(), m.scan({ full: false })]); assert.ok(changes <= before + 1);
    assert.deepEqual(m.getBoard().cards,beforeCards,"a new scan time must not change unchanged cards");
    await Promise.all(paths.map(file => appendFile(file, answer("parallel", 2))));
    await until(() => m.getBoard().counts.needs === 0);
    assert.equal(m.getBoard().inbox.items.length, ids.length);
    assert.equal(m.getBoard().inbox.unread, 0);
    const file = paths[0];
    await writeFile(file, ask("replacement", 4));
    await until(() => byId(m, ids[0]).question?.id === "replacement");
    await writeFile(file + ".new", event("assistant.message", { content: "Replaced." }));
    await rename(file + ".new", file);
    await until(() => !byId(m, ids[0]).question && byId(m, ids[0]).lastText === "Replaced.");
    const newId = randomUUID(); await f.disk(newId, { name: "New folder" }, line);
    await until(() => byId(m, newId)?.question?.id === "parallel");
    await writeFile(join(f.home, "session-state", newId, "workspace.yaml"), "name: Renamed\n");
    await until(() => byId(m, newId)?.name === "Renamed");
    unsubscribe();
    const stopped = m.stop(); assert.equal(stopped, m.stop()); await stopped;
    assert.throws(() => m.scan(), /stopped/);
});

test("preferences are local, survive a quick stop and stay separate for homes sharing one settings folder", async t => {
    const f = await fixture(t), id = randomUUID();
    await f.disk(id, {}, ask("choose"));
    const m = await f.start({ desktopDb: null });
    await Promise.all([m.setTheme("breeze"), m.setPinned(id, true), m.setNotificationsEnabled(true), m.snooze(id)]);
    assert.equal(byId(m, id).hidden, true);
    await m.restore(id); await m.dismiss(id);
    m.markInboxRead({ all: true });
    await m.stop();
    const restarted = await f.start({ desktopDb: null });
    const b = restarted.getBoard();
    assert.deepEqual([b.theme, b.pinned, b.notificationsEnabled, b.inbox.unread, byId(restarted, id).dismissed], ["breeze", [id], true, 0, true]);
    const other = join(f.root, "other");
    const original = process.env.COPILOT_HOME;
    try {
        process.env.COPILOT_HOME = other;
        const isolated = await f.start({ home: undefined, desktopDb: undefined });
        assert.deepEqual([isolated.getBoard().cards.length, isolated.getBoard().theme, isolated.getBoard().pinned], [0, "dark", []]);
    } finally { if (original === undefined) delete process.env.COPILOT_HOME; else process.env.COPILOT_HOME = original; }
    const settings = (await readdir(f.dataDir)).filter(n => n.startsWith("reader-"));
    assert.equal(settings.length, 2);
    assert.ok((await readFile(join(f.home, "session-state", id, "events.jsonl"), "utf8")) === ask("choose"));
});

for(const days of [1,3,7,30])test(`notification age expiry at ${days} days removes only read history and survives restart`,async t=>{
    const f=await fixture(t),id=randomUUID(),now=Date.now(),cutoff=now-days*86400000;
    await seedNotifications(f,[
        {id,key:"old-read",kind:"finished",at:cutoff-5000,read:true},
        {id,key:"recent-read",kind:"finished",at:cutoff+5000,read:true},
        {id,key:"old-unread",kind:"finished",at:now-60*86400000,read:false},
    ],30);
    const m=await f.start();
    await m.setPreferences({notificationDays:days});
    assert.deepEqual(m.getBoard().inbox.items.map(i=>i.key),["recent-read","old-unread"]);
    assert.equal(m.getBoard().inbox.unread,1);
    assert.equal(m.getBoard().preferences.notificationDays,days);
    await m.stop();
    const restarted=await f.start();
    assert.deepEqual(restarted.getBoard().inbox.items.map(i=>i.key),["recent-read","old-unread"]);
});

for(const readCount of [0,500])test(`the 1,000-notification cap removes oldest read items first with ${readCount} read and ${1001-readCount} unread`,async t=>{
    const f=await fixture(t),id=randomUUID(),now=Date.now();
    const inbox=Array.from({length:1001},(_,i)=>({id,key:`item-${i}`,kind:"finished",at:now-i,read:i<readCount}));
    const path=await seedNotifications(f,inbox),m=await f.start(),b=m.getBoard();
    assert.equal(b.inbox.items.length,1000);
    assert.equal(b.inbox.unread,readCount ? 501:1000);
    assert.ok(!b.inbox.items.some(i=>i.key===`item-${readCount ? 499:1000}`));
    assert.equal(b.inbox.items[0].key,"item-0");
    await m.stop();assert.equal(JSON.parse(await readFile(path,"utf8")).inbox.length,1000);
});

test("expired read notifications do not reappear unread from source history after a scan or restart",async t=>{
    const f=await fixture(t),id=randomUUID();
    await f.disk(id,{},ask("old-open",-40*86400000));
    const m=await f.start();
    assert.equal(m.getBoard().inbox.unread,1);
    m.markInboxRead({all:true});
    assert.equal(m.getBoard().inbox.items.length,0);
    await m.scan();assert.equal(m.getBoard().inbox.items.length,0);
    assert.equal(m.getBoard().cards[0].lane,"needs");
    await m.stop();
    const restarted=await f.start();
    assert.equal(restarted.getBoard().inbox.items.length,0);
    assert.equal(restarted.getBoard().cards[0].lane,"needs");
});

test("WAL reads see committed changes but do not create side files after the writer closes", async t => {
    const f = await fixture(t), id = randomUUID();
    const writer = await f.walWriter(); await writer.add(id);
    const files = () => Promise.all(["", "-wal", "-shm"].map(s => readFile(f.desktopDb + s)));
    const beforeRead = await files();
    const m = await f.start(); assert.equal(byId(m, id)?.canOpenDesktop, true);
    const afterRead = await files();
    assert.ok(afterRead.every((b, i) => b.equals(beforeRead[i])), "the reader does not modify the SQLite files");
    await writer.run("UPDATE sessions SET title=? WHERE id=?", "Updated", id);
    await m.scan(); assert.equal(byId(m, id).name, "Updated");
    await writer.close();
    const before = (await readdir(f.home)).sort();
    await m.scan(); assert.equal(byId(m, id).canOpenDesktop, true);
    assert.deepEqual((await readdir(f.home)).sort(), before);
});

test("reading a WAL database while its writer is open does not stall the scan", async t => {
    const f = await fixture(t), id = randomUUID();
    const writer = await f.walWriter(); await writer.add(id);
    const m = await f.start();
    await writer.run("UPDATE sessions SET title=? WHERE id=?", "Renamed", id);
    const started = performance.now();
    await m.scan();
    const elapsed = performance.now() - started;
    assert.equal(byId(m, id).name, "Renamed");
    assert.ok(elapsed < 700, `the scan took ${Math.round(elapsed)} ms`);
});

test("a database outage cannot hide an unresolved local question or turn a remote path into a local action", async t => {
    const f = await fixture(t), local = randomUUID(), remote = randomUUID();
    const db = f.db(), add = desktop(db);
    add(local); add(remote, JSON.stringify({ kind: "remote", host_id: "fixture-remote" }));
    await f.disk(remote, { cwd: f.root }, ask("old"));
    const path = await f.disk(local, { cwd: f.root }, ask("new"));
    const m = await f.start();
    assert.equal(byId(m, local).localDirectory, await realpath(f.root));
    db.exec("ALTER TABLE sessions RENAME COLUMN mode TO earlier_mode");
    await m.scan();
    assert.equal(m.getBoard().desktopDbStatus, "unavailable");
    const localCard = byId(m, local), remoteCard = byId(m, remote);
    assert.deepEqual([localCard.source, localCard.localDirectory, localCard.question?.id, localCard.canOpenDesktop], ["unconfirmed", "", "new", false]);
    assert.deepEqual([remoteCard.remote, remoteCard.localDirectory, remoteCard.question, remoteCard.live], [true, "", null, false]);
    assert.equal(m.getBoard().inbox.unread, 1);
    await appendFile(path, answer("new", 5)); await m.scan();
    assert.equal(m.getBoard().inbox.unread, 0);
    db.exec("ALTER TABLE sessions RENAME COLUMN earlier_mode TO mode"); await m.scan();
    assert.equal(m.getBoard().inbox.unread, 0);
    assert.equal(byId(m, local).source, "desktop");
});

test("plan, permission and finished evidence keep their identities across separate updates and read actions", async t => {
    const f = await fixture(t), id = randomUUID();
    const path = await f.disk(id);
    const m = await f.start();
    await appendFile(path, event("user.message", { content: "Try it" }, 1)
        + event("hook.start", { hookType: "preToolUse", input: { toolName: "exit_plan_mode", toolCallId: "plan", toolArgs: { summary: "Check the sample." } } }, 2)
        + event("permission.requested", { requestId: "permission", permissionRequest: { kind: "read" } }, 3));
    await m.scan();
    assert.deepEqual([byId(m, id).question.kind, byId(m, id).permission.kind, byId(m, id).stateSince, m.getBoard().inbox.unread], ["plan", "read", when + 2, 2]);
    assert.equal(m.getBoard().inbox.items.find(i => i.kind === "permission").tool, "read files");
    await appendFile(path, event("permission.completed", { requestId: "permission" }, 4) + answer("plan", 4)
        + event("session.usage_record", { usage: { apiCallId: "a", responseModel: "fixture-answer" } }, 5)
        + event("assistant.message", { apiCallId: "a", model: "auto", content: "Finished" }, 6)
        + event("hook.start", { hookType: "agentStop" }, 7));
    await m.scan();
    assert.deepEqual([byId(m, id).lane, byId(m, id).lastResponseModel, m.getBoard().inbox.unread], ["done", "fixture-answer", 1]);
    await appendFile(path, event("assistant.turn_end", {}, 8)); await m.scan();
    assert.equal(m.getBoard().inbox.items.filter(i => i.kind === "finished").length, 1);
    m.markSeen(id); assert.equal(byId(m, id).unread, false); assert.equal(m.getBoard().inbox.unread, 0);
});

test("several finished turns between scans keep distinct event text even during the next request", async t => {
    const f = await fixture(t), id = randomUUID(), path = await f.disk(id);
    const m = await f.start();
    const turn = (n, source) => event("user.message", { content: `Start ${n}`, source }, n)
        + event("assistant.message", { content:`Reply ${n}` }, n+1) + event("assistant.turn_end", {}, n+2);
    await appendFile(path, turn(1,"human") + turn(4,"system") + turn(7,"human") + event("user.message",{content:"Next"},11) + ask("new",12));
    await m.scan(); await m.scan();
    assert.deepEqual(m.getBoard().inbox.items.filter(i=>i.kind==="finished").map(i=>i.text),["Reply 7","Reply 1"]);
    assert.equal(byId(m,id).lane,"needs");
});

test("the tail reader retains an older request and reads only appended bytes plus a short overlap", async t => {
    const f = await fixture(t), id = randomUUID();
    const padding = event("fixture.padding", { data: "x".repeat(65536) });
    const path = await f.disk(id, {}, event("session.start", { sessionId: id, selectedModel: "auto" }) + ask("older") + padding.repeat(257));
    const before = await readEvents(path, id);
    assert.equal(before.facts.questions.get("older")?.text, "Which test?");
    const appended = answer("older", 1) + event("assistant.message", { content: "Finished" }, 2).trimEnd();
    await appendFile(path, appended);
    const handle = await open(path, "r"), proto = Object.getPrototypeOf(handle), read = proto.read;
    await handle.close();
    let bytes = 0;
    t.mock.method(proto, "read", async function (...args) { const result = await read.apply(this, args); bytes += result.bytesRead; return result; });
    const after = await readEvents(path, id, before);
    assert.deepEqual([after.facts.questions.size, after.facts.lastText, after.facts.selectedModel], [0, "Finished", "auto"]);
    assert.ok(bytes >= appended.length && bytes < appended.length + 256, "do not re-read even one large old event");
});

const start = (model, effort, sessionId) => event("session.start", { sessionId, selectedModel: model, reasoningEffort: effort });
const change = (model, effort, extra) => event("session.model_change", { newModel: model, reasoningEffort: effort }, 0, extra);
// More than the 256 KB read window, ending at a turn boundary so the window does not grow.
const pastWindow = (ms = 0) => event("fixture.padding", { data: "x".repeat(65536) }, ms).repeat(6) + event("assistant.turn_end", {}, ms);
const gap = pastWindow();
const launch = (key, at) => event("tool.execution_start", { toolCallId: key, toolName: "powershell", arguments: { shellId: key, mode: "async" } }, at);

test("the model and reasoning effort follow the main session's last choice, also when it lies before the read window", async t => {
    const f = await fixture(t);
    const long = size => event("fixture.padding", { data: "y".repeat(size) });
    const read = async (text, options) => {
        const id = randomUUID(), path = await f.disk(id, {}, text), r = await readEvents(path, id, undefined, options);
        return { id, path, r, pair: [r.facts.selectedModel, r.facts.reasoningEffort] };
    };
    const cases = [
        ["a start sets both", start("A", "high"), ["A", "high"]],
        ["a resume without a model keeps the pair", start("A", "high") + event("session.resume", {}), ["A", "high"]],
        ["a resume with a model replaces the pair", start("A", "high") + event("session.resume", { selectedModel: "B" }), ["B", null]],
        ["a model change sets both", start("A", "high") + change("B", "low"), ["B", "low"]],
        ["an older runtime's change has no effort", event("session.start", {}) + change("C"), ["C", null]],
        ["a helper agent's change is ignored", start("A", "high") + change("H", "max", { agentId: "helper" }), ["A", "high"]],
        ["a start before the window", start("A", "high") + gap, ["A", "high"]],
        ["a change inside the window wins over the first line", start("A", "high") + gap + change("B", "low") + event("assistant.turn_end"), ["B", "low"]],
        ["a later start inside the window wins over the first line", start("A", "high") + gap + start("B", "low") + event("assistant.turn_end"), ["B", "low"]],
        ["a change before the window is searched for", start("A", "high") + change("B", "low") + gap, ["B", "low"]],
        ["the search skips a helper agent's change", start("A", "high") + change("B", "low") + change("H", "max", { agentId: "helper" }) + gap, ["B", "low"]],
        ["the search skips another session's start", start("A", "high") + change("B", "low") + start("X", "max", randomUUID()) + gap, ["B", "low"]],
        ["the search skips a line that only mentions a choice type",
            start("A", "high") + change("B", "low") + event("tool.execution_start", { toolName: "note", arguments: { text: "session.model_change" } }) + gap, ["B", "low"]],
        ["the search joins a choice line longer than one read",
            start("A", "high") + event("session.model_change", { newModel: "B", reasoningEffort: "low", detail: "z".repeat(2.5 * 1024 * 1024) }) + gap, ["B", "low"]],
        ["the search passes a line too long to read", start("A", "high") + change("B", "low") + long(17 * 1024 * 1024) + gap, ["B", "low"]],
    ];
    for (const [name, text, expected] of cases) assert.deepEqual((await read(text)).pair, expected, name);

    const skipped = await read(start("A", "high") + change("B", "low") + gap, { findModel: false });
    assert.deepEqual([...skipped.pair, skipped.r.modelGap], ["A", "high", true], "a caller with its own model skips the search");
    const found = await readEvents(skipped.path, skipped.id, skipped.r);
    assert.deepEqual([found.facts.selectedModel, found.facts.reasoningEffort, found.modelGap], ["B", "low", false], "a caller that needs the model reads afresh");
    await appendFile(skipped.path, event("user.message", { content: "Next" }));
    const next = await readEvents(skipped.path, skipped.id, skipped.r, { findModel: false });
    assert.deepEqual([next.facts.selectedModel, next.modelGap], ["A", true], "new lines without a choice keep the gap");
    await appendFile(skipped.path, change("D", "medium"));
    const later = await readEvents(skipped.path, skipped.id, next, { findModel: false });
    assert.deepEqual([later.facts.selectedModel, later.facts.reasoningEffort, later.modelGap], ["D", "medium", false], "a new choice closes the gap");
});

test("a card pairs the model with its effort from one record, and reads the file's choice when the app has no model", async t => {
    const f = await fixture(t), db = f.db(), add = desktop(db);
    const [a, b, c, d, e] = Array.from({ length: 5 }, () => randomUUID());
    const set = db.prepare("UPDATE sessions SET model=?, reasoning_effort=? WHERE id=?");
    for (const [id, model, effort] of [[a, "app-model", "high"], [b, "app-model", null], [c, null, null], [e, "app-model", "xhigh"]]) { add(id); set.run(model, effort, id); }
    await f.disk(a, {}, start("file-model", "low")); await f.disk(b, {}, start("file-model", "low")); await f.disk(c, {}, start("file-model", "medium"));
    const chosen = start("A", "high") + change("B", "low") + gap;
    await f.disk(d, { cwd: f.root, client_name: "copilot-cli" }, chosen + event("user.message", { content: "Check the model" }) + event("assistant.turn_end")); await f.disk(e, {}, chosen);
    const m = await f.start(), pair = id => [byId(m, id).selectedModel, byId(m, id).reasoningEffort];
    await m.setPreferences({ cliSessions: true });
    assert.deepEqual([a, b, c, d, e].map(pair), [["app-model", "high"], ["app-model", null], ["file-model", "medium"], ["B", "low"], ["app-model", "xhigh"]]);
    const listed = listings(t);
    set.run(null, null, e);
    await m.scan({ full: false });
    assert.deepEqual([pair(e), listed.includes(e), listed.includes("session-state")], [["B", "low"], true, false],
        "a session whose app record lost its model reads the choice its file skipped, without a full scan");
});

test("a lock file that comes or goes makes the monitor read its session once, not again for the folder change that reading it causes", async t => {
    const f = await fixture(t), ids = Array.from({ length: 3 }, () => randomUUID());
    await Promise.all(ids.map(id => f.disk(id, {}, event("assistant.turn_end"))));
    await f.start();
    await sleep(500);
    const listed = listings(t), lock = join(f.home, "session-state", ids[0], "inuse.0.lock");
    const readsAfter = async action => {
        await action();
        const deadline = Date.now() + 3000;
        while (!listed.length && Date.now() < deadline) await sleep(20);
        await sleep(500);
        return listed.splice(0);
    };
    assert.deepEqual([await readsAfter(() => writeFile(lock, "")), await readsAfter(() => rm(lock))], [[ids[0]], [ids[0]]]);
});

test("a recovered local session stays working after turn end only while its managed shell is confirmed", { skip: process.platform !== "win32" }, async t => {
    const f = await fixture(t), id = randomUUID(), db = f.db();
    desktop(db)(id);
    db.exec("UPDATE sessions SET was_interrupted=1, interruption_reason='error'");
    const path = await f.disk(id, {}, event("session.error", { message: "Earlier failure" }));
    await writeFile(join(f.home, "session-state", id, `inuse.${process.pid}.lock`), "");
    let time = Date.now(), running = true;
    const read = t.mock.method(backgroundSource, "read", async pids => { assert.deepEqual(pids, [process.pid]); return new Set(running ? pids : []); });
    t.mock.method(backgroundSource, "clock", () => time);
    const m = await f.start(), ms = time - when + 10;
    assert.equal(byId(m, id).lane, "failed");
    await appendFile(path, launch("old-runtime", 5) + event("assistant.turn_end", {}, 6));
    await m.scan(); assert.equal(read.mock.callCount(), 0, "a launch before the current lock cannot start a scan");
    await appendFile(path, launch("sample", ms) + event("assistant.turn_end", {}, ms + 1));
    await m.scan();
    const card = () => byId(m, id);
    assert.deepEqual([card().lane, card().reason, card().backgroundRunning, card().unread, card().failure], ["working", "Background command running", true, false, null]);
    assert.deepEqual(m.getBoard().inbox.items.filter(i => i.kind === "failed").map(i => [i.text, i.resolved]), [["Earlier failure", true]]);
    running = false; time += 29999; await m.scan(); assert.equal(read.mock.callCount(), 1);
    time++; await m.scan(); assert.deepEqual([card().lane, card().backgroundRunning, card().failure], ["done", false, null]);
    time += 60000; await m.scan(); assert.equal(read.mock.callCount(), 2, "a finished candidate does not restart polling");
    running = true; await appendFile(path, launch("sample2", ms + 5)); await m.scan(); assert.equal(card().backgroundRunning, true);
    await appendFile(path, event("system.notification", { kind: { type: "shell_completed", shellId: "sample2" } }, ms + 6));
    await m.scan(); assert.equal(card().backgroundRunning, false, "recorded completion overrides a cached positive");
    assert.equal(read.mock.callCount(), 3); assert.equal(m.getBoard().counts.failed, 0);
});

/** A registered local session that this test process holds open; its background check runs on the test's clock. */
async function heldSession(t) {
    const f = await fixture(t), id = randomUUID();
    desktop(f.db())(id);
    const path = await f.disk(id);
    await writeFile(join(f.home, "session-state", id, `inuse.${process.pid}.lock`), "");
    const s = { f, id, path, time: Date.now(), card: m => byId(m, id) };
    s.ms = s.time - when + 10;
    s.shell = () => start("auto", null, id) + launch("keepalive", s.ms) + event("assistant.turn_end", {}, s.ms + 1);
    t.mock.method(backgroundSource, "clock", () => s.time);
    return s;
}

test("a shell launched before the read window is checked when the window starts after the runtime did; a negative result retires the check", { skip: process.platform !== "win32" }, async t => {
    const s = await heldSession(t);
    let running = true;
    const read = t.mock.method(backgroundSource, "read", async pids => { assert.deepEqual(pids, [process.pid]); return new Set(running ? pids : []); });
    await writeFile(s.path, start("auto", null, s.id) + launch("keepalive", 0) + pastWindow());
    await (await s.f.start()).stop();
    assert.equal(read.mock.callCount(), 0, "a window that starts before the runtime holds every launch the runtime made");
    await writeFile(s.path, start("auto", null, s.id) + launch("keepalive", s.ms) + pastWindow(s.ms + 1));
    const m = await s.f.start();
    assert.deepEqual([read.mock.callCount(), s.card(m).lane, s.card(m).reason], [1, "working", "Background command running"]);
    running = false; s.time += 30000; await m.scan();
    assert.deepEqual([read.mock.callCount(), s.card(m).backgroundRunning], [2, false]);
    s.time += 90000; await m.scan();
    assert.equal(read.mock.callCount(), 2, "a negative check retires the candidate until new evidence");
});

test("a detached command keeps its card working after the turn and idle, ahead of an open pull request, until it completes", { skip: process.platform !== "win32" }, async t => {
    const s = await heldSession(t);
    s.f.db().prepare(`INSERT INTO workspaces(id,session_id,created_pr_repo_full_name,created_pr_number,created_pr_state,created_pr_html_url)
        VALUES ('w',?,'team/sample',12,'open','https://forge.example/team/sample/pull/12')`).run(s.id);
    let running = true;
    const read = t.mock.method(backgroundSource, "read", async pids => new Set(running ? pids : []));
    const detached = event("tool.execution_start", { toolCallId: "d", toolName: "powershell", arguments: { command: "dotnet test", mode: "async", detach: true } }, s.ms)
        + event("tool.execution_complete", { toolCallId: "d", success: true, result: { content: "<command started in detached background with shellId: 838>", structuredContent: { shellId: "838" } } }, s.ms + 1)
        + event("assistant.turn_end", {}, s.ms + 2) + event("session.idle", {}, s.ms + 3);
    await writeFile(s.path, start("auto", null, s.id) + detached);
    const m = await s.f.start();
    assert.deepEqual([read.mock.callCount(), s.card(m).lane, s.card(m).reason], [1, "working", "Background command running"]);
    running = false; s.time += 30000; await m.scan();
    assert.notEqual(s.card(m).lane, "working", "the card leaves Working once the launcher process is gone");
    running = true; s.time += 30000;
    await appendFile(s.path, event("system.notification", { kind: { type: "shell_detached_completed", shellId: "838" } }, s.ms + 4));
    await m.scan();
    assert.equal(s.card(m).backgroundRunning, false, "the completion notice ends it without another check");
});

test("a failed check retires nothing and is retried after 30, 60, 120, then every 240 seconds", { skip: process.platform !== "win32" }, async t => {
    const s = await heldSession(t);
    let failing = true;
    const read = t.mock.method(backgroundSource, "read", async pids => { if (failing) throw new Error("The process query failed."); return new Set(pids); });
    await writeFile(s.path, s.shell());
    const m = await s.f.start();
    assert.deepEqual([read.mock.callCount(), s.card(m).backgroundRunning], [1, false]);
    for (const [n, wait] of [30000, 60000, 120000, 240000, 240000].entries()) {
        s.time += wait - 1; await m.scan(); assert.equal(read.mock.callCount(), n + 1, `no retry before ${wait / 1000} seconds`);
        s.time += 1; await m.scan(); assert.equal(read.mock.callCount(), n + 2, `a retry after ${wait / 1000} seconds`);
    }
    failing = false; s.time += 240000; await m.scan();
    assert.deepEqual([read.mock.callCount(), s.card(m).lane, s.card(m).reason], [7, "working", "Background command running"]);
    failing = true; s.time += 30000; await m.scan();
    s.time += 30000; await m.scan();
    assert.equal(read.mock.callCount(), 9, "a successful check resets the delay to 30 seconds");
});

test("a confirmed shell keeps its card working for 90 seconds, so a slow recheck does not show it as finished", { skip: process.platform !== "win32" }, async t => {
    const s = await heldSession(t);
    let hold = false, release;
    const read = t.mock.method(backgroundSource, "read", async (pids, signal) => hold ? new Promise((resolve, reject) => {
        release = () => resolve(new Set(pids));
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    }) : new Set(pids));
    await writeFile(s.path, s.shell());
    const m = await s.f.start();
    assert.equal(s.card(m).reason, "Background command running");
    hold = true; s.time += 89999; await m.scan();
    assert.deepEqual([read.mock.callCount(), s.card(m).reason], [2, "Background command running"], "the last result still counts while the next check runs");
    s.time += 2; await m.scan();
    assert.equal(s.card(m).backgroundRunning, false, "a result older than 90 seconds no longer counts");
    release(); await m.scan();
    assert.equal(s.card(m).reason, "Background command running");
});

test("a read that starts after the file does records when it starts, so the check can look for a shell launched before it", async t => {
    const f = await fixture(t);
    const from = async text => { const id = randomUUID(); return (await readEvents(await f.disk(id, {}, text), id)).facts.jobsFrom; };
    const untimed = (type, data = {}) => JSON.stringify({ type, data }) + "\n";
    const cases = [
        ["a whole file holds every launch", start("A") + launch("k", 1) + event("assistant.turn_end", {}, 2), 0],
        ["a partial read starts at its first event", start("A") + pastWindow(5), when + 5],
        ["a partial read without times has no known start", start("A") + untimed("fixture.padding", { data: "x".repeat(65536) }).repeat(6) + untimed("assistant.turn_end"), null],
        ["a resume inside the read ends the shells before it", start("A") + pastWindow(5) + event("session.resume", {}, 6) + event("assistant.turn_end", {}, 7), 0],
        ["a shutdown inside the read ends the shells before it", start("A") + pastWindow(5) + event("session.shutdown", {}, 6), 0],
        ["an idle event inside the read ends the shells before it", start("A") + pastWindow(5) + event("session.idle", {}, 6), 0],
    ];
    for (const [name, text, expected] of cases) assert.equal(await from(text), expected, name);
});

test("a shell counts as running until its result, a receipt or a stop shows it ended", async t => {
    const f = await fixture(t);
    const running = async text => { const id = randomUUID(); return [...(await readEvents(await f.disk(id, {}, start("A") + text), id)).facts.jobs.keys()]; };
    const call = (key, toolName, args) => event("tool.execution_start", { toolCallId: key, toolName, arguments: args }, 1);
    const done = (key, data) => event("tool.execution_complete", { toolCallId: key, success: true, ...data }, 2);
    const receipt = text => ({ result: { content: `Output.\n${text}` } });
    const cases = [
        ["an async launch whose result has no exit keeps running", launch("k", 1) + done("k", { result: { content: "Started." } }), ["k"]],
        ["reading a shell counts it as running", call("r", "read_powershell", { shellId: "k" }) + done("r", { result: { content: "Still going." } }), ["k"]],
        ["an exit code ends it", launch("k", 1) + done("k", { shellExecution: { exitCode: 0 } }), []],
        ["a failed call ends it", launch("k", 1) + done("k", { success: false }), []],
        ["an exit reported by a call that started before the read ends the shell it names", launch("k", 1) + done("earlier", { result: { contents: [{ type: "shell_exit", shellId: "k" }] } }), []],
        ["a successful stop ends it", launch("k", 1) + call("s", "stop_powershell", { shellId: "k" }) + done("s"), []],
        ["an older runtime's running receipt counts the shell it names", call("t", "powershell", { command: "build" }) + done("t", receipt("<shellId: 12 running>")), ["12"]],
        ["an older runtime's completed receipt ends it", launch("k", 1) + done("k", receipt("<shellId: k completed with exit code 1>")), []],
    ];
    for (const [name, text, expected] of cases) assert.deepEqual(await running(text), expected, name);
});

test("a detached command counts as running after its turn and idle, until its completion notice, a stop or a failed launch", async t => {
    const f = await fixture(t);
    const running = async text => { const id = randomUUID(); return [...(await readEvents(await f.disk(id, {}, start("A") + text), id)).facts.jobs.keys()]; };
    const call = (key, toolName, args) => event("tool.execution_start", { toolCallId: key, toolName, arguments: args }, 1);
    const done = (key, data) => event("tool.execution_complete", { toolCallId: key, success: true, ...data }, 2);
    const detach = (key, args = {}) => call(key, "powershell", { command: "run", mode: "async", detach: true, ...args });
    const started = shellId => ({ result: { content: `<command started in detached background with shellId: ${shellId}>`, structuredContent: { shellId } } });
    const after = event("assistant.turn_end", {}, 3) + event("session.idle", {}, 4);
    const cases = [
        ["a detached launch with a named shell keeps running", detach("d", { shellId: "run-1" }) + done("d", started("run-1")), ["run-1"]],
        ["a detached launch without a name counts the shell the runtime assigns", detach("d") + done("d", started("838")), ["838"]],
        ["a detached command survives its turn end and idle", detach("d", { shellId: "run-1" }) + done("d", started("run-1")) + after, ["run-1"]],
        ["idle still ends an attached async shell beside it", launch("k", 1) + detach("d", { shellId: "run-1" }) + done("d", started("run-1")) + after, ["run-1"]],
        ["its completion notice ends it", detach("d", { shellId: "run-1" }) + done("d", started("run-1")) + after
            + event("system.notification", { kind: { type: "shell_detached_completed", shellId: "run-1" } }, 5), []],
        ["a successful stop ends it", detach("d", { shellId: "run-1" }) + done("d", started("run-1")) + after
            + call("s", "stop_powershell", { shellId: "run-1" }) + done("s"), []],
        ["a failed launch never counts", detach("d", { shellId: "run-1" }) + done("d", { success: false }), []],
        ["a new session start ends it", detach("d", { shellId: "run-1" }) + done("d", started("run-1")) + event("session.resume", {}, 5), []],
    ];
    for (const [name, text, expected] of cases) assert.deepEqual(await running(text), expected, name);
});

test("cached PR facts change only the pull and its dependent lane; a recorded close remains final and appears in the Inbox once", async t => {
    const f = await fixture(t), id = randomUUID(), db = f.db();
    desktop(db)(id);
    db.prepare(`INSERT INTO workspaces(id,session_id,created_pr_repo_full_name,created_pr_number,created_pr_state,created_pr_html_url)
        VALUES ('w',?,'team/sample',12,'open','https://forge.example/team/sample/pull/12')`).run(id);
    let cached = null;
    const m = await f.start({ readPullState: card => card.id === id ? cached : null });
    assert.equal(byId(m, id).lane, "waiting");
    cached = {status:"fresh",value:{state:"open",viewerDidAuthor:true},mark:{status:"fresh",review:"changes",checks:"failing"}};
    const marked = m.refresh().cards[0];
    assert.deepEqual([marked.pr.mark,marked.lane],[cached.mark,"waiting"],"display facts alone do not change the lane");
    cached = { status: "fresh", value: { state: "merged", title: "Cached title", url: "https://other.example" } };
    const c = m.refresh().cards[0];
    assert.deepEqual([c.pr.state, c.pr.title, c.pr.url, c.lane, c.reason, m.getBoard().counts.archive], ["merged", "Cached title", "https://forge.example/team/sample/pull/12", "archive", "Pull request merged", 1]);
    const path = await f.disk(id, {}, ask("choose")); await m.scan(); assert.equal(byId(m, id).lane, "needs");
    await appendFile(path, answer("choose", 1) + event("assistant.turn_end", {}, 2)); await m.scan(); assert.equal(byId(m, id).lane, "done");
    db.exec("UPDATE workspaces SET created_pr_state='merged'"); await m.scan();
    cached = { status: "fresh", value: { state: "open", title: "Stale" } }; m.refresh(); await m.scan();
    assert.equal(byId(m, id).pr.state, "merged"); assert.notEqual(byId(m, id).pr.title, "Stale");
    assert.deepEqual(m.getBoard().inbox.items.filter(i => i.kind === "pull-request").map(i => i.text), ["Pull request 12 is now merged."]);
});

/** Starts a monitor on a mocked timer that rereads everything once three checks of time have passed; tick() runs the next check and says whether it read every session folder. */
async function timed(t, f) {
    t.mock.timers.enable({ apis: ["setInterval"] });
    const listed = listings(t), m = await f.start({ timing: { ...timingDefaults, fullReread: 180000 } }), scan = t.mock.method(m, "scan");
    const tick = async () => {
        listed.length = 0;
        const before = scan.mock.callCount();
        t.mock.timers.tick(60000);
        assert.equal(scan.mock.callCount(), before + 1, "each tick starts one check");
        await scan.mock.calls.at(-1).result;
        return listed.includes("session-state") ? "full" : "light";
    };
    return { m, listed, tick };
}

test("most timer checks reread only what can change silently; every third one here rereads everything, and a full scan restarts the count", async t => {
    const f = await fixture(t), a = randomUUID();
    await f.disk(a);
    const { db, add } = usage(f);
    add.run(a, "first", 0);
    const { m, tick } = await timed(t, f);
    db.exec("UPDATE assistant_usage_events SET total_nano_aiu=100000000000");
    const seen = [];
    for (let i = 0; i < 4; i++) seen.push([await tick(), byId(m, a).cost.dollars]);
    assert.deepEqual(seen, [["light", 0], ["light", 0], ["full", 1], ["light", 1]], "an edited usage row shows at the next full check");
    await m.scan();
    assert.deepEqual([await tick(), await tick(), await tick()], ["light", "light", "full"], "a full scan restarts the count");
});

test("after a failed read every timer check rereads everything until a full read succeeds", async t => {
    const f = await fixture(t);
    await f.disk(randomUUID());
    const { m, listed, tick } = await timed(t, f);
    listed.refused = "session-state";
    await m.scan();
    assert.equal(m.getBoard().activityError, "Some local session records could not be read.");
    listed.refused = null;
    assert.deepEqual([await tick(), m.getBoard().activityError, await tick()], ["full", "", "light"]);
});

test("while the session folder is not watched every timer check rereads everything", async t => {
    const f = await fixture(t), id = randomUUID();
    const { m, tick } = await timed(t, f);
    assert.deepEqual([await tick(), m.getBoard().activityError, await tick()], ["full", "", "full"], "a missing session folder is not an error");
    await f.disk(id);
    const deadline = Date.now() + 3000;
    while (!byId(m, id) && Date.now() < deadline) await sleep(20);
    assert.ok(byId(m, id), "a watch finds the new session folder");
    await sleep(300);
    assert.equal(await tick(), "light", "once the folder is watched, checks are light again");
});

test("a failed watch makes the next timer check reread everything", async t => {
    const f = await fixture(t);
    await f.disk(randomUUID());
    const made = watches(t), { tick } = await timed(t, f);
    made.get("home").emit("error", new Error("The watch failed."));
    assert.deepEqual([await tick(), await tick()], ["full", "light"]);
});

test("a light timer check still rechecks a confirmed background command", { skip: process.platform !== "win32" }, async t => {
    const s = await heldSession(t);
    const read = t.mock.method(backgroundSource, "read", async pids => new Set(pids));
    await writeFile(s.path, s.shell());
    const { m, tick } = await timed(t, s.f);
    assert.equal(read.mock.callCount(), 1);
    s.time += 30000;
    assert.deepEqual([await tick(), read.mock.callCount(), s.card(m).reason], ["light", 2, "Background command running"]);
});

test("workspace values written over several lines keep or fold their lines, and quoted values are read as written", () => {
    const yaml = ["id: sample", "name: |", "  First line", "  Second line", "summary: >-", "  Folded one", "  folded two", "", "  Next paragraph",
        "branch: |2- # kept as written", "  topic", "cwd: 'it''s here'", "title: \"unfinished", "repository: null", "client_name: \"copilot-cli\"", "notes: >", "  last", ""].join("\n");
    assert.deepEqual({ ...parseWorkspace(yaml) }, { id: "sample", name: "First line\nSecond line", summary: "Folded one folded two\nNext paragraph",
        branch: "topic", cwd: "it's here", client_name: "copilot-cli", notes: "last" });
});

test("a card is named by the app, then by the session's name, summary or first message a person wrote", async t => {
    const f = await fixture(t, { scratch: true }), db = f.db(), add = desktop(db);
    const [block, summary, human, system] = Array.from({ length: 4 }, () => randomUUID());
    for (const id of [block, summary, human, system]) add(id);
    db.exec("UPDATE sessions SET title='New session'");
    await f.disk(summary, { summary: "Review **the** build" });
    await f.disk(human, {}, event("user.message", { content: "Please `check` this" }));
    await f.disk(system, {}, event("user.message", { content: "Automatic", source: "system" }));
    await f.disk(block);
    await writeFile(join(f.home, "session-state", block, "workspace.yaml"), `id: ${block}\nname: |\n  Fix the\n  login page\nsummary: Other\n`);
    const m = await f.start();
    assert.deepEqual([block, summary, human, system].map(id => byId(m, id).name), ["Fix the login page", "Review the build", "Please check this", "New session"]);
});

test("the log line and the short reason say what was read and why a read failed", () => {
    assert.equal(desktopNote({ status: "ok", version: 230, duplicates: 0 }), "Copilot app records are available. Database version 230.");
    assert.equal(desktopNote({ status: "ok", version: 218, duplicates: 1 }),
        "Copilot app records are available. Database version 218. 1 session is listed more than once in Copilot's records, so it cannot be opened from the board.");
    assert.equal(desktopNote({ status: "unavailable", version: null, reason: "" }), "Copilot app records could not be read. The database version could not be read. Reason: not known");
    assert.equal(desktopNote({ status: "missing" }), "Copilot app records were not found.");
    assert.equal(desktopNote({ status: "disabled" }), "Reading Copilot app records is turned off.");
    const busy = Object.assign(new Error("EBUSY: resource busy or locked, open 'C:\\sample\\data.db'"), { syscall: "open", code: "EBUSY" });
    assert.equal(failureReason(busy), "The database file could not be opened (EBUSY).", "a file error names no path");
    assert.equal(failureReason(new Error("no such column:\n  w.branch")), "no such column: workspaces.branch", "the query's short table name becomes the table name");
    assert.equal(failureReason(new Error("no such table: cpl.x in wt.path")), "no such table: chat_parent_links.x in worktrees.path");
    const long = failureReason(new Error("x".repeat(300)));
    assert.deepEqual([long.length, long.at(-1)], [200, "…"]);
    assert.equal(failureReason(undefined), "Unknown error");
});

test("a newer database version with every needed column is read and its sessions open", async t => {
    const f = await fixture(t, { scratch: true }), db = f.db(), id = randomUUID();
    if (process.env.CONTROL_TOWER_TEST_SCRATCH) assert.ok(f.desktopDb.startsWith(process.env.CONTROL_TOWER_TEST_SCRATCH), "the made-up database is in the scratch folder");
    desktop(db)(id); db.exec("PRAGMA user_version=230");
    const m = await f.start(), b = m.getBoard();
    assert.deepEqual([b.desktopDbStatus, b.desktopDbVersion, b.desktopDbReason, byId(m, id).source, byId(m, id).canOpenDesktop], ["ok", 230, "", "desktop", true]);
});

test("a session listed more than once is blocked alone, keeps its card and is counted once", async t => {
    const f = await fixture(t, { scratch: true }), db = f.db(), add = desktop(db), lines = [];
    const [linked, worked, gone, plain, unlisted] = Array.from({ length: 5 }, () => randomUUID());
    for (const id of [linked, worked, gone, plain]) add(id);
    const link = db.prepare("INSERT INTO chat_parent_links(session_id,parent_session_id) VALUES (?,?)");
    link.run(linked, randomUUID()); link.run(linked, randomUUID());
    const space = db.prepare("INSERT INTO workspaces(id,session_id,archived_at) VALUES (?,?,?)");
    space.run(randomUUID(), worked, null); space.run(randomUUID(), worked, "2026-01-01");
    space.run(randomUUID(), gone, "2026-01-01"); space.run(randomUUID(), gone, "2026-01-01");
    await f.disk(linked, { summary: "From the session files" });
    await f.disk(unlisted, {}, event("user.message", { content: "Hello" }));
    const m = await f.start({ log: line => lines.push(line) }), b = m.getBoard();
    assert.deepEqual([b.desktopDbStatus, b.desktopDbDuplicates], ["ok", 2], "a read that skips a duplicate still counts as working");
    assert.deepEqual(b.cards.map(c => c.id).sort(), [linked, worked, plain].sort(), "an archived duplicate and an unlisted session stay off the board");
    for (const id of [linked, worked]) {
        const c = byId(m, id);
        assert.deepEqual([c.source, c.canOpenDesktop, c.inApp, c.duplicateRecords], ["desktop", false, false, true]);
    }
    assert.equal(byId(m, linked).name, "From the session files", "the app's records of a duplicate are not used");
    assert.deepEqual([byId(m, plain).canOpenDesktop, byId(m, plain).duplicateRecords, byId(m, plain).name], [true, false, "Test chat"]);
    await m.scan();
    assert.deepEqual(lines.filter(l => l.startsWith("Copilot app records")),
        ["Copilot app records are available. Database version 218. 2 sessions are listed more than once in Copilot's records, so they cannot be opened from the board."]);
});

test("a missing needed column stops the read, names the column and hides nothing until the read works again", async t => {
    const f = await fixture(t, { scratch: true }), db = f.db(), listed = randomUUID(), unlisted = randomUUID(), lines = [];
    desktop(db)(listed);
    await f.disk(listed, {}, ask("listed"));
    await f.disk(unlisted, {}, ask("unlisted"));
    const m = await f.start({ log: line => lines.push(line) });
    const ids = () => m.getBoard().cards.map(c => c.id).sort(), inbox = () => m.getBoard().inbox.items.map(i => i.id).sort(), both = [listed, unlisted].sort();
    assert.deepEqual([ids(), inbox(), m.getBoard().inbox.unread], [[listed], [listed], 1], "a session the app does not list stays off the board and raises no alert");
    db.exec("ALTER TABLE workspaces RENAME COLUMN branch TO earlier_branch");
    await m.scan(); await m.scan();
    const b = m.getBoard();
    assert.deepEqual([b.desktopDbStatus, b.desktopDbVersion], ["unavailable", 218]);
    assert.match(b.desktopDbReason, /workspaces\.branch/);
    assert.deepEqual([ids(), inbox(), b.inbox.unread], [both, both, 2], "an unreadable database hides nothing");
    const failures = lines.filter(l => l.startsWith("Copilot app records could not be read."));
    assert.equal(failures.length, 1, "the log names a failure once");
    assert.match(failures[0], /^Copilot app records could not be read\. Database version 218\. Reason: .*branch/);
    db.exec("ALTER TABLE workspaces RENAME COLUMN earlier_branch TO branch");
    await m.scan();
    assert.deepEqual([ids(), inbox(), m.getBoard().inbox.unread], [[listed], [listed], 1], "an entry recorded while the read failed is hidden once it works");
    m.markInboxRead({ all: true });
    assert.equal(m.getBoard().inbox.unread, 0);
    db.exec("ALTER TABLE workspaces RENAME COLUMN branch TO earlier_branch");
    await m.scan();
    assert.deepEqual([inbox(), m.getBoard().inbox.unread], [both, 1], "a hidden entry is kept, and marking all read left it unread");
});

test("a file that is not a database hides nothing and its reason has no version", async t => {
    const f = await fixture(t, { scratch: true }), id = randomUUID();
    await writeFile(f.desktopDb, "not a database\n".repeat(100));
    await f.disk(id, {}, ask("q"));
    const m = await f.start(), b = m.getBoard();
    assert.deepEqual([b.desktopDbStatus, b.desktopDbVersion, b.desktopDbReason, byId(m, id)?.source, b.inbox.unread], ["unavailable", null, "Not a SQLite database", "unconfirmed", 1]);
});

test("an entry recorded with the app's records read stays after its session is deleted", async t => {
    const f = await fixture(t, { scratch: true }), db = f.db(), id = randomUUID();
    desktop(db)(id); await f.disk(id, {}, ask("kept"));
    const m = await f.start(), items = () => m.getBoard().inbox.items.map(i => [i.id, i.kind, i.v]);
    assert.deepEqual(items(), [[id, "asked", 2]]);
    db.prepare("DELETE FROM sessions WHERE id=?").run(id);
    await rm(join(f.home, "session-state", id), { recursive: true, force: true });
    await m.scan();
    assert.deepEqual([byId(m, id), items(), m.getBoard().inbox.unread], [undefined, [[id, "asked", 2]], 1]);
});

test("entries recorded without the app's records stay for archived sessions and are hidden for unlisted ones", async t => {
    const f = await fixture(t, { scratch: true }), archived = randomUUID(), unlisted = randomUUID();
    await f.disk(archived, {}, ask("a")); await f.disk(unlisted, {}, ask("u"));
    const m = await f.start();
    assert.deepEqual([m.getBoard().desktopDbStatus, m.getBoard().inbox.unread], ["missing", 2]);
    const db = f.db(); desktop(db)(archived);
    db.prepare("UPDATE sessions SET archived_at=updated_at WHERE id=?").run(archived);
    await m.scan();
    assert.deepEqual([m.getBoard().cards.length, m.getBoard().inbox.items.map(i => i.id), m.getBoard().inbox.unread], [0, [archived], 1]);
});

test("the CLI preview shows recent CLI sessions a person wrote in, and only they are marked for Agency", async t => {
    const f = await fixture(t, { scratch: true }), db = f.db(), day = 86400000;
    const [listed, recent, quiet, old, oldLive] = Array.from({ length: 5 }, () => randomUUID());
    desktop(db)(listed);
    const agency = event("tool.execution_start", { toolName: "view", toolCallId: "v", arguments: { path: "C:/Users/sample/AppData/Local/agency/plugins/a/SKILL.md" } });
    const cli = { cwd: f.root, client_name: "github/cli" };
    await f.disk(listed, {}, agency);
    await f.disk(recent, cli, event("user.message", { content: "Hello" }) + agency);
    await f.disk(quiet, { ...cli, client_name: "copilot-cli" }, event("user.message", { content: "Automatic", source: "system" }) + ask("q"));
    await f.disk(old, cli, event("user.message", { content: "Hello" }, -4 * day));
    await f.disk(oldLive, cli, event("user.message", { content: "Hello" }, -4 * day));
    await writeFile(join(f.home, "session-state", oldLive, `inuse.${process.pid}.lock`), "");
    const m = await f.start(), ids = () => m.getBoard().cards.map(c => c.id).sort();
    assert.deepEqual([ids(), m.getBoard().inbox.items.length], [[listed], 0], "CLI sessions are off by default");
    await m.setPreferences({ cliSessions: true });
    assert.deepEqual(ids(), [listed, recent, oldLive].sort(), "only recent or live CLI sessions a person wrote in show");
    assert.deepEqual([byId(m, recent).source, byId(m, recent).agency, byId(m, listed).agency], ["cli", true, false]);
    assert.equal(m.getBoard().inbox.items.some(i => i.id === quiet), false);
    await m.setPreferences({ appSessions: false });
    assert.deepEqual(ids(), [recent, oldLive].sort());
    await m.setPreferences({ cliSessions: false });
    assert.deepEqual(ids(), []);
});

test("a question in a session the app does not list raises no alert, while one the app lists does", async t => {
    const f = await fixture(t, { scratch: true }), db = f.db(), listed = randomUUID(), unlisted = randomUUID(), sent = [];
    desktop(db)(listed);
    const files = [await f.disk(listed), await f.disk(unlisted, { client_name: "copilot-cli" }, event("user.message", { content: "Hello" }))];
    const m = await f.start();
    // Hand the current board to the alert watcher first, so it treats only the next questions as new.
    t.after(watchAlerts({ subscribe: fn => { fn(m.getBoard()); return m.subscribe(fn); } }, alert => sent.push(alert.sessionId)));
    for (const file of files) await appendFile(file, ask("q", Date.now() - when));
    await m.scan();
    assert.deepEqual([sent, byId(m, unlisted), m.getBoard().inbox.items.map(i => i.id)], [[listed], undefined, [listed]]);
});

function listenForAlerts(monitor, sent) {
    return watchAlerts({subscribe(fn) { fn(monitor.getBoard()); return monitor.subscribe(fn); }}, alert => sent.push(alert.event));
}

test("Finished keeps the original end, one alert and its read history across shutdown, reopening, and monitor restart", async t => {
    let clock = when + 100;
    t.mock.method(Date, "now", () => clock);
    const f = await fixture(t), id = randomUUID(), file = await f.disk(id);
    let m = await f.start(), sent = [];
    await m.setPreferences({ finishedHours: 1, finishedAlerts: true });
    const off = listenForAlerts(m, sent);
    clock += 1000;
    await appendFile(file, event("user.message", {content:"Write"}, 200, {id:"human"})
        + event("assistant.message", {content:"Complete"}, 300) + event("hook.start", {hookType:"agentStop"}, 400)
        + event("assistant.turn_end", {}, 410));
    await m.scan();
    const at = when + 400;
    const check = () => assert.deepEqual([byId(m,id).lane, byId(m,id).stateSince, byId(m,id).lastTurnEndAt], ["done",at,at]);
    check();
    m.markInboxRead({all:true}); check(); m.markSeen(id); check();
    await appendFile(file, event("session.shutdown", {}, 500)); await m.scan(); check();
    await appendFile(file, event("session.resume", {}, 600)); await m.scan(); check();
    off(); await m.stop(); m = await f.start(); t.after(listenForAlerts(m, sent)); check();
    clock = at + 3600000 - 1; m.refresh(); check();
    clock++; m.refresh(); assert.equal(byId(m,id).lane, "quiet");
    assert.deepEqual(m.getBoard().inbox.items.map(i => [i.key,i.read,i.at]), [[`${id}:done:human`,true,at]]);
    assert.deepEqual(sent, ["Finished a turn"]);
});

function promptHook(hookType, key, ms, success = true) {
    return event("hook.start", {hookType, hookInvocationId:key}, ms, {id:key})
        + event("hook.end", {hookType, hookInvocationId:key, success}, ms + 1);
}

function finishedEntries(monitor) {
    return monitor.getBoard().inbox.items.filter(item => item.kind === "finished").map(({key,text,read}) => [key,text,read]);
}

test("failed prompt hooks keep the original finish without another alert before or after restart", async t => {
    for (const hookType of ["userPromptSubmitted", "userPromptTransformed"]) await t.test(hookType, async t => {
        let clock = when + 100;
        t.mock.method(Date, "now", () => clock);
        const f = await fixture(t), id = randomUUID();
        const file = await f.disk(id, {}, event("session.start", {sessionId:id}, 1));
        await writeFile(join(f.home, "session-state", id, `inuse.${process.pid}.lock`), "");
        let m = await f.start(), sent = [];
        await m.setPreferences({finishedAlerts:true});
        const off = listenForAlerts(m, sent);
        clock = when + 500;
        await appendFile(file, event("user.message", {content:"Start"}, 200, {id:"first"})
            + event("assistant.message", {content:"First reply"}, 300) + pastWindow(400));
        await m.scan();
        assert.deepEqual(sent, ["Finished a turn"]);
        m.markInboxRead({all:true});

        const checkFinished = () => {
            assert.deepEqual([byId(m,id).lane, byId(m,id).lastTurnEndAt], ["done", when+400]);
            assert.deepEqual(finishedEntries(m), [[`${id}:done:first`, "First reply", true]]);
            assert.equal(m.getBoard().inbox.items.filter(item => item.kind === "failed").length, 0);
        };
        clock = when + 800;
        const failed = {hookType, hookInvocationId:"failed-hook"};
        await appendFile(file, event("hook.start", failed, 600, {id:"failed-hook"}));
        await m.scan();
        assert.deepEqual(sent, ["Finished a turn"]);
        checkFinished();
        await appendFile(file, event("hook.end", {...failed, success:false}, 601));
        await m.scan();
        assert.deepEqual(sent, ["Finished a turn"]);
        checkFinished();
        off(); await m.stop(); m = await f.start();
        t.after(listenForAlerts(m, sent));
        await m.scan();
        assert.deepEqual(sent, ["Finished a turn"]);
        checkFinished();

        clock = when + 1000;
        await appendFile(file, event("user.message", {content:"Try again"}, 900, {id:"next"})
            + event("assistant.message", {content:"Second reply"}, 910) + event("assistant.turn_end", {}, 920));
        await m.scan();
        assert.deepEqual(sent, ["Finished a turn", "Finished a turn"]);
    });
});

test("a late prompt failure keeps the running turn but cannot name its completion", async t => {
    const earlier = source => event("user.message", {content:"Start", source}, 1, {id:"first"}) + event("assistant.turn_end", {}, 2);
    const cases = [
        ...["userPromptSubmitted", "userPromptTransformed"].flatMap(hookType => [
            {name:`${hookType} fails before work starts`, hookType, early:true, expected:["first"]},
            {name:`${hookType} fails after work starts`, hookType, expected:["first"]},
            {name:`${hookType} succeeds after work starts`, hookType, success:true, expected:["check", "first"]},
            {name:`${hookType} survives an assistant retry`, hookType, early:true, success:true,
                during:event("session.error", {message:"Retry"}, 9) + event("assistant.turn_start", {}, 10), expected:["check", "first"]},
            ...[false, true].map(withId => {
                const first = withId ? {hookType, hookInvocationId:"first-check"} : {hookType};
                return {name:`${hookType} succeeds ${withId ? "with" : "without"} an ID before an unnamed failure`, hookType, early:true, unnamed:true,
                    before:earlier("human") + event("hook.start", first, 3, {id:"success"}) + event("hook.end", {...first, success:true}, 4),
                    expected:["success", "first"]};
            }),
        ]),
        {name:"system continuation", before:earlier("system"), expected:[]},
        {name:"new turn after resume", before:earlier("human") + event("session.shutdown", {}, 3) + event("session.resume", {}, 4), expected:["step", "first"]},
        {name:"a second check survives", next:promptHook("userPromptTransformed", "second", 6), expected:["second", "first"]},
        {name:"a recorded user message wins", next:event("user.message", {content:"Next"}, 6, {id:"user"}), expected:["user", "first"]},
        {name:"a second check succeeds during work", during:promptHook("userPromptTransformed", "second", 9), expected:["second", "first"]},
        {name:"an unrelated check inside a user turn cannot claim it", next:event("user.message", {content:"Next"}, 6, {id:"user"}),
            during:promptHook("userPromptTransformed", "inside", 9), expected:["user", "first"]},
    ];
    for (const example of cases) await t.test(example.name, async t => {
        const {before = earlier("human"), next = "", hookType = "userPromptSubmitted", early, success = false, expected} = example;
        let clock = when + 4;
        t.mock.method(Date, "now", () => clock);
        const f = await fixture(t), id = randomUUID(), file = await f.disk(id, {}, before);
        await writeFile(join(f.home, "session-state", id, `inuse.${process.pid}.lock`), "");
        let m = await f.start();
        await m.setPreferences({finishedAlerts:true});
        const sent = [], off = listenForAlerts(m, sent);
        const hook = example.unnamed ? {hookType} : {hookType, hookInvocationId:"attempt"};
        const result = event("hook.end", {...hook, success}, early ? 7 : 12);
        clock = when + 15;
        await appendFile(file, event("hook.start", hook, 5, {id:"check"}) + next + (early ? result : "")
            + event("assistant.turn_start", {}, 8, {id:"step"}) + (example.during ?? ""));
        await m.scan();
        if (!early) await appendFile(file, result);
        await m.scan();
        assert.deepEqual([byId(m,id).lane, byId(m,id).lastTurnEndAt], ["working", 0]);
        await appendFile(file, event("assistant.message", {content:"Reply"}, 13) + pastWindow(14));
        await m.scan();
        const check = () => {
            assert.equal(byId(m,id).lane, expected.length ? "done" : "quiet");
            assert.deepEqual(finishedEntries(m).map(([key, , read]) => [key, read]), expected.map(key => [`${id}:done:${key}`, key === "first"]));
            assert.deepEqual(sent, expected.some(key => key !== "first") ? ["Finished a turn"] : []);
        };
        check();
        off(); await m.stop(); m = await f.start();
        t.after(listenForAlerts(m, sent));
        await m.scan();
        check();
    });
});

test("a check that ends after its turn cannot send a premature or repeated Finished alert", async t => {
    const cases = [
        ["userPromptSubmitted", false], ["userPromptSubmitted", true],
        ["userPromptTransformed", false], ["userPromptTransformed", true],
        ["userPromptSubmitted", false, true],
    ];
    for (const [hookType, success, reopen] of cases) await t.test(`${hookType} ${success ? "succeeds" : "fails"} after ${reopen ? "restart" : "turn end"}`, async t => {
        let clock = when + 4;
        t.mock.method(Date, "now", () => clock);
        const f = await fixture(t), id = randomUUID();
        const file = await f.disk(id, {}, event("user.message", {content:"Start"}, 1, {id:"first"})
            + event("assistant.message", {content:"First reply"}, 2) + event("assistant.turn_end", {}, 3));
        const hook = {hookType, hookInvocationId:"pending"};
        let m = await f.start();
        await m.setPreferences({finishedAlerts:true});
        const sent = [];
        let off = listenForAlerts(m, sent);
        clock = when + 20;
        await appendFile(file, event("hook.start", hook, 5, {id:"check"}) + event("assistant.turn_start", {}, 6)
            + event("assistant.message", {content:"Later reply"}, 7) + pastWindow(8) + event("hook.start", {hookType:"agentStop"}, 9));
        await m.scan();
        const expected = [[`${id}:done:first`, "First reply", true]];
        assert.equal(byId(m,id).lane, "done");
        assert.deepEqual(finishedEntries(m), expected);
        assert.deepEqual(sent, []);
        if (reopen) {
            off(); await m.stop(); m = await f.start();
            off = listenForAlerts(m, sent);
            assert.deepEqual(finishedEntries(m), expected);
        }
        await appendFile(file, event("hook.end", {...hook, success}, 10));
        await m.scan();
        if (success) expected.unshift([`${id}:done:check`, "Later reply", false]);
        const check = () => {
            assert.deepEqual(finishedEntries(m), expected);
            assert.equal(m.getBoard().inbox.items[0].rawText, success ? "Later reply" : "First reply");
            assert.equal(byId(m,id).lastTurnEndAt, when+8);
            assert.deepEqual(sent, success ? ["Finished a turn"] : []);
        };
        check();
        off(); await m.stop(); m = await f.start();
        t.after(listenForAlerts(m, sent));
        await m.scan();
        check();
    });
});

test("a second check gives a continuation its own reply only on success, in either result order", async t => {
    const first = {hookType:"userPromptSubmitted", hookInvocationId:"first"};
    const next = {hookType:"userPromptTransformed", hookInvocationId:"next"};
    const sequences = [
        ["first result before next check", 5, 9, false],
        ["first result after continuation", 12, 9, false],
        ["both results delayed, first succeeds first", 12, 13, false],
        ["both results delayed, second fails first", 13, 12, false],
        ["the second check succeeds before its turn ends", 12, 9, true],
        ["both succeed, second succeeds first", 13, 12, true],
    ];
    for (const [name, firstAt, nextAt, success] of sequences) await t.test(name, async t => {
        let clock = when;
        t.mock.method(Date, "now", () => clock);
        const f = await fixture(t), id = randomUUID(), file = await f.disk(id);
        const m = await f.start(), sent = [];
        await m.setPreferences({finishedAlerts:true});
        const off = listenForAlerts(m, sent);
        const rows = [
            [1, "hook.start", first, "submitted"], [2, "assistant.turn_start", {}, "step"], [3, "assistant.message", {content:"First reply"}],
            [4, "assistant.turn_end"], [firstAt, "hook.end", {...first, success:true}], [6, "hook.start", next, "transformed"],
            [7, "assistant.turn_start"], [nextAt, "hook.end", {...next, success}], [10, "assistant.message", {content:"Continuation"}],
            [11, "assistant.turn_end"],
        ];
        const expected = [];
        for (const [ms, type, data, key] of rows.sort(([a], [b]) => a - b)) {
            clock = when + ms;
            await appendFile(file, event(type, data, ms, {id:key}));
            await m.scan();
            if (ms === firstAt) expected.push([`${id}:done:submitted`, "First reply", false]);
            if (success && ms === Math.max(11, nextAt)) expected.unshift([`${id}:done:transformed`, "Continuation", false]);
            assert.deepEqual(sent, expected.map(() => "Finished a turn"));
            assert.deepEqual(finishedEntries(m), expected);
        }
        off(); await m.stop();
        const reopened = await f.start();
        t.after(listenForAlerts(reopened, sent));
        await reopened.scan();
        assert.deepEqual(finishedEntries(reopened), expected);
        assert.deepEqual(sent, expected.map(() => "Finished a turn"));
    });
});

test("a long chain of failed continuations still waits for the first reply's check", async t => {
    const f = await fixture(t), id = randomUUID();
    const checks = Array.from({length:80}, (_, i) => ({hookType:"userPromptSubmitted", hookInvocationId:`check-${i}`}));
    const file = await f.disk(id, {}, checks.map((hook, i) =>
        event("hook.start", hook, 3*i, {id:`prompt-${i}`}) + event("assistant.message", {content:`Reply ${i}`}, 3*i+1)
        + event("assistant.turn_end", {}, 3*i+2)).join(""));
    const m = await f.start();
    await appendFile(file, checks.slice(1).reverse().map((hook, i) => event("hook.end", {...hook, success:false}, 300+i)).join(""));
    await m.scan();
    assert.deepEqual(finishedEntries(m), []);
    await appendFile(file, event("hook.end", {...checks[0], success:true}, 400));
    await m.scan();
    assert.deepEqual(finishedEntries(m), [[`${id}:done:prompt-0`, "Reply 0", false]]);
});

test("a delayed result after restart recovers only the matching earlier finish", async t => {
    const cases = ["userPromptSubmitted", "userPromptTransformed"].flatMap(type => [
        [`${type} succeeds inside the window`, type, 3, true],
        [`${type} succeeds outside the window`, type, 4, true],
        [`${type} fails with the turn end outside the window`, type, 4, false],
        [`${type} fails with the turn end inside the window`, type, 4, false, true],
    ]);
    for (const [name, hookType, count, success, beforeEnd] of cases) await t.test(name, async t => {
        const f = await fixture(t), id = randomUUID(), old = -10 * 86400000;
        const file = await f.disk(id, {}, event("user.message", {content:"Old"}, old, {id:"old"}) + event("assistant.turn_end", {}, old+1));
        const hook = {hookType, hookInvocationId:"earlier"};
        const padding = event("fixture.padding", {data:"x".repeat(66000)}, 6).repeat(count);
        const earlier = event("hook.start", hook, 3, {id:"check"}) + event("assistant.turn_start", {}, 4)
            + event("assistant.message", {content:"Earlier reply"}, 5) + (beforeEnd ? padding : "")
            + event("assistant.turn_end", {}, 6) + (beforeEnd ? "" : padding);
        const newer = event("user.message", {content:"Next"}, 8, {id:"next"}) + event("assistant.message", {content:"New reply"}, 9)
            + event("assistant.turn_end", {}, 10);
        const next = [`${id}:done:next`, "New reply", false], expected = [next];
        if (success) expected.push([`${id}:done:check`, "Earlier reply", false]);
        let m = await f.start();
        await appendFile(file, earlier + newer);
        await m.scan();
        assert.deepEqual(finishedEntries(m), [next]);
        await m.stop(); m = await f.start();
        assert.deepEqual(finishedEntries(m), [next]);
        await appendFile(file, event("hook.end", {...hook, success}, 11));
        await m.scan();
        assert.deepEqual(finishedEntries(m), expected);
        assert.equal(m.getBoard().inbox.items[0].rawText, "New reply");
        assert.equal(byId(m,id).lastTurnEndAt, when+10);
        await m.stop();
        m = await f.start();
        assert.deepEqual(finishedEntries(m), expected);
        if (success) assert.equal(m.getBoard().inbox.items[1].rawText, "Earlier reply");
    });
});

test("the result of an earlier prompt check cannot replace a newer user turn", async t => {
    const f = await fixture(t), id = randomUUID(), hook = {hookType:"userPromptSubmitted", hookInvocationId:"earlier"};
    const file = await f.disk(id, {}, event("hook.start", hook, 1, {id:"check"}) + event("assistant.turn_start", {}, 2)
        + event("assistant.message", {content:"First reply"}, 3) + event("assistant.turn_end", {}, 4));
    const m = await f.start();
    assert.deepEqual(finishedEntries(m), []);
    await appendFile(file, event("user.message", {content:"Next"}, 5, {id:"next"})
        + event("hook.end", {...hook, success:true}, 6) + event("assistant.message", {content:"New reply"}, 7)
        + event("assistant.turn_end", {}, 8));
    await m.scan();
    const expected = [[`${id}:done:next`, "New reply", false], [`${id}:done:check`, "First reply", false]];
    assert.deepEqual(finishedEntries(m), expected);
    assert.equal(byId(m,id).lastTurnEndAt, when+8);
    await m.stop();
    assert.deepEqual(finishedEntries(await f.start()), expected);
});

test("an unanswered check cannot take an unnamed result from a later prompt after resume", async t => {
    const f = await fixture(t), id = randomUUID(), hook = {hookType:"userPromptSubmitted"};
    const file = await f.disk(id, {}, event("hook.start", hook, 1, {id:"earlier"}) + event("assistant.turn_start", {}, 2)
        + event("assistant.turn_end", {}, 3) + event("session.resume", {}, 4));
    const m = await f.start();
    await appendFile(file, event("hook.start", hook, 5, {id:"next"}) + event("hook.end", {...hook, success:true}, 6)
        + event("assistant.turn_start", {}, 7) + event("assistant.message", {content:"New reply"}, 8) + event("assistant.turn_end", {}, 9));
    await m.scan();
    assert.deepEqual(finishedEntries(m), [[`${id}:done:next`, "New reply", false]]);
});

test("a failed prompt cannot give a continuation or a later prompt its notification key", async t => {
    for (const hookType of ["userPromptSubmitted", "userPromptTransformed"]) await t.test(hookType, async t => {
        const f = await fixture(t), id = randomUUID();
        const file = await f.disk(id, {}, event("user.message", {content:"Start"}, 1, {id:"first"})
            + event("assistant.message", {content:"First reply"}, 2) + event("assistant.turn_end", {}, 3)
            + event("hook.start", {hookType}, 4, {id:"failed"}));
        const m = await f.start();
        await appendFile(file, event("hook.end", {hookType, success:false}, 5)
            + event("assistant.turn_start", {}, 6) + event("assistant.turn_end", {}, 7));
        await m.scan();
        const first = [`${id}:done:first`, "First reply", true];
        assert.deepEqual(finishedEntries(m), [first]);

        const failed = {hookType, hookInvocationId:"attempt"};
        await appendFile(file, event("hook.start", failed, 8, {id:"unsuccessful"}) + promptHook(hookType, "retry", 9)
            + event("hook.end", {...failed, success:false}, 11) + event("assistant.turn_start", {}, 12, {id:"step"})
            + event("assistant.message", {content:"New reply"}, 13) + event("assistant.turn_end", {}, 14));
        await m.scan();
        assert.deepEqual(finishedEntries(m), [[`${id}:done:retry`, "New reply", false], first]);
    });
});

test("a main-session tool, but not a helper's tool, can confirm a prompt without an assistant message", async t => {
    const f = await fixture(t), id = randomUUID();
    const file = await f.disk(id, {}, event("user.message", {content:"Start"}, 1, {id:"first"})
        + event("assistant.message", {content:"First reply"}, 2) + event("assistant.turn_end", {}, 3));
    await writeFile(join(f.home, "session-state", id, `inuse.${process.pid}.lock`), "");
    const m = await f.start(), tool = {toolName:"view", toolCallId:"call"};
    await appendFile(file, promptHook("userPromptSubmitted", "next", 4)
        + event("tool.execution_start", tool, 6, {agentId:"helper"}));
    await m.scan();
    assert.equal(byId(m,id).lane, "done");
    await appendFile(file, event("tool.execution_start", tool, 7));
    await m.scan();
    const card = byId(m,id);
    assert.deepEqual([card.lane, card.workingSince, card.tool], ["working", when+7, "view"]);
    await appendFile(file, event("tool.execution_complete", {toolCallId:"call", success:true}, 8)
        + event("hook.start", {hookType:"agentStop"}, 9));
    await m.scan();
    assert.deepEqual([byId(m,id).lane, byId(m,id).lastTurnEndAt], ["done", when+9]);
    assert.deepEqual(finishedEntries(m), [[`${id}:done:next`, "Finished its turn.", false], [`${id}:done:first`, "First reply", true]]);
});

test("a prompt hook gets a new Finished entry only when later work confirms the turn", async t => {
    for (const [source, hookType] of [["human", "userPromptTransformed"], ["system", "userPromptSubmitted"]]) await t.test(source, async t => {
        const f = await fixture(t), id = randomUUID(), file = await f.disk(id, {}, event("user.message", {content:"First", source}, 1, {id:"first"})
            + event("assistant.message", {content:"First reply"}, 2) + event("assistant.turn_end", {}, 3));
        const m = await f.start();
        await appendFile(file, promptHook(hookType, "confirmed-hook", 4));
        await m.scan();
        assert.equal(byId(m,id).lastTurnEndAt, when+3);

        const start = source === "human" ? event("assistant.turn_start", {}, 6, {id:"assistant-start"}) : "";
        await appendFile(file, start + event("assistant.message", {content:"Second reply"}, 7) + event("assistant.turn_end", {}, 8));
        await m.scan();
        const expected = [[`${id}:done:confirmed-hook`, "Second reply", false]];
        if (source === "human") expected.push([`${id}:done:first`, "First reply", true]);
        assert.equal(byId(m,id).lane, "done");
        assert.deepEqual(finishedEntries(m), expected);
    });
});

function checkedPrompt(id, checks = promptHook("userPromptSubmitted", "submitted", 2) + promptHook("userPromptTransformed", "transformed", 4)) {
    return event("session.start", {sessionId:id}, 1) + checks + event("assistant.turn_start", {}, 6, {id:"assistant-start"})
        + event("assistant.message", {content:"Saved reply"}, 7);
}

test("an upgrade keeps a read Finished notification under its original prompt hook key", async t => {
    const short = event("assistant.turn_end", {}, 8), long = pastWindow(8);
    const cases = [
        ["short log", "submitted", short],
        ["both checks before the read window", "transformed", long],
        ["an earlier upgrade already added an unread copy", "transformed", long, undefined, true],
        ...["userPromptSubmitted", "userPromptTransformed"].map(type =>
            [`${type} failed before a retry`, "failed", short, promptHook(type, "failed", 2, false) + promptHook(type, "retry", 4)]),
        ["a failed second check before the window", "failed", long,
            promptHook("userPromptSubmitted", "submitted", 2) + promptHook("userPromptTransformed", "failed", 4, false)],
        ["a check inside a recorded user turn", "inside", long,
            event("user.message", {content:"Start"}, 2, {id:"user"}) + promptHook("userPromptSubmitted", "inside", 4, false)],
    ];
    for (const [name, savedHook, end, checks, duplicate] of cases) await t.test(name, async t => {
        let clock = when + 100;
        t.mock.method(Date, "now", () => clock);
        const f = await fixture(t), id = randomUUID(), key = `${id}:done:${savedHook}`;
        await f.disk(id, {}, checkedPrompt(id, checks) + end);
        const saved = {id, key, kind:"finished", text:"Saved reply", at:when+8, read:true, resolved:false};
        const inbox = [saved];
        if (duplicate) inbox.push({...saved, key:`${id}:done:submitted`, read:false});
        await seedNotifications(f, inbox, 1);
        let m = await f.start();
        const expected = [[key, "Saved reply", true]];
        assert.deepEqual(finishedEntries(m), expected);
        await m.stop(); m = await f.start();
        assert.deepEqual(finishedEntries(m), expected);
        clock += 86400000;
        m.refresh();
        assert.deepEqual(finishedEntries(m), []);
        await m.stop(); m = await f.start();
        assert.deepEqual(finishedEntries(m), []);
    });
});

test("a saved hook ID or completion time alone cannot absorb another Finished notification", async t => {
    const f = await fixture(t), id = randomUUID();
    await f.disk(id, {}, checkedPrompt(id) + pastWindow(8));
    const saved = {id, kind:"finished", text:"Saved reply", read:true};
    await seedNotifications(f, [{...saved, key:`${id}:done:transformed`, at:when+1}, {...saved, key:`${id}:done:other`, at:when+8}]);
    const m = await f.start();
    assert.deepEqual(finishedEntries(m).filter(([, , read]) => !read), [[`${id}:done:submitted`, "Saved reply", false]]);
    assert.equal(finishedEntries(m).length, 3);
});

test("an expired completion stays expired even when another prompt check left an unread copy", async t => {
    for (const retired of ["submitted", "transformed"]) await t.test(`retired ${retired}`, async t => {
        const f = await fixture(t), id = randomUUID(), key = name => `${id}:done:${name}`;
        const checks = promptHook("userPromptSubmitted", "submitted", 1) + promptHook("userPromptTransformed", "retry", 3, false)
            + promptHook("userPromptTransformed", "transformed", 5);
        await f.disk(id, {}, checkedPrompt(id, checks) + pastWindow(8));
        const inbox = ["submitted", "retry", "transformed", "unrelated"].filter(name => name !== retired)
            .map(name => ({id, key:key(name), kind:"finished", text:"Saved reply", at:when+8, read:false}));
        const path = await seedNotifications(f, inbox, 7, [key(retired)]);
        for (let i = 0; i < 2; i++) {
            const m = await f.start();
            assert.deepEqual(finishedEntries(m), [[key("unrelated"), "Saved reply", false]]);
            await m.stop();
            assert.deepEqual(JSON.parse(await readFile(path, "utf8")).retiredInbox, [key(retired)]);
        }
    });
});

test("a continuation's saved notification belongs to its own finish, not the earlier reply", async t => {
    const id = randomUUID();
    const first = {id, key:`${id}:done:first`, at:when+3, kind:"finished", text:"First reply", read:false};
    const later = {id, key:`${id}:done:check`, at:when+9, kind:"finished", text:"Later reply", read:true};
    const log = event("user.message", {content:"Start"}, 1, {id:"first"})
        + event("assistant.message", {content:first.text}, 2) + event("assistant.turn_end", {}, 3)
        + promptHook("userPromptSubmitted", "check", 4, false) + event("assistant.turn_start", {}, 6)
        + event("assistant.message", {content:later.text}, 7) + pastWindow(9);
    const cases = [
        ["later finish expired", [first], [later.key]],
        ["only the later read entry was saved", [later], []],
        ["both finishes were saved", [later, first], []],
        ["only the earlier finish expired", [{...later, read:false}], [first.key]],
    ];
    for (const [name, saved, retired] of cases) await t.test(name, async t => {
        const f = await fixture(t);
        await f.disk(id, {}, log);
        const path = await seedNotifications(f, saved, 7, retired);
        for (let i = 0; i < 2; i++) {
            const m = await f.start();
            assert.deepEqual(m.getBoard().inbox.items.map(({key,at,rawText,read}) => [key,at,rawText,read]),
                saved.map(({key,at,text,read}) => [key,at,text,read]));
            await m.stop();
            assert.deepEqual(JSON.parse(await readFile(path, "utf8")).retiredInbox, retired);
        }
    });
});

test("cold replay keeps the Finished notification key, reply and read state with prompt hooks before the tail", async t => {
    const cases = [
        ["prompt hook confirmed by work", "confirmed-hook",
            promptHook("userPromptTransformed", "confirmed-hook", 1) + event("assistant.turn_start", {}, 3, {id:"assistant-start"})],
        ["failed hook during a confirmed user turn", "user",
            event("user.message", {content:"Start"}, 1, {id:"user"}) + event("assistant.turn_start", {}, 2)
                + promptHook("userPromptSubmitted", "failed-hook", 3, false)],
        ["successful check inside a turn that started before the first lookback", "user",
            event("user.message", {content:"Start"}, 1, {id:"user"}) + event("fixture.padding", {data:"x".repeat(65536)}, 2).repeat(6)
                + promptHook("userPromptTransformed", "inside", 3)],
        ["a continuation after a failed prompt", "user",
            event("user.message", {content:"Start"}, 1, {id:"user"}) + event("assistant.message", {content:"Saved reply"}, 2)
                + event("assistant.turn_end", {}, 2) + promptHook("userPromptSubmitted", "failed-hook", 3, false) + event("assistant.turn_start", {}, 5)],
    ];
    for (const [name, origin, beforeReply] of cases) await t.test(name, async t => {
        const f = await fixture(t), id = randomUUID(), file = await f.disk(id);
        let m = await f.start();
        await appendFile(file, beforeReply + event("assistant.message", {content:"Saved reply"}, 6) + pastWindow(7));
        await m.scan();
        m.markInboxRead({all:true});
        const expected = [[`${id}:done:${origin}`, "Saved reply", true]];
        assert.deepEqual(finishedEntries(m), expected);
        await m.stop(); m = await f.start();
        assert.equal(byId(m,id).lastTurnEndAt, when+7);
        assert.deepEqual(finishedEntries(m), expected);
    });
});

test("recovering a prompt after a turn end reads the same bytes regardless of earlier log length", async t => {
    const f = await fixture(t), id = randomUUID(), file = await f.disk(id);
    const padding = event("fixture.padding", {data:"x".repeat(65536)}, 1);
    const prior = promptHook("userPromptSubmitted", "old", 2) + event("assistant.turn_start", {}, 4) + event("assistant.turn_end", {}, 5);
    const late = {hookType:"userPromptSubmitted", hookInvocationId:"pending"};
    const prompt = promptHook("userPromptSubmitted", "latest", 6)
        + promptHook("userPromptTransformed", "transformed", 8) + event("assistant.turn_start", {}, 10)
        + event("assistant.message", {content:"First reply"}, 11);
    const waiting = event("hook.start", late, 6, {id:"latest"}) + event("assistant.turn_start", {}, 10)
        + event("assistant.message", {content:"First reply"}, 11);
    const replaced = waiting + event("assistant.turn_end", {}, 12) + padding.repeat(4)
        + event("user.message", {content:"Next"}, 13, {id:"next"}) + event("assistant.turn_end", {}, 14);
    const gap = event("fixture.padding", {data:"x".repeat(330000)}, 5);
    const cases = [
        ["prompt before the window", prompt + pastWindow(12)],
        ["prompt inside the window", gap + prompt + event("assistant.turn_end", {}, 12)],
        ["a recorded user message replaces a pending check", gap + event("hook.start", late, 6, {id:"ignored"})
            + event("user.message", {content:"Request"}, 9, {id:"latest"}) + event("assistant.message", {content:"First reply"}, 11)
            + event("assistant.turn_end", {}, 12) + event("hook.end", {...late, success:false}, 13)],
        ["successful result after completion", waiting + pastWindow(12) + event("hook.end", {...late, success:true}, 13)],
        ["success after a newer turn and restart", replaced, true],
        ["failure after a newer turn and restart", replaced, false],
        ["continuation after a failed check", prompt + event("assistant.turn_end", {}, 12) + promptHook("userPromptSubmitted", "failed", 13, false)
            + event("assistant.turn_start", {}, 15) + event("assistant.message", {content:"Continuation"}, 16) + pastWindow(17)],
    ];
    for (const [name, recent, success] of cases) await t.test(name, async () => {
        const bytes = [];
        for (const count of [64, 256]) {
            await writeFile(file, event("session.start", {sessionId:id}) + padding.repeat(count) + prior + recent);
            // A model lookup has its own backward search; measure only recovery of the notification.
            const tally = {bytes:0, reads:0, readMs:0};
            const options = {findModel:false, tally};
            let result = await readEvents(file, id, undefined, options);
            if (success !== undefined) {
                await appendFile(file, event("hook.end", {...late, success}, 15));
                result = await readEvents(file, id, result, options);
            }
            const {facts} = result;
            assert.equal(facts.finishKey, success === undefined ? "latest" : "next");
            assert.equal(facts.history.get("done:latest")?.text, success === false ? undefined : "First reply");
            bytes.push(tally.bytes);
        }
        assert.equal(bytes[0], bytes[1]);
        assert.ok(bytes[0] < 2 * 1024 * 1024);
    });
});

test("recovering an older turn for context does not bring back expired read notifications on upgrade", async t => {
    const f = await fixture(t), id = randomUUID(), old = -10 * 86400000;
    await f.disk(id, {}, event("user.message", {content:"Old"}, old, {id:"expired"})
        + event("assistant.message", {content:"Expired reply"}, old+1) + event("assistant.turn_end", {}, old+2)
        + event("session.resume", {}, 1) + event("assistant.turn_start", {}, 2, {id:"recent"})
        + promptHook("userPromptTransformed", "inside", 3, false)
        + event("assistant.message", {content:"Recent reply"}, 5) + pastWindow(6));
    const key = `${id}:done:recent`;
    await seedNotifications(f, [{id, key, kind:"finished", text:"Recent reply", at:when+6, read:true}]);
    const m = await f.start();
    assert.deepEqual(finishedEntries(m), [[key, "Recent reply", true]]);
    assert.equal(m.getBoard().inbox.unread, 0);
});

test("a second end marker in the read window preserves the original finish time and full reply", async t => {
    const reply = "Original **reply** ".padEnd(1000, "x");
    const later = event("user.message", {content:"Next"}, 6, {id:"next"})
        + event("assistant.message", {content:"New reply"}, 7) + event("assistant.turn_end", {}, 8);
    for (const [name, suffix] of [["last turn", ""], ["another turn follows", later]]) await t.test(name, async t => {
        const f = await fixture(t), id = randomUUID();
        // Start the last 256 KiB inside agentStop, so turn_end is the first complete record.
        const tail = event("assistant.turn_end", {}, 5) + suffix;
        const bytes = 256 * 1024 - 20 - Buffer.byteLength(tail + event("fixture.padding", {data:""}, 9));
        await f.disk(id, {}, event("user.message", {content:"Earlier"}, -1, {id:"unrelated"}) + event("assistant.turn_end", {}, 0)
            + event("user.message", {content:"First"}, 1, {id:"first"})
            + event("fixture.padding", {data:"x".repeat(65536)}, 2).repeat(6)
            + event("assistant.message", {content:reply}, 3) + event("hook.start", {hookType:"agentStop"}, 4)
            + tail + event("fixture.padding", {data:"x".repeat(bytes)}, 9));
        const m = await f.start();
        const expected = [[`${id}:done:first`, when+4, reply]];
        if (suffix) expected.unshift([`${id}:done:next`, when+8, "New reply"]);
        assert.deepEqual(m.getBoard().inbox.items.map(item => [item.key, item.at, item.rawText]), expected);
    });
});

test("Finished cold replay finds an older completion before shutdown and does not restore a superseded turn", async t => {
    const f = await fixture(t), id = randomUUID(), file = await f.disk(id, {}, event("user.message", {content:"Start"}, 1, {id:"first"})
        + event("assistant.message", {content:"Old reply"}, 2) + event("assistant.turn_end", {}, 3)
        + event("filler", {padding:"x".repeat(66000)}, 4).repeat(5) + event("session.shutdown", {}, 5) + event("session.resume", {}, 6));
    let m = await f.start();
    assert.deepEqual([byId(m,id).lane,byId(m,id).stateSince], ["done",when+3]);
    const lock = join(f.home, "session-state", id, `inuse.${process.pid}.lock`); await writeFile(lock, "");
    await appendFile(file, event("user.message", {content:"Next"}, 7)); await m.scan(); assert.equal(byId(m,id).lane, "working");
    await appendFile(file, ask("later",8)); await m.scan(); assert.equal(byId(m,id).lane, "needs");
    await appendFile(file, answer("later",9) + event("session.task_complete",{success:false,summary:"Failed"},10));
    await m.scan(); assert.equal(byId(m,id).lane, "failed");
    await appendFile(file, event("session.shutdown", {}, 11) + event("session.resume", {}, 12));
    await rm(lock); await m.scan(); assert.notEqual(byId(m,id).lane, "done"); await m.stop(); m = await f.start();
    assert.notEqual(byId(m,id).lane, "done");
    assert.equal(m.getBoard().inbox.items.filter(i=>i.kind === "finished").length, 1);
});

test("Finished yields to a newer interruption and after exact expiry uses the existing pull and inactivity rules", async t => {
    const f = await fixture(t), db = f.db(), add = desktop(db);
    const ids = Array.from({length:5}, () => randomUUID());
    for (const [i,id] of ids.entries()) {
        add(id); await f.disk(id, {}, event("assistant.turn_end", {}, 10));
        if (i < 2) db.prepare("INSERT INTO workspaces(id,session_id,created_pr_repo_full_name,created_pr_number,created_pr_state) VALUES (?,?, 'org/example',1,?)").run(randomUUID(),id,["open","merged"][i]);
    }
    db.prepare("UPDATE sessions SET was_interrupted=1,updated_at=? WHERE id=?").run(new Date(when+11).toISOString(),ids[3]);
    db.prepare("UPDATE sessions SET was_interrupted=1,interruption_reason='error',updated_at=? WHERE id=?").run(new Date(when+11).toISOString(),ids[4]);
    let clock = when + 10 + 3600000 - 1; t.mock.method(Date,"now",()=>clock);
    const m = await f.start(); await m.setPreferences({finishedHours:1,archiveDays:0.01});
    const states = () => ids.map(id=>byId(m,id).lane);
    assert.deepEqual(states(), ["waiting","done","done","stopped","failed"], "an open delivery pull request waits on others and never ages into Finished");
    ids.forEach(id=>m.markSeen(id)); assert.deepEqual(states(), ["waiting","done","done","stopped","failed"]);
    clock++; m.refresh(); assert.deepEqual(states(), ["waiting","archive","archive","stopped","failed"]);
    assert.equal(db.prepare("SELECT count(*) AS n FROM sessions WHERE archived_at IS NOT NULL").get().n, 0);
});

test("a completed turn beyond the cold-read boundary keeps its original notification key and source", async t => {
    const f=await fixture(t), human=randomUUID(), system=randomUUID();
    const files=[await f.disk(human,{},event("user.message",{content:"Message"},1,{id:"human"})),
        await f.disk(system,{},event("user.message",{content:"Scheduled",source:"system"},1,{id:"timer"}))];
    let m=await f.start();
    for (const file of files) await appendFile(file,event("padding",{text:"x".repeat(90000)},2).repeat(4)
        +event("assistant.message",{content:"End"},3)+event("assistant.turn_end",{},4)+event("session.shutdown",{},5));
    await m.scan(); m.markInboxRead({all:true}); await m.stop(); m=await f.start();
    assert.deepEqual(m.getBoard().inbox.items.map(i=>[i.id,i.key,i.at,i.read]),[[human,`${human}:done:human`,when+4,true]]);
    assert.deepEqual([byId(m,human).stateSince,byId(m,system).lane],[when+4,"quiet"]);
});

test("assistant continuations for one prompt keep one notification, but new work after a resume gets its own", async t => {
    const f=await fixture(t),id=randomUUID(),file=await f.disk(id,{},event("user.message",{content:"Request"},1,{id:"prompt"})
        +event("assistant.turn_end",{},2)+event("assistant.turn_start",{},3,{id:"step"})+event("assistant.turn_end",{},4));
    const m=await f.start(),keys=()=>m.getBoard().inbox.items.filter(i=>i.kind==="finished").map(i=>i.key);
    assert.deepEqual(keys(),[`${id}:done:prompt`]);
    await appendFile(file,event("session.resume",{},5)+event("assistant.turn_start",{},6,{id:"next"})+event("assistant.turn_end",{},7));
    await m.scan(); assert.deepEqual(keys(),[`${id}:done:next`,`${id}:done:prompt`]);
    await appendFile(file,event("session.task_complete",{success:false,summary:"Late failure"},8)+event("session.shutdown",{},9)+event("session.resume",{},10));
    await m.scan(); assert.notEqual(byId(m,id).lane,"done"); assert.equal(keys().length,2);
});

test("closing during a new unfinished turn cannot revive the previous Finished card",async t=>{
    const f=await fixture(t),id=randomUUID(),file=await f.disk(id,{},event("user.message",{content:"First"},1)+event("assistant.turn_end",{},2));
    const m=await f.start(); assert.equal(byId(m,id).lane,"done");
    await appendFile(file,event("user.message",{content:"Next"},3)+event("session.shutdown",{},4)+event("session.resume",{},5));
    await m.scan(); assert.deepEqual([byId(m,id).lane,m.getBoard().inbox.items.map(i=>i.kind)],["quiet",["finished"]]);
});

test("long CLI logs keep real early messages, never helper-only ones; both switches and saved filters remain independent", async t => {
    const f = await fixture(t), [listed,recent,live,old,helper] = Array.from({length:5},()=>randomUUID());
    desktop(f.db())(listed);
    const cli = {client_name:"copilot-cli", cwd: f.root}, ids = () => m.getBoard().cards.map(c=>c.id).sort();
    for (const id of [listed,recent,live,old,helper]) {
        const time = [old,live].includes(id) ? -4*86400000 : 1;
        const middle = id === helper ? event("user.message",{content:"Helper",agentId:"worker"},time)
            + event("user.message",{content:"Helper"},time,{agentId:"child"}) + event("user.message",{source:"system",content:"Automatic"},time)
            + event("user.message",{parentToolCallId:"tool",content:"Nested"},time) : event("user.message",{content:"**"},time);
        await f.disk(id,cli,event("session.start",{sessionId:id},time) + event("padding",{text:"x".repeat(140000)},time)
            + middle + event("padding",{text:"x".repeat(100000)},time).repeat(4) + event("assistant.turn_end",{},time));
    }
    await writeFile(join(f.home,"session-state",live,`inuse.${process.pid}.lock`),"");
    const m = await f.start(); assert.deepEqual(ids(),[listed]);
    await m.setView({...m.getBoard().view,withPr:true,query:"retained"});
    const scanned = listings(t);
    await m.setPreferences({cliSessions:true}); assert.deepEqual(ids(),[listed,recent,live].sort());
    assert.ok(scanned.includes(recent) && !scanned.includes(listed),"enabling CLI fills the missing human evidence without rereading a listed app session");
    assert.deepEqual([byId(m,listed).source,byId(m,listed).canOpenDesktop,m.getBoard().view.query,m.getBoard().view.withPr],["desktop",true,"retained",true]);
    await m.setPreferences({appSessions:false}); assert.deepEqual(ids(),[recent,live].sort());
    await m.setPreferences({cliSessions:false}); assert.deepEqual(ids(),[]);
});

test("expanded activity has original text but cards, notifications and stored settings retain plain previews", async t => {
    const f = await fixture(t), a = randomUUID(), b = randomUUID(), text = "**Result**\n\n- One\n- `two`\n\n```\n<b>literal</b>\n```";
    desktop(f.db())(a);
    for(const id of [a,b]) await f.disk(id, {client_name:"copilot-cli"}, event("user.message",{content:"Go"},1)
        + event("assistant.message",{content:text},2) + event("assistant.turn_end",{},3));
    const m=await f.start(); await m.setPreferences({cliSessions:true});
    for(const id of [a,b]) {
        const item=m.getBoard().inbox.items.find(i=>i.id===id);
        assert.deepEqual([item.rawText,item.text,byId(m,id).lastText], [text,"Result - One - two literal","Result - One - two literal"]);
        assert.equal(Object.hasOwn(byId(m,id),"rawText"),false);
    }
    await m.stop();
    const saved=JSON.parse(await readFile(join(f.dataDir,(await readdir(f.dataDir))[0]),"utf8"));
    assert.ok(saved.inbox.every(i=>!Object.hasOwn(i,"rawText")));
});

test("last scan time reports actual reads only and Ready to merge uses the current cache even without a new scan", async t => {
    const f=await fixture(t); let now=when, cache={items:[{id:"a"}],notices:["one host unavailable"]};
    t.mock.method(Date,"now",()=>now);
    const m=await f.start({getReadyPulls:()=>cache});
    assert.deepEqual([m.getBoard().lastScanAt,m.getBoard().readyPulls],[when,cache]);
    now++; cache={items:[],notices:[]}; await m.setTheme("light"); m.refresh();
    assert.deepEqual([m.getBoard().lastScanAt,m.getBoard().readyPulls],[when,cache]);
    now++; await m.scan({full:false}); assert.equal(m.getBoard().lastScanAt,now);
});

test("session reads keep the last attempt, last complete read and current failure apart, and the board carries the saved timing and pull status", async t => {
    const f=await fixture(t); await f.disk(randomUUID());
    let now=when, pull={outcome:"ok"}; t.mock.method(Date,"now",()=>now);
    const listed=listings(t), timing={...timingDefaults,stillWaiting:20000,reconcileEvery:30000,fullReread:120000,pullLifetime:60000};
    const m=await f.start({timing,getPullStatus:()=>pull});
    assert.deepEqual([m.getBoard().sessionRead,m.getBoard().timing,m.getBoard().pullStatus],[{attemptAt:when,successAt:when,failure:""},timing,pull]);
    now++; listed.refused="session-state"; await m.scan();
    assert.deepEqual(m.getBoard().sessionRead,{attemptAt:when+1,successAt:when,failure:"Some local session records could not be read."});
    now++; listed.refused=null; await m.scan({full:false});
    assert.deepEqual(m.getBoard().sessionRead,{attemptAt:when+2,successAt:when,failure:"Some local session records could not be read."},"a partial read is never a complete read");
    now++; pull={outcome:"partial"}; await m.scan();
    assert.deepEqual([m.getBoard().sessionRead,m.getBoard().pullStatus],[{attemptAt:when+3,successAt:when+3,failure:""},pull]);
    const plain=await (await fixture(t)).start();
    assert.deepEqual([plain.getBoard().timing,plain.getBoard().pullStatus],[timingDefaults,null]);
});

test("the saved session check interval and full reread time decide when the timer checks", async t => {
    const f=await fixture(t); await f.disk(randomUUID()); t.mock.timers.enable({ apis: ["setInterval"] });
    const listed=listings(t), m=await f.start({timing:{...timingDefaults,reconcileEvery:30000,fullReread:60000}}), scan=t.mock.method(m,"scan");
    const kinds=[];
    for (let i=0;i<2;i++) { listed.length=0; t.mock.timers.tick(30000); assert.equal(scan.mock.callCount(),i+1); await scan.mock.calls.at(-1).result; kinds.push(listed.includes("session-state")?"full":"light"); }
    assert.deepEqual(kinds,["light","full"],"each saved interval runs one check, and the one that reaches the full reread time rereads everything");
});

test("Project filters follow known ancestry through hidden intermediates; locations, chat variants and automation stay independent", async t => {
    const f=await fixture(t), db=f.db(), add=desktop(db);
    db.exec(`CREATE TABLE persistent_projects(session_id TEXT);
        CREATE TABLE workflow_runs(session_id TEXT,workspace_id TEXT);
        CREATE TABLE app_state(key TEXT,value TEXT);
        ALTER TABLE workspaces ADD COLUMN coordinating_creator_session_id TEXT;
        ALTER TABLE chat_parent_links ADD COLUMN coordinating_creator_session_id TEXT;
        ALTER TABLE projects ADD COLUMN container_kind TEXT`);
    const [a,b,hidden,grand,leaf,other,chat,my,unrelated,cycle1,cycle2,missing,workspaceChild] = Array.from({length:13},()=>randomUUID());
    for (const id of [a,b,hidden,grand,leaf,other,chat,my,unrelated,cycle1,cycle2,missing,workspaceChild]) add(id,id===other?"cloud":"local");
    const edge=(child,parent)=>db.prepare("INSERT INTO chat_parent_links(session_id,parent_session_id) VALUES (?,?)").run(child,parent);
    for(const id of [a,b]) {
        db.prepare("UPDATE sessions SET session_type='agent',title=? WHERE id=?").run(id===a?"Release 12":"Release 2",id);
        db.prepare("INSERT INTO persistent_projects(session_id) VALUES (?)").run(id);
    }
    db.prepare("UPDATE sessions SET archived_at=updated_at,title='Hidden parent' WHERE id=?").run(hidden);
    db.prepare("INSERT INTO chat_parent_links(session_id,coordinating_creator_session_id) VALUES (?,?)").run(hidden,a);
    edge(leaf,grand); edge(chat,b); edge(cycle1,cycle2); edge(cycle2,cycle1); edge(missing,randomUUID());
    db.prepare("INSERT INTO app_state VALUES ('my_copilot_session_id',?)").run(my);
    const place=(id,name,path,kind)=>db.prepare("INSERT INTO projects(id,name,main_repo_path,container_kind) VALUES (?,?,?,?)").run(id,name,path,kind);
    place("folder","Sample","C:\\b","folder"); place("repo","Sample","C:\\a","repository"); place("collection","Tools","","collection");
    db.exec("INSERT INTO project_repository_bindings VALUES ('repo','https://forge.example/team/sample')");
    const ws=(id,p,w,parent)=>db.prepare("INSERT INTO workspaces(id,session_id,project_id,coordinating_creator_session_id) VALUES (?,?,?,?)").run(w,id,p,parent);
    ws(grand,"folder","work-a",hidden); ws(other,"repo","work-b",b); ws(unrelated,"collection","work-c",null); ws(workspaceChild,"folder","work-d",null);
    db.exec("INSERT INTO workspace_parent_links VALUES ('work-d','work-a')");
    db.prepare("INSERT INTO workflow_runs VALUES (?,null)").run(chat); db.prepare("INSERT INTO workflow_runs VALUES (null,'work-b')").run();
    const m=await f.start(), board=m.getBoard(), get=id=>byId(m,id);
    assert.deepEqual(board.projects,[{id:b,name:"Release 2"},{id:a,name:"Release 12"}]);
    assert.deepEqual(board.locations.map(l=>[l.id,l.name,l.kind,l.path,l.repositoryUrl]),[
        ["repo","Sample","repository","C:\\a","https://forge.example/team/sample"],["folder","Sample","folder","C:\\b",""],["collection","Tools","collection","",""]]);
    assert.deepEqual([get(a).sessionKind,get(a).chat,get(a).projectIds,get(hidden),get(grand).parentName,get(grand).sessionKind,get(leaf).projectIds],
        ["project",false,[],undefined,"Hidden parent","workspace",[a]]);
    assert.deepEqual([get(other).projectIds,get(other).locationId,get(other).automation,get(other).executionLocation,get(chat).sessionKind,get(chat).automation,get(my).myCopilot,get(chat).myCopilot],
        [[b],"repo",true,"cloud","chat",true,true,false]);
    assert.deepEqual([get(unrelated).projectIds,get(cycle1).projectIds,get(cycle2).projectIds,get(missing).projectIds,board.projectMembershipIncomplete],[[],[],[],[],true]);
    assert.deepEqual([get(workspaceChild).parentId,get(workspaceChild).projectIds],[grand,[a]]);
    db.prepare("DELETE FROM chat_parent_links WHERE session_id IN (?,?,?)").run(cycle1,cycle2,missing);
    await m.scan(); assert.equal(m.getBoard().projectMembershipIncomplete,false);
    await m.setView({...board.view,projects:[a,b,a],locations:["folder"],chats:true,withPr:true});
    await m.stop(); const restored=await f.start();
    assert.deepEqual([restored.getBoard().view.projects,restored.getBoard().view.locations,restored.getBoard().view.chats,restored.getBoard().view.withPr],[[a,b],["folder"],true,true]);
    await restored.stop();
    const path=join(f.dataDir,(await readdir(f.dataDir))[0]), saved=JSON.parse(await readFile(path));
    delete saved.view.projects; saved.view.locations=["Sample","Tools"]; await writeFile(path,JSON.stringify(saved));
    db.close(); await rename(f.desktopDb,f.desktopDb+".held");
    const offline=await f.start(); await offline.setTheme("light"); await offline.stop(); await rename(f.desktopDb+".held",f.desktopDb);
    const legacy=await f.start();
    assert.deepEqual(legacy.getBoard().view.locations,["Sample","collection"],"only uniquely named legacy choices migrate");
    f.db().exec("DROP TABLE persistent_projects"); await legacy.scan();
    assert.deepEqual([legacy.getBoard().projectMembershipIncomplete,byId(legacy,leaf).projectIds,byId(legacy,a).sessionKind],[true,[],"unknown"]);
});

test("registered side chats and workspace children keep their actual parents, even across a workspace boundary", async t => {
    const f=await fixture(t),db=f.db(),add=desktop(db),[project,work,side,other]=Array.from({length:4},()=>randomUUID());
    for (const id of [project,work,side,other]) add(id);
    db.exec(`CREATE TABLE persistent_projects(session_id TEXT); ALTER TABLE workspaces ADD COLUMN creator_session_id TEXT;
        CREATE TABLE session_side_chats(session_id TEXT,parent_session_id TEXT);
        CREATE TABLE workspace_side_chats(session_id TEXT,workspace_id TEXT)`);
    db.prepare("UPDATE sessions SET session_type='agent' WHERE id=?").run(project);
    db.prepare("INSERT INTO persistent_projects VALUES (?)").run(project);
    db.prepare("INSERT INTO workspaces(id,session_id,creator_session_id) VALUES ('workspace',?,?)").run(work,project);
    db.prepare("INSERT INTO workspace_side_chats VALUES (?,'workspace')").run(side);
    db.prepare("INSERT INTO session_side_chats VALUES (?,?)").run(other,side);
    const m=await f.start();
    assert.deepEqual([work,side,other].map(id=>[byId(m,id).parentId,byId(m,id).projectIds]),[[project,[project]],[work,[project]],[side,[project]]]);
    db.exec("UPDATE workspace_side_chats SET workspace_id='unknown'");
    await m.scan(); assert.deepEqual([byId(m,other).projectIds,m.getBoard().projectMembershipIncomplete],[[],true]);
});

test("Locations show recorded provider URLs and known GitHub hosts but never credentials or guessed hosts",async t=>{
    const f=await fixture(t),db=f.db(); desktop(db);
    db.exec(`ALTER TABLE projects ADD COLUMN github_owner TEXT; ALTER TABLE projects ADD COLUMN github_repo TEXT;
        ALTER TABLE projects ADD COLUMN github_account_id TEXT; CREATE TABLE accounts(id TEXT,host TEXT);
        INSERT INTO accounts VALUES ('account','github.example');
        INSERT INTO projects VALUES ('a','Provider','a',null,null,null),('b','Private','b',null,null,null),
            ('c','Known host','c','owner','repo','account'),('d','Unknown host','d','owner','repo','unknown');
        INSERT INTO project_repository_bindings VALUES ('a','https://dev.azure.com/org/Team%20A/_git/sample'),('b','https://name:secret@example.com/org/repo')`);
    const m=await f.start(),urls=Object.fromEntries(m.getBoard().locations.map(l=>[l.id,l.repositoryUrl]));
    assert.deepEqual(urls,{a:"https://dev.azure.com/org/Team%20A/_git/sample",b:"",c:"https://github.example/owner/repo",d:""});
});

test("a Board menu timing change is saved, applies to the next check without a restart, and a bad value keeps the saved ones", async t => {
    const f=await fixture(t); await f.disk(randomUUID()); t.mock.timers.enable({ apis: ["setInterval"] });
    const m=await f.start({timing:{...timingDefaults,fullReread:120000}}), scan=t.mock.method(m,"scan");
    await m.setTiming({reconcileEvery:120000,cliVisibleDays:7});
    assert.deepEqual([m.getBoard().timing.reconcileEvery,m.getBoard().timing.cliVisibleDays,m.getBoard().timing.fullReread],[120000,7,120000]);
    t.mock.timers.tick(60000); assert.equal(scan.mock.callCount(),0,"the old one minute check no longer runs");
    t.mock.timers.tick(60000); assert.equal(scan.mock.callCount(),1,"the new two minute check runs");
    await scan.mock.calls.at(-1).result;
    const saved=m.getBoard().timing;
    await assert.rejects(m.setTiming({reconcileEvery:1}),/Invalid timing setting/);
    await assert.rejects(m.setTiming({backgroundRetry:60000,backgroundRetryMax:30000}),/retry/i);
    await assert.rejects(m.setTiming({unknown:1}),/Invalid timing setting/);
    await assert.rejects(m.setTiming({}),/Choose a timing setting/);
    assert.deepEqual(m.getBoard().timing,saved);
    await m.stop(); const again=await f.start({timing:timingDefaults});
    assert.deepEqual(again.getBoard().timing,saved,"saved timing wins over the startup value");
    const {settingsPath}=await settingsFile(f), data=JSON.parse(await readFile(settingsPath,"utf8"));
    await again.stop(); data.timing.reconcileEvery=-5; data.timing.pullRetry="soon"; await writeFile(settingsPath,JSON.stringify(data));
    assert.deepEqual((await f.start()).getBoard().timing,{...saved,reconcileEvery:timingDefaults.reconcileEvery,pullRetry:timingDefaults.pullRetry},"an invalid saved value falls back alone");
    assert.deepEqual(timingSettings({timing:{fullEvery:4}}).fullReread,240000,"an older saved check count becomes a time");
});

test("the command-line visibility age is its own setting, separate from the archive age", async t => {
    const f=await fixture(t), id=randomUUID(); desktop(f.db())(randomUUID());
    await f.disk(id,{client_name:"copilot-cli",cwd:f.root},event("session.start",{sessionId:id},-4*86400000)+event("user.message",{content:"Old"},-4*86400000)+event("assistant.turn_end",{},-4*86400000+1));
    const m=await f.start(); await m.setPreferences({cliSessions:true,archiveDays:null});
    assert.equal(byId(m,id),undefined,"older than the default 3 days");
    await m.setTiming({cliVisibleDays:5}); await m.scan(); assert.equal(byId(m,id).lane,"quiet","the archive setting is unchanged");
    await m.setPreferences({archiveDays:1}); assert.equal(byId(m,id).lane,"archive");
});

test("case 1: a pinned working card that asks keeps its pin slot with a Needs you status, counts as waiting for you, and returns to Working after the answer", async t => {
    const f=await fixture(t), [id,other]=[randomUUID(),randomUUID()], add=desktop(f.db()); add(id); add(other);
    const path=await f.disk(id,{},event("user.message",{content:"Go"},1)); await f.disk(other,{},event("assistant.turn_end",{},1));
    await writeFile(join(f.home,"session-state",id,`inuse.${process.pid}.lock`),"");
    const m=await f.start(); await m.setPinned(other,true); await m.setPinned(id,true);
    assert.deepEqual([byId(m,id).lane,m.getBoard().pinned],["working",[id,other]]);
    await appendFile(path,ask("q",2)); await m.scan();
    assert.deepEqual([byId(m,id).lane,m.getBoard().pinned,m.getBoard().counts.needs],["needs",[id,other],1]);
    m.markSeen(id); assert.deepEqual([byId(m,id).lane,m.getBoard().counts.needs],["needs",1],"reading is not an answer");
    await appendFile(path,answer("q",3)); await m.scan();
    assert.deepEqual([byId(m,id).lane,m.getBoard().pinned,m.getBoard().cards.filter(c=>c.id===id).length],["working",[id,other],1]);
});

test("case 9: two sessions share one pull request; one asks permission and the other is snoozed, and neither is listed twice", async t => {
    const f=await fixture(t), db=f.db(), add=desktop(db), [a,b]=[randomUUID(),randomUUID()];
    for (const id of [a,b]) { add(id); db.prepare("INSERT INTO workspaces(id,session_id,created_pr_repo_full_name,created_pr_number,created_pr_state) VALUES (?,?,'org/example',7,'open')").run(randomUUID(),id); }
    await f.disk(a,{},event("permission.requested",{requestId:"p",permissionRequest:{kind:"read"}},1)); await f.disk(b,{},event("assistant.turn_end",{},1));
    const m=await f.start(); await m.setPreferences({finishedHours:0}); await m.snooze(b);
    const cards=m.getBoard().cards;
    assert.deepEqual([cards.filter(c=>c.id===a).length,cards.filter(c=>c.id===b).length,byId(m,a).lane,byId(m,b).hidden,byId(m,b).lane],[1,1,"needs",true,"waiting"]);
    await m.restore(b); assert.deepEqual([byId(m,b).hidden,byId(m,b).snoozedUntil],[false,0]);
});

test("case 12: a snooze holds through a new question until its deadline or Restore, and a new request releases a dismissal in the same group", async t => {
    const f=await fixture(t), id=randomUUID(); let now=Date.now(); t.mock.method(Date,"now",()=>now);
    const path=await f.disk(id,{},ask("one",1)), m=await f.start();
    await m.snooze(id); const until=byId(m,id).snoozedUntil;
    await appendFile(path,answer("one",2)+ask("two",3)); await m.scan();
    assert.deepEqual([byId(m,id).lane,byId(m,id).hidden,byId(m,id).snoozedUntil],["needs",true,until],"no early wake-up");
    now=until; m.refresh(); assert.deepEqual([byId(m,id).hidden,byId(m,id).snoozedUntil],[false,0],"visible again at the deadline, and the ended snooze is forgotten");
    await m.dismiss(id); assert.equal(byId(m,id).dismissed,true);
    await appendFile(path,answer("two",4)+ask("three",5)); await m.scan();
    assert.deepEqual([byId(m,id).lane,byId(m,id).dismissed],["needs",false]);
});

test("case 12: a new pull request action releases a dismissal even when the reason wording stays the same", async t => {
    const f=await fixture(t), id=randomUUID(), db=f.db(); desktop(db)(id);
    db.prepare("INSERT INTO workspaces(id,session_id,created_pr_repo_full_name,created_pr_number,created_pr_state) VALUES ('w',?,'team/sample',12,'open')").run(id);
    let head="a1"; const m=await f.start({readPullState:c=>c.id===id?{status:"fresh",value:{state:"open",head,changesRequestedBy:["Ana"]}}:null});
    assert.deepEqual([byId(m,id).lane,byId(m,id).reason],["needs","Changes requested by Ana"]);
    await m.dismiss(id); m.refresh(); assert.equal(byId(m,id).dismissed,true,"the same action stays dismissed");
    head="b2"; m.refresh();
    assert.deepEqual([byId(m,id).reason,byId(m,id).dismissed],["Changes requested by Ana",false],"a change request on a new commit is a new action");
});

test("a snooze until tomorrow ends at the next local midnight, and changing the default leaves an existing deadline alone", async t => {
    const f=await fixture(t), [a,b]=[randomUUID(),randomUUID()];
    await f.disk(a,{},ask("one",1)); await f.disk(b,{},ask("two",1));
    const m=await f.start(); await m.setPreferences({snoozeHours:"tomorrow"}); await m.snooze(a);
    const midnight=new Date(); midnight.setHours(24,0,0,0);
    assert.equal(byId(m,a).snoozedUntil,midnight.getTime());
    await m.setPreferences({snoozeHours:4}); assert.equal(byId(m,a).snoozedUntil,midnight.getTime());
    const before=Date.now(); await m.snooze(b); assert.ok(byId(m,b).snoozedUntil>=before+4*3600000);
});

test("background command checks follow a timing change without a restart and double the retry delay up to the saved maximum", { skip: process.platform !== "win32" }, async t => {
    const s = await heldSession(t);
    const read = t.mock.method(backgroundSource, "read", async () => { throw new Error("The process query failed."); });
    await writeFile(s.path, s.shell());
    const m = await s.f.start(); await m.setTiming({backgroundRetry:10000,backgroundRetryMax:25000});
    for (const [n, wait] of [10000, 20000, 25000, 25000].entries()) {
        s.time += wait - 1; await m.scan(); assert.equal(read.mock.callCount(), n + 1, `no retry before ${wait / 1000} seconds`);
        s.time += 1; await m.scan(); assert.equal(read.mock.callCount(), n + 2, `a retry after ${wait / 1000} seconds`);
    }
});