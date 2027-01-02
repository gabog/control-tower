import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { existsSync } from "node:fs";
import { link, mkdir, readFile, readdir, stat, utimes, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { setImmediate as tick, setTimeout as delay } from "node:timers/promises";
import { nativeFixture } from "./native-fixture.test-support.mjs";
import { createWindowsUpdateRequest, installerGuid, installOrSaveUpdate, markInternetDownload, pruneUpdateInstallers, saveVerifiedDownload, startWindowsSetup, windowsCopyKind } from "./windows-updates.mjs";

const name = "Control-Tower-0.1.8-Windows-x64-Setup.exe";
const bytes = Buffer.from("sample bytes that cannot execute");
const offer = { name, url: `https://github.com/gabog/control-tower/releases/download/v0.1.8/${name}`,
    size: bytes.length, digest: createHash("sha256").update(bytes).digest("hex") };
const zip = { ...offer, name: name.replace("-Setup.exe", ".zip") };
const signal = () => new AbortController().signal;
const response = async () => new Response(bytes);
const noop = () => {};

test("the Windows transport streams public data and gives redirects back to the updater without following them", async () => {
    const calls = [], stops = [], challenges = [];
    const target = "https://release-assets.githubusercontent.com/made-up";
    const request = createWindowsUpdateRequest(options => Object.assign(new EventEmitter(), {
        end() {
            calls.push(options);
            this.emit("login", {}, (...credentials) => challenges.push(credentials));
            this.emit("close");
            if (options.redirect === "manual") { this.emit("redirect", 302, "GET", target); return; }
            this.emit("response", Object.assign(Readable.from([bytes]), { statusCode: 200, headers: { "content-type": ["application/octet-stream"] } }));
        },
        abort() { stops.push(options.url); this.emit("close"); },
        followRedirect() { assert.fail("The updater must check each redirect."); },
    }));
    const response = await request(offer.url, { headers: { Accept: "application/octet-stream" }, redirect: "error", signal: signal() });
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
    const hop = await request(offer.url, { redirect: "manual", signal: signal() });
    assert.equal(hop.status, 302);
    assert.equal(hop.headers.get("location"), target);
    assert.deepEqual(stops, [offer.url]);
    assert.deepEqual(challenges, [[], []]);
    assert(calls.every(call => call.credentials === "omit" && call.partition === "control-tower-updates"));
});

test("aborting a Windows transport request stops it even if no headers arrived", async () => {
    const start = () => Object.assign(new EventEmitter(), { end: noop, abort() { this.emit("close"); } });
    const abort = new AbortController();
    const read = createWindowsUpdateRequest(start)(offer.url, { redirect: "manual", signal: abort.signal });
    abort.abort();
    await assert.rejects(read, { name: "AbortError" });
});

test("only the executable in the per-user registration is installed, including a non-English path", async () => {
    const directory = "C:\\Sample\\Jos\u00e9\\\u65e5\u672c\u8a9e\\Control Tower", actual = `${directory}\\Control Tower.exe`;
    const ports = { systemRoot: "C:\\Windows", run: async (program, args, settings) => {
        assert.match(program, /^C:\\Windows\\System32\\.*\\powershell\.exe$/i);
        assert.match(args.at(-1), /OutputEncoding=.*UTF8Encoding/);
        assert(args.at(-1).includes(`Software\\${installerGuid}`));
        assert.match(args.at(-1), /CurrentUser','Registry64/);
        assert.equal(settings.windowsHide, true);
        assert.equal(settings.encoding, "utf8");
        return { stdout: directory };
    }, physical: async path => path, warn: noop };
    assert.equal(await windowsCopyKind(actual, ports), "installed");
    assert.equal(await windowsCopyKind("C:\\Sample\\Portable\\Control Tower.exe", ports), "portable");
    assert.equal(await windowsCopyKind(`${directory}\\Other.exe`, ports), "portable");
    for (const run of [async () => ({ stdout: "" }), async () => ({ stdout: "unreadable" }),
        async () => { throw new Error("Cannot run"); }])
        assert.equal(await windowsCopyKind(actual, { ...ports, run }), "portable");
    assert.equal(await windowsCopyKind(actual, { ...ports, physical: async () => { throw new Error("Cannot resolve"); } }), "portable");
});

test("a known GitHub storage redirect downloads the exact verified bytes without credentials", async t => {
    const file = join(await nativeFixture(t), "sample");
    const urls = [];
    let verified = false;
    await saveVerifiedDownload(offer, file, signal(), () => { verified = true; }, async (url, options) => {
        urls.push(url.href);
        assert.equal(options.redirect, "manual");
        assert.equal(new Headers(options.headers).has("authorization"), false);
        return urls.length === 1 ? Response.redirect("https://release-assets.githubusercontent.com/sample", 302) : new Response(bytes);
    });
    assert(verified);
    assert.deepEqual(urls, [offer.url, "https://release-assets.githubusercontent.com/sample"]);
    assert.deepEqual(await readFile(file), bytes);
});

const minute = 60 * 1000;
test("an active download can take longer than ten minutes and still verify", { timeout: 5000 }, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const started = Promise.withResolvers(), headers = Promise.withResolvers(), wrote = Promise.withResolvers();
    const chunks = [];
    let stream, verified = false;
    const body = new ReadableStream({ start(controller) { stream = controller; } });
    const saved = saveVerifiedDownload(offer, "fake-setup.exe", signal(), () => { verified = true; }, async (_, options) => {
        started.resolve(options.signal);
        return headers.promise;
    }, async () => ({ async writeFile(chunk) { chunks.push(chunk); wrote.resolve(); }, close: noop }));
    void saved.catch(noop);
    const requestSignal = await started.promise;
    t.mock.timers.tick(8 * minute);
    headers.resolve(new Response(body));
    await tick();
    t.mock.timers.tick(8 * minute);
    assert.equal(requestSignal.aborted, false, "Response headers count as progress.");
    stream.enqueue(bytes.subarray(0, 6));
    await wrote.promise;
    t.mock.timers.tick(8 * minute);
    assert.equal(requestSignal.aborted, false, "Received bytes reset the inactivity timer.");
    stream.enqueue(bytes.subarray(6));
    stream.close();
    await saved;
    assert.deepEqual(Buffer.concat(chunks), bytes);
    assert(verified);
    t.mock.timers.tick(10 * minute);
    assert.equal(requestSignal.aborted, false, "Finishing the transfer clears the timer.");
});

