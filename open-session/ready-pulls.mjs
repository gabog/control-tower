import { createHash } from "node:crypto";

// An optional measure(kind, ms, counts) times the existing account discovery and pull request batch, with a closed outcome word and a host count.
// It never adds a GitHub call and never passes hostnames, accounts, URLs or command output. See docs/ux/performance.md.
const domain = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/;
const repoName = /^(?!\.+\/)([a-z\d_.-]+)\/(?!\.+$)([a-z\d_.-]+)$/i;
const identity = "id number title url state isDraft viewerDidAuthor repository{nameWithOwner}";
const reviewPage = "nodes{author{login} state} pageInfo{hasNextPage endCursor}";
const details = `id number url updatedAt headRefOid state isDraft viewerDidAuthor repository{nameWithOwner viewerPermission isArchived}
    mergeable mergeStateStatus isInMergeQueue autoMergeRequest{enabledAt} reviewDecision statusCheckRollup{state}
    latestOpinionatedReviews(first:100){${reviewPage}}`;
// status() keeps the last attempt, last success, current failure and recorded cause for account discovery and for each host.
// A cause is kept only when the error itself records it, and never carries command output. See docs/ux/board-updates.md.
// A recheck or failed read sets status "unconfirmed" and keeps the old result only in previousStatus, which never counts as ready.
const notice = (host, message, kind = "error") => ({ items: [], notices: [{ host, message, kind }] });
/** Distinguishes failure to start a command from a timeout or an error returned by a running command. */
export function failureCause(error) {
    if (typeof error?.code === "string" && error.syscall?.startsWith("spawn")) return "start";
    if (error?.killed || error?.signal) return "timeout";
    const text = [error?.message, error?.stderr].filter(value => typeof value === "string").join(" ");
    if (/\bHTTP 401\b|authentication/i.test(text)) return "auth";
    if (/\bHTTP 403\b|forbidden/i.test(text)) return "denied";
    return "";
}
const keyOf = url => createHash("sha256").update(url.toLowerCase()).digest("hex");
/** Only the chosen public, enterprise cloud or explicitly trusted enterprise server may receive a GitHub read. */
export function trustedPullHost(host, extraHost = "") {
    return domain.test(host) && host !== "dev.azure.com" && (host === "github.com" || host.endsWith(".ghe.com") || host === extraHost.toLowerCase());
}

function address(host, repo, number, url) {
    if (typeof repo !== "string" || !repoName.test(repo) || !Number.isSafeInteger(number) || number <= 0) return null;
    const expected = `https://${host}/${repo}/pull/${number}`;
    return typeof url === "string" && url.toLowerCase() === expected.toLowerCase() ? expected : null;
}

/** Rebuild the external address from the selected host and a current host-verified item, never from window input. */
export function readyPullUrl(item, host, extraHost = "") {
    if (!item || item.host !== host || !trustedPullHost(host, extraHost)) return null;
    const url = address(host, item.repo, item.number, item.url);
    return url && keyOf(url) === item.id ? url : null;
}

/** Match only current session links with the same host, repository and pull number. */
export function linkReadyPulls(result, cards, pullUrl) {
    if (!result?.items.length) return result;
    const sessions = new Map();
    for (const card of cards) {
        const key = pullUrl(card)?.toLowerCase();
        if (key) { if (!sessions.has(key)) sessions.set(key, []); sessions.get(key).push(card.id); }
    }
    return { ...result, items: result.items.map(item => ({ ...item, sessionIds: sessions.get(item.url.toLowerCase()) ?? [] })) };
}

function approvals(connection) {
    if (!Array.isArray(connection?.nodes) || connection.pageInfo?.hasNextPage !== false) return null;
    const opinions = new Map();
    for (const node of connection.nodes) {
        if (typeof node?.author?.login !== "string" || !node.author.login || !["APPROVED", "CHANGES_REQUESTED", "DISMISSED"].includes(node.state)) return null;
        const author = node.author.login.toLowerCase();
        if (opinions.has(author) && opinions.get(author) !== node.state) return null;
        opinions.set(author, node.state);
    }
    return [...opinions.values()].filter(state => state === "APPROVED").length;
}

