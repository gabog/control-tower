import { execFile, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants, copyFile, link, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rm, rmdir, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, win32 } from "node:path";
import { Readable } from "node:stream";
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
const zipName = /^Control-Tower-\d+\.\d+\.\d+-Windows-(?:x64|arm64)\.zip$/;
const updateFolder = /^update-[a-zA-Z0-9]{6}$/;
const zipFolder = /^\.control-tower-zip-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const guard = "setup-running.lock", setupReceipt = "setup-opened", retryMarker = "cleanup-next-launch", portableRecord = "portable-destination.json";
const setupOpenedExit = 27, missingReceiptExit = 28;
const downloadIdleMs = 10 * 60 * 1000;
const activeStaging = new Set();

function powerShell(systemRoot) {
    if (!/^[A-Z]:\\[^"\r\n\0]+$/i.test(systemRoot ?? "")) throw new Error("Windows system folder is missing.");
    return win32.join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

/** Returns installed only when the current executable is in the existing per-user Setup registration. */
export async function windowsCopyKind(executable, { run = execute, physical = realpath, warn = console.warn, systemRoot = process.env.SystemRoot } = {}) {
    let installed;
    try {
        const program = powerShell(systemRoot);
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

/** Uses Windows' network settings without signing in or following a redirect on the updater's behalf. */
export function createWindowsUpdateRequest(open) {
    return (url, { headers, redirect, signal }) => new Promise((resolve, reject) => {
        signal.throwIfAborted();
        const request = open({ url: String(url), headers, redirect, partition: "control-tower-updates",
            credentials: "omit", bypassCustomProtocolHandlers: true, cache: "no-store" });
        const detach = () => signal.removeEventListener("abort", abort);
        const abort = () => { detach(); reject(signal.reason); request.abort(); };
        signal.addEventListener("abort", abort, { once: true });
        request.once("error", error => { detach(); reject(error); });
        request.on("login", (_auth, callback) => callback());
        if (redirect === "manual") request.once("redirect", (status, _method, location) => {
            // Return the address to the updater for validation instead of following it in Electron.
            try { resolve(new Response(null, { status, headers: { location } })); }
            catch (error) { reject(error); }
            finally { detach(); request.abort(); }
        });
        request.once("response", incoming => {
            try {
                for (const event of ["end", "close", "error"]) incoming.once(event, detach);
                const status = incoming.statusCode;
                const headers = Object.entries(incoming.headers).flatMap(([name, values]) => [values].flat().map(value => [name, value]));
                const body = [204, 205, 304].includes(status) ? null : Readable.toWeb(incoming);
                if (!body) incoming.resume();
                resolve(new Response(body, { status, headers }));
            } catch (error) { detach(); reject(error); request.abort(); }
        });
        request.end();
    });
}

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
export async function saveVerifiedDownload(offer, file, signal, verifying, request = fetch, create = open) {
    const idle = new AbortController(), deadline = AbortSignal.any([signal, idle.signal]);
    deadline.throwIfAborted();
    const output = await create(file, "wx").catch(() => { throw failed("UPDATE_STAGING"); });
    const hash = createHash("sha256");
    let timeout;
    const progress = () => {
        clearTimeout(timeout);
        timeout = setTimeout(() => idle.abort(failed("UPDATE_DOWNLOAD")), downloadIdleMs).unref();
    };
    let bytes = 0, complete = false;
    try {
        deadline.throwIfAborted();
        progress();
        const body = await openDownload(offer.url, deadline, async (url, options) => {
            const response = await request(url, options);
            deadline.throwIfAborted();
            progress();
            return response;
        });
        await pipeline(body, async chunks => {
            for await (const chunk of chunks) {
                if (chunk.byteLength) progress();
                bytes += chunk.byteLength;
                if (bytes > offer.size) throw failed("UPDATE_VERIFY");
                hash.update(chunk);
                try { await output.writeFile(chunk); }
                catch { throw failed("UPDATE_STAGING"); }
            }
        }, { signal: deadline });
        complete = true;
    } finally {
        clearTimeout(timeout);
        try { await output.close(); }
        catch {
            if (complete) throw failed("UPDATE_STAGING");
            console.warn("An unfinished app update file could not be closed.");
        }
    }
    verifying();
    if (bytes !== offer.size || hash.digest("hex") !== offer.digest) throw failed("UPDATE_VERIFY");
}

/** Adds the Windows Internet zone to a downloaded file so OS policy still applies. */
export function markInternetDownload(file) {
    return writeFile(`${file}:Zone.Identifier`, "[ZoneTransfer]\r\nZoneId=3\r\n", { flag: "wx" });
}

const setupScript = `$ErrorActionPreference='Stop'
$file=$env:CONTROL_TOWER_STAGED_SETUP
$directory=[IO.Path]::GetDirectoryName($file)
$lock=$null
$setup=$null
$opened=${setupOpenedExit}
try {
    $lock=[IO.File]::Open([IO.Path]::Combine($directory,'${guard}'),'CreateNew','Write','None')
    $options=[Diagnostics.ProcessStartInfo]::new()
    $options.FileName=$file
    $options.UseShellExecute=$true
    $setup=[Diagnostics.Process]::Start($options)
    if ($null -eq $setup) { throw 'Windows did not return a Setup process.' }
    try { [IO.File]::WriteAllText([IO.Path]::Combine($directory,'${setupReceipt}'),'') }
    catch { $opened=${missingReceiptExit} }
    $setup.WaitForExit()
} finally {
    if ($null -ne $setup) { $setup.Dispose() }
    if ($null -ne $lock) { $lock.Dispose() }
    $removed=$false
    for ($i=0; $i -lt 12 -and -not $removed; $i++) {
        try {
            [IO.File]::Delete($file)
            [IO.File]::Delete([IO.Path]::Combine($directory,'${setupReceipt}'))
            [IO.File]::Delete([IO.Path]::Combine($directory,'${guard}'))
            [IO.Directory]::Delete($directory)
            $removed=$true
        } catch { Start-Sleep -Milliseconds 250 }
    }
    if (-not $removed -and [IO.Directory]::Exists($directory)) {
        [IO.File]::WriteAllText([IO.Path]::Combine($directory,'${retryMarker}'),'')
    }
}
exit $opened`;

/** Opens Setup through Windows and leaves its cleanup running even if Control Tower exits. */
export async function startWindowsSetup(file, { start = spawn, inspect = lstat, systemRoot = process.env.SystemRoot, warn = console.warn } = {}) {
    const directory = win32.dirname(file);
    if (!win32.isAbsolute(file) || !setupName.test(win32.basename(file)) || !updateFolder.test(win32.basename(directory)))
        throw failed("UPDATE_SETUP");
    const program = powerShell(systemRoot), script = Buffer.from(setupScript, "utf16le").toString("base64");
    // Node stops attached children at exit. A hidden cmd can start detached Windows PowerShell without console pipes.
    const command = `""%CONTROL_TOWER_UPDATE_POWERSHELL%" -NoLogo -NoProfile -NonInteractive -EncodedCommand ${script}"`;
    const child = start(win32.join(systemRoot, "System32", "cmd.exe"), ["/d", "/s", "/v:off", "/c", command],
        { detached: true, windowsHide: true, windowsVerbatimArguments: true, stdio: "ignore",
            env: { ...process.env, CONTROL_TOWER_UPDATE_POWERSHELL: program, CONTROL_TOWER_STAGED_SETUP: file } });
    const receipt = win32.join(directory, setupReceipt);
    let exited, warned = false;
    child.once("error", () => { exited = null; });
    child.once("exit", code => { exited = code; });
    while (exited === undefined) {
        try {
            if ((await inspect(receipt)).isFile()) { child.unref(); return; }
        } catch (error) {
            if (!warned && error.code !== "ENOENT") { warn("Could not read the app update handoff receipt."); warned = true; }
        }
        await delay(100);
    }
    if (exited === missingReceiptExit) warn("Windows Setup opened without writing an app update handoff receipt.");
    else if (exited !== setupOpenedExit) throw failed("UPDATE_SETUP");
}

async function saveZip(part, folder, name, publish) {
    const stem = name.slice(0, -4);
    // Publishing a link on the same drive keeps the verified bytes and the Windows Internet mark together.
    for (let n = 1; n <= 100; n++) {
        const filename = n === 1 ? name : `${stem} (${n}).zip`;
        for (let attempt = 0; ; attempt++) {
            try { await publish(part, join(folder, filename)); return filename; }
            catch (error) {
                if (error.code === "EEXIST") break;
                if (attempt === 7 || !["EACCES", "EBUSY", "EPERM"].includes(error.code)) throw error;
                await delay(250);
            }
        }
    }
    throw failed("UPDATE_SAVE");
}

const ownedFile = name => setupName.test(name) || zipName.test(name) || [guard, setupReceipt, retryMarker, portableRecord].includes(name);
async function removeOwned(directory, allowed) {
    try {
        if (!(await lstat(directory)).isDirectory()) throw failed("UPDATE_CLEANUP");
        const files = await readdir(directory, { withFileTypes: true });
        if (files.some(file => !file.isFile() || !allowed(file.name))) throw failed("UPDATE_CLEANUP");
        for (const file of files) await rm(join(directory, file.name), { force: true });
        await rmdir(directory);
    } catch (error) {
        if (error.code !== "ENOENT") throw error;
    }
}

async function cleanStage(hold, partFolder, warn) {
    for (let attempt = 0; ; attempt++) {
        try {
            if (partFolder) await removeOwned(partFolder, name => zipName.test(name));
            await removeOwned(hold, ownedFile);
            return;
        } catch (error) {
            if (attempt === 7 || !["EACCES", "EBUSY", "EPERM"].includes(error.code)) break;
            await delay(250);
        }
    }
    try { if ((await lstat(hold)).isDirectory()) await writeFile(join(hold, retryMarker), "", { flag: "wx" }); }
    catch (error) { if (error.code !== "EEXIST") warn("Could not record an app update cleanup retry."); }
    warn("An unfinished app update could not be removed.");
}

/** Hands off a verified Setup executable or saves a verified ZIP to Windows Downloads. */
export async function installOrSaveUpdate({ kind, offer, signal, verifying, commit, directory, downloadsFolder, openSetup,
    download = saveVerifiedDownload, mark = markInternetDownload, validateFolder = separateStorageFolders, publish = link, warn = console.warn }) {
    const portable = kind === "portable";
    let destination, partFolder;
    signal.throwIfAborted();
    if (!(portable ? zipName : setupName).test(offer.name)) throw failed("UPDATE_VERIFY");
    if (portable) {
        try { [destination] = await validateFolder(downloadsFolder()); }
        catch { throw failed("UPDATE_SAVE"); }
    }
    signal.throwIfAborted();
    const hold = await mkdtemp(join(directory, "update-")).catch(() => { throw failed(portable ? "UPDATE_SAVE" : "UPDATE_STAGING"); });
    const staged = join(hold, offer.name);
    activeStaging.add(hold);
    let handedOff = false;
    try {
        try { await download(offer, staged, signal, verifying); }
        catch (error) { if (portable && error.code === "UPDATE_STAGING") throw failed("UPDATE_SAVE"); throw error; }
        const markDownload = async path => {
            try { await mark(path); } catch { throw failed("UPDATE_PROTECTION"); }
        };
        if (portable) {
            signal.throwIfAborted();
            try {
                const name = `.control-tower-zip-${randomUUID()}`, pending = join(destination, name);
                // Record cleanup before creating anything outside the app's own directory.
                await writeFile(join(hold, portableRecord), JSON.stringify({ folder: destination, name }), { flag: "wx" });
                await mkdir(pending);
                partFolder = pending;
            } catch { throw failed("UPDATE_SAVE"); }
            signal.throwIfAborted();
            commit();
            const part = join(partFolder, offer.name);
            try { await copyFile(staged, part, constants.COPYFILE_EXCL); } catch { throw failed("UPDATE_SAVE"); }
            await markDownload(part);
            try { return { filename: await saveZip(part, destination, offer.name, publish) }; }
            catch { throw failed("UPDATE_SAVE"); }
        }
        await markDownload(staged);
        signal.throwIfAborted();
        commit();
        try { await openSetup(staged); }
        catch { throw failed("UPDATE_SETUP"); }
        handedOff = true;
        return {};
    } finally {
        try { if (!handedOff) await cleanStage(hold, partFolder, warn); }
        finally { activeStaging.delete(hold); }
    }
}

/** Removes abandoned app staging files without interrupting an active download or Setup process. */
export async function pruneUpdateInstallers(directory, { now = Date.now(), validateFolder = separateStorageFolders } = {}) {
    let pending = false;
    for (const entry of await readdir(directory, { withFileTypes: true })) {
        const legacy = /^setup-[a-zA-Z0-9]{6}$/.test(entry.name);
        if (!entry.isDirectory() || (!legacy && !updateFolder.test(entry.name))) continue;
        const folder = join(directory, entry.name);
        if (activeStaging.has(folder)) continue;
        try {
            const files = await readdir(folder, { withFileTypes: true });
            if (files.some(file => !file.isFile() || !(legacy ? setupName.test(file.name) : ownedFile(file.name)))) continue;
            const names = new Set(files.map(file => file.name));
            // A live Setup helper holds this file exclusively. A readable guard belongs to a helper that has exited.
            if (names.has(guard)) await (await open(join(folder, guard), "r")).close();
            const age = now - (await lstat(folder)).mtimeMs;
            if (legacy && age < 7 * 86400000) continue;
            if (!legacy && !names.has(guard) && !names.has(retryMarker) && age < 60000) { pending = true; continue; }
            if (names.has(portableRecord)) {
                const record = join(folder, portableRecord);
                if ((await lstat(record)).size > 32768) continue;
                const { folder: downloads, name } = JSON.parse(await readFile(record, "utf8"));
                if (typeof downloads !== "string" || !isAbsolute(downloads) || !zipFolder.test(name)) continue;
                const [location] = await validateFolder(downloads);
                await removeOwned(join(location, name), part => zipName.test(part));
            }
            await removeOwned(folder, legacy ? name => setupName.test(name) : ownedFile);
        } catch (error) { if (error.code !== "ENOENT") pending = true; }
    }
    return pending;
}
