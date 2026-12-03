import { lstat, open } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { sessionId } from "./events.mjs";
import { repository } from "./cards.mjs";

// Reads return open, query and close times and cache reuse from the read they already do, for docs/ux/performance.md.
// No extra queries, SQL text, row contents or raw errors reach measurements.
async function fileInfo(path) {
    try { return await lstat(path, { bigint: true }); } catch (e) { if (e.code === "ENOENT") return null; throw e; }
}

async function prefix(path, count) {
    const bytes = Buffer.alloc(count), file = await open(path, "r");
    try { const { bytesRead } = await file.read(bytes, 0, count, 0); return bytes.subarray(0, bytesRead); }
    finally { await file.close(); }
}

function stamp(info) {
    return info ? `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}` : "";
}

async function walRevision(path) {
    const wal = await fileInfo(`${path}-wal`);
    if (!wal?.size) return "";
    if (!wal.isFile() || !(await fileInfo(`${path}-shm`))?.isFile()) throw new Error("WAL not ready");
    const [header, index] = await Promise.all([prefix(`${path}-wal`, 32), prefix(`${path}-shm`, 100)]);
    // Both published copies of the WAL index header must agree. Include the checkpoint progress too.
    if (header.length !== 32 || index.length !== 100 || !index.subarray(0, 48).equals(index.subarray(48, 96))) throw new Error("WAL is changing");
    return `${stamp(wal)}:${header.toString("hex")}:${index.toString("hex")}`;
}

/** Never create the producer's database or its missing WAL side files. */
async function readOnly(path, read) {
    const info = await fileInfo(path);
    if (!info) return { status: "missing" };
    if (!info.isFile()) throw new Error("Not a regular database");
    const header = await prefix(path, 20);
    if (header.toString("ascii", 0, 16) !== "SQLite format 3\0") throw new Error("Not a SQLite database");
    const uri = pathToFileURL(path);
    uri.searchParams.set("mode", "ro");
    const walMode = header[18] === 2 || header[19] === 2;
    const revision = walMode ? await walRevision(path) : "";
    // With no WAL content, immutable=1 reads the main file alone and creates no side files; a writer racing the read is caught below.
    // With WAL content, readonly_shm=1 uses the writer's index without writing read marks or recovering into the producer's -shm file.
    // The earlier no-lock VFS let close believe it was alone, so it tried to checkpoint into the read-only file and Windows retried that write for about 1.4 seconds.
    const immutable = walMode && !revision;
    if (immutable) uri.searchParams.set("immutable", "1");
    else if (walMode) uri.searchParams.set("readonly_shm", "1");
    const { DatabaseSync } = await import("node:sqlite");
    // Open, query and close times come from this one read, so measuring them adds no query.
    let at = performance.now(), result;
    const db = new DatabaseSync(uri.href, { readOnly: true, allowExtension: false, enableDoubleQuotedStringLiterals: false }), timing = { openMs: performance.now() - at };
    try {
        at = performance.now();
        db.exec("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=100; BEGIN");
        const value = read(db, `${info.dev}:${info.ino}:${info.birthtimeNs}`, stamp(info) + revision);
        if (immutable && (await walRevision(path) || stamp(info) !== stamp(await fileInfo(path)))) throw new Error("Database changed during read");
        timing.queryMs = performance.now() - at;
        result = { status: "ok", value, timing };
    } finally { at = performance.now(); db.close(); timing.closeMs = performance.now() - at; }
    return result;
}

/** A short, single-line reason with no file paths, for About and the log. */
export function failureReason(error) {
    if (error?.syscall && error.code) return `The database file could not be opened (${error.code}).`;
    // SQLite names a missing column by the query's short table name; give the real table name instead.
    const text = String(error?.message || error || "Unknown error").replace(/\s+/g, " ").trim().replace(/\b(s|w|p|cpl|wpl|pw|wt|b)\.(?=\w)/g, (_, alias) => `${tableNames[alias]}.`);
    return text.length > 200 ? `${text.slice(0, 199)}…` : text;
}
const tableNames = { s: "sessions", w: "workspaces", p: "projects", cpl: "chat_parent_links", wpl: "workspace_parent_links", pw: "workspaces", wt: "worktrees", b: "project_repository_bindings" };

function desktopRows(db) {
    // Any version is read. Only a missing table or column the query needs stops the read, and SQLite's message names it.
    const version = db.prepare("PRAGMA user_version").get().user_version;
    try { return { version, ...sessionRows(db) }; } catch (e) { e.version = version; throw e; }
}

