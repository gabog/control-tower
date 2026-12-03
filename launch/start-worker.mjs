import { SHARE_ENV, Worker } from "node:worker_threads";

/**
 * Starts the session reader, worker.mjs, in its own thread.
 * The thread shares the process environment, because a thread's own copy matches variable names case-sensitively, even on
 * Windows: SystemRoot and Path would be missing when the app was started with SYSTEMROOT and PATH.
 */
export function startWorker(workerData, script = new URL("./worker.mjs", import.meta.url)) {
    return new Worker(script, { env: SHARE_ENV, workerData });
}