function classify(base, facts) {
    if (["CLOSED","MERGED"].includes(facts.state) || facts.isDraft === true || facts.viewerDidAuthor === false ||
        facts.autoMergeRequest != null || facts.isInMergeQueue === true || facts.mergeable === "CONFLICTING" ||
        ["BEHIND","BLOCKED","DIRTY","DRAFT","UNSTABLE"].includes(facts.mergeStateStatus) ||
        ["CHANGES_REQUESTED","REVIEW_REQUIRED"].includes(facts.reviewDecision) ||
        ["PENDING","EXPECTED","ERROR","FAILURE"].includes(facts.statusCheckRollup?.state) ||
        facts.repository?.isArchived === true || ["READ","TRIAGE"].includes(facts.repository?.viewerPermission)) return null;
    const checks = facts.statusCheckRollup === null ? "none" : facts.statusCheckRollup?.state === "SUCCESS" ? "passed" : "unknown";
    const review = facts.reviewDecision === null ? "not-required" : facts.reviewDecision === "APPROVED" ? "approved" : "unknown";
    const approvalCount = approvals(facts.latestOpinionatedReviews), autoMerge = facts.autoMergeRequest === null ? "off" : "unknown";
    const missing = [];
    if (checks === "unknown") missing.push("checks");
    if (review === "unknown") missing.push("review requirements");
    if (approvalCount === null || (review === "approved" && !approvalCount)) missing.push("the approval count");
    if (autoMerge !== "off") missing.push("auto-merge");
    if (facts.isInMergeQueue !== false) missing.push("the merge queue");
    if (facts.repository?.isArchived !== false || !["WRITE","MAINTAIN","ADMIN"].includes(facts.repository?.viewerPermission)) missing.push("merge permission");
    if (facts.mergeable !== "MERGEABLE" || facts.mergeStateStatus !== "CLEAN" || facts.viewerDidAuthor !== true ||
        facts.state !== "OPEN" || facts.isDraft !== false) missing.push("merge readiness");
    return { ...base, status: missing.length ? "unconfirmed" : "ready", checks, review, approvalCount, autoMerge,
        warning: missing.length ? `Could not confirm ${missing.join(", ")}.` : "", sessionIds: [] };
}

function candidate(host, node) {
    if (!node || typeof node.id !== "string" || !node.id || node.id.length > 256 || typeof node.viewerDidAuthor !== "boolean" ||
        typeof node.isDraft !== "boolean" || !["OPEN","MERGED","CLOSED"].includes(node.state))
        throw new Error("list");
    if (!node.viewerDidAuthor || node.state !== "OPEN" || node.isDraft !== false) return null;
    const repo = node.repository?.nameWithOwner, url = address(host, repo, node.number, node.url);
    if (!url || typeof node.title !== "string" || !node.title.trim()) throw new Error("list");
    return { id: keyOf(url), host, repo, number: node.number, title: node.title, url };
}

