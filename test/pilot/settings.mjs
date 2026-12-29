import { randomUUID } from "node:crypto";

async function resizeSettings(page, cdp, width, height) {
  await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
  await page.waitForFunction(([w, h]) => {
    const settings = document.getElementById("settings");
    return innerWidth === w && innerHeight === h && (settings.hidden || settings.dataset.mode === (w < 656 ? "compact" : "split"));
  }, [width, height]);
}

/** A missing application dependency must be reported even though the board cannot start. */
export async function boardLoadFailureCheck(page, check) {
  const missing = route => route.fulfill({ status: 404, body: "Missing synthetic module" });
  const accept = route => route.fulfill({ json: { accepted: true } });
  await page.route("**/board-model.js", missing);
  await page.route("**/api/problems/event", accept);
  try {
    const [request] = await Promise.all([page.waitForRequest("**/api/problems/event"), page.reload({ waitUntil: "load" })]);
    const entry = request.postDataJSON();
    check(entry.kind === "board-error" && entry.category === "error" && Object.keys(entry).length === 2,
      "A missing module was not reduced to a board error");
  } finally {
    await page.unroute("**/board-model.js", missing);
    await page.unroute("**/api/problems/event", accept);
  }
}

/** Checks navigation before the first About read and changes delivered through the pilot's live stream. */
export async function settingsUpdateChecks({ page, cdp, check }) {
  const loc = selector => page.locator(selector), gear = loc("#settings-button"), search = loc("#settings-find");
  const reports = await page.evaluate(async () => {
    const send = window.fetch, sent = [];
    window.fetch = (url, init) => {
      if (url !== "api/problems/event") return send(url, init);
      sent.push(JSON.parse(init.body));
      if (sent.length === 1) return Promise.reject(new Error("Unavailable"));
      return Promise.resolve(Response.json({ accepted: sent.length !== 2 }));
    };
    try {
      const file = new URL("app.js", location.href);
      const fail = line => {
        const error = { name: "TypeError", message: `private ${sent.length}`, stack: `TypeError\n    at ${file}:${line}:1` };
        window.dispatchEvent(new ErrorEvent("error", { error }));
      };
      for (let i = 0; i < 4; i++) {
        fail(1); fail(1);
        await new Promise(requestAnimationFrame);
      }
      for (let i = 0; i < 50; i++) fail(Math.floor(i / 2) + 1);
      return sent;
    } finally { window.fetch = send; }
  });
  check(reports.length === 20 && reports.every((r, i) => r.frames[0].line === Math.max(1, i - 1)) && !JSON.stringify(reports).includes("private"),
    "The page missed a retry, repeated an accepted or pending error, or exceeded 20 attempts");
  const resize = width => resizeSettings(page, cdp, width, 630);
  for (const [trigger, dialog] of [["#activity-button", "#activity"], ["#groups .card .details-link:visible", "#detail"]]) {
    await loc(trigger).first().click();
    await loc(`${dialog}:popover-open`).waitFor();
    await gear.press("Enter");
    await loc("#settings").waitFor();
    check(await gear.getAttribute("aria-label") === "Settings" && await gear.getAttribute("aria-pressed") === "true", "Opening changed the gear name or missed its state");
    check(!await loc("dialog[open], dialog:popover-open").count(), `Keyboard activation left ${dialog} over Settings`);
    await gear.press("Enter");
    check(await gear.getAttribute("aria-label") === "Settings" && await gear.getAttribute("aria-pressed") === "false", "Closing changed the gear name or missed its state");
  }
  await gear.press("Enter");
  await resize(656);
  await loc("[data-category=appearance]").click();
  check(!await loc("#perf-metrics").textContent(), "About already loaded measurements before the CPU search");
  await search.fill("CPU");
  check(await loc("[data-category=about]").isVisible(), "CPU did not find About before the first measurement");
  await search.fill("Snooze");
  const theme = loc("[data-theme-choice=light]");
  await theme.focus();
  await resize(650);
  check(await theme.evaluate(n => n === document.activeElement && n.checkVisibility()), "Narrowing with a filtered category lost keyboard focus");
  check(!await search.inputValue(), "The hidden query still consumes Escape");
  await loc("#settings-return").click();
  await loc("#settings-navigation [data-close-settings]").focus();
  await resize(656);
  check(await loc("#settings-detail [data-close-settings]").evaluate(n => n === document.activeElement), "Widening hid the focused Close button");
  await loc("[data-category=timing]").click();
  const menu = loc("#finishedHours"), field = loc("#finishedHours-custom"), before = await menu.inputValue();
  await menu.selectOption("custom");
  await field.press("Tab");
  check(await menu.inputValue() === before, "Leaving an untouched field replaced the original preset");
  await menu.selectOption("custom");
  await field.press("ArrowUp"); await field.press("ArrowUp"); await field.press("Escape");
  check(await menu.evaluate(n => n === document.activeElement) && await menu.inputValue() === before, "Escape saved a stepped value or lost the menu");
  const archive = loc("#archiveDays"), custom = loc("#archiveDays-custom");
  await archive.selectOption("null");
  await page.waitForFunction(() => !document.querySelector("[data-toggle=archive]").title.includes("idle"));
  await archive.selectOption("custom");
  await custom.fill("4"); await custom.fill("3");
  const [saved] = await Promise.all([page.waitForResponse("**/api/preferences"), custom.press("Tab")]);
  check(saved.ok() && saved.request().postDataJSON().archiveDays === 3, "An explicit three-day choice kept Never");
  await custom.waitFor({ state: "hidden" });
  await archive.selectOption("custom");
  await custom.fill("3"); await custom.press("Enter");
  await custom.waitFor({ state: "hidden" });
  check(await archive.evaluate(n => n === document.activeElement), "Enter lost focus after saving the custom time");

  const observedAtUtc = "2026-12-18T19:16:44.000Z";
  let data = { latest: null, recordCount: 1, lastErrorAtUtc: observedAtUtc }, hold;
  const read = async request => {
    const json = data;
    if (hold) await hold.promise;
    await request.fulfill({ json });
  };
  const performance = request => request.fulfill({ json: { text: "{}\n", bytes: 3, intervals: 0, samples: 0, build: "0.0.0" } });
  await page.route("**/api/problems/latest", read);
  await page.route("**/api/performance/preview", performance);
  try {
    for (const action of ["perf-clear", "perf-export"]) {
      hold = Promise.withResolvers();
      await Promise.all([page.waitForRequest("**/api/problems/latest"), loc("[data-category=about]").click()]);
      await loc("#" + action).click();
      await loc("#report-cancel").click();
      hold.resolve();
      await loc("#problem-name").filter({ hasText: "1 other error recorded" }).waitFor();
      check(await loc("#records-folder").isVisible() && await loc("#review-problems").isDisabled(), `Lost log-only records after ${action}`);
      await loc("[data-category=motion]").click();
    }
    hold = null;
    data = { latest: null, recordCount: 0 };
    await loc("[data-category=about]").click();
    await loc("#problem-name").filter({ hasText: "No recorded problem" }).waitFor();
    const notify = () => page.evaluate(() => window.pilotStream.dispatchEvent(new MessageEvent("problems", { data: "{}" })));
    for (const outcome of ["recovery-not-recorded", "recovered"]) {
      data = { recordCount: 1, latest: { kind: "board-freeze", process: "board", observedAtUtc, outcome, durationMs: outcome === "recovered" ? 6500 : undefined } };
      await notify();
      await loc("#problem-detail").filter({ hasText: outcome === "recovered" ? "6.5 seconds" : "Duration unknown" }).waitFor();
      check(await loc("#review-problems").isEnabled(), "A new freeze did not enable Review in the open section");
    }
    const recovered = data;
    await page.route("**/api/problems/preview", route => route.fulfill({ status: 409, json: { error: "Cannot verify the problem." } }), { times: 1 });
    await loc("#review-problems").press("Enter");
    await loc("#retry-problems").waitFor();
    check((await loc("#problem-detail").innerText()).includes("6.5 seconds") && await loc("#review-problems").isDisabled() &&
      await loc("#retry-problems").evaluate(n => n === document.activeElement) && !await loc("#report-content").isVisible() &&
      (await loc("#problem-feedback").innerText()).includes("The report was not opened."),
      "A failed preview lost the known recovery or opened an unverified report");
    await loc("#retry-problems").press("Enter");
    await loc("#review-problems:enabled").waitFor();
    check(!await loc("#problem-feedback").textContent() && await loc("#review-problems").evaluate(n => n === document.activeElement),
      "Retry left the report error on screen or failed to return focus");
    for (const partial of [
      { latest: null, recordCount: 0 },
      { latest: null, recordCount: 1, lastErrorAtUtc: observedAtUtc },
      { latest: { ...recovered.latest, observedAtUtc: "2026-12-18T19:15:30.000Z" } },
      { latest: { kind: "board-freeze", process: "board", observedAtUtc, outcome: "recovery-not-recorded" } },
    ]) {
      data = { ...partial, incomplete: true };
      await loc("#review-problems").focus();
      await notify();
      await loc("#retry-problems").waitFor();
      check((await loc("#problem-detail").innerText()).includes("6.5 seconds") && await loc("#review-problems").isDisabled() &&
        await loc("#retry-problems").evaluate(n => n === document.activeElement), "A failed update lost the recovery, enabled Review or missed Retry");
      await loc("#retry-problems").press("Enter");
      await loc("#problem-feedback").filter({ hasText: "Retry failed" }).waitFor();
      data = recovered;
      await loc("#retry-problems").press("Enter");
      await loc("#review-problems:enabled").waitFor();
      check(await loc("#review-problems").evaluate(n => n === document.activeElement) && !await loc("#problem-feedback").textContent(),
        "A successful retry lost keyboard focus or kept the failure");
    }
    data = { incomplete: true, latest: { ...recovered.latest, observedAtUtc: "2026-12-18T19:17:30.000Z", durationMs: 7000 } };
    await notify();
    await loc("#problem-detail").filter({ hasText: "7 seconds" }).waitFor();
    check(await loc("#review-problems").isEnabled(), "A newer readable problem was hidden");
    data = { latest: null, recordCount: 0, incomplete: false };
    await notify();
    await loc("#problem-name").filter({ hasText: "No recorded problem" }).waitFor();
    check(await loc("#review-problems").isDisabled(), "An expired record still offered a report");
  } finally {
    hold?.resolve();
    await page.unroute("**/api/problems/latest", read);
    await page.unroute("**/api/performance/preview", performance);
    await cdp.send("Emulation.clearDeviceMetricsOverride");
  }
  await gear.press("Enter");
}

