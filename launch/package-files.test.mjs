import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { packagedFiles } from "./package-files.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
// Files loaded by relative path: imports, worker scripts, the window icon, and the page's styles and scripts.
const loads = {
    ".js": [/\bfrom\s*["'](\.{1,2}\/[^"']+)["']/g],
    ".mjs": [/\bfrom\s*["'](\.{1,2}\/[^"']+)["']/g, /\bimport\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/g,
        /\bnew URL\(\s*["'](\.{1,2}\/[^"']+\.(?:m?js|png))["']\s*,\s*import\.meta\.url\s*\)/g],
    ".html": [/\b(?:src|href)="(?![a-z]+:|#)([^"]+)"/g],
};

test("the package holds every file the app loads and leaves the tests out", async () => {
    // The app starts from the package's main module; the server answers the board's address with view.html.
    const { main } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
    // The packager writes a minimal package.json separately, without the development dependencies.
    const packaged = new Set(["package.json", ...await packagedFiles(root)]), loaded = new Set(), waiting = [main, "board/view.html"];
    while (waiting.length) {
        const file = waiting.pop();
        if (loaded.has(file)) continue;
        loaded.add(file);
        const patterns = loads[posix.extname(file)];
        if (!patterns) continue;
        const text = await readFile(join(root, file), "utf8");
        for (const pattern of patterns)
            for (const [, target] of text.matchAll(pattern)) waiting.push(posix.join(posix.dirname(file), target));
    }
    assert.deepEqual([...loaded].filter(file => !packaged.has(file)), []);
    assert.deepEqual([...packaged].filter(file => file.includes(".test.")), []);
    assert.deepEqual([...packaged].filter(file => /\.(wav|mp3|ogg)$/i.test(file)), []);
});
