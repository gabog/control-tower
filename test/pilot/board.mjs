import { appendFile, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { changedScreens } from "./changes.mjs";
import { scrollChecks } from "./scroll.mjs";
import { performanceChecks } from "./performance.mjs";
import { troubleshootingChecks } from "./settings.mjs";

class PilotCheck extends Error {}
const check = (condition, label) => { if (!condition) throw new PilotCheck(label); };
const p95 = values => [...values].sort((a, b) => a - b)[Math.ceil(values.length * .95) - 1];
const card = id => `.card[data-id="${id}"]`;
const needs = id => `#list-needs ${card(id)}`;

/** Read only the generated fixture for the profile this pilot launched. */
export async function pilotFixture(root) {
  check(resolve(process.env.CONTROL_TOWER_USER_DATA || "") === join(root, "profile") &&
    resolve(process.env.COPILOT_HOME || "") === join(root, "home") &&
    resolve(process.env.CONTROL_TOWER_DESKTOP_DB || "") === join(root, "desktop", "pilot.sqlite"), "Synthetic paths did not match");
  const manifest = JSON.parse(await readFile(join(root, "pilot-fixture.json"), "utf8"));
  const records = manifest.records;
  check(manifest.schema === "control-tower-synthetic-v1" && Array.isArray(records) && records.length >= 200 &&
    records.every(r => /^50f10000-0001-4000-8000-[0-9a-f]{12}$/.test(r.id) && typeof r.title === "string"), "Not a pilot fixture");
  return manifest;
}

/** Return the browser endpoint on the port verified by the Windows pilot. */
export async function endpoint() {
  const port = process.env.PILOT_VERIFIED_DEBUG_PORT;
  check(/^\d{1,5}$/.test(port) && +port > 0 && +port < 65536, "Missing verified loopback debug port");
  const info = await (await fetch(`http://127.0.0.1:${port}/json/version`, {
    redirect: "error", signal: AbortSignal.timeout(5000),
  })).json();
  const ws = new URL(info.webSocketDebuggerUrl);
  check(ws.origin === `ws://127.0.0.1:${port}` && /^\/devtools\/browser\/[a-f\d-]{36}$/i.test(ws.pathname),
    "Unexpected renderer debugging endpoint");
  return ws.href;
}

/** Select the one local board, ignoring the sound player's offline page. */
export function boardPage(browser) {
  const boards = browser.contexts().flatMap(c => c.pages()).filter(p => p.url() !== "about:blank");
  check(boards.length === 1 && new URL(boards[0].url()).hostname === "127.0.0.1", "Expected one launched loopback board");
  return boards[0];
}

/** Check every board record against the fixture, including any explicitly allowed CLI sessions. */
export async function identity(page, records, extra = []) {
  return page.evaluate(async ({ rows, extra }) => {
    if (location.protocol !== "http:" || location.hostname !== "127.0.0.1" || !/^\/[a-f0-9]{64}\/$/.test(location.pathname)) return false;
    const board = await (await fetch("api/board")).json();
    const known = new Map([...rows, ...extra].map(r => [r.id, r.title]));
    const matches = (id, title) => known.has(id) && known.get(id) === title;
    const ids = new Set(board.cards?.map(c => c.id));
    return Array.isArray(board.cards) && ids.size === board.cards.length && rows.every(r => ids.has(r.id)) &&
      board.cards.every(c => matches(c.id, c.name)) &&
      (board.inbox?.items ?? []).every(e => matches(e.id, e.title));
  }, { rows: records, extra });
}

async function capture(page, records, out, file, extra = []) {
  check(await identity(page, records, extra), "Screenshot refused: board identities do not match the fixture");
  const safe = await page.evaluate(rows => {
    const allowed = new Set(rows.map(r => r.id));
    return [...document.querySelectorAll("[data-id]")].every(n => allowed.has(n.dataset.id)) &&
      !/(?:[A-Z]:\\Users\\|https?:\/\/|[\w.-]+@[\w.-]+\.[a-z]{2,}|\.copilot\\)/i.test(document.body.innerText) &&
      ![...document.images].some(img => img.src && !img.src.startsWith("data:") && new URL(img.src).origin !== location.origin);
  }, [...records, ...extra]);
  check(safe, "Screenshot refused: unexpected content or record identity");
  // Finish every animation first, so the image shows the window at rest and not a panel halfway through fading in.
  await page.screenshot({ path: join(out, file), animations: "disabled" });
}

// Windows with no session cards, such as an empty board or one that never loaded, can only get the text and image safety check.
async function rawCapture(page, out, file) {
  const safe = await page.evaluate(() => !document.querySelector("[data-id]") && !/(?:[A-Z]:\\Users\\|https?:\/\/|[\w.-]+@[\w.-]+\.[a-z]{2,}|\.copilot\\)/i.test(document.body.innerText) &&
    ![...document.images].some(img => img.src && !img.src.startsWith("data:") && new URL(img.src).origin !== location.origin));
  check(safe, "Screenshot refused: unexpected content in a window without session cards");
  await page.screenshot({ path: join(out, file), animations: "disabled" });
}

async function appendRequest(root, record, tag) {
  const file = join(root, "home", "session-state", record.id, "events.jsonl");
  const question = `Pilot live request ${tag}?`;
  const timestamp = new Date().toISOString();
  const rows = [
    ["user.message", { content: `Pilot live change ${tag}`, source: "human" }],
    ["assistant.turn_start", {}],
    ["tool.execution_start", { toolCallId: `pilot-live-${tag}`, toolName: "ask_user", arguments: { question, choices: ["Blue", "Green"] } }],
  ].map(([type, data]) => JSON.stringify({ type, data, timestamp, id: randomUUID() }) + "\n").join("");
  const start = performance.now();
  await appendFile(file, rows, { encoding: "utf8", flush: true });
  return { start, id: record.id, question };
}

async function paintedRequest(page, item) {
  // The wall-clock interval includes disk writing, monitor update, UI rendering and the final automation acknowledgement.
  await page.waitForFunction(({ id, question }) => {
    const el = document.querySelector(`#list-needs .card[data-id="${id}"] .excerpt`);
    return el?.textContent === question && !!el.getClientRects().length;
  }, item, { timeout: 7000 });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  return performance.now() - item.start;
}

async function scrollSample(page, onStart) {
  await page.locator("#workspace").evaluate(el => { el.scrollTop = 0; });
  const frames = page.evaluate(() => new Promise((resolve, reject) => {
    const pane = document.querySelector("#workspace");
    const limit = pane.scrollHeight - pane.clientHeight;
    if (document.hidden || limit < 300) return reject(new Error("Scroll requires a visible, overflowing window"));
    let prev, maxTop = 0, hidden = false;
    const deltas = [];
    const timeout = setTimeout(() => reject(new Error("No frames")), 10000);
    function tick(now) {
      hidden ||= document.hidden;
      if (prev != null) deltas.push(now - prev);
      prev = now;
      pane.scrollTop = Math.min(limit, Math.max(0, 40 * (90 - Math.abs(90 - deltas.length))));
      maxTop = Math.max(maxTop, pane.scrollTop);
      if (deltas.length < 180) requestAnimationFrame(tick);
      else { clearTimeout(timeout); resolve({ deltas, maxTop, hidden }); }
    }
    requestAnimationFrame(tick);
  }));
  const [sample, update] = await Promise.all([frames, onStart?.()]);
  check(sample.maxTop > 250 && !sample.hidden, "Scroll workload did not move in a visible window");
  const frameP95 = p95(sample.deltas);
  return { ...sample, p95Ms: frameP95, over50ms: sample.deltas.filter(d => d > 50).length,
    maxMs: Math.max(...sample.deltas), ...(update ? { update } : {}) };
}

async function clickSample(page, selector, dialog) {
  // Capture Chromium's trusted click timestamp, not Playwright's actionability wait.
  await page.evaluate(({ selector, dialog }) => {
    window.__pilotClick = null;
    document.addEventListener("click", event => {
      if (!event.isTrusted || !event.target.closest(selector)) return;
      const start = event.timeStamp;
      const next = () => {
        const el = document.querySelector(dialog);
        if (el?.open && el.getClientRects().length) requestAnimationFrame(() => { window.__pilotClick = performance.now() - start; });
        else if (performance.now() - start < 3000) requestAnimationFrame(next);
      };
      requestAnimationFrame(next);
    }, { once: true, capture: true });
  }, { selector, dialog });
  await page.locator(selector).click();
  await page.waitForFunction(() => Number.isFinite(window.__pilotClick), null, { timeout: 3500 });
  return page.evaluate(() => window.__pilotClick);
}

// Escape hides a dialog before its close event, where the board moves focus back to the button that opened it.
// Wait for that event, so a following fill cannot lose focus between selecting the old text and deleting it.
async function closeDialog(page) {
  await page.evaluate(() => {
    const open = [...document.querySelectorAll("dialog[open]")];
    window.__pilotClosed = open.length ? new Promise(resolve => {
      const fallback = setTimeout(resolve, 2000);
      for (const dialog of open) dialog.addEventListener("close", () => setTimeout(() => { clearTimeout(fallback); resolve(); }), { once: true });
    }) : null;
  });
  await page.keyboard.press("Escape");
  await page.evaluate(() => window.__pilotClosed);
}

async function selectLocationAndPr(page, session) {
  const id=await page.evaluate(async id=>(await (await fetch("api/board")).json()).cards.find(c=>c.id===id)?.locationId,session.id);
  check(id,"The sample session has no recorded location");
  await page.locator("#choose-filters").click();
  if (!await page.locator("#location-list").evaluate(n=>n.open)) await page.locator("#location-list summary").click();
  await page.locator(`[data-location="${id}"]`).check();
  await page.locator("#with-pr").check();
  await page.keyboard.press("Escape");
}

async function searchChecks(page, out, records, report, { pinnedMatch = false } = {}) {
  const search = page.locator("#search"), merged = records[5], query = "AMBER BEACON";
  // The release drag leaves the second historical match pinned, unlike the standalone search pilot.
  const matches = [merged.id, records[12].id];
  if (pinnedMatch) matches.push(records[12].id);
  await search.fill(query);
  check(await page.locator(".card:visible").count() === 0, "Default title search included historical text");
  await page.locator("#scope").click();
  await page.locator("#scope-options [data-cmd=find-all]").click();
  await page.locator(`${card(merged.id)} .match-link`).waitFor();
  const found = await page.locator(".card:visible").evaluateAll(cards=>cards.map(n=>n.querySelector(".match-link") && n.dataset.id));
  check(found.sort().join() === matches.sort().join() && (await page.locator("#search-status").innerText()).startsWith("2 matching sessions."),
    "All text did not show every placement of the two matching sessions");
  await selectLocationAndPr(page, merged);
  const lane = await page.locator(card(merged.id)).getAttribute("data-lane");
  await page.locator(`[data-filter=${lane}]`).click();
  check(await page.locator(".card:visible").count() === 1 && (await page.locator("#restrictions").innerText()).includes("With PR"), "Active filters were not preserved and named");
  await capture(page, records, out, "search-board.png");
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 450, height: 600, deviceScaleFactor: 1, mobile: false });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.locator("#scope").click();
    check(await page.locator("#scope-options").evaluate(n => {
      const { left, right, bottom } = n.getBoundingClientRect(); return left >= 0 && right <= innerWidth && bottom <= innerHeight;
    }), "Search choices overflow the minimum window width");
    await capture(page, records, out, "search-compact.png");
    await page.keyboard.press("Escape");
  } finally { await cdp.send("Emulation.clearDeviceMetricsOverride"); await cdp.detach(); }
  await page.locator(`${card(merged.id)} .match-link`).click();
  await page.locator("#message-results li:nth-child(2) time").waitFor();
  check(await page.locator("#message-results mark").count() === 2 && await page.locator("#message-query").inputValue() === query, "Missing dated and highlighted matches");
  await capture(page, records, out, "search-messages.png");
  await page.keyboard.press("Escape");
  await page.locator("#detail[open] #detail-title").waitFor();
  await page.locator("#find-session").click();
  await page.keyboard.press("Control+f");
  check(await page.locator("#message-query").evaluate(n => n === document.activeElement), "Find in details left the session");
  await page.locator("#message-query").fill("never recorded");
  await page.waitForFunction(() => document.getElementById("message-status").textContent.includes("No matches"));
  await page.keyboard.press("Control+Shift+f");
  await page.waitForFunction(() => document.activeElement?.id === "search" && !document.getElementById("detail").open);
  check(await search.inputValue() === query && await page.locator("#with-pr").isChecked(), "Leaving details discarded board search or filters");
  await page.locator("#restrictions [data-cmd=clear-filters]").click();
  await page.waitForFunction(n => document.querySelectorAll(".match-link").length === n, matches.length);
  await search.fill(`pilot/sample-005`);
  await page.locator(`${card(merged.id)} .match-reason mark`).waitFor();
  check((await page.locator(`${card(merged.id)} .match-reason`).innerText()).includes("Branch"), "Card field match has no explanation");
  await page.locator("#scope").click();
  await page.locator("#scope-options [data-cmd=find-titles]").click();
  await search.fill(merged.title.toUpperCase());
  await page.locator(`${card(merged.id)} .session-title mark`).waitFor();
  await page.keyboard.press("Control+k");
  await page.locator("#palette-input").fill("pilot/sample-005");
  await page.locator(`[data-palette-id="${merged.id}"]`).waitFor();
  await closeDialog(page); await search.fill("");
  report.checks.push({ label: "Title, card field, two historical messages, timestamps, three filters, shortcuts, menus and Go to a session", ok: true });
}