/** Exercises the real Settings page with synthetic events and a simulated Save dialog, never the desktop clipboard. */
export async function troubleshootingChecks({ page, cdp, shot, check, report }) {
  const loc = selector => page.locator(selector);
  const resize = (width, height) => resizeSettings(page, cdp, width, height);
  const event = { kind: "board-freeze", process: "board", stage: "running", observedAtUtc: "2026-12-18T19:16:44.000Z",
    outcome: "recovered", durationMs: 6500 };
  const preview = { id: randomUUID(), text: JSON.stringify({ schema: 1, app: { version: "0.1.7" }, problemRecords: [event],
    omittedProblemRecords: 0, incomplete: true, performance: { state: "no-match" } }, null, 2) + "\n" };
  const replies = [{ saved: false }, null, { saved: true }], requests = [];
  let unreadable = true, dumpsActive = false;
  const route = request => {
    const action = request.request().url().split("/").at(-1);
    if (action === "latest") {
      const latest = unreadable ? null : event;
      return request.fulfill({ status: latest ? 200 : 400, json: { latest, dumpsActive } });
    }
    if (action === "preview") return request.fulfill({ json: preview });
    if (action !== "export") return request.continue();
    requests.push(request.request().postDataJSON());
    const result = replies.shift();
    return request.fulfill({ status: result ? 200 : 400, json: result || { error: "Write failed" } });
  };
  await page.route("**/api/problems/**", route);
  try {
    await resize(1280, 840);
    await loc("#settings-button").click();
    await page.keyboard.press("Control+f");
    check(await loc("#settings-find").evaluate(n => n === document.activeElement), "Ctrl+F did not reach Find in Settings");
    await loc("#settings-find").fill("missing setting");
    check(await loc("#no-settings").isVisible() && !await loc("#categories button:visible").count(), "A failed search hid the empty state");
    await page.keyboard.press("Escape");
    check(await loc("#categories button:visible").count() === 6, "Escape did not restore all categories");
    await loc("#settings-find").fill("crash");
    await loc("#settings-find").press("Enter");
    await loc("#retry-problems").waitFor();
    check(await loc("#review-problems").isDisabled(), "An unreadable log offered a report");
    unreadable = false; dumpsActive = true;
    await loc("#retry-problems").click();
    await loc("#review-problems:enabled").waitFor();
    check(await loc("#recordProblems").isChecked() && !await loc("#keepCrashDumps").isChecked(), "Fresh problem or crash dump preference was wrong");
    check((await loc("#dump-status").innerText()).includes("on until you quit and reopen"), "The saved off choice hid the active crash reporter");
    dumpsActive = false;
    await shot("settings-troubleshooting");
    await resize(450, 420);
    await loc("#settings-return").click();
    check(await loc("[data-category=about]").evaluate(n => n === document.activeElement), "Back did not return to About");
    await loc("[data-category=about]").press("Space");
    await loc("#review-problems").click();
    await loc("#report-content").waitFor();
    check((await loc("#report-content").innerText()).includes("Some problem records are missing."), "The preview hid incomplete history");
    await loc("#report-content summary").click();
    check(await loc("#file-text").textContent() === preview.text, "The preview changed the proposed file");
    await page.keyboard.press("Control+f");
    check(await loc("#file-text").isVisible(), "Find discarded the report in a narrow window");
    await resize(656, 630);
    check(await loc("#categories").isVisible() && await loc("#file-text").isVisible(), "Widening lost the open report");
    await resize(450, 420);
    check(await loc("#categories").isHidden() && await loc("#file-text").isVisible(), "Narrowing lost the open report");
    for (const message of ["Save cancelled", "could not be saved"]) {
      await loc("#report-save").click();
      await page.waitForFunction(expected => document.getElementById("save-feedback").textContent.includes(expected), message);
      check(await loc("#file-text").textContent() === preview.text, "Save cancellation or failure changed the reviewed file");
    }
    await shot("settings-troubleshooting-retry");
    await loc("#report-save").click();
    await loc("#report-content").waitFor({ state: "hidden" });
    check(await loc("#problem-feedback").innerText() === "Troubleshooting report saved on this computer." &&
      await loc("#review-problems").evaluate(n => n === document.activeElement), "Save did not confirm and restore focus");
    check(requests.length === 3 && requests.every(input => Object.keys(input).join() === "id" && input.id === preview.id),
      "Save used anything other than the same reviewed snapshot");
    await loc("#settings-return").click();
    await loc("[data-category=about]").click();
    check(!await loc("#problem-feedback").textContent(), "Reopening About showed a previous save result");
    await loc("#review-problems:enabled").waitFor();
    const recording = loc("#recordProblems"), performance = await loc("#recordPerformance").isChecked();
    for (const on of [false, true]) {
      await recording.press("Space");
      await page.waitForFunction(expected => {
        const setting = document.getElementById("recordProblems");
        return setting.checked === expected && setting.getAttribute("aria-disabled") === "false";
      }, on);
      check(await recording.evaluate(n => n === document.activeElement), "Saving problem recording lost keyboard focus");
      check(await loc("#recordPerformance").isChecked() === performance && !await loc("#keepCrashDumps").isChecked(),
        "Changing problem recording changed another choice");
      const detail = await loc("#problem-detail").innerText();
      check(await loc("#review-problems").isEnabled() && detail.includes("6.5 seconds") && detail.includes("Saved before") === !on,
        "Switching problem recording changed access to the saved event");
    }
    report.troubleshooting = { retries: requests.length - 1, focusReturned: true, exactPreview: true };
  } finally {
    await page.unroute("**/api/problems/**", route);
    if (await loc("#settings").isVisible()) await loc("#settings [data-close-settings]:visible").click();
    await cdp.send("Emulation.clearDeviceMetricsOverride");
  }
}
