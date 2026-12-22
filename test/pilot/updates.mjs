import { readFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { feedbackText, stillWaitingText, timingText } from "../../board/board-updates.js";

// The approved mock holds the exact words for every state; the pilot compares the real window with it.
async function mockCatalogue() {
  const html = await readFile(new URL("../../docs/ux/assets/board-updates-0.1.6.html", import.meta.url), "utf8");
  const start = html.indexOf("const common="), end = html.indexOf("function baseData(");
  if (start < 0 || end <= start) throw new Error("The board updates mock no longer holds its state catalogue");
  return new Function("$", `${html.slice(start, end)}
    for (const key of commandExamples) Object.assign(cases[key], commandDetails(key));
    return {common,cases,warningImpacts}`)(id => id === "version" ? {selectedIndex:1} : {value:process.platform === "darwin" ? "macOS" : "Windows"});
}

// The mock's times are fixed examples, so only the wording around them can match.
const plain = s => String(s ?? "").replace(/\d{1,2}:\d{2}(?::\d{2})?\s?(?:AM|PM)?/gi, "T").replace(/ \(examples?\)/g, "").replace("Example time now", "Time now").replace(/\s+/g, " ").trim();

// Differences from the mock that the approved design asks for: the mock's notes to the builder and its example wording are not app copy.
const allowed = {
  starting: ["stext"], firstfail: ["stext", "recovery", "impact"], invalid: ["recovery"], cliOnly: ["stext"], unknownPull: ["ptext"],
};
const restartCases = new Set(["cli", "unsupported", "untrusted"]);
const neutral = new Set(["Reading", "Waiting", "Checking", "Not connected", "Last known"]);
const pullWarn = new Set(["Unknown", "Unavailable", "Partly checked", "Not confirmed", "Not checked", "Expired", "Incomplete"]);
const sizes = [[981, 660], [450, 660], [981, 420]];
const unsafe = /(?:[A-Z]:\\|\/Users\/|https?:\/\/|[\w.-]+@[\w.-]+\.[a-z]{2,}|\.copilot|token|ghp_|gho_)/i;

export async function updateStates({ page, cdp, base, pulls, refresh, update, check, report, shot, rawShot }) {
  const { common, cases, warningImpacts } = await mockCatalogue();
  // The earlier checks empty the Ready list, so the confirmed and unconfirmed pulls come from the injected board's original list.
  const loc = s => page.locator(s), saved = structuredClone(base), ready = structuredClone(pulls.find(p => p.status === "ready")), unconfirmed = structuredClone(pulls.find(p => p.status === "unconfirmed"));
  const results = report.updateStates = { states: [], cells: [], keyboard: [], reduced: [], touch: null, outcomes: [], copy: [], screenshots: [], differences: [] }, errorsAtStart = (await page.pageErrors()).length;
  const okStatus = (at = Date.now()) => ({ outcome: "ok", checkedAt: at, expiresAt: at + 3600000, lifetime: 300000, pending: false, hosts: [{ name: "example.invalid", attemptAt: at, successAt: at, failure: "", cause: "" }] });
  const okSession = (at = Date.now()) => ({ attemptAt: at, successAt: at, failure: "" });
  const pristine = () => {
    const now = Date.now(), generatedAt = base.generatedAt;
    for (const key of Object.keys(base)) if (!(key in saved)) delete base[key];
    // The board ignores a board older than the one it shows, so the counter keeps rising across resets.
    Object.assign(base, structuredClone(saved), { generatedAt, loading: false, activityError: "", desktopDbStatus: "ok", desktopDbDuplicates: 0, desktopDbReason: "",
      readyPulls: { items: [structuredClone(ready)], notices: [] }, pullStatus: okStatus(now), sessionRead: okSession(now) });
    return now;
  };
  const failedSession = now => ({ attemptAt: now, successAt: now - 360000, failure: "read" });
  const outcome = (name, now, extra = {}) => ({ ...okStatus(now), outcome: name, checkedAt: 0, expiresAt: 0, hosts: [], ...extra });
  // Each state is built from the same healthy board; the board-level states run last because they change the connection.
  const states = {
    healthy: () => {},
    checking: () => { base.pullStatus.pending = true; },
    starting: () => { base.loading = true; base.readyPulls = { items: [], notices: [] }; },
    empty: () => { Object.assign(base, { cards: [], pinned: [], inbox: { ...base.inbox, items: [] }, readyPulls: { items: [], notices: [] } }); },
    cliOnly: () => { base.desktopDbStatus = "missing"; },
    partial: now => { base.pullStatus = { ...okStatus(now), outcome: "partial", hosts: [{ name: "github.com", attemptAt: now, successAt: now, failure: "", cause: "" }, { name: "example.ghe.com", attemptAt: now, successAt: now - 360000, failure: "read", cause: "" }] }; },
    account: now => { base.pullStatus = outcome("account", now); },
    discovery: now => { base.pullStatus = outcome("discovery", now, { checkedAt: now - 420000, discovery: { cause: "" } }); },
    cli: now => { base.pullStatus = outcome("cli", now); },
    start: now => { base.pullStatus = outcome("failed", now, {hosts:[{name:"github.com", failure:"list", cause:"start", successAt:0}]}); },
    mixed: now => { states.start(now); base.pullStatus.hosts.push({name:"example.ghe.com", failure:"account", cause:"auth", successAt:now-360000}); },
    session: now => { base.sessionRead = failedSession(now); },
    database: () => { Object.assign(base, { desktopDbStatus: "unavailable", desktopDbReason: "The session database could not be opened." }); },
    duplicates: () => { base.desktopDbDuplicates = 2; },
    stale: now => { Object.assign(base.pullStatus, { checkedAt: now - 420000, expiresAt: now - 1 }); },
    unknownPull: () => { base.readyPulls.items.push(structuredClone(unconfirmed)); },
    unsupported: now => { base.pullStatus = outcome("unsupported", now); },
    untrusted: now => { base.pullStatus = outcome("untrusted", now); },
    both: now => { base.sessionRead = failedSession(now); base.pullStatus = outcome("discovery", now, { checkedAt: now - 360000, discovery: { cause: "" } }); },
  };
  const frames = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const closeAll = async () => { for (let i = 0; i < 2 && await page.evaluate(() => document.querySelector("#updates-panel:popover-open, #updates-tip:popover-open") !== null); i++) await page.keyboard.press("Escape"); };
  const enter = async key => {
    await closeAll(); const now = pristine(); states[key](now);
    // The board ignores a loading board once a loaded one is shown, so the first-read state needs a fresh page, as at a real start.
    if (key === "starting") { await page.reload({ waitUntil: "domcontentloaded" }); await page.waitForFunction(() => !!window.pilotStream); }
    await update();
    check((await page.pageErrors()).length === errorsAtStart, `Board updates state ${key} raised a page error: ${(await page.pageErrors()).map(e => e.message).slice(errorsAtStart).join("; ")}`);
    await page.waitForFunction(() => !!document.querySelector("#updates-label").textContent);
  };
  const reconnect = async () => { await closeAll(); pristine(); await update(); await page.evaluate(() => window.pilotStream.onerror()); await frames(); };
  const invalid = async () => {
    await closeAll(); pristine(); await update();
    await page.evaluate(() => window.pilotStream.dispatchEvent(new MessageEvent("board", { data: "not json" }))); await frames();
  };
  const firstFail = async () => { await closeAll(); pristine(); refresh.boardStatus = 500; await page.reload({ waitUntil: "domcontentloaded" }); await page.waitForFunction(() => !!window.pilotStream); await page.waitForFunction(() => document.querySelector("#updates-label").textContent === "Updates failed"); };
  const recover = async () => { refresh.boardStatus = 200; pristine(); await update(); await page.waitForFunction(() => document.querySelector("#updates-label").textContent === "Live"); };

  const read = () => page.evaluate(() => {
    const $ = id => document.getElementById(id), t = id => $(id).textContent, shown = id => !$(id).hidden;
    const button = $("connection"), badge = id => ({ text: t(id), tone: [...$(id).classList].find(c => c !== "updates-badge") || "" });
    return { label: t("updates-label"), aria: button.getAttribute("aria-label"), severity: button.dataset.severity, dot: $("updates-dot").className, dotText: t("updates-dot"),
      tiphead: t("updates-tiphead"), tipsession: t("updates-tipsession"), tippull: t("updates-tippull"), tipaction: t("updates-tipaction"),
      intro: t("updates-intro"), condition: shown("updates-condition"), conditionTitle: t("updates-condition-title"), impact: shown("updates-condition") ? t("updates-condition-impact") : "",
      sbadge: badge("updates-sessionbadge"), stext: t("updates-sessiontext"), stime: t("updates-sessiontime"),
      pbadge: badge("updates-pullbadge"), ptext: t("updates-pulltext"), ptime: t("updates-pulltime"),
      problem: shown("updates-problem"), reason: t("updates-reason"), recovery: t("updates-recovery"), db: shown("updates-db"), dbReason: t("updates-db-reason"),
      retry: shown("updates-retry"), retryDisabled: $("updates-retry").disabled, retryText: t("updates-retry"), copy: shown("updates-copy"), safety: t("updates-safety"),
      timing: [...$("updates-timing").querySelectorAll("p")].map(p => p.textContent) };
  });
  const compare = async (key, got, where = "") => {
    const m = { ...common, ...cases[key] }, severity = ["Updates failed", "Reconnecting"].includes(m.label) ? "error" : m.label === "Check updates" ? "warning" : "normal";
    const expected = { label: m.label, intro: m.intro, sbadge: m.sbadge, stext: m.stext, stime: m.stime, pbadge: m.pbadge, ptext: m.ptext, ptime: m.ptime,
      reason: m.reason || "", recovery: m.recovery || "", impact: warningImpacts[key] || "" };
    const actual = { ...got, sbadge: got.sbadge.text, pbadge: got.pbadge.text, reason: got.problem ? got.reason : "", recovery: got.problem ? got.recovery : "" };
    const diffs = [];
    for (const [field, want] of Object.entries(expected)) {
      if (plain(want) === plain(actual[field])) continue;
      const row = { key, where, field, mock: plain(want), app: plain(actual[field]), allowed: !!allowed[key]?.includes(field) };
      diffs.push(row); results.differences.push(row);
    }
    // These mirror the mock's badge class rules: problems are bad or warn, routine progress is neutral, success has no tone.
    const sessionTone = b => ["Read failed", "Not confirmed"].includes(b) ? "bad" : b === "Read incomplete" ? "warn" : neutral.has(b) ? "neutral" : "";
    const pullTone = b => pullWarn.has(b) ? "warn" : neutral.has(b) ? "neutral" : "";
    const rules = {
      severity: got.severity === severity, dot: got.dot === `updates-dot${m.busy && severity === "normal" ? " wait" : severity === "error" ? " bad" : severity === "warning" ? " warn" : ""}`,
      dotText: got.dotText === (severity === "normal" ? "" : "!"),
      aria: got.aria === `${got.label}. Sessions: ${got.sbadge.text}. Pull request checks: ${got.pbadge.text}. Open board update details.`,
      condition: got.condition === (severity !== "normal") && (severity === "normal" || got.conditionTitle === (severity === "error" ? "Updates need attention" : "Some information is unavailable")),
      sessionTone: got.sbadge.tone === sessionTone(got.sbadge.text),
      pullTone: got.pbadge.tone === pullTone(got.pbadge.text),
      tip: got.tiphead === got.intro && got.tipsession === `Sessions: ${got.sbadge.text.toLowerCase()}.` && got.tippull === `Pull request checks: ${got.pbadge.text.toLowerCase()}.` && got.tipaction === "Click for details and actions.",
      safety: got.safety === (restartCases.has(key) ? "Resolve this limitation outside the panel. Control Tower will not install, sign in, change hosts or restart for you." : "This retries reads using existing access. No sign-in window opens and no Copilot records are changed."),
      retry: got.retry === !restartCases.has(key) && got.retryDisabled === !!m.busy && got.retryText === (m.busy ? "Checking..." : "Check again"),
      copy: got.copy === !!m.reason && got.problem === !!m.reason, db: got.db === !!m.db && (!m.db || !!got.dbReason),
      timing: JSON.stringify(got.timing) === JSON.stringify(timingText(base.timing)),
      safeText: !unsafe.test(Object.values(got).flat().map(v => typeof v === "object" ? v.text : v).join(" ")),
    };
    const broken = Object.entries(rules).filter(([, ok]) => !ok).map(([name]) => name);
    results.states.push({ key, where, label: got.label, severity: got.severity, differences: diffs.length, allowedOnly: diffs.every(d => d.allowed), broken });
    check(!broken.length, `Board updates state ${key} ${where} broke the mock rules: ${broken.join(", ")}`);
    check(diffs.every(d => d.allowed), `Board updates state ${key} ${where} differs from the approved mock: ${diffs.filter(d => !d.allowed).map(d => `${d.field}: app "${d.app}", mock "${d.mock}"`).join("; ")}`);
  };

  // The indicator must not move or change width between states, and the panel and summary must fit the window.
  const geometry = () => page.evaluate(() => {
    const r = n => { const b = n.getBoundingClientRect(); return { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height), right: b.right, bottom: b.bottom }; };
    const open = n => n.matches(":popover-open");
    const tip = document.getElementById("updates-tip"), panel = document.getElementById("updates-panel"), body = document.getElementById("updates-body");
    const motion = document.getAnimations().filter(a => a.effect?.target?.closest?.(".updates-control")).length;
    return { button: r(document.getElementById("connection")), tip: open(tip) ? r(tip) : null, panel: open(panel) ? r(panel) : null,
      scrolls: body.scrollHeight > body.clientHeight + 1, motion, width: innerWidth, height: innerHeight };
  });
  const fits = (g, box) => !box || (box.x >= 0 && box.y >= 0 && box.right <= g.width + 1 && box.bottom <= g.height + 1);
  const anchors = {};
  const hover = async () => {
    await loc("#connection").hover();
    await page.waitForFunction(() => document.querySelector("#connection:hover") && document.querySelector("#updates-tip:popover-open"));
  };
  const openPanel = async () => { if (!await page.evaluate(() => document.querySelector("#updates-panel:popover-open") !== null)) await loc("#connection").click(); await page.waitForFunction(() => document.querySelector("#updates-panel:popover-open") !== null); };
  const away = () => page.mouse.move(2, 400);
  const shoot = async name => { await (await page.evaluate(() => !!document.querySelector(".card") && !document.querySelector("#placeholder:not([hidden])")) ? shot : rawShot)(name); results.screenshots.push(`${name}.png`); };
  const resize = async (width, height) => { await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false }); await frames(); };
  // The panel's header, Close and footer buttons must sit inside the window, so they can be reached in narrow and short windows.
  const outside = () => page.evaluate(() => ["#updates-panel > header", "#updates-close", "#updates-retry", "#updates-copy"].map(s => document.querySelector(s))
    .filter(n => !n.hidden && n.getClientRects().length).filter(n => { const b = n.getBoundingClientRect(); return b.x < 0 || b.y < 0 || b.right > innerWidth + 1 || b.bottom > innerHeight + 1; })
    .map(n => n.id || n.tagName.toLowerCase()));
  const setups = { ...Object.fromEntries(Object.keys(states).map(key => [key, () => enter(key)])), reconnect, invalid, firstfail: firstFail };
  const themes = ["light", "dark", "breeze"];
  // The first failure is shown before any board arrives, so its theme comes from the page the server sends.
  const show = async (key, theme) => {
    saved.theme = theme; refresh.pageTheme = theme; await setups[key]();
    await page.waitForFunction(t => document.documentElement.dataset.theme === t, theme); await away();
  };
  const leave = async key => { await closeAll(); if (key === "firstfail") await recover(); };
  // One cell of the matrix: the hover summary and the open panel for one state, theme and window size.
  const cell = async (key, theme, width, height) => {
    const size = `${width}x${height}`, name = `updates-${key}-${theme}-${size}`;
    await show(key, theme);
    await hover(); const tipped = await geometry(); await shoot(`${name}-hover`); await page.keyboard.press("Escape"); await away();
    await openPanel(); const opened = await geometry(), unreachable = await outside(); await compare(key, await read(), `${theme} ${size}`); await shoot(`${name}-panel`);
    const anchor = anchors[size] ??= opened.button;
    const ok = fits(tipped, tipped.tip) && fits(opened, opened.panel) && !tipped.motion && !opened.motion &&
      JSON.stringify([anchor.x, anchor.y, anchor.w, anchor.h]) === JSON.stringify([opened.button.x, opened.button.y, opened.button.w, opened.button.h]) &&
      opened.button.w === (width < 560 ? 148 : 152);
    check(ok, `Board updates control moved, animated or did not fit in state ${key} ${theme} ${size}: ${JSON.stringify({ tipped, opened, anchor })}`);
    check(!unreachable.length, `Board updates panel parts outside the window in state ${key} ${theme} ${size}: ${unreachable.join(", ")}`);
    results.cells.push({ key, theme, size, button: opened.button.w, panel: opened.panel, tip: tipped.tip, scrolls: opened.scrolls, unreachable });
    if (theme === "dark" && size === "981x660") {
      if (await page.evaluate(() => !document.getElementById("updates-problem").hidden)) {
        // Expanded explanations survive panel updates, so a section opened for an earlier state may already be open.
        if (!(await page.evaluate(() => document.getElementById("updates-problem").open))) await loc("#updates-problem-summary").click();
        await frames(); await loc("#updates-problem").evaluate(n => n.scrollIntoView({ block: "end" }));
        check(await page.evaluate(() => document.getElementById("updates-problem").open), `${key}: Problem details did not open`);
        await shoot(`updates-${key}-problem`);
      }
      if (await page.evaluate(() => !document.getElementById("updates-db").hidden)) {
        if (!(await page.evaluate(() => document.getElementById("updates-db").open))) await loc("#updates-db summary").click();
        await loc("#updates-db").evaluate(n => n.scrollIntoView({ block: "end" })); await shoot(`updates-${key}-records`);
      }
    }
    await leave(key);
  };
  const checkRetryButton = async () => {
    const button = loc("#updates-retry"), calls = refresh.calls;
    const colours = selector => button.evaluate((n, state) => {
      n.getAnimations().forEach(a => a.finish());
      if (!n.matches(state)) return null;
      // In high contrast a translucent hover fill can look identical to the solid system colour.
      const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
      const paint = colour => {
        ctx.fillStyle = colour; ctx.fillRect(0, 0, 1, 1);
        return ctx.getImageData(0, 0, 1, 1).data.join();
      };
      paint(getComputedStyle(n.closest(".updates-panel")).backgroundColor);
      const style = getComputedStyle(n), fill = paint(style.backgroundColor), label = paint(style.color);
      return label !== fill ? `${label} on ${fill}` : null;
    }, selector);
    const cancelled = async input => {
      await frames();
      check(await button.isVisible() && await button.isEnabled() && refresh.calls === calls, `Cancelling ${input} closed the panel or started a retry`);
    };
    const normal = await colours(":enabled:not(:hover, :active)");
    check(normal, "Check again needs a visible label before interaction");
    await loc("#updates-timing summary").focus(); await page.keyboard.press("Tab");
    check(await button.evaluate(n => {
      const style = getComputedStyle(n), box = n.getBoundingClientRect(), footer = n.closest("footer").getBoundingClientRect();
      const outline = parseFloat(style.outlineWidth);
      const room = Math.min(box.left - footer.left, footer.right - box.right, box.top - footer.top, footer.bottom - box.bottom);
      return n.matches(":focus-visible") && outline > 0 && room >= outline + parseFloat(style.outlineOffset);
    }), "Check again lost part of its keyboard focus outline");
    await page.keyboard.down("Space");
    try {
      check(await colours(":focus-visible:active:not(:hover)") === normal, "Check again lost its label or fill while holding Space");
    } finally {
      await button.blur(); await page.keyboard.up("Space");
    }
    await cancelled("Space");
    await button.hover();
    check(await colours(":hover:not(:active)") === normal, "Check again lost its label or fill on hover");
    await page.mouse.down();
    try {
      check(await colours(":hover:active") === normal, "Check again lost its label or fill while holding the mouse button");
    } finally {
      await loc("#updates-close").hover(); await page.mouse.up();
    }
    await cancelled("the mouse press");
  };
  // Keyboard: Tab to the control shows the summary at once, Enter opens the panel on Close, Escape closes it and returns focus.
  const keyboard = async (key, theme, size = "") => {
    const name = `updates-${key}-${theme}${size && `-${size}`}`;
    await show(key, theme); await loc("#search").focus(); await page.keyboard.press("Shift+Tab");
    await page.waitForFunction(() => document.activeElement?.id === "connection" && document.activeElement.matches(":focus-visible") && document.querySelector("#updates-tip:popover-open") !== null);
    await shoot(`${name}-focus`);
    await page.keyboard.press("Enter"); await page.waitForFunction(() => document.activeElement?.id === "updates-close");
    const unreachable = await outside(), opened = await geometry();
    check(!unreachable.length && fits(opened, opened.panel), `Board updates panel opened from the keyboard does not fit in state ${key} ${theme} ${size || "981x660"}: ${unreachable.join(", ")}`);
    await shoot(`${name}-focus-panel`);
    if (key === "start") await checkRetryButton();
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => document.activeElement?.id === "connection" && document.querySelector("#updates-panel:popover-open") === null);
    results.keyboard.push({ key, theme, size: size || "981x660" }); await leave(key);
  };

  try {
    base.theme = "dark"; Object.assign(base.preferences, { visualEffects: "full" }); saved.theme = "dark";
    for (const theme of themes) for (const [width, height] of sizes) { await resize(width, height); for (const key of Object.keys(setups)) await cell(key, theme, width, height); }
    await resize(981, 660);
    for (const theme of themes) for (const key of Object.keys(setups)) await keyboard(key, theme);
    // Narrow and short windows: the keyboard path in every state; the theme does not change focus or placement, so one theme is used.
    for (const [width, height] of [[450, 660], [981, 420]]) { await resize(width, height); for (const key of Object.keys(setups)) await keyboard(key, "dark", `${width}x${height}`); }
    await resize(981, 660);
    await page.emulateMedia({ reducedMotion: "reduce" }); saved.preferences = { ...saved.preferences, visualEffects: "reduced" };
    for (const theme of themes) for (const key of Object.keys(setups)) {
      // The first failure has no board, so the saved effects preference never arrives; the system setting alone applies.
      const name = `updates-${key}${theme === "dark" ? "" : `-${theme}`}-reduced`;
      await show(key, theme); await page.waitForFunction(k => k === "firstfail" ? matchMedia("(prefers-reduced-motion: reduce)").matches : document.documentElement.dataset.effects === "reduced", key);
      await hover(); const tipped = await geometry(); await shoot(`${name}-hover`); await page.keyboard.press("Escape"); await away();
      await openPanel(); const opened = await geometry(); await shoot(`${name}-panel`);
      check(!tipped.motion && !opened.motion, `Board updates control animated with reduced motion in state ${key} ${theme}`);
      results.reduced.push({ key, theme, motion: tipped.motion + opened.motion }); await leave(key);
    }
    await page.emulateMedia({ reducedMotion: "no-preference" }); saved.preferences = { ...saved.preferences, visualEffects: "full" }; saved.theme = "dark"; refresh.pageTheme = null;

    // Check again: every outcome the mock lists, with one request per click and the button saying what it is doing.
    const fixSession = b => { b.sessionRead = okSession(); }, fixPull = b => { b.pullStatus = okStatus(); };
    const retry = async (name, setup, options, expected) => {
      // A short server delay keeps the in-progress button visible long enough to read it; it stays below the Still waiting delay.
      await setup(); await openPanel(); Object.assign(refresh, { status: 200, delay: 400, apply: null }, options);
      const calls = refresh.calls; await loc("#updates-retry").click();
      const during = await page.evaluate(() => ({ text: document.getElementById("updates-retry").textContent, disabled: document.getElementById("updates-retry").disabled, feedback: document.getElementById("updates-feedback").textContent }));
      let waiting = null;
      if (options.delay) {
        await page.waitForFunction(() => document.getElementById("updates-retry").textContent === "Still waiting...");
        waiting = await page.evaluate(() => ({ text: document.getElementById("updates-retry").textContent, disabled: document.getElementById("updates-retry").disabled, feedback: document.getElementById("updates-feedback").textContent }));
        await loc("#updates-retry").click({ force: true }).catch(() => {});
        await shoot(`updates-retry-waiting`);
      }
      await page.waitForFunction(want => document.getElementById("updates-feedback").textContent === want, expected.feedback, { timeout: 8000 });
      const after = await read(); await shoot(`updates-retry-${name}`); await closeAll();
      const row = { name, during, waiting, feedback: expected.feedback, label: after.label, intro: after.intro, requests: refresh.calls - calls };
      results.outcomes.push(row);
      check(during.text === "Checking..." && during.disabled && during.feedback === feedbackText.start, `Check again did not show that it was checking for ${name}`);
      check(row.requests === 1, `Check again sent ${row.requests} requests for ${name}`);
      check(!waiting || (waiting.disabled && waiting.feedback === stillWaitingText(base.timing.stillWaiting)), `Still waiting did not show the saved delay for ${name}`);
      check(after.label === expected.label && (!expected.intro || after.intro === expected.intro), `Check again outcome ${name} showed ${after.label}: ${after.intro}`);
      Object.assign(refresh, { status: 200, delay: 0, apply: null });
    };
    const both = () => enter("both");
    await retry("success", both, { apply: b => { fixSession(b); fixPull(b); } }, { feedback: feedbackText.success, label: "Live", intro: "Both sources have confirmed successful reads." });
    await retry("sessions-only", both, { apply: fixSession }, { feedback: feedbackText.sessionsOnly, label: "Check updates", intro: "Sessions were read successfully. Pull request checks still need attention." });
    await retry("pulls-only", both, { apply: fixPull }, { feedback: feedbackText.pullsOnly, label: "Check updates", intro: "Pull request checks succeeded. Session records still need attention." });
    await retry("same", both, {}, { feedback: feedbackText.same, label: "Updates failed" });
    await retry("request-failed", both, { status: 500 }, { feedback: feedbackText.requestFailed, label: "Updates failed", intro: "The request to check again failed." });
    await retry("late", both, { delay: base.timing.stillWaiting + 800, apply: b => { fixSession(b); fixPull(b); } }, { feedback: feedbackText.late, label: "Live" });
    await retry("board-pending", reconnect, {}, { feedback: feedbackText.boardPending, label: "Reconnecting" });
    await recover();

    // Touch: a tap opens the panel without the hover summary; a tap on Close or outside the panel closes it.
    await enter("partial"); await away(); await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
    const tap = async selector => {
      const b = await loc(selector).boundingBox(), point = { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) };
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] }); await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await page.waitForTimeout(250); await frames();
      return page.evaluate(() => ({ panel: !!document.querySelector("#updates-panel:popover-open"), tip: !!document.querySelector("#updates-tip:popover-open") }));
    };
    const touch = results.touch = { open: await tap("#connection") }; await shoot("updates-touch-open");
    touch.close = await tap("#updates-close"); await shoot("updates-touch-closed");
    touch.reopen = await tap("#connection"); touch.outside = await tap("#tower-mark"); await shoot("updates-touch-outside");
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false });
    check(touch.open.panel && !touch.open.tip, `A tap on the control did not open the panel alone: ${JSON.stringify(touch.open)}`);
    check(!touch.close.panel && !touch.close.tip, `A tap on Close did not close the panel: ${JSON.stringify(touch.close)}`);
    check(touch.reopen.panel && !touch.outside.panel && !touch.outside.tip, `A tap outside did not close the panel: ${JSON.stringify(touch)}`);
    await closeAll();
    // The same taps in every state and theme.
    touch.states = [];
    for (const theme of themes) for (const key of Object.keys(setups)) {
      await show(key, theme); await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
      const row = { key, theme, open: await tap("#connection") };
      if (theme === "dark") await shoot(`updates-touch-${key}-open`);
      row.close = await tap("#updates-close"); row.reopen = await tap("#connection"); row.outside = await tap("#tower-mark");
      await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false }); touch.states.push(row);
      check(row.open.panel && !row.open.tip && !row.close.panel && !row.close.tip && row.reopen.panel && !row.outside.panel && !row.outside.tip,
        `Taps did not open and close the panel in state ${key} ${theme}: ${JSON.stringify(row)}`);
      await leave(key);
    }
    saved.theme = "dark"; refresh.pageTheme = null;

    // Copy: the safe summary reaches the system clipboard on success, and the selectable text shows when the clipboard refuses.
    // The pilot keeps the clipboard text it found and puts it back, so a run leaves the user's clipboard as it was.
    const expectedCopy = key => { const m = { ...common, ...cases[key] }; return ["Control Tower board updates", `Sessions: ${m.sbadge}`, `Pull request checks: ${m.pbadge}`, m.intro, m.reason, m.recovery].map(plain).join("\n"); };
    const shell = (command, input) => execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", command], { encoding: "utf8", windowsHide: true, input }).trim();
    const readClipboard = () => Buffer.from(shell("$t = Get-Clipboard -Raw; if ($null -eq $t) { $t = '' }; [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($t))"), "base64").toString("utf8");
    const kept = readClipboard();
    try {
      for (const blocked of [false, true]) {
        await enter("partial"); await openPanel();
        // Browsers write to the clipboard only from a focused page; the test window may sit behind other windows.
        await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true });
        if (blocked) await page.evaluate(() => Object.defineProperty(navigator.clipboard, "writeText", { configurable: true, value: () => Promise.reject(new Error("blocked")) }));
        await loc("#updates-copy").click();
        await page.waitForFunction(() => /copied|Could not copy/.test(document.getElementById("updates-feedback").textContent));
        const got = await page.evaluate(() => ({ feedback: document.getElementById("updates-feedback").textContent, manual: !document.getElementById("updates-manual").hidden,
          manualText: document.getElementById("updates-manual-text").textContent, text: document.getElementById("updates-copytext").textContent }));
        const clipboard = blocked ? null : readClipboard().replace(/\r\n/g, "\n");
        results.copy.push({ blocked, feedback: got.feedback, manual: got.manual, text: got.text, clipboardMatches: blocked ? null : clipboard === got.text });
        await shoot(`updates-copy-${blocked ? "blocked" : "done"}`);
        check(got.text.split("\n").map(plain).join("\n") === expectedCopy("partial"), `Copied problem details differ from the mock: ${got.text}`);
        check(!unsafe.test(got.text), "Copied problem details include a path, address, account or token");
        if (blocked) check(got.feedback === feedbackText.copyFailed && got.manual && got.manualText === feedbackText.manualCopy, "Blocked copy did not show the text for manual copying");
        else check(got.feedback === feedbackText.copied && !got.manual && clipboard === got.text, `Copy did not put the problem details on the clipboard: ${got.feedback}`);
        await closeAll(); await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: false });
        if (blocked) await page.evaluate(() => delete navigator.clipboard.writeText);
      }
    } finally {
      shell(kept ? "Set-Clipboard -Value ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())))" : "Add-Type -AssemblyName System.Windows.Forms; [Windows.Forms.Clipboard]::Clear()",
        Buffer.from(kept, "utf8").toString("base64"));
    }

    // The first board failing to load runs last: it reloads the window.
    // A successful refresh means the server can build a board again, so the board route recovers with it.
    await retry("first-board", firstFail, { apply: () => { refresh.boardStatus = 200; } }, { feedback: feedbackText.success, label: "Live" }).catch(async error => { refresh.boardStatus = 200; throw error; });
    refresh.boardStatus = 200;
    const unexpected = results.differences.filter(d => !d.allowed);
    check(!unexpected.length, `Board updates differ from the approved mock: ${JSON.stringify(unexpected)}`);
  } finally {
    refresh.boardStatus = 200; refresh.pageTheme = null; Object.assign(refresh, { status: 200, delay: 0, apply: null });
    await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false }).catch(() => {});
    await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: false }).catch(() => {});
    await page.emulateMedia({ reducedMotion: "no-preference" }).catch(() => {});
    await cdp.send("Emulation.clearDeviceMetricsOverride").catch(() => {});
    const generatedAt = base.generatedAt;
    for (const key of Object.keys(base)) if (!(key in saved)) delete base[key];
    Object.assign(base, structuredClone(saved), { generatedAt, theme: "dark", preferences: { ...saved.preferences, visualEffects: "full" } });
  }
}
