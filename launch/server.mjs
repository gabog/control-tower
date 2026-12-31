import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import manifest from "../package.json" with { type: "json" };
import { linkReadyPulls } from "../open-session/ready-pulls.mjs";

// Performance recording (docs/ux/performance.md): delivery is timed only while recording, and board measurements use a separate
// validated route that never returns or republishes the board, so a sample cannot cause a board update.
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const types = { "html": "text/html", "js": "text/javascript", "css": "text/css", "svg": "image/svg+xml", "png": "image/png" };
const allowedAssets = new Set(["view.html", "app.js", "styles.css", "icon.svg", "icon.png", "icon-32.png", "board-model.js", "board-updates.js", "command-search.js", "scroll-anchor.js", "timing-rows.js", "icons.js", "performance-view.js",
    "settings.js", "settings.css", "start-board.js", "problem-record.js", "troubleshooting.js", "sound-choice.js", "app-update-view.js"]);
const themes = new Set(["light", "dark", "breeze"]);
const updateActions = new Set(["status", "check", "cancel", "download", "notes"]);

/**
 * Serves one window at a private loopback address; the window never receives filesystem access.
 * @remarks onTheme is called with the new theme after it is saved, so the native window can match it. measurements is the
 * worker's performance recorder; savePerformance asks main to show the native Save dialog for the reviewed report text.
 */
