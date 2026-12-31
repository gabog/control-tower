import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { lstat, mkdtemp, readdir, realpath, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { dirname, join, win32 } from "node:path";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { separateStorageFolders } from "../watch-sessions/settings.mjs";

export const appId = "io.github.gabog.controltower";
// The existing Setup registration derived by electron-builder from appId. Keep it across upgrades.
export const installerGuid = "6a7e2d6a-bf64-5140-9e87-7d7d3b01fd73";

const execute = promisify(execFile);
const installKey = `Software\\${installerGuid}`;
const assetHosts = new Set(["release-assets.githubusercontent.com", "objects.githubusercontent.com"]);
const setupName = /^Control-Tower-\d+\.\d+\.\d+-Windows-(?:x64|arm64)-Setup\.exe$/;
const held = new Set(["EACCES", "EBUSY", "EPERM"]);

/** Returns installed only when the current executable is in the existing per-user Setup registration. */
export async function windowsCopyKind(executable, { run = execute, physical = realpath, warn = console.warn, systemRoot = process.env.SystemRoot } = {}) {
    let installed;
    try {
        if (!/^[A-Z]:\\/i.test(systemRoot ?? "")) throw new Error("Windows system folder is missing.");
        const program = win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
        const script = `$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$root=[Microsoft.Win32.RegistryKey]::OpenBaseKey('CurrentUser','Registry64')
$key=$root.OpenSubKey('${installKey}')
if ($null -ne $key) {
    $value=$key.GetValue('InstallLocation', $null, 'DoNotExpandEnvironmentNames')
    if ($value -is [string]) { [Console]::Write($value) }
}`;
        const { stdout } = await run(program, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script],
            { encoding: "utf8", windowsHide: true, timeout: 8000, maxBuffer: 32768 });
        installed = stdout;
    } catch {
        warn("Control Tower could not read the Windows Setup registration.");
        return "portable";
    }
    if (!installed) return "portable";
    if (!/^[A-Z]:\\[^\r\n\0]+$/i.test(installed)) { warn("Control Tower could not confirm the registered Setup location."); return "portable"; }
    try {
        const [registered, running] = await Promise.all([physical(installed), physical(executable)]);
        return win32.dirname(running).toLowerCase() === registered.toLowerCase() &&
            win32.basename(running).toLowerCase() === "control tower.exe" ? "installed" : "portable";
    } catch (error) {
        if (error.code !== "ENOENT") warn("Control Tower could not confirm the running installer location.");
        return "portable";
    }
}

function failed(code) { return Object.assign(new Error("The update could not be prepared."), { code }); }

async function openDownload(original, signal, request) {
    let url = new URL(original);
    for (let hop = 0; hop < 4; hop++) {
        const response = await request(url, { signal, redirect: "manual", headers: { "User-Agent": "Control Tower" } });
        if (response.status === 200 && response.body) return response.body;
        const location = response.headers.get("location");
        await response.body?.cancel();
        if (![301, 302, 303, 307, 308].includes(response.status) || !location) throw failed("UPDATE_DOWNLOAD");
        url = new URL(location, url);
        if (url.protocol !== "https:" || url.port || url.username || url.password || !assetHosts.has(url.hostname))
            throw failed("UPDATE_DOWNLOAD");
    }
    throw failed("UPDATE_DOWNLOAD");
}

/** Streams one selected asset to a new file, refusing excess bytes or a mismatch with its GitHub size and digest. */
export async function saveVerifiedDownload(offer, file, signal, verifying, request = fetch) {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(600000)]);
    const body = await openDownload(offer.url, deadline, request);
    const hash = createHash("sha256");
    let bytes = 0;
    await pipeline(body, async function* (chunks) {
        for await (const chunk of chunks) {
            bytes += chunk.byteLength;
            if (bytes > offer.size) throw failed("UPDATE_VERIFY");
            hash.update(chunk);
            yield chunk;
        }
    }, createWriteStream(file, { flags: "wx" }), { signal: deadline });
    verifying();
    if (bytes !== offer.size || hash.digest("hex") !== offer.digest) throw failed("UPDATE_VERIFY");
}

/** Adds the Windows Internet zone to a downloaded file so OS policy still applies. */
export function markInternetDownload(file) {
    return writeFile(`${file}:Zone.Identifier`, "[ZoneTransfer]\r\nZoneId=3\r\n", { flag: "wx" });
}

async function saveZip(staged, destination, move) {
    // Windows may briefly hold either file for scanning. Leave the existing ZIP in place until the rename succeeds.
    for (let attempt = 0; ; attempt++) {
        try { await move(staged, destination); return; }
        catch (error) {
            if (attempt === 10 || !held.has(error.code)) throw error;
            await delay(200);
        }
    }
}

/** Hands off a verified Setup executable or saves a verified ZIP to the location picked in the native window. */
export async function installOrSaveUpdate({ kind, offer, signal, verifying, commit, directory, chooseZip, openSetup,
    download = saveVerifiedDownload, mark = markInternetDownload, validateFolder = separateStorageFolders, move = rename, warn = console.warn }) {
    const portable = kind === "portable";
    let destination;
    if (portable) {
        try { destination = await chooseZip(offer.name); }
        catch { throw failed("UPDATE_SAVE"); }
    }
    if (portable && !destination) return null;
    signal.throwIfAborted();
    if (portable) {
        const name = win32.basename(destination);
        if (win32.extname(name).toLowerCase() !== ".zip" || /[<>:"|?*\x00-\x1f]/.test(name)) throw failed("UPDATE_SAVE");
        try { await validateFolder(dirname(destination)); }
        catch { throw failed("UPDATE_SAVE"); }
        signal.throwIfAborted();
    }
    const hold = portable ? null : await mkdtemp(join(directory, "setup-"));
    const staged = portable ? `${destination}.${randomUUID()}.part` : join(hold, offer.name);
    let handedOff = false;
    try {
        await download(offer, staged, signal, verifying);
        try { await mark(staged); } catch { throw failed("UPDATE_PROTECTION"); }
        signal.throwIfAborted();
        commit();
        if (portable) {
            try { await saveZip(staged, destination, move); }
            catch { throw failed("UPDATE_SAVE"); }
            return { filename: win32.basename(destination) };
        }
        try { if (await openSetup(staged)) throw failed("UPDATE_SETUP"); }
        catch { throw failed("UPDATE_SETUP"); }
        handedOff = true;
        return {};
    } finally {
        if (!handedOff) {
            try { await rm(staged, { force: true }); if (hold) await rmdir(hold); }
            catch { warn("An unfinished app update could not be removed."); }
        }
    }
}

/** Removes only old Setup files staged by this app; Windows may still need a freshly handed-off file. */
export async function pruneUpdateInstallers(directory, now = Date.now()) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
        if (!entry.isDirectory() || !/^setup-[a-zA-Z0-9]{6}$/.test(entry.name)) continue;
        const folder = join(directory, entry.name);
        if (now - (await lstat(folder)).mtimeMs < 7 * 86400000) continue;
        const files = await readdir(folder, { withFileTypes: true });
        if (files.some(file => !file.isFile() || !setupName.test(file.name))) continue;
        for (const file of files) await rm(join(folder, file.name), { force: true });
        await rmdir(folder);
    }
}
