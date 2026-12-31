import test from "node:test";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { promisify } from "node:util";
import { nativeSettings } from "./alerts.mjs";
import { createSounds } from "./sounds.mjs";
import { nativeFixture } from "./native-fixture.test-support.mjs";

// Fixtures can sit on a non-system drive, where the real check starts PowerShell with a 3-second limit.
const fixedDrive = () => true;

test("the Windows picker checks non-system drives and rejects a network drive", { skip: process.platform !== "win32" }, async t => {
    const root = await nativeFixture(t), path = join(root, "tone.ogg"), drive = path.slice(0, 2).toUpperCase();
    await writeFile(path, "OggS");
    const sounds = createSounds(root, {}), system = process.env.SystemDrive, original = childProcess.execFile;
    let type = "Fixed";
    const calls = [];
    t.after(() => {
        if (system === undefined) delete process.env.SystemDrive;
        else process.env.SystemDrive = system;
        childProcess.execFile = original;
        syncBuiltinESMExports();
    });
    childProcess.execFile = () => assert.fail("Expected an asynchronous drive check");
    childProcess.execFile[promisify.custom] = async (exe, args) => {
        calls.push(args.at(-1));
        return { stdout: `${type}\r\n`, stderr: "" };
    };
    syncBuiltinESMExports();
    process.env.SystemDrive = drive === "C:" ? "D:" : "C:";
    const pick = () => sounds.pick("needsSound", () => path);
    assert.equal(await pick(), true);
    type = "Network";
    await assert.rejects(pick(), /local WAV/);
    assert.deepEqual(calls, Array(2).fill(`([IO.DriveInfo]::new('${drive}')).DriveType.ToString()`));
    process.env.SystemDrive = drive;
    assert.equal(await pick(), true);
    assert.equal(calls.length, 2);
});

test("installed and picked sounds stay private, play once, and disclose missing files", async t => {
    const root = await nativeFixture(t), sounds = createSounds(root, { LOCALAPPDATA: root, SystemRoot: root }, fixedDrive);
    const dir = join(root, "Programs", "GitHub Copilot", "sounds"), windows = join(root, "Media");
    await mkdir(dir, { recursive: true }); await mkdir(windows);
    const wav = Buffer.from("RIFF\0\0\0\0WAVEdata"), path = join(root, "Private ü.wav");
    await writeFile(path, wav); await writeFile(join(dir, "notification.mp3"), "ID3fake");
    await writeFile(join(windows, "Chime.wav"), wav); await writeFile(join(windows, "not audio.txt"), "");
    const prefs = { needsSound: "copilot:notification.mp3", finishedSound: "windows:Chime.wav" };
    const available = await sounds.list(prefs);
    assert.deepEqual(available.choices.map(c => c.value), ["none", prefs.needsSound, prefs.finishedSound]);
    assert.doesNotMatch(available.note, /the sound is unavailable/);
    assert.equal(await sounds.pick("needsSound", () => null), false);
    assert.equal(await sounds.pick("needsSound", () => path), true);
    assert.equal(JSON.parse(await readFile(join(root, "needsSound.json"))), path);
    prefs.needsSound = "custom";
    assert.ok(!(JSON.stringify(await sounds.list(prefs))).includes(path));
    const played = [], play = val => sounds.play("needsSound", val, bytes => played.push(bytes), () => played.push("Windows"));
    for (const val of ["none", "custom", "copilot:notification.mp3", "windows:Chime.wav"]) await play(val);
    assert.deepEqual(played, [wav, Buffer.from("ID3fake"), wav]);
    await rm(path); await play("custom");
    const missing = await sounds.list(prefs);
    assert.equal(played.at(-1), "Windows"); assert.match(missing.note, /Needs you:.*Windows/);
    assert.deepEqual(missing.savedChoices.needsSound, { value: "custom", label: "Custom file" });
    await sounds.play("finishedSound", prefs.finishedSound, () => { throw Error("cannot decode"); }, () => played.push("decode fallback"));
    assert.equal(played.at(-1), "decode fallback");
});

test("missing sounds keep the saved value but display only a safe name", async t => {
    const root = await nativeFixture(t), sounds = createSounds(root, {}, fixedDrive);
    for (const [source, value, label] of [
        ["Windows", "windows:Workshop.wav", "Workshop.wav (missing)"],
        ["Copilot", "copilot:Workshop chime.mp3", "Workshop chime.mp3 (missing)"],
        ["invalid path", "windows:..\\private.ogg", "Sound unavailable"],
        ["invalid value", 42, "Sound unavailable"],
    ]) await t.test(source, async () => {
        const result = await sounds.list({ needsSound: value });
        assert.deepEqual(result.savedChoices.needsSound, { value, label });
        assert.match(result.note, /Windows will play its default sound/);
    });
});

