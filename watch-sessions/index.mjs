import { watch } from "node:fs";
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { readEvents, parseWorkspace, sessionId } from "./events.mjs";
import { applyPullState, buildCard, cliWorkspace, existingDirectory, identity, lanes } from "./cards.mjs";
import { backgroundChecks } from "./background.mjs";
import { desktopStore, usageStore } from "./stores.mjs";
import { searchLog } from "./message-search.mjs";
import { absent, regular, settingsFile, themes } from "./settings.mjs";
import { checkedView, emptyView, preferences, snoozeDeadline, updatePreferences } from "./preferences.mjs";
import { addRelationships, migratedLocations, projectRelationships, sortedLocations } from "./relationships.mjs";
import { timingDefaults, timingSettings, updateTiming } from "./timing.mjs";

// An optional measure(kind, ms, counts) times scans, queue wait, reads, database work, card building, saves and search at the work
// they already do, for docs/ux/performance.md. Aggregate counts only, no session identities or content. When it is null, nothing is timed.
const initial = () => ({ inbox: [], retiredInbox: [], seen: {}, pinned: [], theme: "dark", snoozed: {}, dismissed: {}, notificationsEnabled: true,
    preferences: { ...preferences }, view: { ...emptyView }, timing: { ...timingDefaults }, legacyLocations:false, stoppedEvents: {}, startedAt: 0 });
const attention = new Set(["plan", "asked", "permission", "failed"]);
// Leave the saved identity of a dismissed completion unchanged when its display wording changes. A pull request action adds its identity,
const stateKey = c => JSON.stringify([c.lane, c.lane === "done" ? "Finished, not opened yet" : c.reason, c.question?.id, c.permission?.id, c.failure?.at, c.lane === "done" && c.lastTurnEndAt, ...(c.action ? [c.action.id] : [])]);
const inboxLimit = 1000;
const newestFirst = (a, b) => b.at - a.at || a.key.localeCompare(b.key);

/** One plain line about the Copilot app's records for the log. About words the same facts in the board. */
export function desktopNote({ status, version, reason, duplicates }) {
    const seen = Number.isInteger(version) ? `Database version ${version}.` : "The database version could not be read.";
    if (status === "unavailable") return `Copilot app records could not be read. ${seen} Reason: ${reason || "not known"}`;
    if (status === "missing") return "Copilot app records were not found.";
    if (status !== "ok") return "Reading Copilot app records is turned off.";
    // About says "from here"; the log names the board because it is read outside the app.
    const skipped = duplicates ? ` ${duplicates} ${duplicates === 1 ? "session is" : "sessions are"} listed more than once in Copilot's records, so ${duplicates === 1 ? "it cannot" : "they cannot"} be opened from the board.` : "";
    return `Copilot app records are available. ${seen}${skipped}`;
}

async function each(items, work) {
    const iterator = items[Symbol.iterator]();
    await Promise.all(Array.from({ length: Math.min(items.length, 12) }, async () => {
        for (let item = iterator.next(); !item.done; item = iterator.next()) await work(item.value);
    }));
}

function livePid(name) {
    const match = /^inuse\.([1-9]\d*)\.lock$/.exec(name);
    if (!match) return 0;
    const pid = Number(match[1]);
    try { process.kill(pid, 0); return pid; } catch (e) { return e.code === "EPERM" ? pid : 0; }
}

async function diskEntry(root, id, previous, app, cliEnabled, tally) {
    const folder = join(root, id);
    try {
        if (!(await lstat(folder)).isDirectory()) return null;
        const [names, workspaceFile, eventsFile] = await Promise.all([
            readdir(folder), regular(join(folder, "workspace.yaml")), regular(join(folder, "events.jsonl")),
        ]);
        if (!workspaceFile && !eventsFile) return null;
        const stamp = workspaceFile ? `${workspaceFile.ino}:${workspaceFile.mtimeNs}:${workspaceFile.ctimeNs}:${workspaceFile.size}` : "";
        let workspace = previous?.stamp === stamp ? previous.workspace : null;
        if (workspace && tally && workspaceFile) tally.workspaceReused++;
        if (!workspace && workspaceFile && workspaceFile.size <= 262144n) {
            const at = tally && performance.now(), text = await readFile(join(folder, "workspace.yaml"), "utf8");
            if (tally) { tally.workspaceMs += performance.now() - at; tally.workspaceBytes += Buffer.byteLength(text); tally.workspaceReads++; }
            workspace = parseWorkspace(text);
        }
        workspace ??= {};
        if (workspace.id && workspace.id !== id) return null;
        const events = eventsFile ? await readEvents(join(folder, "events.jsonl"), id, previous?.events,
            {findModel: !app?.model, findHuman: cliEnabled && !app && cliWorkspace(workspace), tally}) : null;
        if (events?.facts.mismatch) return null;
        const locks = new Map();
        for (const name of names) {
            const pid = livePid(name);
            if (pid) { const info = await regular(join(folder, name)); if (info) locks.set(pid, Number(info.birthtimeMs)); }
        }
        return { workspace, events, stamp, locks, live: locks.size > 0 };
    } catch (e) { if (absent(e)) return null; throw e; }
}

