import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { promisify } from "node:util";
import { publishPrerelease } from "./prereleases.mjs";
// Unchanged publisher from 74fb5be02417380c70342e3a77b924ac8209ba40, before branch-aware cleanup.
import { publishPrerelease as publishLegacyPrerelease } from "../test/fixtures/prereleases-v1.mjs";

const execute = promisify(execFile);
const sha = "a".repeat(40);
const otherSha = "b".repeat(40);
const marker = "<!-- control-tower:merge-build:v1 -->";
const branchMarker = "<!-- control-tower:merge-build:v2 -->";
const mainMarker = `${marker}\n${branchMarker}`;
const repo = "sample/control-tower";
const root = `repos/${repo}/`;

function names(version) {
    return [`Control-Tower-${version}-Windows-x64-Setup.exe`, `Control-Tower-${version}-Windows-x64.zip`];
}

function build(version, overrides = {}) {
    return {
        id: version,
        tag_name: `v${version}`,
        draft: false,
        prerelease: true,
        body: `${marker}\n\nSource commit: \`${sha}\`\n`,
        target_commitish: sha,
        assets: names(version).map(name => ({ name, state: "uploaded", size: 12 })),
        ...overrides
    };
}

function buildFromBranch(version, branch, overrides = {}) {
    return build(version, {
        body: `${branch === "main" ? mainMarker : branchMarker}\n\nSource commit: \`${sha}\`\nSource branch: \`${branch}\`\n`,
        ...overrides
    });
}

function operation(args) {
    return args[0] === "api" && args.includes("POST") ? "create" : args[1];
}

function github(initial = [], options = {}) {
    const releases = structuredClone(initial);
    const tags = new Map(releases.filter(item => !item.draft).map(item => [item.tag_name, { type: "commit", sha }]));
    for (const [name, object] of options.tags ?? []) tags.set(name, object);
    const calls = [];
    const mutations = [];
    let reads = 0;
    const run = async (args, { env }) => {
        assert.equal(env.GH_TOKEN, "synthetic-token");
        calls.push(args);
        const endpoint = args.find(arg => arg.startsWith(root))?.slice(root.length);
        const method = args.includes("--method") ? args[args.indexOf("--method") + 1] : "GET";
        const mutation = args[0] === "release" || method !== "GET";
        if (mutation) mutations.push(args);
        const overridden = await options.before?.({ args, endpoint, method, releases, tags, mutation, reads: ++reads });
        if (overridden !== undefined) return overridden;
        if (args[0] === "api" && args.includes("--paginate")) {
            assert.ok(args.includes("--slurp"));
            const items = endpoint === "releases?per_page=100" ? releases
                : endpoint === "tags?per_page=100" ? [...tags.keys()].map(name => ({ name })) : null;
            assert.ok(items, `Unexpected list ${endpoint}`);
            const pages = [];
            for (let offset = 0; offset < items.length; offset += 2) pages.push(items.slice(offset, offset + 2));
            return JSON.stringify(pages.length ? pages : [[]]);
        }
        if (args[0] === "api" && endpoint.startsWith("git/ref/tags/")) {
            const object = tags.get(endpoint.slice("git/ref/tags/".length));
            if (!object) throw new Error("HTTP 404: tag not found");
            return JSON.stringify({ object });
        }
        if (args[0] === "api" && endpoint.startsWith("git/tags/")) {
            const object = options.annotations?.[endpoint.slice("git/tags/".length)];
            assert.ok(object, `Unexpected annotation ${endpoint}`);
            return JSON.stringify({ object });
        }
        if (args[0] === "api" && endpoint === "releases" && method === "POST") {
            const fields = Object.fromEntries(args.flatMap((arg, index) => {
                if (arg !== "--field" && arg !== "--raw-field") return [];
                const value = args[index + 1];
                const separator = value.indexOf("=");
                return [[value.slice(0, separator), value.slice(separator + 1)]];
            }));
            assert.equal(fields.target_commitish, sha);
            assert.equal(fields.name, `Control Tower ${fields.tag_name.slice(1)}`);
            for (const field of ["draft", "prerelease", "generate_release_notes"]) {
                assert.ok(args.includes(`${field}=true`));
                assert.equal(args[args.indexOf(`${field}=true`) - 1], "--field");
            }
            assert.ok(args.includes("make_latest=false"));
            assert.equal(args[args.indexOf("make_latest=false") - 1], "--raw-field");
            assert.equal(releases.find(item => item.tag_name === fields.tag_name), undefined);
            const release = build(fields.tag_name.slice(1), {
                id: 1000 + releases.length, draft: true, assets: [],
                body: fields.body, target_commitish: fields.target_commitish
            });
            releases.push(release);
            return JSON.stringify(release);
        }
        if (args[0] === "api" && endpoint.startsWith("releases/")) {
            const index = releases.findIndex(item => String(item.id) === endpoint.slice("releases/".length));
            assert.notEqual(index, -1, `Missing release ${endpoint}`);
            if (method === "DELETE") {
                releases.splice(index, 1);
                return "";
            }
            return JSON.stringify(releases[index]);
        }
        assert.equal(args[0], "release");
        const tag = args[2];
        const version = tag.slice(1);
        let release = releases.find(item => item.tag_name === tag);
        assert.equal(args[args.indexOf("--repo") + 1], repo);
        if (args[1] === "upload") {
            assert.equal(release.draft, true, "Published assets must never be replaced");
            assert.ok(args.includes("--clobber"));
            const paths = args.filter(arg => arg.endsWith(".exe") || arg.endsWith(".zip"));
            assert.deepEqual(paths.map(path => basename(path)), names(version));
            release.assets = names(version).map(name => ({ name, state: "uploaded", size: 12 }));
        } else {
            assert.equal(args[1], "edit");
            assert.equal(release.draft, true);
            assert.ok(args.includes("--draft=false"));
            assert.ok(args.includes("--prerelease"));
            assert.ok(args.includes("--latest=false"));
            release.draft = false;
            tags.set(tag, { type: "commit", sha: release.target_commitish });
        }
        return "";
    };
    return { run, releases, tags, calls, mutations };
}

