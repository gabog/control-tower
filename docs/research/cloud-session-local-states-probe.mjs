// Research only. Runs the real Copilot CLI (offline, scripted fake model, isolated home) through a permission
// request, a plan approval, a stop and a failure, then replays the events.jsonl it wrote through Control Tower's
// reader, in order and unchanged except that each timestamp is replaced by the replay time. Linux only (the plan
// dialog needs `script` to give the CLI a terminal) and needs `copilot` on PATH.
// Nothing outside temporary folders is read or written, and no real session or profile is touched.
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { appendFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createStandaloneMonitor } from "../../watch-sessions/index.mjs";
import { watchAlerts } from "../../launch/alerts.mjs";

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const text = content => typeof content === "string" ? content : Array.isArray(content) ? content.map(p => p.text ?? "").join("") : "";
const apiKey = randomUUID();
const quiet = ["--no-auto-update", "--disable-client-telemetry", "--disable-builtin-mcps", "--no-custom-instructions"];
const temporary = [];
const scratch = async prefix => { const dir = await mkdtemp(join(tmpdir(), prefix)); temporary.push(dir); return dir; };

// A stand-in for the model provider. The user's prompt carries a marker that picks the scripted reply.
async function startModel() {
  const calls = { count: 0, tools: [] };
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (req.method !== "POST" || !req.url.endsWith("/chat/completions") || req.headers.authorization !== `Bearer ${apiKey}`) return void res.writeHead(404).end();
    const body = JSON.parse(Buffer.concat(chunks).toString() || "{}");
    const n = ++calls.count;
    const names = (body.tools ?? []).map(t => t.function?.name);
    calls.tools = names;
    const last = body.messages.at(-1);
    const marker = /\[\[scenario:(\w+)\]\]/.exec(text([...body.messages].reverse().find(m => m.role === "user")?.content))?.[1];
    if (marker === "failure") {
      return void res.writeHead(400, { "Content-Type": "application/json" })
        .end(JSON.stringify({ error: { message: "fixture rejected the request", type: "invalid_request_error" } }));
    }
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const chunk = (delta, finish = null, extra = {}) => res.write(`data: ${JSON.stringify({ id: `fixture-${n}`, object: "chat.completion.chunk",
      created: 1, model: "fixture-answered", choices: finish === "usage" ? [] : [{ index: 0, delta, finish_reason: finish }], ...extra })}\n\n`);
    const call = {
      permission: ["bash", { command: "touch ct-probe.txt", description: "probe", mode: "sync" }],
      slow: ["bash", { command: "sleep 30", description: "probe", mode: "sync", initial_wait: 60 }],
      plan: ["exit_plan_mode", { summary: "Print the date.", actions: ["interactive", "autopilot"], recommendedAction: "interactive" }],
    }[marker];
    if (call && last.role !== "tool" && names.includes(call[0])) {
      chunk({ role: "assistant", tool_calls: [{ index: 0, id: `call_${n}`, type: "function", function: { name: call[0], arguments: JSON.stringify(call[1]) } }] });
      chunk({}, "tool_calls");
    } else {
      chunk({ role: "assistant", content: "Fixture finished." });
      chunk({}, "stop");
    }
    chunk({}, "usage", { usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } });
    res.end("data: [DONE]\n\n");
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  return { calls, port: server.address().port, stop: () => { server.closeAllConnections(); server.close(); } };
}

const runtimeEnv = (home, port) => ({
  PATH: process.env.PATH, HOME: home, TERM: "xterm-256color", COPILOT_HOME: join(home, ".copilot"),
  XDG_CONFIG_HOME: join(home, "c"), XDG_DATA_HOME: join(home, "d"), XDG_CACHE_HOME: join(home, "k"),
  COPILOT_OFFLINE: "true", COPILOT_MODEL: "fixture-selected", COPILOT_PROVIDER_TYPE: "openai",
  COPILOT_PROVIDER_BASE_URL: `http://127.0.0.1:${port}/v1`, COPILOT_PROVIDER_API_KEY: apiKey,
});

const sessionFolder = home => join(home, ".copilot", "session-state");
async function readEvents(home) {
  try {
    const id = (await readdir(sessionFolder(home))).find(name => /^[0-9a-f]{8}-[0-9a-f]{4}-/.test(name));
    const raw = await readFile(join(sessionFolder(home), id, "events.jsonl"), "utf8");
    return { id, events: raw.split("\n").filter(Boolean).map(line => JSON.parse(line)) };
  } catch { return { id: null, events: [] }; }
}
async function until(home, test, what, ms = 20000, stopped = () => false) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
    if (stopped()) return null;
    const { events } = await readEvents(home);
    if (test(events)) return events;
  }
  throw new Error(`Timed out waiting for ${what}`);
}
const has = (type, toolName) => events => events.some(e => e.type === type && (!toolName || e.data?.toolName === toolName));

