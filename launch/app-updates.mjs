import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { regular, separateStorageFolders } from "../watch-sessions/settings.mjs";
import { readUpdateReleases, selectUpdate } from "./update-releases.mjs";

const day = 86400000;
const startupDelay = 3000;
const retryTransfer = new Set(["available", "download-failed", "save-failed", "verify-failed", "open-failed"]);

/** Keeps the last attempted update check separate from board preferences in the local app profile. */
export function updateCheckStore(folder) {
    let prepared;
    async function prepare() {
        const [directory] = await separateStorageFolders(folder);
        await mkdir(directory, { recursive: true });
        return directory;
    }
    const directory = () => prepared ??= prepare().catch(error => {
        prepared = undefined;
        throw Object.assign(new Error("Could not prepare app update storage.", { cause: error }), { code: "UPDATE_STAGING" });
    });
    return {
        directory,
        async read() {
            const file = join(await directory(), "last-check.json");
            if (!await regular(file)) return 0;
            const time = JSON.parse(await readFile(file, "utf8"));
            if (!Number.isSafeInteger(time) || time <= 0) throw new Error("Invalid app update check time.");
            return time;
        },
        async write(time) {
            const file = join(await directory(), "last-check.json"), temp = `${file}.${randomUUID()}.tmp`;
            try { await writeFile(temp, JSON.stringify(time), { flag: "wx" }); await rename(temp, file); }
            finally { await rm(temp, { force: true }); }
        },
    };
}

/** Schedules metadata-only checks and accepts explicit, version-bound actions for the current offer. */
export function createAppUpdates({ version, arch, updateChannel, readKind, store, installOrSave, openNotes, notify = () => {},
    readReleases = readUpdateReleases, now = Date.now, later = (fn, delay) => setTimeout(fn, delay).unref(),
    clear = clearTimeout, warn = console.warn }) {
    let kind, offer, state = "idle", checkedAt = null, filename, rateLimited = false, protectionFailed = false, revision = 0, backgroundCheck = false;
    let lastAttempt = 0, initialization, timer, check, transfer, suspended = false, closed = false;
    const status = () => ({ supported: true, state, kind, checkedAt, filename, rateLimited, protectionFailed, revision, backgroundCheck,
        transferRevision: transfer?.revision,
        offer: offer ? { version: offer.version, preview: offer.preview } : null });
    function show(next) {
        if (closed) return;
        state = next; revision++; notify();
    }
    function schedule(delay = 0) {
        clear(timer);
        if (closed || suspended || check || transfer) return;
        const elapsed = now() - lastAttempt;
        const wait = lastAttempt && elapsed >= 0 ? Math.max(day - elapsed, 0) : 0;
        timer = later(() => beginCheck(true), Math.max(delay, wait));
    }
    function start() {
        return initialization ??= Promise.all([
            Promise.resolve().then(readKind).catch(() => { warn("Control Tower could not identify this installation; only ZIP updates are available."); return "portable"; }),
            store.read().catch(() => { warn("Control Tower could not read its last app update check."); return 0; }),
        ]).then(([copy, time]) => { kind = copy; lastAttempt = time; schedule(startupDelay); });
    }
    function beginCheck(background = false) {
        if (closed || (background && suspended) || check || transfer) return;
        clear(timer);
        const abort = new AbortController();
        check = abort;
        backgroundCheck = background;
        offer = undefined; filename = undefined; rateLimited = false;
        show("checking");
        void (async () => {
            try {
                await start();
                abort.signal.throwIfAborted();
                lastAttempt = now();
                await store.write(lastAttempt).catch(() => warn("Control Tower could not remember this app update check."));
                abort.signal.throwIfAborted();
                const releases = await readReleases(abort.signal);
                abort.signal.throwIfAborted();
                offer = selectUpdate(releases, { version, arch, kind, updateChannel });
                checkedAt = now();
                show(!offer ? "current" : offer.digest ? "available" : "unverified");
            } catch (error) {
                if (!abort.signal.aborted) { rateLimited = error.code === "UPDATE_RATE_LIMIT"; show("check-failed"); }
            } finally { check = null; schedule(); }
        })();
    }
    function beginTransfer(requestedRevision) {
        if (closed || check || transfer || requestedRevision !== revision || !offer?.digest || !retryTransfer.has(state))
            throw new Error("This download is not available. Check for updates again.");
        const abort = new AbortController(), work = { abort, committed: false, revision: requestedRevision };
        transfer = work;
        clear(timer);
        backgroundCheck = false;
        protectionFailed = false;
        show("downloading");
        void (async () => {
            try {
                const saved = await installOrSave({ kind, offer, signal: abort.signal, verifying: () => show("verifying"), commit: () => {
                    abort.signal.throwIfAborted();
                    work.committed = true;
                    show(kind === "portable" ? "saving" : "opening");
                } });
                filename = saved.filename;
                show("opened");
            } catch (error) {
                protectionFailed = error.code === "UPDATE_PROTECTION";
                const saveFailed = error.code === "UPDATE_SAVE" || (kind === "installed" && error.code === "UPDATE_STAGING");
                show(abort.signal.aborted && !work.committed ? "available" : protectionFailed || error.code === "UPDATE_VERIFY" ? "verify-failed" :
                    error.code === "UPDATE_SETUP" ? "open-failed" : saveFailed ? "save-failed" : "download-failed");
            } finally { transfer = null; schedule(); }
        })();
    }
    function cancel(requestedRevision) {
        if (transfer) {
            if (!transfer.committed && (requestedRevision === undefined || transfer.revision === requestedRevision)) transfer.abort.abort();
        } else if ((requestedRevision === undefined || requestedRevision === revision) && offer?.digest && retryTransfer.has(state)) {
            // Cancel may arrive before the corresponding start request.
            show(state);
        }
    }
    return {
        start,
        suspend() { suspended = true; clear(timer); },
        resume() { suspended = false; if (initialization && kind) schedule(startupDelay); },
        cancel,
        close() { closed = true; clear(timer); check?.abort(); cancel(); },
        async request(action, { version: offeredVersion, revision: requestedRevision } = {}) {
            if (closed) throw new Error("Control Tower is closing.");
            switch (action) {
                case "status": break;
                case "check": beginCheck(); break;
                case "cancel": cancel(requestedRevision); break;
                case "download":
                case "notes":
                    if (!offer || offeredVersion !== offer.version) throw new Error("The update offer changed. Check for updates again.");
                    if (action === "download") beginTransfer(requestedRevision);
                    else await openNotes(offer.notes);
                    break;
                default: throw new Error("Unknown update action.");
            }
            return status();
        },
    };
}
