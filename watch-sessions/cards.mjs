import { basename, isAbsolute, resolve } from "node:path";
import { realpath, stat } from "node:fs/promises";
import { clean } from "./events.mjs";
import { preferences } from "./preferences.mjs";

/** Work statuses in first-match decision order; Ready to merge is placed separately from pull request rows. */
export const lanes = ["needs", "failed", "stopped", "working", "unknown", "waiting", "done", "quiet", "archive"];
const urgent = new Set(["needs", "failed", "stopped", "working"]);
const cliClients = new Set(["copilot-cli", "github/cli", "github/copilot-cli", "github-copilot-cli", "github copilot cli"]);
const repoPattern = /^(?!\.+\/)[A-Za-z0-9_.-]+\/(?!\.+$)[A-Za-z0-9_.-]+$/;
const day = 864e5;

/** Only explicit client metadata identifies a command-line session. */
export function cliWorkspace(workspace) {
    return cliClients.has((workspace.last_client_name || workspace.client_name || "").toLowerCase());
}

function httpsUrl(value) {
    if (typeof value !== "string" || !/^https:\/\//i.test(value) || /[\s\\?#%]/.test(value)) return null;
    try {
        const url = new URL(value);
        return !url.username && !url.password && !/(?:^|\/)\.{1,2}(?:\/|$)/.test(value) ? url : null;
    } catch { return null; }
}

/** Accept a recorded URL only when it names a repository without credentials or URL parameters. */
export function repository(value) {
    const url = httpsUrl(value);
    return url && repoPattern.test(url.pathname.slice(1).replace(/\/$/, "")) ? url.href : "";
}

function pull(app) {
    if (!app) return null;
    const source = !app.created_pr_number;
    const ref = source ? "source_pr_" : "created_pr_";
    const number = app[`${ref}number`], repo = app[`${ref}repo_full_name`] || "";
    if (!Number.isSafeInteger(number) || number <= 0) return null;
    const raw = app[`${ref}html_url`];
    const base = typeof raw === "string" && !/[\x00-\x20\\]/.test(raw) ? raw.split(/[?#]/, 1)[0] : "";
    const url = httpsUrl(base);
    const matches = repoPattern.test(repo) && url?.pathname.toLowerCase() === `/${repo.toLowerCase()}/pull/${number}`;
    return { repo: repoPattern.test(repo) ? repo : "", number, source,
        state: String(app[`${ref}state`] || (source ? "source" : "unknown")).toLowerCase(),
        title: source ? clean(app.source_pr_title) : "", url: matches ? raw : "" };
}

function place(raw, host) {
    let value = raw;
    if (typeof raw === "string" && raw.startsWith("{")) {
        try { const parsed = JSON.parse(raw); value = parsed.kind; host = parsed.host_id || host; } catch { return { kind: "unknown", host: null }; }
    }
    if (value === "cloud") return { kind: "cloud", host: host && host !== "local" ? host : null };
    if (value === "remote" || (host && host !== "local")) return { kind: "remote", host: host || null };
    if (value === "local" || (!value && host === "local")) return { kind: "local", host: null };
    return { kind: "unknown", host: null };
}

/**
 * UNC, device paths and relative paths must never be treated as local action targets.
 * The extended form \\?\C:\... names the same local folder as C:\..., so it is read as that plain form; \\?\UNC\ stays a network path.
 * See "Folder paths" in docs/ux/cards.md.
 */
export function localPath(value) {
    return typeof value === "string" && isAbsolute(value) && !/^[\\/]{2}|[\x00-\x1f]/.test(value)
        && (process.platform !== "win32" || /^[A-Za-z]:[\\/]/.test(value));
}

/** Returns the plain form of a Windows extended local drive path, or the value unchanged. */
export function plainLocalPath(value) {
    return process.platform === "win32" && typeof value === "string" && /^\\\\\?\\[A-Za-z]:\\/.test(value) ? value.slice(4) : value;
}

export async function existingDirectory(value) {
    value = plainLocalPath(value);
    if (!localPath(value)) return "";
    try {
        const actual = await realpath(value);
        return localPath(actual) && (await stat(actual)).isDirectory() ? resolve(actual) : "";
    } catch { return ""; }
}

/** Build navigation facts only from this installation's current records. Deny unknown locations. */
export function identity(entry, app, healthy) {
    const w = entry?.workspace ?? {};
    const registered = Boolean(app?.visible && healthy);
    const cli = !app && cliWorkspace(w);
    const source = registered ? "desktop" : cli ? "cli" : "unconfirmed";
    let location = place(app?.execution_location ?? w.execution_location, app?.host_id ?? w.remote_host_id ?? w.host_id);
    if (cli && !w.execution_location && !w.host_id && !w.remote_host_id) location = { kind: "local", host: null };
    const disk = place(w.execution_location, w.remote_host_id ?? w.host_id);
    if (["cloud", "remote"].includes(disk.kind)) location = disk;
    const cwd = w.cwd || entry?.events?.facts.start.cwd || app?.worktree_path
        || (["branch", "folder"].includes(app?.workspace_type) ? app.source_path || app.main_repo_path : "") || "";
    const remote = ["remote", "cloud"].includes(location.kind);
    // A session listed more than once in the app's records stays an app session, but the board cannot tell which record to open.
    const duplicateRecords = Boolean(registered && app.duplicate);
    return { source, remote, remoteHost: location.host, executionLocation: location.kind, cwd, canOpenDesktop: registered && !duplicateRecords, duplicateRecords,
        candidate: source !== "unconfirmed" && location.kind === "local" ? cwd : "" };
}

function newest(map) {
    return map ? [...map.values()].sort((a, b) => b.at - a.at)[0] ?? null : null;
}

function recordedTime(value) {
    if (typeof value !== "string") return 0;
    return Date.parse(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d+)?$/.test(value) ? `${value.replace(" ", "T")}Z` : value) || 0;
}

export function buildCard(id, entry, app, healthy, cost, seenAt, now, localDirectory, timing = preferences) {
    const w = entry?.workspace ?? {};
    const f = entry?.events?.facts;
    const { candidate, ...client } = identity(entry, app, healthy);
    const current = !client.remote;
    const live = Boolean(current && entry?.live);
    const backgroundRunning = Boolean(live && entry.backgroundRunning && client.executionLocation === "local");
    const question = current ? newest(f?.questions) : null, permission = current ? newest(f?.permissions) : null;
    const lastActivityAt = f?.lastEventAt || 0;
    const lastUpdatedAt = Math.max(...[w.updated_at, app?.updated_at, app?.session_updated_at].map(recordedTime));
    const pr = pull(app);
    let failure = current ? f?.failure ?? null : null;
    if (failure?.error && (healthy && app ? app.is_running || !app.was_interrupted || app.interruption_reason !== "error" : live && f?.openTurn)) failure = null;
    const stoppedAt = recordedTime(app?.session_updated_at) || lastUpdatedAt;
    const newerTurn = stoppedAt > 0 && f && f.lastTurnEndAt > stoppedAt;
    const interrupted = client.canOpenDesktop && client.executionLocation === "local" && !app.is_running && app.was_interrupted && !backgroundRunning && !newerTurn;
    if (!failure && interrupted && app.interruption_reason === "error") {
        failure = { at: stoppedAt, summary: "The session stopped after an error.", error: true };
    }
    // The window ends at the recorded completion plus the saved hours, so reading, restarting or changing a setting never restarts it.
    const finishedUntil = current && f?.lastTurnEndAt && !f.openTurn && !failure && !backgroundRunning && !entry?.checkingBackground && f.lastTurnSource !== "system"
        ? f.lastTurnEndAt + timing.finishedHours * 3600000 : 0;
    const unread = now < finishedUntil && f.lastTurnEndAt > seenAt;
    let lane = "", reason = "", stateSince = 0;
    if (question || permission) {
        lane = "needs"; reason = question ? question.kind === "plan" ? "Plan waiting for your approval" : "Question waiting for your answer" : "Permission request waiting";
        stateSince = f.needsSince;
    } else if (failure) { lane = "failed"; reason = failure.error ? "Stopped by an error" : "Task ended unsuccessfully"; stateSince = failure.at; }
    else if (interrupted) { lane = "stopped"; reason = ["paused", "pause"].includes(app.interruption_reason) ? "Paused" : "Interrupted"; }
    else if (live && f?.openTurn) { lane = "working"; reason = "Working"; stateSince = f.turnStartedAt; }
    else if (backgroundRunning) { lane = "working"; reason = "Background command running"; }
    const repo = w.repository || f?.start.repository || "";
    const repositoryUrl = repository(app?.repository_url) || repository(w.repository_url) || repository(repo);
    const registered = healthy && app && !app.duplicate;
    const sessionKind = registered && app.project_root ? "project" : client.source === "cli" ? "cli" : registered && app.workspace_id ? "workspace"
        : registered && app.session_type === "general_chat" ? "chat" : "unknown";
    const chat = sessionKind === "chat" || (sessionKind === "unknown" && !app && /[\\/]chats[\\/]/i.test(client.cwd));
    const repoName = (repositoryUrl ? new URL(repositoryUrl).pathname : repoPattern.test(repo) ? repo : "").replace(/\/$/, "").split("/").at(-1)?.replace(/\.git$/, "");
    const name = [app?.name, app?.title, w.name].find(v => v && v !== "New session") || clean(w.summary, 120) || clean(f?.lastHumanText, 60) || "New session";
    const card = { id, ...client, displayFolder: plainLocalPath(client.cwd), localDirectory: candidate ? localDirectory || "" : "",
        repositoryUrl, project: app?.project_name || repoName || (chat ? "Chat" : basename(client.cwd) || "Other"),
        name: clean(name, 120), lane, localLane: lane, reason, stateSince, action: null, finishedUntil, branch: app?.branch || w.branch || f?.start.branch || "", mode: app?.mode || "", chat,
        sessionKind, myCopilot: Boolean(registered && app.my_copilot), automation: Boolean(registered && app.automation),
        parentId: registered ? app.parent_session_id || null : null, agentMerge: Boolean(app?.agent_merge_enabled), live, backgroundRunning,
        lastActivityAt, lastUpdatedAt, workingSince: lane === "working" ? stateSince : 0, tool: lane === "working" ? f.tool : "",
        lastText: failure?.summary || f?.lastText || "", lastTurnEndAt: f?.lastTurnEndAt || 0, question, permission, failure, pr, unread,
        onDisk: Boolean(entry), inApp: client.canOpenDesktop, inSnapshot: false, cost: cost ?? null,
        // Only a CLI session the app does not list is tagged; app sessions can load Agency's plugins too.
        agency: client.source === "cli" && Boolean(f?.agency),
        selectedModel: app?.model || f?.selectedModel || null, lastResponseModel: f?.lastResponseModel || null,
        // The effort belongs to the selected model, so it comes from the same record; an app row without one does not borrow the file's.
        reasoningEffort: (app?.model ? app.reasoning_effort : f?.reasoningEffort) || null };
    settle(card, null, now, timing);
    return card;
}

const names = list => list.length > 2 ? `${list.slice(0, 2).join(", ")} and ${list.length - 2} more` : list.join(" and ");
const result = (lane, reason, action = null, stateSince = 0) => ({ lane, reason, action, stateSince });
const needs = (reason, id, url = "", owner = false) => result("needs", reason, { id, url, owner });

/** Reads the session's own open pull request facts in the order of the approved author table; null means nothing is owed here. */
function authorAction(facts, head) {
    if (facts.changesRequestedBy?.length) return needs(`Changes requested by ${names(facts.changesRequestedBy)}`, `changes:${head}:${facts.changesRequestedBy.join(",")}`);
    if (facts.requiredCheckFailed) return needs("A required check failed", `check:${head}`);
    if (facts.conflict) return needs("Resolve the merge conflict", `conflict:${head}`);
    if (facts.behind) return needs("Update the branch before it can merge", `behind:${head}`);
    const threads = facts.threads ?? [];
    const reply = threads.find(t => t.mentionsViewer || (!t.mentionsOthers && facts.soleAuthor));
    if (reply) return needs("Reply to a review comment", `thread:${reply.url}`, reply.url);
    const unclear = threads.find(t => !t.mentionsViewer && !t.mentionsOthers);
    if (unclear) return needs("Check who must answer this comment", `owner:${unclear.url}`, unclear.url, true);
    if (facts.queued) return result("waiting", "In the merge queue");
    if (facts.autoMerge) return result("waiting", "Auto-merge is on");
    if (facts.reviewRequests?.length) return result("waiting", `Waiting for review from ${names(facts.reviewRequests)}`);
    if (facts.reviewRequired) return needs("Request a reviewer", `reviewer:${head}`);
    if (facts.checksPending) return result("waiting", "Waiting for required checks");
    return null;
}

/**
 * Picks the status when no question, failure, stop or running work applies, from the first matching row of the approved table.
 * @remarks live is the linked pull request read, { value, status }; null means no live reader, so the recorded state counts as confirmed.
 * It runs on every board build, so a changed setting recalculates from the original completion and activity times.
 */
export function decide(card, live, now, prefs = preferences) {
    const pr = card.pr, fresh = live?.status === "fresh" ? live.value : null, open = ["open", "draft"].includes(pr?.state);
    const own = Boolean(pr && (!pr.source || fresh?.viewerDidAuthor === true)), finished = now < card.finishedUntil;
    if (card.remote) return result("unknown", "Remote activity is not available.");
    if (own && open) {
        if (live && !fresh) return result("unknown", live.status === "failed" ? "The pull request could not be checked" : "Checking the pull request");
        if (pr.state === "draft") return needs("Finish the draft pull request or mark it ready", `draft:${pr.number}`);
        return (fresh && authorAction(fresh, fresh.head || "")) || result("waiting", "Pull request open");
    }
    if (pr?.source && open && fresh?.viewerDidAuthor === false) {
        if (fresh.viewerRequested) return needs("Review requested", `review:${fresh.head || ""}`, pr.url);
        if (fresh.teamRequested) return needs("Check who must answer this comment", `team:${fresh.head || ""}`, pr.url, true);
        if (fresh.viewerReviewed) return result("waiting", "Waiting for the author");
    }
    if (card.duplicateRecords) return result("unknown", "Copilot lists this session more than once");
    if (finished) return result("done", "Finished", null, card.lastTurnEndAt);
    if (own) return result("archive", `Pull request ${pr.state}`);
    // A session that owns ongoing work, such as a session automation, is not suggested for archiving because its last turn is old.
    if (!card.live && !card.automation && prefs.archiveDays !== null && card.lastActivityAt && now - card.lastActivityAt > prefs.archiveDays * day) {
        return result("archive", `Idle for over ${prefs.archiveDays} ${prefs.archiveDays === 1 ? "day" : "days"}`);
    }
    return result("quiet", "");
}

/** Sets the card's status from decide unless a local question, failure, stop or running work already decided it. */
export function settle(card, live, now, prefs = preferences) {
    if (urgent.has(card.localLane)) return card;
    return Object.assign(card, decide(card, live, now, prefs));
}

/**
 * Applies the linked pull request read, then decides the status again.
 * @remarks Only a fresh result changes the recorded state and title; a checking or failed read keeps them and can only make the status unconfirmed.
 */
export function applyPullState(card, live, now = Date.now(), prefs = preferences) {
    if (!live || !card.pr || ["merged", "closed"].includes(card.pr.state)) return;
    const value = live.status === "fresh" ? live.value : null, state = String(value?.state || "").toLowerCase();
    if (["open", "draft", "merged", "closed"].includes(state)) card.pr = { ...card.pr, state, title: clean(value.title, 200) || card.pr.title };
    settle(card, live, now, prefs);
}
