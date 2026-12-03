import test from "node:test";
import assert from "node:assert/strict";
import { promises } from "node:fs";
import { fileURLToPath } from "node:url";
import { withRenameRetries } from "./rename-retry.mjs";

const windowsOnly = { skip: process.platform !== "win32" && "renames retry only on Windows" };
const missing = fileURLToPath(new URL("./no-such-folder/", import.meta.url)), existing = fileURLToPath(new URL("./", import.meta.url));

// Stands in for the real rename, failing with EPERM the given number of times before it succeeds.
function failingRename(failures) {
    const real = promises.rename, calls = [];
    const fake = async (from, to) => {
        calls.push([from, to]);
        if (calls.length <= failures) throw Object.assign(new Error("operation not permitted"), { code: "EPERM" });
    };
    promises.rename = fake;
    return { calls, fake, restore: () => { promises.rename = real; } };
}

test("a rename that Windows blocks for a moment is retried until it succeeds", windowsOnly, async () => {
    const rename = failingRename(2);
    try {
        await withRenameRetries(() => promises.rename("staging", missing));
        assert.equal(rename.calls.length, 3);
        assert.equal(promises.rename, rename.fake);
    } finally { rename.restore(); }
});

test("a rename onto a folder that already exists fails at once", windowsOnly, async () => {
    const rename = failingRename(Infinity);
    try {
        await assert.rejects(withRenameRetries(() => promises.rename("staging", existing)), { code: "EPERM" });
        assert.equal(rename.calls.length, 1);
    } finally { rename.restore(); }
});
