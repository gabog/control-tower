import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { appendFile, mkdir, readFile, readdir, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { errorFacts, validBoardProblem } from "../board/problem-record.js";
import { separateStorageFolders, settingsFile } from "../watch-sessions/settings.mjs";
import { updatePreferences, preferences } from "../watch-sessions/preferences.mjs";
import { createDiagnostics, problemContract, pruneDumps, savedRecordingChoices, startDumps, validProblem } from "./diagnostics.mjs";
import { nativeFixture } from "./native-fixture.test-support.mjs";
import { nameCrashHelper, packagedFiles } from "./package-files.mjs";

const day = 86400000, now = Date.UTC(2026, 11, 28, 15);
const fail = { kind: "startup-error", stage: "open-window", process: "main", code: "EACCES" };
async function fixture(t) {
    const root = await nativeFixture(t), directory = join(root, "problems");
    const time = { now };
    const start = options => {
        const log = createDiagnostics({ directory, version: "0.1.7", clock: () => time.now, monotonic: () => time.now, ...options });
        log.setRecording(true);
        return log;
    };
    const files = async () => (await readdir(directory)).filter(name => name.endsWith(".jsonl")).sort();
    const records = async () => (await readFile(join(directory, (await files()).at(-1)), "utf8")).trim().split("\n").map(JSON.parse);
    return { directory, root, time, start, files, records };
}

test("only known app frames survive a hostile error, and the exported event never carries its stack", async t => {
    const f = await fixture(t), log = f.start(), root = new URL("../", import.meta.url).href;
    const error = { name: "TypeError", message: "private title", code: "EACCES",
        stack: `TypeError: private title\n    at run (${root}launch/main.mjs:24:1)\n    at async ${root}launch/main.mjs:52:7\n    at C:\\Users\\private\\app.js:28:6\n    at ${root}launch/private.mjs:7:1` };
    log.failure("startup-error", "main", error);
    const result = await log.latest(), [saved] = await f.records();
    assert.deepEqual(saved.frames, [{ file: "main.mjs", line: 24 }, { file: "main.mjs", line: 52 }]);
    assert.equal(saved.category, "type-error");
    assert.equal(result.latest.code, "EACCES");
    assert.doesNotMatch(JSON.stringify(saved), /private|Users|file:|message/);
    assert.doesNotMatch(JSON.stringify(result.problemRecords), /frames|stack|main\.mjs|launch|run/);
    const boardRoot = "http://127.0.0.1:3001/example/";
    const facts = errorFacts({ name: "private", code: "private", stack: `Error\n    at ${boardRoot}app.js:5:1\n    at ${boardRoot}other/app.js:6:2` }, boardRoot, true);
    assert.deepEqual(facts, { category: "error", frames: [{ file: "app.js", line: 5 }] });
    assert.ok(validBoardProblem({ kind: "board-rejection", ...facts }));
    assert.deepEqual(errorFacts({ get stack() { throw new Error("private"); } }, root), { category: "error" });
    assert.ok(!log.record({ ...fail, message: "private" }));
    for (const patch of [{ path: "private" }, { title: "private" }, { category: "private" }, { code: "private" },
        { frames: [{ file: "main.mjs", line: -1 }] }, { frames: [{ file: "other.mjs", line: 2 }] },
        { run: "private" }, { app: { ...saved.app, path: "private" } }, { observedAtUtc: "yesterday" }, { reason: "private" }])
        assert.equal(validProblem({ ...saved, ...patch }), false, JSON.stringify(patch));
});

test("every packaged app module leaves a short file and line entry, never its directory", async () => {
    const root = new URL("../", import.meta.url);
    for (const path of await packagedFiles(fileURLToPath(root))) {
        if (!/\.m?js$/.test(path)) continue;
        const board = path.startsWith("board/");
        const stack = `Error\n    at start (${root.href}${path}:29:11)`;
        const reduced = errorFacts({ stack }, board ? new URL("board/", root).href : root.href, board);
        assert.deepEqual(reduced.frames, [{ file: path.split("/").at(-1), line: 29 }], path);
    }
});

test("freezes keep their original time across recovery, sleep, opt-out and missing recovery", async t => {
    const f = await fixture(t), log = f.start();
    log.setStage("running");
    log.freeze(); f.time.now += 6500; log.freeze();
    assert.equal((await log.latest()).latest.outcome, "recovery-not-recorded");
    log.resume(); log.resume();
    const result = await log.latest();
    assert.equal(result.problemRecords.length, 1);
    assert.deepEqual(result.latest, { kind: "board-freeze", process: "board", stage: "running", observedAtUtc: new Date(now).toISOString(),
        durationMs: 6500, outcome: "recovered" });
    f.time.now++; log.freeze(); log.interrupt(); f.time.now += day; log.resume();
    assert.equal((await log.latest()).latest.durationMs, undefined);
    log.freeze(); log.setRecording(false); log.resume(); log.exited("board", { reason: "crashed" });
    await log.flush();
    assert.equal((await f.records()).length, 4);
    log.setRecording(true); log.exited("helper", { reason: "clean-exit" }); log.exited("graphics", { reason: "oom", exitCode: -1 });
    assert.equal((await log.latest()).latest.reason, "oom");
    assert.equal((await f.records()).length, 5);
});

test("two freezes in the same millisecond survive a read and cleanup between writes", async t => {
    const f = await fixture(t), log = f.start();
    log.freeze();
    const whileFrozen = log.latest();
    log.interrupt();
    const cleanup = log.prune();
    log.freeze();
    f.time.now += 57; log.resume();
    assert.equal((await whileFrozen).latest.outcome, "recovery-not-recorded");
    await cleanup;
    await log.flush();
    const { problemRecords } = await f.start().latest();
    assert.deepEqual(problemRecords.map(r => [r.outcome, r.durationMs]), [["recovered", 57], ["recovery-not-recorded", undefined]]);
    assert.ok(problemRecords.every(r => !Object.hasOwn(r, "freezeId")));
    const [first, second, end] = await f.records();
    assert.notEqual(first.freezeId, second.freezeId);
    assert.equal(second.freezeId, end.freezeId);
});

test("a new launch excludes unrelated records, keeps 20 nearby and ignores torn or malformed lines", async t => {
    const f = await fixture(t), prior = f.start();
    prior.record(fail); await prior.flush();
    await appendFile(join(f.directory, (await f.files())[0]), '{"message":"private');
    const current = f.start();
    current.record({ kind: "board-error", process: "board" });
    f.time.now += 301000;
    for (let i = 0; i < 22; i++) current.record({ kind: "board-rejection", process: "board" });
    current.exited("board", { reason: "crashed", exitCode: 11 });
    current.record({ kind: "board-error", process: "board" });
    await current.flush();
    const result = await f.start().latest();
    assert.equal(result.incomplete, true);
    assert.equal(result.latest.kind, "process-exit");
    assert.equal(result.problemRecords.length, 20);
    assert.equal(result.omittedProblemRecords, 4);
    assert.equal(result.problemRecords.some(r => r.kind === "startup-error"), false);
    assert.doesNotMatch(JSON.stringify(result), /private/);
});

test("limits keep at most five 1 MB files, age them out while off and do not touch unrelated files", async t => {
    const f = await fixture(t), log = f.start();
    log.setRecording(false);
    assert.equal(log.record(fail), false);
    assert.equal((await log.latest()).latest, null);
    await assert.rejects(stat(f.directory), { code: "ENOENT" });
    await mkdir(f.directory);
    await writeFile(join(f.directory, "mine.txt"), "keep");
    const names = Array.from({ length: 5 }, (_, i) => `problems-${now - 5 + i}.jsonl`);
    for (const [i, name] of names.entries()) {
        const file = join(f.directory, name), created = new Date(now - 5 + i);
        await writeFile(file, " ".repeat(1000000));
        await utimes(file, created, created);
    }
    log.setRecording(true); log.record(fail); await log.flush();
    await utimes(join(f.directory, `problems-${now}.jsonl`), new Date(now), new Date(now));
    assert.deepEqual(await f.files(), [...names.slice(1), `problems-${now}.jsonl`]);
    assert.equal((await log.latest()).latest.stage, "open-window");
    f.time.now += day * 14;
    log.setRecording(false); await log.prune();
    assert.deepEqual(await readdir(f.directory), ["mine.txt"]);
});

test("an old file keeps a recent crash but cleanup removes expired entries while recording is off", async t => {
    const f = await fixture(t), log = f.start(), path = join(f.directory, `problems-${now}.jsonl`);
    log.record(fail); await log.flush();
    await utimes(path, new Date(now), new Date(now));
    f.time.now += 13 * day;
    log.exited("board", { reason: "crashed" }); await log.flush();
    await utimes(path, new Date(f.time.now), new Date(f.time.now));
    f.time.now += day;
    log.setRecording(false); await log.prune();
    assert.equal((await log.latest()).latest?.reason, "crashed");
    assert.deepEqual((await f.records()).map(r => r.kind), ["process-exit"]);
    f.time.now += 13 * day;
    await log.prune();
    assert.deepEqual(await f.files(), []);
});

test("an unreadable older file leaves a newer crash available and a retry can read both", async t => {
    const f = await fixture(t), log = f.start();
    log.record(fail); await log.flush();
    const older = join(f.directory, `problems-${now - 1}.jsonl`);
    await writeFile(older, JSON.stringify((await f.records())[0]) + "\n");
    log.exited("board", { reason: "crashed" }); await log.flush();
    let locked = older;
    const reader = f.start({ readLog(path, encoding) {
        if (path === locked) throw Object.assign(new Error("Private file name"), { code: "EACCES" });
        return readFile(path, encoding);
    } });
    const partial = await reader.latest();
    assert.equal(partial.latest.reason, "crashed");
    assert.equal(partial.incomplete, true);
    assert.doesNotMatch(JSON.stringify(partial), /Private/);
    locked = null;
    const complete = await reader.latest();
    assert.equal(complete.incomplete, false);
    assert.equal(complete.problemRecords.length, 3);
});

test("a flood of repeated and distinct rejections leaves room for an exit and a recovered freeze", async t => {
    const f = await fixture(t), log = f.start();
    const reject = line => log.record({ kind: "main-rejection", process: "main", category: "error", frames: [{ file: "main.mjs", line }] });
    assert.equal(reject(1), true);
    for (let i = 0; i < 160; i++) reject(1);
    log.exited("board", { reason: "crashed" });
    const first = await log.latest();
    assert.equal(first.latest?.reason, "crashed");
    assert.equal(first.recordCount, 2);
    assert.equal(reject(1), false, "Draining the queue must not reset deduplication");
    for (let i = 2; i <= 160; i++) reject(i);
    log.freeze(); f.time.now += 6500; log.resume();
    const next = await log.latest();
    assert.equal(next.latest.durationMs, 6500);
    assert.equal(next.recordCount, 22, "Twenty distinct rejections, one exit and one freeze");
    assert.equal(next.incomplete, true);
});

for (const [count, full] of [[4, true], [4, false], [5, true], [5, false]]) test(`incident reserve with ${count} files, last ${full ? "full" : "partly filled"}`, async t => {
    const f = await fixture(t), log = f.start();
    log.record(fail); await log.flush();
    const first = join(f.directory, `problems-${now}.jsonl`);
    await writeFile(first, (await readFile(first, "utf8")).padEnd(1000000));
    for (let i = 1; i < count; i++) {
        const bytes = !full && i === count - 1 ? 500000 : 1000000;
        await writeFile(join(f.directory, `problems-${now + i}.jsonl`), " ".repeat(bytes));
    }
    const before = await f.files(), next = f.start();
    next.failure("main-rejection", "main", new Error("private"));
    const result = await next.latest();
    assert.deepEqual(await f.files(), before);
    assert.equal(result.latest?.kind, "startup-error");
    const fits = count === 4 && !full;
    assert.equal(result.recordCount, fits ? 2 : 1);
    assert.equal(result.incomplete, !fits);
    if (count === 4 && full) {
        next.record({ ...fail, code: "EIO" });
        assert.equal((await next.latest()).latest.code, "EIO");
        assert.deepEqual(await f.files(), [...before, `problems-${now + 4}.jsonl`]);
    }
    if (!fits) {
        const problem = { kind: "board-error", category: "error" };
        assert.equal(await next.recordBoard(problem), false, "A skipped board write was acknowledged");
        f.time.now = Math.max(f.time.now, Date.now()) + 15 * day;
        next.failure("main-rejection", "main", new Error("private"));
        assert.equal(await next.recordBoard(problem), true);
        assert.equal((await next.latest()).recordCount, 2, "The skipped rejection must be eligible when space returns");
    }
});

test("a failed rejection write suppresses duplicates only until the failure is known", async t => {
    const f = await fixture(t), log = f.start(), event = { kind: "main-rejection", process: "main", category: "error" };
    await writeFile(f.directory, "blocked");
    assert.equal(log.record(event), true);
    assert.equal(log.record(event), false);
    await log.flush();
    await rm(f.directory);
    assert.equal(log.record(event), true, "A later rejection must retry after a failed write");
    assert.equal((await log.latest()).recordCount, 1);
    assert.equal(log.record(event), false);
});

test("queued board errors leave room for a startup failure", async t => {
    const f = await fixture(t), log = f.start();
    for (let i = 0; i < 128; i++) log.record({ kind: "board-error", process: "board" });
    assert.equal(log.record(fail), true);
    const result = await log.latest();
    assert.equal(result.latest.kind, "startup-error");
    assert.equal(result.incomplete, true);
});

test("a failed write is visible and bounded without blocking subsequent monitoring", async t => {
    const f = await fixture(t), log = f.start();
    await writeFile(f.directory, "not a folder");
    log.record(fail); await log.flush();
    await assert.rejects(log.latest());
    const other = f.start();
    other.setRecording(false);
    other.freeze(); other.failure("app-error", "main", new Error("private"));
    assert.equal(other.pending, false);
});

test("retry after a temporary read failure distinguishes an empty log from lost records", async t => {
    const f = await fixture(t), log = f.start();
    await writeFile(f.directory, "temporarily unavailable");
    await assert.rejects(log.latest(), /not a directory/);
    await rm(f.directory);
    assert.deepEqual(await log.latest(), { latest: null, recordCount: 0, incomplete: false });
});

test("recording defaults never override a refusal to write inside the monitored profile", async t => {
    const home = await nativeFixture(t), previous = process.env.COPILOT_HOME;
    process.env.COPILOT_HOME = home;
    try {
        await assert.rejects(savedRecordingChoices(join(home, "profile", "board")), /outside Copilot data folders/);
        assert.deepEqual(await readdir(home), []);
    } finally {
        if (previous === undefined) delete process.env.COPILOT_HOME; else process.env.COPILOT_HOME = previous;
    }
});

test("log and dump destinations must stay separate from both Copilot homes through junctions", async t => {
    const root = await nativeFixture(t), home = join(root, "configured"), standard = join(root, ".copilot");
    const profile = join(root, "profile"), logs = join(profile, "logs"), dumps = join(profile, "problem-dumps");
    for (const [key, value] of Object.entries({ HOME: root, USERPROFILE: root, COPILOT_HOME: home })) {
        const previous = process.env[key];
        process.env[key] = value;
        t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
    }
    await mkdir(profile);
    await assert.rejects(separateStorageFolders("relative"), /local absolute paths/);
    for (const target of [home, standard]) {
        await mkdir(target);
        const alias = join(root, `alias-${target === home ? "configured" : "default"}`);
        await symlink(target, alias, "junction");
        await assert.rejects(separateStorageFolders(join(alias, "problems"), dumps), /outside Copilot/);
        await assert.rejects(separateStorageFolders(logs, alias), /outside Copilot/);
        assert.deepEqual(await readdir(target), []);
    }
    const other = join(root, "other");
    await symlink(profile, other, "junction");
    await assert.rejects(separateStorageFolders(logs, other), /unlinked folder/);
    process.env.COPILOT_HOME = join(dumps, "reports");
    await assert.rejects(separateStorageFolders(logs, dumps), /outside Copilot/);
    assert.deepEqual(await readdir(profile), []);
});

test("a protected dump folder stops startup even when the board folder is safe", { timeout: 5000 }, async t => {
    const profile = await nativeFixture(t), home = join(profile, "problem-dumps");
    const previous = process.env.COPILOT_HOME, quit = Promise.withResolvers(), errors = [];
    process.env.COPILOT_HOME = home;
    await mkdir(home);
    await writeFile(join(home, "keep.dmp"), "fixture");
    const noop = () => {}, app = Object.assign(new EventEmitter(), { setName: noop, setAppUserModelId: noop, setPath: noop,
        getPath: () => profile, getVersion: () => "0.1.7", requestSingleInstanceLock: () => true, whenReady: async () => {}, quit: quit.resolve });
    globalThis.protectedFixture = { app, dialog: { showErrorBox: (_, message) => errors.push(message) } };
    const names = "app,BrowserWindow,clipboard,crashReporter,dialog,Menu,nativeImage,nativeTheme,net,Notification,powerMonitor,screen,session,shell,Tray,WebContentsView";
    const hooks = registerHooks({ resolve(specifier, ctx, next) {
        if (specifier !== "electron") return next(specifier, ctx);
        return { shortCircuit: true, url: `data:text/javascript,export const {${names}}=globalThis.protectedFixture` };
    } });
    const outputs = [process.stdout, process.stderr], before = outputs.map(stream => stream.listeners("error"));
    t.after(() => {
        hooks.deregister(); delete globalThis.protectedFixture;
        if (previous === undefined) delete process.env.COPILOT_HOME; else process.env.COPILOT_HOME = previous;
        for (const [i, stream] of outputs.entries())
            for (const fn of stream.listeners("error")) if (!before[i].includes(fn)) stream.off("error", fn);
    });
    await import("./main.mjs");
    await quit.promise;
    assert.deepEqual(await readdir(profile), ["problem-dumps"], "Startup did not stop before writing");
    assert.equal(await readFile(join(home, "keep.dmp"), "utf8"), "fixture");
    assert.match(errors[0], /outside Copilot data folders/);
});

test("the two choices survive independently and the native reporter never gets an upload destination", async t => {
    const f = await fixture(t), dataDir = join(f.root, "board");
    await mkdir(dataDir);
    const { settingsPath } = await settingsFile({ dataDir, home: process.env.COPILOT_HOME, desktopDb: process.env.CONTROL_TOWER_DESKTOP_DB });
    assert.deepEqual(await savedRecordingChoices(dataDir), { recordProblems: true, keepCrashDumps: false, recordPerformance: true });
    const chosen = updatePreferences(preferences, { recordProblems: false, keepCrashDumps: true, recordPerformance: false });
    await writeFile(settingsPath, JSON.stringify({ preferences: chosen }));
    assert.deepEqual(await savedRecordingChoices(dataDir), { recordProblems: false, keepCrashDumps: true, recordPerformance: false });
    for (const key of ["keepCrashDumps", "recordProblems"]) assert.throws(() => updatePreferences(chosen, { [key]: "yes" }));
    for (const invalid of ['{"preferences":{"keepCrashDumps":true}', '{"preferences":{"keepCrashDumps":"true","recordProblems":1}}']) {
        await writeFile(settingsPath, invalid);
        assert.deepEqual(await savedRecordingChoices(dataDir), { recordProblems: true, keepCrashDumps: false, recordPerformance: true });
    }
    const dir = join(f.root, "dumps"), calls = [];
    await startDumps({ setPath: (...args) => calls.push(args) }, { start: options => calls.push(options) }, dir);
    assert.deepEqual(calls, [["crashDumps", dir], { uploadToServer: false }]);
    assert.ok((await stat(dir)).isDirectory());
});

test("native dumps are pruned separately across crash storage folders; Windows helper follows the executable", async t => {
    const { root } = await fixture(t);
    const dir = join(root, "reports");
    await mkdir(dir);
    for (let i = 0; i < 7; i++) {
        const file = join(i === 0 ? root : dir, `example-${i}.dmp`);
        await writeFile(file, "fictional memory");
        const date = new Date(now - (i === 6 ? 15 : i) * day);
        await utimes(file, date, date);
    }
    await writeFile(join(dir, "metadata"), "keep");
    await pruneDumps(root, now);
    assert.deepEqual((await readdir(dir)).sort(), ["example-1.dmp", "example-2.dmp", "example-3.dmp", "example-4.dmp", "metadata"]);
    await nameCrashHelper(root, "Control Tower");
    await writeFile(join(root, "electron_wer.dll"), "fixture");
    await nameCrashHelper(root, "Control Tower");
    assert.equal(await readFile(join(root, "Control Tower_wer.dll"), "utf8"), "fixture");
});

test("every local record field and event is listed in the diagnostic contract", async t => {
    const doc = await readFile(new URL("../docs/diagnostics.md", import.meta.url), "utf8");
    for (const key of Object.values(problemContract).flat()) assert.ok(doc.includes(`\`${key}\``), `Undocumented ${key}`);
    const f = await fixture(t), log = f.start();
    log.record({ ...fail, category: "error", frames: [{ file: "main.mjs", line: 12 }] });
    log.freeze(); f.time.now++; log.resume();
    log.exited("graphics", { reason: "oom", exitCode: 1 });
    await log.flush();
    function checkFields(record) {
        if (Array.isArray(record)) return record.forEach(checkFields);
        if (!record || typeof record !== "object") return;
        for (const [key, value] of Object.entries(record)) {
            assert.ok(doc.includes(`\`${key}\``), `Undocumented saved field ${key}`);
            checkFields(value);
        }
    }
    checkFields(await f.records());
});
