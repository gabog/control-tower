import { existsSync, promises } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

const held = new Set(["EACCES", "EBUSY", "EPERM"]);

/** Runs step while renames that Windows refuses because a file is still open retry for up to a minute. */
export async function withRenameRetries(step) {
    // The virus scanner opens each new Electron file to check it, and Windows refuses to rename a folder while
    // a file inside it is open. The packager renames through fs.promises, which never retries, unlike the
    // callback rename that graceful-fs patches, so wait here the way graceful-fs does.
    if (process.platform !== "win32") return step();
    const rename = promises.rename;
    promises.rename = async (from, to) => {
        const start = Date.now();
        for (let tries = 1; ; tries++) {
            try { return await rename(from, to); }
            catch (error) {
                // An existing destination never becomes renamable, so only a file held open is worth waiting for.
                if (!held.has(error.code) || existsSync(to) || Date.now() - start >= 60_000) throw error;
                if (tries === 1) console.warn(`Waiting for Windows to release ${from} (${error.code})`);
            }
            await delay(200);
        }
    };
    try { return await step(); } finally { promises.rename = rename; }
}