async function compactHeaderChecks(page, session, report) {
  const { caption, unread, size } = await page.evaluate(() => {
    const overlay = navigator.windowControlsOverlay;
    const area = overlay?.visible ? overlay.getTitlebarAreaRect() : null;
    return { caption: area?.width > 0 ? innerWidth - area.right : 0, unread: document.getElementById("unread").textContent,
      size: { width: innerWidth, height: innerHeight } };
  });
  check(caption > 0, "The Windows caption buttons did not reserve title-bar space");
  const selectScope = scope => page.evaluate(scope => {
    const menu = document.getElementById("scope-options");
    if (!menu.matches(":popover-open")) document.getElementById("scope").click();
    menu.querySelector(`[data-cmd=${scope}]`).click();
  }, scope);
  const checkPrompt = async (required, width, scope) => {
    // The native Clear button can take space inside the input, without changing its client width.
    const { root } = await session.send("DOM.getDocument", { depth: 0 });
    const { nodeId } = await session.send("DOM.querySelector", { nodeId: root.nodeId, selector: "#search" });
    const { node } = await session.send("DOM.describeNode", { nodeId, depth: -1, pierce: true });
    const find = (node, pseudo) => node.attributes?.includes(pseudo) ? node :
      node.children?.map(child => find(child, pseudo)).find(Boolean);
    const part = pseudo => node.shadowRoots?.map(shadow => find(shadow, pseudo)).find(Boolean);
    const box = node => session.send("DOM.getBoxModel", { backendNodeId: node.backendNodeId });
    const placeholder = part("-webkit-input-placeholder");
    check(placeholder, "The cleared input did not render a search prompt");
    const { model } = await box(placeholder);
    check(model.content[2] - model.content[0] >= required, `The cleared search prompt was clipped at ${width}px in ${scope}`);
    const cancel = part("-webkit-search-cancel-button");
    const cancelBox = cancel && await box(cancel).catch(error => {
      if (!error.message.includes("Could not compute box model")) throw error;
      return null;
    });
    check(!cancelBox, `Clear still took space in the empty search at ${width}px in ${scope}`);
  };
  const search = page.locator("#search");
  const checkScopes = async (width, emulated) => {
    for (const scope of ["find-titles", "find-all"]) {
      await selectScope(scope);
      if (width < 560) {
        await search.fill("pilot");
        await search.fill("");
      }
      const { fits, required } = await page.evaluate(({ width, caption, scope, emulated }) => {
        const field = document.getElementById("search"), measure = document.createElement("canvas").getContext("2d");
        measure.font = getComputedStyle(field).font;
        const overlay = navigator.windowControlsOverlay, area = overlay?.visible ? overlay.getTitlebarAreaRect() : null;
        const right = emulated ? width - caption : area?.right;
        const marks = ["unread", "attention-mark"].map(id => document.getElementById(id));
        marks[0].textContent = "1000";
        const actions = document.querySelectorAll(".top-actions > button"), label = document.getElementById("updates-label");
        const required = measure.measureText(width >= 800 ? field.placeholder : "Find\u2026").width;
        return { required, fits: innerWidth === width && right > 0 && right < width &&
          (emulated || !document.querySelector(".topbar").style.getPropertyValue("--titlebar-width")) &&
          (width >= 560 || field.value === "" && field.placeholder === "Find\u2026") &&
          field.clientWidth >= required &&
          field.getAttribute("aria-label") === (scope === "find-all" ? "Search all available text" : "Find session titles") &&
          (!label.getClientRects().length || label.clientWidth >= label.scrollWidth) &&
          marks.every(mark => mark.getClientRects().length) &&
          [...actions].every(button => button.getBoundingClientRect().right <= right) };
      }, { width, caption, scope, emulated });
      check(fits, `Search or a title-bar action was clipped at ${width}px in ${scope}`);
      if (width < 560) await checkPrompt(required, width, scope);
    }
  };
  let failed = false;
  try {
    // Check the real overlay before replacing the CSS width for the emulated sweep.
    const target = size.width === 500 ? 499 : 500;
    await page.evaluate(width => window.resizeTo(width, innerHeight), target);
    await page.waitForFunction(({ target, start }) => innerWidth !== start && Math.abs(innerWidth - target) <= 1 &&
      navigator.windowControlsOverlay.visible && navigator.windowControlsOverlay.getTitlebarAreaRect().right < innerWidth, { target, start: size.width })
      .catch(error => {
        if (error.name === "TimeoutError") throw new PilotCheck(`The native window did not resize to ${target}px with the Windows overlay visible`);
        throw error;
      });
    const nativeWidth = await page.evaluate(() => innerWidth);
    await checkScopes(nativeWidth, false);
    report.checks.push({ label: `Both search scopes fit beside the actual Windows buttons at ${nativeWidth}px`, ok: true });
    for (const width of [450, 480, 499, 500, 559, 560, 561, 761, 800]) {
      await session.send("Emulation.setDeviceMetricsOverride", { width, height: 420, deviceScaleFactor: 1, mobile: false });
      await page.evaluate(({ width, caption }) => {
        document.querySelector(".topbar").style.setProperty("--titlebar-width", `${width - caption}px`);
      }, { width, caption });
      await checkScopes(width, true);
      if (width === 450 || width === 800) {
        const status = page.locator("#connection");
        check(await status.evaluate(button => !button.querySelector("#updates-label").getClientRects().length &&
          button.querySelector("#updates-dot").getClientRects().length &&
          button.querySelector(".chevron")?.getBoundingClientRect().width === 12), `Compact Board updates symbol and arrow did not fit at ${width}px`);
        if (width === 800) {
          await status.focus();
          check(await page.locator("#updates-tip").isVisible() && await page.locator("#updates-tiphead").evaluate(head =>
            getComputedStyle(head, "::before").content.includes(document.getElementById("updates-label").textContent)),
          "Keyboard focus did not show the full compact status");
          await page.keyboard.press("Escape");
        }
      }
      const tower = page.locator("#tower-mark");
      check(await tower.isVisible() === (width >= 560), `The tower visibility was wrong at ${width}px`);
      if (width === 560) {
        await page.locator("#connection").focus();
        await page.keyboard.press("Shift+Tab");
        check(await tower.evaluate(node => node === document.activeElement) &&
          (await page.locator("#board-tooltip").innerText()).includes("Version "), "The 560px tower could not be reached by keyboard");
      }
    }
    report.checks.push({ label: "Both search scopes and notification marks fit around the Windows title-bar buttons; the tower is keyboard reachable at 560px", ok: true });
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    const cleanupErrors = [];
    for (const [label, restore] of [
      ["search scope", () => selectScope("find-titles")],
      ["temporary header styles and unread count", () => page.evaluate(unread => {
        document.querySelector(".topbar").style.removeProperty("--titlebar-width");
        document.getElementById("unread").textContent = unread;
        document.activeElement?.blur();
      }, unread)],
      ["emulated viewport", () => session.send("Emulation.clearDeviceMetricsOverride")],
      ["native window size", async () => {
        await page.evaluate(({ width, height }) => window.resizeTo(width, height), size);
        await page.waitForFunction(({ width, height }) => Math.abs(innerWidth - width) <= 1 && Math.abs(innerHeight - height) <= 1, size);
      }],
    ]) {
      try { await restore(); }
      catch (error) { cleanupErrors.push(`Could not restore ${label}: ${error.name}`); }
    }
    if (cleanupErrors.length) {
      report.headerCleanupErrors = cleanupErrors;
      if (!failed) throw new PilotCheck(cleanupErrors[0]);
    }
  }
}

