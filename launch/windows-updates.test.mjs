import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rename, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { nativeFixture } from "./native-fixture.test-support.mjs";
import { installerGuid, installOrSaveUpdate, markInternetDownload, pruneUpdateInstallers, saveVerifiedDownload, windowsCopyKind } from "./windows-updates.mjs";

const name = "Control-Tower-0.1.8-Windows-x64-Setup.exe";
const bytes = Buffer.from("sample bytes that cannot execute");
const offer = { name, url: `https://github.com/gabog/control-tower/releases/download/v0.1.8/${name}`,
    size: bytes.length, digest: createHash("sha256").update(bytes).digest("hex") };
const signal = () => new AbortController().signal;
const response = async () => new Response(bytes);
const noop = () => {};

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

test("unexpected redirects, incomplete files, and wrong digests are never accepted", async t => {
    const root = await nativeFixture(t);
    for (const url of ["https://example.test/Setup.exe", "http://objects.githubusercontent.com/file",
        "https://name:other@release-assets.githubusercontent.com/file", "https://objects.githubusercontent.com:8080/file"]) {
        await assert.rejects(saveVerifiedDownload(offer, join(root, "bad-location"), signal(), noop, async () => Response.redirect(url, 302)),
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
        openSetup: async path => { opened.push(path); ordered.push("open"); return ""; } };
    await installOrSaveUpdate(ports);
    assert.deepEqual(ordered, ["verify", "mark", "commit", "open"]);
    assert.deepEqual(opened, paths);
    assert.deepEqual(await readFile(paths[0]), bytes);
    await assert.rejects(installOrSaveUpdate({ ...ports, openSetup: async () => "Windows blocked the file" }), { code: "UPDATE_SETUP" });
    await assert.rejects(stat(paths.at(-1)), { code: "ENOENT" });
    await assert.rejects(installOrSaveUpdate({ ...ports, mark: async () => { throw new Error("Mark refused"); } }), { code: "UPDATE_PROTECTION" });
    assert.equal(opened.length, 1);
    assert.equal((await readdir(directory)).length, 1);
});

test("portable Save can be cancelled and does not replace a file before verification", async t => {
    const directory = await nativeFixture(t), target = join(directory, "Sample Workshop.zip");
    await writeFile(target, "earlier ZIP");
    const ports = { kind: "portable", offer, directory, signal: signal(), verifying: noop, commit: noop, mark: async () => {},
        openSetup: () => assert.fail("A portable copy must never open Setup."), validateFolder: async () => {},
        download: (offer, file, signal, notify) => saveVerifiedDownload(offer, file, signal, notify, response) };
    assert.equal(await installOrSaveUpdate({ ...ports, chooseZip: async () => null }), null);
    await assert.rejects(installOrSaveUpdate({ ...ports, chooseZip: async () => join(directory, "Control Tower.exe") }), { code: "UPDATE_SAVE" });
    await assert.rejects(installOrSaveUpdate({ ...ports, chooseZip: async () => target,
        validateFolder: async () => { throw new Error("Restricted location"); },
        download: () => assert.fail("A refused destination must not download.") }), { code: "UPDATE_SAVE" });
    await assert.rejects(installOrSaveUpdate({ ...ports, offer: { ...offer, digest: "c".repeat(64) }, chooseZip: async () => target }), { code: "UPDATE_VERIFY" });
    assert.equal(await readFile(target, "utf8"), "earlier ZIP");
    let attempts = 0, committed = false;
    const move = async (from, to) => {
        assert(committed, "Beginning the final save must end cancellation before the first rename.");
        if (++attempts === 1) throw Object.assign(new Error("File held"), { code: "EPERM" });
        return rename(from, to);
    };
    assert.deepEqual(await installOrSaveUpdate({ ...ports, chooseZip: async () => target, commit: () => { committed = true; }, move }), { filename: "Sample Workshop.zip" });
    assert(attempts >= 2);
    assert.deepEqual(await readFile(target), bytes);
    assert.deepEqual(await readdir(directory), ["Sample Workshop.zip"]);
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

test("only old app-staged installers are pruned, not other files or recent handoffs", async t => {
    const directory = await nativeFixture(t);
    for (const folder of ["setup-Abc123", "setup-Dfg456", "setup-Jkl789", "other"]) {
        const path = join(directory, folder);
        await mkdir(path);
        await writeFile(join(path, folder === "setup-Jkl789" ? "Other.txt" : name), "");
        if (folder !== "setup-Dfg456") await utimes(path, 0, 0);
    }
    await pruneUpdateInstallers(directory);
    assert.deepEqual((await readdir(directory)).sort(), ["other", "setup-Dfg456", "setup-Jkl789"]);
});
