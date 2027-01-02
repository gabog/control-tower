const releasesApi = "https://api.github.com/repos/gabog/control-tower/releases";
const releasePage = "https://github.com/gabog/control-tower/releases";
const pageSize = 100;
const maxPages = 10;
const versionPattern = /^(0|[1-9]\d{0,14})\.(0|[1-9]\d{0,14})\.(0|[1-9]\d{0,14})$/;
const legacyMarker = "<!-- control-tower:merge-build:v1 -->";
const branchMarker = "<!-- control-tower:merge-build:v2 -->";

function numbers(version) {
    return typeof version === "string" && versionPattern.test(version) ? version.split(".").map(Number) : null;
}

function compare(left, right) {
    return left[0] - right[0] || left[1] - right[1] || left[2] - right[2];
}

function mainPreview({ body }) {
    if (typeof body !== "string") return false;
    const branches = body.split(/\r?\n/).filter(line => /^Source branch\b/i.test(line));
    if (body.includes(branchMarker)) return branches.length === 1 && branches[0] === "Source branch: `main`";
    return body.includes(legacyMarker) && branches.length === 0;
}

function published(release) {
    return release.draft === false && Number.isFinite(Date.parse(release.published_at));
}

/** Identifies the release type from the build ref without calling GitHub or changing the release process. */
export function buildUpdateChannel(ref, version) {
    if (ref === "refs/heads/main") return "main";
    if (numbers(version) && ref === `refs/heads/release/${version.split(".").slice(0, 2).join(".")}`) return "maintenance";
    return "unknown";
}

/** Reads published release metadata from the project's public GitHub repository without credentials. */
export async function readUpdateReleases(signal, request = fetch) {
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(20000)]);
    const releases = [];
    for (let page = 1; page <= maxPages; page++) {
        const response = await request(`${releasesApi}?per_page=${pageSize}&page=${page}`, {
            headers: { Accept: "application/vnd.github+json", "User-Agent": "Control Tower", "X-GitHub-Api-Version": "2026-03-10" },
            redirect: "error", signal: deadline,
        });
        if (!response.ok) {
            const error = new Error("GitHub did not return the release list.");
            if (response.status === 429 || (response.status === 403 && response.headers.get("x-ratelimit-remaining") === "0")) error.code = "UPDATE_RATE_LIMIT";
            throw error;
        }
        const entries = await response.json();
        if (!Array.isArray(entries) || entries.length > pageSize || entries.some(release => !release ||
            typeof release.tag_name !== "string" || typeof release.draft !== "boolean" || typeof release.prerelease !== "boolean" || !Array.isArray(release.assets)))
            throw new Error("GitHub returned an unreadable release list.");
        releases.push(...entries);
        if (entries.length < pageSize) return releases;
    }
    throw new Error("The release list did not finish within the page limit.");
}

/**
 * Selects the newest compatible published update and returns trusted metadata, not notes text.
 * @remarks A live official release overrides the build's preview type. A missing release never promotes an unknown or maintenance build to main previews.
 */
export function selectUpdate(releases, { version, arch, kind, updateChannel }) {
    const running = numbers(version);
    if (!running || !["x64", "arm64"].includes(arch) || !["installed", "portable"].includes(kind))
        throw new Error("The running app version or package type is not supported.");
    const current = releases.find(release => release.tag_name === `v${version}` && published(release));
    const previews = updateChannel !== "maintenance" && (current ?
        current.prerelease === true && mainPreview(current) : updateChannel === "main");
    const suffix = kind === "installed" ? "-Setup.exe" : ".zip";
    const matching = [];
    for (const release of releases) {
        if (!published(release) || (release.prerelease && (!previews || !mainPreview(release))) || !release.tag_name.startsWith("v")) continue;
        const version = release.tag_name.slice(1), parsed = numbers(version);
        if (!parsed || compare(parsed, running) <= 0) continue;
        const name = `Control-Tower-${version}-Windows-${arch}${suffix}`;
        const assets = release.assets.filter(asset => asset?.name === name);
        if (assets.length) matching.push({ release, version, parsed, name, assets });
    }
    matching.sort((left, right) => compare(right.parsed, left.parsed));
    const newest = matching[0];
    if (!newest) return null;
    const { release, version: offered, name, assets } = newest;
    const notes = `${releasePage}/tag/${release.tag_name}`, url = `${releasePage}/download/${release.tag_name}/${name}`;
    const [asset] = assets;
    const digest = typeof asset.digest === "string" && /^sha256:[a-f0-9]{64}$/i.test(asset.digest) ? asset.digest.slice(7).toLowerCase() : null;
    const verified = assets.length === 1 && matching[1]?.version !== offered && asset.state === "uploaded" &&
        asset.browser_download_url === url && Number.isSafeInteger(asset.size) && asset.size > 0 && asset.size <= 512 * 1024 * 1024;
    return { version: offered, preview: release.prerelease, notes, name, url, size: asset.size, digest: verified ? digest : null };
}
