import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execute = promisify(execFile);
const legacyMarker = "<!-- control-tower:merge-build:v1 -->";
const branchMarker = "<!-- control-tower:merge-build:v2 -->";
const mainMarker = `${legacyMarker}\n${branchMarker}`;
const versionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

function artifactNames(version) {
    return [`Control-Tower-${version}-Windows-x64-Setup.exe`, `Control-Tower-${version}-Windows-x64.zip`];
}

function completeAssets(release) {
    return artifactNames(release.tag_name.slice(1)).every(name =>
        release.assets?.some(asset => asset.name === name && asset.state === "uploaded"
            && Number.isSafeInteger(asset.size) && asset.size > 0));
}

function ownershipMarker(release) {
    if (typeof release.body !== "string") return null;
    const legacy = release.body.includes(legacyMarker);
    const current = release.body.includes(branchMarker);
    return current ? (legacy ? mainMarker : branchMarker) : legacy ? legacyMarker : null;
}

function retainedBuild(release) {
    return release.draft === false && release.prerelease === true && ownershipMarker(release)
        && /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(release.tag_name)
        && completeAssets(release);
}

function sourceBranchLines(release) {
    return release.body.split(/\r?\n/).filter(line => /^Source branch\b/i.test(line));
}

function retainedMainBuild(release) {
    if (!retainedBuild(release)) return false;
    const lines = sourceBranchLines(release);
    return (ownershipMarker(release) === legacyMarker && lines.length === 0)
        || (lines.length === 1 && lines[0] === "Source branch: `main`");
}

function sourceBranch(ref, version) {
    if (ref === "refs/heads/main") return "main";
    const match = /^refs\/heads\/release\/(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(ref ?? "");
    if (!match) throw new Error("GITHUB_REF must identify refs/heads/main or refs/heads/release/X.Y.");
    const releaseLine = `${match[1]}.${match[2]}`;
    if (version.split(".").slice(0, 2).join(".") !== releaseLine) {
        throw new Error(`Release branch release/${releaseLine} must match VERSION major and minor.`);
    }
    return `release/${releaseLine}`;
}

function newestFirst(left, right) {
    const a = left.tag_name.slice(1).split(".").map(BigInt);
    const b = right.tag_name.slice(1).split(".").map(BigInt);
    for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) return a[i] > b[i] ? -1 : 1;
    }
    return 0;
}

async function runGh(args, { env }) {
    const { stdout } = await execute("gh", args, { env: { ...process.env, ...env }, maxBuffer: 16 * 1024 * 1024 });
    return stdout;
}

