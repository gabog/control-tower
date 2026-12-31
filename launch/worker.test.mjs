import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { appendFile, mkdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";
import { Worker } from "node:worker_threads";
import { DatabaseSync } from "node:sqlite";
import { nativeFixture } from "./native-fixture.test-support.mjs";
import { settingsFile } from "../watch-sessions/settings.mjs";
import { timingDefaults } from "../watch-sessions/timing.mjs";

const event = (type, data) => JSON.stringify({ type, timestamp: new Date().toISOString(), data }) + "\n";

// On Windows os.homedir() in a worker uses the process home, not just its thread-local environment.
function workerEnv(t, root, home) {
    for (const key of ["USERPROFILE", "HOME"]) {
        const previous = process.env[key];
        process.env[key] = root;
        t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
    }
    const path = (process.env.PATH || "").split(delimiter).filter(dir => !existsSync(join(dir,process.platform === "win32" ? "gh.exe" : "gh"))).join(delimiter);
    return { ...process.env, PATH:path, ProgramFiles:root, LOCALAPPDATA:root, COPILOT_HOME: home, GH_CONFIG_DIR: join(root, "gh"), CONTROL_TOWER_PR_HOST: "" };
}

test("the worker serves the board, asks the main process to copy, passes on a refusal, reports a saved theme and stops", { timeout: 15000 }, async t => {
    const root = await nativeFixture(t), home = join(root, "home"), id = randomUUID();
    const folder = join(home, "session-state", id);
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "workspace.yaml"), `id: ${JSON.stringify(id)}\ncwd: ${JSON.stringify(root)}\nclient_name: "copilot-cli"`);
    await writeFile(join(folder, "events.jsonl"), event("session.start", { selectedModel: "auto" }) + event("user.message", { content: "Hello" }));
    const env = workerEnv(t, root, home);
    for (const key of ["CONTROL_TOWER_DESKTOP_DB", "CONTROL_TOWER_PR_HOST", "CONTROL_TOWER_EDGE_PATH"]) delete env[key];
    const { settingsDir, settingsPath } = await settingsFile({ home, dataDir: join(root, "settings") });
    await mkdir(settingsDir, { recursive: true }); await writeFile(settingsPath, JSON.stringify({ timing: { stillWaiting: 20000, pullLifetime: -1 } }));
    const worker = new Worker(new URL("./worker.mjs", import.meta.url), { env, workerData: { dataDir: join(root, "settings"), desktopInstalled: false, theme: "breeze" } });
    const heard = [], wake = [];
    worker.on("message", message => { heard.push(message); for (const resume of wake.splice(0)) resume(); });
    t.after(() => worker.terminate());
    async function next(type) {
        for (;;) {
            const failed = heard.find(m => m.type === "failed");
            if (failed) throw new Error(failed.message);
            const index = heard.findIndex(message => message.type === type);
            if (index >= 0) return heard.splice(index, 1)[0];
            await new Promise(resume => wake.push(resume));
        }
    }
    const { url } = await next("ready");
    const post = (route, body) => fetch(url + route, { method: "POST", body: JSON.stringify(body),
        headers: { Origin: new URL(url).origin, "content-type": "application/json", "x-monitor-request": "1" } });
    await next("loaded");
    const board = await (await fetch(url + "api/board")).json(), card = board.cards.find(c => c.id === id);
    assert.deepEqual(board.readyPulls.items, []);
    assert.ok(board.readyPulls.notices.some(n => n.message === "Control Tower did not find the GitHub command line."));
    assert.deepEqual([board.timing, board.pullStatus.outcome, board.pullStatus.lifetime], [{ ...timingDefaults, stillWaiting: 20000 }, "cli", 300000],
        "saved timings reach the board, an unsafe value keeps its default, and a missing GitHub CLI is reported");
    assert.equal(card?.actions["copy-resume"], true);

    const copied = post("api/action", { action: "copy-resume", id }), copy = await next("copy");
    assert.equal(copy.text, `copilot --resume=${id}`);
    worker.postMessage({ type: "reply", id: copy.id });
    assert.equal((await copied).status, 200);

    const refused = post("api/action", { action: "copy-resume", id }), retry = await next("copy");
    worker.postMessage({ type: "reply", id: retry.id, error: "The clipboard is busy." });
    const response = await refused;
    assert.deepEqual([response.status, (await response.json()).error], [400, "The clipboard is busy."]);

    const checking = post("api/app-update/check", {}), check = await next("appUpdate");
    assert.deepEqual(check, { type: "appUpdate", id: check.id, action: "check", version: undefined });
    const updateStatus = { supported: true, state: "checking" };
    worker.postMessage({ type: "reply", id: check.id, value: updateStatus });
    assert.deepEqual(await (await checking).json(), updateStatus);

    const timed = await post("api/timing", { pullLifetime: 600000 });
    assert.deepEqual([timed.status, (await (await fetch(url + "api/board")).json()).pullStatus.lifetime], [200, 600000],
        "a Settings change reaches the pull request reader without a restart");
    assert.equal((await post("api/timing", { pullLifetime: 1 })).status, 400);
    assert.equal((await (await fetch(url + "api/board")).json()).timing.pullLifetime, 600000, "a rejected value keeps the saved one");
    assert.equal((await post("api/theme", { theme: "light" })).status, 200);
    assert.deepEqual(await next("theme"), { type: "theme", theme: "light" });
    await t.test("the worker separates the problem switch from performance and renews the internal run after clearing", async () => {
        assert.equal((await next("recordProblems")).on, true);
        const initial = await next("perfRecording");
        assert.ok(initial.on && initial.run);
        const saved = await (await post("api/preferences", { recordProblems: false, keepCrashDumps: true })).json();
        assert.equal((await next("recordProblems")).on, false);
        assert.deepEqual([saved.preferences.recordPerformance, saved.preferences.keepCrashDumps], [true, true]);
        assert.equal((await post("api/performance/clear", {})).status, 200);
        const changed = await next("perfRecording");
        assert.ok(changed.on && changed.run && changed.run !== initial.run);
        const request = post("api/problems/latest", {}), read = await next("problemRecords");
        const errors = { latest: null, recordCount: 1, lastErrorAtUtc: new Date().toISOString(), recording: false, dumpsActive: false };
        worker.postMessage({ type: "reply", id: read.id, value: { ...errors, run: changed.run } });
        assert.deepEqual(await (await request).json(), errors);
    });
    await t.test("problem and app-update changes reach the window on the existing stream without private data", async () => {
        const res = await fetch(url + "api/stream", { signal: AbortSignal.timeout(3000) });
        const stream = res.body.pipeThrough(new TextDecoderStream()).getReader();
        try {
            worker.postMessage({ type: "problemsChanged" });
            worker.postMessage({ type: "appUpdateChanged" });
            let data = "";
            while (!["problems", "app-update"].every(event => data.includes(`event: ${event}\ndata: {}\n\n`))) {
                const { value, done } = await stream.read();
                assert.equal(done, false);
                data += value;
            }
            assert.match(data, /event: problems\ndata: \{\}\n\n/);
            assert.match(data, /event: app-update\ndata: \{\}\n\n/);
        } finally { await stream.cancel(); }
    });
    worker.postMessage({ type: "stop" });
    await next("stopped");
    assert.deepEqual(heard.filter(message => message.type === "failed"), []);
});