for (const stalled of ["before headers", "after receiving bytes"]) test(`a download stalled ${stalled} stops and closes the temporary file`, { timeout: 5000 }, async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const caller = new AbortController(), started = Promise.withResolvers(), wrote = Promise.withResolvers();
    let closed = false, stream;
    t.after(() => caller.abort());
    const saved = saveVerifiedDownload(offer, "fake-setup.exe", caller.signal, () => assert.fail("A stalled download must not verify."), async (_, options) => {
        started.resolve(options.signal);
        if (stalled === "before headers") return new Promise((_, reject) => {
            options.signal.addEventListener("abort", () => reject(options.signal.reason), { once: true });
        });
        return new Response(new ReadableStream({ start(controller) {
            stream = controller;
            options.signal.addEventListener("abort", () => stream.error(options.signal.reason), { once: true });
        } }));
    }, async () => ({ writeFile: wrote.resolve, close() { closed = true; } }));
    const failure = saved.then(() => null, error => error);
    const requestSignal = await started.promise;
    if (stalled === "after receiving bytes") {
        stream.enqueue(bytes.subarray(0, 1));
        await wrote.promise;
    }
    t.mock.timers.tick(9 * minute);
    assert.equal(requestSignal.aborted, false);
    if (stream) { stream.enqueue(new Uint8Array()); await tick(); }
    t.mock.timers.tick(minute);
    assert.equal(requestSignal.reason?.code, "UPDATE_DOWNLOAD");
    assert(await failure);
    assert(closed);
});