// Trusted, serialized release job only; see docs/releasing.md. run returns gh's stdout.
export async function publishPrerelease({ env = process.env, run = runGh } = {}) {
    const { GITHUB_REPOSITORY: repo, GITHUB_SHA: source, GITHUB_REF: ref, VERSION: version, GH_TOKEN: token } = env;
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo ?? "") || repo.split("/").some(part => part === "." || part === "..")) {
        throw new Error("GITHUB_REPOSITORY must be owner/repository.");
    }
    if (!/^[a-fA-F0-9]{40}$/.test(source ?? "")) throw new Error("GITHUB_SHA must be a full 40-character commit SHA.");
    if (!versionPattern.test(version ?? "")) throw new Error("VERSION must be strict X.Y.Z without leading zeroes.");
    const branch = sourceBranch(ref, version);
    if (typeof token !== "string" || !token.trim()) throw new Error("GH_TOKEN is required.");
    const sha = source.toLowerCase();
    const tag = `v${version}`;
    const files = artifactNames(version).map(name => resolve(env.ARTIFACT_DIR ?? "out", name));
    for (const file of files) {
        let info;
        try {
            info = await stat(file);
        } catch (error) {
            throw new Error(`Cannot read release artifact ${file}: ${error.message}`, { cause: error });
        }
        if (!info.isFile() || info.size === 0) throw new Error(`Release artifact must be a nonempty file: ${file}`);
    }
    const gh = async args => {
        try {
            return await run(args, { env });
        } catch (error) {
            throw new Error(`gh ${args[0]} ${args[1]} failed: ${error.stderr?.trim() || error.message}`, { cause: error });
        }
    };
    const root = `repos/${repo}`;
    const read = async resource => JSON.parse(await gh(["api", `${root}/${resource}`]));
    const list = async resource => {
        const pages = JSON.parse(await gh(["api", "--paginate", "--slurp", `${root}/${resource}?per_page=100`]));
        if (!Array.isArray(pages) || !pages.every(Array.isArray)) throw new Error(`Invalid paginated ${resource} response.`);
        return pages.flat();
    };
    const verifyTag = async () => {
        let { object } = await read(`git/ref/tags/${tag}`);
        const visited = new Set();
        while (object?.type === "tag") {
            if (!/^[a-f0-9]{40}$/i.test(object.sha) || visited.has(object.sha)) throw new Error(`Invalid annotated tag ${tag}.`);
            visited.add(object.sha);
            ({ object } = await read(`git/tags/${object.sha}`));
        }
        if (object?.type !== "commit" || object.sha?.toLowerCase() !== sha) {
            throw new Error(`Tag ${tag} does not point to source commit ${sha}; tags are never moved.`);
        }
    };
    let expectedMarker;
    const checkOwnership = release => {
        const currentMarker = ownershipMarker(release);
        if (release.tag_name !== tag || !currentMarker || (expectedMarker && currentMarker !== expectedMarker)) {
            throw new Error(`Release ${tag} is not this automation's release.`);
        }
        expectedMarker = currentMarker;
        if (!release.body.split(/\r?\n/).includes(`Source commit: \`${sha}\``)) {
            throw new Error(`Release ${tag} records a different source commit.`);
        }
        const lines = sourceBranchLines(release);
        const legacyMain = currentMarker === legacyMarker && branch === "main" && lines.length === 0;
        if ((currentMarker !== branchMarker && branch !== "main")
            || (!legacyMain && (lines.length !== 1 || lines[0] !== `Source branch: \`${branch}\``))) {
            throw new Error(`Release ${tag} records a different source branch.`);
        }
        if (release.draft && (release.prerelease !== true || release.target_commitish?.toLowerCase() !== sha)) {
            throw new Error(`Draft ${tag} must be a pre-release targeting the exact source SHA.`);
        }
    };

    // Successful paginated reads establish absence; auth/network failures never mean "not found".
    const releases = await list("releases");
    const tags = await list("tags");
    let release = releases.find(item => item.tag_name === tag);
    const tagExists = tags.some(item => item.name === tag);
    if (!release && tagExists) throw new Error(`Tag ${tag} already exists without a release; refusing to recreate a pruned or foreign release.`);
    if (release) {
        release = await read(`releases/${release.id}`);
        checkOwnership(release);
        if (!release.draft && !tagExists) throw new Error(`Published release ${tag} is missing its tag.`);
    }
    if (tagExists) await verifyTag();
    if (!release) {
        // Older publishers count v1; v2 still requires explicit branch metadata here.
        expectedMarker = branch === "main" ? mainMarker : branchMarker;
        release = JSON.parse(await gh(["api", `${root}/releases`, "--method", "POST",
            "--raw-field", `tag_name=${tag}`, "--raw-field", `target_commitish=${sha}`,
            "--raw-field", `name=Control Tower ${version}`,
            "--raw-field", `body=${expectedMarker}\n\nSource commit: \`${sha}\`\nSource branch: \`${branch}\`\n`,
            "--field", "draft=true", "--field", "prerelease=true",
            "--raw-field", "make_latest=false", "--field", "generate_release_notes=true"]));
        if (!Number.isSafeInteger(release?.id) || release.id <= 0) {
            throw new Error(`Created draft ${tag} has no valid release ID; retry to recover it.`);
        }
    }
    checkOwnership(release);
    let published = false;
    if (release.draft) {
        // Only our unpublished draft may have its partial uploads replaced on a retry.
        release = await read(`releases/${release.id}`);
        checkOwnership(release);
        if (release.draft) {
            await gh(["release", "upload", tag, "--repo", repo, ...files, "--clobber"]);
            release = await read(`releases/${release.id}`);
            checkOwnership(release);
            if (!completeAssets(release)) throw new Error(`Release ${tag} has incomplete uploads; leaving it unpublished.`);
            if (release.draft) {
                await gh(["release", "edit", tag, "--repo", repo, "--draft=false", "--prerelease", "--latest=false"]);
                published = true;
                release = await read(`releases/${release.id}`);
                checkOwnership(release);
            }
        }
    }
    if (release.draft || !completeAssets(release)) throw new Error(`Release ${tag} is not published with both complete assets.`);
    await verifyTag();

    const listedReleases = await list("releases");
    if (!listedReleases.some(item => item.id === release.id)) listedReleases.push(release);
    const obsolete = listedReleases.filter(retainedMainBuild).sort(newestFirst).slice(2);
    // Keep this run's release until other cleanup succeeds, so a failed cleanup can be retried.
    obsolete.sort((left, right) => Number(left.id === release.id) - Number(right.id === release.id));
    const deleted = [];
    for (const candidate of obsolete) {
        const current = await read(`releases/${candidate.id}`);
        // Gabo may have promoted a release since the list was read. Never delete that release.
        if (current.id !== candidate.id || current.tag_name !== candidate.tag_name || !retainedMainBuild(current)) continue;
        await gh(["api", `${root}/releases/${current.id}`, "--method", "DELETE"]);
        deleted.push(current.tag_name);
    }
    return { tag, published, deleted };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    publishPrerelease().then(result => console.log(JSON.stringify(result))).catch(error => {
        console.error(error.message);
        process.exitCode = 1;
    });
}
