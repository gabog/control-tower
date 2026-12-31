import { promises } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { withRenameRetries } from "./rename-retry.mjs";

// The files of each folder that the packaged app loads. Tests, notes and build scripts stay out. The performance collector
// ships as launch/performance.mjs; its saved measurements live in userData/performance and never enter the package.
const folders = [
    ["board", name => /^(?:[a-z][\w-]*\.(?:js|mjs|css|svg|png)|view\.html)$/.test(name)],
    ["watch-sessions", name => /^[a-z][\w-]*\.mjs$/.test(name)],
    ["open-session", name => /^[a-z][\w-]*\.mjs$/.test(name)],
    ["launch", name => ["main.mjs", "server.mjs", "start-worker.mjs", "worker.mjs", "alerts.mjs", "sounds.mjs", "notice-media.mjs", "window-state.mjs", "performance.mjs", "diagnostics.mjs", "troubleshooting.mjs",
        "app-updates.mjs", "update-releases.mjs", "windows-updates.mjs"].includes(name)],
    ["launch/assets", name => name === "control-tower.png"],
];

/** Names Electron's crash helper after the executable, retrying temporary Windows file locks. */
export async function nameCrashHelper(bundle, productName) {
    const files = await readdir(bundle);
    if (files.includes("electron_wer.dll"))
        await withRenameRetries(() => promises.rename(join(bundle, "electron_wer.dll"), join(bundle, `${productName}_wer.dll`)));
}

/** Lists the files under root that go into the packaged app, as folder/name paths. */
export async function packagedFiles(root) {
    const files = [];
    for (const [folder, select] of folders)
        for (const entry of await readdir(join(root, folder), { withFileTypes: true }))
            if (entry.isFile() && select(entry.name)) files.push(`${folder}/${entry.name}`);
    return files;
}