test("unexpected redirects, incomplete files, and wrong digests are never accepted", async t => {
    const root = await nativeFixture(t);
    for (const [index, url] of ["https://example.test/Setup.exe", "http://objects.githubusercontent.com/file",
        "https://name:other@release-assets.githubusercontent.com/file", "https://objects.githubusercontent.com:8080/file"].entries()) {
        await assert.rejects(saveVerifiedDownload(offer, join(root, `bad-location-${index}`), signal(), noop, async () => Response.redirect(url, 302)),
            { code: "UPDATE_DOWNLOAD" });
    }
    for (const [label, expected] of [["long", { ...offer, size: 2 }], ["short", { ...offer, size: 900 }], ["digest", { ...offer, digest: "b".repeat(64) }]])
        await assert.rejects(saveVerifiedDownload(expected, join(root, label), signal(), noop, response), { code: "UPDATE_VERIFY" });
    await assert.rejects(saveVerifiedDownload(offer, join(root, "loop"), signal(), noop, async () =>
        Response.redirect("https://objects.githubusercontent.com/file", 302)), { code: "UPDATE_DOWNLOAD" });
});

test("Setup is handed only verified, Internet-marked bytes, while a blocked launch leaves nothing staged", async t => {
    const directory = await nativeFixture(t);
    const paths = [], opened = [], ordered = [];
    const ports = { kind: "installed", offer, directory, signal: signal(), verifying: () => ordered.push("verify"), commit: () => ordered.push("commit"),
        download: (offer, file, signal, notify) => { paths.push(file); return saveVerifiedDownload(offer, file, signal, notify, response); },
        mark: async file => { assert.deepEqual(await readFile(file), bytes); ordered.push("mark"); },
        openSetup: async path => { opened.push(path); ordered.push("open"); } };
    await installOrSaveUpdate(ports);
    assert.deepEqual(ordered, ["verify", "mark", "commit", "open"]);
    assert.deepEqual(opened, paths);
    assert.deepEqual(await readFile(paths[0]), bytes);
    await assert.rejects(installOrSaveUpdate({ ...ports, openSetup: async () => { throw new Error("Windows blocked the file"); } }), { code: "UPDATE_SETUP" });
    await assert.rejects(stat(paths.at(-1)), { code: "ENOENT" });
    await assert.rejects(installOrSaveUpdate({ ...ports, mark: async () => { throw new Error("Mark refused"); } }), { code: "UPDATE_PROTECTION" });
    assert.equal(opened.length, 1);
    assert.equal((await readdir(directory)).length, 1);
});

async function portableFixture(t) {
    const root = await nativeFixture(t), directory = join(root, "staging"), downloads = join(root, "Downloads");
    await mkdir(directory); await mkdir(downloads);
    return { kind: "portable", offer: zip, directory, downloads, downloadsFolder: () => downloads, signal: signal(), verifying: noop, commit: noop,
        mark: async file => assert.deepEqual(await readFile(file), bytes), openSetup: () => assert.fail("A portable copy must never open Setup."),
        validateFolder: async location => [location], download: (offer, file, signal, notify) => saveVerifiedDownload(offer, file, signal, notify, response) };
}

