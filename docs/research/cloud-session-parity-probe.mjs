// Research only. Uses made-up records, default settings, and mocked native actions.
import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createStandaloneMonitor } from "../../watch-sessions/index.mjs";
import { sessionId } from "../../watch-sessions/events.mjs";
import { usageStore } from "../../watch-sessions/stores.mjs";
import { createActions } from "../../open-session/actions.mjs";
import { watchAlerts } from "../../launch/alerts.mjs";

const root = await mkdtemp(join(tmpdir(), "control-tower-cloud-poc-"));
const home = join(root, "home"), dataDir = join(root, "settings");
const desktopDb = join(home, "data.db");
const ids = {
  local: "10000000-0000-4000-8000-000000000001",
  remote: "20000000-0000-4000-8000-000000000002",
  cloud: "30000000-0000-4000-8000-000000000003",
  compact: "40000000000040008000000000000004",
  unrelated: "50000000-0000-4000-8000-000000000005",
};
const records = ["local", "remote", "cloud"];
let monitor, stopAlerts, desktop, usage;
let eventNumber = 0;
const event = (type, data = {}) => JSON.stringify({
  id: `example-${++eventNumber}`, type, data,
  timestamp: new Date(Date.now() + eventNumber).toISOString(),
}) + "\n";
const folder = kind => join(home, "session-state", ids[kind]);
const append = async (type, data) => {
  for (const kind of records) await appendFile(join(folder(kind), "events.jsonl"), event(type, data));
  await monitor.scan();
};
const card = kind => monitor.getBoard().cards.find(c => c.id === ids[kind]);
const print = (name, value) => console.log(`${name}: ${JSON.stringify(value)}`);
const statuses = () => Object.fromEntries(records.map(k => [k, card(k).lane]));
const db = path => new DatabaseSync(path);