export async function startServer({ monitor, actions, readyPulls, pullHost, native, measurements, savePerformance, problems, appUpdate, onTheme = () => {}, assets = new URL("../board/", import.meta.url) }) {
    const prefix = `/${randomBytes(32).toString("hex")}/`, streams = new Map();
    let url, host, origin, timer, closed = false, cached = null;
    function send(stream, data, event = "board") {
        const state = streams.get(stream);
        if (!state || stream.destroyed) return false;
        if (state.waiting) { state.pending.set(event, data); return true; }
        if (stream.write(data)) return false;
        // A full board may exceed the socket buffer even when the window is healthy.
        // Keep the newest board and at most one notice per kind.
        state.waiting = true;
        stream.once("drain", () => {
            state.waiting = false;
            const latest = [...state.pending.values()].join("");
            state.pending.clear();
            if (latest) send(stream, latest);
        });
        return true;
    }
    function schedule() {
        cached = null;
        if (closed || timer) return;
        timer = setTimeout(() => {
            timer = null;
            if (!streams.size) return;
            if (!measurements?.recording) {
                const data = `event: board\ndata: ${JSON.stringify(board())}\n\n`;
                for (const stream of streams.keys()) send(stream, data);
                return;
            }
            let at = performance.now();
            const data = `event: board\ndata: ${JSON.stringify(board())}\n\n`;
            measurements.measure("server.serialize", performance.now() - at, { bytes: Buffer.byteLength(data), streams: streams.size });
            at = performance.now(); let backpressure = 0;
            for (const stream of streams.keys()) if (send(stream, data)) backpressure++;
            measurements.measure("server.deliver", performance.now() - at, { backpressure });
        }, 80);
    }
    function board() {
        if (cached) return cached;
        const base = monitor.getBoard();
        actions.prepare(base.cards, schedule);
        const urls = new Map(), open = card => card.pr && !["merged", "closed"].includes(card.pr.state);
        const pullUrl = card => {
            if (!urls.has(card.id)) urls.set(card.id, actions.pullUrl?.(card));
            return urls.get(card.id);
        };
        readyPulls?.link?.(base.cards.filter(open).map(pullUrl).filter(Boolean));
        const cards = base.cards.map(card => {
            const explicit = card.pr?.mark, own = open(card) && readyPulls?.markFor?.(pullUrl(card));
            const final = own?.status === "fresh" && ["merged", "closed"].includes(own.state);
            const newer = explicit?.status === "fresh" && (explicit.checkedAt ?? 0) > (own?.checkedAt ?? 0);
            const mark = !final && (explicit?.status === "unconfirmed" || newer) ? explicit : own || explicit;
            return actions.flags(mark ? { ...card, pr: { ...card.pr, mark } } : card);
        });
        cached = { ...base, readyPulls: linkReadyPulls(base.readyPulls, base.cards, pullUrl), appVersion: manifest.version, cards };
        return cached;
    }
    const unsubscribe = monitor.subscribe(schedule);
    const server = createServer(async (req, res) => {
        res.setHeader("Cache-Control", "no-store");
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader("Referrer-Policy", "no-referrer");
        res.setHeader("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
        function json(status, result) {
            res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" }); res.end(JSON.stringify(result));
        }
        try {
            if (req.headers.host !== host || !req.url?.startsWith(prefix)) return json(404, { error: "Not found." });
            const route = req.url.slice(prefix.length);
            if (req.method === "GET") {
                if (route === "api/board") return json(200, board());
                if (route === "api/performance" && measurements) return json(200, await measurements.summary());
                if (route === "api/stream") {
                    res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", Connection: "keep-alive" });
                    streams.set(res, { waiting: false, pending: new Map() }); res.on("close", () => streams.delete(res));
                    send(res, `event: board\ndata: ${JSON.stringify(board())}\n\n`); return;
                }
                const file = route || "view.html";
                if (!allowedAssets.has(file)) return json(404, { error: "Not found." });
                let bytes = await readFile(new URL(file, assets));
                // The page opens in the saved theme, so a light theme does not flash dark before the first board arrives.
                const theme = file === "view.html" && monitor.getBoard().theme;
                if (themes.has(theme)) bytes = Buffer.from(bytes.toString("utf8").replace('data-theme="dark"', `data-theme="${theme}"`));
                res.writeHead(200, { "Content-Type": types[file.split(".").pop()] }); res.end(bytes); return;
            }
            if (req.method !== "POST" || !route.startsWith("api/")) return json(404, { error: "Not found." });
            if (req.headers.origin !== origin || req.headers["x-monitor-request"] !== "1" || req.headers["content-type"]?.split(";")[0] !== "application/json")
                return json(403, { error: "This operation must come from the Control Tower window." });
            let size = 0, chunks = [];
            for await (const chunk of req) {
                size += chunk.length;
                if (size > 8192) return json(413, { error: "The request is too large." });
                chunks.push(chunk);
            }
            let input;
            try { input = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); } catch { return json(400, { error: "Invalid request." }); }
            if (!input || typeof input !== "object" || Array.isArray(input)) return json(400, { error: "Invalid request." });
            if (route === "api/search") {
                if (typeof input.query !== "string" || !input.query.trim() || input.query.length > 512 ||
                    (input.id !== undefined && (typeof input.id !== "string" || !uuid.test(input.id)))) return json(400, { error: "Invalid search." });
                const stop = new AbortController();
                res.on("close", () => stop.abort());
                const result = await monitor.searchMessages(input.query, input.id, stop.signal);
                if (!res.destroyed) json(200, result);
                return;
            }
            if (route.startsWith("api/problems/")) {
                if (!problems) return json(404, { error: "Not found." });
                try { return json(200, await problems.request(route.slice("api/problems/".length), input)); }
                catch (error) { return json(error?.code === "STALE_PROBLEM" ? 409 : 400, { error: "The local troubleshooting request failed." }); }
            }
            if (route.startsWith("api/app-update/")) {
                if (!appUpdate) return json(404, { error: "Not found." });
                const action = route.slice("api/app-update/".length), needsVersion = action === "download" || action === "notes";
                const needsRevision = action === "download" || action === "cancel";
                if (!updateActions.has(action) || Object.keys(input).length !== Number(needsVersion) + Number(needsRevision) ||
                    (needsVersion && (typeof input.version !== "string" || !/^\d{1,15}\.\d{1,15}\.\d{1,15}$/.test(input.version))) ||
                    (needsRevision && (!Number.isSafeInteger(input.revision) || input.revision <= 0)))
                    return json(400, { error: "Invalid app update request." });
                try { return json(200, await appUpdate(action, input)); }
                catch { return json(400, { error: "The app update request failed." }); }
            }
            if (route.startsWith("api/performance/")) {
                if (!measurements) return json(404, { error: "Not found." });
                switch (route) {
                    case "api/performance/report":
                        if (!measurements.recording) return json(200, { accepted: false });
                        return measurements.report(input) ? json(200, { accepted: true }) : json(400, { error: "The measurement was not accepted." });
                    case "api/performance/preview": return json(200, await measurements.preview());
                    case "api/performance/export": {
                        let result;
                        // The raw write error can hold a path, so the window only hears that the save failed.
                        try { result = await measurements.save(async text => {
                            try { return await savePerformance(text); } catch { throw Object.assign(new Error("The performance report was not saved."), { safe: true }); }
                        }); } catch (error) { return json(400, { error: error.safe || error.message === "Review the report first." ? error.message : "The performance report was not saved." }); }
                        return json(200, { saved: result?.saved === true });
                    }
                    case "api/performance/clear":
                        problems?.discard();
                        try { await measurements.clear(); } catch (error) {
                            const known = ["Some saved measurements could not be cleared.", "Saved measurements could not be cleared."];
                            return json(400, { error: known.includes(error?.message) ? error.message : "Saved measurements could not be cleared." });
                        }
                        return json(200, { cleared: true });
                    default: return json(404, { error: "Not found." });
                }
            }
            if (route === "api/action") {
                if (!uuid.test(input.id) || typeof input.action !== "string") return json(400, { error: "Invalid action." });
                await actions.perform(monitor.getBoard().cards.find(c => c.id === input.id), input.action);
                return json(200, { ok: true, opened: input.action.startsWith("open-") });
            }
            if (route === "api/ready-pull/open") {
                if (Object.keys(input).length !== 1 || typeof input.id !== "string" || !/^[a-f0-9]{64}$/.test(input.id))
                    return json(400, { error: "Choose a pull request from this board." });
                const item = readyPulls?.get().items.find(item => item.id === input.id);
                if (!item) return json(400, { error: "This pull request is no longer available. Select Refresh." });
                await actions.openReadyPull(item, pullHost || item.host);
                return json(200, { ok: true, opened: true });
            }
            switch (route) {
                case "api/refresh": await Promise.all([readyPulls?.refresh(), monitor.scan({ full: true })]); break;
                case "api/seen": await monitor.markSeen(input.id); break;
                case "api/inbox/read":
                    if (!(input.all === true || typeof input.key === "string")) return json(400, { error: "Choose an inbox item." });
                    await monitor.markInboxRead({ key: input.key, all: input.all === true }); break;
                case "api/pin": await monitor.setPinned(input.id, input.pinned); break;
                case "api/pin/move": await monitor.movePin(input.id, input.target, input.after); break;
                case "api/sounds":
                    if (!native || Object.keys(input).length) return json(400, { error: "Request the installed sounds without a path." });
                    return json(200, await native.sounds());
                case "api/sound/pick":
                    if (!native || Object.keys(input).length !== 1 || !["needsSound", "finishedSound"].includes(input.key))
                        return json(400, { error: "Choose a sound setting." });
                    return json(200, await native.pick(input.key));
                case "api/sound/preview":
                    if (!native || Object.keys(input).length !== 1 || !["needsSound", "finishedSound"].includes(input.key))
                        return json(400, { error: "Choose a sound setting." });
                    return json(200, await native.preview(input.key));
                case "api/preferences": if (native) await native.preferences(input); else await monitor.setPreferences(input); break;
                case "api/timing": await monitor.setTiming(input); break;
                case "api/view": await monitor.setView(input); break;
                case "api/snooze": await monitor.snooze(input.id); break;
                case "api/dismiss": await monitor.dismiss(input.id); break;
                case "api/restore": await monitor.restore(input.id); break;
                case "api/notifications": await monitor.setNotificationsEnabled(input.enabled); break;
                case "api/theme": await monitor.setTheme(input.theme); onTheme(input.theme); break;
                default: return json(404, { error: "Not found." });
            }
            cached = null;
            return json(200, board());
        } catch (error) {
            if (res.destroyed || res.headersSent) { res.destroy(); return; }
            const message = error.code === "ENOENT" ? "The requested file is unavailable." : error.message;
            json(error.code === "ENOENT" ? 404 : 400, { error: message });
        }
    });
    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => { server.off("error", reject); resolve(); });
    });
    host = `127.0.0.1:${server.address().port}`; origin = `http://${host}`; url = `${origin}${prefix}`;
    function problemsChanged() {
        for (const stream of streams.keys()) send(stream, "event: problems\ndata: {}\n\n", "problems");
    }
    function appUpdateChanged() {
        for (const stream of streams.keys()) send(stream, "event: app-update\ndata: {}\n\n", "app-update");
    }
    return { url, problemsChanged, appUpdateChanged, async close() {
        if (closed) return; closed = true; clearTimeout(timer); unsubscribe();
        for (const stream of streams.keys()) stream.end();
        streams.clear();
        const done = new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        server.closeAllConnections(); await done;
    } };
}
