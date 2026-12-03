import { execFile } from "node:child_process";

// Only these fixed drawings and audio bytes enter the offline page. It never sees a filename or session record.
const paths = { terminal: "m5 7 5 5-5 5M12 17h7", chat: "M3 4h18v13H9l-5 4v-4H3z", folder: "M3 6h7l2 2h9v12H3z",
    project: "M9 3h6v5H9zM3 16h6v5H3zM15 16h6v5h-6zM12 8v4M6 16v-4h12v4", info: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0zM12 11v6m0-10v.1" };
const colors = { needs: "#f09a97", working: "#80cdef", done: "#8edbb2", waiting: "#c5b2ee", archive: "#e7c181" };

// Windows draws alert text white on dark or accent-colored alerts and near-black on light ones.
// The picture has no tile of its own: the icon uses that text color so it sits on any accent like the words do.
const ink = dark => dark ? "#ffffff" : "#1b1b1b";
const personalize = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize";

/**
 * Whether Windows draws its own panels, alerts included, dark.
 * Electron's system flag can report light while Windows still draws dark or accent alerts, so Windows' own setting decides.
 */
export function systemDark(fallback) {
    return new Promise(done => execFile("reg.exe", ["query", personalize, "/v", "SystemUsesLightTheme"], { windowsHide: true, timeout: 2000 }, (error, out) => {
        const value = !error && /SystemUsesLightTheme\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec(String(out));
        done(value ? Number.parseInt(value[1], 16) === 0 : fallback);
    }));
}

const draw = `(path, color, ink) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 96;
    const ctx = canvas.getContext("2d");
    ctx.scale(96 / 24, 96 / 24);
    ctx.strokeStyle = ink; ctx.lineWidth = 1.5; ctx.lineJoin = ctx.lineCap = "round";
    ctx.stroke(new Path2D(path));
    ctx.beginPath(); ctx.arc(19.5, 19.5, 3.4, 0, 2 * Math.PI);
    ctx.fillStyle = color; ctx.fill();
    ctx.lineWidth = 1.1; ctx.stroke();
    return canvas.toDataURL("image/png");
}`;

const play = `async base64 => {
    const sample = new Audio(URL.createObjectURL(new Blob([Uint8Array.fromBase64(base64)])));
    const clear = () => { URL.revokeObjectURL(sample.src); globalThis.playing.delete(sample); };
    (globalThis.playing ??= new Set()).add(sample);
    sample.onended = sample.onerror = clear;
    try { await sample.play(); } catch (e) { clear(); throw e; }
}`;

/** Draw the single Windows notice icon and play local bytes, without giving the board filesystem access. */
export function noticeMedia({ WebContentsView, session, nativeImage }) {
    let view, ready;
    const icons = new Map();
    function page() {
        if (view && !view.webContents.isDestroyed()) return ready;
        const profile = session.fromPartition("control-tower-media");
        profile.webRequest.onBeforeRequest((d, cb) => cb({ cancel: d.url !== "about:blank" && !d.url.startsWith("blob:") }));
        profile.setPermissionRequestHandler((_w, _p, cb) => cb(false));
        profile.setPermissionCheckHandler(() => false);
        view = new WebContentsView({ webPreferences: { session: profile, sandbox: true, contextIsolation: true, nodeIntegration: false,
            devTools: false, autoplayPolicy: "no-user-gesture-required" } });
        const contents = view.webContents;
        contents.setWindowOpenHandler(() => ({ action: "deny" }));
        contents.on("will-navigate", event => event.preventDefault());
        return ready = contents.loadURL("about:blank").then(() => contents);
    }
    return {
        async icon(glyph, lane, dark = true) {
            const path = paths[glyph] || paths.folder, color = colors[lane] || "#b0c5d0", line = ink(dark), id = `${path}:${color}:${line}`;
            if (!icons.has(id)) icons.set(id, nativeImage.createFromDataURL(await (await page()).executeJavaScript(
                `(${draw})(${JSON.stringify(path)},${JSON.stringify(color)},${JSON.stringify(line)})`)));
            return icons.get(id);
        },
        async play(bytes, background) {
            const contents = await page();
            if (background()) await contents.executeJavaScript(`(${play})("${bytes.toString("base64")}")`, true);
        },
        silence() {
            if (view && !view.webContents.isDestroyed())
                view.webContents.executeJavaScript("for (const s of globalThis.playing || []) { s.pause(); s.onended(); }").catch(() => {});
        },
        close() { if (view && !view.webContents.isDestroyed()) view.webContents.close(); },
    };
}