test("the verified ZIP goes to Downloads without overwriting existing files or retaining staging", async t => {
    const ports = await portableFixture(t), old = join(ports.downloads, zip.name);
    await writeFile(old, "earlier ZIP");
    await assert.rejects(installOrSaveUpdate({ ...ports,
        validateFolder: async () => { throw new Error("Restricted location"); },
        download: () => assert.fail("A refused destination must not download.") }), { code: "UPDATE_SAVE" });
    await assert.rejects(installOrSaveUpdate({ ...ports, offer: { ...zip, digest: "c".repeat(64) } }), { code: "UPDATE_VERIFY" });
    assert.deepEqual(await readdir(ports.directory), []);
    assert.deepEqual(await readdir(ports.downloads), [zip.name]);
    assert.equal(await readFile(old, "utf8"), "earlier ZIP");
    let attempts = 0, committed = false;
    const publish = async (from, to) => {
        assert(committed, "Beginning the final save must end cancellation before publishing.");
        if (++attempts === 1) throw Object.assign(new Error("File held"), { code: "EPERM" });
        return link(from, to);
    };
    const filename = zip.name.replace(".zip", " (2).zip");
    assert.deepEqual(await installOrSaveUpdate({ ...ports, commit: () => { committed = true; }, publish }), { filename });
    assert(attempts >= 3);
    assert.deepEqual(await readFile(join(ports.downloads, filename)), bytes);
    assert.equal(await readFile(old, "utf8"), "earlier ZIP");
    assert.deepEqual((await readdir(ports.downloads)).sort(), [filename, zip.name].sort());
    assert.deepEqual(await readdir(ports.directory), []);
    await assert.rejects(installOrSaveUpdate({ ...ports, publish: async () => {
        throw Object.assign(new Error("Name already used"), { code: "EEXIST" });
    } }), { code: "UPDATE_SAVE" });
    assert.deepEqual((await readdir(ports.downloads)).sort(), [filename, zip.name].sort());
    assert.deepEqual(await readdir(ports.directory), []);
});

test("local ZIP write errors are save failures, but network errors stay distinct", async t => {
    const ports = await portableFixture(t);
    const denied = Object.assign(new Error("No access"), { code: "EACCES" });
    const full = Object.assign(new Error("Out of space"), { code: "ENOSPC" });
    const badClose = async () => ({ writeFile: async () => {}, close: async () => { throw denied; } });
    const warn = t.mock.method(console, "warn", noop);
    for (const [request, create, code] of [
        [response, async () => { throw denied; }, "UPDATE_SAVE"],
        [response, async () => ({ writeFile: async () => { throw full; }, close: async () => {} }), "UPDATE_SAVE"],
        [response, badClose, "UPDATE_SAVE"],
        [async () => { throw denied; }, badClose, "EACCES"],
    ]) {
        await assert.rejects(installOrSaveUpdate({ ...ports,
            download: (offer, file, signal, verifying) => saveVerifiedDownload(offer, file, signal, verifying, request, create) }), { code });
        assert.deepEqual(await readdir(ports.directory), []);
        assert.deepEqual(await readdir(ports.downloads), []);
    }
    assert.match(warn.mock.calls[0].arguments[0], /unfinished app update file could not be closed/);
    await assert.rejects(installOrSaveUpdate({ ...ports, publish: async () => { throw full; } }), { code: "UPDATE_SAVE" });
    assert.deepEqual(await readdir(ports.directory), []);
    assert.deepEqual(await readdir(ports.downloads), []);
});

test("startup retries cleanup of a failed ZIP that Windows still held open", { skip: process.platform !== "win32", timeout: 50000 }, async t => {
    const ports = await portableFixture(t), root = dirname(ports.directory), warnings = [];
    const ready = join(root, "lock-ready"), release = join(root, "release-lock"), keep = join(ports.downloads, "My files.txt");
    await writeFile(keep, "Keep this.");
    const script = `$ErrorActionPreference='Stop'
$file=[IO.File]::Open($env:CONTROL_TOWER_TEST_ZIP,'Open','Read','None')
try {
    [IO.File]::WriteAllText($env:CONTROL_TOWER_TEST_LOCK_READY,'')
    for ($i=0; $i -lt 600 -and -not [IO.File]::Exists($env:CONTROL_TOWER_TEST_LOCK_RELEASE); $i++) { Start-Sleep -Milliseconds 50 }
} finally { $file.Dispose() }`;
    let stopped;
    try {
        await assert.rejects(installOrSaveUpdate({ ...ports, warn: message => warnings.push(message), async publish(part) {
            const holder = spawn(join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
                ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
                { windowsHide: true, stdio: "ignore", timeout: 35000, env: { ...process.env, CONTROL_TOWER_TEST_ZIP: part,
                    CONTROL_TOWER_TEST_LOCK_READY: ready, CONTROL_TOWER_TEST_LOCK_RELEASE: release } });
            stopped = once(holder, "exit").catch(error => [null, error]);
            for (let attempt = 0; attempt < 400 && holder.exitCode === null && !existsSync(ready); attempt++) await delay(50);
            throw Object.assign(new Error("No space for the final ZIP filename"), { code: "ENOSPC" });
        } }), { code: "UPDATE_SAVE" });
        assert(existsSync(ready), "The temporary ZIP must be held open during cleanup.");
        const [stage] = await readdir(ports.directory);
        assert((await readdir(join(ports.directory, stage))).includes("cleanup-next-launch"));
        assert.deepEqual(warnings, ["An unfinished app update could not be removed."]);
        assert.equal(await pruneUpdateInstallers(ports.directory, ports), true);
    } finally {
        await writeFile(release, "done");
        if (stopped) assert.deepEqual(await stopped, [0, null]);
    }
    assert.equal(await pruneUpdateInstallers(ports.directory, ports), false);
    assert.deepEqual(await readdir(ports.directory), []);
    assert.deepEqual(await readdir(ports.downloads), ["My files.txt"]);
    assert.equal(await readFile(keep, "utf8"), "Keep this.");
});