async function fixture(t, version = "0.1.10") {
    const scratch = resolve(process.env.CONTROL_TOWER_TEST_SCRATCH ?? "watch-sessions/.test-work");
    await mkdir(scratch, { recursive: true });
    const directory = await mkdtemp(join(scratch, "prereleases-"));
    t.after(() => rm(directory, { recursive: true, force: true }));
    for (const name of names(version)) await writeFile(join(directory, name), "synthetic package");
    const env = {
        GITHUB_REPOSITORY: repo, GITHUB_SHA: sha, VERSION: version,
        GH_TOKEN: "synthetic-token", GITHUB_REF: "refs/heads/main", ARTIFACT_DIR: directory
    };
    return { env, directory, publish: fake => publishPrerelease({ env, run: fake.run }) };
}

test("publishes both exact artifacts as a non-latest pre-release at the full merge SHA", async t => {
    const f = await fixture(t);
    f.env.GITHUB_SHA = sha.toUpperCase();
    const fake = github();
    assert.deepEqual(await f.publish(fake), { tag: "v0.1.10", published: true, deleted: [] });
    assert.deepEqual(fake.mutations.map(operation), ["create", "upload", "edit"]);
    assert.match(fake.releases[0].body, new RegExp(sha));
    assert.ok(fake.releases[0].body.includes(branchMarker));
    assert.ok(fake.releases[0].body.includes(marker));
    const upload = fake.mutations[1];
    for (const name of names("0.1.10")) assert.ok(upload.includes(join(f.directory, name)));
});

test("retains the published build when a stale release list omits it", async t => {
    const f = await fixture(t);
    let publishedStaleReads = 0;
    const fake = github([build("0.1.8"), build("0.1.9")], { before: ({ endpoint, releases }) => {
        if (endpoint === "releases?per_page=100" && releases.some(item =>
            item.tag_name === "v0.1.10")) {
            publishedStaleReads++;
            return JSON.stringify([releases.filter(item => item.tag_name !== "v0.1.10")]);
        }
    } });
    assert.deepEqual(await f.publish(fake), { tag: "v0.1.10", published: true, deleted: ["v0.1.8"] });
    assert.equal(publishedStaleReads, 1, "The retention list must remain stale after publication");
    assert.deepEqual(fake.releases.map(item => item.tag_name).sort(), ["v0.1.10", "v0.1.9"]);
});

test("checks ownership and source of the create response and re-reads the draft by ID", async t => {
    const f = await fixture(t);
    for (const change of [
        { tag_name: "v0.1.11" }, { body: "Manual release" },
        { body: `${mainMarker}\nSource commit: \`${otherSha}\`\nSource branch: \`main\`` },
        { target_commitish: otherSha }, { prerelease: false }
    ]) {
        const fake = github([], { before: ({ args }) => args.includes("POST")
            ? JSON.stringify(buildFromBranch("0.1.10", "main", { id: 1000, draft: true, ...change })) : undefined });
        await assert.rejects(f.publish(fake), /not this automation|different source commit|exact source SHA/);
        assert.equal(fake.mutations.length, 1, "An invalid create response must not trigger upload or cleanup");
    }
    let fail = true;
    const fake = github([], { before: ({ endpoint }) => {
        if (fail && endpoint === "releases/1000") throw new Error("draft read failed");
    } });
    await assert.rejects(f.publish(fake), /draft read failed/);
    assert.equal(fake.mutations.length, 1);
    fail = false;
    assert.deepEqual(await f.publish(fake), { tag: "v0.1.10", published: true, deleted: [] });
    assert.equal(fake.mutations.filter(args => args.includes("POST")).length, 1, "Retry must resume, not recreate");
});

