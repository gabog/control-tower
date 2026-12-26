import { checkedPullFields, failureCause, pullMarkFacts, readPullResponse, unconfirmedPullMark } from "./ready-pulls.mjs";

const failedRuns = new Set(["FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"]);
const login = value => typeof value === "string" ? value.toLowerCase() : "";
const tags = body => [...String(body || "").matchAll(/(?:^|[^\w@])@([a-z\d](?:[a-z\d-]*[a-z\d])?(?:\/[\w.-]+)?)/gi)].map(m => m[1].toLowerCase());
const list = value => Array.isArray(value?.nodes) ? value.nodes.filter(Boolean) : [];
const failed = c => failedRuns.has(c.conclusion) || ["FAILURE", "ERROR"].includes(c.state);
const pending = c => (c.status && c.status !== "COMPLETED") || ["PENDING", "EXPECTED"].includes(c.state);
/**
 * Required checks that stand for a reviewer policy: while one is red or pending, reviewers still have to approve; the build is not broken.
 * Matched by check name, ignoring case. See "A reviewer policy awaiting sign-off is a review" in docs/ux/session-transitions.md.
 */
export const reviewPolicyChecks = ["GitOps/OwnershipEnforcer", "reviewer-check"];
const fields = number => `number state isDraft title viewerDidAuthor headRefOid mergeable mergeStateStatus isInMergeQueue autoMergeRequest{enabledAt} reviewDecision
reviewRequests(first:20){nodes{requestedReviewer{...on User{login} ...on Team{name}}}} latestOpinionatedReviews(first:20){nodes{state author{login}}}
reviewThreads(first:50){nodes{isResolved isOutdated comments(last:1){nodes{url body author{login}}}}} authors:commits(last:50){nodes{commit{authors(first:3){nodes{user{login}}}}}}
tip:commits(last:1){nodes{commit{statusCheckRollup{contexts(first:100){nodes{...on CheckRun{name status conclusion isRequired(pullRequestNumber:${number})} ...on StatusContext{context state isRequired(pullRequestNumber:${number})}}}}}}}
markReviews:latestOpinionatedReviews(first:100){nodes{state author{login}} pageInfo{hasNextPage}}
markThreads:reviewThreads(first:100){nodes{isResolved} pageInfo{hasNextPage}} markChecks:statusCheckRollup{state}`;
const displayFields = new Set(["markReviews","markThreads","markChecks"]);

/**
 * Turns one pull request read into the review facts the status rules use.
 * @remarks Only current assignments, unresolved threads, required checks and merge state count; comment and approval totals never do.
 * A thread counts when its newest comment is from someone else; a tag of the viewer makes it ours, a tag of only other people makes it theirs.
 * A red or pending reviewer policy check counts as a review still required, not as a failed or pending build.
 */
export function reviewFacts(pr, viewer, policies = reviewPolicyChecks) {
    const me = login(viewer), requests = list(pr.reviewRequests).map(r => r.requestedReviewer).filter(Boolean);
    const users = requests.map(r => login(r.login)).filter(Boolean), teams = requests.filter(r => !r.login && r.name).map(r => r.name);
    const reviews = list(pr.latestOpinionatedReviews).filter(r => r.author?.login);
    const changesRequestedBy = reviews.filter(r => r.state === "CHANGES_REQUESTED" && !users.includes(login(r.author.login)) && login(r.author.login) !== me).map(r => r.author.login);
    const threads = list(pr.reviewThreads).filter(t => !t.isResolved && !t.isOutdated).map(t => list(t.comments).at(-1)).filter(c => c?.url && login(c.author?.login) !== me)
        .map(c => { const named = tags(c.body); return { url: c.url, mentionsViewer: Boolean(me) && named.includes(me), mentionsOthers: named.some(n => n !== me) }; });
    const authors = new Set(list(pr.commits).flatMap(c => list(c.commit?.authors)).map(a => login(a.user?.login)).filter(Boolean));
    const contexts = pr.checks === undefined ? [] : list(pr.checks).filter(c => c.isRequired === true);
    const policy = new Set(policies.map(login)), isPolicy = c => policy.has(login(c.name ?? c.context)), builds = contexts.filter(c => !isPolicy(c));
    return { viewerDidAuthor: pr.viewerDidAuthor === true ? true : pr.viewerDidAuthor === false ? false : null, head: typeof pr.headRefOid === "string" ? pr.headRefOid : "",
        changesRequestedBy, threads, soleAuthor: authors.size === 1 && authors.has(me), conflict: pr.mergeable === "CONFLICTING", behind: pr.mergeStateStatus === "BEHIND",
        queued: pr.isInMergeQueue === true, autoMerge: Boolean(pr.autoMergeRequest),
        reviewRequired: pr.reviewDecision === "REVIEW_REQUIRED" || contexts.some(c => isPolicy(c) && (failed(c) || pending(c))),
        reviewRequests: [...requests.map(r => r.login || r.name).filter(Boolean)], viewerRequested: Boolean(me) && users.includes(me), teamRequested: teams.length > 0,
        viewerReviewed: reviews.some(r => login(r.author.login) === me),
        requiredCheckFailed: builds.some(failed), checksPending: builds.some(pending) };
}

