import { lstat, open, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { missingSoundLabel, soundFileName } from "../board/sound-choice.js";
import { localPath } from "../watch-sessions/cards.mjs";

const keys = ["needsSound", "finishedSound"];
const limit = 16 * 1024 * 1024;
const local = path => localPath(path) && !path.slice(2).includes(":");
const same = (a, b) => process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
const unavailable = () => new Error("Choose a local WAV, MP3 or Ogg sound file no larger than 16 MB.");
const installedLabel = (source, name) => `${source === "windows" ? "Windows" : "Copilot"}: ${name}`;

async function localDrive(path) {
    if (process.platform !== "win32") return true;
    const drive = path.slice(0, 2).toUpperCase();
    if (drive === process.env.SystemDrive?.toUpperCase()) return true;
    if (!/^[A-Z]:$/.test(drive) || !local(process.env.SystemRoot)) return false;
    const exe = join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const { stdout } = await promisify(execFile)(exe, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command",
        `([IO.DriveInfo]::new('${drive}')).DriveType.ToString()`], { windowsHide: true, timeout: 3000, maxBuffer: 1024 });
    return ["Fixed", "Removable", "Ram"].includes(stdout.trim());
}

async function directPath(path, checkDrive) {
    if (!local(path) || !await checkDrive(path)) throw unavailable();
    let dir = resolve(path);
    const parts = [];
    while (dir !== dirname(dir)) { parts.push(dir); dir = dirname(dir); }
    for (const part of parts.reverse()) if ((await lstat(part)).isSymbolicLink()) throw unavailable();
    if (!same(await realpath(path), resolve(path))) throw unavailable();
}

async function regularAudio(path, checkDrive, bytes = false) {
    if (!local(path) || !soundFileName.test(basename(path))) throw unavailable();
    await directPath(path, checkDrive);
    const stat = await lstat(path);
    if (!stat.isFile() || !stat.size || stat.size > limit) throw unavailable();
    const file = await open(path, "r");
    try {
        const info = await file.stat(), head = Buffer.alloc(12);
        if (!info.isFile() || info.size !== stat.size) throw unavailable();
        await file.read(head, 0, head.length, 0);
        const tag = head.toString("latin1"), ext = extname(path).toLowerCase();
        if (!(ext === ".wav" && tag.startsWith("RIFF") && tag.endsWith("WAVE") || ext === ".ogg" && tag.startsWith("OggS") ||
            ext === ".mp3" && (tag.startsWith("ID3") || head[0] === 255 && (head[1] & 0xe0) === 0xe0))) throw unavailable();
        if (!bytes) return;
        const data = Buffer.alloc(info.size);
        const { bytesRead } = await file.read(data, 0, data.length, 0);
        if (bytesRead !== data.length) throw unavailable();
        return data;
    } finally { await file.close(); }
}

/** Lists installed sound names. Only the native file chooser can supply a custom path. */
export function createSounds(dataDir, env = process.env, checkDrive = localDrive) {
    const roots = { copilot: env.LOCALAPPDATA && join(env.LOCALAPPDATA, "Programs", "GitHub Copilot", "sounds"),
        windows: env.SystemRoot && join(env.SystemRoot, "Media") };
    function record(key) {
        if (!keys.includes(key)) throw new Error("Choose a sound setting.");
        return join(dataDir, `${key}.json`);
    }
    async function pathFor(key, value) {
        if (value === "custom") return JSON.parse(await readFile(record(key), "utf8"));
        const [source, name, extra] = String(value).split(":");
        if (extra !== undefined || !Object.hasOwn(roots, source) || !local(roots[source]) || !soundFileName.test(name)) throw unavailable();
        return join(roots[source], name);
    }
    return {
        async list(prefs) {
            const choices = [{ value: "none", label: "None" }], notes = [];
            for (const [source, dir] of Object.entries(roots)) {
                try { await directPath(dir, checkDrive); } catch { continue; }
                const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
                for (const name of entries.filter(e => e.isFile() && soundFileName.test(e.name)).map(e => e.name).sort())
                    choices.push({ value: `${source}:${name}`, label: installedLabel(source, name) });
            }
            const installed = [...choices];
            for (const key of keys) {
                const value = prefs[key];
                if (!value || value === "none") continue;
                let path;
                try {
                    const selected = await pathFor(key, value);
                    await regularAudio(selected, checkDrive);
                    path = selected;
                } catch { notes.push(`${key === "needsSound" ? "Needs you" : "Finished"}: the sound is unavailable. Windows will play its default sound.`); }
                let index = choices.findIndex(c => c.value === value);
                if (path && index >= 0) continue;
                const match = path && installed.find(c => same(c.value, String(value)));
                if (match && !keys.some(k => prefs[k] === match.value)) index = choices.indexOf(match);
                const label = value === "custom" ? "Custom file" : !path ? missingSoundLabel(value) :
                    match?.label ?? installedLabel(String(value).split(":")[0], basename(path));
                const choice = { value, label };
                if (index >= 0) choices[index] = choice;
                else choices.push(choice);
            }
            return { choices, note: notes.join(" ") || "If a sound is unavailable, Windows plays its default sound." };
        },
        async pick(key, choose) {
            const target = record(key), path = await choose();
            if (!path) return false;
            try { await regularAudio(path, checkDrive); } catch { throw unavailable(); }
            const temp = `${target}.${randomUUID()}`;
            try {
                await writeFile(temp, JSON.stringify(path), { flag: "wx", mode: 0o600 });
                await rename(temp, target);
            } catch { throw new Error("The selected sound could not be saved."); }
            finally { await rm(temp, { force: true }); }
            return true;
        },
        async play(key, value, playBytes, fallback) {
            if (value === "none") return;
            try { await playBytes(await regularAudio(await pathFor(key, value), checkDrive, true)); }
            catch { fallback(); }
        },
    };
}