async function savedSoundMenuChecks(page) {
  const restored = "windows:Workshop.wav", old = "windows:workshop.wav", missing = "windows:Unreadable.wav";
  const board = await page.evaluate(async () => (await fetch("api/board")).json());
  Object.assign(board.preferences, { needsSound: old, finishedSound: missing });
  const choices = [{ value: "none", label: "None" }, { value: restored, label: "Windows: Workshop.wav" },
    { value: missing, label: "Windows: Unreadable.wav" }];
  const savedChoices = { needsSound: { value: old, label: "Windows: Workshop.wav", installedValue: restored },
    finishedSound: { value: missing, label: "Unreadable.wav (missing)" } };
  const routes = /\/api\/(?:board|stream|sounds)$/;
  const fixture = route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/stream")) return route.fulfill({ status: 204 });
    return route.fulfill({ json: path.endsWith("/sounds") ? { choices, savedChoices } : board });
  };
  await page.route(routes, fixture);
  try {
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForFunction(count => document.querySelector("[data-filter=all] b")?.textContent === String(count), board.cards.length);
    await page.locator("#settings-button").click();
    await page.locator("[data-category=alerts-page]").click();
    for (const [key, saved] of Object.entries(savedChoices)) {
      const field = page.locator(`#${key}`);
      await field.locator('option[value="pick"]').waitFor({ state: "attached" });
      const enabled = await field.locator("option").evaluateAll(options => options.filter(o => !o.disabled && !o.hidden).map(o => o.value));
      check(enabled.length === 4 && ["none", restored, missing, "pick"].every(value => enabled.includes(value)),
        `${key} offered a duplicate or lost an installed sound`);
      check(await field.inputValue() === saved.value &&
        await field.locator(`option[value="${old}"]`).count() === Number(key === "needsSound"), `${key} did not keep its own saved sound ID`);
      await field.focus();
      const tip = page.locator("#board-tooltip");
      check(await field.evaluate(select => select === document.activeElement) && await tip.isVisible() && await tip.innerText() === saved.label,
        `${key} did not show its full saved sound name on keyboard focus`);
    }
  } finally { await page.unroute(routes, fixture); }
}

