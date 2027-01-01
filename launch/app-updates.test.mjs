import assert from "node:assert/strict";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setImmediate as tick } from "node:timers/promises";
import test from "node:test";
import { createAppUpdates, updateCheckStore } from "./app-updates.mjs";
import { nativeFixture } from "./native-fixture.test-support.mjs";

const day = 86400000;
const page = "https://github.com/gabog/control-tower/releases";
function release({ portable = false, digest = `sha256:${"a".repeat(64)}` } = {}) {
    const name = `Control-Tower-0.1.8-Windows-x64${portable ? ".zip" : "-Setup.exe"}`;
    return { tag_name: "v0.1.8", draft: false, prerelease: true, published_at: "2026-01-01T15:00:00Z",
        body: "<!-- control-tower:merge-build:v1 -->", assets: [{ name, state: "uploaded", size: 5, digest, browser_download_url: `${page}/download/v0.1.8/${name}` }] };
}
function fixture(t, options = {}) {
    let time = day * 90, scheduled, reads = 0;
    const writes = [], starts = [], notes = [];
    const api = createAppUpdates({
        version: "0.1.7", arch: "x64", updateChannel: "main", readKind: async () => options.portable ? "portable" : "installed",
        store: { read: async () => options.since == null ? 0 : time - options.since, write: async value => writes.push(value) },
        openNotes: async url => notes.push(url),
        async installOrSave(work) { starts.push(work); return options.install ? options.install(work) : {}; },
        async readReleases(signal) { reads++; return options.read ? options.read(signal) : [release(options)]; },
        now: () => time, later: (run, delay) => scheduled = { run, at: time + delay },
        clear: token => { if (token === scheduled) scheduled = null; },
        warn: () => {},
    });
    t.after(() => api.close());
    const status = () => api.request("status");
    async function waitFor(state) {
        for (let turn = 0; turn < 30; turn++) {
            const info = await status();
            if (info.state === state) return info;
            await tick();
        }
        assert.fail(`Expected ${state}; last state was ${(await status()).state}.`);
    }
    return { api, status, waitFor, writes, starts, notes, get reads() { return reads; },
        async download() { const { offer, revision } = await status(); return api.request("download", { version: offer.version, revision }); },
        elapse(ms) { time += ms; if (scheduled && scheduled.at <= time) scheduled.run(); } };
}

test("startup checks quietly after a delay, remembers attempts, and waits a day before checking again", async t => {
    const app = fixture(t);
    await app.api.start();
    app.elapse(2999); assert.equal(app.reads, 0);
    app.elapse(1); assert.equal((await app.waitFor("available")).backgroundCheck, true); assert.equal(app.reads, 1);
    app.elapse(day - 1); await tick(); assert.equal(app.reads, 1);
    app.elapse(1); await app.waitFor("available"); assert.equal(app.reads, 2);
    assert.equal(app.writes[1] - app.writes[0], day);
    assert.deepEqual(app.starts, []);
});

test("after an overdue wake the quiet check waits for reconnect, but Check for updates still runs immediately", async t => {
    const app = fixture(t, { since: 5000 });
    await app.api.start();
    app.api.suspend();
    app.elapse(day);
    await tick();
    assert.equal(app.reads, 0);
    app.api.resume();
    app.elapse(2999); await tick();
    assert.equal(app.reads, 0);
    app.elapse(1);
    assert.equal((await app.waitFor("available")).backgroundCheck, true);
    app.api.suspend();
    app.elapse(day);
    app.api.resume();
    await app.api.request("check");
    assert.equal((await app.waitFor("available")).backgroundCheck, false);
    assert.equal(app.reads, 2);
});

test("a recent persisted attempt delays startup but never blocks an explicit check", async t => {
    const app = fixture(t, { since: day - 5000 });
    await app.api.start();
    app.elapse(4000); assert.equal(app.reads, 0);
    await app.api.request("check"); await app.waitFor("available");
    app.elapse(1000); assert.equal(app.reads, 1);
    await app.api.request("notes", { version: "0.1.8" });
    assert.deepEqual(app.notes, [`${page}/tag/v0.1.8`]);
    await assert.rejects(app.api.request("notes", { version: "0.1.9" }), /offer changed/);
    await assert.rejects(app.api.request("download", { version: "0.1.9", revision: (await app.status()).revision }), /offer changed/);
});

test("a failed check records its attempt, and retry combines with an ongoing check", async t => {
    const pending = Promise.withResolvers();
    let round = 0;
    const app = fixture(t, { read: () => ++round === 1 ? Promise.reject(Object.assign(new Error(), { code: "UPDATE_RATE_LIMIT" })) : pending.promise });
    await app.api.request("check");
    assert.equal((await app.waitFor("check-failed")).rateLimited, true);
    assert.equal(app.writes.length, 1);
    await app.api.request("check");
    await app.api.request("check");
    assert.equal(app.writes.length, 2);
    pending.resolve([]);
    assert.equal((await app.waitFor("current")).rateLimited, false);
    assert.equal(app.reads, 2);
});

test("an unverified offer still opens its notes but cannot start a download", async t => {
    const app = fixture(t, { digest: null });
    await app.api.request("check");
    const info = await app.waitFor("unverified");
    assert.deepEqual(info.offer, { version: "0.1.8", preview: true });
    assert.equal(JSON.stringify(info).includes("https:"), false);
    await assert.rejects(app.download(), /not available/);
    await app.api.request("notes", { version: "0.1.8" });
    assert.equal(app.notes.length, 1);
    assert.equal(app.starts.length, 0);
});