test("publishes the explicitly supplied version without automatically bumping its major", async t => {
    for (const version of ["0.9.99", "1.0.0"]) {
        const f = await fixture(t, version);
        const fake = github();
        assert.deepEqual(await f.publish(fake), { tag: `v${version}`, published: true, deleted: [] });
        assert.equal(fake.releases[0].tag_name, `v${version}`);
        assert.deepEqual(fake.releases[0].assets.map(asset => asset.name), names(version));
        assert.ok(fake.mutations[0].includes(`name=Control Tower ${version}`));
    }
});

test("keeps the highest two main versions, not the latest finish timestamps", async t => {
    const f = await fixture(t, "0.1.9");
    const fake = github([
        build("0.1.10", { published_at: "2026-01-01" }),
        build("0.2.0", { published_at: "2025-01-01" }),
        build("0.1.8", { published_at: "2027-01-01" })
    ]);
    assert.deepEqual(await f.publish(fake), { tag: "v0.1.9", published: true, deleted: ["v0.1.8", "v0.1.9"] });
    assert.deepEqual(fake.releases.map(item => item.tag_name).sort(), ["v0.1.10", "v0.2.0"]);
    assert.ok(fake.tags.has("v0.1.9"), "An older build may prune itself, but never its tag");
    assert.ok(fake.tags.has("v0.1.8"));
});

test("keeps every release-branch pre-release while pruning main to its newest two", async t => {
    const f = await fixture(t);
    const fake = github([
        build("0.1.7"), build("0.1.8"), build("0.1.9"),
        buildFromBranch("1.0.1", "release/1.0"),
        buildFromBranch("1.0.2", "release/1.0")
    ]);

    assert.deepEqual(await f.publish(fake), {
        tag: "v0.1.10", published: true, deleted: ["v0.1.8", "v0.1.7"]
    });
    assert.deepEqual(fake.releases.map(item => item.tag_name).sort(), [
        "v0.1.10", "v0.1.9", "v1.0.1", "v1.0.2"
    ]);
    assert.ok(fake.releases.find(item => item.tag_name === "v0.1.10").body.includes(
        "Source branch: `main`"
    ));
});

test("publishes release-branch provenance without pruning that release line", async t => {
    const f = await fixture(t, "1.0.1");
    f.env.GITHUB_REF = "refs/heads/release/1.0";
    const fake = github([
        build("0.1.7"), build("0.1.8"), build("0.1.9"),
        buildFromBranch("1.0.0", "release/1.0")
    ]);

    assert.deepEqual(await f.publish(fake), {
        tag: "v1.0.1", published: true, deleted: ["v0.1.7"]
    });
    assert.deepEqual(fake.releases.map(item => item.tag_name).sort(), [
        "v0.1.8", "v0.1.9", "v1.0.0", "v1.0.1"
    ]);
    assert.ok(fake.releases.find(item => item.tag_name === "v1.0.1").body.includes(
        "Source branch: `release/1.0`"
    ));
});

test("keeps a maintenance download through its publication, retry and the next main merge", async t => {
    const maintenance = await fixture(t, "1.0.1");
    const main = await fixture(t, "1.1.2");
    maintenance.env.GITHUB_REF = "refs/heads/release/1.0";
    const fake = github([buildFromBranch("1.1.0", "main"), buildFromBranch("1.1.1", "main")]);
    const checkMaintenance = () => {
        const release = fake.releases.find(item => item.tag_name === "v1.0.1");
        assert.ok(release);
        assert.deepEqual(release.assets.map(asset => asset.name), names("1.0.1"));
        assert.ok(release.body.includes(branchMarker));
        assert.ok(!release.body.includes(marker), "Older publishers must not recognize maintenance releases");
    };

    assert.deepEqual(await maintenance.publish(fake), { tag: "v1.0.1", published: true, deleted: [] });
    checkMaintenance();
    assert.deepEqual(await maintenance.publish(fake), { tag: "v1.0.1", published: false, deleted: [] });
    checkMaintenance();
    assert.deepEqual(await main.publish(fake), { tag: "v1.1.2", published: true, deleted: ["v1.1.0"] });
    checkMaintenance();
    assert.ok(fake.tags.has("v1.1.0"));
});

