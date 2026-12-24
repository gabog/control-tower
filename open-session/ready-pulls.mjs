import { createHash } from "node:crypto";

// An optional measure(kind, ms, counts) times the existing account discovery and pull request batch, with a closed outcome word and a host count.
// It never adds a GitHub call and never passes hostnames, accounts, URLs or command output. See docs/ux/performance.md.
const domain = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/;
const repoName = /^(?!\.+\/)([a-z\d_.-]+)\/(?!\.+$)([a-z\d_.-]+)$/i;
const identity = "id number title url state isDraft viewerDidAuthor repository{nameWithOwner}";
const reviewPage = "nodes{author{login} state} pageInfo{hasNextPage endCursor}";
const markFields = `reviewDecision statusCheckRollup{state} autoMergeRequest{enabledAt}
    latestOpinionatedReviews(first:100){${reviewPage}}
    reviewRequests(first:20){nodes{requestedReviewer{...on User{login} ...on Team{name}}}}
    reviewThreads(first:100){nodes{isResolved} pageInfo{hasNextPage}}`;
const details = `id number url updatedAt headRefOid state isDraft viewerDidAuthor repository{nameWithOwner viewerPermission isArchived}
    mergeable mergeStateStatus isInMergeQueue ${markFields}`;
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

function linkedAddress(url, extraHost) {
    if (typeof url !== "string") return null;
    const match = /^https:\/\/([^/]+)\/([^/]+\/[^/]+)\/pull\/([1-9]\d*)$/i.exec(url);
    if (!match) return null;
    const [, domain, repo, digits] = match, host = domain.toLowerCase(), number = Number(digits);
    return trustedPullHost(host, extraHost) && address(host, repo, number, url) ? { host, repo, number, url } : null;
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

const reviewState = new Map([["REVIEW_REQUIRED", "required"], ["APPROVED", "approved"], ["CHANGES_REQUESTED", "changes"], [null, "none"]]);
const checkState = new Map([["SUCCESS", "passed"], ["FAILURE", "failing"], ["ERROR", "failing"], ["PENDING", "running"], ["EXPECTED", "running"]]);
const finalMark = mark => mark?.status === "fresh" && (mark.state === "merged" || mark.state === "closed");
const names = values => [...new Map(values.filter(name => typeof name === "string" && name.trim()).map(name => [name.toLowerCase(), name])).values()];

/** Keeps only the confirmed facts needed by the card and Details, separate from merge readiness and session status. */
export function pullMarkFacts(pr, viewer, checkedAt) {
    const title = typeof pr.title === "string" ? pr.title.replace(/\s+/g," ").trim().slice(0,300) : "";
    if (pr.state === "MERGED" || pr.state === "CLOSED") return { state: pr.state.toLowerCase(), status: "fresh", checkedAt, title };
    if (pr.state !== "OPEN" || typeof pr.isDraft !== "boolean") return null;
    const reviews = Array.isArray(pr.latestOpinionatedReviews?.nodes) ? pr.latestOpinionatedReviews.nodes : [];
    const requests = pr.reviewRequests?.nodes, threads = pr.reviewThreads?.nodes;
    const counted = Array.isArray(threads) && threads.every(thread => typeof thread?.isResolved === "boolean") &&
        typeof pr.reviewThreads.pageInfo?.hasNextPage === "boolean";
    const review = reviewState.get(pr.reviewDecision) ?? "unknown";
    const count = approvals(pr.latestOpinionatedReviews);
    return {
        state: pr.isDraft ? "draft" : "open", review, approvalCount: review === "approved" && count === 0 ? null : count,
        approvedBy: names(reviews.filter(node => node?.state === "APPROVED").map(node => node.author?.login)),
        changesBy: names(reviews.filter(node => node?.state === "CHANGES_REQUESTED").map(node => node.author?.login)),
        requested: Array.isArray(requests) && requests.every(node => node?.requestedReviewer?.login || node?.requestedReviewer?.name)
            ? names(requests.map(({ requestedReviewer: r }) => r.login || r.name)) : null,
        viewer, checks: pr.statusCheckRollup === null ? "none" : checkState.get(pr.statusCheckRollup?.state) ?? "unknown",
        unresolved: counted ? threads.filter(thread => !thread.isResolved).length : null,
        unresolvedMore: counted && pr.reviewThreads.pageInfo.hasNextPage,
        autoMerge: pr.autoMergeRequest === null ? "off" : typeof pr.autoMergeRequest?.enabledAt === "string" ? "on" : "unknown",
        status: "fresh", checkedAt, title
    };
}

/** Keeps the time of the last successful read without carrying forward any unconfirmed fact. */
export const unconfirmedPullMark = mark => ({ status: "unconfirmed", checkedAt: mark?.checkedAt ?? 0 });

async function readResponse(query, host, text) {
    let output;
    try { output = (await query(host, text)).stdout; }
    catch (error) { if (!error.stdout) throw error; output = error.stdout; } // gh can return partial GraphQL data on a nonzero exit.
    return JSON.parse(output);
}

function withoutDeniedFields(row, errors, field, index) {
    row = { ...row };
    for (const { path } of errors ?? []) {
        if (!Array.isArray(path) || path[0] === "viewer") return {};
        if (index !== undefined) {
            if (path[0] !== field || path.length < 2) return {};
            if (path[1] !== index) continue;
        } else {
            if (path[0] !== field) continue;
            if (path[1] !== "pullRequest") return {};
        }
        if (path.length < 3) return {};
        delete row[path[2]];
    }
    return row;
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
    if (!node.viewerDidAuthor || node.state !== "OPEN") return null;
    const repo = node.repository?.nameWithOwner, url = address(host, repo, node.number, node.url);
    if (!url || typeof node.title !== "string" || !node.title.trim()) throw new Error("list");
    return { id: keyOf(url), host, repo, number: node.number, title: node.title, url };
}

async function discover(host, query, stopped, now) {
    let account, viewerLogin, after = null;
    const items = new Map(), marks = new Map(), cursors = new Set();
    const read = text => readResponse(query, host, text);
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
            account = viewer.id; viewerLogin = viewer.login;
            const pulls = viewer.pullRequests, info = pulls?.pageInfo;
            if (page.errors?.length || !Array.isArray(pulls?.nodes) || typeof info?.hasNextPage !== "boolean") throw new Error("list");
            const batch = pulls.nodes.map(node => ({ node, base: candidate(host, node) })).filter(row => row.base);
            if (batch.length) {
                let result;
                try { result = await read(`query{viewer{id login} nodes(ids:${JSON.stringify(batch.map(row => row.node.id))}){... on PullRequest{${details}}}}`); }
                catch (error) {
                    if (failureCause(error) === "start") throw error;
                    // Other incomplete details still identify the viewer's open pulls.
                }
                if (stopped()) break;
                if (result?.data?.viewer && result.data.viewer.id !== account) throw new Error("account");
                for (const [i, { node, base }] of batch.entries()) {
                    const key = base.url.toLowerCase();
                    let row = result?.data?.viewer?.id === account ? result.data.nodes?.[i] : undefined;
                    if (row && (row.id !== node.id || (row.url && (typeof row.url !== "string" || row.url.toLowerCase() !== base.url.toLowerCase())))) {
                        marks.set(key, null); items.delete(base.id); continue;
                    }
                    row = withoutDeniedFields(row, result?.errors, "nodes", i);
                    if (!address(host, row.repository?.nameWithOwner, row.number, row.url)) delete row.repository;
                    const verified = row.id === node.id && row.number === base.number && address(host, base.repo, base.number, row.url);
                    let item = node.isDraft ? null : classify(base, row);
                    if (item && row.latestOpinionatedReviews?.pageInfo?.hasNextPage === true) {
                        row.latestOpinionatedReviews = await allReviews(row);
                        item = classify(base, row);
                    }
                    marks.set(key, verified && row.viewerDidAuthor === true ? pullMarkFacts({ ...row, title: base.title }, result.data.viewer.login || viewerLogin, now()) : null);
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
        a.repo.localeCompare(b.repo) || a.number - b.number), notices: [], account, marks };
}

async function readLinkedMarks(host, links, { readPullQuery, account, now, stopped }) {
    const marks = new Map();
    let failure = null;
    for (let i = 0; i < links.length && !stopped(); i += 40) {
        const batch = links.slice(i, i + 40);
        const aliases = batch.map(([, { repo, number }], index) => {
            const [owner, name] = repo.split("/");
            return `r${index}:repository(owner:${JSON.stringify(owner)},name:${JSON.stringify(name)}){pullRequest(number:${number}){number url title state isDraft repository{nameWithOwner} ${markFields}}}`;
        });
        try {
            const { data, errors } = await readResponse(readPullQuery, host, `query{viewer{id login} ${aliases.join(" ")}}`);
            if (data?.viewer?.id !== account || !data.viewer.login) throw new Error("account");
            for (const [index, [key, link]] of batch.entries()) {
                const field = `r${index}`, row = withoutDeniedFields(data[field]?.pullRequest, errors, field);
                const verified = address(host, row.repository?.nameWithOwner, row.number, row.url)?.toLowerCase() === link.url.toLowerCase();
                const mark = verified && pullMarkFacts(row, data.viewer.login, now());
                marks.set(key, mark || null);
                if (!mark) failure ??= { failure: "list", cause: "" };
            }
        } catch (error) {
            failure = { failure: "list", cause: failureCause(error) };
            // A failed command cannot confirm any of its rows. Let the next refresh retry the host.
            break;
        }
    }
    return { marks, failure };
}

/** Read the selected host, or supported hosts with saved active accounts. Expired reads never leave an old pull marked ready. */
export function createReadyPulls({ host = "", extraHost = "", linkedHost = "", readPullQuery, readPullHosts, onChange, now = Date.now, pullLifetime = 300000, measure = null }) {
    host = host.toLowerCase(); extraHost = extraHost.toLowerCase();
    let message, limit = null;
    if (host === "dev.azure.com") { message = "Control Tower does not check Azure DevOps pull requests. Check your pull requests directly on dev.azure.com."; limit = "unsupported"; }
    else if (host && !trustedPullHost(host, extraHost)) { message = "This host is not configured for trusted GitHub reads. Check the host settings, then restart Control Tower."; limit = "untrusted"; }
    else if (!readPullQuery || (!host && !readPullHosts)) { message = "Control Tower did not find the GitHub command line."; limit = "cli"; }
    const checking = notice(host, message || (host ? `Checking your pull requests on ${host}.` : "Checking your signed-in GitHub accounts."), message ? "error" : "checking");
    let snapshot = checking, expires = 0, readAt = 0, pending = false, refreshTask, closed = false, outcome = limit, checkedAt = 0;
    const discovery = { attemptAt: 0, successAt: 0, failure: false, cause: "" }, hosts = new Map();
    const accounts = new Map(), marks = new Map(), linkFailures = new Map();
    let activeHosts, links = new Map(), linkedRead, checkingLinks = new Set(), linkScheduled = false;
    const unconfirmed = (item, pending) => ({ ...item, previousStatus: item.previousStatus || item.status, status: "unconfirmed",
        checks: "unknown", review: "unknown", approvalCount: null, autoMerge: "unknown", pending, stale: !pending,
        warning: pending ? "Checking current status." : "Current status could not be checked." });

    function discardMarksFor(name) {
        const prefix = `https://${name}/`;
        for (const key of marks.keys()) if (key.startsWith(prefix)) marks.delete(key);
        for (const key of linkFailures.keys()) if (key.startsWith(prefix)) linkFailures.delete(key);
    }

    function publishOwnMarks(name, result) {
        const previous = accounts.get(name);
        if (result.failure) return;
        if (previous && previous.id !== result.account) discardMarksFor(name);
        const own = new Set(result.marks.keys());
        for (const key of previous?.own ?? []) {
            if (!own.has(key) && !links.has(key) && !finalMark(marks.get(key))) marks.delete(key);
        }
        accounts.set(name, { id: result.account, own });
        for (const [key, mark] of result.marks) {
            linkFailures.delete(key);
            marks.set(key, mark || unconfirmedPullMark(marks.get(key)));
        }
    }

    function queueNewLinks() {
        if (linkScheduled || refreshTask || linkedRead || closed || message) return;
        linkScheduled = true;
        queueMicrotask(() => {
            linkScheduled = false;
            if (!refreshTask && refreshLinks(false)) onChange();
        });
    }

    function refreshLinks(all) {
        if (closed) return;
        if (linkedRead) return all ? linkedRead.then(() => refreshLinks(true)) : linkedRead;
        const groups = new Map();
        for (const [key, link] of links) {
            const account = accounts.get(link.host);
            if (!account || discovery.failure || hosts.get(link.host)?.failure || account.own.has(key) ||
                finalMark(marks.get(key)) || (!all && marks.has(key))) continue;
            if (!groups.has(link.host)) groups.set(link.host, []);
            groups.get(link.host).push([key, link]);
        }
        if (!groups.size) return;
        checkingLinks = new Set([...groups.values()].flatMap(batch => batch.map(([key]) => key)));
        const at = performance.now(), attemptAt = now();
        let rows = 0, failures = 0;
        linkedRead = Promise.all([...groups].map(async ([name, batch]) => {
            const account = accounts.get(name);
            const { marks: found, failure } = await readLinkedMarks(name, batch, { readPullQuery, account: account.id, now, stopped: () => closed });
            if (closed || accounts.get(name) !== account || discovery.failure || hosts.get(name)?.failure) return;
            rows += [...found.values()].filter(Boolean).length;
            if (failure) failures++;
            for (const [key] of batch) {
                if (!links.has(key)) continue;
                const mark = found.get(key);
                if (mark) linkFailures.delete(key);
                else if (failure) linkFailures.set(key, { name, attemptAt, ...failure });
                marks.set(key, mark || unconfirmedPullMark(marks.get(key)));
            }
        })).finally(() => {
            linkedRead = null;
            checkingLinks.clear();
            if (closed) return;
            if (!all) measure?.("github.batch", performance.now() - at, { outcome: !failures ? "ok" : rows ? "partial" : "failed", streams: groups.size, results: rows });
            if (!pending) onChange();
            queueNewLinks();
        });
        return linkedRead;
    }

    /** Tracks verified open-card addresses; only new links need an immediate read between scheduled refreshes. */
    function link(urls) {
        if (closed || message) return;
        const next = new Map();
        for (const url of urls) {
            const pull = linkedAddress(url, extraHost);
            if (pull && pull.host !== linkedHost && (!host || pull.host === host)) next.set(pull.url.toLowerCase(), pull);
        }
        for (const [key, pull] of links) {
            if (next.has(key)) continue;
            linkFailures.delete(key);
            if (!accounts.get(pull.host)?.own.has(key) && !finalMark(marks.get(key))) marks.delete(key);
        }
        const added = [...next.keys()].some(key => !links.has(key));
        links = next;
        if (added) queueNewLinks();
    }

    /** Returns display-only facts for the verified address, or null when the host is not read. */
    function markFor(url) {
        const pull = linkedAddress(url, extraHost);
        if (closed || message || !pull || (host && pull.host !== host) || activeHosts && !activeHosts.has(pull.host)) return null;
        const key = pull.url.toLowerCase(), mark = marks.get(key);
        if (finalMark(mark)) return mark;
        if (pull.host === linkedHost && !accounts.get(pull.host)?.own.has(key)) return null;
        if (discovery.failure || hosts.get(pull.host)?.failure) return unconfirmedPullMark(mark);
        if (!mark) return { status: "first" };
        if (mark.status === "fresh" && now() >= mark.checkedAt + pullLifetime && !pending && !checkingLinks.has(key)) return unconfirmedPullMark(mark);
        return mark;
    }

    function refresh() {
        if (closed || message || refreshTask) return refreshTask;
        const previous = snapshot.items;
        snapshot = { ...checking, items: previous.map(item => unconfirmed(item, true)) };
        pending = true;
        refreshTask = (async () => {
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
                activeHosts = new Set(names);
                for (const name of hosts.keys()) if (!names.includes(name)) {
                    hosts.delete(name); accounts.delete(name); discardMarksFor(name);
                }
                if (!names.length) { outcome = "account"; return notice("", "No active signed-in GitHub account was found for github.com or a .ghe.com host. Check the GitHub CLI accounts, then select Refresh."); }
            }
            if (closed) return checking;
            activeHosts = new Set(names);
            const batchAt = performance.now(), results = await Promise.all(names.map(name => discover(name, readPullQuery, () => closed, now)));
            if (closed) return checking;
            names.forEach((name, i) => {
                const { failure = "", cause = "" } = results[i];
                hosts.set(name, { attemptAt: started, successAt: failure ? hosts.get(name)?.successAt ?? 0 : started, failure, cause });
                publishOwnMarks(name, results[i]);
            });
            const failures = results.filter(result => result.failure).length;
            outcome = !failures ? "ok" : failures < results.length ? "partial" : "failed";
            measure?.("github.batch", performance.now() - batchAt, { outcome, streams: results.length, results: results.reduce((n, r) => n + r.items.length, 0) });
            if (!failures) checkedAt = started;
            return { items: results.flatMap(result => result.items), notices: results.flatMap(result => result.notices) };
        })().then(async result => {
            if (!closed) {
                const failed = new Set(result.notices.filter(n=>n.kind === "error").map(n=>n.host)), found = new Set(result.items.map(item=>item.id));
                const stale = previous.filter(item=>!found.has(item.id) && (failed.has("") || failed.has(item.host))).map(item=>unconfirmed(item, false));
                snapshot = { ...result, items: [...result.items, ...stale] };
                readAt = now(); expires = readAt + pullLifetime;
                const linked = outcome === "ok" || outcome === "partial" ? refreshLinks(true) : null;
                pending = false;
                onChange();
                await linked;
            }
        }).finally(() => { pending = false; refreshTask = null; queueNewLinks(); });
        queueMicrotask(() => { if (!closed) onChange(); });
        return refreshTask;
    }
    function status() {
        const linked = new Map([...linkFailures.values()].map(({ name, ...failed }) => [name, failed]));
        return { outcome: outcome === "ok" && linked.size ? "partial" : outcome, pending: pending || !!linkedRead,
            ...(!pending && linkedRead ? { checkingLinked: true } : {}),
            discovery: { ...discovery }, checkedAt, expiresAt: expires, lifetime: pullLifetime,
            hosts: [...hosts].sort(([a], [b]) => a.localeCompare(b)).map(([name, value]) => !value.failure && linked.has(name)
                ? { name, ...value, ...linked.get(name), linkedOnly: true } : { name, ...value }) };
    }
    /** Applies a new saved lifetime; a longer one waits for the next read, so an old ready result is never kept past its original expiry. */
    function setLifetime(value) { if (expires) expires = Math.min(expires, readAt + value); pullLifetime = value; }
    /** Starts or stops timing; null adds nothing to the existing reads. */
    function setMeasure(fn) { measure = typeof fn === "function" ? fn : null; }
    return { refresh, status, setLifetime, setMeasure, link, markFor, get() { if (now() >= expires) refresh(); return snapshot; },
        close() { closed = true; snapshot = checking; links.clear(); marks.clear(); accounts.clear(); linkFailures.clear(); } };
}