// A location tooltip can show a provider's recorded HTTPS address without enabling a new navigation action.
function locationUrl(value) {
    if (typeof value !== "string" || !/^https:\/\//i.test(value) || /[\s\\?#]/.test(value)) return "";
    try {
        const url = new URL(value);
        return !url.username && !url.password && url.pathname !== "/" ? url.href : "";
    } catch { return ""; }
}

function sessionRows(db) {
    const columns = table => new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(row => row.name));
    const s = columns("sessions"), w = columns("workspaces"), projects = columns("projects"), bindings = columns("project_repository_bindings");
    const optional = (cols, prefix, key, alias = key) => `${cols.has(key) ? `${prefix}.${key}` : "NULL"} AS ${alias}`;
    const hasWorktree = w.has("worktree_id") && columns("worktrees").has("path");
    const hasMain = projects.has("main_repo_path"), hasRoots = columns("persistent_projects").has("session_id");
    const cpl = columns("chat_parent_links"), accounts = columns("accounts"), state = columns("app_state");
    const locations = new Map(), roots = new Set(hasRoots ? db.prepare("SELECT session_id FROM persistent_projects").all().map(row=>row.session_id) : []);
    const hostRepo = ["github_owner","github_repo","github_account_id"].every(k => projects.has(k)) && accounts.has("id") && accounts.has("host");
    const binding = bindings.has("remote_url") && bindings.has("project_id")
        ? "(SELECT min(b.remote_url) FROM project_repository_bindings b WHERE b.project_id=p.id HAVING count(DISTINCT b.remote_url)=1)" : "NULL";
    for (const row of db.prepare(`SELECT p.id,p.name,${optional(projects,"p","container_kind","kind")},${optional(projects,"p","main_repo_path","path")},
        ${binding} AS binding,${hostRepo ? "(SELECT a.host FROM accounts a WHERE a.id=p.github_account_id) AS host,p.github_owner AS owner,p.github_repo AS repo" : "NULL AS host"}
        FROM projects p`).iterate()) {
        const fromHost = row.host && /^[a-z0-9.-]+$/i.test(row.host) && row.owner && row.repo ? repository(`https://${row.host}/${row.owner}/${row.repo}`) : "";
        locations.set(row.id, {id:row.id, name:row.name, kind:["repository","folder","collection"].includes(row.kind) ? row.kind : "unknown",
            path:row.path || "", repositoryUrl:locationUrl(row.binding) || fromHost});
    }
    const myCopilot = state.has("key") && state.has("value") ? db.prepare("SELECT value FROM app_state WHERE key='my_copilot_session_id'").get()?.value : null;
    const runs = columns("workflow_runs");
    const runIds = key => new Set(runs.has(key) ? db.prepare(`SELECT DISTINCT ${key} AS id FROM workflow_runs WHERE ${key} IS NOT NULL`).all().map(row=>row.id) : []);
    const sessionRuns = runIds("session_id"), workspaceRuns = runIds("workspace_id");
    const side = columns("session_side_chats"), workSide = columns("workspace_side_chats");
    const hasSide = side.has("session_id") && side.has("parent_session_id"), hasWorkSide = workSide.has("session_id") && workSide.has("workspace_id");
    const sideParent = hasSide ? "side.parent_session_id" : "NULL", workSideParent = hasWorkSide ? "side_parent.session_id" : "NULL";
    const query = `SELECT s.id, s.title, s.session_type, s.archived_at, s.execution_location, s.is_running, s.was_interrupted, s.interruption_reason, s.mode,
        ${optional(s, "s", "model")}, ${optional(s, "s", "reasoning_effort")}, ${optional(s, "s", "updated_at", "session_updated_at")},
        w.id AS workspace_id, w.archived_at AS workspace_archived_at, w.name, w.branch, w.agent_merge_enabled,
        w.created_pr_repo_full_name, w.created_pr_state, w.created_pr_number, w.source_pr_repo_full_name, w.source_pr_number, w.source_pr_title,
        ${["created_pr_html_url", "source_pr_html_url", "source_pr_state", "host_id", "workspace_type", "source_path", "updated_at"].map(k => optional(w, "w", k)).join(",")},
        ${hasWorktree ? "wt.path" : "NULL"} AS worktree_path, ${hasMain ? "p.main_repo_path" : "NULL"} AS main_repo_path, p.name AS project_name,
        p.id AS location_id, coalesce(wpl.parent_workspace_id,${hasWorkSide ? "work_side.workspace_id" : "NULL"}) AS parent_workspace_id,
        coalesce(pw.session_id,${workSideParent}) AS workspace_parent_session_id,
        coalesce(${cpl.has("coordinating_creator_session_id") ? "cpl.coordinating_creator_session_id," : ""}cpl.parent_session_id,
            ${w.has("coordinating_creator_session_id") ? "w.coordinating_creator_session_id," : ""}pw.session_id,${sideParent},${workSideParent},
            ${w.has("creator_session_id") ? "w.creator_session_id" : "NULL"}) AS parent_session_id
        FROM sessions s LEFT JOIN workspaces w ON w.session_id=s.id LEFT JOIN projects p ON p.id=w.project_id
        LEFT JOIN chat_parent_links cpl ON cpl.session_id=s.id LEFT JOIN workspace_parent_links wpl ON wpl.child_workspace_id=w.id
        LEFT JOIN workspaces pw ON pw.id=wpl.parent_workspace_id ${hasWorktree ? "LEFT JOIN worktrees wt ON wt.id=w.worktree_id" : ""}
        ${hasSide ? "LEFT JOIN session_side_chats side ON side.session_id=s.id" : ""}
        ${hasWorkSide ? "LEFT JOIN workspace_side_chats work_side ON work_side.session_id=s.id LEFT JOIN workspaces side_parent ON side_parent.id=work_side.workspace_id" : ""}`;
    const rows = new Map(), duplicates = new Map();
    const archived = row => Boolean(row.archived_at || row.workspace_archived_at);
    for (const row of db.prepare(query).iterate()) {
        if (!sessionId.test(row.id)) continue;
        row.project_root = roots.has(row.id) && row.session_type === "agent";
        row.my_copilot = row.id === myCopilot;
        row.automation = sessionRuns.has(row.id) || workspaceRuns.has(row.workspace_id);
        row.repository_url = locations.get(row.location_id)?.repositoryUrl || "";
        row.visible = !row.archived_at && (row.workspace_id ? !row.workspace_archived_at : ["general_chat", "agent"].includes(row.session_type));
        const first = rows.get(row.id);
        if (!first) { rows.set(row.id, row); continue; }
        const seen = duplicates.get(row.id) ?? { archived: archived(first), visible: first.visible };
        duplicates.set(row.id, { archived: seen.archived && archived(row), visible: seen.visible || row.visible });
    }
    // Two workspace rows or two parent links make a session ambiguous. Its records are not used, but the app still lists it.
    for (const [id, { archived, visible }] of duplicates) rows.set(id, { id, visible, archived_at: archived ? 1 : null, duplicate: true });
    // Only sessions the board can show are counted, because About says they cannot be opened from the board.
    return { rows, locations, hasRoots, duplicates: [...duplicates.values()].filter(d => d.visible).length };
}

