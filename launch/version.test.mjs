import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildVersion } from "./version.mjs";

const scratch = process.env.CONTROL_TOWER_TEST_SCRATCH || fileURLToPath(new URL("../watch-sessions/.test-work/", import.meta.url));
const script = fileURLToPath(new URL("./version.mjs", import.meta.url));
async function fixture(t, version = "0.1.7") {
    await mkdir(scratch, { recursive: true });
    const root = await mkdtemp(join(scratch, "versions-"));
    t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
    const env = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key))),
        GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(root, "empty-config") };
    await writeFile(env.GIT_CONFIG_GLOBAL, "");
    const git = (...args) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com",
        "-c", "commit.gpgsign=false", "-c", "core.hooksPath=" + join(root, "no-hooks"), ...args],
    { cwd: root, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], windowsHide: true }).trim();
    git("init", "-q", "-b", "main");
    const commit = () => { git("add", "package.json"); git("commit", "-q", "--allow-empty", "-m", "Synthetic change"); return git("rev-parse", "HEAD"); };
    const manifest = async (value, extra = {}) => writeFile(join(root, "package.json"), JSON.stringify({ version: value, ...extra }));
    await manifest(version);
    commit();
    return { root, git, commit, manifest, env };
}

test("counts each first-parent commit, not package edits, retries or tags", async t => {
    const { root, commit, manifest, git, env } = await fixture(t);
    assert.equal(await buildVersion(root), "0.1.7");
    const first = commit();
    assert.equal(await buildVersion(root), "0.1.8");
    await manifest("0.1.7", { description: "Not a version change" });
    commit();
    assert.equal(await buildVersion(root), "0.1.9");
    assert.equal(await buildVersion(root), "0.1.9");
    git("tag", "v99.0.0");
    assert.equal(await buildVersion(root, first), "0.1.8");
    assert.equal(execFileSync(process.execPath, [script], { cwd: root, env, encoding: "utf8" }).trim(), "0.1.9");
    assert.equal(execFileSync(process.execPath, [script, first], { cwd: root, env, encoding: "utf8" }).trim(), "0.1.8");
    assert.equal(git("status", "--porcelain", "--untracked-files=no"), "");
});

test("minor and explicitly chosen major reset at the version-changing commit", async t => {
    const { root, commit, manifest } = await fixture(t);
    commit();
    await manifest("0.2.0"); commit();
    assert.equal(await buildVersion(root), "0.2.0");
    commit();
    assert.equal(await buildVersion(root), "0.2.1");
    await manifest("1.0.0"); commit();
    assert.equal(await buildVersion(root), "1.0.0");
    commit();
    assert.equal(await buildVersion(root), "1.0.1");
});

test("a squash merge and a multi-commit side branch each count once on main", async t => {
    const { root, git, commit, manifest } = await fixture(t);
    git("switch", "-q", "-c", "topic");
    await manifest("0.1.7", { description: "One" }); commit();
    await manifest("0.1.7", { description: "Two" }); commit();
    git("switch", "-q", "main");
    git("merge", "--squash", "topic"); commit();
    assert.equal(await buildVersion(root), "0.1.8");
    git("switch", "-q", "-c", "another");
    commit(); commit();
    git("switch", "-q", "main");
    git("merge", "--no-ff", "another", "-m", "Synthetic merge");
    assert.equal(await buildVersion(root), "0.1.9");
});

test("a release line counts its backport without taking the next minor from main", async t => {
    const { root, git, commit, manifest } = await fixture(t);
    commit(); commit();
    git("branch", "release/0.1");
    await manifest("0.2.0"); commit();
    await writeFile(join(root, "fix.txt"), "Synthetic fix\n");
    git("add", "fix.txt");
    const fix = commit();
    assert.equal(await buildVersion(root), "0.2.1");
    git("switch", "-q", "release/0.1");
    git("cherry-pick", "-x", fix);
    assert.equal(await buildVersion(root), "0.1.10");
});

test("refuses shallow history, invalid input and unreadable manifests", async t => {
    const { root, git, commit, manifest } = await fixture(t);
    await assert.rejects(buildVersion(root, "--all"), /full commit SHA/);
    await assert.rejects(buildVersion(root, "0".repeat(40)), /Command failed/);
    for (const invalid of ["01.1.7", "0.1.7-beta", "0.1", "9007199254740992.0.0", null]) {
        await manifest(invalid); commit();
        await assert.rejects(buildVersion(root), /numeric major.minor.patch|too large/);
    }
    await writeFile(join(root, "package.json"), "{bad json"); commit();
    await assert.rejects(buildVersion(root), SyntaxError);
    await writeFile(join(root, ".git", "shallow"), git("rev-parse", "HEAD") + "\n");
    await assert.rejects(buildVersion(root), /complete Git history/);
});