test("a restored Windows sound keeps the saved ID even if the file name changed case", { skip: process.platform !== "win32" }, async t => {
    const root = await nativeFixture(t), sounds = createSounds(root, { SystemRoot: root }, fixedDrive);
    const media = join(root, "Media"), value = "windows:workshop.wav";
    await mkdir(media);
    const prefs = { needsSound: value };
    assert.equal((await sounds.list(prefs)).savedChoices.needsSound.label, "workshop.wav (missing)");

    const wav = Buffer.from("RIFF\0\0\0\0WAVEdata");
    await writeFile(join(media, "Workshop.wav"), wav);
    await sounds.play("needsSound", value, bytes => assert.deepEqual(bytes, wav), () => assert.fail("The restored sound did not play"));
    const restored = await sounds.list(prefs);
    assert.deepEqual(restored.choices, [{ value: "none", label: "None" }, { value: "windows:Workshop.wav", label: "Windows: Workshop.wav" }]);
    assert.deepEqual(restored.savedChoices, { needsSound: { value, label: "Windows: Workshop.wav", installedValue: "windows:Workshop.wav" } });
    assert.doesNotMatch(restored.note, /Windows will play/);
    assert.equal(prefs.needsSound, value);

    const both = await sounds.list({ ...prefs, finishedSound: value });
    assert.deepEqual(both.choices, restored.choices);
    assert.deepEqual(both.savedChoices, { ...restored.savedChoices, finishedSound: restored.savedChoices.needsSound });
});

test("the other sound menu can save a restored Windows sound while the first keeps its old ID", { skip: process.platform !== "win32" }, async t => {
    const root = await nativeFixture(t), sounds = createSounds(root, { SystemRoot: root }, fixedDrive);
    const media = join(root, "Media");
    await mkdir(media);
    await writeFile(join(media, "Workshop.wav"), Buffer.from("RIFF\0\0\0\0WAVEdata"));
    const savedId = "windows:workshop.wav", installedId = "windows:Workshop.wav";
    const preferences = { needsSound: savedId, finishedSound: "none" };
    const monitor = { ready: Promise.resolve(), getBoard: () => ({ preferences }), setPreferences: patch => Object.assign(preferences, patch) };
    const settings = nativeSettings(monitor, (type, body) => {
        assert.equal(type, "sounds");
        return sounds.list(body.preferences);
    });

    const listed = await settings.sounds();
    const option = listed.choices.find(choice => choice.label === "Windows: Workshop.wav");
    assert.ok(option, "Settings did not offer the restored file");
    await settings.preferences({ finishedSound: option.value });
    assert.deepEqual(preferences, { needsSound: savedId, finishedSound: installedId });
});

test("a listed selected sound that fails validation is marked missing", async t => {
    const root = await nativeFixture(t), sounds = createSounds(root, { SystemRoot: root }, fixedDrive);
    const media = join(root, "Media"), value = "windows:Workshop.wav";
    await mkdir(media); await writeFile(join(media, "Workshop.wav"), "not a wave");
    const choices = await sounds.list({ finishedSound: value });
    assert.deepEqual(choices.savedChoices.finishedSound, { value, label: "Workshop.wav (missing)" });
    assert.match(choices.note, /Finished:.*Windows will play/);
});

test("picker rejects remote, disguised and oversized files without replacing a previous choice", async t => {
    const root = await nativeFixture(t), sounds = createSounds(root, {}, fixedDrive), good = join(root, "valid.ogg"), bad = join(root, "bad.wav");
    await writeFile(good, "OggS"); await writeFile(bad, "not a wave");
    await sounds.pick("finishedSound", () => good);
    await assert.rejects(createSounds(root, {}, () => false).pick("needsSound", () => good), /local WAV/);
    for (const path of [bad, root, "https://example.invalid/file.wav", "\\\\invalid\\folder\\tone.wav", `${good}:stream.mp3`])
        await assert.rejects(sounds.pick("finishedSound", () => path), /local WAV/);
    await writeFile(bad, Buffer.alloc(16 * 1024 * 1024 + 1));
    await assert.rejects(sounds.pick("finishedSound", () => bad), /16 MB/);
    await assert.rejects(sounds.pick("../other", () => bad), /sound setting/);
    assert.equal(JSON.parse(await readFile(join(root, "finishedSound.json"))), good);
    for (const val of ["windows:../bad.wav", "copilot:file.mp3:extra", "url:bad.wav"])
        await sounds.play("needsSound", val, () => assert.fail("Unexpected file"), () => {});
});
