import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readdir, rm, rmdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createStandaloneMonitor } from "./index.mjs";
import { readSavedTheme, settingsFile } from "./settings.mjs";

test("the saved theme is read without creating anything, and any problem gives the dark theme", async t => {
    const work = join(process.env.CONTROL_TOWER_TEST_SCRATCH || import.meta.dirname, ".test-work"), root = join(work, randomUUID());
    const home = join(root, "home"), options = { home, dataDir: join(root, "settings"), desktopDb: null };
    await mkdir(home, { recursive: true });
    t.after(async () => {
        await rm(root, { force: true, recursive: true });
        await rmdir(work).catch(e => { if (!["ENOTEMPTY", "ENOENT", "EEXIST"].includes(e.code)) throw e; });
    });
    assert.equal(await readSavedTheme(options), "dark");
    assert.deepEqual(await readdir(root), ["home"]);
    const m = await createStandaloneMonitor(options);
    await m.setTheme("breeze"); await m.stop();
    assert.equal(await readSavedTheme(options), "breeze");
    const { settingsPath } = await settingsFile(options);
    await writeFile(settingsPath, "{\"theme\":\"neon\"}");
    assert.equal(await readSavedTheme(options), "dark");
    await writeFile(settingsPath, "{not json");
    assert.equal(await readSavedTheme(options), "dark");
    await rm(settingsPath); await mkdir(settingsPath);
    assert.equal(await readSavedTheme(options), "dark");
    assert.equal(await readSavedTheme({ ...options, dataDir: join(home, "settings") }), "dark");
    assert.deepEqual(await readdir(home), []);
});