// Agent Client Protocol over stdio: how an editor or another program drives the same runtime.
async function acpScenario(model, marker, { policy = "allow", allowAll = false, stopWhenToolRuns = false } = {}) {
  const home = await scratch("ct-states-acp-");
  await mkdir(join(home, "work"));
  const child = spawn("copilot", ["--acp", "--stdio", ...quiet], { cwd: join(home, "work"), env: runtimeEnv(home, model.port), stdio: ["pipe", "pipe", "ignore"] });
  const pending = new Map();
  const result = { notes: {}, marks: {} };
  let buffer = "", nextId = 0, onRequest = async () => ({}), done = false, watcher = null;
  // A runtime that exits or never replies fails the scenario instead of holding the probe open.
  const failPending = error => { for (const waiter of pending.values()) waiter.reject(error); pending.clear(); };
  child.once("error", failPending);
  child.once("exit", (code, signal) => failPending(new Error(`Copilot exited (${signal ?? code}) before replying`)));
  child.stdin.on("error", failPending);
  const send = message => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const call = (method, params, ms = 120000) => new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`No reply to ${method} within ${ms / 1000} seconds`)); }, ms);
    pending.set(id, { resolve: message => { clearTimeout(timer); resolve(message); }, reject: error => { clearTimeout(timer); reject(error); } });
    send({ id, method, params });
  });
  child.stdout.on("data", chunk => {
    buffer += chunk;
    for (let i; (i = buffer.indexOf("\n")) >= 0;) {
      const message = JSON.parse(buffer.slice(0, i) || "{}");
      buffer = buffer.slice(i + 1);
      if (message.method && message.id != null) {
        Promise.resolve(onRequest(message)).then(result => send({ id: message.id, result }),
          error => { result.notes.callbackError = error.message; send({ id: message.id, result: { outcome: { outcome: "cancelled" } } }); });
      }
      else if (pending.has(message.id)) { pending.get(message.id).resolve(message); pending.delete(message.id); }
    }
  });
  try {
    await call("initialize", { protocolVersion: 1, clientCapabilities: {} });
    const { result: session } = await call("session/new", { cwd: join(home, "work"), mcpServers: [] });
    if (allowAll) await call("session/set_config_option", { sessionId: session.sessionId, configId: "allow_all", value: "on" });
    onRequest = async message => {
      if (message.method !== "session/request_permission") return {};
      await until(home, has("permission.requested"), "permission.requested");
      result.marks.pending = (await readEvents(home)).events.length;
      result.notes.options = message.params.options.map(o => o.kind);
      result.notes.toolKind = message.params.toolCall.kind;
      // The protocol requires a client that stops a turn to answer each waiting permission request with "cancelled".
      if (policy === "stop") { send({ method: "session/cancel", params: { sessionId: session.sessionId } }); return { outcome: { outcome: "cancelled" } }; }
      const wanted = policy === "reject" ? "reject_once" : "allow_once";
      return { outcome: { outcome: "selected", optionId: message.params.options.find(o => o.kind === wanted).optionId } };
    };
    // Awaited with the prompt, so a command that never starts fails this scenario rather than crashing a later one.
    watcher = stopWhenToolRuns ? until(home, has("tool.execution_start"), "a running tool", 20000, () => done).then(async started => {
      if (!started) return;
      await sleep(1500);
      if (done) return;
      result.marks.pending = (await readEvents(home)).events.length;
      send({ method: "session/cancel", params: { sessionId: session.sessionId } });
    }) : null;
    const [{ result: finished, error }] = await Promise.all([
      call("session/prompt", { sessionId: session.sessionId, prompt: [{ type: "text", text: `Probe [[scenario:${marker}]]` }] }), watcher]);
    if (result.notes.callbackError) throw new Error(`The permission answer failed: ${result.notes.callbackError}`);
    result.notes.stopReason = finished?.stopReason ?? `error ${error?.code}`;
    await sleep(1000);
    const { id, events } = await readEvents(home);
    // A run that never reached its situation (no shell tool, or a prompt error without session.error) is not evidence.
    const required = { permission: "permission.requested", failure: "session.error" }[marker];
    if (required && !events.some(e => e.type === required)) throw new Error(`The runtime never wrote ${required}`);
    return { ...result, id, events, marks: { ...result.marks, final: events.length } };
  } finally {
    done = true;
    child.kill();
    await watcher?.catch(() => {});
  }
}

