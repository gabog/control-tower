import { execFile } from "node:child_process";
import { promisify } from "node:util";

const exec = promisify(execFile);

// A merge gets its number from history, never from a workflow counter. See docs/releasing.md.
export async function buildVersion(root = process.cwd(), revision = "HEAD") {
    if (revision !== "HEAD" && !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(revision))
        throw new Error("The build revision must be HEAD or a full commit SHA.");
    const git = async (...args) => (await exec("git", args, { cwd: root, windowsHide: true })).stdout.trim();
    if (await git("rev-parse", "--is-shallow-repository") !== "false")
        throw new Error("Versioning needs complete Git history. Check out with fetch-depth: 0.");
    const commits = (await git("rev-list", "--first-parent", revision)).split(/\r?\n/);
    const manifestVersion = async commit => JSON.parse(await git("show", `${commit}:package.json`)).version;
    const base = await manifestVersion(commits[0]);
    if (typeof base !== "string" || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(base))
        throw new Error("package.json must have a numeric major.minor.patch version.");
    const numbers = base.split(".").map(Number);
    let distance = 0;
    for (const commit of commits.slice(1)) {
        if (await manifestVersion(commit) !== base) break;
        distance++;
    }
    numbers[2] += distance;
    if (!numbers.every(Number.isSafeInteger)) throw new Error("The calculated version is too large.");
    return numbers.join(".");
}

if (import.meta.main) console.log(await buildVersion(process.cwd(), process.argv[2] || "HEAD"));
