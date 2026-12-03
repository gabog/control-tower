import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { appId } from "./installer.mjs";

test("Setup.exe gives its shortcuts the ID the running app gives Windows, so notifications belong to the installed app", async () => {
    const main = await readFile(new URL("./main.mjs", import.meta.url), "utf8");
    assert.equal(main.match(/setAppUserModelId\("([^"]+)"\)/)?.[1], appId);
});
