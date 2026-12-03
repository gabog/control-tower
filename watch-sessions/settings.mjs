import { lstat, readFile, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { homedir } from "node:os";
import { createHash } from "node:crypto";
import { localPath } from "./cards.mjs";

export const themes = ["light", "dark", "breeze"];
export const absent = e => ["ENOENT", "ENOTDIR"].includes(e.code);
const inside = (parent, child) => { const r = relative(parent, child); return !isAbsolute(r) && r !== ".." && !r.startsWith(`..${sep}`); };

/** Resolves links in the part of a path that exists, so a folder that is not created yet still has one physical location. */
export async function physical(path) {
    try { return await realpath(path); }
    catch (e) { if (!absent(e) || path === dirname(path)) throw e; return join(await physical(dirname(path)), basename(path)); }
}

/** Returns the details of a regular file without following links, or null when nothing is there. */
export async function regular(path) {
    try { const s = await lstat(path, { bigint: true }); return s.isFile() ? s : null; }
    catch (e) { if (absent(e)) return null; throw e; }
}

/** Applies the default Copilot home, desktop database and settings folder. A desktopDb of null or false means there is none. */
export function sources({ home, desktopDb, dataDir } = {}) {
    if (home === undefined) home = process.env.COPILOT_HOME || join(homedir(), ".copilot");
    if (desktopDb === undefined) desktopDb = join(home, "data.db");
    if (dataDir === undefined) dataDir = join(process.env.LOCALAPPDATA || process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "ControlTower");
    return { home: resolve(home), dataDir: resolve(dataDir), desktopDb: desktopDb === null || desktopDb === false ? null : resolve(desktopDb) };
}

/**
 * Finds the settings file for one Copilot home and desktop database, and creates nothing.
 * @remarks Each home gets its own file in the shared settings folder, named after a hash of its physical paths.
 */
export async function settingsFile(options) {
    const { home, desktopDb, dataDir } = sources(options);
    if (![home, dataDir, ...(desktopDb ? [desktopDb] : [])].every(localPath)) throw new Error("Use local absolute paths.");
    const settingsDir = await physical(dataDir);
    const copilotHomes = await Promise.all([home, join(homedir(), ".copilot")].map(physical));
    if (copilotHomes.some(path => inside(path, settingsDir))) throw new Error("Keep monitor settings outside Copilot data folders.");
    const scope = createHash("sha256").update(JSON.stringify([copilotHomes[0], desktopDb && await physical(desktopDb)])).digest("hex");
    return { home, desktopDb, dataDir, settingsDir, settingsPath: join(settingsDir, `reader-${scope}.json`) };
}

/** Reads the saved theme so the window can open in it before the first scan. Creates nothing; any problem gives the dark theme. */
export async function readSavedTheme(options) {
    try {
        const { settingsPath } = await settingsFile(options);
        if (!await regular(settingsPath)) return "dark";
        const { theme } = JSON.parse(await readFile(settingsPath, "utf8")) ?? {};
        return themes.includes(theme) ? theme : "dark";
    } catch { return "dark"; }
}
