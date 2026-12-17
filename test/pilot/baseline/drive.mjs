// Drives one disposable profile for the performance baseline (docs/ux/performance.md). Only baseline.py owns
// the process tree, the loopback debug port and the synthetic fixture. Writes aggregate timings only, never content.
import { appendFile, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

const [mode, rootArg, outArg, repoArg, arg5] = process.argv.slice(2);
const root = resolve(rootArg), out = resolve(outArg);
const { chromium } = createRequire(join(resolve(repoArg), "package.json"))("playwright-core");
const quick = process.env.BASELINE_QUICK === "1";
const stats = v => { const s = [...v].sort((a, b) => a - b); const at = q => s[Math.min(s.length - 1, Math.max(0, Math.ceil(s.length * q) - 1))];
  return { n: s.length, mean: s.reduce((a, b) => a + b, 0) / (s.length || 1), p50: at(.5) ?? null, p95: at(.95) ?? null, max: s.at(-1) ?? null }; };

async function endpoint() {
  const port = process.env.PILOT_VERIFIED_DEBUG_PORT;
  if (!/^\d{1,5}$/.test(port)) throw new Error("Missing verified loopback debug port");
  const info = await (await fetch(`http://127.0.0.1:${port}/json/version`, { redirect: "error", signal: AbortSignal.timeout(5000) })).json();
  const ws = new URL(info.webSocketDebuggerUrl);
  if (ws.origin !== `ws://127.0.0.1:${port}`) throw new Error("Unexpected debugging endpoint");
  return ws.href;
}

const post = (page, route, body) => page.evaluate(async ([route, body]) => (await fetch(`api/${route}`, { method: "POST",
  headers: { "Content-Type": "application/json", "X-Monitor-Request": "1" }, body: JSON.stringify(body) })).json(), [route, body]);
const frames = (page, n = 2) => page.evaluate(n => new Promise(r => { const step = k => k ? requestAnimationFrame(() => step(k - 1)) : r(); step(n); }), n);

async function ready(page, count) {
  await page.waitForFunction(n => document.querySelector("[data-filter=all] b")?.textContent === String(n) &&
    document.querySelector("#updates-label")?.textContent === "Check updates", count, { timeout: 60000, polling: 50 });
  return Date.now();
}

// Long tasks over the active cases, so on and off can be compared for new repeatable foreground pauses.
const watchPauses = page => page.evaluate(() => {
  window.__base = { long: [] };
  new PerformanceObserver(list => { for (const e of list.getEntries()) window.__base.long.push(e.duration); }).observe({ type: "longtask" });
});
const takePauses = page => page.evaluate(() => window.__base.long.splice(0));

function scroll(page) {
  return page.evaluate(() => new Promise((resolve, reject) => {
    const pane = document.querySelector("#workspace"), limit = pane.scrollHeight - pane.clientHeight;
    if (document.hidden || limit < 300) return reject(new Error("Scroll requires a visible, overflowing window"));
    pane.scrollTop = 0;
    let prev; const deltas = [];
    function tick(now) {
      if (prev != null) deltas.push(now - prev);
      prev = now;
      pane.scrollTop = Math.min(limit, Math.max(0, 40 * (90 - Math.abs(90 - deltas.length))));
      if (deltas.length < 180) requestAnimationFrame(tick); else resolve(deltas);
    }
    requestAnimationFrame(tick);
  }));
}

// Same input path as typing: set the value, fire input, then wait two frames so the drawn result is included.
const titleSearch = (page, q) => page.evaluate(q => new Promise(r => {
  const s = document.getElementById("search"), t = performance.now();
  s.value = q; s.dispatchEvent(new Event("input", { bubbles: true }));
  requestAnimationFrame(() => requestAnimationFrame(() => r(performance.now() - t)));
}), q);

async function messageSearch(page, q, expect) {
  await page.evaluate(q => { const s = document.getElementById("search"); window.__t = performance.now();
    s.value = q; s.dispatchEvent(new Event("input", { bubbles: true })); }, q);
  await page.waitForFunction(n => document.querySelectorAll(".match-link").length === n, expect, { timeout: 15000, polling: "raf" });
  return page.evaluate(() => performance.now() - window.__t);
}

async function appendRequest(record, tag) {
  const file = join(root, "home", "session-state", record.id, "events.jsonl"), timestamp = new Date().toISOString();
  const question = `Baseline request ${tag}?`;
  const rows = [["user.message", { content: `Baseline change ${tag}`, source: "human" }], ["assistant.turn_start", {}],
    ["tool.execution_start", { toolCallId: `baseline-${tag}`, toolName: "ask_user", arguments: { question, choices: ["A", "B"] } }]]
    .map(([type, data]) => JSON.stringify({ type, data, timestamp, id: randomUUID() }) + "\n").join("");
  const start = performance.now();
  await appendFile(file, rows, { encoding: "utf8", flush: true });
  return { start, id: record.id, question };
}

async function active(page, records, result) {
  const cdp = await page.context().newCDPSession(page);
  const heap = async () => (await cdp.send("Runtime.getHeapUsage")).usedSize / 1048576;
  // Electron does not expose window bounds over the debug protocol; every arm keeps the app's own default size, which is recorded.
  await sleep(1000);
  result.window = await page.evaluate(() => ({ width: innerWidth, height: innerHeight, scale: devicePixelRatio, visible: document.visibilityState }));
  await watchPauses(page);
  const cases = result.cases = {}, rounds = quick ? 1 : 3;
  const deltas = [];
  for (let i = 0; i < rounds; i++) deltas.push(...await scroll(page));
  cases.scroll = { passes: rounds, frames: stats(deltas), over50ms: deltas.filter(d => d > 50).length, longTasks: await takePauses(page) };
  const queries = ["sample", "pilot", "amber", "sample-01", "sample-1", "zzzz", "sample-005", "project", "s", "sample-2"];
  const title = [];
  for (const q of queries.slice(0, quick ? 3 : 10)) title.push(await titleSearch(page, q));
  title.push(await titleSearch(page, ""));
  cases.titleSearch = { ms: stats(title), longTasks: await takePauses(page) };
  await page.locator("#scope").click();
  await page.locator("#scope-options [data-cmd=find-all]").click();
  const msg = [];
  for (let i = 0; i < (quick ? 2 : 5); i++) { msg.push(await messageSearch(page, "AMBER BEACON", 2)); await titleSearch(page, ""); await sleep(300); }
  await page.locator("#scope").click();
  await page.locator("#scope-options [data-cmd=find-titles]").click();
  await titleSearch(page, "");
  cases.messageSearch = { ms: stats(msg), longTasks: await takePauses(page) };
  await sleep(1500);
  const burst = await Promise.all(records.slice(20, 30).map((r, i) => appendRequest(r, `burst-${i}`)));
  await page.waitForFunction(items => items.every(({ id, question }) => document.querySelector(`#list-needs .card[data-id="${id}"] .excerpt`)?.textContent === question),
    burst.map(({ id, question }) => ({ id, question })), { timeout: 30000, polling: "raf" });
  await frames(page);
  cases.updateBurst = { sessions: burst.length, drawnMs: performance.now() - Math.min(...burst.map(b => b.start)), longTasks: await takePauses(page) };
  // Lanes with no sessions keep their filter hidden; only visible filters are real user work.
  const filters = await page.$$eval("[data-filter]", n => [...new Set(n.filter(x => !x.hidden && x.offsetParent).map(x => x.dataset.filter))]);
  cases.repeatedWork = await repeated(page, filters, heap, quick ? 3 : 20);
  await cdp.detach();
}

async function repeated(page, filters, heap, rounds) {
  const repeat = [], heaps = [await heap()];
  for (let i = 0; i < rounds; i++) {
    const t = performance.now();
    for (const f of filters) { await page.locator(`[data-filter="${f}"]:visible`).first().click(); await frames(page, 1); }
    await page.locator("[data-filter=all]").first().click();
    await titleSearch(page, `sample-0${i % 10}`); await titleSearch(page, "");
    repeat.push(performance.now() - t); heaps.push(await heap());
  }
  return { rounds: repeat.length, filters: filters.length, ms: stats(repeat), firstMs: repeat[0], lastMs: repeat.at(-1),
    rendererHeapMiB: { first: heaps[0], last: heaps.at(-1), all: heaps }, longTasks: await takePauses(page) };
}

// Investigation only: repeats the repeated-work case in blocks, so on and off can be compared with more samples.
async function repeatOnly(page, result, blocks) {
  const cdp = await page.context().newCDPSession(page);
  const heap = async () => (await cdp.send("Runtime.getHeapUsage")).usedSize / 1048576;
  await sleep(1000);
  await watchPauses(page);
  const filters = await page.$$eval("[data-filter]", n => [...new Set(n.filter(x => !x.hidden && x.offsetParent).map(x => x.dataset.filter))]);
  result.blocks = [];
  for (let b = 0; b < blocks; b++) result.blocks.push(await repeated(page, filters, heap, 20));
  await cdp.detach();
}

async function setQuitOnClose(page, enabled) {
  const saved = await post(page, "preferences", { quitOnClose: enabled });
  if (saved.preferences?.quitOnClose !== enabled) throw new Error("Could not save the pilot's quit-on-close setting");
  return enabled;
}

let browser, page, readyToClose = false;
const result = { mode, ok: false };
// Until the board is ready, rely only on what prepare saved for this profile.
if (mode === "active" && arg5 === "quit-on-close") result.quitOnClose = true;
try {
  const records = JSON.parse(await readFile(join(root, "pilot-fixture.json"), "utf8")).records;
  browser = await chromium.connectOverCDP(await endpoint(), { timeout: 15000, noDefaults: true, artifactsDir: join(root, "temp") });
  page = browser.contexts().flatMap(c => c.pages()).find(p => p.url().startsWith("http://127.0.0.1"));
  if (!page) throw new Error("No loopback board page");
  page.setDefaultTimeout(15000);
  if (mode === "prepare") {
    await ready(page, records.length);
    const saved = await post(page, "preferences", { recordPerformance: arg5 === "on", quitOnClose: true });
    result.recordPerformance = saved.preferences?.recordPerformance; result.quitOnClose = saved.preferences?.quitOnClose;
  } else if (mode === "active") {
    result.readyEpochMs = await ready(page, records.length);
    readyToClose = true;
    result.recordPerformance = (await page.evaluate(() => fetch("api/board").then(r => r.json()))).preferences?.recordPerformance !== false;
    await active(page, records, result);
    result.quitOnClose = await setQuitOnClose(page, false);
  } else if (mode === "repeat") {
    await ready(page, records.length);
    result.recordPerformance = (await page.evaluate(() => fetch("api/board").then(r => r.json()))).preferences?.recordPerformance !== false;
    await repeatOnly(page, result, Number(arg5) || 3);
  } else if (mode === "exit") {
    result.quitOnClose = await setQuitOnClose(page, true);
    result.summary = await page.evaluate(async () => { const r = await fetch("api/performance"); return r.ok ? r.json() : null; }).catch(() => null);
  } else throw new Error("Unknown mode");
  result.ok = true;
  await writeFile(out, JSON.stringify(result, null, 1));
} catch (e) {
  const failure = { mode, ok: false, error: `${e.name}: ${String(e.message).replace(/[A-Za-z]:\\[^\s"']+/g, "[path]").slice(0, 400)}` };
  if (readyToClose) {
    try { failure.quitOnClose = await setQuitOnClose(page, true); }
    catch (error) { failure.closeError = `Could not select normal exit: ${error.name}`; }
  } else if (result.quitOnClose) failure.quitOnClose = true;
  await writeFile(out, JSON.stringify(failure));
  process.exitCode = 1;
} finally { await browser?.close().catch(() => {}); }
