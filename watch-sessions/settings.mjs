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

const protectedHomes = home => Promise.all([home, join(homedir(), ".copilot")].map(physical));

/** Resolves storage folders and rejects overlap in either direction before writing or removing files. */
export async function separateStorageFolders(...folders) {
    const { home } = sources();
    if (![home, ...folders].every(localPath)) throw new Error("Use local absolute paths.");
    const [homes, ...resolved] = await Promise.all([protectedHomes(home), ...folders.map(physical)]);
    if (resolved.some(dir => !localPath(dir) || homes.some(path => inside(path, dir) || inside(dir, path))))
        throw new Error("Keep local storage outside Copilot data folders.");
    // Resolving a linked leaf must not bypass the log and dump readers' refusal to follow it.
    for (const folder of folders) {
        let entry;
        try { entry = await lstat(folder); }
        catch (error) { if (!absent(error)) throw error; }
        if (entry?.isSymbolicLink()) throw new Error("Use an unlinked folder for local storage.");
    }
    return resolved;
}

/**
 * Finds the settings file for one Copilot home and desktop database, and creates nothing.
 * @remarks Each home gets its own file in the shared settings folder, named after a hash of its physical paths.
 */
export async function settingsFile(options) {
    const { home, desktopDb, dataDir } = sources(options);
    if (![home, dataDir, ...(desktopDb ? [desktopDb] : [])].every(localPath)) throw new Error("Use local absolute paths.");
    const settingsDir = await physical(dataDir);
    const copilotHomes = await protectedHomes(home);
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