async function discover(host, query, stopped) {
    let account, after = null;
    const items = new Map(), cursors = new Set();
    async function read(text) {
        let output;
        try { output = (await query(host, text)).stdout; }
        catch (error) { if (!error.stdout) throw error; output = error.stdout; } // gh also returns partial GraphQL data on a nonzero exit.
        return JSON.parse(output);
    }
    async function allReviews(row) {
        let connection = row.latestOpinionatedReviews;
        if (connection?.pageInfo?.hasNextPage !== true || !Array.isArray(connection.nodes) || !row.updatedAt || !row.headRefOid) return connection;
        const nodes = [...connection.nodes], seen = new Set();
        while (connection.pageInfo.hasNextPage) {
            const cursor = connection.pageInfo.endCursor;
            if (stopped() || typeof cursor !== "string" || !cursor || cursor.length > 1024 || seen.has(cursor)) return null;
            seen.add(cursor);
            let result;
            try { result = await read(`query{viewer{id} node(id:${JSON.stringify(row.id)}){... on PullRequest{id viewerDidAuthor state updatedAt headRefOid latestOpinionatedReviews(first:100,after:${JSON.stringify(cursor)}){${reviewPage}}}}}`); }
            catch (error) { if (failureCause(error) === "start") throw error; return null; }
            if (result?.data?.viewer?.id !== account) throw new Error("account");
            const pull = result.data.node;
            if (result.errors?.length || pull?.id !== row.id || pull.updatedAt !== row.updatedAt || pull.headRefOid !== row.headRefOid ||
                pull.viewerDidAuthor !== true || pull.state !== "OPEN") return null;
            connection = pull.latestOpinionatedReviews;
            if (!Array.isArray(connection?.nodes) || typeof connection.pageInfo?.hasNextPage !== "boolean") return null;
            nodes.push(...connection.nodes);
        }
        return { nodes, pageInfo: connection.pageInfo };
    }
    try {
        do {
            const args = `first:25,states:OPEN${after === null ? "" : `,after:${JSON.stringify(after)}`}`;
            const page = await read(`query{viewer{id login pullRequests(${args}){pageInfo{hasNextPage endCursor} nodes{${identity}}}}}`);
            if (stopped()) break;
            const viewer = page.data?.viewer;
            if (!viewer?.id || !viewer.login || (account && viewer.id !== account)) throw new Error("account");
            account = viewer.id;
            const pulls = viewer.pullRequests, info = pulls?.pageInfo;
            if (page.errors?.length || !Array.isArray(pulls?.nodes) || typeof info?.hasNextPage !== "boolean") throw new Error("list");
            const batch = pulls.nodes.map(node => ({ node, base: candidate(host, node) })).filter(row => row.base);
            if (batch.length) {
                let result;
                try { result = await read(`query{viewer{id} nodes(ids:${JSON.stringify(batch.map(row => row.node.id))}){... on PullRequest{${details}}}}`); }
                catch (error) {
                    if (failureCause(error) === "start") throw error;
                    // Other incomplete details still identify the viewer's open pulls.
                }
                if (stopped()) break;
                if (result?.data?.viewer && result.data.viewer.id !== account) throw new Error("account");
                for (const [i, { node, base }] of batch.entries()) {
                    let row = result?.data?.viewer?.id === account ? result.data.nodes?.[i] : undefined;
                    if (row && (row.id !== node.id || (row.url && (typeof row.url !== "string" || row.url.toLowerCase() !== base.url.toLowerCase())))) {
                        items.delete(base.id); continue;
                    }
                    row = { ...row };
                    if (!address(host, row.repository?.nameWithOwner, row.number, row.url)) delete row.repository;
                    for (const error of result?.errors ?? []) {
                        const path = error.path;
                        if (!Array.isArray(path) || path[0] !== "nodes" || path.length < 2) { row = {}; break; }
                        if (path[1] === i) { if (path.length < 3) row = {}; else delete row[path[2]]; }
                    }
                    let item = classify(base, row);
                    if (item && row.latestOpinionatedReviews?.pageInfo?.hasNextPage === true) {
                        row.latestOpinionatedReviews = await allReviews(row);
                        item = classify(base, row);
                    }
                    if (item) items.set(item.id, item); else items.delete(base.id);
                }
            }
            after = info.hasNextPage ? info.endCursor : null;
            if (info.hasNextPage && (typeof after !== "string" || !after || after.length > 1024 || cursors.has(after))) throw new Error("list");
            cursors.add(after);
        } while (after !== null);
    } catch (error) {
        const cause = failureCause(error);
        if (cause === "start") return { ...notice(host, "The GitHub command line was found but could not start."), failure: "list", cause };
        if (!account || error.message === "account") return { ...notice(host, `Could not confirm your account on ${host}. Check the GitHub CLI account for this host, then select Refresh.`), failure: "account", cause };
        return { ...notice(host, `Could not read all your pull requests on ${host}. Check your access there, then select Refresh.`), failure: "list", cause };
    }
    return { items: [...items.values()].sort((a,b) => Number(a.status !== "ready") - Number(b.status !== "ready") ||
        a.repo.localeCompare(b.repo) || a.number - b.number), notices: [] };
}

