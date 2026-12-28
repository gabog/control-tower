const names = new Intl.Collator(undefined,{numeric:true,sensitivity:"base"});
const usd = {style:"currency",currency:"USD"};
const money = new Intl.NumberFormat(undefined, usd);
const cents = new Intl.NumberFormat(undefined, {...usd,roundingMode:"floor"});
const subcent = new Intl.NumberFormat(undefined, {...usd,roundingMode:"floor",maximumSignificantDigits:1});

/** Rounds down both a partial session and its models. Only a charge missing calls gets the lower-bound label. */
export function costTotal(cost, session = cost) {
  if (!(cost?.pricedCalls > 0) || !Number.isFinite(cost.dollars)) return "Not recorded";
  const {dollars, pricedCalls, calls} = cost;
  const partial = pricedCalls < calls;
  if (partial || session.pricedCalls < session.calls) {
    // Undo addition error at the usage store's $0.00000000001 precision before rounding down.
    const recorded = Number(dollars.toFixed(11));
    const amount = (recorded > 0 && recorded < 0.01 ? subcent : cents).format(recorded);
    return partial ? `At least ${amount}` : amount;
  }
  return dollars > 0 && dollars < 0.005 ? `< ${money.format(0.01)}` : money.format(dollars);
}

const compareValue = (a,b) => a && b ? names.compare(a,b) : Number(!a) - Number(!b);
/** Compares filter names the same way for sorting and identifying repeated labels. */
export const compareFilterNames = (a,b) => names.compare(a.name,b.name);
/** Sorts named records naturally, using location details and the stable ID to break ties. */
export function filterOrder(a,b) {
  return compareFilterNames(a,b) || compareValue(a.displayPath ?? a.path,b.displayPath ?? b.path)
    || compareValue(a.repositoryUrl,b.repositoryUrl) || (a.id < b.id ? -1 : Number(a.id > b.id));
}

/**
 * A selected Project matches its own card and its descendants. Location, chat and pull-request filters still apply.
 * A Project's ID is its root session's ID, so the root card shows with every descendant. Rule in PRODUCT.md; see docs/ux/cards.md.
 */
export function matchesFilters(card,filters) {
  return (!filters.projects.size || (card.sessionKind === "project" && filters.projects.has(card.id)) || card.projectIds?.some(id=>filters.projects.has(id))) &&
    (!filters.locations.size && !filters.chats || filters.chats && card.chat || filters.locations.has(card.locationId)) &&
    (!filters.withPr || Boolean(card.pr)) || false;
}

const pullOrder = (a,b) => compareValue(a.host,b.host) || compareValue(a.repo,b.repo) || (a.number ?? Infinity) - (b.number ?? Infinity) || (a.id < b.id ? -1 : Number(a.id > b.id));
// A related pull request never displaces local work, even when the session is pinned.
const localWork = new Set(["needs","failed","stopped","working"]);
const held = p => p.previousStatus === "ready" && Boolean(p.pending || p.stale);
/**
 * Places pull requests and their sessions in Ready to merge.
 * @returns The rows to show, confirmed ones first, the IDs of sessions whose only place is Ready to merge, and the pinned sessions whose own pull request is confirmed ready.
 * @remarks
 * Only a pull request whose current status is ready counts; a previous ready result never does. Each session is linked
 * from at most one row: confirmed rows first, then by host, repository and number. Needs you, Failed, Stopped and Working
 * keep their own card. A pin keeps its shortcut. A row whose linked sessions are all hidden is dropped.
 * Rules in docs/ux/cards.md, "Ready to merge", and docs/ux/session-transitions.md.
 */
export function readyPlacement(pulls, cards, {pins, hidden, lane}) {
  // A pull request that was ready keeps its place while it is checked again or its refresh failed; it still never counts as ready.
  const shown = new Set(), sessions = new Set();
  const placed = p => p.status === "ready" && !p.pending && !p.stale || held(p);
  const rows = [...pulls].sort((a,b)=>Number(placed(b)) - Number(placed(a)) || pullOrder(a,b)).flatMap(p => {
    const linked = p.sessionIds.filter(id=>cards.has(id));
    if (linked.length && linked.every(id=>hidden(cards.get(id)))) return [];
    const sessionIds = p.sessionIds.filter(id=>!shown.has(id));
    for (const id of sessionIds) {
      shown.add(id);
      const card = cards.get(id);
      if (placed(p) && card && !hidden(card) && !pins.has(id) && !localWork.has(lane(card))) sessions.add(id);
    }
    return [{...p, sessionIds}];
  });
  const pinnedReady = new Set(pulls.filter(p=>p.status === "ready" && !p.pending && !p.stale).flatMap(p=>p.sessionIds).filter(id=>pins.has(id) && cards.has(id) && !hidden(cards.get(id))));
  return {rows: rows.sort((a,b)=>Number(placed(b)) - Number(placed(a)) || filterOrder({name:a.title,id:a.id},{name:b.title,id:b.id})), sessions, pinnedReady};
}