test("cancel stops the requested transfer before saving, even if it arrives before the download", async t => {
    const saving = Promise.withResolvers();
    const app = fixture(t, { portable: true, install: async work => {
        if (app.starts.length === 1) return new Promise((resolve, reject) => {
            work.signal.addEventListener("abort", () => reject(work.signal.reason), { once: true });
        });
        work.verifying(); work.commit();
        await saving.promise;
        return { filename: "Personal file name.zip" };
    } });
    await app.api.request("check");
    const original = await app.waitFor("available");
    await app.api.request("cancel", { revision: original.revision });
    await assert.rejects(app.api.request("download", { version: "0.1.8", revision: original.revision }), /not available/);
    assert.equal(app.starts.length, 0);
    const first = await app.download();
    await assert.rejects(app.download(), /not available/);
    await app.api.request("cancel", { revision: original.revision });
    assert.equal(app.starts[0].signal.aborted, false, "A delayed cancellation must not stop another download.");
    await app.api.request("cancel", { revision: first.transferRevision });
    await app.waitFor("available");
    assert.equal(app.starts[0].signal.aborted, true);
    await app.download();
    const committing = await app.waitFor("saving");
    await app.api.request("cancel", { revision: committing.transferRevision });
    assert.equal(app.starts[1].signal.aborted, false, "The final ZIP save has already committed.");
    saving.resolve();
    const saved = await app.waitFor("opened");
    assert.equal(saved.kind, "portable"); assert.equal(saved.filename, "Personal file name.zip");
    await assert.rejects(app.download(), /not available/);
    assert.equal(app.starts.length, 2);
});

test("a cancelled update leaves the offer available; failure reasons remain distinct", async t => {
    const app = fixture(t, { install: async work => {
        const codes = [null, "UPDATE_VERIFY", "UPDATE_SETUP", "UPDATE_DOWNLOAD", "UPDATE_SAVE"];
        const code = codes[app.starts.length - 1];
        if (code) throw Object.assign(new Error("not shown"), { code });
        app.api.cancel();
        work.signal.throwIfAborted();
    } });
    await app.api.request("check"); await app.waitFor("available");
    for (const state of ["available", "verify-failed", "open-failed", "download-failed", "save-failed"]) {
        await app.download();
        await app.waitFor(state);
    }
    await assert.rejects(app.api.request("unexpected"), /Unknown/);
    app.api.close();
    await assert.rejects(app.api.request("status"), /closing/);
});

for (const [kind, expected] of [["installed", "save-failed"], ["portable", "download-failed"]]) test(`a staging folder failure on the ${kind} copy keeps the current offer available to retry`, async t => {
    const app = fixture(t, { portable: kind === "portable", install: async work => {
        if (app.starts.length === 1) throw Object.assign(new Error("Cannot open the update folder"), { code: "UPDATE_STAGING" });
        work.commit();
        return kind === "portable" ? { filename: "Control-Tower-0.1.8-Windows-x64.zip" } : {};
    } });
    await app.api.request("check");
    const available = await app.waitFor("available");
    await app.download();
    assert.deepEqual((await app.waitFor(expected)).offer, available.offer);
    await app.download();
    await app.waitFor("opened");
    assert.equal(app.reads, 1, "A local save failure must not require another check.");
});

test("closing the Windows window invalidates a Download request that has not reached main yet", async t => {
    const app = fixture(t);
    await app.api.request("check");
    const { offer, revision } = await app.waitFor("available");
    app.api.cancel();
    await assert.rejects(app.api.request("download", { version: offer.version, revision }), /not available/);
    assert.equal(app.starts.length, 0);
    await app.download();
    await app.waitFor("opened");
    assert.equal(app.starts.length, 1);
});

test("the installed transfer shows the Windows handoff and does not accept a later cancel", async t => {
    const handoff = Promise.withResolvers();
    const app = fixture(t, { install: async work => {
        work.verifying();
        work.commit();
        return handoff.promise;
    } });
    await app.api.request("check");
    await app.waitFor("available");
    await app.download();
    const opening = await app.waitFor("opening");
    await app.api.request("cancel", { revision: opening.transferRevision });
    assert.equal(app.starts[0].signal.aborted, false);
    handoff.resolve({});
    await app.waitFor("opened");
});

test("the last attempt is retained in local storage and an invalid time is rejected", async t => {
    const folder = join(await nativeFixture(t), "updates");
    const original = updateCheckStore(folder);
    assert.equal(await original.read(), 0);
    await original.write(123456);
    assert.equal(await updateCheckStore(folder).read(), 123456);
    await original.write(-1);
    await assert.rejects(original.read(), /Invalid app update check time/);
});

test("failure to prepare update storage is a local save error and does not prevent a later attempt", async t => {
    const folder = join(await nativeFixture(t), "updates"), store = updateCheckStore(folder);
    await writeFile(folder, "A file is in the way.");
    await assert.rejects(store.directory(), { code: "UPDATE_STAGING" });
    await rm(folder);
    await store.write(123456);
    assert.equal(await store.read(), 123456);
});