for (const draft of [true, false]) {
    test(`a historical publisher ${draft ? "resumes its draft" : "finishes late"} after new main and maintenance builds`, async t => {
        const old = await fixture(t, "0.1.10");
        const main = await fixture(t, "0.1.12");
        const protectedReleases = [
            build("0.0.1", { prerelease: false }),
            build("0.0.2", { draft: true }),
            build("0.0.3", { body: "Manual pre-release" }),
            build("0.0.4", { assets: [] })
        ];
        const fake = github([
            ...protectedReleases, build("0.1.11"),
            ...(draft ? [build("0.1.10", { draft: true, assets: [] })] : [])
        ]);
        const maintenanceBuilds = [];
        for (const version of ["0.0.5", "0.0.6"]) {
            const maintenance = await fixture(t, version);
            maintenance.env.GITHUB_REF = "refs/heads/release/0.0";
            await maintenance.publish(fake);
            await maintenance.publish(fake);
            maintenanceBuilds.push(structuredClone(fake.releases.find(item => item.tag_name === `v${version}`)));
        }
        assert.deepEqual(await main.publish(fake), { tag: "v0.1.12", published: true, deleted: [] });
        assert.deepEqual(await publishLegacyPrerelease({ env: old.env, run: fake.run }), {
            tag: "v0.1.10", published: true, deleted: ["v0.1.10"]
        });
        assert.deepEqual(fake.releases.filter(item => !protectedReleases.some(saved => saved.id === item.id)
            && !maintenanceBuilds.some(saved => saved.id === item.id)).map(item => item.tag_name).sort(),
        ["v0.1.11", "v0.1.12"]);
        for (const release of [...protectedReleases, ...maintenanceBuilds]) {
            assert.deepEqual(fake.releases.find(item => item.id === release.id), release);
            if (!release.draft) assert.deepEqual(fake.tags.get(release.tag_name), { type: "commit", sha });
        }
        assert.deepEqual(fake.tags.get("v0.1.10"), { type: "commit", sha });
        assert.deepEqual(await main.publish(fake), { tag: "v0.1.12", published: false, deleted: [] });
    });
}

for (const ownership of [branchMarker, mainMarker]) {
    test(`does not prune or count missing or ambiguous branch metadata (${ownership === mainMarker ? "compatible main" : "v2 only"})`, async t => {
        const f = await fixture(t);
        const prefix = `${ownership}\nSource commit: \`${sha}\`\n`;
        const ambiguous = [
            build("2.0.1", { body: prefix }),
            build("2.0.2", { body: `${prefix}Source branch: main` }),
            build("2.0.3", { body: `${prefix}Source branch: \`main\`\nSource branch: \`main\`` }),
            build("0.0.1", { body: prefix }),
            build("0.0.2", { body: `${prefix}Source branch: \`main\`\nSource branch: \`release/0.0\`` }),
            build("0.0.3", { body: `${marker}\nSource commit: \`${sha}\`\nSource branch main` })
        ];
        const fake = github([...ambiguous, build("0.1.7"), build("0.1.8"), build("0.1.9")]);
        assert.deepEqual((await f.publish(fake)).deleted, ["v0.1.8", "v0.1.7"]);
        for (const release of ambiguous) assert.ok(fake.releases.some(item => item.id === release.id));
    });
}

for (const branch of ["main", "release/0.1"]) {
    test(`rejects mismatched, missing or ambiguous branch provenance on ${branch} creation and retry`, async t => {
        const f = await fixture(t);
        f.env.GITHUB_REF = `refs/heads/${branch}`;
        const prefix = `${branch === "main" ? mainMarker : branchMarker}\nSource commit: \`${sha}\`\n`;
        const line = `Source branch: \`${branch}\``;
        const wrongLine = `Source branch: \`${branch === "main" ? "release/0.1" : "main"}\``;
        for (const suffix of ["", wrongLine, `Source branch: ${branch}`, `${line}\n${line}`, `${line}\n${wrongLine}`]) {
            const body = `${prefix}${suffix}`;
            const invalidCreate = github([], { before: ({ args }) => args.includes("POST")
                ? JSON.stringify(build("0.1.10", { id: 1000, draft: true, body })) : undefined });
            await assert.rejects(f.publish(invalidCreate), /different source branch/);
            assert.equal(invalidCreate.mutations.length, 1);

            const invalidRetry = github([build("0.1.10", { body })]);
            await assert.rejects(f.publish(invalidRetry), /different source branch/);
            assert.equal(invalidRetry.mutations.length, 0);
        }
    });
}

test("does not adopt a v1-only create response or lose branch validation on a v2-only retry", async t => {
    const f = await fixture(t);
    const invalidCreate = github([], { before: ({ args }) => args.includes("POST")
        ? JSON.stringify(build("0.1.10", { id: 1000, draft: true })) : undefined });
    await assert.rejects(f.publish(invalidCreate), /not this automation/);
    assert.equal(invalidCreate.mutations.length, 1);
    const validRetry = github([build("0.1.10", {
        body: `${branchMarker}\nSource commit: \`${sha}\`\nSource branch: \`main\``
    })]);
    assert.equal((await f.publish(validRetry)).published, false);
    assert.equal(validRetry.mutations.length, 0);
    for (const suffix of ["", "Source branch: main", "Source branch: `main`\nSource branch: `main`",
        "Source branch: `main`\nSource branch: `release/0.1`"]) {
        const fake = github([build("0.1.10", { body: `${branchMarker}\nSource commit: \`${sha}\`\n${suffix}` })]);
        await assert.rejects(f.publish(fake), /different source branch/);
        assert.equal(fake.mutations.length, 0);
    }
});