const boardLanes = new Set(["needs","failed","stopped","working","done","waiting","unknown","quiet","archive"]);
export const isRemote = card => card?.remote === true || ["remote", "cloud"].includes(card?.executionLocation);
/** The newest unresolved question or permission of a Needs you card, or null. */
export const requestOf = card => card?.lane === "needs" ? [card.question, card.permission].filter(item => item && !item.resolved).sort((a, b) => (b.at || 0) - (a.at || 0))[0] : null;
/**
 * The status a card shows on the board.
 * @remarks Needs you holds only a pending request or a pull request action the reader named, such as a failed required check;
 * a Needs you with neither is not confirmed. Remote records stay not confirmed. Rules in docs/ux/session-transitions.md.
 */
export const laneOf = card => !card || isRemote(card) || !boardLanes.has(card.lane) || (card.lane === "needs" && !requestOf(card) && !card.action) ? "unknown" : card.lane;

/**
 * Places the session and, for a visible pin, its ordinary status card unless a ready row takes that place.
 * @returns The group to show and the shortcut's urgent mark or null. For a visible pin, status names
 * the ordinary card's group and is absent when a ready row replaces that card.
 * @remarks Snoozed and Dismissed win over both placements. See docs/ux/pinned.md.
 */
export function cardPlace(card, {pins, hidden, lane, ready}) {
  const status = lane(card);
  if (hidden(card)) return {group: card.dismissed || !card.snoozedUntil ? "dismissed" : "snoozed", mark: null};
  if (!pins.has(card.id)) return {group: status, mark: null};
  const pin = {group: "pinned", mark: ["needs","failed","stopped"].includes(status) ? status : null};
  if (!localWork.has(status) && (ready?.pinnedReady.has(card.id) || ready?.rows.some(p=>held(p) && p.sessionIds.includes(card.id)))) return pin;
  return {...pin, status};
}

const pullStates = new Set(["open", "draft", "merged", "closed"]);
const finalPull = state => state === "merged" || state === "closed";
const pullCheckWords = { passed: "checks passed", failing: "checks failing", running: "checks running", none: "no checks reported", unknown: "checks not confirmed" };

/** Uses the recorded state unless this mark has a confirmed read. A recorded close or merge is final. */
export function pullDisplayState(pr) {
  if (finalPull(pr.state)) return pr.state;
  return pr.mark?.status === "fresh" && pullStates.has(pr.mark.state) ? pr.mark.state : pullStates.has(pr.state) ? pr.state : "";
}

function reviewerList(names, viewer) {
  const isViewer = name => name.toLowerCase() === viewer?.toLowerCase();
  const others = (names || []).filter(name => !isViewer(name));
  if (names?.some(isViewer)) others.unshift("you");
  return others.length < 2 ? others.join("") : `${others.slice(0, -1).join(", ")} and ${others.at(-1)}`;
}

function reviewLine(mark) {
  const withNames = (people, label, fallback) => {
    const who = reviewerList(people, mark.viewer);
    return who ? `${label} ${who}` : fallback;
  };
  if (mark.review === "changes") return withNames(mark.changesBy, "Changes requested by", "Changes requested");
  if (mark.review === "approved") return withNames(mark.approvedBy, "Approved by", "Approved");
  if (mark.requested?.length) return withNames(mark.requested, "Waiting for review from", "Review required");
  if (mark.review === "none" && mark.state !== "draft") return "No review required";
  if (mark.review === "required" || mark.state === "draft") return mark.requested ? "No review requested yet" : "Review requests not confirmed";
  return "Not confirmed";
}

function unresolvedCount(mark) {
  if (mark.unresolved == null || (!mark.unresolved && mark.unresolvedMore)) return "Not confirmed";
  if (!mark.unresolved) return "None";
  return `${mark.unresolved}${mark.unresolvedMore ? " or more" : ""}`;
}

/** Gives the card's word, icon, tooltip and accessible name without changing where the card is placed. */
export function pullMark(pr, { pinned = "", checked = "", canOpen = true, reason = "" } = {}) {
  const mark = pr.mark, state = pullDisplayState(pr);
  const heading = `${canOpen ? "Open pull request" : "Pull request"}${pr.number ? ` ${pr.number}` : ""}`;
  let word = "", tone = "", icon = "", note = "", known = false, checks = "";
  if (finalPull(state)) word = state === "merged" ? "Merged" : "Closed";
  else if (pinned === "ready") { word = "Ready to merge"; known = mark?.status === "fresh"; }
  else if (pinned === "checking" || (!pinned && mark?.status === "first")) {
    word = "Checking"; tone = "muted";
    note = pinned === "checking" ? "Checking current pull request status." : "Reading this pull request for the first time.";
  } else if (pinned === "unconfirmed" || mark?.status === "unconfirmed" || (mark?.status === "fresh" && mark.review === "unknown" && state !== "draft")) {
    word = "Not confirmed"; tone = "muted"; icon = "unknown";
    note = "Status unavailable. Open Board updates for details.";
  } else if (mark?.status === "fresh") {
    known = true;
    word = state === "draft" ? "Draft" : mark.review === "approved" ? `Approved${mark.approvalCount == null ? "" : ` (${mark.approvalCount})`}`
      : mark.review === "changes" ? "Changes requested" : mark.review === "required" ? "In review" : "Open";
    checks = pullCheckWords[mark.checks] ?? pullCheckWords.unknown;
    if (["passed", "failing", "running"].includes(mark.checks)) icon = mark.checks;
  }
  const name = word ? `${heading}. ${word}${checks ? `, ${checks}` : ""}.` : heading;
  const tip = [name, mark?.status === "fresh" && mark.title || pr.title].filter(Boolean);
  if (known) {
    tip.push(reviewLine(mark));
    if (mark.unresolved > 0) tip.push(`${unresolvedCount(mark)} unresolved ${mark.unresolved === 1 && !mark.unresolvedMore ? "comment" : "comments"}`);
  }
  if (note) tip.push(note);
  const checkedLine = checked && (known || icon === "unknown") ? tip.push(`Checked ${checked}`) - 1 : null;
  if (!canOpen && reason) tip.push(reason);
  return { word, tone, icon, state: word === "Ready to merge" ? "ready" : state, name, tip, checkedLine };
}

