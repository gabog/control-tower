import { spawnSync } from "node:child_process";
import { globSync } from "node:fs";
import { join } from "node:path";

// Give real process starts and file notifications the machine to themselves.
const serial = new Set([
    join("launch", "prereleases.test.mjs"), join("launch", "start-worker.test.mjs"),
    join("launch", "version.test.mjs"), join("launch", "windows-updates.test.mjs"), join("launch", "worker.test.mjs"),
    join("open-session", "repository.test.mjs"), join("watch-sessions", "index.test.mjs")
]);
const files = globSync(["watch-sessions/**/*.test.mjs", "open-session/**/*.test.mjs", "launch/**/*.test.mjs", "board/**/*.test.mjs"]);
const parallel = [], isolated = [];
for (const file of files) (serial.has(file) ? isolated : parallel).push(file);

for (const group of [parallel, isolated]) {
    if (!group.length) throw new Error("Expected both parallel and serial test files");
    const options = group === isolated ? ["--test-concurrency=1"] : [];
    const result = spawnSync(process.execPath, ["--test", ...options, ...process.argv.slice(2), ...group], { stdio: "inherit" });
    if (result.error) throw result.error;
    if (result.status !== 0) process.exitCode = result.status ?? 1;
}
