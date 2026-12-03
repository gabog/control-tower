import { lstat, open } from "node:fs/promises";
import { join } from "node:path";
import { helperEvent, maxWindow } from "./events.mjs";
import { regular } from "./settings.mjs";

// An optional tally receives the bytes this search already reads; callers time it and record the outcome (docs/ux/performance.md).
// Counts and bytes only, never queries, excerpts, paths or session IDs.
/** Search one board session's dated message records, never hook inputs, attachments or tool results. */
export async function searchLog(root, id, pattern, limit, signal, tally = null) {
    const unavailable = { id, status: "unavailable", total: 0, hits: [] };
    const folder = join(root, id), path = join(folder, "events.jsonl");
    let file;
    try {
        signal?.throwIfAborted();
        if (!(await lstat(root)).isDirectory() || !(await lstat(folder)).isDirectory()) return unavailable;
        const info = await regular(path);
        if (!info) return unavailable;
        file = await open(path, "r");
        const stat = await file.stat({ bigint: true });
        if (!stat.isFile() || stat.ino !== info.ino || stat.dev !== info.dev || !stat.size) return unavailable;
        let started = false, partial = false, mismatch = false, total = 0, messages = 0;
        const hits = [];
        function consume(line) {
            let event;
            try { event = JSON.parse(line.toString("utf8")); }
            catch { partial = true; return; }
            if (typeof event?.type !== "string") { partial = true; return; }
            let data = event.data;
            if (typeof data === "string" && ["session.start", "user.message", "assistant.message"].includes(event.type)) {
                try { data = JSON.parse(data); } catch { partial = true; return; }
            }
            if (helperEvent(event, data || {})) return;
            if (event.type === "session.start") {
                started = true;
                mismatch ||= !!data?.sessionId && data.sessionId !== id;
            }
            if (event.type !== "assistant.message" && event.type !== "user.message") return;
            if (event.type === "user.message" && data?.source && data.source !== "human") return;
            if (typeof data?.content !== "string") { if (data?.content != null) partial = true; return; }
            if (!data.content.trim()) return;
            messages++;
            const match = pattern.exec(data.content);
            if (!match) return;
            const start = Math.max(0, match.index - 48), end = match.index + match[0].length + 88;
            const excerpt = (start ? "…" : "") + data.content.slice(start, end) + (end < data.content.length ? "…" : "");
            hits[total++ % limit] = { role: event.type === "user.message" ? "User" : "Assistant", at: Date.parse(event.timestamp) || 0, excerpt };
        }
        // Bound each row, not the age or length of the history. Read only the size observed at open.
        let parts = [], length = 0, skipped = false, bytes = 0;
        for await (const chunk of file.createReadStream({ autoClose: false, end: Number(stat.size) - 1, highWaterMark: 256 * 1024 })) {
            signal?.throwIfAborted();
            bytes += chunk.length;
            if (tally) tally.bytes += chunk.length;
            for (let start = 0; start < chunk.length;) {
                const nl = chunk.indexOf(10, start), end = nl === -1 ? chunk.length : nl;
                length += end - start;
                if (length > maxWindow) { skipped = partial = true; parts = []; }
                if (!skipped && end > start) parts.push(chunk.subarray(start, end));
                if (nl < 0) break;
                if (!skipped && length) consume(parts.length === 1 ? parts[0] : Buffer.concat(parts, length));
                parts = []; length = 0; skipped = false; start = nl + 1;
            }
            if (mismatch) return unavailable;
        }
        if (length && !skipped) consume(Buffer.concat(parts, length));
        if (mismatch) return unavailable;
        return { id, status: partial || !started || bytes !== Number(stat.size) ? "partial" : messages ? "recorded" : "empty", total,
            hits: Array.from({ length: hits.length }, (_, i) => hits[(total - 1 - i) % limit]) };
    } catch (e) {
        signal?.throwIfAborted();
        if (!e.code) throw e;
        return unavailable;
    } finally { await file?.close(); }
}
