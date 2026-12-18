import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

/** Restore normal bounds inside an attached work area, even if a monitor changed size or disappeared. */
export function restoreWindow(dataDir, screen) {
    let saved;
    try { saved = JSON.parse(readFileSync(join(dataDir, "window.json"), "utf8")); } catch {}
    const valid = saved && ["x", "y", "width", "height"].every(k => Number.isSafeInteger(saved[k])) && saved.width >= 450 && saved.height >= 420;
    const displays = screen.getAllDisplays().map(d => d.workArea);
    const overlap = r => Math.max(0, Math.min(r.x + r.width, saved.x + saved.width) - Math.max(r.x, saved.x)) *
        Math.max(0, Math.min(r.y + r.height, saved.y + saved.height) - Math.max(r.y, saved.y));
    const attached = valid && displays.filter(r => overlap(r) > 0).sort((a, b) => overlap(b) - overlap(a))[0];
    const area = attached || screen.getPrimaryDisplay().workArea;
    const width = Math.min(valid ? saved.width : 1200, area.width), height = Math.min(valid ? saved.height : 800, area.height);
    const position = attached ? { x: Math.max(area.x, Math.min(saved.x, area.x + area.width - width)),
        y: Math.max(area.y, Math.min(saved.y, area.y + area.height - height)) } : {};
    return { bounds: { width, height, ...position }, maximized: Boolean(valid && saved.maximized === true) };
}

/** Save only native geometry, subtracting the frame growth measured before maximizing the window. */
export function trackWindow(dataDir, win, grown) {
    const path = join(dataDir, "window.json");
    let timer, last;
    function save() {
        clearTimeout(timer);
        if (win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return;
        const { x, y, width, height } = win.getNormalBounds();
        const state = JSON.stringify({ x, y, width: Math.max(450, width - grown.width), height: Math.max(420, height - grown.height),
            maximized: win.isMaximized() });
        if (state === last) return;
        const temp = `${path}.${randomUUID()}`;
        try { writeFileSync(temp, state, { mode: 0o600, flag: "wx" }); renameSync(temp, path); last = state; }
        catch { console.warn("The window position could not be saved."); }
        finally { rmSync(temp, { force: true }); }
    }
    for (const event of ["move", "resize", "maximize", "unmaximize"]) win.on(event, () => { clearTimeout(timer); timer = setTimeout(save, 150); });
    for (const event of ["close", "query-session-end"]) win.on(event, save);
    return save;
}
