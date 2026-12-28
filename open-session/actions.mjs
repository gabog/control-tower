import { execFile, spawn } from "node:child_process";
import { accessSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, posix, win32 } from "node:path";
import { promisify } from "node:util";
import { createRepositoryReader } from "./repository.mjs";
import { readyPullUrl } from "./ready-pulls.mjs";
import { commandSearch } from "../board/command-search.js";

const execute = promisify(execFile);
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const repoPattern = /^[a-z\d_.-]+\/[a-z\d_.-]+$/i;
const safeBranch = /^(?![-/])(?!.*(?:\.\.|\/\/|@\{|[/.]$))[\p{L}\d_./-]{1,250}$/u;
const copyOf = { "copy-pr": "open-pr", "copy-branch": "open-branch", "copy-folder": "open-folder" };
const kinds = ["open-session", "open-pr", "open-comment", "open-branch", "open-folder", "copy-resume", "copy-link", ...Object.keys(copyOf)];

// existsSync follows links with stat, which fails on Windows app execution aliases such as WindowsApps\wt.exe.
export function present(path) {
    try { accessSync(path); return true; } catch { return false; }
}

/** Finds the first installed command in the same locations Board updates describes. */
export function executable(name, windows = process.platform === "win32", env = process.env, exists = present) {
    const paths = windows ? win32 : posix, { file, folders } = commandSearch(name, windows);
    const dirs = folders.flatMap(({ variable, path }) => {
        if (!path) return (env[variable] ?? "").split(paths.delimiter);
        return variable ? paths.join(env[variable] || "", path) : path;
    });
    return dirs.filter(paths.isAbsolute).map(dir => paths.join(dir, file)).find(exists);
}

function safeLocal(path) {
    return typeof path === "string" && isAbsolute(path) && !/^(?:[/\\]{2})|[;\x00-\x1f"]/.test(path);
}

/** Returns just a trusted GitHub host and repository from an HTTPS or SSH origin. */
export function repositoryOf(raw, extraHost = "") {
    if (typeof raw !== "string" || /[\s\\?#%]/.test(raw)) return null;
    const match = /^(?:https:\/\/|ssh:\/\/git@|git@)([a-z\d.-]+)(?:\/|:)([a-z\d_.-]+\/[a-z\d_.-]+)\/?$/i.exec(raw);
    if (!match) return null;
    const host = match[1].toLowerCase(), repo = match[2].replace(/\.git$/i, "");
    if (!(host === "github.com" || host.endsWith(".ghe.com") || (extraHost && host === extraHost.toLowerCase()))) return null;
    if (!repoPattern.test(repo) || repo.split("/").some(part => /^\.+$/.test(part))) return null;
    return { host, repo, url: `https://${host}/${repo}` };
}

function run(file, args, input) {
    const env = { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1" };
    if (/^gh(?:\.exe)?$/i.test(basename(file))) {
        // Use the saved account for the requested host, not credentials inherited from a different host.
        for (const key of ["GH_TOKEN","GITHUB_TOKEN","GH_ENTERPRISE_TOKEN","GITHUB_ENTERPRISE_TOKEN","GH_DEBUG"]) delete env[key];
    }
    const command = execute(file, args, { timeout: 5000, windowsHide: true, maxBuffer: 1024 * 1024, env });
    const { stdin } = command.child;
    if (input === undefined || !stdin) return command;
    const written = new Promise(resolve => {
        stdin.once("error", resolve);
        stdin.end(input, resolve);
    });
    return Promise.all([command, written]).then(([result, error]) => {
        if (error) throw error;
        return result;
    });
}

function launch(file, args) {
    return new Promise((resolve, reject) => {
        const child = spawn(file, args, { detached: true, stdio: "ignore", windowsHide: true });
        child.once("error", reject);
        child.once("spawn", () => { child.unref(); resolve(); });
    });
}

// The GitHub CLI's settings folder, in the CLI's own order.
function ghConfigDir(env, platform, home) {
    if (env.GH_CONFIG_DIR) return env.GH_CONFIG_DIR;
    if (env.XDG_CONFIG_HOME) return join(env.XDG_CONFIG_HOME, "gh");
    if (platform === "win32" && env.APPDATA) return join(env.APPDATA, "GitHub CLI");
    return join(home, ".config", "gh");
}

/** Hosts in the GitHub CLI's hosts.yml whose own user line names an active account. Token lines are never matched. */
export function savedHosts(text) {
    const found = [];
    let host = null, indent = 0;
    // A Windows line ending leaves a trailing carriage return, which the trimming and \s* below accept.
    for (const line of text.split("\n")) {
        const lead = line.length - line.trimStart().length;
        if (!line.trim() || line.trimStart().startsWith("#")) continue;
        if (!lead) { host = /^([^\s:#]+):\s*$/.exec(line)?.[1] ?? null; indent = 0; continue; }
        indent ||= lead;
        if (host && lead === indent && /^user:\s*(?:"[^"\s]+"|'[^'\s]+'|[^\s"'#]+)\s*$/.test(line.trim()) && !found.includes(host)) found.push(host);
    }
    return found;
}

/** Resolves actions from current records. Requests name a session and action, never a URL or command. */
export function createActions({ openExternal, copyText, desktopInstalled, platform = process.platform,
    git = executable("git"), gh = executable("gh"), terminal = platform === "win32" ? executable("wt") : platform === "darwin" ? "/usr/bin/open" : null,
    edge = process.env.CONTROL_TOWER_EDGE_PATH, extraHost = process.env.CONTROL_TOWER_GITHUB_HOST || "",
    runFile = run, launchFile = launch, fileStat = stat, readRepository = createRepositoryReader({ git, runFile }),
    env = process.env, home = homedir(), readText = path => readFile(path, "utf8"), folderCheck = 60000 }) {
    // known holds each folder's last facts; latest holds the branches that the newest board wants checked in each folder.
    const known = new Map(), latest = new Map(), pending = new Map(), inFlight = new Set();
    let active = 0;
    const queue = [];
    async function limited(fn) {
        if (active >= 3) await new Promise(resolve => queue.push(resolve));
        else active++;
        try { return await fn(); } finally { const next = queue.shift(); if (next) next(); else active--; }
    }
    // Facts about a folder: whether it exists, its GitHub origin, and which of the wanted branches origin has.
    // checked lists the branches this answer covers; any other branch has not been checked yet.
    async function inspect(dir, wanted = []) {
        const info = { local: false, origin: null, branches: new Set(), checked: new Set(wanted), needsGit: false };
        info.local = safeLocal(dir) && await fileStat(dir).then(found => found.isDirectory(), () => false);
        if (!info.local) return info;
        try {
            const found = await readRepository(dir, info.checked), origin = repositoryOf(String(found.origin ?? "").trim(), extraHost);
            return origin ? { ...info, origin, branches: found.branches, needsGit: Boolean(found.needsGit) } : info;
        } catch { return info; }
    }
    function destination(card, info) {
        const recorded = repositoryOf(card.repositoryUrl, extraHost);
        const origin = info?.origin;
        const pr = card.pr, number = pr?.number;
        const base = typeof pr?.url === "string" && !/[\x00-\x20\\]/.test(pr.url) ? pr.url.split(/[?#]/, 1)[0] : "";
        const fromUrl = base.startsWith("https://") && Number.isSafeInteger(number) && base.endsWith(`/pull/${number}`) ?
            repositoryOf(base.slice(0, -`/pull/${number}`.length), extraHost) : null;
        const prRepo = [fromUrl, recorded, origin].find(repo => repo && repo.repo.toLowerCase() === pr?.repo?.toLowerCase());
        const desktop = uuid.test(card.id) && card.source === "desktop" && card.canOpenDesktop && desktopInstalled;
        const branch = card.branch, pull = prRepo && Number.isSafeInteger(number) && number > 0 ? `${prRepo.url}/pull/${number}` : null;
        // A comment with no clear owner opens only when it sits on this card's own verified pull request.
        const comment = card.action?.owner === true && typeof card.action.url === "string" ? card.action.url : "";
        return {
            "open-comment": pull && comment.startsWith(`${pull}#`) && /^#[\w-]{1,100}$/.test(comment.slice(pull.length)) ? comment : null,
            "open-session": desktop ? `ghapp://sessions/${card.id}` : null,
            "copy-link": desktop ? `ghapp://sessions/${card.id}` : null,
            "copy-resume": uuid.test(card.id) && card.source === "cli" && !card.remote && !card.live ? `copilot --resume=${card.id}` : null,
            "open-pr": prRepo && Number.isSafeInteger(number) && number > 0 ? prRepo === fromUrl ? pr.url : `${prRepo.url}/pull/${number}` : null,
            "open-branch": origin && gh && safeBranch.test(branch || "") && info?.branches.has(branch) ? { ...origin, branch } : null,
            "open-folder": !card.remote && terminal && info?.local ? card.localDirectory : null,
        };
    }
    function infoFor(card) { return !card.remote && safeLocal(card.localDirectory) ? known.get(card.localDirectory)?.info : undefined; }
    // Why a pull request, branch or folder cannot be opened, as a short code that the board words for the reader.
    // The folder reaches here in its plain local form; existingDirectory in watch-sessions/cards.mjs converts \\?\C:\... first.
    function blocker(card, info, kind) {
        if (kind === "open-pr" && !(Number.isSafeInteger(card.pr?.number) && card.pr.number > 0)) return "pr-number";
        if (kind !== "open-pr" && card.remote) return "remote";
        if (kind !== "open-pr" && card.source === "unconfirmed") return "unknown-app";
        if (kind === "open-folder" && !terminal) return platform === "win32" ? "no-windows-terminal" : "no-terminal";
        if (!safeLocal(card.localDirectory)) return kind === "open-pr" ? "pr-address" : card.executionLocation === "unknown" ? "unknown-computer" : "folder-missing";
        if (!info) return "checking";
        if (kind === "open-pr") return "pr-address";
        if (!info.local) return "folder-missing";
        if (!info.origin) return "no-github";
        if (info.needsGit) return "no-git";
        if (!gh) return "no-gh";
        if (!safeBranch.test(card.branch || "")) return "branch-name";
        return info.checked.has(card.branch) ? "not-pushed" : "checking";
    }
    function flags(card) {
        const info = infoFor(card), targets = destination(card, info), reasons = {};
        const shown = { "open-pr": card.pr, "open-branch": card.branch, "open-folder": card.cwd || card.localDirectory };
        for (const [kind, value] of Object.entries(shown)) if (value && !targets[kind]) reasons[kind] = blocker(card, info, kind);
        if (card.duplicateRecords && !targets["open-session"]) reasons["open-session"] = "duplicate-record";
        return { ...card, actions: Object.fromEntries(kinds.map(kind => [kind, Boolean(targets[copyOf[kind] || kind])])), ...(Object.keys(reasons).length ? { reasons } : {}) };
    }
    // A new answer matters only when it changes what a card on the newest board shows,
    // or when it still misses a branch that board wants, so that the next board checks it.
    function changed(old, info, want) {
        if (!old || old.local !== info.local || old.origin?.url !== info.origin?.url || old.needsGit !== info.needsGit) return true;
        return [...want].some(branch => !info.checked.has(branch) || !old.checked.has(branch) || old.branches.has(branch) !== info.branches.has(branch));
    }
    // Checks each card's folder at most once per saved check interval, and at once when a card wants a branch the last check did not cover.
    function prepare(cards, onChange) {
        const now = Date.now(), wanted = new Map();
        for (const card of cards) {
            if (card.remote || !safeLocal(card.localDirectory)) continue;
            const branches = wanted.get(card.localDirectory) ?? new Set();
            if (safeBranch.test(card.branch || "")) branches.add(card.branch);
            wanted.set(card.localDirectory, branches);
        }
        for (const map of [known, latest]) for (const dir of map.keys()) if (!wanted.has(dir)) map.delete(dir);
        for (const [dir, branches] of wanted) {
            latest.set(dir, branches);
            const entry = known.get(dir);
            if (pending.has(dir) || (entry && now - entry.at < folderCheck && [...branches].every(branch => entry.info.checked.has(branch)))) continue;
            // The branches are taken when the check starts, so a check that waited in the queue covers the newest board.
            pending.set(dir, limited(() => inspect(dir, [...(latest.get(dir) ?? [])])).then(info => {
                pending.delete(dir);
                if (!latest.has(dir)) return;
                const old = known.get(dir)?.info;
                known.set(dir, { info, at: Date.now() });
                if (changed(old, info, latest.get(dir))) onChange();
            }, () => pending.delete(dir)));
        }
    }
    async function openWeb(url) {
        if (platform === "win32" && safeLocal(edge) && present(edge)) return launchFile(edge, ["--profile-directory=Default", url]);
        return openExternal(url);
    }
    async function perform(card, action) {
        if (!card || !uuid.test(card.id) || !kinds.includes(action)) throw new Error("This session action is not available.");
        const kind = copyOf[action] || action, copying = action.startsWith("copy-");
        const key = `${action}:${card.id}`;
        if (inFlight.has(key)) throw new Error("This action is already opening.");
        inFlight.add(key);
        try {
            const recent = known.get(card.localDirectory), wanted = kind === "open-branch" && safeBranch.test(card.branch || "") ? [card.branch] : [];
            const fresh = recent && Date.now() - recent.at < folderCheck && wanted.every(branch => recent.info.checked.has(branch));
            let info = ["open-pr","open-comment","open-branch","open-folder"].includes(kind) && !card.remote && safeLocal(card.localDirectory)
                ? fresh ? recent.info : await inspect(card.localDirectory, wanted) : undefined;
            if (kind === "open-folder" && info === recent?.info && info) info = { ...info, local: await fileStat(card.localDirectory).then(s => s.isDirectory(), () => false) };
            const target = destination(card, info)[kind];
            if (!target) throw new Error("This destination is no longer available. Open details for the latest record.");
            if (copying && kind !== "open-branch") return await copyText(target);
            if (kind === "open-session") return await openExternal(target);
            if (kind === "open-folder") return await launchFile(terminal, platform === "win32" ? ["-w", "new", "-d", target] : ["-a", "Terminal", target]);
            if (kind === "open-pr" || kind === "open-comment") return await openWeb(target);
            const ref = encodeURIComponent(target.branch);
            try {
                const { stdout } = await runFile(gh, ["api", "--hostname", target.host, `repos/${target.repo}/branches/${ref}`, "--jq", ".name"]);
                if (stdout.trim() !== target.branch) throw new Error();
            } catch { throw new Error("The remote branch could not be confirmed with your existing GitHub sign-in."); }
            const url = `${target.url}/tree/${target.branch.split("/").map(encodeURIComponent).join("/")}`;
            return copying ? await copyText(url) : await openWeb(url);
        } finally { inFlight.delete(key); }
    }
    async function openReadyPull(item, host) {
        const url = readyPullUrl(item, host, extraHost);
        if (!url) throw new Error("This pull request is no longer available. Select Refresh.");
        await openWeb(url);
    }
    // The folder check finds which pull request a card links to, so it follows the saved check for missed session changes.
    const setTiming = timing => { folderCheck = timing.reconcileEvery; };
    return { prepare, flags, perform, openReadyPull, setTiming, pullUrl: card => destination(card, infoFor(card))["open-pr"]?.split(/[?#]/, 1)[0] || null,
        // Saved hosts come from the CLI's local account file, not gh auth status, which tests every account over the network:
        // a stalled connection made it run past the time limit and a refused one made it report no accounts.
        // A host whose saved account no longer works then fails its own read, which names the host and the recorded cause.
        readPullHosts: gh ? async () => savedHosts(await readText(join(ghConfigDir(env, platform, home), "hosts.yml"))
            .catch(error => { if (error?.code === "ENOENT") return ""; throw error; })) : null,
        // A batch can be larger than the Windows process argument limit.
        readPullQuery: gh ? (host, query) => runFile(gh, ["api", "graphql", "--hostname", host, "--input", "-"], JSON.stringify({ query })) : null };
}