/** Describes the separate pull request facts in Details, independently of the card's placement. */
export function pullDetails(pr) {
  if (!pr?.mark || finalPull(pullDisplayState(pr))) return null;
  const mark = pr.mark;
  if (mark.status === "first") return { status: "first" };
  if (mark.status === "unconfirmed") return { status: "unconfirmed", checkedAt: mark.checkedAt };
  const checks = { passed: "Passed", failing: "Failing", running: "Running", none: "None reported", unknown: "Not confirmed" };
  return { status: "fresh", checkedAt: mark.checkedAt, review: reviewLine(mark), checks: checks[mark.checks] ?? checks.unknown,
    checkIcon: Object.hasOwn(checks, mark.checks) ? mark.checks : "unknown", unresolved: unresolvedCount(mark),
    autoMerge: mark.autoMerge === "on" ? "On" : mark.autoMerge === "off" ? "Off" : "Not confirmed" };
}

// The title-bar icon's tooltip and accessible name; the version comes from the running package, as in About.
export function towerLabel(version) {
  return version ? {tip:`Control Tower\nVersion ${version}`, name:`Control Tower, version ${version}`} : {tip:"Control Tower", name:"Control Tower"};
}

// The caller renders only these fixed tags and inserts every message fragment as text.
export function activityBlocks(value) {
  const lines = value.replace(/\r\n?/g, "\n").split("\n"), blocks = [];
  function inline(line) {
    const parts = [];
    for (let i = 0; i < line.length;) {
      const start = line.slice(i).search(/`|\*\*|\[|https?:\/\/|<[\w/!]|~~/);
      if (start < 0) { parts.push(line.slice(i)); break; }
      if (start) parts.push(line.slice(i, i + start));
      i += start;
      const rest = line.slice(i);
      const literal = /^(?:\[[^\]\n]*\]\([^()\n]*\)|https?:\/\/\S+)/i.exec(rest);
      if (literal) { parts.push(literal[0]); i += literal[0].length; continue; }
      if (line[i] === "[" || line[i] === "<" || rest.startsWith("~~")) return null;
      const code = line[i] === "`", token = code ? "`" : "**", end = line.indexOf(token, i + token.length);
      if (end <= i + token.length) return null;
      if (!code && /[`*]/.test(line.slice(i+2,end))) return null;
      parts.push({tag:code ? "code" : "strong", text:line.slice(i + token.length, end)});
      i = end + token.length;
    }
    return parts;
  }
  for (let i = 0; i < lines.length;) {
    const line = lines[i++];
    if (!line.trim()) continue;
    if (/^```[\w+-]*\s*$/.test(line)) {
      const end = lines.indexOf("```", i);
      if (end === -1) return null;
      blocks.push({tag:"pre", text:lines.slice(i,end).join("\n")}); i = end + 1; continue;
    }
    if (/^\s*(?:```|~~~|#{1,6}\s|>\s|\||---+\s*$|_{3,}\s*$|\*{3,}\s*$)/.test(line) || /^\s+(?:[-*+]|\d+\.)\s/.test(line) ||
      /(^|\s)(?:_[^_]+_|\*[^*\s][^*]*\*)(?:\s|$)/.test(line)) return null;
    const match = /^([-*+]|\d+\.)\s+(.+)$/.exec(line), tag = !match ? "p" : /\d/.test(match[1]) ? "ol" : "ul";
    const parts = inline(match ? match[2] : line);
    if (!parts) return null;
    const prev = blocks.at(-1), adjacent = i > 1 && lines[i-2].trim() && prev?.tag === tag;
    if (tag === "p") {
      if (adjacent) prev.parts.push("\n", ...parts); else blocks.push({tag,parts});
    } else if (adjacent) prev.rows.push(parts); else blocks.push({tag, rows:[parts], start:tag === "ol" ? parseInt(match[1],10) : null});
  }
  return blocks;
}