test("refuses to retry a legacy-marked maintenance release", async t => {
    const f = await fixture(t, "1.0.1");
    f.env.GITHUB_REF = "refs/heads/release/1.0";
    for (const body of [
        `${marker}\nSource commit: \`${sha}\`\n`,
        `${marker}\nSource commit: \`${sha}\`\nSource branch: \`release/1.0\``,
        `${mainMarker}\nSource commit: \`${sha}\`\nSource branch: \`release/1.0\``
    ]) {
        const fake = github([build("1.0.1", { body })]);
        await assert.rejects(f.publish(fake), /different source branch/);
        assert.equal(fake.mutations.length, 0);
    }
});

test("pagination includes old releases and retained tags beyond the first page", async t => {
    const f = await fixture(t);
    const fake = github([build("0.1.1"), build("0.1.2"), build("0.1.10"), build("0.1.9")]);
    assert.deepEqual(await f.publish(fake), { tag: "v0.1.10", published: false, deleted: ["v0.1.2", "v0.1.1"] });
    assert.equal(fake.mutations.filter(args => args[0] === "release").length, 0);
    assert.ok(fake.calls.some(args => args.includes(`${root}tags?per_page=100`) && args.includes("--paginate")));
    const pruned = github([build("0.1.1"), build("0.1.2")], { tags: [["v0.1.10", { type: "commit", sha }]] });
    await assert.rejects(f.publish(pruned), /without a release.*refusing to recreate/);
    assert.equal(pruned.mutations.length, 0);
});

test("only complete automation pre-releases count toward retention or are removed", async t => {
    const f = await fixture(t);
    const protectedReleases = [
        build("0.1.1", { prerelease: false }),
        build("0.1.2", { draft: true }),
        build("0.1.3", { body: "A manual pre-release" }),
        build("0.1.4", { assets: [] }),
        build("0.1.5", { assets: [{ name: names("0.1.5")[0], size: 12, state: "uploaded" }] }),
        build("0.1.6", { assets: names("0.1.6").map(name => ({ name, size: 0, state: "uploaded" })) }),
        build("0.1.7", { assets: names("0.1.7").map(name => ({ name, size: 12, state: "starter" })) }),
        build("0.1.99", { body: null }),
        build("0.1.98", { tag_name: "v0.1.98-beta" }),
        build("0.1.97", { tag_name: "v0.01.97" }),
        build("0.1.96", { assets: undefined })
    ];
    const fake = github([...protectedReleases, build("0.1.8"), build("0.1.9"), build("0.1.10")]);
    assert.deepEqual((await f.publish(fake)).deleted, ["v0.1.8"]);
    for (const release of protectedReleases) assert.ok(fake.releases.some(item => item.id === release.id));
});

test("version ordering handles large numeric components without precision loss", async t => {
    const f = await fixture(t);
    const fake = github([
        build("0.1.10"), build("0.9007199254740993.0"), build("0.9007199254740992.0"), build("1.0.0")
    ]);
    assert.deepEqual((await f.publish(fake)).deleted, ["v0.9007199254740992.0", "v0.1.10"]);
});

test("retry resumes only its matching draft and replaces partial draft assets", async t => {
    const f = await fixture(t);
    for (const withTag of [false, true]) {
        const fake = github([build("0.1.10", { draft: true, assets: [{ name: names("0.1.10")[0], size: 0, state: "starter" }] })],
            withTag ? { tags: [["v0.1.10", { type: "commit", sha }]] } : {});
        assert.equal((await f.publish(fake)).published, true);
        assert.deepEqual(fake.mutations.map(args => args[1]), ["upload", "edit"]);
    }
});

test("published and promoted official retries never replace assets, republish or demote", async t => {
    const f = await fixture(t);
    for (const prerelease of [true, false]) {
        const fake = github([build("0.1.10", { prerelease, target_commitish: "main" }), build("0.1.7"), build("0.1.8"), build("0.1.9")]);
        const result = await f.publish(fake);
        assert.equal(result.published, false);
        assert.deepEqual(result.deleted, prerelease ? ["v0.1.8", "v0.1.7"] : ["v0.1.7"]);
        assert.equal(fake.mutations.filter(args => args[0] === "release").length, 0);
        assert.equal(fake.releases.find(item => item.tag_name === "v0.1.10").prerelease, prerelease);
    }
});

