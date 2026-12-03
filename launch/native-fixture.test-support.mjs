import { randomUUID } from "node:crypto";
import { mkdir, rm, rmdir } from "node:fs/promises";
import { join } from "node:path";

export async function nativeFixture(t) {
    const work = process.env.CONTROL_TOWER_USER_DATA || join(import.meta.dirname, ".test-work");
    const root = join(work, randomUUID());
    await mkdir(root, { recursive: true });
    t.after(async () => {
        await rm(root, { recursive: true, force: true });
        if (!process.env.CONTROL_TOWER_USER_DATA) await rmdir(work).catch(e => { if (!["EEXIST", "ENOTEMPTY", "ENOENT"].includes(e.code)) throw e; });
    });
    return root;
}
