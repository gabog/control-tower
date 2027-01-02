import { latestProblem, lostObservation, reviewProblemReport } from "./troubleshooting.js";
import { setupAppUpdateView } from "./app-update-view.js";

const $ = id => document.getElementById(id);

/** Manages the full-page Settings navigation and reviewed reports in docs/ux/settings.md. */
export function setupSettings({ element, icon, post, onOpen, onClose, onAbout, captureBoard, mac }) {
  const page = $("settings"), gear = $("settings-button"), nav = $("settings-navigation"), detail = $("settings-detail");
  const list = $("categories"), buttons = [...list.querySelectorAll("[data-category]")], search = $("settings-find");
  const title = $("page-title"), back = $("settings-return"), version = $("app-version");
  const preview = $("report-content"), footer = $("report-actions"), save = $("report-save"), cancel = $("report-cancel");
  const closeDetail = detail.querySelector("[data-close-settings]"), closeNav = nav.querySelector("[data-close-settings]");
  const compact = matchMedia("(width < 656px)");
  let selected = buttons[0], categoriesOnly = false, report = null, revision = 0, latest, savedDumps, appVersion;
  let problemRead = 0, restoreBoard;
  const section = button => $(button.dataset.category);
  const aboutShown = () => !page.hidden && !detail.hidden && !$("about").hidden;
  const appUpdate = setupAppUpdateView(post, () => { if (!page.hidden && search.value) filter(); });

  if (mac) {
    search.placeholder = "Find in Settings (\u2318 F)";
    search.setAttribute("aria-keyshortcuts", "Meta+F");
  }
  for (const row of page.querySelectorAll("[data-switch]")) {
    const { switch: id, label, note } = row.dataset;
    row.classList.add("setting");
    const description = (note || id === "recordProblems") ? element("p", { id: `${id}-note`, class: "note" }, note) : null;
    const describedBy = id === "keepCrashDumps" ? "keepCrashDumps-note dump-status" : id === "alerts" ? "alerts-note" : description?.id;
    row.append(element("div", { class: "row-text" }, element("label", { for: id }, label), description),
      element("label", { class: "switch-label" }, element("span", { "aria-hidden": "true" }),
        element("input", { class: "toggle", type: "checkbox", role: "switch", id, "aria-label": label, "aria-describedby": describedBy })));
  }
  for (const button of $("theme").children) {
    const lane = () => element("span", { class: "mini-lane" }, element("i"), element("i"));
    const card = () => element("i", { class: "mini-card" });
    const sample = element("span", { class: "miniature", "data-theme": button.dataset.themeChoice, "aria-hidden": "true" },
      element("span", { class: "mini-bar" }, icon("theme-tower")), element("span", { class: "mini-board" }, lane(), card(), card(), lane(), card(), card()));
    button.replaceChildren(sample, element("span", { class: "theme-cap" }, button.textContent, element("i", { "aria-hidden": "true" })));
  }
  for (const button of buttons) {
    button.append(element("span", { class: "picked", "aria-hidden": "true" }, element("span", {}, "Selected"), icon("check")));
    button.onclick = () => choose(button);
  }
  function feedback(id, message = "", error = false) {
    const output = $(id);
    if (output.textContent !== message) output.textContent = message;
    output.classList.toggle("error", error);
  }
  const hasRecords = data => Boolean(data?.latest || data?.recordCount);
  const unavailable = data => data === null || (data?.incomplete && !hasRecords(data));
  function problemSummary() {
    const recording = $("recordProblems").checked;
    $("recordProblems-note").textContent = recording ?
      "Keeps errors, crashes and freezes here. App file names and line numbers stay in the log. Nothing is uploaded." :
      "No new problem records. Saved records stay until they expire.";
    const event = latest?.latest;
    const copy = latest === undefined ? { title: "Reading problem records…", detail: "" } :
      unavailable(latest) ? { title: "Problem records are unavailable", detail: "The records could not be read. A report cannot be prepared yet." } :
        latestProblem(event, recording, latest);
    const note = latest?.stale ? " The latest records could not be read. Select Retry." :
      latest?.incomplete && hasRecords(latest) ? " Some problem records are missing." : "";
    $("last-label").hidden = !event;
    feedback("problem-name", copy.title, unavailable(latest));
    feedback("problem-detail", copy.detail + note);
    $("review-problems").disabled = !event || !!latest?.stale;
    $("review-problems").classList.toggle("primary", !$("review-problems").disabled);
    $("records-folder").hidden = !hasRecords(latest);
    $("retry-problems").hidden = !unavailable(latest) && !latest?.stale;
  }
  function showDumpState() {
    const input = $("keepCrashDumps"), label = input.previousElementSibling;
    const active = latest?.dumpsActive, pending = typeof active === "boolean" && active !== savedDumps;
    const failed = latest?.dumpStartFailed && savedDumps, unknown = latest === null;
    const suffix = failed || unknown ? " (saved)" : pending ? " after restart" : "";
    label.classList.toggle("restart", !!suffix);
    label.textContent = `${input.checked ? "On" : "Off"}${suffix}`;
    const message = [];
    if (unknown) message.push("The current crash dump setting could not be checked. Select Retry.");
    else if (failed) message.push("Crash dumps could not start and are off. Quit and reopen Control Tower to try again.");
    else if (pending) message.push(`Crash dumps are ${active ? "on" : "off"} until you quit and reopen Control Tower.`);
    if (latest?.dumpCleanupFailed) message.push("Some old crash dumps could not be removed. Control Tower retries while it is running.");
    feedback("dump-status", message.join(" "), failed || unknown || latest?.dumpCleanupFailed);
  }
  async function loadProblems(retry = false) {
    const token = ++problemRead;
    if (retry) feedback("problem-feedback");
    if (latest === undefined) problemSummary();
    let result;
    try { result = await post("problems/latest"); }
    catch { result = null; }
    if (token === problemRead) showProblems(result, retry);
  }
  function showProblems(result, retry = false) {
    const keep = unavailable(result) ? hasRecords(latest) : lostObservation(latest?.latest, result);
    latest = keep ? { ...(result || latest), latest: latest.latest, recordCount: latest.recordCount,
      lastErrorAtUtc: latest.lastErrorAtUtc, stale: true } : result;
    const focus = document.activeElement, offeredRetry = !$("retry-problems").hidden;
    problemSummary(); showDumpState();
    if (retry && !$("retry-problems").hidden) feedback("problem-feedback", "Retry failed. Try again later.", true);
    else if (offeredRetry && $("retry-problems").hidden) feedback("problem-feedback");
    if (aboutShown() && focus?.closest(".problem-summary") && (focus.hidden || focus.disabled)) {
      const target = !$("retry-problems").hidden ? "retry-problems" : latest?.latest ? "review-problems" : "recordProblems";
      $(target).focus();
    }
  }
  function problemsChanged() {
    // Update the underlying About section without replacing an open report or disturbing a save.
    if (!document.hidden && (aboutShown() || report)) void loadProblems();
  }
  $("retry-problems").onclick = () => void loadProblems(true);
  $("records-folder").onclick = async () => {
    const token = revision;
    feedback("problem-feedback");
    try { await post("problems/folder"); }
    catch { if (token === revision) feedback("problem-feedback", "The problem records folder could not be opened.", true); }
  };
  function render(board, pending) {
    if (page.hidden) return;
    appVersion = board?.appVersion;
    version.hidden = !aboutShown() || !appVersion;
    if (appVersion) version.textContent = `Version ${appVersion}`;
    const prefs = board?.preferences;
    for (const input of page.querySelectorAll(".toggle")) {
      const id = input.id, busy = pending.has(id === "alerts" ? "notifications" : `pref:${id}`);
      input.disabled = !prefs || board.loading;
      input.setAttribute("aria-disabled", String(input.disabled || busy));
      if (busy) continue;
      input.checked = id === "alerts" ? board?.notificationsEnabled === true : prefs?.[id] === true;
      if (id !== "keepCrashDumps") input.previousElementSibling.textContent = input.checked ? "On" : "Off";
    }
    savedDumps = prefs?.keepCrashDumps === true;
    showDumpState();
    const noRecords = prefs && !board.loading && board.desktopDbStatus !== "ok";
    feedback("sources-result", noRecords ?
      "Copilot app records are unavailable. Control Tower cannot apply these choices, so sessions stay visible. See About Control Tower for details." :
      prefs && !prefs.appSessions && !prefs.cliSessions ? "Both session sources are off. The board would show no sessions." : "");
    problemSummary();
  }
  page.addEventListener("click", event => {
    if (event.target.matches("input.toggle[aria-disabled=true]")) event.preventDefault();
  });
  page.addEventListener("change", event => {
    if (!event.target.matches("input.toggle")) return;
    event.target.setAttribute("aria-disabled", "true");
    event.target.previousElementSibling.textContent = event.target.checked ? "On" : "Off";
  });

  function match(button) {
    const query = search.value.trim().toLowerCase(), target = section(button);
    if (!query || target.getAttribute("aria-label").toLowerCase().includes(query)) return target;
    const find = (selector, read) => [...target.querySelectorAll(selector)].find(node => !node.closest(".windows-only[hidden], #app-update-result[hidden]") && read(node).toLowerCase().includes(query));
    return find("[data-keywords]", node => node.dataset.keywords) || find(".setting, .choice", node => node.textContent) ||
      find(".block, #timing-defaults", node => node.textContent);
  }
  function filter() {
    list.toggleAttribute("data-filtered", Boolean(search.value.trim()));
    $("clear-find").hidden = !search.value;
    for (const button of buttons) button.hidden = !match(button);
    $("no-settings").hidden = buttons.some(button => !button.hidden);
  }
  function clearSearch() { search.value = ""; filter(); }
  search.oninput = filter;
  search.onkeydown = event => {
    if (event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      buttons.find(button => !button.hidden)?.click();
    }
  };
  $("clear-find").onclick = () => { clearSearch(); search.focus(); };

  function layout() {
    const focus = document.activeElement, narrow = compact.matches, listOnly = narrow && categoriesOnly;
    page.dataset.mode = narrow ? "compact" : "split";
    nav.hidden = narrow && !listOnly;
    detail.hidden = listOnly;
    closeNav.hidden = !listOnly;
    back.hidden = !report && !narrow;
    back.title = report ? "Back to About" : "Back to Settings";
    back.setAttribute("aria-label", back.title);
    title.textContent = report?.heading || section(selected).getAttribute("aria-label");
    version.hidden = !appVersion || selected.dataset.category !== "about" || !!report;
    for (const button of buttons) {
      if (button === selected) button.setAttribute("aria-current", "page"); else button.removeAttribute("aria-current");
      const panel = section(button);
      panel.hidden = panel.inert = button !== selected || !!report || listOnly;
    }
    preview.hidden = footer.hidden = !report;
    if (nav.hidden && nav.contains(focus)) title.focus({ preventScroll: true });
    else if (focus === closeNav && closeNav.hidden) closeDetail.focus({ preventScroll: true });
    else if ((focus === back && back.hidden) || (listOnly && detail.contains(focus)))
      (selected.hidden ? search : selected).focus({ preventScroll: true });
    appUpdate.show(aboutShown());
    onAbout();
  }
  function choose(button) {
    const target = match(button), changed = selected !== button, fromSearch = !!search.value;
    if (report?.saving) return;
    leaveReport();
    selected = button; categoriesOnly = false;
    clearSearch(); layout();
    if (changed || fromSearch) section(selected).scrollTop = 0;
    if (target?.id === "app-update-result") appUpdate.check.focus({ preventScroll: true });
    else if (target && target !== section(button)) {
      target.dataset.jump = "";
      target.tabIndex = -1; target.focus({ preventScroll: true }); target.scrollIntoView({ block: "center" });
    } else if (compact.matches || fromSearch) title.focus({ preventScroll: true });
    if (aboutShown()) void loadProblems();
  }
  compact.addEventListener("change", () => {
    if (page.hidden) return;
    const wasAbout = aboutShown();
    categoriesOnly = compact.matches && !report && !!search.value && !detail.contains(document.activeElement);
    if (compact.matches && !categoriesOnly) clearSearch();
    layout();
    if (!wasAbout && aboutShown()) void loadProblems();
  });
  function open() {
    restoreBoard = captureBoard();
    page.hidden = false;
    $("workspace").hidden = true;
    document.querySelector(".search-box").inert = true;
    document.querySelector(".skip").inert = true;
    gear.setAttribute("aria-pressed", "true");
    gear.title = "Close settings";
    categoriesOnly = compact.matches;
    onOpen();
    appUpdate.prime();
    layout();
    (categoriesOnly ? selected : closeDetail).focus({ preventScroll: true });
    if (aboutShown()) void loadProblems();
  }
  function close(restore = true) {
    if (report?.saving) return false;
    leaveReport();
    problemRead++; latest = undefined; feedback("defaults-result");
    page.hidden = true;
    const workspace = $("workspace");
    workspace.hidden = false;
    // Showing the board restarts the cards' entrance animation. Measure their resting positions, not the initial lift.
    for (const animation of workspace.getAnimations({ subtree: true })) if (animation.animationName === "rise") animation.finish();
    document.querySelector(".search-box").inert = false;
    document.querySelector(".skip").inert = false;
    gear.setAttribute("aria-pressed", "false");
    gear.title = "Open settings";
    appUpdate.show(false);
    clearSearch(); onAbout();
    restoreBoard?.(); restoreBoard = null;
    onClose();
    if (restore) gear.focus({ preventScroll: true });
    return true;
  }
  gear.onclick = () => page.hidden ? open() : close();
  for (const button of page.querySelectorAll("[data-close-settings]")) button.onclick = () => close();
  back.onclick = () => {
    if (report) { endReport(); return; }
    leaveReport();
    categoriesOnly = true; clearSearch(); layout();
    selected.focus({ preventScroll: true });
    selected.scrollIntoView({ block: "nearest" });
  };
  function find() {
    if (report && (report.saving || compact.matches)) return;
    if (compact.matches) {
      leaveReport();
      categoriesOnly = true; layout();
    }
    search.focus(); search.select();
  }
  function escape() {
    if (search.value) { clearSearch(); search.focus(); }
    else if (report) endReport();
    else close();
  }

  function block(symbol, heading, note, content) {
    return element("section", { class: "block" }, element("div", { class: "block-head" }, icon(symbol),
      element("div", {}, element("h3", {}, heading), note && element("p", {}, note))), element("div", { class: "group-content" }, content));
  }
  function discard(id) {
    const token = revision;
    if (id) post("problems/discard", { id }).catch(() => {
      if (token === revision && aboutShown()) feedback("problem-feedback", "The previous report preview could not be closed.", true);
    });
  }
  function leaveReport(saved = false) {
    revision++;
    feedback("problem-feedback"); feedback("perf-message");
    if (report && !saved && !report.saving) discard(report.id);
    report = null; preview.replaceChildren();
  }
  function endReport(saved = false) {
    if (!report || report.saving) return;
    const { origin, kind } = report;
    leaveReport(saved); layout();
    const target = origin.disabled ? (!$("retry-problems").hidden ? $("retry-problems") : $("recordProblems")) : origin;
    target.focus({ preventScroll: true });
    if (saved) {
      const id = kind === "problem" ? "problem-feedback" : "perf-message";
      feedback(id, kind === "clear" ? "Saved measurements cleared." :
        kind === "problem" ? "Troubleshooting report saved on this computer." : "Performance report saved on this computer.");
      $(id).scrollIntoView({ block: "nearest" });
    }
  }
  async function review(kind, origin) {
    if (report || $("about").querySelector('[aria-busy="true"]')) return;
    const token = ++revision, problem = kind === "problem", clear = kind === "clear", message = problem ? "problem-feedback" : "perf-message";
    feedback(message, clear ? "" : "Preparing the report…");
    origin.setAttribute("aria-busy", "true");
    try {
      const data = clear ? {} : await post(problem ? "problems/preview" : "performance/preview");
      if (revision !== token || !aboutShown()) { discard(data.id); return; }
      const view = problem ? reviewProblemReport(data.text, $("recordPerformance").checked) : null;
      const heading = view?.heading || (clear ? "Clear saved measurements?" : "Review performance report");
      const nodes = [];
      if (clear) {
        nodes.push(block("performance", heading, "", "This removes performance measurements only. It does not remove preferences or Copilot records."));
      } else {
        nodes.push(element("div", {}, view && element("p", {}, element("strong", {}, view.incident), view.summary),
          element("p", { class: "note" }, `${view?.included || "Performance measurements only."} One JSON file. Nothing is uploaded.`),
          element("p", { class: "note" }, "No session text, titles, prompts, paths or crash dumps.")),
        element("details", {}, element("summary", {}, "Show exact file contents"), element("pre", { id: "file-text" }, data.text)));
        if (view) nodes.push(block("logs", "Problem records", view.info,
          element("ul", {}, view.events.map(line => element("li", {}, line)))),
          block("performance", view.coverage.title, "Only existing saved measurements are used.", element("p", { class: "note" }, view.coverage.detail)));
        else {
          const range = data.intervals ? ` From ${new Date(data.start).toLocaleString()} to ${new Date(data.end).toLocaleString()}.` : "";
          const counts = `${data.intervals} saved ${data.intervals === 1 ? "interval" : "intervals"} and ${data.samples} ${data.samples === 1 ? "sample" : "samples"}.`;
          nodes.push(block("performance", "Performance on this computer", "All retained intervals for this build, with runs and window states kept separate.",
            element("p", {}, element("strong", {}, counts), `${range} Version ${data.build}, ${(data.bytes / 1024).toFixed(1)} KiB.`)));
        }
      }
      feedback(message); feedback("save-feedback");
      $("report-summary").textContent = view?.footer || (clear ? "Only performance measurements will be removed." :
        "Saved files do not expire. Clear saved measurements does not remove them.");
      preview.replaceChildren(...nodes);
      report = { kind, heading, origin, id: data.id };
      preview.dataset.report = kind;
      save.textContent = clear ? "Clear measurements" : "Choose save location";
      save.className = clear ? "action danger" : "action primary";
      save.disabled = false;
      layout(); preview.scrollTop = 0;
      (clear ? cancel : preview).focus({ preventScroll: true });
    } catch (error) {
      if (token === revision) {
        const conflict = problem && error.status === 409;
        if (conflict) showProblems(null);
        feedback(message, conflict ? "The report was not opened." : "The report could not be prepared. Try again.", true);
        $(message).scrollIntoView({ block: "nearest" });
      }
    } finally { origin.removeAttribute("aria-busy"); }
  }
  for (const [id, kind] of [["review-problems", "problem"], ["perf-export", "performance"], ["perf-clear", "clear"]])
    $(id).onclick = event => void review(kind, event.currentTarget);
  cancel.onclick = () => endReport();
  save.onclick = async () => {
    if (!report || report.saving) return;
    const active = report, { kind, id } = active;
    active.saving = true; save.disabled = cancel.disabled = back.disabled = true;
    nav.inert = gear.disabled = closeDetail.disabled = true;
    feedback("save-feedback", kind === "clear" ? "Clearing…" : "Waiting for a save location…");
    try {
      const result = await post(kind === "problem" ? "problems/export" : kind === "clear" ? "performance/clear" : "performance/export", id ? { id } : {});
      if (active !== report) return;
      if (result.saved || result.cleared) { active.saving = false; endReport(true); }
      else feedback("save-feedback", "Save cancelled. No file was saved.");
    } catch {
      if (active !== report) return;
      if (kind === "performance") save.disabled = true;
      feedback("save-feedback", kind === "clear" ? "The saved measurements could not be cleared." :
        kind === "performance" ? "The performance report was not saved. Cancel and review it again." : "The report could not be saved. Try another location.", true);
    } finally {
      active.saving = false;
      cancel.disabled = back.disabled = false;
      nav.inert = gear.disabled = closeDetail.disabled = false;
      if (active === report) {
        if (kind !== "performance" || !$("save-feedback").classList.contains("error")) save.disabled = false;
        (save.disabled ? cancel : save).focus({ preventScroll: true });
      }
    }
  };
  return { render, close, find, escape, aboutShown, problemsChanged, appUpdateChanged: appUpdate.refresh, get open() { return !page.hidden; } };
}