test("published retries resolve nested annotated tags to their actual commit", async t => {
    const f = await fixture(t);
    const first = "c".repeat(40);
    const second = "d".repeat(40);
    const fake = github([build("0.1.10")], {
        tags: [["v0.1.10", { type: "tag", sha: first }]],
        annotations: { [first]: { type: "tag", sha: second }, [second]: { type: "commit", sha } }
    });
    assert.equal((await f.publish(fake)).published, false);
    assert.equal(fake.mutations.length, 0);
});

test("rejects foreign releases, wrong source notes, invalid drafts and missing published tags", async t => {
    const f = await fixture(t);
    const cases = [
        [build("0.1.10", { body: "Manual" }), /not this automation/],
        [build("0.1.10", { body: `${marker}\nSource commit: \`${otherSha}\`` }), /different source commit/],
        [build("0.1.10", { draft: true, target_commitish: otherSha }), /exact source SHA/],
        [build("0.1.10", { draft: true, target_commitish: "main" }), /exact source SHA/],
        [build("0.1.10", { draft: true, prerelease: false }), /must be a pre-release/],
        [build("0.1.10", { assets: [] }), /not published with both complete assets/]
    ];
    for (const [release, error] of cases) {
        const fake = github([release]);
        await assert.rejects(f.publish(fake), error);
        assert.equal(fake.mutations.length, 0);
    }
    const missingTag = github([build("0.1.10")]);
    missingTag.tags.clear();
    await assert.rejects(f.publish(missingTag), /missing its tag/);
    assert.equal(missingTag.mutations.length, 0);
});

test("rejects a wrong tag commit, non-commit targets and malformed or cyclic annotations", async t => {
    const f = await fixture(t);
    const annotation = "c".repeat(40);
    const cases = [
        [{ type: "commit", sha: otherSha }, {}, /does not point to source commit/],
        [{ type: "tree", sha }, {}, /does not point to source commit/],
        [{ type: "tag", sha: "invalid" }, {}, /Invalid annotated tag/],
        [{ type: "tag", sha: annotation }, { [annotation]: { type: "tag", sha: annotation } }, /Invalid annotated tag/],
        [{ type: "tag", sha: annotation }, { [annotation]: { type: "commit", sha: otherSha } }, /does not point to source commit/]
    ];
    for (const [object, annotations, error] of cases) {
        const fake = github([build("0.1.10")], { tags: [["v0.1.10", object]], annotations });
        await assert.rejects(f.publish(fake), error);
        assert.equal(fake.mutations.length, 0);
    }
});

test("rejects missing or invalid required inputs before invoking gh", async t => {
    const f = await fixture(t);
    const cases = [
        ["GITHUB_REPOSITORY", undefined, /GITHUB_REPOSITORY/],
        ["GITHUB_REPOSITORY", "sample/control-tower/other", /GITHUB_REPOSITORY/],
        ["GITHUB_REPOSITORY", "../control-tower", /GITHUB_REPOSITORY/],
        ["GITHUB_SHA", undefined, /GITHUB_SHA/],
        ["GITHUB_SHA", "abc123", /GITHUB_SHA/],
        ["GITHUB_SHA", "z".repeat(40), /GITHUB_SHA/],
        ["GITHUB_REF", undefined, /GITHUB_REF/],
        ["GITHUB_REF", "refs/heads/feature/test", /GITHUB_REF/],
        ["GITHUB_REF", "refs/heads/release/1.0", /must match VERSION/],
        ["VERSION", undefined, /VERSION/],
        ["VERSION", "0.01.2", /strict X.Y.Z/],
        ["VERSION", "0.1.2-beta", /strict X.Y.Z/],
        ["GH_TOKEN", undefined, /GH_TOKEN/],
        ["GH_TOKEN", "  ", /GH_TOKEN/]
    ];
    for (const [key, value, error] of cases) {
        const fake = github();
        await assert.rejects(publishPrerelease({ env: { ...f.env, [key]: value }, run: fake.run }), error);
        assert.equal(fake.calls.length, 0);
    }
});

test("requires both artifacts to be nonempty regular files before any GitHub call", async t => {
    const f = await fixture(t);
    const file = join(f.directory, names("0.1.10")[1]);
    await rm(file);
    let fake = github();
    await assert.rejects(f.publish(fake), /Cannot read release artifact/);
    assert.equal(fake.calls.length, 0);
    await writeFile(file, "");
    fake = github();
    await assert.rejects(f.publish(fake), /nonempty file/);
    assert.equal(fake.calls.length, 0);
    await rm(file);
    await mkdir(file);
    fake = github();
    await assert.rejects(f.publish(fake), /nonempty file/);
    assert.equal(fake.calls.length, 0);
});