/** Read the selected host, or supported hosts with saved active accounts. Expired reads never leave an old pull marked ready. */
export function createReadyPulls({ host = "", extraHost = "", readPullQuery, readPullHosts, onChange, now = Date.now, pullLifetime = 300000, measure = null }) {
    host = host.toLowerCase(); extraHost = extraHost.toLowerCase();
    let message, limit = null;
    if (host === "dev.azure.com") { message = "Control Tower does not check Azure DevOps pull requests. Check your pull requests directly on dev.azure.com."; limit = "unsupported"; }
    else if (host && !trustedPullHost(host, extraHost)) { message = "This host is not configured for trusted GitHub reads. Check the host settings, then restart Control Tower."; limit = "untrusted"; }
    else if (!readPullQuery || (!host && !readPullHosts)) { message = "Control Tower did not find the GitHub command line."; limit = "cli"; }
    const checking = notice(host, message || (host ? `Checking your pull requests on ${host}.` : "Checking your signed-in GitHub accounts."), message ? "error" : "checking");
    let snapshot = checking, expires = 0, readAt = 0, pending, closed = false, outcome = limit, checkedAt = 0;
    const discovery = { attemptAt: 0, successAt: 0, failure: false, cause: "" }, hosts = new Map();
    const unconfirmed = (item, pending) => ({ ...item, previousStatus: item.previousStatus || item.status, status: "unconfirmed",
        checks: "unknown", review: "unknown", approvalCount: null, autoMerge: "unknown", pending, stale: !pending,
        warning: pending ? "Checking current status." : "Current status could not be checked." });
    function refresh() {
        if (closed || message || pending) return pending;
        const previous = snapshot.items;
        snapshot = { ...checking, items: previous.map(item => unconfirmed(item, true)) };
        pending = (async () => {
            const started = now();
            let names = [host];
            if (!host) {
                discovery.attemptAt = started;
                const at = performance.now(), took = outcome => measure?.("github.discovery", performance.now() - at, { outcome });
                try {
                    const saved = await readPullHosts();
                    if (!Array.isArray(saved) || !saved.every(name => typeof name === "string")) throw new Error("hosts");
                    names = [...new Set(saved.map(name => name.toLowerCase()).filter(name => trustedPullHost(name)))].sort();
                } catch (error) {
                    took("failed"); Object.assign(discovery, { failure: true, cause: failureCause(error) }); outcome = "discovery";
                    return notice("", "Could not read your signed-in GitHub hosts. Check the GitHub CLI accounts, then select Refresh.");
                }
                took(names.length ? "ok" : "empty"); Object.assign(discovery, { successAt: started, failure: false, cause: "" });
                for (const name of hosts.keys()) if (!names.includes(name)) hosts.delete(name);
                if (!names.length) { outcome = "account"; return notice("", "No active signed-in GitHub account was found for github.com or a .ghe.com host. Check the GitHub CLI accounts, then select Refresh."); }
            }
            if (closed) return checking;
            const batchAt = performance.now(), results = await Promise.all(names.map(name => discover(name, readPullQuery, () => closed)));
            names.forEach((name, i) => {
                const { failure = "", cause = "" } = results[i];
                hosts.set(name, { attemptAt: started, successAt: failure ? hosts.get(name)?.successAt ?? 0 : started, failure, cause });
            });
            const failures = results.filter(result => result.failure).length;
            outcome = !failures ? "ok" : failures < results.length ? "partial" : "failed";
            measure?.("github.batch", performance.now() - batchAt, { outcome, streams: results.length, results: results.reduce((n, r) => n + r.items.length, 0) });
            if (!failures) checkedAt = started;
            return { items: results.flatMap(result => result.items), notices: results.flatMap(result => result.notices) };
        })().then(result => {
            if (!closed) {
                const failed = new Set(result.notices.filter(n=>n.kind === "error").map(n=>n.host)), found = new Set(result.items.map(item=>item.id));
                const stale = previous.filter(item=>!found.has(item.id) && (failed.has("") || failed.has(item.host))).map(item=>unconfirmed(item, false));
                snapshot = { ...result, items: [...result.items, ...stale] };
                readAt = now(); expires = readAt + pullLifetime; pending = null; onChange();
            }
        }).finally(() => { pending = null; });
        queueMicrotask(() => { if (!closed) onChange(); });
        return pending;
    }
    function status() {
        return { outcome, pending: !!pending, discovery: { ...discovery }, checkedAt, expiresAt: expires, lifetime: pullLifetime,
            hosts: [...hosts].sort(([a], [b]) => a.localeCompare(b)).map(([name, value]) => ({ name, ...value })) };
    }
    /** Applies a new saved lifetime; a longer one waits for the next read, so an old ready result is never kept past its original expiry. */
    function setLifetime(value) { if (expires) expires = Math.min(expires, readAt + value); pullLifetime = value; }
    /** Starts or stops timing; null adds nothing to the existing reads. */
    function setMeasure(fn) { measure = typeof fn === "function" ? fn : null; }
    return { refresh, status, setLifetime, setMeasure, get() { if (now() >= expires) refresh(); return snapshot; }, close() { closed = true; snapshot = checking; } };
}
