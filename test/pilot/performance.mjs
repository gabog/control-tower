import { readdir } from "node:fs/promises";
import { join } from "node:path";

const sleep = ms => new Promise(done => setTimeout(done, ms));
const NOW = Date.UTC(2026, 11, 3, 9, 0, 0);
const hist = (count, min, max) => ({ count, failures: 0, cancelled: 0, totalMs: count * (min + max) / 2, min, max, buckets: [0, 0, 0, count, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], sums: {} });
const proc = (ordinal, cpu, privateKiB) => ({ ordinal, cpu: cpu * 60, cpuSamples: 60, cpuMax: cpu * 3, privateKiB, residentKiB: privateKiB * 2 });

// Synthetic summaries for the states a fresh pilot profile cannot reach on demand; numbers are layout examples, not measurements.
function summary(kind) {
  if (kind === "off") return { recording: false, saved: { build: "0.1.6", end: NOW - 3600000 } };
  const base = { recording: true, state: "focused", run: "00000000-0000-4000-8000-000000000000", build: "0.1.6", at: NOW, observedMs: 300000, excludedMs: 0,
    samples: 60, expected: 60, lastWrite: NOW - 20000, unsupported: [], heap: { mainHeapMiB: 21.4, workerHeapMiB: 14.2, rendererHeapMiB: 9.8 },
    processes: { main: [proc(1, 0.4, 92160)], renderer: [proc(1, 0.2, 71680)], graphics: [proc(1, 0.1, 40960)], helper: [proc(1, 0, 12288)] },
    ops: { "startup.board": hist(1, 545, 545), "scan.change": hist(24, 8, 41), "render.update": hist(24, 3, 18), "search.title": hist(6, 4, 22) } };
  if (kind === "waiting") return { ...base, samples: 0, observedMs: 5000, ops: {}, processes: { main: [{ ...proc(1, 0, 92160), cpu: 0, cpuSamples: 0, cpuMax: null }] } };
  if (kind === "incomplete") return { ...base, failure: { category: "write" }, dropped: 2 };
  if (kind === "unsupported") return { ...base, unsupported: ["privateMemory"], processes: { main: [{ ...proc(1, 0.4, 92160), privateKiB: null, residentKiB: null }] } };
  return base;
}

async function checkPressedLabel(page, button, check) {
  await page.mouse.move(0,0);
  await button.focus();
  const label = () => button.evaluate(n => {
    n.getAnimations().forEach(a=>a.finish());
    return {pressed:n.matches(":active"), color:getComputedStyle(n).color};
  });
  const normal = await label();
  for (const input of ["Space","mouse"]) {
    if (input === "Space") await page.keyboard.down("Space");
    else { await button.hover(); await page.mouse.down(); }
    try {
      const active = await label();
      check(active.pressed && active.color === normal.color, `${await button.innerText()} lost its label colour while pressed with ${input}`);
    } finally {
      // Release away from the action so the pilot never deletes data or opens a native Save dialog here.
      if (input === "Space") { await button.evaluate(n=>n.blur()); await page.keyboard.up("Space"); }
      else { await button.locator("..").locator("#report-cancel").hover(); await page.mouse.up(); }
    }
    check(await button.isVisible(), `Releasing ${input} closed the confirmation`);
  }
}

