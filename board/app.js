import { activityBlocks, cardPlace, compareFilterNames, costTotal, filterOrder, isRemote, laneOf, matchesFilters, pullDetails, pullDisplayState, pullMark, readyPlacement, requestOf, towerLabel } from "./board-model.js";
import { choiceValue, cliNote, customValue, durationText, restoreDefaults, rowNote, rows as timingRows, rowView } from "./timing-rows.js";
import { boardUpdates, copyText, feedbackText, retryOutcome, stillWaitingText, updateTiming } from "./board-updates.js";
import { anchorShift, headingOffset, readingOrder } from "./scroll-anchor.js";
import { createRendererOps, performanceView } from "./performance-view.js";

// Item 10 measures drawing, update and input acknowledgement, long tasks and search here only while recording is on, and fills
// About > Performance on this computer. No idle frame loop, hidden drawing or board republish for samples. See docs/ux/performance.md.
(() => {
  const $ = id => document.getElementById(id);
  const lanes = { needs: "Needs you", failed: "Failed", stopped: "Stopped", working: "Working", done: "Finished", waiting: "Waiting on others", unknown: "Status not confirmed", quiet: "Quiet", archive: "Can be archived" };
    // Quiet sits immediately above Can be archived, the last work status; Snoozed and Dismissed are hidden groups below them.
    const groups = { needs: lanes.needs, ready: "Ready to merge", failed: lanes.failed, stopped: lanes.stopped, pinned: "Pinned", working: lanes.working, done: lanes.done, waiting: lanes.waiting, unknown: lanes.unknown, quiet: lanes.quiet, archive: lanes.archive, snoozed: "Snoozed", dismissed: "Dismissed" };
  const everyday = new Set(["needs","working","done","waiting"]);
    const rowOf = key => timingRows.find(row => row.key === key);
  const duration = (n, unit) => `${n} ${unit}${n === 1 ? "" : "s"}`;
  const groupTips = prefs => ({ all: "Every session on the board.", needs: "A question, permission request, or plan is waiting for you.",
    pinned: "Sessions you pinned for quick access.", working: "A turn or background command is running.",
    ready: "Your pull requests with auto-merge off. Only confirmed-ready requests count as ready.",
    done: `Completed turns stay here for ${durationText(rowOf("finishedHours"), prefs.finishedHours ?? 24)} from completion, even after you open them. New work takes priority.`,
    waiting: "This session's own pull request is open, or work is waiting for someone else.", failed: "The session stopped with an error.",
    stopped: "The response stopped before it finished. Open the session in Copilot to resume or dismiss it.", quiet: "No recent activity needs your attention, and nothing suggests archiving it yet.",
    unknown: "Control Tower can't tell what this session is doing.", archive: `The pull request is closed or merged${prefs.archiveDays === null ? "" : `, or the session has been idle for over ${durationText(rowOf("archiveDays"), prefs.archiveDays ?? 3)}`}. Review before archiving.`,
    snoozed: "Sessions you hid until later.", dismissed: "Sessions you hid until their status changes." });
  const hints = { needs: "Newest request first", pinned: "Kept near the top", archive: "Review in Copilot", dismissed: "Restore to show on the board" };
  const kindLabels = { failed: "Failed earlier", asked: "Asked a question", permission: "Requested permission", plan: "Requested plan approval", stopped: "Stopped mid-turn", finished: "Finished a turn", "pull-request": "Pull request changed" };
  const actionLabels = { "open-session": "Open session", "open-pr": "Open pull request", "open-comment": "Open the comment", "open-branch": "Open branch", "open-folder": "Open terminal here", "copy-resume": "Copy resume command", "copy-link": "Copy link", "copy-folder": "Copy folder path", "copy-pr": "Copy pull request URL", "copy-branch": "Copy branch URL" };
  const blockers = {
    "pr-number": "The pull request number was not recorded.", "pr-address": "Control Tower could not work out the web address of this pull request.",
    remote: "This session runs on another computer.", "unknown-app": "Control Tower cannot tell which Copilot app ran this session.",
    "unknown-computer": "The session record does not say which computer ran it.", "folder-missing": "The folder is not on this computer.",
    "no-windows-terminal": "Install Windows Terminal to open folders from here.", "no-terminal": "No terminal app was found on this computer.",
    checking: "Checking the folder.", "no-git": "Install Git to open branches from here.", "no-github": "This folder is not linked to a GitHub repository.",
    "no-gh": "Install GitHub CLI to open branches from here.", "branch-name": "This branch name cannot be opened from here.",
    "not-pushed": "This folder has no record of this branch on GitHub.",
    "duplicate-record": "Copilot's records list this session more than once, so Control Tower cannot tell which one to open. Open it from the Copilot app.",
  };
  const why = (card, action) => blockers[card?.reasons?.[action]] || "";
  const themes = new Set(["light", "dark", "breeze"]);
  const folded = new Set(["archive", "quiet", "dismissed", "snoozed"]);
  const count = new Intl.NumberFormat();
  const tokens = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 });
  const costHelp = "Copilot records charges for model calls. This total adds the recorded charges for this session. 100 AI credits equal $1.";
  const idsOnly = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;
  const state = { board: null, byId: new Map(), pins: new Set(), events: [], status: "all", locations: new Set(), projects: new Set(), chats: false, query: "", withPr: false, connected: false, loaded: false, detail: null };
  const cards = new Map(), pullNodes = new Map(), eventRows = new Map(), sections = new Map(), filters = new Map();
  const pinKey = id => `pinned:${id}`;
  const readySessionLink = id => sections.get("ready").list.querySelector(`[data-related="${CSS.escape(id)}"]`);
  const pinDestinations = new Map();
  const folds = new Map(), searchFolds = new Map(), pending = new Set(), returnTo = new WeakMap();
  let detailSignature, projectSignature, pendingToast, toastTimer, clock, frame, pressing = false, drawPending = false, boardError = false, boardDrawn = false, loadingDrawn = false;
  let paletteIndex = 0, paletteIds = [], paletteSignature = null;
  const updates = { open: false, disconnected: false, invalid: false, lastValidAt: 0, recovered: [], requestFailure: false, retrying: false, waiting: false, resolvedProblem: null };
  let updatesView = boardUpdates(null), updatesTipTimer, updatesWaitTimer, restoringFocus = false;
  const mac = /mac/i.test(navigator.userAgentData?.platform || navigator.platform);
  const shortcut = keys => `${mac ? "\u2318" : "Ctrl"} ${keys}`;
  let wide = false, boardPattern = null;
  // Board window timings are kept only while recording is on; a saved off choice measures nothing here.
  const perf = { ops: createRendererOps(), poll: 0, flush: 0, observer: null, signature: "", context: "", ackFrom: 0, ackDrawn: 0, ack: new MessageChannel(), inputPending: false, loading: false };
  perf.ack.port1.onmessage = () => { const from = perf.ackDrawn; perf.ackDrawn = 0; if (from) measure("render.ack", performance.now() - from); };
  const recording = () => state.board?.preferences?.recordPerformance !== false && Boolean(state.board);
  const measure = (kind, ms, extra) => { if (recording()) perf.ops.add(kind, ms, extra); };
  function searchState() { return { controller: null, timer: null, status: "", rows: new Map() }; }
  const boardSearch = searchState(), sessionSearch = searchState();

  function element(tag, attributes = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(attributes)) {
      if (value !== undefined && value !== null && value !== false) node.setAttribute(key, value === true ? "" : value);
    }
    for (const child of children.flat(Infinity)) if (child != null && child !== false) node.append(child);
    return node;
  }
  const prBase = "M6 8v9M4 5.5a2 2 0 1 0 4 0 2 2 0 0 0-4 0m0 14a2 2 0 1 0 4 0 2 2 0 0 0-4 0";
  const svgPaths = {
    info: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM12 11v6m0-10v.1", collection:"M3 4h7v7H3zM14 4h7v7h-7zM3 15h7v6H3zM14 15h7v6h-7z",
    gear: "m10 3-.5 2-2 .9-1.9-.6-2 3.4 1.5 1.4v2.6L3.6 14l2 3.5 2-.6 2 .9.4 2.2h4l.5-2.2 2-.9 2 .6 2-3.5-1.6-1.3v-2.6l1.5-1.4-2-3.4-1.9.6-2-.9L14 3zm5 8.5a3 3 0 1 1-6 0 3 3 0 0 1 6 0z",
    bell: "M5 16h14l-2-3V9a5 5 0 0 0-10 0v4zM10 19a2 2 0 0 0 4 0M12 2v2",
    goto: "M3 5v5a3 3 0 0 0 3 3h14m-6-6 6 6-6 6", more: "M4 12h1m6.5 0h1m6.5 0h1", play: "m7 4 13 8-13 8z",
    project: "M9 3h6v5H9zM3 16h6v5H3zM15 16h6v5h-6zM12 8v4M6 16v-4h12v4", child: "M5 3v9a4 4 0 0 0 4 4h10m-5-5 5 5-5 5",
    cloud: "M6 19a4 4 0 0 1-1-7.9A7 7 0 0 1 18.5 9 5 5 0 0 1 18 19z", repository: "M5 4h14v16H7a2 2 0 0 1-2-2zm0 12h14M9 7h6",
    menu: "M3 6h18M3 12h18M3 18h18", filters: "M4 6h16M7 12h10M10 18h4", find: "M16 16l5 5M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0z", close: "m6 6 12 12M18 6 6 18",
    needs: "M12 8v5m0 3.5v.01M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z",
    inbox: "M3 13h5l1.5 3h5L16 13h5M5.5 5h13L21 13v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-6z",
    pin: "M9 3h6M10 3v6l-3 4h10l-3-4V3M12 13v8", chevron: "m9 5 7 7-7 7",
    pr: `${prBase}m12 0a2 2 0 1 0 4 0 2 2 0 0 0-4 0M18 17V9a3 3 0 0 0-3-3h-3m3-3-3 3 3 3`,
    "pr-draft": `${prBase}m12 0a2 2 0 1 0 4 0 2 2 0 0 0-4 0M18 14v1M18 9v1M18 4v1`,
    "pr-closed": `${prBase}m12 0a2 2 0 1 0 4 0 2 2 0 0 0-4 0M18 17v-5M16 4l4 4m0-4-4 4`,
    "pr-merged": `${prBase}m12-4a2 2 0 1 0 4 0 2 2 0 0 0-4 0M6 8c0 4 4 7.5 10 7.5`,
    "mark-passed": "m5 12.5 4.5 4.5L19 7.5",
    "mark-failing": "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM9.2 9.2l5.6 5.6M14.8 9.2l-5.6 5.6",
    "mark-running": "M20.5 12a8.5 8.5 0 1 1-4.6-7.55",
    "mark-none": "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM8 12h8",
    "mark-warning": "M12 4 2.5 20h19zM12 10v4.5M12 17.5v.01",
    refresh: "M20 5v5h-5m5 0a8 8 0 1 0-1 7", snooze: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zm-9-5v5l3 2",
    restore: "M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11",
    dismiss: "M3 3l18 18M10.6 6.1A9.8 9.8 0 0 1 12 6c5 0 8.5 4 9.5 6-.4.9-1.2 2.1-2.3 3.2M6.6 7.6C4.6 8.9 3.2 10.7 2.5 12c1 2 4.5 6 9.5 6 1.6 0 3-.4 4.3-1M9.9 9.9a3 3 0 0 0 4.2 4.2",
    link: "M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1",
    terminal: "m5 7 5 5-5 5M12 17h7", chat: "M3 4h18v13H9l-5 4v-4H3z", folder: "M3 6h7l2 2h9v12H3z", copy: "M8 8h12v13H8zM16 5V3H4v13h1",
    theme: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zm0 0v18M3 12h18", list: "M5 4h14v16H5zM9 9h6M9 13h6M9 17h3", window: "M3 5h18v14H3zM3 9h18",
    model: "M8 8h8v8H8zM10 4v4M14 4v4M10 16v4M14 16v4M4 10h4M4 14h4M16 10h4M16 14h4",
  };
  function icon(name) {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg"), path = document.createElementNS(ns, "path");
    for (const [key, value] of Object.entries({ viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "1.65", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true", class: `symbol ${name}` })) svg.setAttribute(key, value);
    path.setAttribute("d", svgPaths[name]);
    svg.append(path);
    return svg;
  }
  // The first line of a tooltip names the button; later lines explain what it does.
  const btn = (cmd, label, cls, ...children) => element("button", { type: "button", "data-cmd": cmd, class: cls, title: label, "aria-label": label.split("\n")[0] }, ...children);
  const text = (node, value) => { if (node.textContent !== String(value)) node.textContent = value; };
  const attr = (node, key, value) => { if (node.getAttribute(key) !== String(value)) node.setAttribute(key, value); };
  const visible = (node, show) => { if (node.hidden === Boolean(show)) node.hidden = !show; };
  const nameOf = (card, fallback) => [card?.name, fallback].find(value => value && !idsOnly.test(value)) || "Unnamed session";
  const allowed = (card, action) => Object.hasOwn(actionLabels, action) && card?.actions?.[action] === true;
  const hidden = card => Boolean(card.hidden || card.dismissed);
  const latest = card => Math.max(card.lastActivityAt || 0, card.lastUpdatedAt || 0);
  const source = card => ({ desktop: "Copilot app", cli: "Copilot CLI" })[card.source] || "Not known";
  // The snooze length reads "for 15 minutes" or "until tomorrow", so callers do not add their own preposition.
  const snoozeTime = () => { const h = state.board?.preferences?.snoozeHours ?? 1; return h === "tomorrow" ? "until tomorrow" : `for ${durationText(rowOf("snoozeHours"), h)}`; };
  const modelName = value => value?.toLowerCase() === "auto" ? "Auto" : value || "Not recorded";
  const efforts = { low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Maximum" };
  const effortName = value => efforts[String(value).toLowerCase()] || value;
  function message(card) {
    const req = requestOf(card);
    if (laneOf(card) === "needs" && req) {
      if (req === card.permission) return req.text || card.reason || "Permission requested";
      return req.text || card.reason || "An answer is requested.";
    }
    // A pull request action, such as a failed required check, says what to do instead of the session's last message.
    if (laneOf(card) === "needs") return card.reason;
    if (laneOf(card) === "failed") return card.failure?.summary || card.reason || card.lastText;
    return card.lastText || card.reason || "";
  }
  // A card shows its cost only when Copilot recorded a charge; Details explains a missing one.
  function costChip(cost) {
    if (!(cost?.pricedCalls > 0) || !Number.isFinite(cost.dollars)) return null;
    const calls = total => `${count.format(total)} model ${total === 1 ? "call" : "calls"}`;
    const used = [["input", "input"], ["output", "output"], ["cacheRead", "read from cache"]].filter(([key]) => cost[key] > 0).map(([key, label]) => `${tokens.format(cost[key])} ${label}`);
    const models = cost.models || [], listed = models.slice(0, 6), more = models.length - listed.length;
    const tip = [`Cost of this session's ${calls(cost.calls)}`, `Total: ${costTotal(cost)}`, used.length ? `Tokens: ${used.join(", ")}` : "",
      ...listed.map(model => `${model.model || "Model not recorded"}: ${costTotal(model,cost)}`), more > 0 ? `and ${more} more ${more === 1 ? "model" : "models"}` : "",
      cost.pricedCalls < cost.calls ? `${count.format(cost.pricedCalls)} of ${calls(cost.calls)} have a recorded charge.` : ""].filter(Boolean).join("\n");
    return element("span", { class: "cost-chip", "data-part": "cost", title: `${tip}\n\n${costHelp}` }, element("span", { class: "visually-hidden" }, "Cost so far "), costTotal(cost));
  }
  function cardModel(card) {
    const shown = card.lastResponseModel || card.selectedModel;
    if (!shown) return null;
    const effort = card.reasoningEffort ? effortName(card.reasoningEffort) : "";
    const tip = [card.lastResponseModel ? `Last response: ${card.lastResponseModel}` : "", card.selectedModel ? `Selected model: ${modelName(card.selectedModel)}` : "",
      effort ? `Reasoning effort: ${effort}` : ""].filter(Boolean).join("\n");
    return element("span", { class: "card-model", "data-part": "model", title: tip }, icon("model"),
      element("span", { class: "model-text" }, element("span", { class: "visually-hidden" }, "Model "), modelName(shown), effort ? ` · ${effort}` : ""));
  }
  function relative(at, mode) {
    const mins = Math.max(0, Math.floor((Date.now() - at) / 60000));
    const length = mins === 0 ? "under a minute" : mins < 60 ? `${mins} min` : mins < 1440 ? `${Math.floor(mins / 60)} h` : `${Math.floor(mins / 1440)} d`;
    return mode === "duration" ? `for ${length}` : mins === 0 ? "just now" : `${length} ago`;
  }
  function time(at, mode = "ago") {
    if (!Number.isFinite(at) || at <= 0) return null;
    const date = new Date(at);
    return element("time", { datetime: date.toISOString(), title: date.toLocaleString(), "data-at": at, "data-mode": mode }, relative(at, mode));
  }
  function updateClock() {
    if (document.hidden) return;
    document.querySelectorAll("time[data-at]").forEach(node => text(node, relative(+node.dataset.at, node.dataset.mode)));
    for (const node of document.querySelectorAll("[data-pull-checked]")) {
      const { pullChecked, checkedLine, tip } = node.dataset, lines = tip.split("\n");
      lines[+checkedLine] = `Checked ${relative(+pullChecked)}`;
      const next = lines.join("\n");
      if (next !== tip) {
        node.dataset.tip = next;
        if (node === tipOwner) showTip(node);
      }
    }
  }
  function statusLine(card) {
    const lane = laneOf(card), knownTime = lane !== "unknown" && (card.stateSince || (lane === "needs" && requestOf(card)?.at) || (lane === "working" && card.workingSince));
    const at = knownTime || (isRemote(card) ? card.lastUpdatedAt : latest(card));
    return element("span", { class: "state-line", "data-lane": lane }, element("i", { class: "dot", "aria-hidden": "true" }),
      isRemote(card) ? "Remote record" : lane === "stopped" ? card.reason : lanes[lane], at ? [" · ", knownTime ? null : "Last updated ", time(at, knownTime ? "duration" : "ago")] : null);
  }
  // A card repeats its status only in groups that can hold any status; elsewhere the group heading already says it.
  function cardStatus(card, group) {
    const lane = laneOf(card), req = requestOf(card), at = isRemote(card) ? card.lastUpdatedAt : latest(card);
    const kind = word => element("strong", { class: "request-kind" }, word);
    const label = ["pinned", "snoozed", "dismissed"].includes(group) ? [element("i", { class: "dot", "aria-hidden": "true" }), isRemote(card) ? "Remote record" : lane === "stopped" ? card.reason : lanes[lane]]
      : group === "needs" && req ? kind(req === card.permission ? "Permission" : req.kind === "plan" ? "Plan approval" : "Question")
      : group === "needs" && lane === "needs" ? kind("Pull request")
      : group === "stopped" && ["Interrupted", "Paused"].includes(card.reason) ? kind(card.reason)
      : isRemote(card) ? "Remote record" : null;
    const ago = at ? ["Last updated ", time(at)] : null;
    return element("span", { class: "state-line", "data-lane": lane }, label, label && ago ? " · " : null, ago);
  }
  function sourceTags(card) {
    if (card.source !== "cli") return null;
    return element("span", { class: "card-tags" }, element("span", { class: "card-tag", "data-part": "cli-tag", title: "Copilot CLI session\nPreview: Copilot CLI sessions are not fully tested, and opening one from here is not built yet." }, "CLI", element("small", {}, "Preview")),
      card.agency ? element("span", { class: "card-tag", "data-part": "agency-tag", title: "Agency\nThe session log shows paths in an Agency folder." }, "Agency") : null);
  }
  function sessionType(card) {
    const [glyph,label] = ({project:["project","Project"],workspace:["folder","Workspace session"],chat:["chat",card?.myCopilot ? "My Copilot" : "Chat"],cli:["terminal","Copilot CLI session"]})[card?.sessionKind] ||
      (card?.source === "cli" ? ["terminal","Copilot CLI session"] : card?.chat ? ["chat","Chat"] : ["info","Session type not confirmed"]);
    const projectId = card?.projectIds?.[0], parent = projectId && state.board?.projects?.find(p=>p.id === projectId);
    const auto = card?.automation, cloud = card?.executionLocation === "cloud";
    const tip = [label, projectId && (parent?.name ? `Child of ${parent.name}` : "Child of a Project"), auto && "Started by an automation", cloud && "Runs in the cloud"].filter(Boolean).join("\n");
    return element("button", { type:"button", class:"session-type", "data-tip":tip, "aria-label":tip, "data-cmd":"tip" }, projectId && icon("child"), icon(glyph), auto && icon("snooze"), cloud && icon("cloud"));
  }

  // Keep the focused control, native disclosures and unchanged text nodes in place on a live update.
  const part = node => node.nodeType === 1 ? node.id || node.dataset.part || node.dataset.related || node.dataset.cmd || "" : "";
  function morph(old, next) {
    if (old.nodeName !== next.nodeName) { old.replaceWith(next); return next; }
    if (old.nodeType === 3) { if (old.data !== next.data) old.data = next.data; return old; }
    for (const { name } of [...old.attributes]) if (!next.hasAttribute(name) && !(name === "open" && old.localName === "details") &&
        !(name === "aria-describedby" && old === tipOwner)) old.removeAttribute(name);
    for (const { name, value } of next.attributes) attr(old, name, value);
    let cursor = old.firstChild;
    for (const wanted of [...next.childNodes]) {
      const key = part(wanted);
      let existing = cursor;
      if (existing && part(existing) !== key) {
        existing = key ? [...old.childNodes].find(child => part(child) === key) : null;
      }
      if (existing && existing !== cursor) old.insertBefore(existing, cursor);
      if (existing) cursor = morph(existing, wanted).nextSibling;
      else old.insertBefore(wanted, cursor);
    }
    while (cursor) { const extra = cursor; cursor = cursor.nextSibling; extra.remove(); }
    return old;
  }
  function cached(cache, key, signature, build) {
    let record = cache.get(key);
    if (!record) { record = { node: build(), signature }; cache.set(key, record); }
    else if (record.signature !== signature) { record.node = morph(record.node, build()); record.signature = signature; }
    return record.node;
  }
  function holdHeight(node, height) {
    if (height) node.style.minHeight = `${height}px`;
    else node.style.removeProperty("min-height");
    return node;
  }
  function order(parent, nodes) {
    let cursor = parent.firstElementChild;
    for (const node of nodes) {
      if (node === cursor) cursor = cursor.nextElementSibling;
      else if (node.parentNode && parent.moveBefore && parent.isConnected === node.isConnected) parent.moveBefore(node, cursor);
      else parent.insertBefore(node, cursor);
    }
    while (cursor) { const extra = cursor; cursor = cursor.nextElementSibling; extra.remove(); }
  }
  function prIcon(state) {
    return icon(({ draft: "pr-draft", merged: "pr-merged", closed: "pr-closed" })[state] || "pr");
  }
  function checkIcon(checks) {
    return icon(`mark-${checks === "unknown" ? "warning" : checks}`);
  }
  function pullFact(checks, label) {
    return element("span", { class: "pr-fact", "data-checks": checks }, checkIcon(checks), label);
  }
  function prNode(card, full = false, pinned = "") {
    const pr = card.pr;
    if (!pr) return null;
    const status = pullDisplayState(pr), canOpen = allowed(card, "open-pr");
    const number = pr.number ? `#${pr.number}` : "PR";
    if (!full) {
      const checkedAt = pr.mark?.checkedAt, reason = canOpen ? "" : why(card, "open-pr");
      const view = pullMark(pr, { pinned, checked: checkedAt > 0 ? relative(checkedAt) : "", canOpen, reason });
      const check = view.icon ? checkIcon(view.icon) : null;
      if (check) { check.classList.add("pr-check"); check.dataset.checks = view.icon; }
      return element(canOpen ? "button" : "span", {
        type: canOpen ? "button" : null, "data-cmd": canOpen ? "open-pr" : null, class: canOpen ? "pr-link" : "pr-text",
        tabindex: canOpen ? null : 0, role: canOpen ? null : "img", "data-part": "pr-mark", "data-state": view.state || null,
        "aria-label": view.name, "data-tip": view.tip.join("\n"), "data-pull-checked": view.checkedLine == null ? null : checkedAt, "data-checked-line": view.checkedLine
      }, prIcon(status), number,
      view.word ? element("span", { class: "pr-word", "data-tone": view.tone || null }, view.word) : null,
      check ? element("span", { class: "pr-checks" }, check) : null);
    }
    const title = pr.mark?.status === "fresh" && pr.mark.title || pr.title;
    const heading = `Pull request${pr.number ? ` ${pr.number}` : ""}`, about = [title, status].filter(Boolean).join(" · ");
    const label = `${number}${title ? ` ${title}` : ""}${status ? ` · ${status}` : ""}`, args = [prIcon(status), label];
    if (!canOpen) {
      return element("span", { class: "pr-text", title: [heading, about, why(card, "open-pr")].filter(Boolean).join("\n"), "data-part": "pr-text", "data-state": status || null }, ...args);
    }
    const node = btn("open-pr", [`Open ${heading.toLowerCase()}`, about].filter(Boolean).join("\n"), "pr-link", ...args);
    if (status) node.dataset.state = status;
    return node;
  }
  function pinButton(card, cls = "icon-button pin-button") {
    const isPinned = state.pins.has(card.id);
    const node = btn("pin", isPinned ? "Unpin\nRemoves it from Pinned" : "Pin\nKeeps it near the top of the board until you unpin it", cls, icon("pin"));
    // A toggle keeps one name; aria-pressed tells assistive technology whether it is on.
    node.setAttribute("aria-label", "Pin");
    node.setAttribute("aria-pressed", String(isPinned));
    return node;
  }
  function titleButton(card, fallback, pattern) {
    const name = nameOf(card, fallback), cmd = allowed(card, "open-session") ? "open-session" : "details";
    return btn(cmd, `${cmd === "details" ? "Show details" : "Open session"}: ${name}`, "session-title", highlight(name, pattern));
  }
  function ownerLine(card) {
    if (!card.action?.owner) return null;
    // When the comment itself has no link, the pull request is the closest place to read it.
    const link = allowed(card, "open-comment") ? btn("open-comment", "Open the comment\nOpens the pull request comment in your browser", "fact-link", "Open the comment")
      : allowed(card, "open-pr") ? btn("open-pr", "Open pull request\nThe comment is on this pull request", "fact-link", "Open pull request") : null;
    return element("p", { class: "owner-line", "data-part": "owner" }, "Check who must answer this comment. ", link);
  }
  function cardNode(card, reason, group, mark, pinnedPull) {
    const lane = laneOf(card);
    const pinned = pinnedPull?.pending ? "checking" : pinnedPull?.stale ? "unconfirmed" : pinnedPull ? "ready" : "";
    const readyRow = pinned === "ready" ? pinnedPull : null;
    return element("article", { class: "card", "data-id": card.id, "data-lane": lane, "data-mark": mark },
      mark ? element("div", { class: "pin-head", "data-part": "pin-mark" }, element("span", { class: "pin-label" }, "Pinned"),
        element("span", { class: "pin-mark", "data-lane": mark }, lanes[mark])) : null,
      element("div", { class: "card-top" }, sessionType(card), element("h3", {}, titleButton(card, null, boardPattern)), sourceTags(card),
        group === "pinned" || hidden(card) || !state.pins.has(card.id) ? pinButton(card) : null),
      element("div", { class: "card-status" }, cardStatus(card, group), costChip(card.cost)),
      ownerLine(card),
      readyRow ? element("div", { class: "pr-row", "data-part": "ready-row", "data-lane": "done" }, element("i", { class: "dot", "aria-hidden": "true" }),
        element("strong", {}, "Ready to merge"), element("span", { class: "note" }, [`Pull request ${readyRow.number}`, readyRow.checks === "passed" && "all checks passed"].filter(Boolean).join(", "))) : null,
      reason && reason.label !== "Title" ? element("div", { class: "match-reason excerpt", "data-part": "match" },
        reason.hit ? btn("find-match", `${reason.label} message\nFind matching messages in this session`, "match-link",
          `${reason.label} message`, icon("chevron")) : element("strong", {}, reason.label),
        element("p", {}, highlight(reason.value, boardPattern))) :
        message(card) ? element("p", { class: "excerpt", "data-part": "message" }, message(card)) : null,
      element("div", { class: "card-foot", "data-part": "foot" },
        card.project ? element("span", { class: "project-name", title: card.project }, card.project) : null,
        prNode(card, false, pinned),
        element("div", { class: "card-actions", "data-part": "card-actions" }, cardModel(card),
          hidden(card) ? btn("restore", "Restore\nPuts it back on the board", "small-link", "Restore") : null,
          btn("details", `Show details: ${nameOf(card)}`, "details-link", "Details", icon("chevron")))));
  }
  function setupGroups() {
    const tips = groupTips({});
    for (const [id, label] of Object.entries({ all: "All", ...lanes })) {
      const n = element("b", { class: "filter-count" });
      const button = element("button", { type: "button", class: "filter", "data-filter": id, title: `${label}\n${tips[id]}` }, label, n);
      $("filters").append(button); filters.set(id, { button, n });
    }
    for (const [id, label] of Object.entries(groups)) {
      const n = element("b", { class: "count" }), list = element("div", { class: "card-list", id: `list-${id}` });
      const toggle = element("button", { type: "button", class: "group-toggle", "data-toggle": id, "aria-controls": list.id, title: `${label}\nShows or hides this group` },
        icon("chevron"), label, n);
      const heading = element("div", { class: "group-head" }, element("h2", {}, toggle), hints[id] || id === "ready" ? element("span", { class: "hint" }, hints[id] || "") : null);
      const empty = element("p", { class: "group-empty" }, id === "needs" ? "No unanswered requests." : "No sessions in this group.");
      const section = element("section", { class: "group", "data-group": id }, heading, list, empty);
      sections.set(id, { section, list, toggle, n, empty });
      $("groups").append(section);
    }
  }
  const searchable = card => [["Session name", card.name], ["Project", card.project], ["Branch", card.branch], ["Latest update", card.lastText],
    ["Status reason", card.reason], ["Question", card.question?.text], ["Permission", card.permission?.text],
    ["Pull request", card.pr?.number && `#${card.pr.number}`], ["Pull request", card.pr?.title], ["Last response model", card.lastResponseModel], ["Selected model", card.selectedModel]];
  const hasText = (card, q) => !q || searchable(card).some(([, value]) => value && String(value).toLowerCase().includes(q));
  const patternFor = q => q ? new RegExp(RegExp.escape(q), "iu") : null;
  function highlight(value, pattern) {
    if (!pattern) return value;
    const parts = []; let start = 0;
    for (const match of value.matchAll(new RegExp(pattern, "giu"))) {
      parts.push(value.slice(start, match.index), element("mark", {}, match[0])); start = match.index + match[0].length;
    }
    return [...parts, value.slice(start)];
  }
  function matchReason(card) {
    if (!boardPattern) return null;
    if (boardPattern.test(nameOf(card))) return { label: "Title" };
    if (!wide) return null;
    const hit = boardSearch.rows.get(card.id)?.hits[0];
    if (hit) return { label: hit.role, value: hit.excerpt, hit: true };
    for (const [label, value] of searchable(card)) {
      const match = value && boardPattern.exec(value);
      if (match) {
        const from = Math.max(0, match.index - 48), end = match.index + match[0].length + 88;
        return { label, value: (from ? "…" : "") + value.slice(from, end) + (end < value.length ? "…" : "") };
      }
    }
    return null;
  }
  function renderBoard() {
    const totals = { all: 0 }, grouped = Object.fromEntries([...sections.keys()].map(id => [id, []]));
    const filtered = Boolean(state.query || state.projects.size || state.locations.size || state.chats || state.withPr || state.status !== "all");
    // A ready row replaces only sessions without higher-priority local work; see "Ready to merge" in docs/ux/cards.md.
    const pulls = state.board.readyPulls?.items || [], ready = readyPlacement(pulls, state.byId, {pins:state.pins, hidden, lane:laneOf}), readySessions = ready.sessions;
    const pinnedPulls = new Map();
    for (const pull of ready.rows) {
      if (!(pull.status === "ready" || pull.previousStatus === "ready" && (pull.pending || pull.stale))) continue;
      for (const id of pull.sessionIds) if (state.pins.has(id)) pinnedPulls.set(id, pull);
    }
    const tips = groupTips(state.board.preferences || {});
    let found = 0, urgent = 0, missing = 0, partial = 0;
    const reasons = new Map(), marks = new Map();
    pinDestinations.clear();
    for (const card of state.board.cards) {
      const lane = laneOf(card), offBoard = hidden(card);
      if (lane === "needs" && !offBoard) urgent++;
      if (!matchesFilters(card,state)) continue;
      if (wide && state.query && (state.status === "all" || lane === state.status)) {
        const status = boardSearch.rows.get(card.id)?.status;
        if (status === "partial") partial++;
        if (status === "empty" || status === "unavailable") missing++;
      }
      const reason = matchReason(card);
      if (state.query && !reason) continue;
      if (reason) reasons.set(card.id, reason);
      if (!offBoard) { totals.all++; totals[lane] = (totals[lane] || 0) + 1; }
      if (state.status !== "all" && lane !== state.status) continue;
      found++;
      if (readySessions.has(card.id)) continue;
      const place = cardPlace(card, {pins:state.pins, hidden, lane:laneOf, ready});
      if (place.mark) marks.set(card.id, place.mark);
      grouped[place.group].push(card);
      if (place.status) grouped[place.status].push(card);
      if (place.group === "pinned") pinDestinations.set(card.id, place.status || "ready");
    }
    renderFilterOptions(found);
    grouped.ready = ready.rows.filter(p=>{
      const related = p.sessionIds.map(id=>state.byId.get(id)).filter(c=>c && !hidden(c) && matchesFilters(c,state));
      if ((state.projects.size || state.locations.size || state.chats || state.status !== "all") && !related.some(c=>state.status === "all" || laneOf(c) === state.status)) return false;
      return !state.query || boardPattern?.test(p.title) || wide && boardPattern?.test(`${p.repo} #${p.number}`) || related.some(c=>matchReason(c));
    });
    // The first scan has not finished, so a zero count would be wrong.
    const reading = state.board.loading === true;
    for (const [id, { n, button }] of filters) {
      text(n, reading ? "…" : totals[id] || 0); attr(button, "aria-pressed", id === state.status);
      attr(button, "title", `${lanes[id] || "All"}\n${tips[id]}`);
      visible(button, id !== "unknown" || totals.unknown || state.status === "unknown");
    }
    visible($("attention-mark"), urgent > 0);
    const unread = state.board.inbox?.unread ?? state.events.filter(i=>!i.read).length;
    const bell = `Notifications: ${count.format(unread)} unread, ${count.format(urgent)} ${urgent===1 ? "request" : "requests"} waiting for you`;
    attr($("activity-button"), "aria-label", bell); attr($("activity-button"),"title",bell);
    const title = urgent ? `(${urgent}) Control Tower` : "Control Tower";
    if (document.title !== title) document.title = title;
    for (const [id, { section, list, toggle, n, empty }] of sections) {
      const rows = grouped[id], show = rows.length > 0 || (!reading && everyday.has(id));
      visible(section, show);
      const expanded = state.query ? (searchFolds.get(id) ?? true) : folds.get(id) ?? (state.status === id || !folded.has(id));
      attr(toggle, "aria-expanded", expanded); text(n, rows.length);
      attr(toggle, "title", `${groups[id]}\n${tips[id]}\nClick to expand/collapse.`);
      if (id === "ready") {
        const confirmed = rows.filter(p=>p.status === "ready").length, checking=rows.filter(p=>p.pending).length, other=rows.length-confirmed-checking;
        text(n,confirmed); text(section.querySelector(".hint"),[other && `${other} not confirmed`,checking && `${checking} being checked`].filter(Boolean).join(", "));
        visible(empty,false); visible(list,show && expanded);
        const heights = new Map(rows.filter(p=>p.pending || p.stale).map(p=>[p.id,pullNodes.get(p.id)?.node.getBoundingClientRect().height]));
        order(list,expanded ? rows.map(p=>{
          const node=cached(pullNodes,p.id,JSON.stringify([p,p.sessionIds.map(id=>[state.byId.get(id)?.name,hidden(state.byId.get(id) || {})])]),()=>pullNode(p));
          return holdHeight(node, heights.get(p.id));
        }) : []);
        continue;
      }
      text(empty, filtered ? "No matches" : id === "needs" ? "No unanswered requests." : "No sessions in this group.");
      visible(list, show && expanded && rows.length); visible(empty, show && expanded && !rows.length);
      const sortTime = id === "needs" ? card => requestOf(card)?.at || card.stateSince || 0 : latest;
      if (show && expanded) rows.sort(id === "pinned" ? (a,b) => state.board.pinned.indexOf(a.id) - state.board.pinned.indexOf(b.id) : (a, b) => sortTime(b) - sortTime(a) || a.id.localeCompare(b.id));
      const pin = id === "pinned", heights = new Map();
      if (pin && show && expanded) for (const card of rows) {
        const pull = pinnedPulls.get(card.id);
        if (pull?.pending || pull?.stale) heights.set(card.id, cards.get(pinKey(card.id))?.node.getBoundingClientRect().height);
      }
      order(list, !show || !expanded ? [] : rows.map(card => {
        const mark = pin ? marks.get(card.id) : null, pinnedPull = pin ? pinnedPulls.get(card.id) : null;
        const node = cached(cards, pin ? pinKey(card.id) : card.id, JSON.stringify([state.pins.has(card.id), card, state.query, reasons.get(card.id), id, mark, pinnedPull]),
          () => cardNode(card, reasons.get(card.id), id, mark, pinnedPull));
        return pin ? holdHeight(node, heights.get(card.id)) : node;
      }));
      for (const node of list.children) if (node.draggable !== (id === "pinned")) node.draggable = id === "pinned";
    }
    for (const [key, {node}] of cards) {
      const id = node.dataset.id;
      if (!state.byId.has(id) || (key !== id && !state.pins.has(id))) cards.delete(key);
    }
    const pullIds = new Set(pulls.map(p=>p.id)); for (const id of pullNodes.keys()) if (!pullIds.has(id)) pullNodes.delete(id);
    renderSearchInfo(found, partial, missing);
    visible($("placeholder"), !found && !grouped.ready.length && (!state.query || reading));
    // The Copilot app switch applies only when its records were read, so only then can it explain an empty board.
    const appOff = state.board?.preferences?.appSessions === false && state.board?.desktopDbStatus === "ok" && !state.byId.size;
    if (!found) text($("placeholder"), reading ? "Reading sessions…" : appOff ? "Copilot app sessions are turned off. Turn them on in Board menu > Sessions."
      : filtered ? `No sessions match. ${emptyFilterHint()}` : "No sessions found on this computer.");
  }
  function pullNode(p) {
    const title = btn("open-pull",`Open pull request ${p.number}: ${p.title}`,"session-title",p.title);
    const related = p.sessionIds.map(id=>state.byId.get(id)).filter(c=>c && !hidden(c));
    return element("article",{class:"card ready-card","data-pull":p.id},element("div",{class:"card-top"},icon("pr"),element("h3",{},title)),
      p.status !== "ready" && !p.pending && !p.stale && element("p",{class:"ready-warning"},p.warning || "Cannot confirm this pull request is ready."),
      p.pending || p.stale ? element("p",{class:p.stale ? "card-status ready-warning" : "card-status"},
        p.pending ? "Checking current pull request status." : "Status unavailable. Open Board updates for details.")
        : element("div", { class: "pr-facts" },
          pullFact(p.checks === "passed" || p.checks === "none" ? p.checks : "unknown", { passed: "Checks passed", none: "No checks reported" }[p.checks] ?? "Checks not confirmed"),
          p.review === "approved" || p.review === "not-required" ? pullFact(p.review === "approved" ? "passed" : "none",
            `${p.review === "approved" ? "Approved" : "Approval not required"}${p.approvalCount == null ? "" : ` (${p.approvalCount})`}`) : pullFact("unknown", "Approvals not confirmed"),
          p.autoMerge === "off" ? pullFact("none", "Auto-merge off") : pullFact("unknown", "Auto-merge not confirmed")),
      element("div",{class:"card-foot"},element("span",{class:"pull-repo",tabindex:0,"data-tip":p.repo},p.repo),`#${p.number}`,
        related.length ? related.map(c=>element("button",{class:"details-link","data-cmd":"related","data-related":c.id,"data-tip":nameOf(c),"aria-label":`Session details: ${nameOf(c)}`},nameOf(c))) : "No related session on this computer."));
  }
  function emptyFilterHint() {
    const chip = $("filter-chips").firstElementChild;
    return chip ? `Remove ${chip.dataset.label} or clear all filters.` : state.status !== "all" ? "Choose All statuses." : "Clear your search.";
  }
  function renderFilterOptions(found) {
    const projectRows=state.board.projects || [], locations=state.board.locations || [], q=$("filter-search").value.trim().toLocaleLowerCase();
    const signature=JSON.stringify([projectRows,locations,[...state.projects],[...state.locations],state.chats,state.withPr,q]);
    text($("filter-count"),`Showing ${found} of ${state.board.cards.length} sessions.${!found ? ` ${emptyFilterHint()}` : ""}`);
    text($("membership-note"),state.board.projectMembershipIncomplete ? "Some Project links could not be confirmed. Project results may be incomplete." : "");
    if (projectSignature === signature) return;
    projectSignature=signature;
    let rowId=0;
    const choice=(item,kind,selected,repeated)=>{
      const box=element("input",{type:"checkbox",[`data-${kind}`]:item.id,checked:selected.has(item.id)});
      if (kind === "project") return element("label",{},box,item.name);
      const path=item.displayPath ?? item.path, type=({repository:"Repository",folder:"Folder",collection:"Collection"})[item.kind];
      const tip=`${type || "Location type not recorded"}: ${item.name}\nPath: ${path || "Not recorded"}\nRepository URL: ${item.repositoryUrl || "Not recorded"}`;
      const info=element("button",{type:"button","data-tip":tip,"data-cmd":"tip","aria-label":tip,class:"location-kind"},icon(({repository:"repository",folder:"folder",collection:"collection"})[item.kind] || "info"));
      box.id=`location-choice-${rowId++}`;
      // Approved order: checkbox, type icon, then name. The icon is a button, so it sits outside the label.
      const detail = repeated ? element("small",{},path || item.repositoryUrl || "Path not recorded") : null;
      return element("div",{class:"location-row"},box,info,element("label",{for:box.id},item.name,detail));
    };
    const selections = [];
    for (const [kind,list,selected,container] of [["project",projectRows,state.projects,"projects"],["location",locations,state.locations,"locations"]]) {
      const rows = new Map(list.map(row=>[row.id,row]));
      for (const id of selected) { const label=`${kind === "project" ? "Project" : "Location"}: ${rows.get(id)?.name || id}`; selections.push([kind,id,label]); }
      const sorted=[...list].sort(filterOrder);
      const options=[];
      for (const [i,item] of sorted.entries()) {
        if (!item.name.toLocaleLowerCase().includes(q)) continue;
        const repeated=kind==="location" && ((i>0 && !compareFilterNames(item,sorted[i-1])) ||
          (i+1<sorted.length && !compareFilterNames(item,sorted[i+1])));
        options.push(choice(item,kind,selected,repeated));
      }
      const el=$(container), focused=document.activeElement?.dataset[kind];
      el.replaceChildren(...options);
      if (!options.length) el.append(element("p",{class:"note"},q ? "No matching names." : "None recorded."));
      if (focused) [...el.querySelectorAll("input")].find(n=>n.dataset[kind]===focused)?.focus({preventScroll:true});
    }
    $("chats").checked=state.chats; $("with-pr").checked=state.withPr;
    if (state.chats) selections.push(["chats","","Type: Chats"]);
    if (state.withPr) selections.push(["pr","","With PR"]);
    $("filter-chips").replaceChildren(...selections.map(([kind,id,label])=>element("button",{type:"button",class:"quiet-button","data-chip":kind,"data-label":label,value:id,title:`Remove ${label} filter`,"aria-label":`Remove ${label} filter`},`${label} ×`)));
    visible($("filter-chips"),selections.length>0);
    text($("filter-count"),`Showing ${found} of ${state.board.cards.length} sessions.${!found ? ` ${emptyFilterHint()}` : ""}`);
  }
  function activityRow(item, card) {
    const request = ["asked","plan","permission"].includes(item.kind);
    return element("article", { class: "event", "data-id": item.id, "data-event": item.key, "data-read": item.read === true },
      element("div", { class: "event-top" }, element("span", { class: "event-kind" }, kindLabels[item.kind] || "Recorded activity"), time(item.at)),
      element("h3", {}, sessionType(card || item), " ", titleButton(card, item.title)),
      element("p", { class: "excerpt" }, item.text || ""),
      element("p", { class: "card-status" }, "Now: ", card ? statusLine(card) : "Status not confirmed"),
      request ? element("p", { class: "note" }, item.resolved ? "No longer pending" : card && laneOf(card) === "needs" ? "Waiting for your answer" : "Request status not confirmed") : null,
      card?.lastText && card.lastText !== item.text ? element("p", { class: "excerpt" }, `Latest: ${card.lastText}`) : null,
      element("div", { class: "event-foot" }, item.project || "", item.read ? element("span", { class: "read-state" }, "Read") : btn("read", "Mark this event read", "small-link", "Mark read"),
        btn("details", "Show event details", "details-link", "Details", icon("chevron"))));
  }
  function renderActivity() {
    const days=state.board?.preferences?.notificationDays ?? 7;
    text($("history-note"),`Keeps up to 1,000 notifications. Read items expire after ${days} ${days === 1 ? "day" : "days"}; unread items do not expire for age. Reading a request does not answer it.`);
    const unread = state.board.inbox?.unread ?? state.events.filter(i => !i.read).length;
    visible($("unread"), unread > 0); text($("unread"), unread);
    if (!$("activity").open) return;
    text($("activity-count"), `${count.format(unread)} unread`);
    $("activity").querySelector('[data-cmd="read-all"]').disabled = !unread;
    const retained = new Set();
    order($("events"), state.events.map(item => {
      const card = state.byId.get(item.id);
      retained.add(item.key);
      return cached(eventRows, item.key, JSON.stringify([item, laneOf(card), card?.reason, card?.name, card?.source,card?.chat,card?.lastText,card?.stateSince,allowed(card, "open-session")]), () => activityRow(item, card));
    }));
    for (const key of eventRows.keys()) if (!retained.has(key)) eventRows.delete(key);
    visible($("no-events"), !state.events.length);
  }
  function messageBlock(title, value, key) {
    if (!value) return null;
    const long = value.length > 360 || value.split("\n").length > 5;
    const preview = long ? `${value.slice(0, 330).split("\n").slice(0, 4).join("\n").trimEnd()}…` : value;
    return element("section", { class: "message-block", "data-part": key }, element("h3", {}, title), element("p", { class: "preview" }, preview),
      long ? element("details", { class: "full-text" }, element("summary", {}, "Full text"), element("p", {}, value)) : null);
  }
  function costSection(cost) {
    const models = (cost?.models || []).map(model => element("li", {},
      element("div", { class: "model-line" }, element("span", {}, model.model || "Model not recorded"), element("strong", {}, costTotal(model,cost))),
      element("p", { class: "note" }, [`${count.format(model.calls)} ${model.calls === 1 ? "call" : "calls"}`,
        ...[["input", "input tokens"], ["output", "output tokens"], ["cacheRead", "cached tokens read"], ["cacheWrite", "tokens written to cache"]]
          .filter(([key]) => Number.isFinite(model[key]) && (!key.startsWith("cache") || model[key] > 0)).map(([key, label]) => `${count.format(model[key])} ${label}`)].join(" · "))));
    const coverage = cost?.calls > 0 && Number.isFinite(cost.pricedCalls) ? `Cost available for ${count.format(cost.pricedCalls)} of ${count.format(cost.calls)} ${cost.calls === 1 ? "call" : "calls"}.` : "No charge information was recorded.";
    return element("section", { class: "cost-section", "data-part": "cost" },
      element("details", { class: "disclosure cost" }, element("summary", {}, icon("chevron"), "Cost so far", element("strong", {}, costTotal(cost))),
        element("p", { class: "coverage" }, coverage), models.length ? element("ul", { class: "models" }, models) : null),
      element("details", { class: "cost-help" }, element("summary", { title: "How is cost calculated?", "aria-label": "How is cost calculated?" }, "?"),
        element("p", {}, costHelp)));
  }
  function fact(label, value) { return value ? [element("dt", {}, label), element("dd", {}, value)] : []; }
  function pullDetailRows(view) {
    if (!view) return [];
    if (view.status === "first") return fact("Review and checks", ["Checking", element("small", { class: "fact-note" }, "Reading this pull request for the first time.")]);
    if (view.status === "unconfirmed") return fact("Review and checks", [pullFact("unknown", "Not confirmed"), element("small", { class: "fact-note" },
      "Status unavailable. Open Board updates for details.", view.checkedAt > 0 ? [" Last checked ", time(view.checkedAt), "."] : null)]);
    return [fact("Review", view.review), fact("Checks", pullFact(view.checkIcon, view.checks)),
      fact("Unresolved comments", view.unresolved), fact("Auto-merge", view.autoMerge)];
  }
  function facts(card) {
    const folder = card.displayFolder || card.localDirectory;
    const note = (action, value) => value && !allowed(card, action) ? why(card, action) : "";
    const branchNote = note("open-branch", card.branch), folderNote = note("open-folder", folder);
    // One reason that blocks both the branch and the folder is said once, under the folder.
    const shared = Boolean(branchNote) && branchNote === folderNote;
    const folderText = shared && card.reasons?.["open-folder"] !== "checking" ? `The branch and the folder cannot be opened from here. ${folderNote}` : folderNote;
    const copy = action => allowed(card, action) ? btn(action, actionLabels[action], "quiet-button fact-copy", icon("copy")) : null;
    const property = (action, value, text) => allowed(card, action) ? [btn(action, actionLabels[action], "fact-link", value || actionLabels[action]), copy(action.replace("open-", "copy-"))]
      : value ? [value, text ? element("small", { class: "fact-note" }, text) : null] : null;
    const sourceNote = card.duplicateRecords ? why(card, "open-session") : card.source === "cli" ? ["Preview: not fully tested.", card.agency ? "Agency means the session log shows paths in an Agency folder." : "",
      "Opening a Copilot CLI session from Control Tower is not built yet.", allowed(card, "copy-resume") ? "Copy resume command gives the command to continue it in a terminal." : ""].filter(Boolean).join(" ") : "";
    const pull = pullDetails(card.pr), checked = pull?.status === "fresh" && time(pull.checkedAt);
    return element("dl", { class: "facts", "data-part": "facts" }, fact("Location name", card.project), fact("Pull request", card.pr && [prNode(card, true), copy("copy-pr"),
      checked ? element("small", { class: "fact-note" }, "Checked ", checked, ".") : null]), pullDetailRows(pull),
      fact("Branch", property("open-branch", card.branch, shared ? "" : branchNote)),
      fact("Folder", property("open-folder", folder, folderText)),
      fact("Source", [source(card), card.source === "cli" && card.agency ? " · Agency" : null, sourceNote ? element("small", { class: "fact-note" }, sourceNote) : null]), fact("Location", isRemote(card) ? [card.executionLocation === "cloud" ? "Cloud" : "Remote", card.remoteHost ? ` · ${card.remoteHost}` : ""] : null),
      fact("Selected model", modelName(card.selectedModel)), fact("Reasoning effort", effortName(card.reasoningEffort)), fact("Last response", modelName(card.lastResponseModel)),
      fact("Mode", card.mode), fact("Last tool", card.tool), fact("Agent merge", card.agentMerge ? "On" : null));
  }
  function detailNode(card, item, history) {
    const req = requestOf(card), lane = laneOf(card);
    const title = element("h2", { id: "detail-title" }, allowed(card, "open-session") ? titleButton(card) : nameOf(card, item?.title));
    return element("div", { id: "detail-content", "data-id": state.detail.id },
      title, card ? statusLine(card) : element("p", { class: "note" }, "This session is no longer on the board. Its current status is not known."),
      card ? element("div", { class: "quick-actions", role: "group", "aria-label": "Session actions", "data-part": "actions" }, pinButton(card, "icon-button"),
        hidden(card) ? btn("restore", "Restore\nPuts it back on the board", "icon-button", icon("restore"))
          : btn("snooze", `Snooze ${snoozeTime()}\nHides it in Snoozed ${snoozeTime()}, then puts it back`, "icon-button", icon("snooze")),
        hidden(card) ? null : btn("dismiss", "Dismiss\nHides it in Dismissed until its status changes", "icon-button", icon("dismiss")),
        allowed(card, "copy-link") ? btn("copy-link", "Copy link\nCopies a link that opens this session in the Copilot app", "icon-button", icon("link")) : null,
        allowed(card, "copy-resume") ? btn("copy-resume", `Copy resume command\nCopies copilot --resume=${card.id} to continue it in a terminal`, "icon-button", icon("terminal")) : null) : null,
      card?.hidden ? element("p", { class: "note", "data-part": "hidden" }, card.dismissed ? "Dismissed until its status changes." : card.snoozedUntil ? `Snoozed until ${new Date(card.snoozedUntil).toLocaleString()}.` : "Hidden from the board.") : null,
      card ? messageBlock(lane === "needs" ? (!req ? "Pull request action" : req === card.permission ? "Permission request" : req.kind === "plan" ? "Plan for approval" : "Question") : lane === "failed" ? "Error" : "Latest update", message(card), "current") : null,
      req?.choices?.length && lane === "needs" ? element("div", { class: "choices" }, "Choices in the session:", element("ul", {}, req.choices.map(s => element("li", {}, s)))) : null,
      card ? facts(card) : null,
      item ? messageBlock(`Notification · ${kindLabels[item.kind] || "Earlier event"}`, item.text, "selected-event") : null,
      card ? costSection(card.cost) : null,
      element("details", { class: "disclosure history", "data-part": "history" }, element("summary", {}, icon("chevron"), "Recent activity", element("strong", {}, String(history.length))),
        history.length ? element("ol", {}, history.map(event => element("li", { "data-part": event.key }, element("div", { class: "event-top" }, kindLabels[event.kind] || "Recorded activity", time(event.at)),
          richActivity(event.rawText || event.text || "")))) : element("p", { class: "note" }, "No activity recorded.")));
  }
  function richActivity(value) {
    const blocks = activityBlocks(value), content = parts => parts.map(p => typeof p === "string" ? p : element(p.tag, {}, p.text));
    return element("div", {class:"activity-text"}, blocks ? blocks.map(b => b.rows ? element(b.tag,{start:b.start},b.rows.map(row=>element("li",{},content(row))))
      : b.tag === "pre" ? element("pre",{},element("code",{},b.text)) : element("p",{},content(b.parts))) : element("p",{},value));
  }
  function renderDetail() {
    if (!state.detail || !$("detail").open) return;
    const { id, key } = state.detail, card = state.byId.get(id), history = state.events.filter(i => i.id === id);
    const item = key ? history.find(i => i.key === key) || state.detail.item : null;
    const signature = JSON.stringify([id, key, card, state.pins.has(id), history, snoozeTime()]);
    if (detailSignature === signature) return;
    const next = detailNode(card, item, history);
    if (detailSignature == null) $("detail-content").replaceWith(next); else morph($("detail-content"), next);
    detailSignature = signature;
  }

  // Board updates: each source's own outcome, the update connection and the Check again request decide what the indicator says.
  // Background boards change text in place, so open explanations, focus and scroll stay where they are.
  function updatesClient() {
    const u = updates;
    return { boardError, mac, disconnected: u.disconnected, invalid: u.invalid, lastValidAt: u.lastValidAt, recovered: u.recovered, requestFailure: u.requestFailure, retrying: u.retrying, waiting: u.waiting, resolvedProblem: u.resolvedProblem };
  }
  function renderConnection() {
    // A source marked recovered by Check again stops counting as recovered once a later board shows a new problem for it.
    if (updates.recovered.length) {
      const raw = boardUpdates(state.board, { ...updatesClient(), recovered: [] });
      updates.recovered = updates.recovered.filter(source => !raw.problems.some(p => p.source === source));
    }
    const v = updatesView = boardUpdates(state.board, updatesClient()), button = $("connection");
    text($("updates-label"), v.label); attr(button, "data-severity", v.severity); attr(button, "aria-label", v.aria); attr(button, "aria-expanded", updates.open);
    attr($("updates-dot"), "class", `updates-dot${v.dot ? ` ${v.dot}` : ""}`); text($("updates-dot"), v.dotText);
    text($("updates-tiphead"), v.tip.head); text($("updates-tipsession"), v.tip.session); text($("updates-tippull"), v.tip.pull); text($("updates-tipaction"), v.tip.action);
    text($("updates-intro"), v.intro);
    visible($("updates-condition"), !v.conditionHidden); attr($("updates-condition"), "class", `updates-condition${v.severity === "error" ? " error" : ""}`);
    text($("updates-condition-title"), v.conditionTitle); text($("updates-condition-impact"), v.impact);
    for (const [id, badge, words, time, full, tone] of [["session", v.sbadge, v.stext, v.stime, v.sfull, v.sessionTone], ["pull", v.pbadge, v.ptext, v.ptime, v.pfull, v.pullTone]]) {
      text($(`updates-${id}badge`), badge); attr($(`updates-${id}badge`), "class", `updates-badge${tone ? ` ${tone}` : ""}`);
      text($(`updates-${id}text`), words); text($(`updates-${id}time`), time);
      const stamp = $(`updates-${id}time`); attr(stamp, "data-full", full); attr(stamp, "aria-label", [time, full].filter(Boolean).join(" "));
    }
    visible($("updates-problem"), v.problemShown); text($("updates-problem-summary"), v.problemSummary);
    text($("updates-reason"), v.problemReason); text($("updates-recovery"), v.problemRecovery);
    visible($("updates-db"), v.dbShown); text($("updates-db-reason"), recordsNote(state.board));
    [...$("updates-timing").querySelectorAll("p")].forEach((node, i) => text(node, v.timing[i]));
    visible($("updates-retry"), !v.retryHidden); $("updates-retry").disabled = v.retryDisabled; text($("updates-retry"), v.retryText);
    visible($("updates-copy"), !v.copyHidden); text($("updates-safety"), v.safety);
    text($("about-timing"), v.timing[1]); text($("about-last"), v.stime);
  }
  function renderSettings() {
    const board = state.board;
    applyEffects();
    if (themes.has(board?.theme) && !pending.has("theme")) {
      attr(document.documentElement, "data-theme", board.theme);
      for (const b of $("theme").children) attr(b,"aria-pressed",b.dataset.themeChoice === board.theme);
    }
    const tower = towerLabel(board?.appVersion);
    attr($("tower-mark"),"data-tip",tower.tip); attr($("tower-mark"),"aria-label",tower.name);
    if (!$("settings").open) return;
    const version = $("app-version");
    visible(version, Boolean(board?.appVersion));
    if (board?.appVersion) text(version, `Version ${board.appVersion}`);
    const prefs = board?.preferences || {};
    for (const b of $("theme").children) b.disabled = !board || pending.has("theme");
    $("alerts").disabled = !board || board.loading || pending.has("notifications");
    $("alerts").checked = board?.notificationsEnabled === true;
    for (const id of ["animateMoves","finishedAlerts","startAtLogin","quitOnClose","appSessions","cliSessions"]) {
      const input = $(id);
      input.disabled = !board || pending.has(`pref:${id}`);
      if (!input.disabled) input.checked = prefs[id] === true;
    }
    if (document.activeElement !== $("visualEffects") && !pending.has("pref:visualEffects")) $("visualEffects").value = prefs.visualEffects || "windows";
    $("visualEffects").disabled = !board;
    for (const id of ["needsSound","finishedSound"])
      if (document.activeElement !== $(id)) selectSound($(id), prefs[id] ?? "");
    renderTimingRows();
    text($("source-note"), recordsNote(board));
    visible($("perf"), Boolean(board));
    const record = $("recordPerformance");
    record.disabled = !board || pending.has("pref:recordPerformance");
    if (!record.disabled) record.checked = prefs.recordPerformance !== false;
  }
  // Each saved duration is a select of presets plus Custom; a row is rebuilt only when its saved value changes, and never while the person is choosing.
  const rowNodes = new Map();
  const savedOf = row => (row.kind === "timing" ? state.board?.timing : state.board?.preferences)?.[row.key];
  function timingRow(row) {
    const select = element("select", { id: row.key, "aria-describedby": `${row.key}-note ${row.key}-error` });
    const input = element("input", { type: "number", id: `${row.key}-custom`, step: "any", min: 0, hidden: true,
      "aria-label": `${row.label}, custom number of ${row.unit}s`, "aria-describedby": `${row.key}-note ${row.key}-error`, placeholder: `${row.unit}s` });
    const node = element("div", { class: "setting-row", "data-row": row.key },
      element("label", { for: row.key }, row.label, element("small", { class: "note", id: `${row.key}-note` }, rowNote(row))),
      element("div", { class: "setting-control" }, select, input),
      element("p", { class: "note setting-error", id: `${row.key}-error`, role: "alert" }));
    const entry = { node, select, input, signature: null, custom: false };
    select.onchange = () => {
      const choice = choiceValue(select.value);
      text($(`${row.key}-error`), "");
      entry.custom = Boolean(choice.custom); visible(input, entry.custom);
      if (choice.custom) { input.value = ""; input.focus(); } else void saveRow(row, choice.value);
    };
    const typed = () => {
      try { void saveRow(row, customValue(row, input.value)); }
      catch (error) { text($(`${row.key}-error`), `${error.message} The saved value is unchanged.`); }
    };
    input.onchange = typed;
    input.onkeydown = e => { if (e.key === "Enter") { e.preventDefault(); typed(); } else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); entry.custom = false; visible(input, false); entry.signature = null; text($(`${row.key}-error`), ""); renderTimingRows(); select.focus(); } };
    return entry;
  }
  function renderTimingRows() {
    for (const row of timingRows) {
      let entry = rowNodes.get(row.key);
      if (!entry) { entry = timingRow(row); rowNodes.set(row.key, entry); document.querySelector(`[data-rows="${row.group}"]`).append(entry.node); }
      entry.select.disabled = !state.board;
      const signature = JSON.stringify(savedOf(row) ?? row.def);
      if (entry.custom || signature === entry.signature) continue;
      entry.signature = signature;
      entry.select.replaceChildren(...rowView(row, savedOf(row) ?? row.def).options.map(o => element("option", { value: o.value, selected: o.selected }, o.label)));
    }
    text($("cli-note"), cliNote(state.board?.timing?.cliVisibleDays ?? rowOf("cliVisibleDays").def));
  }
  // Timings and duration preferences are saved through different routes; a rejected value shows the server's reason and the saved value stays.
  async function saveRow(row, value) {
    const lock = `timing:${row.key}`, entry = rowNodes.get(row.key);
    if (pending.has(lock)) return;
    pending.add(lock);
    try {
      receive(await post(row.kind === "timing" ? "timing" : "preferences", { [row.key]: value }));
      entry.custom = false; visible(entry.input, false);
      notify(`${row.label}: ${durationText(row, value)}.`);
    } catch (error) {
      entry.custom = false; visible(entry.input, false);
      text($(`${row.key}-error`), `${error.detail || "The value could not be saved."} The saved value is unchanged.`);
    } finally { entry.signature = null; pending.delete(lock); scheduleDraw(); }
  }
  // About says which Copilot database version was read and why a read failed, so a newer Copilot app can be diagnosed without logs.
  function recordsNote(board) {
    const version = Number.isInteger(board?.desktopDbVersion) ? `Database version ${board.desktopDbVersion}.` : "The database version could not be read.";
    const skipped = board?.desktopDbDuplicates || 0;
    switch (board?.desktopDbStatus) {
      case "ok": return [`Copilot app records are available. ${version}`, skipped ? `${count.format(skipped)} ${skipped === 1 ? "session is" : "sessions are"} listed more than once in Copilot's records, so ${skipped === 1 ? "it cannot" : "they cannot"} be opened from here.` : "", skipped ? listedTwice(skipped) : ""].filter(Boolean).join(" ");
      case "unavailable": return `Copilot app records could not be read. ${version} Reason: ${board.desktopDbReason || "not known"}`;
      case "missing": return "Copilot app records were not found.";
      case "disabled": return "Reading Copilot app records is turned off.";
      default: return "Copilot app record availability is not known.";
    }
  }
  // Names up to five of those sessions; the count can exceed the cards when a session switch hides some of them.
  function listedTwice(skipped) {
    const names = [...state.byId.values()].filter(card => card.duplicateRecords).map(card => nameOf(card)).slice(0, 5);
    if (!names.length) return "";
    const more = skipped - names.length, items = more > 0 ? [...names, `${count.format(more)} more`] : names;
    const list = items.length > 1 ? `${items.slice(0, -1).join(", ")} and ${items.at(-1)}` : items[0];
    return `${skipped === 1 ? "Session" : "Sessions"}: ${list}.`;
  }
  function captureScroll() {
    const pane = $("workspace"), top = pane.scrollTop;
    if (top < 1) return () => {};
    const box = pane.getBoundingClientRect(), facts = node => ({ id: node, list: node.parentElement, prev: node.previousElementSibling, next: node.nextElementSibling });
    const visible = [...cards.values()].map(c => c.node).filter(node => node.isConnected).map(node => [node, node.getBoundingClientRect()])
      .filter(([, r]) => r.height && r.top >= box.top - 1 && r.bottom <= box.bottom + 1).map(([node, r]) => ({ ...facts(node), left: r.left, right: r.right, top: r.top, bottom: r.bottom }));
    // Keep still the card being read, not the first card in the left column: that card may be the one moving, or sit in another column.
    const focus = document.activeElement?.closest(".card");
    const order = readingOrder(visible, { focus, pointer: pane.querySelector(".card:hover"),
      x: box.left + pane.clientWidth / 2, y: box.top + pane.clientHeight / 2 });
    const list = order[0]?.list, heading = list?.previousElementSibling;
    const offset = headingOffset({ heading: heading?.getBoundingClientRect(), viewport: box, scrollTop: top,
      focused: order[0]?.id === focus, pinned: list?.id === "list-pinned" });
    const before = offset === null ? null : { offset, cards: [...list.children] };
    return () => {
      const headings = before && { before, after: { offset: heading.getBoundingClientRect().top + pane.scrollTop, cards: [...list.children] } };
      const shift = anchorShift(order, node => node.isConnected && node.getClientRects().length ? { ...facts(node), top: node.getBoundingClientRect().top } : null, headings);
      if (shift === null) { if (pane.scrollTop !== top) pane.scrollTop = top; }
      else if (Math.abs(shift) > 0.5) pane.scrollTop += shift;
    };
  }
  let sessionMove = false;
  const glides = new Map(), reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const changedPins = new Map(), pinEffects = new Map();
  function highlightPins() {
    for (const [id,lane] of changedPins) {
      const node = cards.get(pinKey(id))?.node;
      if (!node?.matches("#list-pinned > article") || node.dataset.lane !== lane) continue;
      for (const effect of pinEffects.get(id) || []) effect.cancel();
      const style = getComputedStyle(node), color = style.getPropertyValue("--c"), border = style.borderColor;
      const ring = {borderColor:color,boxShadow:`0 0 0 3px ${color}`};
      const effects = [node.animate([ring,{...ring,offset:.24},{borderColor:border,boxShadow:style.boxShadow}], {duration:2200,easing:"ease-out"})];
      const dot = node.querySelector(".dot");
      if (dot && !effectsReduced()) effects.push(dot.animate([{boxShadow:`0 0 0 0 ${color}`},{boxShadow:"0 0 0 7px transparent"}],{duration:900,easing:"ease-out"}));
      pinEffects.set(id,effects); effects[0].onfinish = () => {if (pinEffects.get(id) === effects) pinEffects.delete(id);};
    }
    changedPins.clear();
  }
  // Full ignores the Windows setting; Match Windows follows it. Reduced keeps fades and colour changes and drops movement.
  const effectsReduced = () => {
    const choice = state.board?.preferences?.visualEffects || "windows";
    return choice === "reduced" || (choice === "windows" && reduced.matches);
  };
  function applyEffects() {
    const value = effectsReduced() ? "reduced" : "full";
    if (document.documentElement.dataset.effects !== value) document.documentElement.dataset.effects = value;
    visible($("effects-note"), reduced.matches);
    text($("effects-note"), (state.board?.preferences?.visualEffects || "windows") === "windows"
      ? "Windows is set to reduce motion, so Match Windows uses Reduced. Choose Full to turn motion on in Control Tower only."
      : "Windows is set to reduce motion. Control Tower uses your choice here, not the Windows setting.");
  }
  function stopMotion() {
    sessionMove = false;
    for (const effect of glides.values()) effect.cancel();
    glides.clear();
  }
  function stopPinEffects() {
    for (const effects of pinEffects.values()) for (const effect of effects) effect.cancel();
    pinEffects.clear();
  }
  reduced.addEventListener("change", () => { stopMotion(); stopPinEffects(); applyEffects(); });
  applyEffects();
  function positions() {
    const box = $("workspace").getBoundingClientRect(), result = new Map();
    for (const {node} of cards.values()) {
      if (!node.isConnected) continue;
      const rect = node.getBoundingClientRect();
      if (rect.bottom > box.top && rect.top < box.bottom && rect.height)
        result.set(node, { x: rect.left, y: rect.top, group: node.parentElement.id });
    }
    return result;
  }
  function glide(before) {
    const after = positions(), still = effectsReduced();
    const shine = node => {
      if (document.hidden || !node.isConnected) return;
      const color = getComputedStyle(node.closest(".group")).getPropertyValue("--c").trim();
      const glow = node.animate([{borderColor: color}, {borderColor: getComputedStyle(node).borderColor}], { duration: 320, easing: "ease-out" });
      glides.set(node, glow);
      glow.onfinish = () => { if (glides.get(node) === glow) glides.delete(node); };
    };
    for (const [node, pos] of after) {
      const from = before.get(node);
      if (!from) continue;
      const dx = from.x - pos.x, dy = from.y - pos.y, crossed = from.group !== pos.group;
      // Under Reduced a card does not travel; one that changed group only glows once in its new place.
      if (still) { if (crossed) shine(node); continue; }
      if (!crossed && Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
      const effect = node.animate([{translate:`${dx}px ${dy}px`,scale:"1"}, {translate:`${dx*.92}px ${dy*.92-3}px`,scale:"1.018",offset:.18,boxShadow:"var(--float-shadow)"},
        {translate:"0 -2px",scale:"1.012",offset:.85,boxShadow:"var(--float-shadow)"}, {translate:"0 0",scale:"1"}], { duration:350, easing:"cubic-bezier(.2,.8,.25,1)" });
      glides.set(node, effect);
      effect.onfinish = () => {
        if (glides.get(node) !== effect) return;
        glides.delete(node);
        if (crossed && !effectsReduced()) shine(node);
      };
    }
  }
  function draw(live = false) {
    if (document.hidden || (live && pressing)) { drawPending = true; return; }
    drawPending = false;
    const started = performance.now();
    const moving = live && sessionMove && boardDrawn && state.board?.preferences?.animateMoves && !topDialog();
    const before = moving ? positions() : null;
    if (moving || !live || !state.board?.preferences?.animateMoves) stopMotion();
    sessionMove = false;
    // Keep the reading position before any glide starts. See docs/ux/motion.md.
    const restoreScroll = live ? captureScroll() : null;
    const focused = focusOrigin();
    renderConnection(); renderSettings();
    if (state.board) { renderBoard(); renderActivity(); renderDetail(); renderPalette(); }
    else if (boardError) text($("placeholder"), updatesView.boardText);
    // Startup checks read these marks to time the first loading board and the first complete board.
    if (!loadingDrawn && state.board?.loading) { loadingDrawn = true; performance.mark("loading-drawn"); }
    if (!boardDrawn && state.board && !state.board.loading) { boardDrawn = true; performance.mark("board-drawn"); }
    restoreScroll?.();
    if (before) glide(before);
    if (changedPins.size) highlightPins();
    if (focused.trigger && focused.trigger !== document.body && document.activeElement === document.body) restoreFocus(focused);
    if (tipOwner?.dataset.part === "pr-mark") {
      if (!tipOwner.isConnected || !tipOwner.checkVisibility()) hideTip();
      else if ($("board-tooltip").textContent !== tipOwner.dataset.tip) showTip(tipOwner);
    }
    if (state.board) measure("render.update", performance.now() - started, { cards: state.board.cards.length });
    // A message posted inside the drawing frame runs once that frame has rendered, so the acknowledgment asks for no extra frame.
    if (perf.ackFrom && live) { perf.ackDrawn = perf.ackFrom; perf.ackFrom = 0; perf.ack.port2.postMessage(0); }
  }
  function scheduleDraw() {
    drawPending = true;
    if (!document.hidden && !pressing && !frame) frame = requestAnimationFrame(() => { frame = 0; draw(true); });
  }
  let restored = false, writeView = Promise.resolve();
  function saveView() {
    if (!restored) return;
    const view = { status: state.status, locations: [...state.locations], projects:[...state.projects], chats: state.chats, withPr: state.withPr, query: $("search").value,
      wide, folds: Object.fromEntries(folds), searchFolds: Object.fromEntries(searchFolds) };
    writeView = writeView.then(() => post("view", view)).catch(() => notify("Could not save your board view."));
  }
  function restoreView(v) {
    if (!v) return;
    state.status = v.status; state.chats = v.chats; state.withPr = v.withPr; state.locations = new Set(v.locations); state.projects = new Set(v.projects);
    for (const [k,val] of Object.entries(v.folds)) folds.set(k,val);
    $("search").value = v.query; updateScope(v.wide); runBoardSearch();
    for (const [k,val] of Object.entries(v.searchFolds)) searchFolds.set(k,val);
  }
  function receive(board) {
    // A late loading board must never replace sessions already shown.
    if (!Array.isArray(board?.cards) || (state.board && (board.generatedAt < state.board.generatedAt || (board.loading && !state.board.loading)))) return;
    const previous = state.board;
    if (!board.preferences?.animateMoves || previous?.preferences?.visualEffects !== board.preferences.visualEffects) stopPinEffects();
    if (previous && !previous.loading && board.preferences?.animateMoves) {
      const nextPins = new Set(board.pinned);
      for (const c of board.cards) {
        const old = state.byId.get(c.id), lane = laneOf(c);
        if (old && nextPins.has(c.id) && state.pins.has(c.id) && !hidden(old) && !hidden(c) && lane !== laneOf(old)) changedPins.set(c.id,lane);
      }
    } else changedPins.clear();
    if (previous && !previous.loading && !document.hidden && !pending.size &&
        JSON.stringify([previous.pinned,previous.preferences]) === JSON.stringify([board.pinned,board.preferences])) {
      sessionMove ||= board.cards.some(c => {
        const old = state.byId.get(c.id);
        return old && old.hidden === c.hidden && (laneOf(old) !== laneOf(c) || latest(old) !== latest(c) || requestOf(old)?.at !== requestOf(c)?.at);
      });
    }
    state.board = board; boardError = false; state.loaded = true;
    state.byId = new Map(board.cards.map(card => [card.id, card]));
    state.pins = new Set(board.pinned || []);
    state.events = [...(board.inbox?.items || [])].sort((a, b) => b.at - a.at);
    if (!restored && !board.loading) { restoreView(board.view); restored = true; }
    if (recording() && !perf.ackFrom && !document.hidden) perf.ackFrom = performance.now();
    watchPerformance();
    scheduleDraw();
  }
  const topDialog = () => [$("perf-export-dialog"), $("perf-clear-dialog"), $("palette"), $("detail"), $("activity"), $("settings")].find(node => node.open);
  function notify(message) {
    clearTimeout(toastTimer);
    if (document.hidden) { pendingToast = message; return; }
    const toast = $("toast");
    (topDialog() || document.body).append(toast);
    text(toast, message); visible(toast, true);
    toastTimer = setTimeout(() => { if (!document.hidden) visible(toast, false); }, 4500);
  }
  async function post(route, body = {}, signal) {
    const reply = await fetch(`api/${route}`, { method: "POST", signal, cache: "no-store", headers: { "Content-Type": "application/json", "X-Monitor-Request": "1" }, body: JSON.stringify(body) });
    // The server's reason travels as detail, so callers that show their own message are unchanged.
    if (!reply.ok) throw Object.assign(new Error("Request failed"), { detail: (await reply.json().catch(() => null))?.error });
    if (reply.status === 204) return null;
    return reply.json();
  }
  async function change(route, data, message, lock = `${route}:${data.id || data.key || ""}`) {
    if (pending.has(lock)) return;
    pending.add(lock);
    try { receive(await post(route, data)); if (message) notify(message); }
    catch { notify("The change could not be saved. Refresh the board and try again."); }
    finally { pending.delete(lock); scheduleDraw(); }
  }
  function markRead(key) {
    if (key && state.events.some(item => item.key === key && !item.read)) void change("inbox/read", { key });
  }
  async function launch(cmd, card, key) {
    const lock = `${card.id}:${cmd}`;
    if (!allowed(card, cmd) || pending.has(lock)) return;
    pending.add(lock);
    const copying = cmd.startsWith("copy-");
    notify(copying ? "Copying…" : ({ "open-session": "Opening session…", "open-pr": "Opening pull request…", "open-comment": "Opening comment…", "open-branch": "Opening branch…", "open-folder": "Opening terminal…" })[cmd]);
    try {
      await post("action", { id: card.id, action: cmd });
      notify(copying ? "Copied" : "Open request sent.");
      if (cmd === "open-session") { void change("seen", { id: card.id }); markRead(key); }
    } catch { notify(copying ? "Could not copy. Refresh the board and try again." : "Could not open this destination. Refresh the board and check its details."); }
    finally { if (copying) pending.delete(lock); else setTimeout(() => pending.delete(lock), 900); }
  }
  // A live update can replace the opener inside a card before the dialog closes.
  function focusOrigin(trigger = document.activeElement) {
    const card = trigger?.closest(".card");
    return {trigger, id:card?.dataset.id ?? trigger?.dataset.related, group:card?.closest(".group")?.dataset.group};
  }
  function show(dialog, back) {
    if (dialog.open) return;
    returnTo.set(dialog, back);
    const toast = $("toast"); visible(toast, false);
    // Flyouts do not need to make every board card inert when they open.
    if (dialog.popover) { dialog.show(); dialog.showPopover(); }
    else dialog.showModal();
  }
  function restoreFocus({trigger, id, group} = {}) {
    if (trigger?.isConnected && trigger.getClientRects().length) return trigger.focus({preventScroll:true});
    if (id) {
      const ordinary = cards.get(id)?.node, shortcut = cards.get(pinKey(id))?.node;
      const next = (group === "pinned" ? [shortcut, ordinary] : [ordinary, shortcut]).find(node => node?.isConnected);
      const title = next?.querySelector(".session-title"), link = readySessionLink(id);
      const target = group === "ready" ? link ?? title : title ?? link;
      if (target) return target.focus({preventScroll:true});
    }
    (topDialog()?.querySelector('[data-cmd="close"], input') || $("search")).focus({preventScroll:true});
  }
  function details(id, key, back) {
    if (!id) return;
    setSessionFind(false);
    state.detail = { id, key, item: key && state.events.find(e => e.key === key) }; detailSignature = null;
    show($("detail"), back); renderDetail(); $("detail-scroll").scrollTop = 0;
    markRead(key);
  }
  function openPalette(trigger) {
    const palette = $("palette"), input = $("palette-input");
    if (palette.open) { input.focus(); input.select(); return; }
    // Closing a drawer first returns focus to the board control that opened it, not to the closed drawer.
    let back = focusOrigin(trigger);
    for (const dialog of document.querySelectorAll("dialog[open]")) { if (dialog.contains(back.trigger)) back = returnTo.get(dialog) || back; dialog.close(); }
    input.value = ""; paletteIndex = 0; paletteIds = []; paletteSignature = null;
    show(palette, back); renderPalette(); input.focus();
  }
  function renderPalette() {
    if (!$("palette").open) return;
    const q = $("palette-input").value.trim().toLowerCase(), waiting = card => !hidden(card) && laneOf(card) === "needs";
    const found = (state.board?.cards || []).filter(card => hasText(card, q))
      .sort((a, b) => waiting(b) - waiting(a) || state.pins.has(b.id) - state.pins.has(a.id) || latest(b) - latest(a) || a.id.localeCompare(b.id)).slice(0, 50);
    const rows = found.map(card => [card.id, laneOf(card), nameOf(card),
      [hidden(card) ? (card.dismissed || !card.snoozedUntil ? "Dismissed" : "Snoozed") : lanes[laneOf(card)], card.project].filter(Boolean).join(" · ")]);
    const empty = rows.length ? "" : !state.board || state.board.loading ? "Reading sessions…" : "No sessions match.";
    const signature = JSON.stringify([q, rows, empty]);
    if (signature === paletteSignature) return;
    paletteSignature = signature;
    const keep = paletteIds[paletteIndex];
    paletteIds = rows.map(([id]) => id);
    paletteIndex = Math.max(0, paletteIds.indexOf(keep));
    $("palette-list").replaceChildren(...rows.map(([id, lane, name, sub], i) => element("li", { class: "palette-item", role: "option", id: `palette-opt-${i}`,
      "data-index": i, "data-palette-id": id, "data-lane": lane, "aria-selected": "false" },
    element("i", { class: "dot", "aria-hidden": "true" }), element("span", { class: "title" }, name), element("span", { class: "sub" }, sub))),
    ...(empty ? [element("li", { class: "palette-empty", role: "presentation" }, empty)] : []));
    selectPalette(paletteIndex, false);
  }
  function selectPalette(index, scroll = true) {
    const items = $("palette-list").querySelectorAll(".palette-item"), input = $("palette-input");
    if (!items.length) { input.removeAttribute("aria-activedescendant"); return; }
    paletteIndex = (index + items.length) % items.length;
    items.forEach((item, i) => attr(item, "aria-selected", i === paletteIndex));
    attr(input, "aria-activedescendant", items[paletteIndex].id);
    if (scroll) items[paletteIndex].scrollIntoView({ block: "nearest" });
  }
  function choosePalette(index, open) {
    const palette = $("palette"), card = state.byId.get(paletteIds[index]);
    if (!card) return;
    let back = returnTo.get(palette);
    palette.close();
    if (open && allowed(card, "open-session")) return void launch("open-session", card);
    const group = pinDestinations.get(card.id);
    if (group) {
      const {toggle} = sections.get(group);
      if (toggle.getAttribute("aria-expanded") !== "true") {
        (state.query ? searchFolds : folds).set(group, true);
        draw(); saveView();
      }
      const target = group === "ready" ? readySessionLink(card.id) : cards.get(card.id)?.node.querySelector(".session-title");
      if (target?.isConnected) {
        target.scrollIntoView({block:"center"});
        target.focus({focusVisible:true,preventScroll:true});
        back = focusOrigin(target);
      }
    }
    details(card.id, null, back);
  }
  function setStatus(id) { state.status = id; draw(); saveView(); $("workspace").scrollTop = 0; }
  function resetSearch(search) {
    clearTimeout(search.timer); search.controller?.abort(); search.controller = null;
    search.rows.clear(); search.status = "";
  }
  function searchMessages(search, query, id, render) {
    resetSearch(search);
    if (query) {
      const controller = new AbortController();
      search.controller = controller; search.status = "pending";
      search.timer = setTimeout(async () => {
        const started = performance.now(), kind = "search.message";
        try {
          const result = await post("search", { query, id }, controller.signal);
          if (controller.signal.aborted) { measure(kind, performance.now() - started, { outcome: "cancelled" }); return; }
          search.rows = new Map(result.sessions.map(row => [row.id, row])); search.status = "done";
          measure(kind, performance.now() - started, { outcome: search.rows.size ? "ok" : "empty", results: search.rows.size });
        } catch {
          measure(kind, performance.now() - started, { outcome: controller.signal.aborted ? "cancelled" : "failed" });
          if (controller.signal.aborted) return;
          search.status = "error";
        }
        render();
      }, 200);
    }
    render();
  }
  function renderSearchInfo(found, partial, missing) {
    const active = Boolean(state.query);
    visible($("search-info"), active || wide); visible($("scope-note"), wide);
    const restrictions = [...$("filter-chips").children].map(n=>n.dataset.label);
    if (state.status !== "all") restrictions.push(lanes[state.status]);
    visible($("restrictions"), restrictions.length); text($("restriction-text"), `Filters: ${restrictions.join(" · ")}`);
    const notes = [];
    if (active && !state.board.loading) {
      if (found) notes.push(`${found} matching ${found === 1 ? "session" : "sessions"}.`);
      else if (!wide || boardSearch.status === "done") notes.push((wide ? "No matches in the available text" : "No matching session titles") +
        (restrictions.length ? " with these filters." : "."));
      if (boardSearch.status === "pending") notes.push("Searching local messages…");
      if (boardSearch.status === "error") notes.push("Messages could not be searched. Press Enter in the search box to retry.");
      if (partial) notes.push(`Message history is partial for ${partial} ${partial === 1 ? "session" : "sessions"}.`);
      if (missing) notes.push(`No local messages available for ${missing} ${missing === 1 ? "session" : "sessions"}.`);
    }
    text($("search-status"), notes.join(" "));
  }
  function runBoardSearch() {
    const started = performance.now();
    state.query = $("search").value.trim(); boardPattern = patternFor(state.query);
    searchFolds.clear();
    searchMessages(boardSearch, wide && state.query, undefined, () => draw());
    if (state.query && !wide && state.board) measure("search.title", performance.now() - started);
  }
  function chooseScope(all) {
    for (const dialog of document.querySelectorAll("dialog[open]")) {
      returnTo.set(dialog, focusOrigin($("search"))); dialog.close();
    }
    $("scope-options").hidePopover(); updateScope(all);
    runBoardSearch(); saveView(); $("workspace").scrollTop = 0; $("search").focus(); $("search").select();
  }
  const narrowSearch = matchMedia("(width < 560px)");
  function searchPrompt() {
    $("search").placeholder = narrowSearch.matches ? "Find…" : wide ? "Find text…" : "Find session titles…";
  }
  narrowSearch.addEventListener("change", searchPrompt);
  searchPrompt();
  function updateScope(all) {
    wide = all;
    text($("scope-label"), all ? "All text" : "Titles");
    const label = all ? "Search all available text" : "Find session titles";
    attr($("scope"), "aria-label", `Search scope: ${all ? "All available text" : "Titles"}`);
    attr($("search"), "aria-label", label); searchPrompt();
    text($("search-key"), shortcut(all ? "Shift F" : "F"));
    for (const button of $("scope-options").querySelectorAll("button")) attr(button, "aria-pressed", all === (button.dataset.cmd === "find-all"));
  }
  function renderSessionFind() {
    if (!state.detail || $("session-search").hidden) return;
    const card = state.byId.get(state.detail.id), query = $("message-query").value.trim(), row = sessionSearch.rows.get(state.detail.id);
    const heading = $("find-session-title");
    heading.dataset.id = state.detail.id;
    const title = allowed(card, "open-session") ? titleButton(card) : document.createTextNode(nameOf(card, state.detail.item?.title));
    if (heading.firstChild) morph(heading.firstChild, title); else heading.append(title);
    const notes = [];
    if (!card || row?.status === "unavailable") notes.push("Local message history is unavailable for this session.");
    else if (!query) notes.push("Search messages recorded on this computer.");
    else if (sessionSearch.status === "pending") notes.push("Searching local messages…");
    else if (sessionSearch.status === "error") notes.push("Messages could not be searched. Press Enter to retry.");
    else if (row?.status === "empty") notes.push("No messages were recorded in the local history.");
    else if (row) {
      notes.push(row.total ? `${row.total} matching ${row.total === 1 ? "message" : "messages"}.` : "No matches in recorded messages.");
      if (row.total > row.hits.length) notes.push(`Showing the last ${row.hits.length}. Narrow your search to see other matches.`);
      if (row.status === "partial") notes.push("Only part of this session’s history could be read.");
    }
    text($("message-status"), notes.join(" "));
    const pattern = patternFor(query);
    $("message-results").replaceChildren(...(row?.hits || []).map(hit => {
      const date = hit.at && new Date(hit.at);
      return element("li", {}, element("div", { class: "event-top" }, element("strong", {}, hit.role),
        date ? element("time", { datetime: date.toISOString() }, date.toLocaleString()) : "Time not recorded"),
      element("p", {}, highlight(hit.excerpt, pattern)));
    }));
  }
  function runSessionSearch() {
    searchMessages(sessionSearch, state.byId.has(state.detail?.id) && $("message-query").value.trim(), state.detail?.id, renderSessionFind);
  }
  function setSessionFind(open, value) {
    const input = $("message-query"), panel = $("session-search");
    const alreadyOpen = !panel.hidden;
    visible(panel, open); attr($("find-session"), "aria-expanded", open);
    text($("find-session-label"), open ? "Back to details" : "Find in this session");
    text($("find-session-key"), open ? "Esc" : shortcut("F"));
    attr($("find-session"), "aria-keyshortcuts", open ? "Escape" : `${mac ? "Meta" : "Control"}+F`);
    attr($("detail"), "aria-labelledby", open ? "find-session-title" : "detail-title");
    if (!open) { resetSearch(sessionSearch); input.value = ""; $("message-results").replaceChildren(); return; }
    if (value !== undefined) input.value = value;
    if (!alreadyOpen || value !== undefined) runSessionSearch();
    $("detail-scroll").scrollTop = 0; input.focus(); input.select();
  }
  $("find-session").onclick = () => setSessionFind($("session-search").hidden);
  $("message-query").oninput = runSessionSearch;
  $("message-query").onkeydown = e => { if (!e.isComposing && e.key === "Enter") runSessionSearch(); };
  $("detail").addEventListener("cancel", e => {
    if (!$("session-search").hidden) { e.preventDefault(); setSessionFind(false); $("find-session").focus(); }
  });
  // A native search input consumes Escape to erase its value before the dialog's cancel event.
  $("detail").addEventListener("keydown", e => {
    if (e.key === "Escape" && !e.isComposing && !$("session-search").hidden) {
      e.preventDefault(); setSessionFind(false); $("find-session").focus();
    }
  });
  document.addEventListener("click", event => {
    const target = event.target, row = target.closest("[data-id]"), id = row?.dataset.id, key = row?.dataset.event, card = state.byId.get(id);
    const filter = target.closest("[data-filter]"), toggle = target.closest("[data-toggle]"), button = target.closest("[data-cmd]");
    if (filter) { setStatus(state.status === filter.dataset.filter ? "all" : filter.dataset.filter); return; }
    if (toggle) {
      (state.query ? searchFolds : folds).set(toggle.dataset.toggle, toggle.getAttribute("aria-expanded") !== "true"); draw(); saveView(); return;
    }
    const cmd = button?.dataset.cmd;
    if (cmd === "find-titles" || cmd === "find-all") { chooseScope(cmd === "find-all"); return; }
    if (cmd === "clear-filters") {
      state.status = "all"; state.locations.clear(); state.projects.clear(); state.chats = false; state.withPr = false;
      draw(); saveView(); ($("filter-options").matches(":popover-open") ? $("filter-search") : $("search")).focus(); return;
    }
    if (cmd === "find-match" && card) { details(id, null, focusOrigin(button)); setSessionFind(true, state.query); return; }
    if (cmd === "close") { button.closest("dialog").close(); return; }
    if (cmd === "tip") { showTip(button); return; }
    if (cmd === "open-pull") {
      const pullId = button.closest("[data-pull]").dataset.pull;
      void post("ready-pull/open",{id:pullId}).then(()=>notify("Open request sent."),()=>notify("Could not open this pull request. Refresh the board and try again.")); return;
    }
    if (cmd === "related") { details(button.dataset.related, null, focusOrigin(button)); return; }
    if (cmd === "palette" || cmd === "refresh") {
      const more = $("board-actions").matches(":popover-open");
      if (more) $("board-actions").hidePopover();
      if (cmd === "palette") openPalette(more ? $("more-actions") : button);
      else { notify("Refreshing board…"); void change("refresh", {}, "Board refreshed."); }
      return;
    }
    if (cmd === "read-all") { void change("inbox/read", { all: true }, "Notifications marked read."); return; }
    if (cmd === "read") { markRead(key); return; }
    if (cmd === "details" || (!cmd && row?.matches("article") && !target.closest("button, summary, input, .pr-text") && !window.getSelection()?.toString())) {
      details(id, key, focusOrigin(button || row.querySelector(".details-link"))); return;
    }
    if (!card || !cmd) return;
    if (Object.hasOwn(actionLabels, cmd)) {
      if (allowed(card, cmd)) void launch(cmd, card, key);
      else if (cmd === "open-session" && !$("detail").open) details(id, key, focusOrigin(button));
      else notify("This action is no longer available.");
    } else if (cmd === "pin") {
      const pinned = !state.pins.has(id);
      void change("pin", { id, pinned }, pinned ? "Pinned near the top." : "Pin removed.");
    } else if (["snooze", "dismiss", "restore"].includes(cmd)) {
      void change(cmd, { id }, ({ snooze: `Snoozed ${snoozeTime()}.`, dismiss: "Dismissed from the board.", restore: "Restored to the board." })[cmd]);
    }
  });
  for (const dialog of document.querySelectorAll("dialog")) {
    if (dialog.popover) dialog.addEventListener("beforetoggle", event => {
      if (event.newState === "closed" && dialog.open) dialog.close();
    });
    dialog.addEventListener("click", event => {
      const r = dialog.getBoundingClientRect();
      if (event.target === dialog && (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom)) dialog.close();
    });
    dialog.addEventListener("close", () => {
      if (dialog.open) return;
      const back = returnTo.get(dialog);
      returnTo.delete(dialog);
      if (dialog.matches(":popover-open")) dialog.hidePopover();
      if (dialog === $("detail") && !dialog.open) { setSessionFind(false); state.detail = null; detailSignature = null; }
      if (dialog === $("settings")) aboutPoll();
      if (dialog.contains($("toast"))) { visible($("toast"), false); document.body.append($("toast")); }
      if ((topDialog() && !dialog.classList.contains("confirm")) || (dialog.popover && document.activeElement !== document.body && !dialog.contains(document.activeElement))) return;
      restoreFocus(back);
    });
  }
  $("activity-button").onclick = event => { show($("activity"), focusOrigin(event.currentTarget)); if (state.board) renderActivity(); };
  let soundAction = 0;
  $("settings-button").onclick = event => { show($("settings"), focusOrigin(event.currentTarget)); renderSettings(); void loadSounds(++soundAction); aboutPoll(); };
  $("filter-options").addEventListener("toggle", event => attr($("choose-filters"), "aria-expanded", event.newState === "open"));
  function filtersChanged() { draw(); saveView(); }
  for (const [kind,list,selected] of [["location","locations","locations"],["project","projects","projects"]]) $(list).onchange = e => {
    const id = e.target.dataset[kind]; if (!id) return;
    if (e.target.checked) state[selected].add(id); else state[selected].delete(id);
    filtersChanged();
  };
  $("filter-search").oninput = () => {if ($("filter-search").value) $("location-list").open=true; draw();};
  $("filter-chips").onclick = e => {
    const chip = e.target.closest("[data-chip]"); if (!chip) return;
    if (chip.dataset.chip === "location") state.locations.delete(chip.value);
    else if (chip.dataset.chip === "project") state.projects.delete(chip.value);
    else if (chip.dataset.chip === "chats") state.chats = false; else state.withPr = false;
    filtersChanged(); $("choose-filters").focus();
  };
  $("chats").onchange = e => { state.chats = e.target.checked; filtersChanged(); };
  $("with-pr").onchange = e => { state.withPr = e.target.checked; filtersChanged(); };
  $("search").oninput = () => { runBoardSearch(); saveView(); };
  $("search").onkeydown = e => { if (!e.isComposing && e.key === "Enter" && wide) runBoardSearch(); };
  $("categories").onclick = e => {
    const category = e.target.closest("[data-category]"); if (!category) return;
    for (const b of $("categories").children) {
      const active = b === category;
      if (active) attr(b,"aria-current","page"); else b.removeAttribute("aria-current");
      const panel = $(b.dataset.category);
      panel.inert = !active;
      if (active) panel.scrollTop = 0;
    }
    aboutPoll();
  };
  $("theme").onclick = async e => {
    const theme = e.target.closest("button")?.dataset.themeChoice;
    if (!themes.has(theme)) return;
    attr(document.documentElement, "data-theme", theme);
    await change("theme", { theme }, null, "theme");
    scheduleDraw();
  };
  $("alerts").onchange = async () => {
    const enabled = $("alerts").checked;
    await change("notifications", { enabled }, enabled ? "Needs you alerts enabled." : "Needs you alerts disabled.", "notifications");
  };
  const setPref = (key,value) => change("preferences", { [key]: value }, null, `pref:${key}`);
  for (const id of ["animateMoves","finishedAlerts","startAtLogin","quitOnClose","appSessions","cliSessions"]) $(id).onchange = e => {
    e.target.disabled = true;
    void setPref(id,e.target.checked);
  };
  $("visualEffects").onchange = e => setPref("visualEffects", e.target.value);
  $("recordPerformance").onchange = async e => {
    e.target.disabled = true;
    await setPref("recordPerformance", e.target.checked);
    perf.signature = ""; watchPerformance(); void loadPerformance();
  };
  // About reads the summary only while its section is on screen, at the 5 second sample rate; the board itself is never redrawn for it.
  const aboutShown = () => $("settings").open && !$("about").inert && !document.hidden;
  function aboutPoll() {
    clearInterval(perf.poll); perf.poll = 0;
    if (!aboutShown()) return;
    void loadPerformance();
    perf.poll = setInterval(loadPerformance, 5000);
  }
  async function loadPerformance() {
    if (perf.loading || !aboutShown()) return;
    perf.loading = true;
    try {
      const reply = await fetch("api/performance", { cache: "no-store" });
      if (!reply.ok) throw new Error("Request failed");
      renderPerformance(performanceView(await reply.json()));
    } catch { renderPerformance(null); }
    finally { perf.loading = false; }
  }
  function renderPerformance(view) {
    view ??= { kind: "incomplete", title: "Measurements could not be read", note: "The performance summary could not be read. About tries again in 5 seconds.",
      statePill: null, windowPill: null, tiles: [], processes: [], heap: [], work: [], observed: null };
    // Rebuilt only when a value changes, so open details keep their place and screen readers are not told about every sample.
    const signature = JSON.stringify(view);
    if (signature === perf.signature) return;
    perf.signature = signature;
    attr($("perf"), "data-state", view.kind);
    text($("perf-state"), view.title); text($("perf-window-state"), view.statePill || ""); text($("perf-window"), view.windowPill || ""); text($("perf-note"), view.note);
    $("perf-metrics").replaceChildren(...view.tiles.map(t => element("div", { class: "perf-metric" }, element("small", {}, t.label), element("strong", {}, t.value), element("small", {}, t.sub))));
    const row = (name, detail) => element("div", { class: "perf-row" }, element("b", {}, name), element("span", {}, detail));
    const note = value => element("p", { class: "note" }, value);
    // replaceChildren turns null into the text "null", so absent notes are filtered out.
    $("perf-process-rows").replaceChildren(...[...view.processes.map(p => row(p.name, `Processor ${p.cpu}, highest ${p.cpuMax}. Private ${p.private}, resident ${p.resident}.`)),
      ...view.heap.map(note), view.processes.length ? null : note("No process measurements in this window.")].filter(Boolean));
    $("perf-work-rows").replaceChildren(...[...view.work.map(w => row(w.name, `${w.count} ${w.count === "1" ? "run" : "runs"}. Typical ${w.typical}, slow (95th percentile) ${w.slow}, longest ${w.max}, failed ${w.failures}.`)),
      view.work.length ? null : note("No work measured in this window."), view.observed ? note(view.observed) : null].filter(Boolean));
  }
  function perfMessage(node, message, error) {
    text(node, message);
    if (error) attr(node, "data-tone", "error"); else node.removeAttribute("data-tone");
  }
  $("perf-export").onclick = async e => {
    const button = e.currentTarget;
    if (pending.has("perf-export")) return;
    pending.add("perf-export"); button.disabled = true; perfMessage($("perf-message"), "");
    try {
      const preview = await post("performance/preview");
      $("perf-preview-text").textContent = preview.text;
      const range = preview.intervals ? ` from ${new Date(preview.start).toLocaleString()} to ${new Date(preview.end).toLocaleString()}` : "";
      perfMessage($("perf-export-message"), `${preview.intervals} saved ${preview.intervals === 1 ? "interval" : "intervals"}${range}, ${(preview.bytes / 1024).toFixed(1)} KiB.`);
      show($("perf-export-dialog"), focusOrigin(button));
    } catch { perfMessage($("perf-message"), "The performance report could not be prepared.", true); }
    finally { pending.delete("perf-export"); button.disabled = false; }
  };
  $("perf-save").onclick = async () => {
    if (pending.has("perf-save")) return;
    pending.add("perf-save"); $("perf-save").disabled = true;
    try {
      const { saved } = await post("performance/export");
      if (saved) { $("perf-export-dialog").close(); perfMessage($("perf-message"), "Performance report saved."); }
      else perfMessage($("perf-export-message"), "Nothing was saved.");
    } catch (error) { perfMessage($("perf-export-message"), error.detail || "The performance report was not saved.", true); }
    finally { pending.delete("perf-save"); $("perf-save").disabled = false; }
  };
  $("perf-clear").onclick = e => show($("perf-clear-dialog"), focusOrigin(e.currentTarget));
  $("perf-clear-confirm").onclick = async () => {
    if (pending.has("perf-clear")) return;
    pending.add("perf-clear"); $("perf-clear-confirm").disabled = true;
    try { await post("performance/clear"); perfMessage($("perf-message"), "Saved measurements cleared."); }
    catch (error) { perfMessage($("perf-message"), error.detail || "Saved measurements could not be cleared.", true); }
    finally { pending.delete("perf-clear"); $("perf-clear-confirm").disabled = false; $("perf-clear-dialog").close(); perf.signature = ""; void loadPerformance(); }
  };
  // Board window timings: one frame per click or key, long tasks from the browser's own observer, and a report every 60 seconds or when hidden.
  function watchPerformance() {
    const on = recording();
    if (on && !perf.flush) {
      perf.flush = setInterval(flushPerformance, 60000);
      if (PerformanceObserver.supportedEntryTypes?.includes("longtask")) {
        perf.observer = new PerformanceObserver(list => { for (const entry of list.getEntries()) measure("render.longtask", entry.duration); });
        perf.observer.observe({ type: "longtask" });
      }
    } else if (!on && perf.flush) {
      clearInterval(perf.flush); perf.flush = 0; perf.observer?.disconnect(); perf.observer = null; perf.ops.take(); perf.ackFrom = 0;
    }
  }
  function flushPerformance() {
    if (!recording()) return;
    const ops = perf.ops.take(), theme = document.documentElement.dataset.theme;
    const context = { theme: themes.has(theme) ? theme : "unknown", motion: effectsReduced() ? "reduced" : "full", width: innerWidth, height: innerHeight, scale: devicePixelRatio };
    const key = JSON.stringify(context);
    if (!ops && key === perf.context) return;
    perf.context = key;
    const unsupported = [...(performance.memory ? [] : ["heap"]), ...(PerformanceObserver.supportedEntryTypes?.includes("longtask") ? [] : ["longTasks"])];
    const heap = performance.memory ? { rendererHeapMiB: Math.round(performance.memory.usedJSHeapSize / 10485.76) / 100 } : {};
    void post("performance/report", { ops: ops || {}, context, heap, unsupported }).catch(() => {});
  }
  function inputStarted(event) {
    if (perf.inputPending || !recording()) return;
    perf.inputPending = true;
    requestAnimationFrame(() => { perf.inputPending = false; measure("input.ack", performance.now() - event.timeStamp); });
  }
  document.addEventListener("pointerdown", inputStarted, true);
  document.addEventListener("keydown", inputStarted, true);
  // Restore timing defaults saves both routes; existing Snooze deadlines keep the time they were given.
  $("timing-defaults").onclick = async () => {
    if (pending.has("timing-defaults")) return;
    pending.add("timing-defaults"); $("timing-defaults").disabled = true;
    const values = restoreDefaults();
    try {
      receive(await post("timing", values.timing)); receive(await post("preferences", values.preferences));
      for (const row of timingRows) text($(`${row.key}-error`), "");
      notify("Timing defaults restored.");
    } catch { notify("The timing defaults could not be restored. The saved values are unchanged."); }
    finally { for (const entry of rowNodes.values()) { entry.signature = null; entry.custom = false; visible(entry.input, false); }
      pending.delete("timing-defaults"); $("timing-defaults").disabled = false; scheduleDraw(); }
  };
  // A late list still fills both selectors, but only the latest action can change their shared message.
  function soundNote(action, message) {
    if (action === soundAction) text($("sound-note"), message);
  }
  function selectSound(select, value) {
    select.value = value;
    const choice = select.selectedOptions[0]?.text;
    if (!choice) {
      select.removeAttribute("data-tip");
      if (tipOwner === select) hideTip();
      return;
    }
    if (choice === select.dataset.tip) return;
    attr(select, "data-tip", choice);
    if (tipOwner === select || (!tipOwner && select.matches(":hover, :focus"))) showTip(select);
  }
  async function loadSounds(action) {
    try {
      const {choices,note} = await post("sounds");
      for (const key of ["needsSound","finishedSound"]) {
        const selected = state.board?.preferences?.[key], values = choices.filter(c => !["custom","pick"].includes(c.value));
        if (selected === "custom") values.push({value:"custom",label:"Selected sound file"});
        else if (selected && !values.some(c => c.value === selected)) values.push({value:selected,label:`${selected} (missing)`});
        $(key).replaceChildren(...values.map(c => element("option",{value:c.value},c.label)), element("option",{value:"pick"},"Choose a sound file…"));
        selectSound($(key), selected);
      }
      soundNote(action, note || "A missing sound uses a Windows sound instead.");
    } catch { soundNote(action, "Sound choices could not be read. Reopen the menu to try again."); }
  }
  for (const key of ["needsSound","finishedSound"]) $(key).onchange = async e => {
    const action = ++soundAction;
    selectSound(e.target, e.target.value);
    if (e.target.value === "pick") {
      try { await post("sound/pick",{key}); } catch { notify("Could not select the sound file."); }
    } else await setPref(key,e.target.value);
    await loadSounds(action);
  };
  for (const button of document.querySelectorAll("[data-preview]")) button.onclick = async () => {
    const action = ++soundAction;
    button.disabled = true;
    try {
      const result = await post("sound/preview",{key:button.dataset.preview});
      soundNote(action, result.played ? "Playing the selected sound." : "No sound is selected.");
    } catch { soundNote(action, "The selected sound could not be played. Choose another sound."); }
    finally {button.disabled = false;}
  };
  document.querySelectorAll(".windows-only").forEach(node => visible(node, /win/i.test(navigator.userAgentData?.platform || navigator.platform)));
  let dragging = null;
  let tipOwner = null, pressedIcon = null, pressedPin = null;
  function hideTip() {
    $("board-tooltip").hidePopover(); visible($("board-tooltip"),false);
    tipOwner?.removeAttribute("aria-describedby"); tipOwner = null;
  }
  function showTip(owner) {
    if (dragging || !owner?.isConnected) return;
    if (tipOwner !== owner) hideTip();
    const tip = $("board-tooltip"); tipOwner = owner;
    attr(owner,"aria-describedby","board-tooltip"); text(tip,owner.dataset.tip);
    visible(tip,true); tip.showPopover();
    const soundRow = owner.matches("#needsSound, #finishedSound") && owner.closest(".menu-row");
    const r = (soundRow || owner).getBoundingClientRect();
    const above = r.top-tip.offsetHeight-5;
    tip.style.left = `${Math.max(4,Math.min(innerWidth-tip.offsetWidth-4,r.left))}px`;
    tip.style.top = `${(soundRow && above>=4) || r.bottom+tip.offsetHeight+6>=innerHeight ? Math.max(4,above) : r.bottom+5}px`;
  }
  for (const name of ["pointerover","focusin"]) document.addEventListener(name,e=>{const b=e.target.closest?.("[data-tip]"); if(b) showTip(b);});
  for (const name of ["pointerout","focusout"]) document.addEventListener(name,e=>{
    if(tipOwner?.contains(e.target) && !tipOwner.contains(e.relatedTarget) && !(name==="pointerout" && tipOwner === document.activeElement)) hideTip();
  });
  document.addEventListener("scroll",()=>{
    if (tipOwner && tipOwner===document.activeElement && tipOwner.checkVisibility() && tipOwner.getBoundingClientRect().bottom>=0 && tipOwner.getBoundingClientRect().top<=innerHeight) showTip(tipOwner);
    else hideTip();
  },true);
  document.addEventListener("keydown",e=>{if(e.key==="Escape" && tipOwner) hideTip();});
  document.addEventListener("pointerdown",e=>{
    pressing = true;
    pressedPin = e.target.closest?.("#list-pinned > article");
    const b = e.target.closest?.("[data-tip]");
    pressedIcon = b?.closest("article[draggable=true]") || null;
    if (pressedIcon) pressedIcon.draggable=false;
    if (!b) hideTip();
  },true);
  // The summary shows on hover (mouse and pen) or keyboard focus; a click or tap opens the panel with the full explanation and actions.
  function placeUnder(node, gap = 6) {
    const r = $("connection").getBoundingClientRect();
    node.style.left = `${Math.max(8, Math.min(innerWidth - node.offsetWidth - 8, r.left))}px`; node.style.top = `${r.bottom + gap}px`;
    node.style.setProperty("--updates-room", `${Math.max(160, innerHeight - r.bottom - gap - 12)}px`);
  }
  function showUpdatesTip() {
    if (updates.open) return;
    const tip = $("updates-tip");
    if (!tip.matches(":popover-open")) tip.showPopover();
    placeUnder(tip); attr($("connection"), "aria-describedby", "updates-tip");
  }
  function hideUpdatesTip() {
    clearTimeout(updatesTipTimer);
    if ($("updates-tip").matches(":popover-open")) $("updates-tip").hidePopover();
    $("connection").removeAttribute("aria-describedby");
  }
  function openUpdates() {
    hideUpdatesTip(); updates.open = true; renderConnection();
    const panel = $("updates-panel");
    if (!panel.matches(":popover-open")) panel.showPopover();
    placeUnder(panel); $("updates-body").scrollTop = 0; $("updates-close").focus({ preventScroll: true });
  }
  function closeUpdates(restore = false) {
    hideUpdatesTip();
    if (!updates.open) return;
    updates.open = false; updates.recovered = [];
    if ($("updates-panel").matches(":popover-open")) $("updates-panel").hidePopover();
    renderConnection();
    if (restore) { restoringFocus = true; $("connection").focus({ preventScroll: true }); restoringFocus = false; }
  }
  const updatesFeedback = message => text($("updates-feedback"), message);
  async function checkAgain() {
    if (updates.retrying || updatesView.retryDisabled) return;
    Object.assign(updates, { recovered: [], requestFailure: false });
    const before = boardUpdates(state.board, updatesClient()), delay = updateTiming(state.board).stillWaiting;
    updates.retrying = true; updatesFeedback(feedbackText.start); renderConnection();
    // The request is never sent twice: after the saved delay the panel only says it is still waiting.
    updatesWaitTimer = setTimeout(() => { if (!updates.retrying) return; updates.waiting = true; updatesFeedback(stillWaitingText(delay)); renderConnection(); }, delay);
    let board;
    try { board = await post("refresh"); }
    catch {
      clearTimeout(updatesWaitTimer); Object.assign(updates, { retrying: false, waiting: false, requestFailure: true });
      updatesFeedback(feedbackText.requestFailed); renderConnection(); return;
    }
    const late = updates.waiting;
    clearTimeout(updatesWaitTimer); Object.assign(updates, { retrying: false, waiting: false });
    if (board) receive(board);
    const outcome = retryOutcome(before, boardUpdates(state.board, updatesClient()), late);
    const after = boardUpdates(state.board, { ...updatesClient(), recovered: outcome.recovered });
    if ($("updates-problem").open && before.reason && !after.reason) updates.resolvedProblem = before;
    updates.recovered = outcome.recovered; updatesFeedback(outcome.feedback); renderConnection();
  }
  async function copyProblem() {
    const value = copyText(updatesView);
    text($("updates-copytext"), value);
    try { await navigator.clipboard.writeText(value); visible($("updates-manual"), false); updatesFeedback(feedbackText.copied); }
    catch { text($("updates-manual-text"), feedbackText.manualCopy); visible($("updates-manual"), true); updatesFeedback(feedbackText.copyFailed); }
  }
  $("connection").addEventListener("pointerenter", e => {
    if (e.pointerType === "touch") return;
    clearTimeout(updatesTipTimer); updatesTipTimer = setTimeout(showUpdatesTip, 350);
  });
  $("connection").addEventListener("pointerleave", () => { clearTimeout(updatesTipTimer); updatesTipTimer = setTimeout(hideUpdatesTip, 250); });
  $("updates-tip").addEventListener("pointerenter", () => clearTimeout(updatesTipTimer));
  $("updates-tip").addEventListener("pointerleave", () => { updatesTipTimer = setTimeout(hideUpdatesTip, 250); });
  $("connection").addEventListener("focus", () => { if (!restoringFocus && $("connection").matches(":focus-visible")) showUpdatesTip(); });
  $("connection").addEventListener("blur", hideUpdatesTip);
  $("connection").addEventListener("click", () => { if (updates.open) closeUpdates(); else openUpdates(); });
  $("updates-close").addEventListener("click", () => closeUpdates(true));
  $("updates-retry").addEventListener("click", () => void checkAgain());
  $("updates-copy").addEventListener("click", () => void copyProblem());
  $("updates-problem").addEventListener("toggle", () => { if (!$("updates-problem").open && updates.resolvedProblem) { updates.resolvedProblem = null; renderConnection(); } });
  document.addEventListener("keydown", e => {
    if (e.key !== "Escape" || !(updates.open || $("updates-tip").matches(":popover-open"))) return;
    e.preventDefault(); e.stopPropagation();
    if (updates.open) closeUpdates(true); else hideUpdatesTip();
  }, true);
  document.addEventListener("pointerdown", e => {
    if (updates.open && !$("updates-panel").contains(e.target) && !$("connection").contains(e.target)) closeUpdates();
  }, true);
  addEventListener("resize", () => { if (updates.open) placeUnder($("updates-panel")); if ($("updates-tip").matches(":popover-open")) placeUnder($("updates-tip")); });
  $("groups").ondragstart = e => {
    const pin = e.target.closest("#list-pinned > .card");
    if (!pin) return;
    // A live glide can put another card under the press point before Chromium starts the drag.
    if (pin !== pressedPin || pressedIcon === pin) {e.preventDefault(); return;}
    hideTip(); dragging = pin.dataset.id; e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain",dragging);
  };
  $("groups").ondragend = () => { dragging = null; release(); };
  $("groups").ondragover = e => { if (dragging && e.target.closest("#list-pinned > .card")) e.preventDefault(); };
  $("groups").ondrop = e => {
    const target = e.target.closest("#list-pinned > .card");
    if (!target || !dragging) return; e.preventDefault();
    const id = dragging; dragging = null; release();
    if (id === target.dataset.id) return;
    const rect = target.getBoundingClientRect();
    void change("pin/move",{id,target:target.dataset.id,after:e.clientX > rect.left + rect.width / 2});
  };
  document.addEventListener("keydown", e => {
    const key = e.key?.toLowerCase();
    if (e.isComposing || !(mac ? e.metaKey : e.ctrlKey) || e.altKey || !["k", "f"].includes(key) || (key === "k" && e.shiftKey)) return;
    e.preventDefault();
    if (key === "k") { openPalette(); return; }
    if (!e.shiftKey && $("detail").open) setSessionFind(true);
    else chooseScope(e.shiftKey);
  });
  $("palette-input").oninput = () => { paletteIndex = 0; paletteIds = []; paletteSignature = null; renderPalette(); $("palette-list").scrollTop = 0; };
  $("palette-input").onkeydown = e => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); selectPalette(paletteIndex + (e.key === "ArrowDown" ? 1 : -1)); }
    else if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); choosePalette(paletteIndex, e.ctrlKey || e.metaKey); }
  };
  $("palette-list").onclick = e => { const item = e.target.closest(".palette-item"); if (item) choosePalette(+item.dataset.index, e.ctrlKey || e.metaKey); };
  $("palette-list").onmousemove = e => { const item = e.target.closest(".palette-item"); if (item && +item.dataset.index !== paletteIndex) selectPalette(+item.dataset.index, false); };
  for (const key of document.querySelectorAll("[data-key]")) text(key, shortcut(key.dataset.key));
  for (const button of document.querySelectorAll("[data-cmd=find-titles], [data-cmd=find-all]"))
    attr(button, "aria-keyshortcuts", `${mac ? "Meta" : "Control"}+${button.dataset.cmd === "find-all" ? "Shift+" : ""}F`);
  if (mac) {
    text($("search-key"), "\u2318 F"); text($("palette-key"), "\u2318 K");
    text($("palette-hint"), "Enter opens details. \u2318 Enter opens the session.");
  }
  function release() {
    pressing = false; pressedPin = null;
    if (pressedIcon?.matches("#list-pinned > article")) pressedIcon.draggable = true;
    pressedIcon = null;
    if (drawPending) scheduleDraw();
  }
  window.addEventListener("pointerup", release, true);
  window.addEventListener("pointercancel", release, true);
  window.addEventListener("blur", release);
  function visibility() {
    clearInterval(clock); clearTimeout(toastTimer);
    stopMotion();
    if (document.hidden) { stopPinEffects(); hideTip(); pressing = false; cancelAnimationFrame(frame); frame = 0; perf.ackFrom = 0; aboutPoll(); flushPerformance(); return; }
    if (!sections.size) {
      document.querySelectorAll("[data-icon]").forEach(node => node.replaceWith(icon(node.dataset.icon)));
      setupGroups();
      for (const { section } of sections.values()) visible(section, false);
    }
    draw(true); updateClock();
    if (pendingToast) { notify(pendingToast); pendingToast = null; } else visible($("toast"), false);
    clock = setInterval(updateClock, 60000);
    if (perf.poll || $("settings").open) aboutPoll();
  }
  document.addEventListener("visibilitychange", visibility);
  visibility();
  fetch("api/board", { cache: "no-store" }).then(r => { if (!r.ok) throw new Error(); return r.json(); }).then(receive).catch(() => { if (!state.board) { boardError = true; scheduleDraw(); } });
  const stream = new EventSource("api/stream");
  // An unreadable update keeps the last valid board on screen; with no board yet it is a first failure.
  stream.addEventListener("board", event => {
    let board = null;
    try { board = JSON.parse(event.data); } catch { /* reported below as an invalid response */ }
    if (!Array.isArray(board?.cards)) { if (state.board) updates.invalid = true; else boardError = true; scheduleDraw(); return; }
    state.connected = true; Object.assign(updates, { disconnected: false, invalid: false, lastValidAt: Date.now() }); receive(board); scheduleDraw();
  });
  stream.onopen = () => { state.connected = true; scheduleDraw(); };
  stream.onerror = () => { state.connected = false; state.loaded = true; if (state.board) updates.disconnected = true; scheduleDraw(); };
})();