// The terminal UI, because plan approval is not offered through the protocol above.
async function planScenario(model, key) {
  const home = await scratch("ct-states-tui-");
  await mkdir(join(home, "work"));
  const command = `stty rows 45 cols 140; exec copilot --plan ${quiet.join(" ")} --no-color -i "Probe [[scenario:plan]]"`;
  const child = spawn("script", ["-qfec", command, "/dev/null"], { cwd: join(home, "work"), env: runtimeEnv(home, model.port), stdio: ["pipe", "pipe", "ignore"] });
  let screen = "";
  child.stdout.on("data", chunk => { screen += chunk; });
  const visible = () => screen.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/\x1b\][^\x07]*\x07/g, "").replace(/\r/g, "");
  try {
    const trust = (async () => { for (let i = 0; i < 60; i++) { await sleep(250); if (/Do you trust the files in this folder/.test(visible())) { child.stdin.write("\r"); return true; } } return false; })();
    await until(home, has("tool.execution_start", "exit_plan_mode"), "the plan request", 30000);
    await sleep(1500);
    const { events: waiting } = await readEvents(home);
    const dialog = /Plan Ready for Review/.test(visible());
    child.stdin.write(key);
    await until(home, has("tool.execution_complete"), "the plan answer");
    await sleep(1500);
    const { id, events } = await readEvents(home);
    return { id, events, marks: { pending: waiting.length, final: events.length }, notes: { trustPrompt: await trust, dialogShown: dialog } };
  } finally { child.kill(); }
}

// Replays one runtime event file through Control Tower's reader, with the app's own row set to stated values.
async function replay(run, marks) {
  const root = await scratch("ct-states-reader-");
  const home = join(root, "home"), dataDir = join(root, "settings"), desktopDb = join(home, "data.db");
  const folder = join(home, "session-state", run.id);
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, "workspace.yaml"), `id: ${run.id}\nexecution_location: local\n`);
  await writeFile(join(folder, `inuse.${process.pid}.lock`), "");
  const seedEnd = run.events.findIndex(e => e.type === "user.message");
  let stamp = 0;
  const lines = (from, to, past = false) => run.events.slice(from, to)
    .map(e => `${JSON.stringify({ ...e, timestamp: new Date(Date.now() + (past ? -60000 : 0) + ++stamp).toISOString() })}\n`).join("");
  await writeFile(join(folder, "events.jsonl"), lines(0, seedEnd, true));
  const desktop = new DatabaseSync(desktopDb);
  desktop.exec(`PRAGMA user_version=218;
    CREATE TABLE sessions(id TEXT PRIMARY KEY, title TEXT, session_type TEXT, mode TEXT, is_running INTEGER, was_interrupted INTEGER,
      interruption_reason TEXT, execution_location TEXT, archived_at TEXT, model TEXT, reasoning_effort TEXT, updated_at TEXT);
    CREATE TABLE workspaces(id TEXT PRIMARY KEY, session_id TEXT, project_id TEXT, archived_at TEXT, name TEXT, branch TEXT, agent_merge_enabled INTEGER,
      created_pr_repo_full_name TEXT, created_pr_number INTEGER, created_pr_state TEXT, source_pr_repo_full_name TEXT, source_pr_number INTEGER,
      source_pr_title TEXT, created_pr_html_url TEXT, host_id TEXT, updated_at TEXT, workspace_type TEXT, source_path TEXT);
    CREATE TABLE projects(id TEXT PRIMARY KEY, name TEXT, main_repo_path TEXT);
    CREATE TABLE chat_parent_links(session_id TEXT, parent_session_id TEXT);
    CREATE TABLE workspace_parent_links(child_workspace_id TEXT, parent_workspace_id TEXT);
    CREATE TABLE project_repository_bindings(project_id TEXT, remote_url TEXT);`);
  desktop.prepare("INSERT INTO sessions(id,title,session_type,execution_location,model,updated_at,is_running,was_interrupted) VALUES(?,?,'general_chat','local','auto',?,0,0)")
    .run(run.id, "Probe", new Date().toISOString());
  const monitor = await createStandaloneMonitor({ home, dataDir, desktopDb });
  // Finished alerts are off by default. Turning them on shows which turns would raise one.
  await monitor.setPreferences({ finishedAlerts: true });
  const alerts = [];
  const stopAlerts = watchAlerts(monitor, item => alerts.push(item.event));
  monitor.refresh();
  const rows = [];
  let done = seedEnd;
  try {
    for (const mark of marks) {
      const from = done, shown = run.events.slice(from, mark.count).map(e => e.type + (e.data?.toolName ? `[${e.data.toolName}]` : "")
        + (e.data?.permissionRequest ? `[${e.data.permissionRequest.kind}]` : "") + (e.data?.result?.kind ? `[${e.data.result.kind}]` : "")
        + (e.type === "abort" || e.type === "session.error" ? `[${e.data.reason ?? e.data.statusCode}]` : ""));
      await appendFile(join(folder, "events.jsonl"), lines(done, mark.count));
      done = mark.count;
      desktop.prepare("UPDATE sessions SET is_running=?, was_interrupted=?, interruption_reason=?, updated_at=?")
        .run(mark.app.running, mark.app.interrupted, mark.app.reason ?? null, new Date().toISOString());
      alerts.length = 0;
      await monitor.scan();
      const card = monitor.getBoard().cards.find(c => c.id === run.id);
      rows.push({ label: mark.label, newEvents: shown.filter(t => !/^(instruction|system\.message|session\.(tool_baseline|usage|model|permissions|mode_notice)|assistant\.message)/.test(t)),
        app: mark.app, lane: card.lane, reason: card.reason, question: card.question && { kind: card.question.kind, text: card.question.text },
        permission: card.permission && { kind: card.permission.kind, tool: card.permission.tool }, failure: card.failure?.summary ?? null, alerts: [...alerts],
        inbox: monitor.getBoard().inbox.items.filter(i => i.id === run.id).map(i => `${i.kind}${i.resolved ? " (resolved)" : ""}${i.read ? " (read)" : ""}`) });
    }
  } finally {
    stopAlerts();
    await monitor.stop();
    desktop.close();
  }
  return rows;
}