/** Healthy empty results replace old records. Failures keep labels in memory only, never current registration. */
export function desktopStore(path) {
    let rows = new Map();
    return async () => {
        let result;
        try { result = path ? await readOnly(path, desktopRows) : { status: "disabled" }; }
        catch (e) { result = { status: "unavailable", reason: failureReason(e), version: Number.isInteger(e?.version) ? e.version : null }; }
        if (result.status !== "ok") return { status: result.status, rows, version: result.version ?? null, reason: result.reason || "", duplicates: 0 };
        rows = result.value.rows;
        return { status: "ok", rows, locations: result.value.locations, hasRoots: result.value.hasRoots, version: result.value.version, reason: "", duplicates: result.value.duplicates, timing: result.timing };
    };
}

const totals = ["calls", "pricedCalls", "input", "output", "cacheRead", "cacheWrite"];
const query = `SELECT session_id AS id, model, count(*) AS calls, count(total_nano_aiu) AS pricedCalls, sum(coalesce(total_nano_aiu,0)) AS nano,
    sum(coalesce(input_tokens,0)) AS input, sum(coalesce(output_tokens,0)) AS output, sum(coalesce(cache_read_tokens,0)) AS cacheRead,
    sum(coalesce(cache_write_tokens,0)) AS cacheWrite FROM assistant_usage_events WHERE id > ? GROUP BY session_id, model`;

/** Counts recorded calls, not estimates. The usage store is the only billing source so transcript copies cannot double the charge. */
export function usageStore(path) {
    let identity, reconciled, last = 0, costs = new Map();
    return async full => {
        let result;
        try {
            result = await readOnly(path, (db, nextIdentity, revision) => {
                const newest = db.prepare("SELECT max(id) AS id FROM assistant_usage_events").get().id ?? 0;
                const from = nextIdentity === identity && newest >= last && !(full && revision !== reconciled) ? last : 0;
                const next = new Map(from ? costs : []);
                if (newest > from) {
                    const q = db.prepare(query);
                    q.setReadBigInts(true);
                    for (const row of q.iterate(from)) {
                        if (!sessionId.test(row.id)) continue;
                        const model = row.model || "unknown";
                        const cost = { calls: 0, pricedCalls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, ...next.get(row.id) };
                        const models = [...(cost.models || [])];
                        const i = models.findIndex(m => m.model === model);
                        const entry = { model, ...models[i] };
                        for (const field of totals) {
                            entry[field] = (entry[field] ?? 0) + Number(row[field]);
                            cost[field] += Number(row[field]);
                        }
                        entry.dollars = entry.pricedCalls ? (entry.dollars ?? 0) + Number(row.nano) / 1e11 : null;
                        cost.dollars = cost.pricedCalls ? (cost.dollars ?? 0) + Number(row.nano) / 1e11 : null;
                        if (i < 0) models.push(entry); else models[i] = entry;
                        cost.models = models.sort((a, b) => (b.dollars ?? -1) - (a.dollars ?? -1));
                        next.set(row.id, cost);
                    }
                }
                return { next, newest, nextIdentity, reconciled: !from || full ? revision : reconciled, reused: from ? 1 : 0 };
            });
        } catch { result = { status: "unavailable" }; }
        if (result.status === "ok") {
            ({ next: costs, newest: last, nextIdentity: identity, reconciled } = result.value);
            return { status: "ok", costs, timing: result.timing, reused: result.value.reused };
        }
        last = 0; costs = new Map();
        return { status: result.status, costs };
    };
}