test("cancel while verifying never opens or saves the file", async t => {
    const directory = await nativeFixture(t), abort = new AbortController();
    await assert.rejects(installOrSaveUpdate({ kind: "installed", offer, directory, signal: abort.signal, mark: async () => {},
        verifying: () => abort.abort(), commit: () => assert.fail("The user cancelled before handoff."),
        openSetup: () => assert.fail("The file must not run."),
        download: (offer, file, signal, notify) => saveVerifiedDownload(offer, file, signal, notify, response) }), { name: "AbortError" });
    assert.deepEqual(await readdir(directory), []);
});

test("the downloaded file is marked in the Windows Internet zone", { skip: process.platform !== "win32" }, async t => {
    const file = join(await nativeFixture(t), "sample.txt");
    await writeFile(file, bytes);
    await markInternetDownload(file);
    assert.match(await readFile(`${file}:Zone.Identifier`, "utf8"), /^(\[ZoneTransfer\]\r\n)ZoneId=3\r\n$/);
});

test("the Setup handoff uses the Windows shell and leaves cleanup running without a console", async () => {
    const published = [], file = `C:\\Sample\\update-Abc123\\${name}`;
    const start = (program, args, options) => {
        published.push({ program, args, options });
        return Object.assign(new EventEmitter(), { unref: () => published.push("unref") });
    };
    await startWindowsSetup(file, { start, systemRoot: "C:\\Windows", inspect: async path => {
        assert.match(path, /\\update-Abc123\\setup-opened$/);
        return { isFile: () => true };
    } });
    assert.equal(published[1], "unref");
    const launch = published[0], script = Buffer.from(launch.args.at(-1).match(/-EncodedCommand ([\w+/=]+)"$/)[1], "base64").toString("utf16le");
    assert.equal(launch.program, "C:\\Windows\\System32\\cmd.exe");
    assert(launch.options.detached && launch.options.windowsHide);
    assert(!launch.args.join(" ").includes(file), "The staged filename must not be interpreted by cmd.");
    assert.equal(launch.options.env.CONTROL_TOWER_STAGED_SETUP, file);
    assert.match(script, /UseShellExecute=\$true/);
    assert.match(script, /WaitForExit\(\)[\s\S]*\[IO\.File\]::Delete\(\$file\)/);
    await assert.rejects(startWindowsSetup(file, { systemRoot: "C:\\Windows", start: () => {
        const child = new EventEmitter();
        queueMicrotask(() => child.emit("exit", 0));
        return child;
    } }), { code: "UPDATE_SETUP" });
});

test("Windows cleans the private stage after Setup is canceled, even after the caller has quit", { skip: process.platform !== "win32", timeout: 50000 }, async t => {
    const root = await nativeFixture(t), folder = join(root, "A & B %test%!"), stage = join(folder, "update-Test01");
    const file = join(stage, name), release = join(root, "release-setup");
    await mkdir(stage, { recursive: true });
    await writeFile(file, bytes);
    const module = new URL("./windows-updates.mjs", import.meta.url).href;
    const caller = `
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
const [module, file] = process.argv.slice(1);
const { startWindowsSetup } = await import(module);
const wait = "for ($i=0; $i -lt 600 -and -not [IO.File]::Exists($env:CONTROL_TOWER_TEST_SETUP_EXIT); $i++) { Start-Sleep -Milliseconds 50 }; exit 23";
const fake = "$fake=[Diagnostics.ProcessStartInfo]::new($env:CONTROL_TOWER_UPDATE_POWERSHELL,'-NoLogo -NoProfile -NonInteractive -EncodedCommand " +
    Buffer.from(wait, "utf16le").toString("base64") + "')\\n" +
    "$fake.UseShellExecute=$false\\n$fake.CreateNoWindow=$true\\n$setup=[Diagnostics.Process]::Start($fake)";
const start = (program, args, options) => {
    const command = args.at(-1), encoded = command.match(/-EncodedCommand ([A-Za-z0-9+/=]+)"$/)[1];
    const script = Buffer.from(encoded, "base64").toString("utf16le");
    const marker = "$setup=[Diagnostics.Process]::Start($options)";
    assert.equal(script.split(marker).length, 2);
    return spawn(program, [...args.slice(0, -1), command.replace(encoded, Buffer.from(script.replace(marker, () => fake), "utf16le").toString("base64"))], options);
};
await startWindowsSetup(file, { start });
`;
    try {
        const callerProcess = spawn(process.execPath, ["--input-type=module", "--eval", caller, module, file],
            { windowsHide: true, stdio: ["ignore", "ignore", "inherit"], timeout: 35000,
                env: { ...process.env, CONTROL_TOWER_TEST_SETUP_EXIT: release } });
        assert.deepEqual(await once(callerProcess, "exit"), [0, null], "The caller did not exit after handoff.");
        assert.equal(await pruneUpdateInstallers(folder), true, "Startup must defer cleanup while Setup is running.");
        assert.deepEqual(await readFile(file), bytes);
    } finally { await writeFile(release, "done"); }
    for (let attempt = 0; attempt < 100 && (await readdir(folder)).length; attempt++) await delay(100);
    assert.deepEqual(await readdir(folder), [], "Setup left a staged file.");
});

test("startup clears app-owned abandoned staging and ZIP parts but leaves user files and recent work", async t => {
    const directory = await nativeFixture(t);
    for (const folder of ["setup-Abc123", "setup-Dfg456", "setup-Jkl789", "other"]) {
        const path = join(directory, folder);
        await mkdir(path);
        await writeFile(join(path, folder === "setup-Jkl789" ? "Other.txt" : name), "");
        if (folder !== "setup-Dfg456") await utimes(path, 0, 0);
    }
    const recent = join(directory, "update-Still9"), finished = join(directory, "update-Ready1"), cleanup = join(directory, "update-Retry1");
    const downloads = join(directory, "Downloads"), pending = ".control-tower-zip-12e25c09-170c-4289-a0af-48a3b3f84bb9", part = join(downloads, pending);
    for (const location of [recent, finished, cleanup, downloads, part]) await mkdir(location);
    await writeFile(join(recent, name), "");
    await writeFile(join(finished, name), "");
    await writeFile(join(finished, "setup-running.lock"), "");
    await writeFile(join(cleanup, "cleanup-next-launch"), "");
    await writeFile(join(cleanup, "portable-destination.json"), JSON.stringify({ folder: downloads, name: pending }));
    await writeFile(join(part, zip.name), bytes);
    await writeFile(join(downloads, zip.name), "keep");
    assert.equal(await pruneUpdateInstallers(directory, { validateFolder: async folder => [folder] }), true);
    assert.deepEqual((await readdir(directory)).sort(), ["Downloads", "other", "setup-Dfg456", "setup-Jkl789", "update-Still9"]);
    assert.deepEqual(await readdir(downloads), [zip.name]);
    assert.equal(await readFile(join(downloads, zip.name), "utf8"), "keep");
});