/** About > Performance on this computer: every state, themes, widths, keyboard, export preview with a stubbed save, and clear. */
export async function performanceChecks({ page, cdp, root, shot, check, report, section }) {
  const loc = s => page.locator(s), perf = loc("#perf");
  const fetchJson = path => page.evaluate(async p => (await fetch(`api/${p}`, { cache: "no-store" })).json(), path);
  const post = (path, body) => page.evaluate(async ([p, b]) => {
    const r = await fetch(`api/${p}`, { method: "POST", headers: { "Content-Type": "application/json", "X-Monitor-Request": "1" }, body: JSON.stringify(b) });
    if (!r.ok) throw new Error(`Pilot action failed: ${p}`);
  }, [path, body]);
  const openAbout = async () => { await loc("#settings-button").click(); await section("About Control Tower"); await perf.waitFor(); await perf.scrollIntoViewIfNeeded(); };
  const waitState = (kind, label) => page.waitForFunction(k => document.querySelector("#perf")?.dataset.state === k, kind, { timeout: 8000 }).catch(() => check(false, label));
  const fits = () => perf.evaluate(n => {
    const panel = n.closest(".settings-section"), box = panel.getBoundingClientRect();
    return n.checkVisibility() && panel.scrollWidth === panel.clientWidth && [...n.querySelectorAll("*")].every(c => {
      // Chromium can keep the old bounds of a closed details paragraph after a resize. Check it when expanded below.
      if (!c.checkVisibility()) return true;
      const r = c.getBoundingClientRect();
      return r.left >= box.left - .5 && r.right <= box.right + .5;
    });
  });
  report.performance = { states: [], themes: [], keyboard: {}, export: {}, clear: {} };

  // The real collector first: a fresh profile records by default, so About shows on, waiting or a real interval, never Recording off.
  await openAbout();
  await page.waitForFunction(() => document.querySelector("#perf")?.dataset.state, null, { timeout: 8000 });
  const real = await perf.evaluate(n => ({ state: n.dataset.state, title: n.querySelector("#perf-state").textContent, checked: n.querySelector("#recordPerformance").checked }));
  check(real.checked && real.state !== "off" && real.title, `The fresh profile did not record by default: ${JSON.stringify(real)}`);
  report.performance.real = real; await shot("perf-real");

  let current = "recording";
  const serve = route => route.request().method() === "GET" ? route.fulfill({ json: summary(current) }) : route.continue();
  await page.route("**/api/performance", serve);
  try {
    // Processor is the sum of one-logical-processor averages; private memory is 92160 + 71680 + 40960 + 12288 KiB.
    const expected = { recording: ["Recording on this computer", ["0.7%", "212.0 MiB"]], waiting: ["Waiting for measurements", ["Not available", "Not available"]],
      unsupported: ["Measurement not supported", ["0.4%", "Not available"]],
      incomplete: ["Measurements incomplete", ["0.7%", "212.0 MiB"]], off: ["Recording off", ["Historical only", "Historical only"]] };
    for (const width of [981, 450]) {
      await cdp.send("Emulation.setDeviceMetricsOverride", { width, height: 760, deviceScaleFactor: 1, mobile: false });
      for (const [kind, [title, values]] of Object.entries(expected)) {
        current = kind;
        // Off is shown the way the app reaches it: the saved switch is off too, so the screenshot never pairs Recording off with a checked switch.
        if (kind === "off" || kind === "recording") await post("preferences", { recordPerformance: kind !== "off" });
        await sleep(5200); await waitState(kind, `About did not show the ${kind} performance state at ${width}px`);
        const seen = await perf.evaluate(n => ({ title: n.querySelector("#perf-state").textContent, note: n.querySelector("#perf-note").textContent,
          values: [...n.querySelectorAll(".perf-metric strong")].map(s => s.textContent), checked: n.querySelector("#recordPerformance").checked }));
        check(seen.title === title && seen.values.length === 3 && seen.values.slice(0, 2).join() === values.join() && !seen.values.some(v => /^0(\.0)?( |%|$)/.test(v)),
          `Unexpected ${kind} performance view: ${JSON.stringify(seen)}`);
        check(seen.checked === (kind !== "off"), `The record switch does not match the ${kind} state at ${width}px`);
        check(await fits(), `The ${kind} performance view spills out of About at ${width}px`);
        report.performance.states.push({ width, kind, ...seen });
        await perf.scrollIntoViewIfNeeded(); await shot(`perf-${kind}-${width}`);
      }
    }
    current = "recording"; await post("preferences", { recordPerformance: true }); await sleep(5200); await waitState("recording", "About did not return to the recording state");
    for (const id of ["perf-processes", "perf-work"]) await loc(`#${id} > summary`).click();
    const rows = await perf.evaluate(n => ["perf-process-rows", "perf-work-rows"].map(id =>
      [...n.querySelectorAll(`#${id} .perf-row`)].filter(row => row.checkVisibility()).length));
    check(rows[0] >= 4 && rows[1] >= 4, `Expanded details are missing rows: ${rows}`);
    check(!/\b(null|undefined|NaN)\b/.test(await perf.innerText()), "Expanded performance details show null, undefined or NaN");
    const startTheme = await page.evaluate(() => document.documentElement.dataset.theme);
    for (const theme of ["light", "dark", "breeze"]) {
      await post("theme", { theme }); await page.waitForFunction(t => document.documentElement.dataset.theme === t, theme);
      for (const width of [981, 450]) {
        await cdp.send("Emulation.setDeviceMetricsOverride", { width, height: 760, deviceScaleFactor: 1, mobile: false });
        await loc("#perf-processes").scrollIntoViewIfNeeded();
        check(await fits(), `Expanded performance details spill out of About in ${theme} at ${width}px`);
        const cpu = loc("#perf-metrics .perf-metric").first();
        check(await cpu.locator("small").first().innerText() === "Control Tower CPU use" &&
          await cpu.locator("small").last().innerText() === "Relative to one logical processor, not the whole computer",
          "The CPU tile must name Control Tower and explain the one-processor scale");
        await loc("#perf-clear").click();
        check(await loc("#report-save").evaluate(button => {
          const style=getComputedStyle(button), color=getComputedStyle(button).getPropertyValue("--failed").trim();
          const ctx=document.createElement("canvas").getContext("2d");
          ctx.fillStyle=style.backgroundColor;
          return ctx.fillStyle===color && button.textContent==="Clear measurements";
        }), "Clear and Save must not look alike");
        await checkPressedLabel(page, loc("#report-save"), check);
        await page.keyboard.press("Escape");
        await page.waitForFunction(()=>document.activeElement.id==="perf-clear");
        await loc("#perf-export").click();
        await loc("#report-save:enabled").waitFor();
        check(await loc("#report-save").evaluate(b=>b.classList.contains("primary") && !b.classList.contains("danger")), "Save must not look destructive");
        await checkPressedLabel(page, loc("#report-save"), check);
        await page.keyboard.press("Escape");
        await page.waitForFunction(()=>document.activeElement.id==="perf-export");
        await loc("#perf-processes").scrollIntoViewIfNeeded();
        report.performance.themes.push({ theme, width, processRows: rows[0], workRows: rows[1] });
        await shot(`perf-details-${theme}-${width}`);
      }
    }
    await post("theme", { theme: startTheme });
    await cdp.send("Emulation.clearDeviceMetricsOverride");
    for (const id of ["perf-processes", "perf-work"]) await loc(`#${id} > summary`).click();

    // Keyboard: the switch toggles with Space and saves, details open with Enter, the export preview opens and Escape returns focus.
    const prefs = async () => (await fetchJson("board")).preferences.recordPerformance;
    await loc("#recordPerformance").focus(); await page.keyboard.press("Space");
    for (const start = Date.now(); await prefs() !== false; await sleep(100)) check(Date.now() - start < 4500, "Space on the record switch did not save off");
    current = "off"; await waitState("off", "Turning recording off did not show Recording off");
    await page.waitForFunction(() => document.querySelector("#recordPerformance").getAttribute("aria-disabled")==="false");
    check(await loc("#recordPerformance").evaluate(n=>n===document.activeElement),"Saving a switch lost keyboard focus");
    await page.keyboard.press("Space");
    for (const start = Date.now(); await prefs() !== true; await sleep(100)) check(Date.now() - start < 4500, "Space on the record switch did not save on");
    current = "recording"; await waitState("recording", "Turning recording on did not show the recording state");
    await loc("#perf-processes > summary").focus(); await page.keyboard.press("Enter");
    const opened = await loc("#perf-processes").evaluate(n => n.open);
    await page.keyboard.press("Enter");
    await loc("#perf-export").focus(); await page.keyboard.press("Enter");
    await loc('#report-content[data-report="performance"]').waitFor();
    const exportFocus = await page.evaluate(() => document.activeElement?.id);
    await page.keyboard.press("Escape"); await loc("#report-content").waitFor({ state: "hidden" });
    await page.waitForFunction(() => document.activeElement?.id === "perf-export", null, { timeout: 1000 }).catch(() => {});
    const back = await page.evaluate(() => document.activeElement?.id);
    check(opened && exportFocus === "report-content" && back === "perf-export", `Keyboard use failed: details ${opened}, preview ${exportFocus}, focus ${back}`);
    report.performance.keyboard = { switchSaved: true, detailsOpened: opened, dialogFocus: exportFocus, focusReturnedTo: back };
  } finally {
    await page.unroute("**/api/performance", serve);
    await cdp.send("Emulation.clearDeviceMetricsOverride").catch(() => {});
  }

  // Export: the real preview, then the native Save dialog stubbed as cancel, failure and success so nothing is written outside scratch.
  await loc("#perf-export").click(); await loc('#report-content[data-report="performance"]').waitFor();
  await page.waitForFunction(() => document.querySelector("#file-text")?.textContent.length > 0);
  const preview = await page.evaluate(() => [document.querySelector("#file-text").textContent, document.querySelector("#report-content strong").textContent]);
  const private_ = (await fetchJson("board")).cards.flatMap(c => [c.id, c.title]).filter(t => t?.length > 6);
  check(/^\d+ saved intervals?/.test(preview[1]) && !/[A-Za-z]:\\|\\\\|https?:/i.test(preview[0]) && !private_.some(t => preview[0].includes(t)),
    "The export preview is missing its count or shows a path, address, session ID or title");
  await loc("#report-content summary").click(); await shot("perf-export-preview");
  const outcomes = [{ status: 200, json: { saved: false } }, { status: 400, json: { error: "The performance report was not saved." } }, { status: 200, json: { saved: true } }];
  const stub = route => route.fulfill(outcomes.shift());
  await page.route("**/api/performance/export", stub);
  try {
    const save = async () => { await loc("#report-save").click(); await sleep(400); return page.evaluate(() => ({ open: !document.querySelector("#report-content").hidden,
      dialog: document.querySelector("#save-feedback").textContent, about: document.querySelector("#perf-message").textContent })); };
    const cancel = await save(), failed = await save();
    await shot("perf-export-failed");
    await loc("#report-cancel").click(); await loc("#perf-export").click();
    const saved = await save();
    check(cancel.open && cancel.dialog === "Save cancelled. No file was saved." && !cancel.about.includes("saved."), `Cancel did not say nothing was saved: ${JSON.stringify(cancel)}`);
    check(failed.open && failed.dialog.includes("The performance report was not saved.") && !failed.about.includes("Performance report saved"), `A failed save claimed success: ${JSON.stringify(failed)}`);
    check(!saved.open && saved.about === "Performance report saved on this computer.", `A stubbed successful save was not confirmed: ${JSON.stringify(saved)}`);
    report.performance.export = { previewMessage: preview[1], cancel, failed, saved };
  } finally { await page.unroute("**/api/performance/export", stub); }

  // Clear: cancel sends nothing; confirm removes only the measurement files older than the click and keeps preferences.
  const dir = join(root, "profile", "performance"), list = async () => (await readdir(dir).catch(() => [])).sort();
  let clears = 0; const count = request => { if (request.url().endsWith("/api/performance/clear")) clears++; };
  page.on("request", count);
  try {
    await loc("#perf-clear").click(); await loc('#report-content[data-report="clear"]').waitFor(); await shot("perf-clear-confirm");
    await loc("#report-cancel").click(); await loc("#report-content").waitFor({ state: "hidden" });
    check(clears === 0, "Cancelling Clear saved measurements still cleared");
    const beforeFiles = await list(), beforePrefs = (await fetchJson("board")).preferences, clickedAt = Date.now();
    await loc("#perf-clear").click(); await loc("#report-save").click();
    await page.waitForFunction(() => document.querySelector("#perf-message")?.textContent === "Saved measurements cleared.", null, { timeout: 8000 });
    const afterFiles = await list(), afterPrefs = (await fetchJson("board")).preferences;
    const older = afterFiles.filter(f => /^perf-\d{13}-/.test(f) && Number(f.slice(5, 18)) < clickedAt);
    check(clears === 1 && older.length === 0 && !afterFiles.some(f => f.endsWith(".tmp")) && JSON.stringify(beforePrefs) === JSON.stringify(afterPrefs),
      `Clear removed the wrong things: before ${beforeFiles.join()}, after ${afterFiles.join()}`);
    report.performance.clear = { cancelSentNothing: true, filesBefore: beforeFiles.length, filesAfter: afterFiles.length, preferencesKept: true };
  } finally { page.off("request", count); }
}