test("auth, transport, 404 and malformed list failures are never treated as permission to create", async t => {
    const f = await fixture(t);
    for (const endpoint of ["releases?per_page=100", "tags?per_page=100"]) {
        for (const message of ["HTTP 401: Bad credentials", "HTTP 403: Forbidden", "HTTP 404: Not Found", "connection reset"]) {
            const fake = github([], { before: call => {
                if (call.endpoint === endpoint) throw Object.assign(new Error("command failed"), { stderr: message });
            } });
            await assert.rejects(f.publish(fake), error => error.message.includes(message));
            assert.equal(fake.mutations.length, 0);
        }
    }
    for (const response of ["not json", "{}", "[{}]"]) {
        const fake = github([], { before: () => response });
        await assert.rejects(f.publish(fake), /JSON|Invalid paginated/);
        assert.equal(fake.mutations.length, 0);
    }
});

test("tag-read failures are fatal even when a release and tag were listed", async t => {
    const f = await fixture(t);
    for (const message of ["HTTP 404: Not Found", "HTTP 403: Forbidden", "network unavailable"]) {
        const fake = github([build("0.1.10")], { before: call => {
            if (call.endpoint?.startsWith("git/ref/")) throw new Error(message);
        } });
        await assert.rejects(f.publish(fake), error => error.message.includes(message));
        assert.equal(fake.mutations.length, 0);
    }
});

test("create, upload or publication errors never trigger retention", async t => {
    const f = await fixture(t);
    for (const operation of ["create", "upload", "edit"]) {
        const fake = github([build("0.1.7"), build("0.1.8"), build("0.1.9")], { before: ({ args }) => {
            if ((args[0] === "release" && args[1] === operation)
                || (operation === "create" && args.includes("POST"))) throw new Error(`${operation} failed`);
        } });
        await assert.rejects(f.publish(fake), new RegExp(`${operation} failed`));
        assert.equal(fake.mutations.filter(args => args.includes("DELETE")).length, 0);
        assert.equal(fake.mutations.filter(args => args[1] === "edit").length, operation === "edit" ? 1 : 0);
        assert.ok(fake.releases.some(item => item.tag_name === "v0.1.7"));
    }
});

test("a successful CLI exit is insufficient when the draft or complete uploaded assets are absent", async t => {
    const f = await fixture(t);
    for (const response of ["", "not json", "null", "{}", '{"id":0}', '{"id":"1000"}']) {
        const missingDraft = github([], { before: ({ args }) => args.includes("POST") ? response : undefined });
        await assert.rejects(f.publish(missingDraft), /JSON|Created draft.*valid release ID/);
        assert.equal(missingDraft.mutations.length, 1);
    }
    const incomplete = github([build("0.1.1"), build("0.1.2"), build("0.1.3")], {
        before: ({ args }) => args[0] === "release" && args[1] === "upload" ? "" : undefined
    });
    await assert.rejects(f.publish(incomplete), /incomplete uploads/);
    assert.deepEqual(incomplete.mutations.map(operation), ["create", "upload"]);
    const stillDraft = github([], { before: ({ args }) => args[0] === "release" && args[1] === "edit" ? "" : undefined });
    await assert.rejects(f.publish(stillDraft), /not published with both complete assets/);
});

test("a changed release identity or wrong published tag fails without cleanup", async t => {
    const f = await fixture(t);
    let changed = false;
    const fake = github([build("0.1.7"), build("0.1.8"), build("0.1.9")], { before: ({ args, endpoint, tags }) => {
        if (args[1] === "edit") changed = true;
        if (changed && endpoint?.startsWith("git/ref/")) tags.set("v0.1.10", { type: "commit", sha: otherSha });
    } });
    await assert.rejects(f.publish(fake), /does not point to source commit/);
    assert.equal(fake.mutations.filter(args => args.includes("DELETE")).length, 0);
    const foreign = github([build("0.1.10", { draft: true })], { before: ({ endpoint, releases }) => {
        if (endpoint === "releases/0.1.10") return JSON.stringify({ ...releases[0], tag_name: "v0.1.11" });
    } });
    await assert.rejects(f.publish(foreign), /not this automation/);
    assert.equal(foreign.mutations.length, 0);
});

test("promotion before draft upload or publication is not overwritten or demoted", async t => {
    const f = await fixture(t);
    for (const promoteOnRead of [2, 3]) {
        let draftReads = 0;
        const fake = github([build("0.1.10", { draft: true })], { before: ({ endpoint, releases, tags }) => {
            if (endpoint === "releases/0.1.10" && ++draftReads === promoteOnRead) {
                releases[0].draft = false;
                releases[0].prerelease = false;
                tags.set("v0.1.10", { type: "commit", sha });
            }
        } });
        assert.equal((await f.publish(fake)).published, false);
        assert.deepEqual(fake.mutations.map(args => args[1]), promoteOnRead === 2 ? [] : ["upload"]);
        assert.equal(fake.releases[0].prerelease, false);
    }
});