const idle = { running: 0, interrupted: 0 };
const marks = (run, pendingLabel, finalLabel, finalApp, pendingApp = { running: 1, interrupted: 0 }) => [
  // The alert watcher ignores whatever it first sees, so the turn must start before the request appears, as it does in real use.
  { label: "turn starts", count: run.events.findIndex(e => e.type === "assistant.turn_start") + 1, app: pendingApp },
  ...run.marks.pending ? [{ label: pendingLabel, count: run.marks.pending, app: pendingApp }] : [],
  { label: finalLabel, count: run.marks.final, app: finalApp },
];
const show = (title, run, variants) => {
  console.log(`\n=== ${title}`);
  console.log(`runtime notes: ${JSON.stringify(run.notes)}; total events ${run.events.length}`);
  return variants;
};

const model = await startModel();
const failures = [];
try {
  const runs = [
    ["Permission asked, then Allow once", () => acpScenario(model, "permission", { policy: "allow" }), run => ({ "app row idle afterwards": marks(run, "while the request waits", "after Allow once", idle) })],
    ["Permission asked, then Deny", () => acpScenario(model, "permission", { policy: "reject" }), run => ({ "app row idle afterwards": marks(run, "while the request waits", "after Deny", idle) })],
    ["Stop pressed while a permission waits", () => acpScenario(model, "permission", { policy: "stop" }), run => ({
      "app row records nothing": marks(run, "while the request waits", "after Stop", idle),
      "app row records an interruption": marks(run, "while the request waits", "after Stop", { running: 0, interrupted: 1, reason: "user" }) })],
    ["Stop pressed while a command runs", () => acpScenario(model, "slow", { allowAll: true, stopWhenToolRuns: true }), run => ({
      "app row records nothing": marks(run, "while the command runs", "after Stop", idle),
      "app row records an interruption": marks(run, "while the command runs", "after Stop", { running: 0, interrupted: 1, reason: "user" }) })],
    ["Provider rejects the request (HTTP 400)", () => acpScenario(model, "failure"), run => ({
      "app row records nothing": marks(run, "", "after the error", idle),
      "app row records an error interruption": marks(run, "", "after the error", { running: 0, interrupted: 1, reason: "error" }) })],
    ["Plan approved in the terminal UI (Enter on option 1)", () => planScenario(model, "\r"), run => ({ "app row idle afterwards": marks(run, "while the plan waits", "after Accept plan", idle) })],
    ["Plan dialog cancelled in the terminal UI (Esc)", () => planScenario(model, "\x1b"), run => ({ "app row idle afterwards": marks(run, "while the plan waits", "after Esc", idle) })],
  ];
  for (const [title, start, plan] of runs) {
    try {
      const run = await start();
      for (const [variant, list] of Object.entries(show(title, run, plan(run)))) {
        console.log(`  [${variant}]`);
        for (const row of await replay(run, list)) console.log(`    ${JSON.stringify(row)}`);
      }
    } catch (error) { failures.push(title); console.log(`  FAILED: ${error.message}`); }
  }
  console.log(`\ntools offered to the model in the last run: ${model.calls.tools.join(", ")}`);
  console.log(failures.length ? `Scenarios that failed: ${failures.join("; ")}` : "All scenarios ran.");
  if (failures.length) process.exitCode = 1;
} finally {
  model.stop();
  for (const dir of temporary) await rm(dir, { recursive: true, force: true });
}