/**
 * Create, scan and start one local monitor. All source paths are read only. Await stop() to flush local preferences.
 * Every reconcileEvery milliseconds it rereads the app records, new usage rows and the active local sessions, and everything once fullReread has passed.
 */
export async function createStandaloneMonitor({ home, desktopDb, dataDir, log = () => {}, readPullState = null, getReadyPulls = () => ({items:[],notices:[]}), getPullStatus = () => null, timing = timingDefaults, measure = null } = {}) {
    const found = await settingsFile({ home, desktopDb, dataDir });
    ({ home, desktopDb } = found);
    const { settingsDir, settingsPath } = found;
    await mkdir(settingsDir, { recursive: true, mode: 0o700 });
    const root = join(home, "session-state"), usagePath = join(home, "session-store.db");
    const readDesktop = desktopStore(desktopDb), readUsage = usageStore(usagePath);
    let store = initial(), savedTiming = false;

    const entries = new Map(), directories = new Map(), candidates = new Map(), listeners = new Set(), watchers = new Map();
    let rows = new Map(), costs = new Map(), desktopDbStatus = "missing", usageDbStatus = "missing", activityError = "";
    let locationRecords = new Map(), relationships = projectRelationships(rows,false), lastScanAt = 0, sessionRead = { attemptAt: 0, successAt: 0, failure: "" };
    let desktopDbVersion = null, desktopDbReason = "", desktopDbDuplicates = 0, desktopLogged = "";
    let board, boardKey, dirty = false, writing = Promise.resolve(), queue = Promise.resolve();
    let wake, reconcile, closed = false, closing, full = false, appChanged = false, usageChanged = false, sinceFull = 0;
    // Why the next scan runs and when it was first queued; read only while measuring.
    let cause = "", queuedAt = 0, scanned = false;
    const startedAt = Date.now(), changedIds = new Set();
    // Watchers report most changes, so most checks reread only what can change silently. Everything is reread once fullReread
    // of check time has passed, and on every check while a read is failing or the session folder is not watched.
    // A Board menu change restarts the interval with the new values, so it applies without a restart.
    function plan() {
        clearInterval(reconcile);
        if (closed) return;
        const every = store.timing.reconcileEvery;
        reconcile = setInterval(() => {
            sinceFull += every;
            monitor.scan({ full: sinceFull >= store.timing.fullReread || Boolean(activityError) || !watchers.has(root), cause: "reconcile" })
                .catch(() => log("Session reconciliation failed."));
        }, every);
        reconcile.unref();
    }
    try {
        if (await regular(settingsPath)) {
            const settings = JSON.parse(await readFile(settingsPath, "utf8"));
            for (const [k, def] of Object.entries(store)) if (typeof settings?.[k] === typeof def && settings[k] !== null && Array.isArray(settings[k]) === Array.isArray(def)) store[k] = settings[k];
            // The generic copy above takes the saved timing as written; checking it afterwards keeps only valid values.
            savedTiming = settings?.timing !== undefined;
            store.timing = timingSettings(settings);
            store.legacyLocations ||= Boolean(settings?.view?.locations?.length && !Object.hasOwn(settings.view,"projects"));
            // Entries are not trimmed here: which ones are hidden is known only after the Copilot app's records are read.
            store.inbox = store.inbox.filter(i => i && sessionId.test(i.id) && typeof i.key === "string");
            for (const [field, defaults, validate] of [
                ["preferences", preferences, (key, value) => updatePreferences(preferences, { [key]: value })[key]],
                ["view", emptyView, (key, value) => checkedView({ [key]: value })[key]],
            ]) {
                const values = { ...defaults };
                for (const [key, value] of Object.entries(store[field])) {
                    if (!Object.hasOwn(defaults, key)) continue;
                    try { values[key] = validate(key, value); }
                    catch { log(`Ignored invalid saved ${field} setting: ${key}.`); }
                }
                store[field] = values;
            }
        }
    } catch { log("Monitor settings could not be read."); }
    if (!savedTiming) store.timing = timingSettings({ timing });
    const checkBackground = backgroundChecks(() => {
        if (closed) return;
        publish(); if (dirty) flush().catch(() => {});
    }, undefined, store.timing);

    async function write(settings) {
        const file = `${settingsPath}.${randomUUID()}.tmp`, at = measure && performance.now();
        try {
            const text = JSON.stringify(settings);
            await writeFile(file, text, { flag: "wx", mode: 0o600 });
            await rename(file, settingsPath);
            if (measure) measure("save.settings", performance.now() - at, { bytes: Buffer.byteLength(text) });
        } catch (e) { if (measure) measure("save.settings", performance.now() - at, { outcome: "failed" }); throw e; }
        finally { await rm(file, { force: true }); }
    }

    function enqueueWrite(op) {
        const result = writing.then(op);
        writing = result.catch(() => { dirty = true; log("Monitor settings could not be saved."); });
        return result;
    }

    function flush() {
        return enqueueWrite(async () => { if (dirty) { dirty = false; await write(store); } });
    }

    function checkOpen() { if (closed) throw new Error("The monitor is stopped."); }
    function valid(id) { checkOpen(); if (!sessionId.test(id)) throw new Error("Not a session id."); }
    function shown(id) {
        valid(id);
        const card = board.cards.find(c => c.id === id);
        if (!card) throw new Error("This session is no longer on the board.");
        return card;
    }

    function save(change) {
        checkOpen();
        return enqueueWrite(async () => {
            const patch = change();
            await write({ ...store, ...patch });
            Object.assign(store, patch);
            return publish();
        });
    }

    /** Returns visible notifications after age expiry and the shared history cap. */
    function updateInbox(cards, now, recordedPulls) {
        const before = JSON.stringify([store.inbox,store.retiredInbox]), ok = desktopDbStatus === "ok";
        const items = new Map(store.inbox.map(i => [i.key, { ...i }]));
        const retired = new Set(store.retiredInbox.filter(key=>typeof key === "string")), encountered = new Set();
        const open = new Set(), rawDetails = new Map();
        const shownIds = new Set(), represented = new Set();
        const matchSavedFinish = (id, firstAt, {key, at, rawText, alternatives}) => {
            const primary = `${id}:${key}`, keys = alternatives.map(suffix => `${id}:${suffix}`);
            // Expiry applies to every copy of this finish, but not to an earlier reply to the same prompt.
            if (firstAt === at) keys.unshift(primary);
            const expired = keys.filter(k => retired.has(k));
            for (const k of expired) encountered.add(k);
            const copies = keys.map(k => items.get(k)).filter(item => item?.id === id && item.kind === "finished" && item.at === at);
            const saved = expired[0] ?? copies.find(item => item.read)?.key ?? copies[0]?.key;
            if (!saved) return;
            encountered.add(saved);
            for (const item of copies) if (expired.length || item.key !== saved) items.delete(item.key);
            if (rawText) rawDetails.set(saved, rawText);
            represented.add(primary);
        };
        for (const c of cards) {
            shownIds.add(c.id);
            const facts = entries.get(c.id)?.events?.facts;
            const history = facts?.history ?? new Map();
            const add = (suffix, {rawText, ...event}, current = false) => {
                const key = `${c.id}:${suffix}`;
                encountered.add(key);
                if (current) open.add(key);
                if (rawText) rawDetails.set(key,rawText);
                if (retired.has(key) || represented.has(key)) return;
                // v: 2 marks an entry of a session the app's records list, so it stays visible after its session is deleted.
                // A failed read keeps the last rows, so an entry recorded meanwhile for a session no read listed stays unmarked.
                if (!items.has(key)) items.set(key, { id: c.id, title: c.name, project: c.project, key, ...event,
                    read: !store.startedAt && !["asked", "plan", "permission"].includes(event.kind), resolved: false, ...(ok || rows.has(c.id) ? { v: 2 } : {}) });
            };
            const currentDisk = !c.remote;
            if (currentDisk && facts) {
                // Until a check ends, the earlier reply and the check IDs can still be replayed.
                for (const finish of facts.deferredFinishes) {
                    encountered.add(`${c.id}:done:${finish.key}`);
                    for (const key of finish.checkKeys) encountered.add(`${c.id}:${key}`);
                }
                for (const finish of facts.legacyFinishes.values()) {
                    const firstAt = history.get(finish.key)?.at ?? (finish.key === `done:${facts.finishKey}` ? c.lastTurnEndAt : 0);
                    if (firstAt) matchSavedFinish(c.id, firstAt, finish);
                }
                for (const k of facts.questions.keys()) open.add(`${c.id}:ask:${k}`);
                for (const k of facts.permissions.keys()) open.add(`${c.id}:perm:${k}`);
            }
            for (const [key, event] of history) {
                if (event.kind === "finished" && (!currentDisk || (event.at === c.lastTurnEndAt && (c.failure || c.lane === "stopped" || c.backgroundRunning || entries.get(c.id)?.checkingBackground)))) continue;
                add(key, event);
            }
            // A long-running request can outlive the bounded history window.
            if (currentDisk && facts) {
                for (const q of facts.questions.values()) add(`ask:${q.id}`, { kind: q.kind === "plan" ? "plan" : "asked", text: q.text, at: q.at });
                for (const p of facts.permissions.values()) add(`perm:${p.id}`, { kind: "permission", text: "A tool is waiting for your permission.", tool: p.tool, at: p.at });
            }
            if (c.failure) add(`failed:${c.failure.at}`, { kind: "failed", text: c.failure.summary, at: c.failure.at }, true);
            if (c.lane === "stopped") {
                if (store.stoppedEvents[c.id]?.reason !== c.reason) {
                    store.stoppedEvents[c.id] = { reason: c.reason, at: c.lastUpdatedAt || now }; dirty = true;
                }
                const stop = store.stoppedEvents[c.id];
                add(`stopped:${stop.at}:${stop.reason}`, { kind: "stopped", text: stop.reason, at: stop.at });
            } else if (desktopDbStatus === "ok" && store.stoppedEvents[c.id]) { delete store.stoppedEvents[c.id]; dirty = true; }
            if (c.lastTurnEndAt && !facts.openTurn && !facts.waitingFinish && !c.failure && !c.remote && c.lane !== "stopped"
                && !c.backgroundRunning && !entries.get(c.id)?.checkingBackground && facts.lastTurnSource !== "system")
                add(`done:${facts.finishKey || c.lastTurnEndAt}`, { kind: "finished", text: c.lastText || "Finished its turn.", at: c.lastTurnEndAt });
            const oldPr = previousPulls.get(c.id), recorded = recordedPulls.get(c.id);
            if (desktopDbStatus === "ok" && oldPr && recorded && recorded.repo === oldPr.repo && recorded.number === oldPr.number && recorded.state !== oldPr.state) {
                add(`pr:${recorded.number}:${recorded.state}`, { kind: "pull-request", text: `Pull request ${recorded.number} is now ${recorded.state}.`, at: now });
            }
        }
        for (const item of items.values()) if (attention.has(item.kind) && !open.has(item.key) && shownIds.has(item.id)) {
            item.resolved = true;
            if (item.kind !== "failed") item.read = true;
        }
        const all = [...items.values()].sort(newestFirst);
        if (ok) {
            // An entry shows while its session can show, after the app archived the session, or when it was recorded with the app's records read.
            const archived = id => { const r = rows.get(id); return Boolean(r && (r.archived_at || r.workspace_archived_at)); };
            for (const item of all) {
                if (item.v === 2 || shownIds.has(item.id) || archived(item.id)) delete item.hidden;
                else item.hidden = true;
            }
        }
        const cutoff = now - store.preferences.notificationDays * 86400000;
        const eligible = all.filter(i=>!i.read || !(i.at <= cutoff));
        const kept = eligible.sort((a,b)=>Number(a.read)-Number(b.read) || newestFirst(a,b)).slice(0,inboxLimit).sort(newestFirst);
        const keys = new Set(kept.map(i=>i.key));
        for (const item of all) if (!keys.has(item.key)) retired.add(item.key);
        store.inbox = kept;
        // Keep only replayable identities, including temporarily hidden sessions. Never save another copy of their text.
        store.retiredInbox = [...retired].filter(key=>encountered.has(key) || !shownIds.has(key.slice(0,36)) && entries.has(key.slice(0,36))).sort();
        if (JSON.stringify([store.inbox,store.retiredInbox]) !== before) dirty = true;
        // Without the app's records nothing is hidden.
        const shown = ok ? kept.filter(i=>!i.hidden) : kept;
        return shown.map(item => rawDetails.has(item.key) ? {...item, rawText:rawDetails.get(item.key)} : item);
    }

    /** With the app's records read, the board shows the sessions the app lists, plus recent CLI sessions a person wrote in when that preview is on. */
    function showable(card, entry, now) {
        const chosen = store.preferences;
        if (card.source === "desktop") return chosen.appSessions;
        return card.source === "cli" && chosen.cliSessions && Boolean(entry?.events?.facts?.hasHumanMessage)
            && (card.live || now - card.lastActivityAt <= store.timing.cliVisibleDays * 86400000);
    }

    let previousPulls = new Map();
    function publish() {
        const now = Date.now(), cards = [], recordedPulls = new Map(), ok = desktopDbStatus === "ok", at = measure && performance.now();
        const locations = new Map(locationRecords);
        for (const id of new Set([...entries.keys(), ...rows.keys()])) {
            const entry = entries.get(id), app = rows.get(id);
            if (app && !app.visible) continue;
            const card = buildCard(id, entry, app, ok, costs.get(id), store.seen[id] || 0, now, directories.get(id), store.preferences);
            // Without the app's records the board cannot tell which sessions the app lists, so it hides nothing, as 0.1.1 did.
            if (ok && !showable(card, entry, now)) continue;
            addRelationships(card,ok && app,rows,locations,relationships);
            if (card.pr) {
                recordedPulls.set(id, card.pr);
                if (readPullState && !["merged", "closed"].includes(card.pr.state)) {
                    try {
                        const live = readPullState(card);
                        applyPullState(card, live, now, store.preferences);
                        if (live?.mark) card.pr = { ...card.pr, mark: live.mark };
                    } catch { /* Cached facts are optional. */ }
                }
            }
            const dismissed = store.dismissed[id] === stateKey(card);
            let snoozedUntil = store.snoozed[id] || 0;
            if (snoozedUntil && snoozedUntil <= now) { delete store.snoozed[id]; snoozedUntil = 0; dirty = true; }
            if (store.dismissed[id] && !dismissed) { delete store.dismissed[id]; dirty = true; }
            cards.push({ ...card, dismissed, snoozedUntil, hidden: dismissed || snoozedUntil > now });
        }
        cards.sort((a, b) => lanes.indexOf(a.lane) - lanes.indexOf(b.lane)
            || (a.lane === "needs" ? Math.max(b.question?.at || 0, b.permission?.at || 0) - Math.max(a.question?.at || 0, a.permission?.at || 0) : 0)
            || (b.lastActivityAt || b.lastUpdatedAt) - (a.lastActivityAt || a.lastUpdatedAt) || a.id.localeCompare(b.id));
        const shownItems = updateInbox(cards, now, recordedPulls);
        previousPulls = recordedPulls;
        if (store.legacyLocations && ok) {
            store.view = {...store.view, locations:migratedLocations(store.view.locations,locations)};
            store.legacyLocations = false; dirty = true;
        }
        const counts = Object.fromEntries(lanes.map(lane => [lane, 0]));
        for (const card of cards) if (!card.hidden) counts[card.lane]++;
        const data = { cards, counts, totalOnDisk: entries.size, desktopDbStatus, desktopDbVersion, desktopDbReason, desktopDbDuplicates, usageDbStatus, activityError,
            projects:relationships.projects, locations:sortedLocations(locations), projectMembershipIncomplete:relationships.incomplete, lastScanAt, readyPulls:getReadyPulls(), sessionRead, timing:{ ...store.timing }, pullStatus:getPullStatus(cards),
            snapshotAt: 0, hasSnapshot: false, hasAppRecords: desktopDbStatus === "ok" && rows.size > 0,
            service: { startedAt, hostSessionId: null, hostName: "" }, pinned: [...store.pinned], theme: store.theme,
            preferences: { ...store.preferences }, view: store.view,
            notificationsEnabled: store.notificationsEnabled === true, inbox: { unread: shownItems.filter(i => !i.read).length, items: shownItems } };
        const key = JSON.stringify(data);
        const changed = key !== boardKey;
        if (changed) {
            board = { ...data, generatedAt: now }; boardKey = key;
            if (!closed) for (const listener of listeners) {
                try { listener(board); } catch { log("A board listener failed."); }
            }
        }
        if (measure) measure("cards.build", performance.now() - at, { cards: cards.length, updated: Number(changed) });
        return board;
    }

    async function refreshDirectory(id, all) {
        const entry = entries.get(id), app = rows.get(id);
        const candidate = identity(entry, app, desktopDbStatus === "ok").candidate;
        if (candidate && (!app || app.visible)) {
            if (all || candidates.get(id) !== candidate) directories.set(id, await existingDirectory(candidate));
            candidates.set(id, candidate);
        } else { directories.delete(id); candidates.delete(id); }
    }

    function watchDirectory(key, path, callback, recursive = false) {
        if (watchers.has(key) || closed) return;
        try {
            const watcher = watch(path, { recursive, persistent: false }, (type, name) => { if (!closed) callback(name, type); });
            watchers.set(key, watcher);
            // Changes between a failure and the next watch are not reported, so the next scan rereads everything.
            watcher.on("error", () => { watcher.close(); watchers.delete(key); full = true; });
        } catch { /* Missing roots and unsupported watch modes are retried on the next scan. */ }
    }

    function changed() {
        if (wake || closed) return;
        wake = setTimeout(() => { wake = null; if (measure) cause ||= "change"; enqueueScan().catch(() => log("A session update could not be read.")); }, 100);
        wake.unref();
    }

    async function watchMissing(path) {
        let parent = dirname(path), child = path;
        while (parent !== child) {
            try {
                if ((await lstat(parent)).isDirectory()) {
                    watchDirectory(`missing:${path}`, parent, name => {
                        if (!name || name === basename(child)) {
                            watchers.get(`missing:${path}`)?.close(); watchers.delete(`missing:${path}`);
                            full = true; changed();
                        }
                    });
                    return;
                }
            } catch (e) { if (!absent(e)) return; }
            child = parent; parent = dirname(parent);
        }
    }

    async function armWatchers() {
        const paths = new Set([home, ...(desktopDb ? [dirname(desktopDb)] : [])]);
        for (const path of paths) {
            watchDirectory(path, path, (name, type) => {
                if (!name) { full = true; changed(); return; }
                if (path === home && name === "session-state") {
                    // Windows reports a "change" when a session folder came or went, which the recursive watch already reads.
                    // Only a deleted or replaced folder needs a new watch and a full scan.
                    if (type !== "rename") return;
                    watchers.get(root)?.close(); watchers.delete(root); full = true;
                } else if (path === home && ["session-store.db", "session-store.db-wal", "session-store.db-journal"].includes(name)) usageChanged = true;
                else if (desktopDb && path === dirname(desktopDb) && ["", "-wal", "-journal"].some(s => name === basename(desktopDb) + s)) appChanged = true;
                else return;
                changed();
            });
            if (!watchers.has(path) && !watchers.has(`missing:${path}`)) await watchMissing(path);
        }
        watchDirectory(root, root, (name, type) => {
            if (!name) full = true;
            else {
                const [id, file, extra] = name.split(/[\\/]/);
                if (!sessionId.test(id) || extra || (file && !["workspace.yaml", "events.jsonl"].includes(file) && !/^inuse\.\d+\.lock$/.test(file))) return;
                // Windows reports a "change" for a session folder after its contents changed and it was listed again, often by this monitor.
                // Its files report their own changes; only a folder that came, went or was renamed needs a re-read.
                if (!file && type !== "rename") return;
                changedIds.add(id);
            }
            changed();
        }, true);
    }

    const dbOutcome = { ok: "ok", missing: "empty", disabled: "unavailable", unavailable: "failed" };
    async function scanPending() {
        if (closed) return board;
        const m = measure, started = m && performance.now(), why = cause, waited = queuedAt;
        cause = ""; queuedAt = 0;
        const all = full, app = appChanged || all, usage = usageChanged || all;
        const ids = new Set(changedIds);
        full = appChanged = usageChanged = false; changedIds.clear();
        if (all) sinceFull = 0;
        if (!all && !app && !usage && !ids.size) return board;
        if (m && waited) m("scan.queue", started - waited);
        const kind = !scanned ? "scan.startup" : all && why === "reconcile" ? "scan.full" : `scan.${why || "change"}`;
        scanned = true;
        try {
            const result = await scanWork(m, all, app, usage, ids);
            if (m) m(kind, performance.now() - started, { sessions: ids.size, outcome: activityError ? "partial" : "ok" });
            return result;
        } catch (e) { if (m) m(kind, performance.now() - started, { sessions: ids.size, outcome: "failed" }); throw e; }
    }

    async function scanWork(m, all, app, usage, ids) {
        await armWatchers();
        if (app) {
            const at = m && performance.now(), result = await readDesktop();
            if (m) m("db.desktop", performance.now() - at, { outcome: dbOutcome[result.status], rows: result.rows.size, ...result.timing });
            rows = result.rows; desktopDbStatus = result.status;
            locationRecords = result.locations ?? new Map();
            relationships = projectRelationships(result.status === "ok" ? rows : new Map(),result.hasRoots);
            desktopDbVersion = result.version ?? null; desktopDbReason = result.reason || ""; desktopDbDuplicates = result.duplicates || 0;
            const note = desktopNote(result);
            if (note !== desktopLogged) { desktopLogged = note; log(note); }
        }
        if (usage) {
            const at = m && performance.now(), result = await readUsage(all);
            if (m) m("db.usage", performance.now() - at, { outcome: dbOutcome[result.status] ?? "failed", rows: result.costs.size, reused: result.reused || 0, ...result.timing });
            costs = result.costs; usageDbStatus = result.status;
        }
        let failed = false;
        if (all) {
            for (const id of entries.keys()) ids.add(id);
            try {
                for (const d of await readdir(root, { withFileTypes: true })) if (d.isDirectory() && sessionId.test(d.name)) ids.add(d.name);
            } catch (e) { failed = !absent(e); }
        }
        // A card shows the app's model when it has one. A session that lost it needs the model its file skipped.
        if (app) for (const [id, e] of entries) if ((e.events?.modelGap && !rows.get(id)?.model)
            || (store.preferences.cliSessions && e.events?.humanGap && !rows.has(id) && cliWorkspace(e.workspace))) ids.add(id);
        const tally = m ? { bytes: 0, reads: 0, readMs: 0, reused: 0, workspaceMs: 0, workspaceBytes: 0, workspaceReads: 0, workspaceReused: 0 } : null, readAt = m && performance.now();
        await each([...ids], async id => {
            try {
                const entry = await diskEntry(root, id, entries.get(id), rows.get(id), store.preferences.cliSessions, tally);
                if (entry) entries.set(id, entry); else entries.delete(id);
            } catch { entries.delete(id); failed = true; }
        });
        if (m && ids.size) {
            // The event time covers each folder's whole read, including parsing; the workspace time is its file read alone.
            m("read.events", performance.now() - readAt, { outcome: failed ? "partial" : "ok", sessions: ids.size, bytes: tally.bytes, reads: tally.reads, reused: tally.reused });
            if (tally.workspaceReads || tally.workspaceReused) m("read.workspace", tally.workspaceMs, { bytes: tally.workspaceBytes, reads: tally.workspaceReads, reused: tally.workspaceReused });
        }
        if (all || failed) activityError = failed ? "Some local session records could not be read." : "";
        await each(app ? [...new Set([...rows.keys(), ...directories.keys(), ...ids])] : [...ids], id => refreshDirectory(id, all));
        checkBackground.update(entries, id => {
            const client = identity(entries.get(id), rows.get(id), desktopDbStatus === "ok");
            return client.source !== "unconfirmed" && client.executionLocation === "local";
        });
        lastScanAt = Date.now();
        // Only a full read that failed nothing proves every session record was read; lighter checks keep the earlier proof.
        sessionRead = { attemptAt: lastScanAt, successAt: all && !failed ? lastScanAt : sessionRead.successAt, failure: activityError };
        const result = publish();
        if (!store.startedAt) { store.startedAt = startedAt; dirty = true; }
        if (dirty) await flush().catch(() => {});
        return result;
    }

    function enqueueScan() {
        if (measure) queuedAt ||= performance.now();
        const result = queue.then(scanPending);
        queue = result.catch(() => {});
        return result;
    }

    const monitor = {
        init: async () => { checkOpen(); },
        start() { checkOpen(); },
        scan({ full: all = true, cause: why = "manual" } = {}) {
            checkOpen();
            if (measure) cause ||= why;
            if (all) full = true; else { appChanged = usageChanged = true; for (const [id, e] of entries) if (e.live || e.events?.facts.openTurn) changedIds.add(id); }
            return enqueueScan();
        },
        refresh() { checkOpen(); return publish(); },
        getBoard: () => board,
        /** Search messages in current board sessions, or in one named board session. */
        async searchMessages(query, id, signal) {
            checkOpen();
            if (typeof query !== "string" || !query.trim() || query.length > 512) throw new Error("Enter up to 512 characters to search.");
            const selected = id === undefined ? board.cards : [shown(id)];
            const pattern = new RegExp(RegExp.escape(query.trim()), "iu"), sessions = [];
            const m = measure, tally = m ? { bytes: 0 } : null, at = m && performance.now();
            const done = outcome => m?.("search.message", performance.now() - at, { outcome, bytes: tally.bytes, sessions: sessions.length,
                results: sessions.reduce((n, s) => n + (s.total || 0), 0) });
            try {
                for (const card of selected) {
                    signal?.throwIfAborted();
                    sessions.push(entries.get(card.id)?.events
                        ? await searchLog(root, card.id, pattern, id ? 100 : 1, signal, tally)
                        : { id: card.id, status: "unavailable", total: 0, hits: [] });
                }
            } catch (e) { done(signal?.aborted ? "cancelled" : "failed"); throw e; }
            done("ok");
            return { sessions };
        },
        /** Starts or stops timing existing work; null stops it so nothing extra runs. */
        setMeasure(fn) { measure = typeof fn === "function" ? fn : null; if (!measure) { cause = ""; queuedAt = 0; } },
        subscribe(listener) { checkOpen(); listeners.add(listener); return () => listeners.delete(listener); },
        markSeen(id) {
            valid(id); store.seen[id] = Date.now();
            for (const item of store.inbox) if (item.id === id && item.kind === "finished") item.read = true;
            dirty = true; const result = publish(); flush().catch(() => {}); return result;
        },
        markInboxRead({ key, all }) {
            // Marking all read covers the entries Notifications shows, so a hidden entry keeps its state until it shows again.
            checkOpen(); for (const item of store.inbox) if ((all && (!item.hidden || desktopDbStatus !== "ok")) || item.key === key) item.read = true;
            dirty = true; const result = publish(); flush().catch(() => {}); return result;
        },
        async setTheme(theme) {
            if (!themes.includes(theme)) throw new Error("Unknown theme.");
            return save(() => ({ theme }));
        },
        async setNotificationsEnabled(enabled) {
            if (typeof enabled !== "boolean") throw new Error("Invalid notification setting.");
            return save(() => ({ notificationsEnabled: enabled }));
        },
        async setPinned(id, pinned) {
            shown(id); if (typeof pinned !== "boolean") throw new Error("Invalid pin request.");
            return save(() => ({ pinned: pinned ? store.pinned.includes(id) ? store.pinned : [id, ...store.pinned] : store.pinned.filter(v => v !== id) }));
        },
        async movePin(id, target, after) {
            shown(id); shown(target);
            return save(() => {
                if (id === target || ![id,target].every(k => store.pinned.includes(k)) || typeof after !== "boolean") throw new Error("Choose two pinned sessions.");
                const pinned = store.pinned.filter(v => v !== id);
                pinned.splice(pinned.indexOf(target) + Number(after), 0, id);
                return { pinned };
            });
        },
        async setPreferences(patch) {
            const result = await save(() => ({ preferences: updatePreferences(store.preferences, patch) }));
            if (!patch.cliSessions) return result;
            for (const [id,e] of entries) if (e.events?.humanGap && !rows.has(id) && cliWorkspace(e.workspace)) changedIds.add(id);
            return changedIds.size ? enqueueScan() : result;
        },
        async setView(view) { return save(() => ({ view: checkedView(view) })); },
        /** Saves Board menu timings and applies them at once; a bad value throws and leaves every saved timing as it was. */
        async setTiming(patch) {
            const result = await save(() => ({ timing: updateTiming(store.timing, patch) }));
            checkBackground.setTiming(store.timing);
            if (reconcile) plan();
            return result;
        },
        async snooze(id) { shown(id); return save(() => ({ snoozed: { ...store.snoozed, [id]: snoozeDeadline(store.preferences.snoozeHours, Date.now()) } })); },
        async dismiss(id) { const c = shown(id); return save(() => ({ dismissed: { ...store.dismissed, [id]: stateKey(c) } })); },
        async restore(id) {
            valid(id); return save(() => {
                const dismissed = { ...store.dismissed }, snoozed = { ...store.snoozed };
                delete dismissed[id]; delete snoozed[id]; return { dismissed, snoozed };
            });
        },
        archiveCandidates: () => board.cards.filter(c => c.lane === "archive").map(({ id, name, project, reason, lastActivityAt }) =>
            ({ id, name, project, reason, lastActivityAt: lastActivityAt ? new Date(lastActivityAt).toISOString() : null })),
        summary: () => ({ counts: board.counts, snapshotAt: null, sessionsShown: board.cards.length, sessionsOnDisk: board.totalOnDisk, watchers: watchers.size }),
        stop() {
            if (closing) return closing;
            closed = true; clearTimeout(wake); clearInterval(reconcile); listeners.clear();
            for (const watcher of watchers.values()) watcher.close();
            watchers.clear();
            return closing = Promise.all([queue, checkBackground.stop()]).then(() => writing).then(flush);
        },
    };
    try {
        await monitor.scan();
        plan();
        return monitor;
    } catch (e) { await monitor.stop(); throw e; }
}