test("cleanup re-reads each candidate and protects promotions or other changed eligibility", async t => {
    const f = await fixture(t);
    const changes = [
        { prerelease: false }, { draft: true }, { body: "No longer managed" },
        { assets: [] }, { tag_name: "v0.1.0" }, { id: "replacement" },
        { body: `${branchMarker}\nSource commit: \`${sha}\`` },
        { body: `${branchMarker}\nSource commit: \`${sha}\`\nSource branch: \`release/0.1\`` }
    ];
    for (const change of changes) {
        const fake = github([build("0.1.7"), build("0.1.8"), build("0.1.9"), build("0.1.10")], {
            before: ({ endpoint, releases }) => {
                if (endpoint === "releases/0.1.8") return JSON.stringify({ ...releases.find(item => item.id === "0.1.8"), ...change });
            }
        });
        assert.deepEqual((await f.publish(fake)).deleted, ["v0.1.7"]);
        assert.ok(fake.releases.some(item => item.id === "0.1.8"));
        assert.ok(fake.tags.has("v0.1.7"));
    }
});

test("cleanup read and delete failures fail visibly and can be retried idempotently", async t => {
    const f = await fixture(t);
    for (const failingMethod of ["GET", "DELETE"]) {
        let fail = true;
        const fake = github([build("0.1.7"), build("0.1.8"), build("0.1.9"), build("0.1.10")], {
            before: ({ endpoint, method }) => {
                if (fail && endpoint === "releases/0.1.7" && method === failingMethod) throw new Error("cleanup network failure");
            }
        });
        await assert.rejects(f.publish(fake), /cleanup network failure/);
        assert.ok(!fake.releases.some(item => item.tag_name === "v0.1.8"), "Earlier cleanup remains completed");
        fail = false;
        assert.deepEqual(await f.publish(fake), { tag: "v0.1.10", published: false, deleted: ["v0.1.7"] });
        assert.equal(fake.mutations.filter(args => args[0] === "release").length, 0);
        assert.ok(fake.tags.has("v0.1.7"));
    }
});

test("an out-of-order build prunes itself last so failures cleaning older releases can be retried", async t => {
    const f = await fixture(t, "0.1.9");
    let fail = true;
    const fake = github([build("0.1.10"), build("0.2.0"), build("0.1.8")], {
        before: ({ endpoint, method }) => {
            if (fail && endpoint === "releases/0.1.8" && method === "DELETE") throw new Error("cleanup failed");
        }
    });
    await assert.rejects(f.publish(fake), /cleanup failed/);
    assert.ok(fake.releases.some(item => item.tag_name === "v0.1.9"), "Keep the completed release for retry");
    fail = false;
    assert.deepEqual(await f.publish(fake), { tag: "v0.1.9", published: false, deleted: ["v0.1.8", "v0.1.9"] });
    assert.ok(fake.tags.has("v0.1.9"));
    await assert.rejects(f.publish(fake), /refusing to recreate/);
});

test("retention listing failure after publication remains visible and the completed build is retryable", async t => {
    const f = await fixture(t);
    let fail = true;
    const fake = github([build("0.1.7"), build("0.1.8"), build("0.1.9")], {
        before: ({ endpoint, releases }) => {
            if (fail && endpoint === "releases?per_page=100"
                && releases.some(item => item.tag_name === "v0.1.10" && !item.draft)) throw new Error("retention list failed");
        }
    });
    await assert.rejects(f.publish(fake), /retention list failed/);
    assert.equal(fake.mutations.filter(args => args.includes("DELETE")).length, 0);
    fail = false;
    assert.deepEqual(await f.publish(fake), { tag: "v0.1.10", published: false, deleted: ["v0.1.8", "v0.1.7"] });
    assert.equal(fake.mutations.filter(args => args[1] === "upload").length, 1);
});

test("the CLI exits nonzero and explains missing input without contacting GitHub", async () => {
    await assert.rejects(execute(process.execPath, ["launch/prereleases.mjs"], {
        env: { ...process.env, GITHUB_REPOSITORY: "" }
    }), error => error.code === 1 && /GITHUB_REPOSITORY/.test(error.stderr));
});

test("the CLI defaults to out and reports a missing gh executable without starting any real CLI", async t => {
    const f = await fixture(t);
    await mkdir(join(f.directory, "out"));
    for (const name of names("0.1.10")) await writeFile(join(f.directory, "out", name), "synthetic package");
    const env = { ...process.env, ...f.env, PATH: f.directory, Path: f.directory };
    delete env.ARTIFACT_DIR;
    await assert.rejects(execute(process.execPath, [resolve("launch/prereleases.mjs")], {
        cwd: f.directory, env
    }), error => error.code === 1 && /gh api --paginate failed:.*ENOENT/.test(error.stderr));
});
