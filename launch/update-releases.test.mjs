import assert from "node:assert/strict";
import test from "node:test";
import { buildUpdateChannel, readUpdateReleases, selectUpdate } from "./update-releases.mjs";

const page = "https://github.com/gabog/control-tower/releases";
const main = "<!-- control-tower:merge-build:v2 -->\nSource branch: `main`";
const maintenance = "<!-- control-tower:merge-build:v2 -->\nSource branch: `release/1.2`";
const digest = "a".repeat(64);

function release(version, { kind = "installed", arch = "x64", prerelease = false, draft = false, body = main, asset = {} } = {}) {
    const tag_name = `v${version}`, name = `Control-Tower-${version}-Windows-${arch}${kind === "installed" ? "-Setup.exe" : ".zip"}`;
    return { tag_name, draft, prerelease, body, published_at: "2026-01-01T10:00:00Z",
        assets: [{ name, state: "uploaded", browser_download_url: `${page}/download/${tag_name}/${name}`, size: 15, digest: `sha256:${digest}`, ...asset }] };
}
const installed = { version: "1.2.3", kind: "installed", arch: "x64" };

test("a development copy gets the highest compatible main preview, not the newest listing or maintenance preview", () => {
    const offer = selectUpdate([
        release("2.0.0", { draft: true }),
        release("1.8.0", { prerelease: true, body: maintenance }),
        release("1.7.0", { prerelease: true, body: `${main}\nSource branch: \`release/1.7\`` }),
        release("1.6.0", { prerelease: true, body: "A manual preview" }),
        release("1.5.0", { arch: "arm64" }),
        release("1.2.9"),
        release("1.2.3", { prerelease: true }),
        release("1.2.1"),
        release("1.2.10", { prerelease: true }),
    ], installed);
    assert.deepEqual(offer, {
        version: "1.2.10", preview: true, notes: `${page}/tag/v1.2.10`, name: "Control-Tower-1.2.10-Windows-x64-Setup.exe",
        size: 15, digest, url: `${page}/download/v1.2.10/Control-Tower-1.2.10-Windows-x64-Setup.exe`,
    });
});

for (const [label, current] of [
    ["official", release("1.2.3")],
    ["maintenance", release("1.2.3", { prerelease: true, body: maintenance })],
]) {
    test(`an installed ${label} copy does not jump to a main preview`, () => {
        const releases = [current, release("1.2.8"), release("1.3.0", { prerelease: true })];
        assert.equal(selectUpdate(releases, installed).version, "1.2.8");
        assert.equal(selectUpdate([current, releases.at(-1)], installed), null);
    });
}

test("packaged maintenance and unknown copies do not switch to main previews when their release disappears", () => {
    const updates = [release("1.2.8"), release("1.3.0", { prerelease: true })];
    for (const [ref, expected] of [["refs/heads/release/1.2", "1.2.8"], [undefined, "1.2.8"], ["refs/heads/main", "1.3.0"]]) {
        const updateChannel = buildUpdateChannel(ref, installed.version);
        assert.equal(selectUpdate(updates, { ...installed, updateChannel }).version, expected);
    }
    const promoted = release(installed.version);
    const updateChannel = buildUpdateChannel("refs/heads/main", installed.version);
    assert.equal(selectUpdate([promoted, ...updates], { ...installed, updateChannel }).version, "1.2.8");
    assert.equal(buildUpdateChannel("refs/heads/release/1.3", installed.version), "unknown");
});

test("a portable arm64 copy accepts the ZIP from a legacy main preview and never Setup", () => {
    const builds = [release("1.2.4", { kind: "portable", arch: "arm64", prerelease: true, body: "<!-- control-tower:merge-build:v1 -->" }),
        release("1.2.9", { arch: "arm64" }), release("1.2.8", { kind: "portable" }), release("1.2.3", { kind: "portable", arch: "arm64", prerelease: true })];
    assert.equal(selectUpdate(builds, { ...installed, kind: "portable", arch: "arm64" }).name, "Control-Tower-1.2.4-Windows-arm64.zip");
    assert.throws(() => selectUpdate(builds, { ...installed, version: "1.02.3" }), /not supported/);
});

test("invalid metadata never authorizes a download or falls through to an older version", () => {
    for (const asset of [{ digest: null }, { digest: "sha256:unused" }, { size: 0 }, { size: 513 * 1024 * 1024 },
        { state: "new" }, { browser_download_url: "https://example.test/Setup.exe" }]) {
        const offer = selectUpdate([release("1.2.6", { asset }), release("1.2.5")], installed);
        assert.equal(offer.version, "1.2.6");
        assert.equal(offer.digest, null);
    }
    const duplicate = release("1.2.6");
    duplicate.assets.push(duplicate.assets[0]);
    assert.equal(selectUpdate([duplicate], installed).digest, null);
    assert.equal(selectUpdate([release("1.2.6"), release("1.2.6")], installed).digest, null);
});

test("the public release read takes every page without sign-in or redirects", async () => {
    const requests = [], signal = new AbortController().signal;
    const request = async (url, options) => {
        requests.push({ url, options });
        return Response.json(Array.from({ length: requests.length === 1 ? 100 : 1 }, () => release("1.2.6")));
    };
    assert.equal((await readUpdateReleases(signal, request)).length, 101);
    assert.deepEqual(requests.map(({ url }) => new URL(url).searchParams.get("page")), ["1", "2"]);
    for (const { url, options } of requests) {
        assert.equal(new URL(url).pathname, "/repos/gabog/control-tower/releases");
        assert.equal(new URL(url).host, "api.github.com");
        assert.equal(options.redirect, "error");
        assert.equal(new Headers(options.headers).has("authorization"), false);
    }
});

test("an unreadable or limited release list is not a successful check", async () => {
    const signal = new AbortController().signal;
    await assert.rejects(readUpdateReleases(signal, async () => Response.json({}, { status: 429 })), { code: "UPDATE_RATE_LIMIT" });
    await assert.rejects(readUpdateReleases(signal, async () => Response.json({}, { status: 404 })), /did not return/);
    await assert.rejects(readUpdateReleases(signal, async () => Response.json([{}])), /unreadable/);
    await assert.rejects(readUpdateReleases(signal, async () => Response.json(Array(100).fill(release("1.2.6")))), /page limit/);
});