/**
 * Refreshes recorded pull requests only on the GitHub host the user explicitly selected. Added: 2026-11-22.
 * @remarks read returns the lane facts and independent display facts. An older response never replaces a newer one for the same pull.
 */
export function createPullUpdates(host, { pullUrl, readPullQuery, onChange, onError, now = Date.now, lifetime = 300000, retry = 60000 }) {
    if (!host) return null;
    host = host.toLowerCase();
    if (!/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(host)) throw new Error("Set CONTROL_TOWER_PR_HOST to one GitHub hostname.");
    if (!readPullQuery) { onError("Live pull request updates need the GitHub CLI. Using recorded states."); return null; }
    const cache = new Map(), queued = new Map();
    let active = false, closed = false, hostFailure = null, sequence = 0;
    function recordFailure(key, entry, failure, retryAt) {
        if (entry.retryingDisplay) {
            cache.set(key, { ...entry, request: 0, retryingDisplay: false, displayFailure: failure, retryAt, markFailed: true });
        } else cache.set(key, { ...entry, request: 0, failure, retryAt });
    }
    async function flush() {
        if (closed || active || !queued.size) return;
        active = true;
        let batch = [], attemptAt = 0, cause = "";
        try {
            while (!closed && queued.size) {
                batch = [...queued].slice(0, 40);
                for (const [key] of batch) queued.delete(key);
                const nodes = batch.map(([, p], i) => `r${i}:repository(owner:"${p.owner}",name:"${p.repo}"){pullRequest(number:${p.number}){${fields(p.number)}}}`);
                attemptAt = now(); cause = "";
                const result = await readPullResponse(readPullQuery, host, `query{viewer{login} ${nodes.join(" ")}}`);
                if (closed) break;
                const { data, errors } = result;
                cause = result.cause || errors?.map(failureCause).find(Boolean) || "";
                if (!data?.viewer?.login || (result.commandFailed && !errors?.length)) throw new Error("Incomplete GitHub response.");
                batch.forEach(([key, p], i) => {
                    const entry = cache.get(key), field = `r${i}`;
                    if (entry?.request !== p.request) return;
                    const { row: pr, failure, denied } = checkedPullFields(data[field]?.pullRequest, result, field);
                    if (pr?.number !== p.number || !["OPEN","MERGED","CLOSED"].includes(pr.state)) {
                        recordFailure(key, entry, { attemptAt, failure: "list", cause: failure?.cause ?? result.cause }, now() + retry);
                        return;
                    }
                    const displayOnly = denied && [...denied].every(name => displayFields.has(name));
                    if (failure && !displayOnly) {
                        recordFailure(key, entry, { attemptAt, ...failure }, now() + retry);
                        return;
                    }
                    const rollup = pr.tip?.nodes?.[0]?.commit?.statusCheckRollup, at = now();
                    const laneFacts = { ...pr, commits: pr.authors, checks: rollup?.contexts };
                    const mark = pullMarkFacts({ ...pr, statusCheckRollup: pr.markChecks, latestOpinionatedReviews: pr.markReviews,
                        reviewThreads: pr.markThreads }, data.viewer.login, at);
                    const value = { state: pr.state === "OPEN" && pr.isDraft ? "draft" : pr.state.toLowerCase(), title: typeof pr.title === "string" ? pr.title.slice(0, 300) : "",
                        ...reviewFacts(laneFacts, data.viewer.login),
                        mark: mark || unconfirmedPullMark(entry?.value?.mark) };
                    cache.set(key, { value, at, expiresAt: at + lifetime, request: 0,
                        ...(failure ? {displayFailure: {attemptAt, ...failure}, retryAt: at + retry} : {}) });
                });
                hostFailure = null;
                batch = [];
                onChange();
            }
        } catch (error) {
            const failure = { attemptAt, failure: "list", cause: cause || failureCause(error) };
            hostFailure = { failure, retryAt: now() + retry };
            for (const [key, p] of [...batch, ...queued]) {
                const entry = cache.get(key);
                if (entry?.request === p.request) recordFailure(key, entry, failure, hostFailure.retryAt);
            }
            queued.clear();
            if (!closed) { onError("Live pull request updates are unavailable. Showing the last known state."); onChange(); }
        } finally { active = false; }
    }
    function addressFor(card) {
        if (!card.pr || ["merged","closed"].includes(card.pr.state)) return null;
        const key = pullUrl(card);
        if (!key) return null;
        let url;
        try { url = new URL(key); } catch { return null; }
        if (url.origin !== `https://${host}` || url.username || url.password || url.search || url.hash) return null;
        const match = /^\/([a-z0-9_.-]+)\/([a-z0-9_.-]+)\/pull\/([1-9]\d*)$/i.exec(url.pathname);
        if (!match || `${match[1]}/${match[2]}`.toLowerCase() !== card.pr.repo?.toLowerCase() || Number(match[3]) !== card.pr.number) return null;
        return [key, match[1], match[2]];
    }
    function read(card) {
        if (closed) return null;
        const address = addressFor(card);
        if (!address) return null;
        const [key, owner, repo] = address;
        const old = cache.get(key), stamp = now();
        const expired = !old?.value || stamp >= old.expiresAt;
        const needsRead = expired || old?.displayFailure;
        if (!old?.request && stamp >= (hostFailure?.retryAt ?? 0) && stamp >= (old?.retryAt ?? 0) && needsRead && old?.value?.state !== "merged") {
            const request = ++sequence;
            cache.set(key, { ...old, request, retryingDisplay: !expired && Boolean(old.displayFailure) });
            queued.set(key, { owner, repo, number: card.pr.number, request });
            queueMicrotask(flush);
        }
        const entry = cache.get(key);
        // A merged result never changes again, so it stays confirmed after its lifetime.
        const current = entry?.value && !entry.failure && (!expired || entry.value.state === "merged");
        const status = current ? "fresh" : entry?.request ? "checking" : (entry?.failure || entry?.displayFailure) ? "failed" : "checking";
        const mark = entry?.value?.mark;
        const unconfirmed = entry?.failure || entry?.markFailed || (expired && mark && !entry?.request && entry.value.state !== "merged");
        return { value: entry?.value ?? null, status, mark: unconfirmed ? unconfirmedPullMark(mark) : mark ?? { status: "first" } };
    }
    /** Reports failures and in-flight checks only for links still on the board. */
    function status(cards) {
        let pending = false, failure = null;
        for (const card of cards) {
            const address = addressFor(card);
            const entry = address && cache.get(address[0]);
            if (address && hostFailure && now() < hostFailure.retryAt && (!entry?.value || now() >= entry.expiresAt)) failure ??= hostFailure.failure;
            if (!entry) continue;
            if (entry.request) pending = true;
            const issue = entry.failure || entry.displayFailure;
            if (issue && (!failure || (issue.cause && !failure.cause))) failure = issue;
        }
        return { pending, failure };
    }
    /** Applies new saved durations; a result already older than a shorter lifetime is checked again on its next read. */
    function setTiming({ pullLifetime, pullRetry }) {
        if (pullLifetime < lifetime) for (const entry of cache.values()) {
            if (entry.value) entry.expiresAt = Math.min(entry.expiresAt, entry.at + pullLifetime);
        }
        lifetime = pullLifetime; retry = pullRetry;
    }
    return { read, status, setTiming, close() { closed = true; hostFailure = null; queued.clear(); cache.clear(); } };
}
