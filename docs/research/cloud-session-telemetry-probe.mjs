// A real Copilot CLI process talks only to a fake model. Never pass it the user's environment or workspace.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
const root = await mkdtemp(join(tmpdir(), "ct-telemetry-"));
const key = randomUUID();
let during, requests;
const server = createServer(async (req, res) => {
  if (req.method !== "POST" || req.url !== "/v1/chat/completions" || req.headers.authorization !== `Bearer ${key}`) {
    res.writeHead(404).end();
    return;
  }
  requests++;
  req.resume();
  await during();
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  const chunk = { id: "fixture-call", object: "chat.completion.chunk", model: "fixture-answered", created: 1 };
  for (const data of [
    { choices: [{ index: 0, delta: { role: "assistant", content: "Fixture finished." }, finish_reason: null }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
    { choices: [], usage: { prompt_tokens: 31, completion_tokens: 7, total_tokens: 38, prompt_tokens_details: { cached_tokens: 9 } } },
  ]) res.write(`data: ${JSON.stringify({ ...chunk, ...data })}\n\n`);
  res.end("data: [DONE]\n\n");
});
const optional = async path => {
  try { return await readFile(path, "utf8"); } catch (e) { if (e.code === "ENOENT") return ""; throw e; }
};

try {
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  for (const instrumented of [false, true]) {
    const home = join(root, instrumented ? "instrumented" : "default"), cwd = join(home, "work");
    const dir = join(home, ".copilot"), trace = join(home, "trace.jsonl"), stats = join(home, "usage.json");
    await mkdir(cwd, { recursive: true });
    const env = {
      PATH: process.env.PATH, HOME: home, COPILOT_HOME: dir, XDG_CONFIG_HOME: join(home, "config"),
      XDG_DATA_HOME: join(home, "data"), XDG_CACHE_HOME: join(home, "cache"),
      COPILOT_OFFLINE: "true", COPILOT_MODEL: "fixture-selected", COPILOT_PROVIDER_TYPE: "openai",
      COPILOT_PROVIDER_BASE_URL: `http://127.0.0.1:${server.address().port}/v1`, COPILOT_PROVIDER_API_KEY: key,
      ...(instrumented ? { COPILOT_OTEL_FILE_EXPORTER_PATH: trace, OTEL_INSTRUMENTATION_GENAI_CAPTURE_CONTENT: "NO_CONTENT" } : {}),
    };
    const files = async () => ({
      completedModelSpan: (await optional(trace)).split("\n").some(l => l.includes('"gen_ai.response.model"')),
      finalStats: Boolean(await optional(stats)),
    });
    const before = await files();
    let whileWaiting;
    requests = 0;
    during = async () => { whileWaiting = await files(); };
    const args = ["--no-auto-update", "--disable-client-telemetry", "--disable-builtin-mcps", "--no-custom-instructions",
      "--no-ask-user", "--silent", ...(instrumented ? ["--usage-output-file", stats] : []), "-p", "Synthetic marker: reply once without tools."];
    const { stdout } = await exec("copilot", args, { cwd, env, timeout: 45000 });
    assert.match(stdout, /Fixture finished/);
    assert.equal(requests, 1);
    const after = await files();
    console.log(JSON.stringify({ instrumented, requests, before, whileWaiting, after }));
    assert.deepEqual(before, { completedModelSpan: false, finalStats: false });
    assert.deepEqual(whileWaiting, before);
    assert.deepEqual(after, { completedModelSpan: instrumented, finalStats: instrumented });
    if (!instrumented) continue;
    const text = await readFile(trace, "utf8"), usage = JSON.parse(await readFile(stats, "utf8"));
    const lines = text.trim().split("\n").map(line => JSON.parse(line));
    const calls = lines.filter(r => r.type === "span" && r.attributes?.["gen_ai.operation.name"] === "chat");
    assert.equal(calls.length, 1);
    const attrs = calls[0].attributes, session = attrs["gen_ai.conversation.id"];
    assert.match(session, /^[\da-f-]{36}$/i);
    const events = (await readFile(join(dir, "session-state", session, "events.jsonl"), "utf8"))
      .trim().split("\n").map(line => JSON.parse(line));
    const counters = usage.modelMetrics["fixture-selected"].usage;
    const result = {
      requested: attrs["gen_ai.request.model"], answered: attrs["gen_ai.response.model"],
      input: attrs["gen_ai.usage.input_tokens"], output: attrs["gen_ai.usage.output_tokens"],
      cacheRead: attrs["gen_ai.usage.cache_read.input_tokens"], finalInput: counters.inputTokens,
      finalOutput: counters.outputTokens, finalCacheRead: counters.cacheReadTokens, finalCacheWrite: counters.cacheWriteTokens,
      calls: usage.modelMetrics["fixture-selected"].requests.count, finalCreditsStatus: usage.aiCreditsStatus,
      finalNanoAiu: usage.totalNanoAiu, runtimeIdMatches: events.some(e => e.type === "session.start" && e.data.sessionId === session),
      capturedContent: text.includes("Synthetic marker: reply once without tools.") || text.includes("Fixture finished."),
    };
    console.log(JSON.stringify(result));
    assert.deepEqual(result, { requested: "fixture-selected", answered: "fixture-answered", input: 31, output: 7,
      cacheRead: 9, finalInput: 31, finalOutput: 7, finalCacheRead: 9, finalCacheWrite: 0, calls: 1,
      finalCreditsStatus: "unavailable", finalNanoAiu: 0, runtimeIdMatches: true, capturedContent: false });
  }
} finally {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  await rm(root, { recursive: true, force: true });
}
