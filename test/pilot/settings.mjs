import { randomUUID } from "node:crypto";

/** Exercises the real Settings page with synthetic events and a simulated Save dialog, never the desktop clipboard. */
export async function troubleshootingChecks({ page, cdp, shot, check, report }) {
  const loc = selector => page.locator(selector);
  const resize = async (width, height) => {
    await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    await page.waitForFunction(([w, h]) => {
      const settings = document.getElementById("settings");
      return innerWidth === w && innerHeight === h && (settings.hidden || settings.dataset.mode === (w < 656 ? "compact" : "split"));
    }, [width, height]);
  };
  const event = { kind: "board-freeze", process: "board", stage: "running", observedAtUtc: "2026-12-18T19:16:44.000Z",
    outcome: "recovered", durationMs: 6500 };
  const preview = { id: randomUUID(), text: JSON.stringify({ schema: 1, app: { version: "0.1.7" }, problemRecords: [event],
    omittedProblemRecords: 0, performance: { state: "no-match" } }, null, 2) + "\n" };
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
      check(await loc("#review-problems").isEnabled() && (await loc("#problem-detail").innerText()).includes("Saved before") === !on,
        "Switching problem recording changed access to the saved event");
    }
    report.troubleshooting = { retries: requests.length - 1, focusReturned: true, exactPreview: true };
  } finally {
    await page.unroute("**/api/problems/**", route);
    if (await loc("#settings").isVisible()) await loc("#settings [data-close-settings]:visible").click();
    await cdp.send("Emulation.clearDeviceMetricsOverride");
  }
}