async function releaseChecks(page, root, out, records, report, extra = []) {
  const loc = selector => page.locator(selector), click = selector => loc(selector).click();
  const wait = predicate => page.waitForFunction(predicate);
  // waitForFunction treats a promise as an immediate pass, so checks that need the board's saved state poll here.
  const until = async (fn, arg, label, ms = 4500) => {
    for (const start = Date.now(); !await page.evaluate(fn, arg); await sleep(100)) check(Date.now() - start < ms, label);
  };
  const section = async name => {
    if (await loc("#categories").isHidden()) await click("#settings-return");
    await loc("#categories").getByRole("button",{name,exact:true}).click();
  };
  // Details must stay inside the card even when the model and Details wrap together.
  const linksInside = width => page.evaluate(() => [...document.querySelectorAll(".card .details-link")].every(link => {
    const a = link.getBoundingClientRect(), b = link.closest(".card").getBoundingClientRect();
    return !a.width || (a.left >= b.left - .5 && a.right <= b.right + .5 && a.top >= b.top - .5 && a.bottom <= b.bottom + .5);
  })).then(ok => check(ok, `A Details link spills out of its card at ${width}px`));
  const done = label => report.checks.push({ label, ok: true });
  const post = (route, body) => page.evaluate(async ([route, body]) => {
    const r = await fetch(`api/${route}`, { method:"POST", headers:{"Content-Type":"application/json","X-Monitor-Request":"1"}, body:JSON.stringify(body) });
    if (!r.ok) throw new Error(`Fixture action failed: ${route}`);
  }, [route, body]);
  const cdp = await page.context().newCDPSession(page);
  const shot = name => capture(page, records, out, `${name}.png`, extra);
  const close = () => closeDialog(page);
  const scriptSource = await page.evaluate(async () => {
    const app = [...document.scripts].find(s=>s.src && new URL(s.src).pathname.endsWith("/app.js"));
    if (!app || new URL(app.src).origin !== location.origin) throw new Error("Missing board script");
    const response = await fetch(app.src);
    if (!response.ok) throw new Error("Could not read the loaded board script");
    return response.text();
  });
  await cdp.send("Profiler.enable");
  await cdp.send("Profiler.startPreciseCoverage",{callCount:true,detailed:true});
  const covered = new Set(), executable = new Set();
  async function collect() {
    for (const script of (await cdp.send("Profiler.takePreciseCoverage")).result.filter(s => s.url.endsWith("/app.js"))) {
      const ranges = script.functions.flatMap(fn => fn.ranges).sort((a,b)=>(a.endOffset-a.startOffset)-(b.endOffset-b.startOffset));
      let offset = 0, i = 0;
      for (const line of scriptSource.split("\n")) {
        i++; const start = offset + line.search(/\S/); offset += line.length + 1;
        if (!line.trim() || line.trim().startsWith("//")) continue;
        executable.add(i);
        const range = ranges.find(r => r.startOffset <= start && r.endOffset > start);
        if (range?.count > 0) covered.add(i);
      }
    }
  }
  try {
    await savedSoundMenuChecks(page);
    done("Both sound menus offer the installed ID once, keep their own saved ID, and show restored or missing names on keyboard focus");
    await collect();
    await page.reload({ waitUntil: "domcontentloaded" });
    await changedScreens({page,cdp,records,shot,rawShot:name => rawCapture(page, out, `${name}.png`),check,report,collect,close});
    await page.reload({waitUntil:"domcontentloaded"});
    await loc("#list-needs .card").first().waitFor();
    await scrollChecks({page,cdp,records,shot,check,report});
    await loc("#list-needs .card").first().waitFor();
    const tipRow = records[10];
    for (const pinned of [false, true]) {
      if (pinned) await post("pin", {id:tipRow.id,pinned:true});
      const owner = loc(`${pinned ? "#list-pinned" : "#groups"} ${card(tipRow.id)} .session-type`).first();
      await owner.hover(); await owner.focus();
      const observation = await owner.evaluate(n => ({pinned:n.closest("article").draggable, native:n.title, focused:n === document.activeElement,
        tip:document.querySelector('[role="tooltip"]:not([hidden])')?.textContent || ""}));
      report.iconChecks ??= []; report.iconChecks.push(observation);
    }
    await post("pin", {id:tipRow.id,pinned:false});
    check(report.iconChecks.every(r=>r.focused && r.tip), "Session kind has no visible tooltip on hover and keyboard focus");
    check((await page.title()) === "(3) Control Tower" && await loc("#attention-mark").isVisible() &&
      await loc(".topbar [data-filter=needs]").count() === 0, "Title or outstanding mark is wrong");
    await click("[data-filter=needs]"); await click("[data-filter=needs]");
    check(await loc("[data-filter=all]").getAttribute("aria-pressed") === "true", "The second click did not restore All");
    await loc("#search").fill("No such pilot session");
    check((await loc(".group:visible").evaluateAll(ns=>ns.map(n=>n.dataset.group))).join() === "needs,working,done,waiting" &&
      (await loc(".group-empty:visible").allTextContents()).every(t=>t==="No matches"), "Unexpected empty groups");
    await loc("#search").fill(""); await click("#activity-button");
    const request = loc(`#events article[data-id="${records[0].id}"]`).first();
    await request.locator("[data-cmd=read]").click(); await request.locator(".read-state").waitFor();
    check((await request.innerText()).includes("Waiting for your answer") && await request.locator(".session-type svg,.state-line i").count() === 2, "Read changed request or removed type/status");
    check((await loc("#activity").innerText()).includes("1,000 notifications") && await loc("#events article").count() <= 1000, "Missing retention limit");
    await shot("notifications"); await close(); done("Title and attention mark, status toggle, four empty groups and retained requests");
    const status = await page.evaluate(ids => {
      const line = id => document.querySelector(`.card[data-id="${id}"] .state-line`)?.textContent ?? "";
      const kind = (list, id) => document.querySelector(`#${list} .card[data-id="${id}"] .request-kind`)?.textContent;
      const plain = [...document.querySelectorAll("#list-working .card, #list-done .card, #list-waiting .card")];
      return { plain: plain.length, dots: plain.filter(n => n.querySelector(".state-line .dot")).length,
        kinds: [kind("list-needs", ids[0]), kind("list-needs", ids[1]), kind("list-needs", ids[2]), kind("list-stopped", ids[3]), kind("list-stopped", ids[4])],
        undated: [...document.querySelectorAll(".card .state-line")].filter(n => !n.textContent.includes("Last updated")).length,
        firstLine: line(ids[0]) };
    }, [0, 1, 2, 20, 21].map(i => records[i].id));
    check(status.plain > 0 && status.dots === 0, "A card in Working, Finished or Waiting repeats its group's status");
    check(status.kinds.join() === "Question,Plan approval,Permission,Interrupted,Paused", `Unexpected request or stop words: ${status.kinds.join()}`);
    check(status.undated === 0 && /^Question · Last updated /.test(status.firstLine), "A card status is missing Last updated");
    done("Card status shows only the request kind, the stop reason and Last updated");
    const duplicate = records[22], titleLabel = async r => { await loc("#search").fill(r.title); return loc(`${card(r.id)} .session-title`).first().getAttribute("aria-label"); };
    check((await titleLabel(records[3])).startsWith("Open session:") && (await titleLabel(duplicate)).startsWith("Show details:"), "The duplicate session can still be opened from its card");
    await click(`${card(duplicate.id)} .details-link`);
    await loc("#detail .facts").waitFor();
    check((await loc("#detail .facts").innerText()).includes("Copilot's records list this session more than once") &&
      await loc("#detail-content [data-cmd=open-session]").count() === 0, "Details does not say why the duplicate session cannot be opened");
    await close(); await loc("#detail").waitFor({state:"hidden"}); await loc("#search").fill("");
    await until(n=>!document.querySelector("#search").value && Number(document.querySelector("[data-filter=all] b")?.textContent) === n,records.length,"Clearing the search did not bring back every session");
    await click("#settings-button"); await section("About Control Tower");
    const about = await page.evaluate(() => [document.getElementById("app-version").textContent, document.getElementById("source-note").textContent]);
    const expectedVersion = JSON.parse(await readFile(new URL("../../package.json", import.meta.url), "utf8")).version;
    check(about[0] === `Version ${expectedVersion}`, "Packaged About did not match the source version");
    report.aboutVersion = about[0];
    check(about[1].includes("Database version 218.") &&
      about[1].includes("1 session is listed more than once in Copilot's records, so it cannot be opened from here.") && about[1].endsWith(` Session: ${duplicate.title}.`), `About does not name the database version and the skipped session: ${about.join(" / ")}`);
    await close(); done("A session listed twice keeps its card, opens only Details, and About names the database version");
    await troubleshootingChecks({ page, cdp, shot, check, report });
    done("Full-page Settings search, narrow Back, recording defaults, unreadable logs and exact report retry");
    await performanceChecks({ page, cdp, root, shot, check, report, section });
    await close(); await loc("#settings").waitFor({state:"hidden"});
    done("About performance: real default, on, off, waiting, unsupported, expanded details in three themes at 981 and 450 wide, keyboard, export preview with a stubbed save, and clear");
    // Record 40's folder exists and is recorded as \\?\C:\...; record 44's folder does not exist.
    const folderFacts = async r => { await loc("#search").fill(r.title); await click(`${card(r.id)} .details-link`); await loc("#detail .facts").waitFor();
          await until(()=>!document.querySelector("#detail .facts").innerText.includes("Checking the folder."),null,`The folder check did not finish for ${r.title}`,15000);
      const facts = await loc("#detail .facts").innerText(), open = await loc("#detail .facts [data-cmd=open-folder]").count(), copy = await loc("#detail .facts [data-cmd=copy-folder]").count(); return {facts, open, copy}; };
    const extended = await folderFacts(records[40]);
    check(!extended.facts.includes("\\\\?\\") && extended.facts.includes("\\folders\\"), "Details did not show the plain folder");
    check(!extended.facts.includes("The folder is not on this computer.") && extended.open + extended.copy > 0, `An existing folder in the extended form was reported as not on this computer: ${extended.facts}`);
    // The real folder sits in the pilot's profile under the user folder, which screenshots must never show; only that prefix is masked.
    await page.evaluate(() => { const w = document.createTreeWalker(document.getElementById("detail"), NodeFilter.SHOW_TEXT);
      for (let n; (n = w.nextNode());) n.nodeValue = n.nodeValue.replace(/[A-Z]:\\Users\\\S*?\\folders\\/gi, "<pilot folder>\\folders\\"); });
    await shot("extended-folder-details"); await close(); await loc("#detail").waitFor({state:"hidden"});
    const missing = await folderFacts(records[44]);
    check(missing.facts.includes("The folder is not on this computer.") && missing.open + missing.copy === 0, "A missing folder was not reported as missing");
    await close(); await loc("#detail").waitFor({state:"hidden"}); await loc("#search").fill("");
    report.extendedFolder = {extended:{open:extended.open,copy:extended.copy}, missing:{open:missing.open,copy:missing.copy}};
    done("An existing folder named in the extended form opens from Details; a missing folder still says it is not on this computer");
    for (const theme of ["light","dark","breeze"]) {
      await click("#settings-button"); await section("Appearance"); await click(`[data-theme-choice=${theme}]`);
      await until(async t=>document.documentElement.dataset.theme === t && document.querySelector(`[data-theme-choice=${t}]`).getAttribute("aria-pressed") === "true" &&
        (await (await fetch("api/board")).json()).theme === t,theme,`Theme ${theme} was not saved`);
      await close(); await loc("#settings").waitFor({state:"hidden"}); await shot(`release-${theme}`);
      await loc("#tower-mark").hover();
      await until(v=>document.getElementById("board-tooltip").textContent===`Control Tower\nVersion ${v}`,expectedVersion,`The title-bar icon tooltip does not show the running version in ${theme}`);
      const tower = await page.evaluate(() => { const m=document.getElementById("tower-mark"), t=document.getElementById("board-tooltip").getBoundingClientRect();
        return {name:m.getAttribute("aria-label"),region:getComputedStyle(m).getPropertyValue("app-region")||getComputedStyle(m).webkitAppRegion,inside:t.left>=0&&t.top>=0&&t.right<=innerWidth&&t.bottom<=innerHeight}; });
      check(tower.name===`Control Tower, version ${expectedVersion}` && tower.region==="no-drag" && tower.inside,`Title-bar icon name, drag region or tooltip position is wrong in ${theme}: ${JSON.stringify(tower)}`);
      await shot(`release-${theme}-tower-tooltip`); await page.mouse.move(600,400);
      for (const [width,height] of [[981,700],[450,600]]) {
        await cdp.send("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor:1,mobile:false});
        await page.waitForFunction(w=>innerWidth===w,width); await linksInside(width);
        if (width===450) check(!await loc("#tower-mark").isVisible(),"The title-bar icon shows in the compact header");
      }
      await cdp.send("Emulation.clearDeviceMetricsOverride");
    }
    await loc("#tower-mark").focus();
    await until(v=>document.getElementById("board-tooltip").textContent===`Control Tower\nVersion ${v}`,expectedVersion,"Keyboard focus on the title-bar icon does not show its tooltip");
    await loc("#search").focus();
    done("Details links stay inside their cards at 981px and 450px in all three themes; the title-bar icon names the running version on hover and focus, keeps dragging off itself, and hides at 450px");
    await cdp.send("Emulation.setDeviceMetricsOverride",{width:450,height:600,deviceScaleFactor:1,mobile:false});
    await click("#choose-filters"); await loc("#chats").check();
    report.compactFilters=await loc("#filter-options").evaluate(n=>({box:n.getBoundingClientRect().toJSON(),pr:n.querySelector("#with-pr").getBoundingClientRect().toJSON(),height:innerHeight,width:innerWidth}));
    check(report.compactFilters.box.bottom <= report.compactFilters.height && report.compactFilters.box.left >= 0,"Compact filters leave the viewport after selecting Chats");
    await loc("#with-pr").check(); await page.keyboard.press("Escape");
    await loc("#filter-chips [data-chip=pr]").click();
    check(await loc("#filter-chips [data-chip=chats]").count() === 1 && await loc("#filter-chips [data-chip=pr]").count() === 0, "Removing one chip removed another");
    await shot("release-compact"); await loc("#filter-chips [data-chip=chats]").click();
    const saved = () => page.evaluate(async () => { const b = await (await fetch("api/board")).json(); return { ...b.preferences, ...b.timing }; });
    await click("#settings-button"); await section("Session timing");
    check(await loc(".setting-row").count() === 14 && await loc("[data-rows=checks] .setting-row").count() === 2,"Settings does not list every saved duration in its group");
    // A preset saves at once; a typed Custom value is checked in Settings before it is sent.
    await loc("#archiveDays").selectOption("null");
    await loc("#finishedHours").selectOption("custom"); await loc("#finishedHours-custom").fill("2.5"); await loc("#finishedHours-custom").press("Enter");
    await wait(()=>document.querySelector("[data-toggle=done]").title.includes("2.5 hours") && !document.querySelector("[data-toggle=archive]").title.includes("idle"));
    await loc("#finishedHours").selectOption("custom"); await loc("#finishedHours-custom").fill("-1"); await loc("#finishedHours-custom").press("Enter");
    await until(()=>document.getElementById("finishedHours-error").textContent.includes("The saved value is unchanged."),null,"A negative Finished time was not rejected in the menu");
    check((await saved()).finishedHours === 2.5,"A rejected Finished time changed the saved value");
    await loc("#finishedHours-custom").press("Escape");
    check(await loc("#settings").isVisible() && await loc("#finishedHours").inputValue() === "2.5" && !await loc("#finishedHours-custom").isVisible(),"Escape in a Custom box closed the menu or lost the saved value");
    const refused = await page.evaluate(async () => { const r = await fetch("api/timing",{method:"POST",headers:{"Content-Type":"application/json","X-Monitor-Request":"1"},body:JSON.stringify({fullReread:5})}); return { status:r.status, ...(await r.json()) }; });
    check(refused.status === 400 && refused.error && (await saved()).fullReread === 600000,"The server accepted an out-of-range reread time or lost the saved one");
    report.timingRefused = refused.error;
    // Keyboard only: the arrow key moves to the next preset and saves it; Board updates shows it without a restart.
    await loc("#fullReread").focus(); await page.keyboard.press("ArrowDown");
    await until(async()=>(await (await fetch("api/board")).json()).timing.fullReread === 900000,null,"The arrow key did not save the next reread time");
    await shot("timing-compact"); await close(); await click("#connection");
    await until(()=>document.getElementById("updates-timing").textContent.includes("rereads all session records every 15 minutes"),null,"Board updates did not show the changed reread time without a restart");
    await loc("#updates-timing").evaluate(n=>{n.open=true;n.scrollIntoView({block:"center"});});
    await shot("timing-live"); await close();
    await click("#settings-button"); await section("Session timing");
    for (const theme of ["light","dark","breeze"]) {
      await post("theme",{theme}); await page.waitForFunction(t=>document.documentElement.dataset.theme === t, theme);
      for (const width of [981,450]) {
        await cdp.send("Emulation.setDeviceMetricsOverride",{width,height:660,deviceScaleFactor:1,mobile:false});
        await loc("#timing").evaluate(n=>n.scrollTop=0);
        const fits = await loc("#timing").evaluate(s=>{ const b=s.getBoundingClientRect(); return [...s.querySelectorAll(".setting-row select")].every(n=>{ const r=n.getBoundingClientRect(); return r.left>=b.left-.5 && r.right<=b.right+.5; }); });
        check(fits,`A timing choice leaves the menu at ${width}px in ${theme}`);
        await shot(`timing-${theme}-${width}`);
        await loc("#timing").evaluate(n=>n.scrollTop=n.scrollHeight); await shot(`timing-${theme}-${width}-advanced`);
      }
    }
    await cdp.send("Emulation.setDeviceMetricsOverride",{width:450,height:600,deviceScaleFactor:1,mobile:false});
    await loc("#timing-defaults").focus(); await page.keyboard.press("Enter");
    await until(async()=>{ const b=await (await fetch("api/board")).json(); return b.timing.fullReread===600000 && b.preferences.finishedHours===24 && b.preferences.archiveDays===3; },null,"Restore timing defaults did not save the defaults");
    await post("preferences",{finishedHours:2.5,archiveDays:null});
    await close(); await cdp.send("Emulation.clearDeviceMetricsOverride");
    done("Session timing: every duration listed, presets and Custom saved, a bad value refused in Settings and by the server without losing the saved one, Escape keeps Settings open, arrow keys and Enter work, Board updates shows the new time without a restart, defaults restore; 981px and 450px in all three themes");
    // A pinned card keeps its spot; its status shows as a coloured mark and it still counts as waiting for Gabo.
    const asked = await loc("#list-needs > article").first().getAttribute("data-id");
    const bell = await loc("#activity-button").getAttribute("aria-label"), needs = await loc("[data-filter=needs]").innerText();
    await post("pin",{id:asked,pinned:true});
    await until(id=>{ const n=document.querySelector(`#list-pinned [data-id="${id}"]`); return n?.dataset.mark==="needs" && n.querySelector(".pin-mark")?.textContent==="Needs you" && document.querySelector(`#list-needs [data-id="${id}"]`); },asked,"A pinned request needs both its mark and its Needs you card");
    check(await loc("#activity-button").getAttribute("aria-label") === bell && await loc("[data-filter=needs]").innerText() === needs,"A pinned card that needs you no longer counts in the attention total");
    await loc(`#list-pinned ${card(asked)}`).scrollIntoViewIfNeeded(); await shot("pinned-mark");
    const order = await page.evaluate(()=>[[...document.querySelectorAll("#groups > [data-group]")].map(n=>n.dataset.group).join(), [...document.querySelectorAll("#filters [data-filter]")].map(n=>n.dataset.filter).join()]);
    check(order[0] === "needs,ready,failed,stopped,pinned,working,done,waiting,unknown,quiet,archive,snoozed,dismissed" && order[1] === "all,needs,failed,stopped,working,done,waiting,unknown,quiet,archive",`Status groups or filters are out of order: ${order.join(" / ")}`);
    report.groupOrder = order;
    await post("pin",{id:asked,pinned:false});
    await until(id=>!document.querySelector(`#list-pinned [data-id="${id}"]`) && !!document.querySelector(`#list-needs [data-id="${id}"] .pin-button`),asked,"Unpin did not leave just the ordinary Needs you card");
    done("Pinned cards keep their spot with a coloured Needs you mark and still count; Quiet sits just before Can be archived");
    done("Three themes, 450px board and settings, individual chips and chosen times on tooltips");
    // Reproduce Chromium starting a drag on a different node at the press point, then test a normal cross-row drag.
    await page.emulateMedia({reducedMotion:"no-preference"});
    const pins = records.slice(10,16);
    for (const row of pins) await post("pin",{id:row.id,pinned:true});
    const ids = () => loc("#list-pinned > article").evaluateAll(ns=>ns.map(n=>n.dataset.id));
    await page.waitForFunction(()=>document.querySelectorAll("#list-pinned > article").length === 6);
    check((await ids()).join() === pins.map(r=>r.id).reverse().join(),"New pins did not appear first");
    const from = loc(`#list-pinned ${card(pins[0].id)}`), to = loc(`#list-pinned ${card(pins[5].id)}`);
    const blocked = await from.evaluate(pin => {
      const other = pin.parentElement.firstElementChild;
      const ordinary = document.querySelector(`#groups .card[data-id="${pin.dataset.id}"]:not(#list-pinned *)`);
      const rejected = (pressed, release) => {
        pressed.dispatchEvent(new PointerEvent("pointerdown",{bubbles:true}));
        if (release==="blur") window.dispatchEvent(new Event("blur"));
        else if (release) pressed.dispatchEvent(new PointerEvent(release,{bubbles:true}));
        const drag = new DragEvent("dragstart",{bubbles:true,cancelable:true,dataTransfer:new DataTransfer()});
        pin.dispatchEvent(drag);
        pin.dispatchEvent(new DragEvent("dragend",{bubbles:true}));
        return drag.defaultPrevented && !drag.dataTransfer.types.length;
      };
      return ordinary && !ordinary.draggable && rejected(other) && rejected(ordinary) && ["pointerup","pointercancel","blur"].every(event=>rejected(pin,event));
    });
    check(blocked && (await ids()).join() === pins.map(r=>r.id).reverse().join(),"A different card, a status copy or a released press started a drag");
    await page.waitForFunction(()=>document.documentElement.dataset.effects === "full");
    await page.waitForFunction(()=>[...document.querySelectorAll("#list-pinned > article")].every(n=>n.getAnimations().every(a=>a.playState!=="running")));
    // Scrolling to the drop point after pressing can move the source out from under the pointer before dragstart.
    await loc("#list-pinned").evaluate(n=>n.scrollIntoView({block:"center"}));
    const a=await from.boundingBox(), b=await to.boundingBox();
    check(a.y > b.y && a.width < await loc("#list-pinned").evaluate(n=>n.clientWidth*.7),"Pinned cards did not cross rows");
    await from.dragTo(to,{targetPosition:{x:12,y:12},scroll:"none"});
    await page.waitForFunction(id=>document.querySelector("#list-pinned article")?.dataset.id === id,pins[0].id);
    const reorderedIcon=from.locator(".session-type");await reorderedIcon.hover();await reorderedIcon.focus();
    check(await loc("#board-tooltip").isVisible() && await reorderedIcon.getAttribute("aria-describedby")==="board-tooltip","Reordering broke the pinned icon tooltip");
    await reorderedIcon.dispatchEvent("pointerdown",{pointerType:"touch"});await reorderedIcon.dispatchEvent("pointerup",{pointerType:"touch"});await reorderedIcon.press("Enter");
    check(await loc("#board-tooltip").isVisible() && (await ids())[0]===pins[0].id && !await loc("#detail").isVisible(),"Using the icon changed the pin order or opened the session");
    await page.emulateMedia({reducedMotion:null});
    const savedOrder=await ids(); await loc("#search").fill("Pilot");
    await click("[data-toggle=needs]");
    await until(async()=>{ const v=(await(await fetch("api/board")).json()).view; return v.query === "Pilot" && v.searchFolds.needs === false; },undefined,"The board view was not saved");
    await collect(); await page.reload({waitUntil:"domcontentloaded"});
    await loc("#list-pinned article").first().waitFor();
    check((await ids()).join() === savedOrder.join() && await loc("#search").inputValue() === "Pilot" &&
      await loc("[data-toggle=needs]").getAttribute("aria-expanded") === "false", "Saved pin order, query or folds changed");
    await loc("#search").fill(""); done("Cross-row pin drag, stored order and saved board view");
    await loc("#search").fill(records[5].title); await click(`${card(records[5].id)} .details-link`);
    const copy=loc("#detail .facts [data-cmd=copy-pr]"); await copy.waitFor();
    const actions=[]; let ok=true;
    await page.route("**/api/action",async route=>{
      actions.push(route.request().postDataJSON().action);
      await route.fulfill({status:ok?204:500,body:""});
    });
    await copy.focus(); await copy.press("Enter");
    await wait(()=>document.getElementById("toast").textContent.startsWith("Copied"));
    await shot("release-details"); ok=false; await copy.press("Space");
    await wait(()=>!document.getElementById("toast").hidden && /could not|failed|unable/i.test(document.getElementById("toast").textContent));
    check(actions.join() === "copy-pr,copy-pr" && await loc("#detail").isVisible(),"Copy navigated or closed Details");
    await page.unroute("**/api/action"); await close(); await loc("#search").fill("");
    done("Visible keyboard copy sends only the copy action and reports both test results");
    await searchChecks(page,out,records,report,{pinnedMatch:true});
    await page.emulateMedia({reducedMotion:"no-preference"});
    // Exercise ordinary travel first, then check the shortcut's separate ring.
    for (const row of [records[10],records[11]]) await post("pin",{id:row.id,pinned:false});
    await until(async ids => { const b = await (await fetch("api/board")).json(); return ids.every(id=>!(b.pinned || []).includes(id)); }, [records[10].id,records[11].id], "Unpinning did not save");
    await loc("#search").fill(records[10].title);
    await page.waitForFunction(id=>!document.querySelector(`#list-pinned [data-id="${id}"]`) && document.querySelector(`#groups article[data-id="${id}"]`),records[10].id);
    await page.waitForFunction(()=>[...document.querySelectorAll("article.card")].every(n=>n.getAnimations().every(a=>a.playState!=="running")));
    await page.evaluate(() => {
      const animate = Element.prototype.animate;
      window.pilotMoves = [];
      Element.prototype.animate = function(frames, options) {
        const effect = animate.call(this, frames, options);
        if (this.matches("article.card") && (frames[0].translate || frames[0].borderColor)) {
          window.pilotMoves.push({id:this.dataset.id,frames,group:this.parentElement.id,duration:effect.effect.getTiming().duration});
        }
        return effect;
      };
    });
    const change=await appendRequest(root,records[10],"movement");
    await paintedRequest(page,change);
    const checkGlide = async id => {
      await page.waitForFunction(id=>window.pilotMoves.some(m=>m.id===id && m.group==="list-needs" && m.frames[0].borderColor),id);
      const effects=await page.evaluate(id=>window.pilotMoves.filter(m=>m.id===id),id);
      const moves=effects.filter(m=>m.group==="list-needs" && m.frames[0].translate);
      const highlights=effects.filter(m=>m.group==="list-needs" && m.frames[0].borderColor);
      check(moves.length===1 && moves[0].frames[0].translate!=="0px 0px" && moves[0].duration===350 && moves[0].frames.some(f=>Number(f.scale)>1) &&
        highlights.length===1 && highlights[0].duration===320,"Expected one glide and one destination highlight in Needs you");
      return effects;
    };
    await checkGlide(change.id);
    const effectsCase = async (choice, reduce) => {
      await page.emulateMedia({reducedMotion: reduce ? "reduce" : "no-preference"});
      const want = choice === "full" ? "full" : choice === "reduced" || reduce ? "reduced" : "full";
      const note = reduce ? (choice === "windows" ? "Windows is set to reduce motion, so Match Windows uses Reduced." : "Control Tower uses your choice here, not the Windows setting.") :
        choice === "windows" ? "Matches your Windows preference." : "Windows settings stay unchanged.";
      await page.waitForFunction(([w, n]) => document.documentElement.dataset.effects === w &&
        document.getElementById("effects-note").textContent.includes(n), [want, note]);
    };
    const chooseEffects = async choice => {
      await click("#settings-button"); await section("Window and motion"); await loc("#visualEffects").selectOption(choice);
      await until(async c => (await (await fetch("api/board")).json()).preferences?.visualEffects === c, choice, `Visual effects ${choice} was not saved`);
      await close(); await loc("#settings").waitFor({state:"hidden"});
    };
    for (const choice of ["full","reduced","windows"]) {
      await chooseEffects(choice);
      for (const reduce of [false,true]) await effectsCase(choice, reduce);
    }
    done("Each Visual effects choice, with Windows reducing motion and not, sets the board's effects and the Windows note");
    await loc("#search").fill(records[11].title);
    await loc(`#groups ${card(records[11].id)}`).waitFor();
    const still=await appendRequest(root,records[11],"reduced");
    await paintedRequest(page,still);
    await page.waitForFunction(id=>window.pilotMoves.some(m=>m.id===id && m.frames[0].borderColor),still.id);
    await sleep(400);
    const reducedMoves=await page.evaluate(id=>window.pilotMoves.filter(m=>m.id===id),still.id);
    check(reducedMoves.every(m=>!m.frames[0].translate || m.frames[0].translate==="0px 0px") &&
      reducedMoves.filter(m=>m.frames[0].borderColor && m.group==="list-needs" && m.duration===320).length===1,"Reduced did not replace travel with one highlight");
    await page.emulateMedia({reducedMotion:"no-preference"});
    await loc("#search").fill(records[12].title);
    await loc(`#list-pinned ${card(records[12].id)}`).waitFor();
    const pinnedAsk=await appendRequest(root,records[12],"pinned");
    await page.waitForFunction(id=>document.querySelector(`#list-pinned .card[data-id="${id}"]`)?.dataset.mark==="needs",pinnedAsk.id,{timeout:7000});
    const pinnedMoves=await checkGlide(pinnedAsk.id);
    const rings=pinnedMoves.filter(m=>m.duration===2200);
    check(rings.length===1 && rings[0].group==="list-pinned" &&
      await loc(`#list-pinned ${card(records[12].id)}`).getAttribute("data-mark")==="needs" && await loc(`#list-needs ${card(records[12].id)}`).count()===1,
      "A pinned request lost its status card or its single ring in Pinned");
    await loc("#search").fill("");
    done("Pinned and unpinned sessions glide into Needs you and highlight once. Reduced only highlights. The shortcut stays in Pinned with a Needs you mark and one ring");
    const [cliPlain, cliAgency] = extra;
    check(extra.length === 2 && cliAgency && cliPlain, "The fixture has no Copilot CLI sessions");
    await click("#settings-button"); await section("Sessions"); await loc("#cliSessions").check();
    await until(async n => { const b = await (await fetch("api/board")).json(); return b.preferences?.cliSessions === true && b.cards.length === n; }, records.length + 2, "Copilot CLI sessions did not appear");
    await close(); await loc("#settings").waitFor({state:"hidden"});
    check(await identity(page, records, extra), "Turning on Copilot CLI sessions showed an unexpected session");
    await loc(`${card(cliAgency.id)} [data-part=agency-tag]`).waitFor();
    check(await loc(`${card(cliPlain.id)} [data-part=cli-tag]`).count() === 1 && await loc(`${card(cliAgency.id)} [data-part=cli-tag]`).count() === 1 &&
      await loc(`${card(cliPlain.id)} [data-part=agency-tag]`).count() === 0 && await loc("[data-part=cli-tag]").count() === 2, "CLI or Agency tags are on the wrong cards");
    await loc("#search").fill(cliPlain.title); await click(`${card(cliPlain.id)} .details-link`);
    await loc("#detail .facts").waitFor();
    const cliFacts = await loc("#detail .facts").innerText();
    check(cliFacts.includes("Copilot CLI") && cliFacts.includes("Preview: not fully tested.") && !cliFacts.includes("Agency") &&
      cliFacts.includes("Opening a Copilot CLI session from Control Tower is not built yet.") &&
      await loc("#detail-content [data-cmd=open-session]").count() === 0, "CLI Details does not explain that opening is not built");
    await close(); await loc("#detail").waitFor({state:"hidden"});
    await cdp.send("Emulation.setDeviceMetricsOverride",{width:450,height:600,deviceScaleFactor:1,mobile:false});
    await page.waitForFunction(()=>innerWidth===450);
    await loc("#search").fill(cliAgency.title); await loc(card(cliAgency.id)).waitFor();
    const narrow = await page.evaluate(id => { const c = document.querySelector(`article.card[data-id="${id}"]`), title = c.querySelector("h3").getBoundingClientRect(), tag = c.querySelector("[data-part=cli-tag]").getBoundingClientRect();
      return tag.top >= title.bottom - 1 && tag.right <= c.getBoundingClientRect().right; }, cliAgency.id);
    check(narrow, "On a narrow card the CLI tags do not sit under the title");
    await cdp.send("Emulation.clearDeviceMetricsOverride");
    await click(`${card(cliAgency.id)} .details-link`); await loc("#detail .facts").waitFor();
    const agencyFacts = await loc("#detail .facts").innerText();
    check(agencyFacts.includes("Copilot CLI · Agency") && agencyFacts.includes("Agency means the session log shows paths in an Agency folder."), "CLI Details does not explain the Agency tag");
    await close(); await loc("#detail").waitFor({state:"hidden"}); await loc("#search").fill("");
    await click("#settings-button"); await section("Sessions"); await loc("#appSessions").uncheck();
    await until(async ids => { const b = await (await fetch("api/board")).json(); return b.preferences?.appSessions === false && b.cards.length === ids.length && b.cards.every(c => ids.includes(c.id)); },
      extra.map(r => r.id), "Turning off Copilot app sessions did not leave only the CLI sessions");
    await loc("#cliSessions").uncheck();
    await until(async () => document.querySelector("#placeholder").textContent === "Copilot app sessions are turned off. Turn them on in Settings > Sessions." && !document.querySelector("article.card"),
      null, "With both session switches off, the empty board does not say the Copilot app sessions are turned off");
    await loc("#appSessions").check();
    await until(async n => { const b = await (await fetch("api/board")).json(); return b.preferences?.appSessions === true && b.preferences?.cliSessions === false && b.cards.length === n; }, records.length, "The session switches did not restore the board");
    await close(); await loc("#settings").waitFor({state:"hidden"});
    // Notifications recorded while the CLI switch was on stay visible, so CLI titles may remain there; the card count above keeps CLI cards out.
    check(await identity(page, records, extra), "Restoring the session switches left an unexpected session");
    done("The Copilot CLI switch adds two tagged sessions that only open Details, and the Copilot app switch removes the rest");
  } finally {
    await collect(); await cdp.send("Profiler.stopPreciseCoverage"); await cdp.detach();
    report.rendererLines={covered:covered.size,total:executable.size,percent:executable.size?100*covered.size/executable.size:0,
      notCovered:[...executable].filter(n=>!covered.has(n))};
  }
}

async function interactions(page, root, out, records, report, save) {
  const loc = selector => page.locator(selector);
  const click = selector => loc(selector).click();
  const wait = selector => loc(selector).first().waitFor({ state: "visible" });
  const close = async dialog => {
    await click(dialog === "#settings" ? "#settings [data-close-settings]:visible" : `${dialog} [data-cmd=close]`);
    await loc(dialog).waitFor({ state: "hidden" });
  };
  const reset = async () => {
    if (await loc("#palette").isVisible()) { await page.keyboard.press("Escape"); await loc("#palette").waitFor({ state: "hidden" }); }
    for (const id of ["#detail", "#activity", "#settings"]) if (await loc(id).isVisible()) await close(id);
    await loc("#search").fill("");
    while (await loc("#filter-chips button").count()) await loc("#filter-chips button").first().click();
    await click("[data-filter=all]");
    await loc("#workspace").evaluate(el => { el.scrollTop = 0; });
  };
  const test = async (label, fn) => {
    try { await reset(); await fn(); report.checks.push({ label, ok: true }); }
    catch (e) {
      report.checks.push({ label, ok:false, error:e instanceof PilotCheck ? e.message : e.name,
        line:e.stack?.match(/board\.mjs:(\d+):\d+/)?.[1], control:e.message.match(/waiting for locator\(([^\n]{1,140})\)/)?.[1],
        visible:await page.evaluate(()=>document.visibilityState) });
    }
    await save();
  };
  const first = records[0], merged = records[5], open = records[9], sample = records[12];
  const detail = id => `${card(id)} .details-link`;
  report.connectionAfterTheme = [];
  await test("Three requests, imported history not urgent", async () => {
    const ids = await loc("#list-needs .card").evaluateAll(nodes => nodes.map(n => n.dataset.id));
    check(ids.join() === records.slice(0, 3).map(r => r.id).join(), "Needs you did not contain exactly the expected three requests in order");
    await loc("#search").fill(records[4].title);
    check(await loc(`${card(records[4].id)}:not([data-lane=needs])`).isVisible(), "Imported reply appears urgent or is missing");
  });
  await test("Three rendered themes, persisted appearance", async () => {
    const styles = new Set();
    for (const value of ["light", "dark", "breeze"]) {
      await click("#settings-button");
      await click("[data-category=appearance]"); await click(`[data-theme-choice=${value}]`);
      await page.waitForFunction(t => document.documentElement.dataset.theme === t && !document.querySelector(`[data-theme-choice=${t}]`).disabled, value);
      await close("#settings");
      report.connectionAfterTheme.push(await loc("#updates-label").innerText());
      const colors = await page.evaluate(() => ["body", ".topbar", ".card", "#workspace"].map(sel => {
        const s = getComputedStyle(document.querySelector(sel)); return [s.backgroundColor, s.color, s.borderColor];
      }));
      styles.add(JSON.stringify(colors));
      report.themes[value] = colors;
      const panel = await page.evaluate(() => {
        const w = getComputedStyle(document.querySelector("#workspace")), t = getComputedStyle(document.querySelector(".topbar"));
        return { radius: parseFloat(w.borderTopLeftRadius), inset: parseFloat(w.marginLeft), barBorder: parseFloat(t.borderBottomWidth), barBackground: t.backgroundColor, frame: getComputedStyle(document.body).backgroundColor, panel: w.backgroundImage };
      });
      report.panels = { ...report.panels, [value]: panel };
      check(panel.radius > 0 && panel.inset > 0, `The board is not a rounded panel inset from the frame in the ${value} theme`);
      check(panel.barBorder === 0 && panel.barBackground === "rgba(0, 0, 0, 0)", `The title bar is not part of the window frame in the ${value} theme`);
      check(panel.panel !== "none", `The board panel lost its background in the ${value} theme`);
      await capture(page, records, out, `board-${value}.png`);
    }
    check(styles.size === 3, "Resolved theme colors are not distinct");
    await page.reload({ waitUntil: "domcontentloaded" });
    await wait("html[data-theme=breeze] #list-needs .card");
  });
  await test("Board connection survives theme changes", () => {
    check(report.connectionAfterTheme.length === 3 && report.connectionAfterTheme.every(label => label === report.updatesAtStart),
      "The board showed a disconnected state after a local theme change");
  });
  await test("Search expands folded groups and restores them", async () => {
    const group = await loc("[data-toggle=archive]").getAttribute("aria-expanded");
    check(group === "false", "Expected archive group to start folded");
    await page.keyboard.press("Control+f");
    await page.waitForFunction(() => document.activeElement?.id === "search");
    await loc("#search").fill(records[3].title);
    await wait(card(records[3].id));
    check(await loc("#groups .card:visible").count() === 1, "Search did not isolate the sample");
    await loc("#search").fill("");
    check(await loc("[data-toggle=archive]").getAttribute("aria-expanded") === group, "Search changed the folded layout");
  });
  await test("Go to a session opens details, from the keyboard and the header", async () => {
    await page.keyboard.press("Control+k");
    await wait("#palette[open] #palette-input");
    check(await page.evaluate(() => document.activeElement?.id === "palette-input"), "Go to a session did not focus its input");
    await loc("#palette-input").fill(sample.title);
    await wait(`.palette-item[data-palette-id="${sample.id}"]`);
    check(await loc(".palette-item").count() === 1, "Go to a session did not isolate the sample");
    await capture(page, records, out, "go-to-session.png");
    await page.keyboard.press("Enter");
    await wait(`#detail[open] #detail-content[data-id="${sample.id}"]`);
    check(!await loc("#palette").isVisible(), "Go to a session stayed open after choosing");
    await close("#detail");
    await click(".header-action[data-cmd=palette]");
    await wait("#palette[open] #palette-input");
    check(!await loc("#settings").isVisible(), "Settings stayed open behind Go to a session");
    await page.keyboard.press("Escape");
    await loc("#palette").waitFor({ state: "hidden" });
    check(await page.evaluate(() => document.activeElement?.matches(".header-action[data-cmd=palette]")), "Closing Go to a session did not return focus to its header button");
  });
  await test("Project, status and With PR combine, including merged PR", async () => {
    await selectLocationAndPr(page, merged);
    await loc("#search").fill("Pilot");
    await wait(card(merged.id));
    check(await loc(card(open.id)).isVisible() && await loc(".card:visible").count() === 2, "Expected both synthetic PRs");
    const lane = await loc(card(merged.id)).getAttribute("data-lane");
    await click(`[data-filter="${lane}"]`);
    check((await loc(".card:visible").evaluateAll(ns => ns.map(n => n.dataset.lane))).every(v => v === lane), "Status filter leaked cards");
    check(await loc(card(merged.id)).isVisible(), "Merged PR was lost after combining filters");
    await click("#activity-button"); await close("#activity");
    check(await loc(`[data-filter="${lane}"]`).getAttribute("aria-pressed") === "true" &&
      await loc("#with-pr").isChecked() && await page.getByRole("button",{name:`Remove Location: ${merged.project} filter`}).count() === 1, "Notifications changed board filters");
  });
  await test("Both placements match search and share one pin control and session", async () => {
    for (const [row, mark] of [[first, "needs"], [sample, null]]) {
      await loc("#search").fill(row.title);
      await click(`${card(row.id)} [data-cmd=pin]`);
      await wait(`#list-pinned ${card(row.id)} [data-cmd=pin][aria-pressed=true]`);
      check(await loc(`${card(row.id)} .session-title mark`).count() === 2 && await loc(`${card(row.id)} .pin-button`).count() === 1, "Search did not highlight both placements with only one pin button");
      check(await loc(`#list-pinned ${card(row.id)}`).getAttribute("data-mark") === mark, "Pinned card has the wrong mark");
      await click(`${card(row.id)} [data-cmd=pin]`);
      await wait(`${card(row.id)} [data-cmd=pin][aria-pressed=false]`);
    }
  });
  await test("Read event stays in the Inbox and details", async () => {
    await click("#activity-button");
    const event = loc(`#events .event[data-id="${first.id}"]`).filter({ hasText: "Pilot request 000:" }).first();
    await event.locator("[data-cmd=read]").click();
    await event.locator(".read-state").waitFor();
    await close("#activity"); await click("#activity-button");
    await event.locator(".read-state").waitFor();
    await capture(page, records, out, "inbox.png");
    await event.locator(".details-link").click();
    await wait("#detail[open] .history:not([open])");
    await click("#detail .history summary");
    check((await loc("#detail .history").innerText()).includes("Pilot request 000:"), "Read event was absent from detail history");
    await capture(page, records, out, "details.png");
  });
  await test("Cost, snooze, dismiss and restore", async () => {
    await loc("#search").fill(sample.title); await click(detail(sample.id));
    check(await loc("#detail details.cost").getAttribute("open") === null && (await loc("#detail .cost summary").innerText()).includes("Not recorded"), "Missing cost did not have an explicit label");
    await click("#detail .cost summary"); await wait("#detail .cost[open] .coverage");
    for (const action of ["snooze", "dismiss"]) {
      await click(`#detail [data-cmd=${action}]`);
      await wait("#detail [data-cmd=restore]");
      await close("#detail");
      await wait(`#list-${action === "snooze" ? "snoozed" : "dismissed"} ${card(sample.id)}`);
      await click(`${card(sample.id)} [data-cmd=restore]`);
      await wait(`${card(sample.id)}:not(#list-dismissed *, #list-snoozed *)`);
      if (action === "snooze") await click(detail(sample.id));
    }
  });
  await test("Cost and model on cards", async () => {
    const [priced, unpriced, partial] = [records[0], records[1], records[6]];
    const usd = await page.evaluate(values => values.map(v => new Intl.NumberFormat(undefined, { style: "currency", currency: "USD" }).format(v)), [12.9, 12, 0.9, 0.42]);
    const parts = id => [loc(`${card(id)} .card-status .cost-chip`), loc(`${card(id)} .card-foot .card-model`)];
    await loc("#search").fill(priced.title); await wait(card(priced.id));
    let [chip, model] = parts(priced.id);
    check(await chip.isVisible() && await chip.textContent() === `Cost so far ${usd[0]}`, "The priced card did not show its cost");
    const tip = await chip.getAttribute("title");
    check([`Total: ${usd[0]}`, "Tokens: ", `pilot-model-a: ${usd[1]}`, `pilot-model-b: ${usd[2]}`, "100 AI credits equal $1."].every(line => tip.includes(line)), "The cost tooltip lacked its total, tokens, models or help");
    check(await model.isVisible() && await model.textContent() === "Model pilot-model-a · Maximum" && (await model.getAttribute("title")).includes("Reasoning effort: Maximum") &&
      (await model.boundingBox()).width > 40, "The card did not show its selected model and reasoning effort");
    await loc("#search").fill(partial.title); await wait(card(partial.id));
    [chip, model] = parts(partial.id);
    check(await chip.textContent() === `Cost so far At least ${usd[3]}` && (await chip.getAttribute("title")).includes("1 of 2 model calls have a recorded charge."), "A partly priced card did not say its cost is incomplete");
    check(await model.isVisible() && await model.textContent() === "Model pilot-model-b", "The card did not show its last response model");
    await click(detail(partial.id)); await click("#detail .cost summary");
    check(await loc("#detail .model-line strong").innerText() === `At least ${usd[3]}`, "Details did not emphasize the incomplete model charge");
    await close("#detail");
    for (const row of [unpriced, sample]) {
      await loc("#search").fill(row.title); await wait(card(row.id));
      check(await loc(`${card(row.id)} .cost-chip`).count() === 0, "A card without a recorded charge showed a cost");
    }
    await loc("#search").fill(open.title); await wait(card(open.id));
    const foot = await loc(`${card(open.id)} .card-foot`).evaluate(f => {
      const cut = n => n ? n.scrollWidth > n.clientWidth + 1 : null, box = f.getBoundingClientRect(), more = f.querySelector(".details-link").getBoundingClientRect();
      const model = f.querySelector(".card-model").getBoundingClientRect(), badge = f.querySelector(".pr-link, .pr-text").getBoundingClientRect();
      return { wrapped: model.top >= badge.bottom-1 && Math.abs(model.top-more.top)<5 && Math.abs(more.right-box.right)<2, projectCut: cut(f.querySelector(".project-name")),
        spills: cut(f) || more.right > box.right + 1, pr: Boolean(f.querySelector(".pr-link, .pr-text")), title: f.querySelector(".card-model").title };
    });
    check(foot.wrapped && foot.pr, "The crowded footer did not keep the model and Details together below the pull request");
    check(!foot.projectCut && !foot.spills && foot.title.includes("pilot-model-with-a-deliberately-long-name-that-cannot-fit"), "On a crowded card the project name was cut, the foot spilled out, or the model tooltip lost the full name");
  });
  await test("Trusted click to rendered feedback", async () => {
    report.clickMs = [];
    for (let i = 0; i < 5; i++) for (const [target, dialog] of [["#activity-button", "#activity"], [detail(first.id), "#detail"]]) {
      report.clickMs.push(await clickSample(page, target, dialog)); await close(dialog);
    }
    check(Math.max(...report.clickMs) <= 100, "At least one click took over 100 ms");
  });
  await test("Fresh burst of five requests, no duplicates", async () => {
    const rows = records.slice(30, 35);
    const arrivals = await Promise.all(rows.map((r, i) => appendRequest(root, r, `burst-${i}`)));
    report.freshMs = await Promise.all(arrivals.map(item => paintedRequest(page, item)));
    for (const row of rows) check(await loc(needs(row.id)).count() === 1, "Missing or duplicate request card");
    check(Math.max(...report.freshMs) <= 3000, "A fresh request took over 3 seconds");
  });
  await test("Real-window scrolling, without and with live updates", async () => {
    report.scrolling = [];
    report.displayIntervalsMs = await page.evaluate(() => new Promise(resolve => {
      const sample = []; let prev;
      function frame(t) {
        if (prev != null) sample.push(t - prev);
        prev = t;
        if (sample.length < 60) requestAnimationFrame(frame); else resolve(sample);
      }
      requestAnimationFrame(frame);
    }));
    for (let i = 0; i < 3; i++) for (const live of [false, true]) {
      const idx = 40 + i;
      const sample = await scrollSample(page, live ? async () => {
        await sleep(200);
        const item = await appendRequest(root, records[idx], `scroll-${i}`);
        const ms = await paintedRequest(page, item);
        return { ms };
      } : undefined);
      report.scrolling.push({ live, ...sample });
    }
    report.stationaryP95Ms = p95(report.displayIntervalsMs);
    for (const sample of report.scrolling) {
      sample.p95MinusStationaryMs = sample.p95Ms - report.stationaryP95Ms;
    }
    const gates = report.scrollGates = {
      requestWithin3s: report.scrolling.every(s => !s.live || s.update.ms <= 3000),
      frameP95Within20ms: report.scrolling.every(s => s.p95Ms <= 20),
      noRepeatedGapOver50ms: [false, true].every(live => report.scrolling.filter(s => s.live === live && s.over50ms > 0).length < 2),
    };
    check(Object.values(gates).every(Boolean), "One or more scrolling limits were missed; see scrollGates");
  });
  await test("Windows desktop alerts are delivered by the main process only", async () => {
    check(await page.evaluate(() => Notification.permission) !== "granted", "The board page can duplicate a native alert");
  });
  await reset();
  await page.evaluate(() => {
    window.__pilotHiddenMutations = 0;
    window.__pilotNotices = [];
    class PilotNotice {
      static permission = "granted";
      static async requestPermission() { return "granted"; }
      constructor(title, options) { window.__pilotNotices.push({ title, body: options?.body }); }
    }
    Object.defineProperty(window, "Notification", { configurable: true, value: PilotNotice });
    if (window.Notification !== PilotNotice) throw new Error("Cannot replace native notifications for this test");
    new MutationObserver(batch => { if (document.hidden) window.__pilotHiddenMutations += batch.length; })
      .observe(document.querySelector("#groups"), { subtree: true, childList: true, characterData: true, attributes: true });
  });
  await click("#settings-button"); await click("[data-category=alerts-page]"); await loc("#alerts").check();
  // waitForFunction treats the promise of an async test as true at once, so poll the saved setting from here.
  const saved = async () => await page.evaluate(async () => (await (await fetch("api/board")).json()).notificationsEnabled) === true;
  for (const start = Date.now(); !await saved(); await sleep(100)) check(Date.now() - start < 4500, "The alerts setting was not saved");
  await close("#settings");
}

async function run(mode, root, out) {
  const report = { ok: false, mode, checks: [], themes: {}, skipped: ["external destinations, clipboard contents other than the Board updates copy check, sign-in and native notification delivery"] };
  const file = ["hidden","restored","exit"].includes(mode) ? mode : "renderer";
  const save = () => writeFile(join(out, `${file}.json`), JSON.stringify(report, null, 2) + "\n");
  let browser, pilotPage, verifyForClose, stage = "profile";
  try {
    const { records, cli: extra = [] } = await pilotFixture(root);
    const { chromium } = await import("playwright-core");
    stage = "renderer connection";
    browser = await chromium.connectOverCDP(await endpoint(), { timeout: 10000, noDefaults: true, artifactsDir: join(root, "temp") });
    const page = boardPage(browser);
    pilotPage = page;
    const errors = [];
    page.on("pageerror", e => errors.push(e.name));
    page.setDefaultTimeout(mode === "release" ? 10000 : 4500);
    stage = "fixture readiness";
    if (["interact", "verify", "search", "release"].includes(mode)) {
      // The fixture lists one session twice in Copilot's records, so the connected board reports that warning rather than Live.
      await page.waitForFunction(n => document.querySelector("[data-filter=all] b")?.textContent === String(n) &&
        document.querySelector("#updates-label")?.textContent === "Check updates" && document.querySelector("#updates-intro")?.textContent === "Some Copilot app session records are ambiguous.",
        records.length, { timeout: 15000, polling: 100 });
      report.updatesAtStart = await page.locator("#updates-label").textContent();
    }
    // The exit stage follows the release checks in the same app, whose Inbox keeps the fixture's CLI notifications.
    check(await identity(page, records, mode === "exit" ? extra : []), "Board did not match all synthetic titles and IDs");
    verifyForClose = () => identity(page, records, ["release", "exit"].includes(mode) ? extra : []);
    report.checks.push({ label: `${records.length} unique known sessions and no unknown activity IDs`, ok: true });
    if (mode === "verify") {
      stage = "board verification";
      check(process.env.PILOT_FAIL_CHECK !== "1", "Intentional verification failure");
      const session = await page.context().newCDPSession(page);
      try {
        await compactHeaderChecks(page, session, report);
        // Match the blank window's requested outer size for the idle comparison.
        try {
          const { windowId } = await session.send("Browser.getWindowForTarget");
          await session.send("Browser.setWindowBounds", { windowId, bounds: { width: 1280, height: 840 } });
          report.matchedSizeRequested = true;
        } catch { report.matchedSizeRequested = false; }
      } catch (error) {
        try { await session.detach(); }
        catch (detachError) { (report.headerCleanupErrors ??= []).push(`Could not detach the header checks: ${detachError.name}`); }
        throw error;
      }
      await session.detach();
    }
    report.window = await page.evaluate(() => ({ width: innerWidth, height: innerHeight, outerWidth, outerHeight,
      runtime: navigator.userAgent.match(/Electron\/[\d.]+/)?.[0], pixelsPerCssPixel: devicePixelRatio,
      visible: document.visibilityState, title: document.title, rendererHasNode: typeof process !== "undefined" || typeof require !== "undefined" }));
    check(report.window.visible === (mode === "hidden" ? "hidden" : "visible") && !report.window.rendererHasNode, "Unexpected renderer visibility or Node globals");
    if (mode === "interact") await interactions(page, root, out, records, report, save);
    if (mode === "search") { stage = "search interactions"; await searchChecks(page, out, records, report); }
    if (mode === "release") { stage = "release interactions"; await releaseChecks(page, root, out, records, report, extra); }
    if (mode === "hidden") {
      const change = await appendRequest(root, records[50], "minimized");
      await sleep(3500);
      const state = await page.evaluate(async ({ id, question }) => {
        const data = await (await fetch("api/board")).json();
        return { updatesInBoard: data.cards.find(c => c.id === id)?.question?.text === question,
          drawingMutations: window.__pilotHiddenMutations, inNeedsDom: !!document.querySelector(`#list-needs .card[data-id="${id}"]`),
          mockedNoticeCount: window.__pilotNotices?.length, privateNotice: window.__pilotNotices?.every(n =>
            n.title === "A session needs you" && n.body === "Open Control Tower to review the request.") };
      }, change);
      report.hidden = state;
      check(state.updatesInBoard && !state.inNeedsDom && state.drawingMutations === 0, "Hidden board missed input or changed the cards");
      check(state.mockedNoticeCount === 0, "The renderer duplicated a native alert");
    } else if (mode === "restored") {
      const el = page.locator(`${needs(records[50].id)} .excerpt`);
      await el.waitFor();
      check(await el.innerText() === "Pilot live request minimized?", "Restored board did not catch up");
    }
    report.checks.push({ label: "No uncaught renderer exceptions after connection", ok: errors.length === 0, count: errors.length });
    report.ok = report.checks.every(c => c.ok);
  } catch (e) {
    report.error = `${stage}: ${e instanceof PilotCheck ? e.message : e.name}`;
    if (["search","release"].includes(mode) && pilotPage) {
      report.checkLine = e.stack?.match(/(?:releaseChecks|searchChecks|changedScreens|updateStates|scrollChecks) .*?(?:board|changes|updates|scroll)\.mjs:(\d+)/)?.[1];
      if (e.name === "TimeoutError") report.actionability = e.message.split("Call log:").at(-1).replace(/https?:\/\/\S+/g,"[address]").slice(-1700);
      report.diagnostics = await pilotPage.evaluate(() => ({
        visible: document.visibilityState, count: Number(document.querySelector("[data-filter=all] b")?.textContent),
        live: document.getElementById("updates-label")?.textContent === "Live", focused: document.activeElement?.id,
        updates: document.getElementById("connection")?.getAttribute("aria-label"), updatesIntro: document.getElementById("updates-intro")?.textContent,
        search: document.getElementById("search")?.value,
      })).catch(() => null);
      report.rendererErrors = (await pilotPage.pageErrors()).map(error => [error.name, error.stack?.match(/app\.js:(\d+):(\d+)/)?.slice(1)]);
    }
  } finally {
    const failed = report.checks.find(c => !c.ok);
    if (failed) report.error = failed.error ? `${failed.label}: ${failed.error}` : `Failed check: ${failed.label}`;
    // Successful release, interact and hidden checks still need the window for the next stage.
    if (verifyForClose && (report.error || ["verify", "search", "restored", "exit"].includes(mode))) {
      let action = "verify board identities before changing quit-on-close";
      try {
        check(await verifyForClose(), "Quit-on-close not changed: board identities do not match the fixture");
        action = "select normal exit for the isolated pilot";
        const saved = await pilotPage.evaluate(async () => (await fetch("api/preferences", { method: "POST",
          headers: { "Content-Type": "application/json", "X-Monitor-Request": "1" }, body: JSON.stringify({ quitOnClose: true }) })).json());
        check(saved.preferences?.quitOnClose === true, `Could not ${action}`);
        report.quitOnClose = true;
      } catch (error) {
        report.ok = false;
        report.closeError = error instanceof PilotCheck ? error.message : `Could not ${action}: ${error.name}`;
        report.error ??= report.closeError;
      }
    }
    await browser?.close();
    await save();
  }
  if (report.error) process.exitCode = 1;
}

if (import.meta.main) {
  if (!["verify", "interact", "search", "hidden", "restored", "release", "exit"].includes(process.argv[2])) throw new Error("Unknown pilot check");
  await run(process.argv[2], resolve(process.argv[3]), resolve(process.argv[4]));
}
