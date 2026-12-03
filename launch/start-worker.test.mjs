import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { startWorker } from "./start-worker.mjs";

const reader = new URL("../watch-sessions/background.mjs", import.meta.url).href;
// Runs the real process check inside the thread and sends back the parent IDs it found, or its error.
const probe = new URL("data:text/javascript," + encodeURIComponent(`import { parentPort, workerData } from "node:worker_threads";
import { readCommandParents } from ${JSON.stringify(reader)};
readCommandParents([workerData.pid]).then(found => parentPort.postMessage({ found: [...found] }), error => parentPort.postMessage({ error: String(error) }));`));

test("the reader thread finds a running command when the app receives SYSTEMROOT in upper case", { skip: process.platform !== "win32", timeout: 30000 }, async t => {
    // Started from a command prompt or a script, the app can receive SYSTEMROOT where the code reads SystemRoot.
    const name = Object.keys(process.env).find(key => key.toLowerCase() === "systemroot"), value = process.env[name];
    delete process.env[name];
    process.env.SYSTEMROOT = value;
    t.after(() => { delete process.env.SYSTEMROOT; process.env[name] = value; });
    // Looks like a running Copilot command: a PowerShell child of this process whose command line carries the marker.
    const shell = spawn(join(value, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
        ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "$__copilotCommandFinished = $null; Start-Sleep -Seconds 60"], { stdio: "ignore", windowsHide: true });
    t.after(() => shell.kill());
    await once(shell, "spawn");
    const worker = startWorker({ pid: process.pid }, probe);
    t.after(() => worker.terminate());
    const [reply] = await once(worker, "message");
    assert.deepEqual(reply, { found: [process.pid] });
});

test("the process check finds a detached Copilot launcher, which has no finished marker", { skip: process.platform !== "win32", timeout: 30000 }, async t => {
    const root = process.env.SystemRoot ?? process.env.SYSTEMROOT;
    const shell = spawn(join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
        ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", "$__copilotProcess = 'copilot-detached-test'; Start-Sleep -Seconds 60"], { stdio: "ignore", windowsHide: true });
    t.after(() => shell.kill());
    await once(shell, "spawn");
    const worker = startWorker({ pid: process.pid }, probe);
    t.after(() => worker.terminate());
    const [reply] = await once(worker, "message");
    assert.deepEqual(reply, { found: [process.pid] });
});
