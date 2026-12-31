import assert from "node:assert/strict";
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
        version: "0.1.7", arch: "x64", readKind: async () => options.portable ? "portable" : "installed",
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
        elapse(ms) { time += ms; if (scheduled && scheduled.at <= time) scheduled.run(); } };
}

test("startup checks quietly after a delay, remembers attempts, and waits a day before checking again", async t => {
    const app = fixture(t);
    await app.api.start();
    app.elapse(2999); assert.equal(app.reads, 0);
    app.elapse(1); await app.waitFor("available"); assert.equal(app.reads, 1);
    app.elapse(day - 1); await tick(); assert.equal(app.reads, 1);
    app.elapse(1); await app.waitFor("available"); assert.equal(app.reads, 2);
    assert.equal(app.writes[1] - app.writes[0], day);
    assert.deepEqual(app.starts, []);
});

test("a recent persisted attempt delays startup but never blocks an explicit check", async t => {
    const app = fixture(t, { since: day - 5000 });
    await app.api.start();
    app.elapse(4000); assert.equal(app.reads, 0);
    await app.api.request("check"); await app.waitFor("available");
    app.elapse(1000); assert.equal(app.reads, 1);
    await app.api.request("notes", "0.1.8");
    assert.deepEqual(app.notes, [`${page}/tag/v0.1.8`]);
    await assert.rejects(app.api.request("notes", "0.1.9"), /offer changed/);
    await assert.rejects(app.api.request("download", "0.1.9"), /offer changed/);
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
    await assert.rejects(app.api.request("download", "0.1.8"), /not available/);
    await app.api.request("notes", "0.1.8");
    assert.equal(app.notes.length, 1);
    assert.equal(app.starts.length, 0);
});

test("cancel stops a portable download before saving; a retry may save one ZIP only", async t => {
    const app = fixture(t, { portable: true, install: async work => {
        if (app.starts.length === 1) return new Promise((resolve, reject) => {
            work.signal.addEventListener("abort", () => reject(work.signal.reason), { once: true });
        });
        work.verifying(); work.commit();
        return { filename: "Personal file name.zip" };
    } });
    await app.api.request("check"); await app.waitFor("available");
    await app.api.request("download", "0.1.8");
    await assert.rejects(app.api.request("download", "0.1.8"), /not available/);
    await app.api.request("cancel"); await app.waitFor("available");
    assert.equal(app.starts[0].signal.aborted, true);
    await app.api.request("download", "0.1.8");
    const saved = await app.waitFor("opened");
    assert.equal(saved.kind, "portable"); assert.equal(saved.filename, "Personal file name.zip");
    await assert.rejects(app.api.request("download", "0.1.8"), /not available/);
    assert.equal(app.starts.length, 2);
});

test("a cancelled Save leaves the offer available; failure reasons remain distinct", async t => {
    const app = fixture(t, { install: async () => {
        const codes = [null, "UPDATE_VERIFY", "UPDATE_SETUP", "UPDATE_DOWNLOAD"];
        const code = codes[app.starts.length - 1];
        if (code) throw Object.assign(new Error("not shown"), { code });
        return null;
    } });
    await app.api.request("check"); await app.waitFor("available");
    for (const state of ["available", "verify-failed", "open-failed", "download-failed"]) {
        await app.api.request("download", "0.1.8");
        await app.waitFor(state);
    }
    await assert.rejects(app.api.request("unexpected"), /Unknown/);
    app.api.close();
    await assert.rejects(app.api.request("status"), /closing/);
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