try {
  await mkdir(join(home, "session-state"), { recursive: true });
  desktop = db(desktopDb);
  desktop.exec(`
    PRAGMA user_version=218;
    CREATE TABLE sessions(id TEXT PRIMARY KEY, title TEXT, session_type TEXT, mode TEXT,
      is_running INTEGER, was_interrupted INTEGER, interruption_reason TEXT,
      execution_location TEXT, archived_at TEXT, model TEXT, reasoning_effort TEXT, updated_at TEXT);
    CREATE TABLE workspaces(id TEXT PRIMARY KEY, session_id TEXT, project_id TEXT, archived_at TEXT,
      name TEXT, branch TEXT, agent_merge_enabled INTEGER, created_pr_repo_full_name TEXT,
      created_pr_number INTEGER, created_pr_state TEXT, source_pr_repo_full_name TEXT,
      source_pr_number INTEGER, source_pr_title TEXT, created_pr_html_url TEXT, host_id TEXT,
      updated_at TEXT, workspace_type TEXT, source_path TEXT);
    CREATE TABLE projects(id TEXT PRIMARY KEY, name TEXT, main_repo_path TEXT);
    CREATE TABLE chat_parent_links(session_id TEXT, parent_session_id TEXT);
    CREATE TABLE workspace_parent_links(child_workspace_id TEXT, parent_workspace_id TEXT);
    CREATE TABLE project_repository_bindings(project_id TEXT, remote_url TEXT);
  `);
  for (const kind of records) {
    desktop.prepare(`INSERT INTO sessions(id,title,session_type,execution_location,model,updated_at)
      VALUES(?,?,'general_chat',?,'auto',?)`)
      .run(ids[kind], `Sample ${kind}`, kind, new Date().toISOString());
  }
  usage = db(join(home, "session-store.db"));
  usage.exec(`CREATE TABLE assistant_usage_events(id INTEGER PRIMARY KEY, session_id TEXT,
    model TEXT, total_nano_aiu INTEGER, input_tokens INTEGER, output_tokens INTEGER,
    cache_read_tokens INTEGER, cache_write_tokens INTEGER)`);
  const addUsage = id => usage.prepare("INSERT INTO assistant_usage_events VALUES(NULL,?,?,?,?,?,?,?)")
    .run(id, "fixture-response", 1000000000, 100, 25, 50, 0);
  for (const kind of records) {
    await mkdir(folder(kind), { recursive: true });
    await writeFile(join(folder(kind), "workspace.yaml"),
      `id: ${ids[kind]}\nexecution_location: ${kind}\n`);
    await writeFile(join(folder(kind), "events.jsonl"),
      kind === "local" ? event("session.start", { sessionId: ids[kind], selectedModel: "auto" }) : "");
  }
  monitor = await createStandaloneMonitor({ home, dataDir, desktopDb });
  print("A metadata-only remote records", records.map(k => ({
    location: k, lane: card(k).lane, selected: card(k).selectedModel,
    response: card(k).lastResponseModel, cost: card(k).cost,
  })));
  assert.deepEqual(statuses(), { local: "quiet", remote: "unknown", cloud: "unknown" });

  const alerts = [];
  stopAlerts = watchAlerts(monitor, item => alerts.push(item));
  monitor.refresh();
  for (const kind of records) {
    if (kind !== "local") await appendFile(join(folder(kind), "events.jsonl"),
      event("session.start", { sessionId: ids[kind], selectedModel: "auto" }));
    await writeFile(join(folder(kind), `inuse.${process.pid}.lock`), "");
    addUsage(ids[kind]);
  }
  // B is an experiment with an exact-ID local mirror, not a proven remote transport.
  await append("user.message", { content: "Find the synthetic parity marker." });
  await append("assistant.turn_start");
  print("B same events and usage, turn starts", statuses());
  assert.equal(card("local").lane, "working");
  assert.equal(card("remote").lane, "unknown");
  await append("tool.execution_start", {
    toolName: "ask_user", toolCallId: "example-question",
    arguments: { question: "Which sample?", choices: ["A", "B"] },
  });
  print("B outstanding question", Object.fromEntries(records.map(k => [k, {
    lane: card(k).lane, question: Boolean(card(k).question),
  }])));
  assert.equal(card("local").question.text, "Which sample?");
  assert.equal(card("remote").question, null);
  print("B still-pending question history", Object.fromEntries(records.map(k => [k,
    monitor.getBoard().inbox.items.find(i => i.id === ids[k] && i.kind === "asked").resolved,
  ])));
  assert.equal(monitor.getBoard().inbox.items.find(i => i.id === ids.remote && i.kind === "asked").resolved, true);
  await append("human_response.recorded", { toolCallId: "example-question" });
  await append("permission.requested", { requestId: "example-permission", permissionRequest: { kind: "read" } });
  print("B outstanding permission", Object.fromEntries(records.map(k => [k, {
    lane: card(k).lane, permission: Boolean(card(k).permission),
  }])));
  await append("permission.completed", { requestId: "example-permission" });
  await append("tool.execution_start", {
    toolName: "exit_plan_mode", toolCallId: "example-plan",
    arguments: { summary: "Review the sample." },
  });
  print("B outstanding plan", Object.fromEntries(records.map(k => [k, {
    lane: card(k).lane, plan: card(k).question?.kind === "plan",
  }])));
  await append("human_response.recorded", { toolCallId: "example-plan" });
  await append("assistant.message", { content: "The synthetic parity marker is present.", model: "fixture-response" });
  await append("assistant.turn_end");
  print("B turn finishes", Object.fromEntries(records.map(k => [k, {
    lane: card(k).lane, response: card(k).lastResponseModel, calls: card(k).cost.calls,
    input: card(k).cost.input, output: card(k).cost.output,
    completionKnown: card(k).finishedUntil > 0,
  }])));
  assert.equal(card("local").lane, "done");
  assert.equal(card("cloud").lane, "unknown");
  assert.equal(card("cloud").lastResponseModel, "fixture-response");
  print("B mirrored usage details", { dollars: card("cloud").cost.dollars,
    pricedCalls: card("cloud").cost.pricedCalls, cacheRead: card("cloud").cost.cacheRead,
    cacheWrite: card("cloud").cost.cacheWrite, models: card("cloud").cost.models.length });
  assert.equal(card("cloud").cost.dollars, 0.01);
  print("B searchable mirrored messages", (await monitor.searchMessages("synthetic parity marker")).sessions
    .map(s => ({ location: records.find(k => ids[k] === s.id), status: s.status, matches: s.total }))
    .sort((a, b) => a.location.localeCompare(b.location)));
  print("B remote request history", monitor.getBoard().inbox.items
    .filter(i => i.id === ids.remote && ["asked", "permission", "plan", "finished"].includes(i.kind))
    .map(i => ({ kind: i.kind, resolved: i.resolved })));
  print("B native alerts", { local: alerts.filter(a => a.sessionId === ids.local).length,
    remote: alerts.filter(a => a.sessionId === ids.remote || a.sessionId === ids.cloud).length });
  assert.equal(alerts.filter(a => a.sessionId !== ids.local).length, 0);
  const calls = card("remote").cost.calls;
  await monitor.scan();
  assert.equal(card("remote").cost.calls, calls);
  print("B repeat scan does not double usage", true);
  await monitor.setPinned(ids.remote, true);
  await monitor.snooze(ids.remote);
  const hidden = card("remote").hidden;
  await monitor.restore(ids.remote);
  print("B board-only controls", { pinned: monitor.getBoard().pinned.includes(ids.remote),
    snoozed: hidden, restored: !card("remote").hidden });
  await append("user.message", { content: "Try the next synthetic turn." });
  desktop.exec("UPDATE sessions SET is_running=0, was_interrupted=1, interruption_reason='error'");
  await append("session.error", { message: "Synthetic failure" });
  print("B failure after a new turn", Object.fromEntries(records.map(k => [k, {
    lane: card(k).lane, failure: Boolean(card(k).failure),
  }])));
  assert.equal(card("local").lane, "failed");
  assert.equal(card("remote").failure, null);
  await append("abort");
  desktop.exec("UPDATE sessions SET is_running=0, was_interrupted=1, interruption_reason='user'");
  await monitor.scan();
  print("B interruption recorded by desktop", statuses());
  assert.equal(card("local").lane, "stopped");
  desktop.exec("UPDATE sessions SET was_interrupted=0");
  await monitor.scan();
  print("B after interruption clears", statuses());

  await mkdir(folder("compact"), { recursive: true });
  await writeFile(join(folder("compact"), "workspace.yaml"), `id: ${ids.compact}\nclient_name: copilot-cli\n`);
  await writeFile(join(folder("compact"), "events.jsonl"),
    event("session.start", { sessionId: ids.compact }) + event("user.message", { content: "Synthetic only" }));
  addUsage(ids.compact);
  addUsage(ids.unrelated);
  await monitor.setPreferences({ cliSessions: true });
  await monitor.scan();
  const usageResult = await usageStore(join(home, "session-store.db"))(true);
  print("C identity boundaries", { compactAccepted: sessionId.test(ids.compact),
    compactCardExists: Boolean(card("compact")), compactUsageAccepted: usageResult.costs.has(ids.compact),
    separateValidUsageRead: usageResult.costs.has(ids.unrelated), remoteCalls: card("remote").cost.calls });
  assert.equal(sessionId.test(ids.compact), false);
  assert.equal(card("compact"), undefined);
  assert.equal(usageResult.costs.has(ids.compact), false);
  assert.equal(usageResult.costs.has(ids.unrelated), true);
  assert.equal(card("remote").cost.calls, 1);
  await monitor.setPreferences({ cliSessions: false });

  const unexpected = () => assert.fail("A real external action was attempted");
  const actions = createActions({
    desktopInstalled: true, platform: "win32", git: "fixture-git", gh: "fixture-gh",
    terminal: "fixture-terminal", edge: "", extraHost: "",
    fileStat: async () => ({ isDirectory: () => true }),
    readRepository: async () => ({ origin: "https://github.com/example/sample", branches: new Set(["main"]) }),
    openExternal: unexpected, copyText: unexpected, launchFile: unexpected, runFile: unexpected,
  });
  const base = { source: "desktop", canOpenDesktop: true, branch: "main",
    repositoryUrl: "https://github.com/example/sample", cwd: root, localDirectory: root,
    pr: { repo: "example/sample", number: 7, url: "https://github.com/example/sample/pull/7" } };
  await new Promise(resolve => actions.prepare([{ ...base, id: ids.local, remote: false }], resolve));
  print("D action availability (no action executed)", records.map(k => {
    const flags = actions.flags({ ...base, id: ids[k], remote: k !== "local" }).actions;
    return { location: k, openSession: flags["open-session"], copySessionLink: flags["copy-link"],
      openPR: flags["open-pr"], openBranch: flags["open-branch"], openFolder: flags["open-folder"],
      copyFolder: flags["copy-folder"], copyResume: flags["copy-resume"] };
  }));
  stopAlerts();
  stopAlerts = null;
  await monitor.stop();
  monitor = await createStandaloneMonitor({ home, dataDir, desktopDb });
  print("E restart", { pinned: monitor.getBoard().pinned.includes(ids.remote),
    calls: card("remote").cost.calls, remoteStatus: card("remote").lane });
  assert.equal(card("remote").cost.calls, 1);
  assert.ok(monitor.getBoard().pinned.includes(ids.remote));
  // An unpriced helper call contributes tokens, not a price or a new main response.
  usage.prepare("INSERT INTO assistant_usage_events VALUES(NULL,?,?,?,?,?,?,?)")
    .run(ids.remote, "fixture-helper", null, 40, 6, 12, 3);
  await appendFile(join(folder("remote"), "events.jsonl"), event("assistant.message", {
    agentId: "fixture-helper-agent", model: "fixture-helper", content: "Synthetic helper reply.",
  }));
  await monitor.scan();
  const { cost, selectedModel, lastResponseModel } = card("remote");
  const coverage = { selectedModel, lastResponseModel, models: cost.models.length, calls: cost.calls,
    pricedCalls: cost.pricedCalls, dollarsRecorded: cost.dollars, input: cost.input, cacheWrite: cost.cacheWrite };
  print("F mixed price coverage", coverage);
  assert.deepEqual(coverage, { selectedModel: "auto", lastResponseModel: "fixture-response", models: 2,
    calls: 2, pricedCalls: 1, dollarsRecorded: 0.01, input: 140, cacheWrite: 3 });
  const denied = actions.flags({ ...base, remote: true, id: ids.remote, canOpenDesktop: false,
    repositoryUrl: "", pr: { repo: "example/sample", number: 7 } }).actions;
  print("F missing registration and PR address", { openSession: denied["open-session"], copyLink: denied["copy-link"], openPR: denied["open-pr"] });
  assert.ok(!denied["open-session"] && !denied["copy-link"] && !denied["open-pr"]);
  print("All assertions passed", true);
} finally {
  stopAlerts?.();
  await monitor?.stop();
  desktop?.close();
  usage?.close();
  await rm(root, { recursive: true, force: true });
}