test("the Windows worker matches real request and finished history, rechecks desktop clicks and does not replay on restart", { skip: process.platform !== "win32", timeout: 30000 }, async t => {
    const root = await nativeFixture(t), home = join(root, "fake-home"), dataDir = join(root, "board"), dbPath = join(home, "data.db");
    const id = randomUUID(), other = randomUUID(), folder = join(home, "session-state", id), file = join(folder, "events.jsonl");
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "workspace.yaml"), `id: "${id}"\nclient_name: "copilot-app"`);
    await writeFile(file, event("session.start", {}) + event("user.message", { content: "Synthetic request" }));
    const db = new DatabaseSync(dbPath);
    db.exec(`CREATE TABLE sessions(id,title,session_type,archived_at,execution_location,is_running,was_interrupted,interruption_reason,mode);
        CREATE TABLE workspaces(id,session_id,project_id,archived_at,name,branch,agent_merge_enabled,created_pr_repo_full_name,
            created_pr_state,created_pr_number,source_pr_repo_full_name,source_pr_number,source_pr_title);
        CREATE TABLE projects(id,name); CREATE TABLE chat_parent_links(session_id,parent_session_id);
        CREATE TABLE workspace_parent_links(child_workspace_id,parent_workspace_id)`);
    const insert = db.prepare("INSERT INTO sessions(id,title,session_type,execution_location) VALUES (?,?, 'general_chat','local')");
    insert.run(id, "Test child"); insert.run(other, "Test parent"); db.prepare("INSERT INTO chat_parent_links VALUES (?,?)").run(id, other); db.close();
    const env = { ...workerEnv(t, root, home), CONTROL_TOWER_DESKTOP_DB: dbPath };
    const messages = [], opened = [], login = [];
    let worker, url, picked = false;
    async function start() {
        let ready, loaded, fail;
        const listening = new Promise(resolve => { ready = resolve; }), scanned = new Promise(resolve => { loaded = resolve; });
        const startupError = new Promise((_, reject) => { fail = reject; });
        worker = new Worker(new URL("./worker.mjs", import.meta.url), { env, workerData: { dataDir, desktopInstalled: true } });
        worker.on("error", fail);
        worker.on("message", m => {
            messages.push(m);
            const reply = (value, error) => worker.postMessage({ type: "reply", id: m.id, value, error });
            if (m.type === "ready") ready(m.url);
            if (m.type === "loaded") loaded();
            if (m.type === "failed") fail(new Error(m.message));
            if (m.type === "open") { opened.push(m.url); reply(); }
            if (m.type === "sounds") reply({ choices: [{ value: "none", label: "None" }], note: "No installed sounds." });
            if (m.type === "previewSound") reply({ played: true });
            if (m.type === "pickSound") reply(picked);
            if (m.type === "login") { login.push(m.enabled); reply(null, "Windows refused sign-in."); }
        });
        [url] = await Promise.race([Promise.all([listening, scanned]), startupError]); assert.equal(new URL(url).hostname, "127.0.0.1");
    }
    const post = async (route, body = {}, origin = new URL(url).origin) => {
        const response = await fetch(url + "api/" + route, { method: "POST", body: JSON.stringify(body),
            headers: { Origin: origin, "content-type": "application/json", "x-monitor-request": "1" } });
        return { status: response.status, body: await response.json() };
    };
    async function wait(fn) {
        for (let i = 0; i < 250; i++) { if (fn()) return; await new Promise(resolve => setTimeout(resolve, 10)); }
        assert.fail("Worker did not deliver the expected message.");
    }
    const alerts = () => messages.filter(m => m.type === "alert");
    const count = (list, kind) => list.filter(item => item.kind === kind && item.id === id).length;
    async function stop() { worker.postMessage({ type: "stop" }); await wait(() => messages.some(m => m.type === "stopped")); await worker.terminate(); }
    try {
        await start();
        assert.deepEqual((await post("sounds")).body, { choices: [{ value: "none", label: "None" }], note: "No installed sounds." });
        assert.deepEqual((await post("sound/preview", {key:"finishedSound"})).body, {played:true});
        assert.equal(messages.at(-1).sound, "copilot:success.mp3");
        assert.equal((await post("sound/preview", {key:"needsSound", path:"any"})).status,400);
        for (const [route, body] of [["sounds", { file: "x" }], ["sound/pick", { key: "path" }], ["sound/pick", { key: "needsSound", path: "x" }]])
            assert.equal((await post(route, body)).status, 400);
        assert.equal((await post("sound/pick", { key: "needsSound" }, "http://127.0.0.1:1")).status, 403);
        assert.deepEqual((await post("sound/pick", { key: "finishedSound" })).body, { picked: false });
        picked = true; assert.deepEqual((await post("sound/pick", { key: "needsSound" })).body, { picked: true });
        assert.equal((await post("preferences", { startAtLogin: true })).body.error, "Windows refused sign-in.");
        const prefs = (await post("preferences", { finishedAlerts: true, quitOnClose: true })).body.preferences;
        assert.deepEqual([prefs.needsSound, prefs.finishedSound, prefs.startAtLogin], ["custom", "copilot:success.mp3", false]);
        const update = async (...lines) => { await appendFile(file, lines.join("")); return (await post("refresh")).body.inbox.items; };
        let items = await update(event("tool.execution_start", { toolName: "ask_user", toolCallId: "q", arguments: { question: "Test?" } }));
        assert.equal(count(items, "asked"), 1); await wait(() => alerts().length === 1);
        assert.deepEqual([alerts()[0].sessionId, alerts()[0].event, alerts()[0].sound], [id, "Question", "custom"]);
        await post("inbox/read", { all: true }); await post("refresh");
        items = await update(event("human_response.recorded", { toolCallId: "q" }), event("permission.requested", { requestId: "p" }));
        assert.equal(count(items, "permission"), 1); await wait(() => alerts().length === 2);
        items = await update(event("permission.completed", { requestId: "p" }), event("tool.execution_start",
            { toolCallId: "plan", toolName: "exit_plan_mode", arguments: { summary: "A test plan" } }));
        assert.equal(count(items, "plan"), 1); await wait(() => alerts().length === 3);
        items = await update(event("human_response.recorded", { toolCallId: "plan" }), event("assistant.turn_end", {}));
        assert.equal(count(items, "finished"), 1); await wait(() => alerts().length === 4);
        assert.deepEqual(alerts().map(m => [m.event, m.sessionId]), ["Question", "Permission request", "Plan ready", "Finished a turn"].map(label => [label, id]));
        worker.postMessage({ type: "alertClick", sessionId: id }); await wait(() => opened.length);
        assert.deepEqual(opened, [`ghapp://sessions/${id}`]);
        items = await update(event("session.error", { message: "Synthetic error" })); assert.equal(count(items, "failed"), 1);
        const change = sql => { const changed = new DatabaseSync(dbPath); try { changed.prepare(sql).run(id); } finally { changed.close(); } };
        change("UPDATE sessions SET was_interrupted=1, interruption_reason='paused' WHERE id=?");
        items = await update(event("session.resume", {})); assert.equal(count(items, "stopped"), 1);
        change("UPDATE sessions SET archived_at='test' WHERE id=?"); await post("refresh");
        worker.postMessage({ type: "alertClick", sessionId: id }); await wait(() => messages.some(m => m.type === "openUnavailable"));
        assert.equal(opened.length, 1); assert.equal(alerts().length, 4);
        await post("theme", { theme: "breeze" }); await stop(); messages.length = 0;
        await start(); await post("refresh");
        assert.deepEqual(messages.find(m => m.type === "frame"), { type: "frame", theme: "breeze", quitOnClose: true });
        assert.deepEqual([alerts().length, login], [0, [true]]);
        assert.ok((await (await fetch(url + "api/board")).json()).inbox.items.some(i => i.id === id && i.kind === "finished" && i.read));
        await stop();
    } finally { await worker?.terminate(); }
});
