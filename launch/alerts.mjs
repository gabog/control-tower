import { updatePreferences } from "../watch-sessions/preferences.mjs";

const events = { asked: "Question", permission: "Permission request", plan: "Plan ready", finished: "Finished a turn" };
// Same status words and type icons as the board cards (board\app.js lanes and sessionType).
const statuses = { needs: "Needs you", failed: "Failed", stopped: "Stopped", working: "Working", done: "Finished", waiting: "Waiting on others",
    unknown: "Status not confirmed", archive: "Can be archived", quiet: "Quiet" };
const glyphs = { project: "project", workspace: "folder", chat: "chat", cli: "terminal" };
const preview = text => { const line = String(text ?? "").replace(/\s+/g, " ").trim(); return line.length > 160 ? `${line.slice(0, 159).trimEnd()}…` : line; };

/** The Windows alert body: what happened, the session's current status, then a message preview. */
export function alertBody(kind, card, text) {
    return [`${events[kind]} · Now: ${statuses[card.lane] || statuses.unknown}`, preview(text)].filter(Boolean).join("\n");
}

/** The board's session type icon for a card. */
export function alertGlyph(card) {
    return glyphs[card.sessionKind] || (card.source === "cli" ? "terminal" : card.chat ? "chat" : "info");
}

/** Consume new history entries in the worker, independently of board clients and read marks. */
export function watchAlerts(monitor, deliver) {
    const seen = new Map();
    let seeded = false, floor;
    const older = (a, b) => a.at < b.at || (a.at === b.at && a.key.localeCompare(b.key) > 0);
    return monitor.subscribe(board => {
        if (board.loading) return;
        const items = board.inbox.items;
        for (const item of items) {
            if (seen.has(item.key) || (floor && older(item, floor)) || item.at < board.service?.startedAt) continue;
            seen.set(item.key, { key: item.key, at: item.at });
            if (!seeded || item.read || item.resolved || !Object.hasOwn(events, item.kind)) continue;
            const finish = item.kind === "finished", key = finish ? "finishedSound" : "needsSound";
            if (!(finish ? board.preferences.finishedAlerts : board.notificationsEnabled)) continue;
            const card = board.cards.find(c => c.id === item.id);
            if (!card || card.hidden || card.remote || ["stopped", "failed"].includes(card.lane)) continue;
            deliver({ sessionId: card.id, title: card.name || "Unnamed session", event: events[item.kind], body: alertBody(item.kind, card, item.tool ? `Permission needed: ${item.tool}` : item.text),
                key, sound: board.preferences[key], lane: card.lane, glyph: alertGlyph(card) });
        }
        // The reader keeps the newest 200 in order. Never replay older entries if a full page advances.
        seeded = true;
        if (items.length >= 200 && (!floor || older(floor, items.at(-1)))) {
            const last = items.at(-1);
            floor = { key: last.key, at: last.at };
            for (const [key, rank] of seen) if (older(rank, floor)) seen.delete(key);
        }
    });
}

/** Serialize native choices with preference saves. Never register a login item from a restored preference. */
export function nativeSettings(monitor, ask) {
    let pending = Promise.resolve();
    const queue = fn => {
        const run = pending.then(async () => { await monitor.ready; return fn(); });
        pending = run.catch(() => {});
        return run;
    };
    return {
        sounds: async () => { await monitor.ready; const { needsSound, finishedSound } = monitor.getBoard().preferences;
            return ask("sounds", { preferences: { needsSound, finishedSound } }); },
        preview: key => queue(() => ask("previewSound", { key, sound: monitor.getBoard().preferences[key] })),
        pick: key => queue(async () => {
            const picked = await ask("pickSound", { key });
            if (picked) await monitor.setPreferences({ [key]: "custom" });
            return { picked: picked === true };
        }),
        preferences: patch => queue(async () => {
            const current = monitor.getBoard().preferences, next = updatePreferences(current, patch);
            for (const key of ["needsSound", "finishedSound"]) {
                if (patch[key] === undefined || patch[key] === current[key]) continue;
                if (patch[key] === "custom") throw new Error("Choose the custom file in the file picker.");
                if (patch[key] !== "none" && !(await ask("sounds", { preferences: {} })).choices.some(c => c.value === patch[key]))
                    throw new Error("Choose an installed sound or pick a custom file.");
            }
            const login = next.startAtLogin !== current.startAtLogin;
            if (login) await ask("login", { enabled: next.startAtLogin });
            try { await monitor.setPreferences(patch); }
            catch (e) {
                if (login) {
                    try { await ask("login", { enabled: current.startAtLogin }); }
                    catch { throw new Error("Preferences were not saved and the Windows sign-in setting could not be restored."); }
                }
                throw e;
            }
        }),
    };
}
