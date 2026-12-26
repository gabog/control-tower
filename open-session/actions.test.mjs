import test from "node:test";
import assert from "node:assert/strict";
import { createActions, executable, present, repositoryOf } from "./actions.mjs";
import { createReadyPulls } from "./ready-pulls.mjs";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, posix, resolve, win32 } from "node:path";
import { commandSearch } from "../board/command-search.js";

const card = { id: "041b27bc-2c22-4712-ac4c-e090913b46de", source: "desktop", canOpenDesktop: true,
    localDirectory: resolve("example folder"), branch: "topic/one", pr: { repo: "example/project", number: 7 } };

for (const [label, windows, env, absolutePath] of [
    ["Windows", true, { PATH: "C:\\bin;relative;D:\\other", LOCALAPPDATA: "C:\\local", ProgramFiles: "C:\\apps" }, ["C:\\bin", "D:\\other"]],
    ["Windows without environment variables", true, {}, []],
    ["macOS", false, { PATH: "/bin:relative:/opt/bin" }, ["/bin", "/opt/bin"]]
]) test(`${label}: the command search checks absolute PATH entries and the folders described in Board updates in order`, () => {
    const paths = windows ? win32 : posix, { file, folders } = commandSearch("gh", windows);
    const expected = folders.flatMap(({variable, path}) => {
        if (variable === "PATH") return absolutePath;
        if (!variable) return [path];
        return env[variable] ? [paths.join(env[variable], path)] : [];
    });
    const tried = [];
    executable("gh", windows, env, candidate => { tried.push(candidate); return false; });
    assert.deepEqual(tried, expected.map(dir => paths.join(dir, file)));
});
// reads lists the branches each repository read asked about; pushed lists the branches origin has.
function fake(overrides = {}) {
    const calls = [], branchReads = [], reads = [], pushed = new Set(["topic/one"]);
    const native = createActions({ desktopInstalled: true, extraHost: "", openExternal: value => calls.push(value),
        copyText: value => calls.push(value), launchFile: (file, args) => calls.push([file, ...args]),
        platform: "win32", git: "git", gh: "gh", terminal: "wt", edge: "",
        fileStat: async () => ({ isDirectory: () => true }),
        // Only the GitHub CLI runs as a program. Like gh api with --jq .name, it answers with the branch it was asked about.
        runFile: async (file, args) => {
            if (file !== "gh") throw new Error(`Unexpected program ${file}`);
            branchReads.push(args); return { stdout: `${decodeURIComponent(args[3].split("/branches/")[1])}\n` };
        },
        readRepository: async (dir, wanted) => {
            reads.push([...wanted]);
            return { origin: "git@github.com:example/project.git", branches: new Set([...wanted].filter(branch => pushed.has(branch))) };
        }, ...overrides });
    return { native, calls, branchReads, reads, pushed };
}
for (const raw of ["https://example.net/example/project","https://github.com.evil.example/example/project",
    "https://github.com/example/..","https://github.com@example.net/example/project","ssh://root@github.com/example/project"])
    test(`reject repository outside the intended destination: ${raw}`, () => assert.equal(repositoryOf(raw), null));

test("open a registered desktop session, but not a stale record", async () => {
    const { native, calls } = fake();
    await native.perform(card, "open-session");
    await assert.rejects(native.perform({ ...card, canOpenDesktop: false }, "open-session"));
    assert.deepEqual(calls, [`ghapp://sessions/${card.id}`]);
});
test("copy an inactive known CLI command without launching a process", async () => {
    const { native, calls } = fake(), cli = { ...card, source: "cli" };
    await native.perform(cli, "copy-resume");
    for (const change of [{ live: true }, { remote: true }, { source: "unconfirmed" }]) await assert.rejects(native.perform({ ...cli, ...change }, "copy-resume"));
    assert.deepEqual(calls, [`copilot --resume=${card.id}`]);
});
test("PR and verified remote branch use the actual origin", async () => {
    const { native, calls, branchReads } = fake();
    await native.perform(card, "open-pr"); await native.perform(card, "open-branch");
    await assert.rejects(native.perform({ ...card, branch: "not-pushed" }, "open-branch"));
    await assert.rejects(native.perform({ ...card, pr: { repo: "some/other", number: 7 } }, "open-pr"));
    assert.deepEqual(calls, ["https://github.com/example/project/pull/7","https://github.com/example/project/tree/topic/one"]);
    assert.deepEqual(branchReads, [["api","--hostname","github.com","repos/example/project/branches/topic%2Fone","--jq",".name"]]);
});
test("Open the comment opens only a comment on the session's own linked pull request", async () => {
    const { native, calls } = fake(), comment = "https://github.com/example/project/pull/7#discussion_r55";
    const owned = url => ({ ...card, action: { id: `owner:${url}`, url, owner: true } });
    await native.perform(owned(comment), "open-comment");
    await new Promise(resolve => native.prepare([owned(comment)], resolve));    assert.equal(native.flags(owned(comment)).actions["open-comment"], true, "the button shows once the folder check confirms the pull request");
    for (const bad of [{ ...owned(comment), action: { ...owned(comment).action, owner: false } }, owned("https://github.com/example/project/pull/8#discussion_r55"),
        owned("https://evil.example/example/project/pull/7#discussion_r55"), owned("https://github.com/example/project/pull/7#x y"), { ...card, action: null }])
        await assert.rejects(native.perform(bad, "open-comment"));
    assert.deepEqual(calls, [comment]);
});
test("terminal receives an existing local directory as one argument", async () => {
    const { native, calls } = fake(); await native.perform(card, "open-folder");
    for (const change of [{ remote: true }, { localDirectory: `${card.localDirectory};extra` }, { localDirectory: "relative" }])
        await assert.rejects(native.perform({ ...card, ...change }, "open-folder"));
    assert.deepEqual(calls, [["wt","-w","new","-d",card.localDirectory]]);
});
test("copy buttons use the verified destination without opening or starting anything", async () => {
    const copied = [], deny = () => assert.fail("copy opened the destination");
    const { native, pushed } = fake({ copyText: value => copied.push(value), openExternal: deny, launchFile: deny });
    const pr = "https://github.com/example/project/pull/7?view=résumé%20notes&tab=checks#comment";
    const row = { ...card, branch: "topic/été", localDirectory: resolve("Dossier été"), pr: { ...card.pr, url: pr } };
    pushed.add(row.branch);
    await new Promise(resolve => native.prepare([row], resolve));
    for (const kind of ["copy-folder","copy-pr","copy-branch"]) {
        assert.equal(native.flags(row).actions[kind], true);
        await native.perform(row,kind);
    }
    assert.deepEqual(copied, [row.localDirectory, pr, "https://github.com/example/project/tree/topic/%C3%A9t%C3%A9"]);
    assert.equal(native.pullUrl(row),"https://github.com/example/project/pull/7");
    await assert.rejects(native.perform({ ...row, remote:true }, "copy-folder"));
    await assert.rejects(fake({copyText: async () => { throw new Error("Clipboard unavailable"); }}).native.perform(row,"copy-pr"), /Clipboard unavailable/);
});
test("a second handoff cannot overtake the first", async () => {
    let finish;
    const { native } = fake({ openExternal: () => new Promise(resolve => { finish = resolve; }) });
    const first = native.perform(card, "open-session");
    await assert.rejects(native.perform(card, "open-session"), /already/); finish(); await first;
});
test("a click reuses folder facts gathered for the board in the last minute", async () => {
    let folderGone = false;
    const { native, calls, reads } = fake({ fileStat: async () => ({ isDirectory: () => !folderGone }) });
    await new Promise(resolve => native.prepare([card], resolve));
    await native.perform(card, "open-pr"); await native.perform(card, "open-branch"); await native.perform(card, "open-folder");
    folderGone = true; await assert.rejects(native.perform(card, "open-folder"));
    assert.deepEqual(reads, [["topic/one"]]);
    assert.deepEqual(calls, ["https://github.com/example/project/pull/7", "https://github.com/example/project/tree/topic/one", ["wt","-w","new","-d",card.localDirectory]]);
});
test("the board checks a branch the last check did not cover at once, not a minute later", async () => {
    const { native, reads } = fake(), second = { ...card, branch: "topic/two" };
    await new Promise(resolve => native.prepare([card], resolve));
    assert.deepEqual(native.flags(second).reasons, { "open-branch": "checking" });
    await new Promise(resolve => native.prepare([card, second], resolve));
    assert.deepEqual(native.flags(second).reasons, { "open-branch": "not-pushed" });
    native.prepare([card, second], () => {});
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(reads, [["topic/one"], ["topic/one", "topic/two"]]);
});
test("the folder check that finds a card's pull request follows the saved check interval without a restart", async t => {
    t.mock.timers.enable({ apis: ["Date"] });
    const { native, reads } = fake();
    await new Promise(resolve => native.prepare([card], resolve));
    native.setTiming({ reconcileEvery: 120000 });
    t.mock.timers.tick(60000); native.prepare([card], () => {}); await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(reads, [["topic/one"]], "a longer saved interval keeps the last check for longer");
    native.setTiming({ reconcileEvery: 30000 });
    native.prepare([card], () => {}); await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(reads, [["topic/one"], ["topic/one"]], "a shorter saved interval checks again at once");
});
test("a click on a branch the board has not checked checks it instead of refusing", async () => {
    const { native, calls, reads, pushed } = fake(), second = { ...card, branch: "topic/two" };
    await new Promise(resolve => native.prepare([card], resolve));
    pushed.add("topic/two");
    await native.perform(second, "open-branch");
    assert.deepEqual(reads, [["topic/one"], ["topic/two"]]);
    assert.deepEqual(calls, ["https://github.com/example/project/tree/topic/two"]);
});
test("when a check leaves out a branch the newest board wants, the board checks that branch next", async t => {
    t.mock.timers.enable({ apis: ["Date"] });
    const { native, reads } = fake(), second = { ...card, branch: "topic/two" };
    let boards = 0;
    await new Promise(resolve => native.prepare([card, second], resolve));
    t.mock.timers.tick(60000);
    // One board drops topic/two, so its check leaves it out; the next board wants it again while that check runs.
    native.prepare([card], () => boards++);
    native.prepare([card, second], () => boards++);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(boards, 1);
    assert.deepEqual(native.flags(second).reasons, { "open-branch": "checking" });
    await new Promise(resolve => native.prepare([card, second], resolve));
    assert.deepEqual(native.flags(second).reasons, { "open-branch": "not-pushed" });
    assert.deepEqual(reads, [["topic/one", "topic/two"], ["topic/one"], ["topic/one", "topic/two"]]);
});
const apps = join(process.env.LOCALAPPDATA || "", "Microsoft", "WindowsApps");
const alias = process.platform === "win32" && existsSync(apps) ? readdirSync(apps).filter(n => n.endsWith(".exe")).map(n => join(apps, n)).find(p => !existsSync(p)) : null;
test("a Windows app execution alias such as wt.exe counts as installed", { skip: !alias && "no app alias on this machine" }, () => {
    assert.equal(present(alias), true);
    assert.equal(present(join(apps, "no-such-program.exe")), false);
});
const blocked = [
    ["nothing is blocked once the folder is checked", {}, {}, undefined],
    ["the folder has not been checked yet", {}, {}, { "open-pr": "checking", "open-branch": "checking", "open-folder": "checking" }, false],
    ["the branch was never pushed", {}, { branch: "not-pushed" }, { "open-branch": "not-pushed" }],
    ["the branch name is unsafe", {}, { branch: "-unsafe" }, { "open-branch": "branch-name" }],
    ["the folder was deleted", { fileStat: async () => ({ isDirectory: () => false }) }, {}, { "open-pr": "pr-address", "open-branch": "folder-missing", "open-folder": "folder-missing" }],
    ["the folder is linked to Azure DevOps", { readRepository: async () => ({ origin: "https://dev.azure.com/org/project/_git/repo", branches: new Set() }) }, {}, { "open-pr": "pr-address", "open-branch": "no-github" }],
    ["the repository needs Git to read its branches", { readRepository: async () => ({ origin: "git@github.com:example/project.git", branches: new Set(), needsGit: true }) }, {}, { "open-branch": "no-git" }],
    ["GitHub CLI is missing", { gh: null }, {}, { "open-branch": "no-gh" }],
    ["Windows Terminal is missing", { terminal: null }, {}, { "open-folder": "no-windows-terminal" }],
    ["no terminal app on a Mac", { terminal: null, platform: "darwin" }, {}, { "open-folder": "no-terminal" }],
    ["the session ran on another computer", {}, { remote: true, localDirectory: "", cwd: "/home/someone/project" }, { "open-pr": "pr-address", "open-branch": "remote", "open-folder": "remote" }],
    ["the record does not say which computer ran it", {}, { localDirectory: "", cwd: "C:\\project", executionLocation: "unknown" }, { "open-pr": "pr-address", "open-branch": "unknown-computer", "open-folder": "unknown-computer" }],
    ["the app that ran it is not known", {}, { source: "unconfirmed", localDirectory: "", cwd: "C:\\project" }, { "open-pr": "pr-address", "open-branch": "unknown-app", "open-folder": "unknown-app" }],
    ["the pull request number is missing", {}, { pr: { repo: "example/project" } }, { "open-pr": "pr-number" }],
    ["the session is listed more than once in Copilot's records", {}, { duplicateRecords: true, canOpenDesktop: false }, { "open-session": "duplicate-record" }],
];
for (const [name, options, change, expected, checked = true] of blocked)
    test(`details say why a link cannot open: ${name}`, async () => {
        const { native } = fake(options), shown = { ...card, ...change };
        // The unchanged card keeps a folder on the board, so a check finishes even when the changed card has no folder to check.
        if (checked) await new Promise(resolve => native.prepare([card, shown], resolve));
        assert.deepEqual(native.flags(shown).reasons, expected);
    });
test("the board has words for every reason a link cannot open", () => {
    const words = readFileSync(new URL("../board/app.js", import.meta.url), "utf8").match(/const blockers = \{([\s\S]*?)\};/)[1];
    const codes = new Set(blocked.flatMap(([, , , expected]) => Object.values(expected || {})));
    assert.equal(codes.size, 15);
    for (const code of codes) assert.match(words, new RegExp(`(?:^|[\\s,{])"?${code}"?: "[^"]+"`), `no words for ${code}`);
});
// The shape the GitHub CLI writes: a host per top-level key, saved accounts under users, the active one in user.
const hostsFile = ["github.com:", "    users:", "        first:", "            oauth_token: token-one", "        second:",
    "            oauth_token: token-two", "    git_protocol: https", "    user: second", "    oauth_token: token-two",
    "Sample.GHE.com:\r", "    user: \"third\"\r", "logged-out.ghe.com:", "    users:", "        gone:", "            user: nested",
    "    git_protocol: https", "# comment: ignored", "other.ghe.com: inline", "    user: orphan", ""].join("\n");
const stalled = async () => { throw Object.assign(Error("Command failed"), { killed: true, signal: "SIGTERM" }); };
test("a stalled network cannot stop saved-host discovery: the saved file is read with no program, no network and no token value", async () => {
    const read = [], { native } = fake({ runFile: stalled, env: { GH_CONFIG_DIR: "C:\\gh-config" }, readText: async path => { read.push(path); return hostsFile; } });
    const hosts = await native.readPullHosts();
    assert.deepEqual(hosts, ["github.com", "Sample.GHE.com"]);
    assert.deepEqual(read, [join("C:\\gh-config", "hosts.yml")]);
    assert.doesNotMatch(JSON.stringify(hosts), /token|second|third/);
    assert.equal(fake({ gh: null }).native.readPullHosts, null);
});
for (const [name, env, platform, expected] of [
    ["GH_CONFIG_DIR wins", { GH_CONFIG_DIR: "C:\\a", XDG_CONFIG_HOME: "C:\\x", APPDATA: "C:\\r" }, "win32", join("C:\\a", "hosts.yml")],
    ["XDG_CONFIG_HOME comes next", { XDG_CONFIG_HOME: "C:\\x", APPDATA: "C:\\r" }, "win32", join("C:\\x", "gh", "hosts.yml")],
    ["Windows uses AppData", { APPDATA: "C:\\r" }, "win32", join("C:\\r", "GitHub CLI", "hosts.yml")],
    ["other systems use the home folder", { APPDATA: "C:\\r" }, "linux", join("C:\\home", ".config", "gh", "hosts.yml")]])
    test(`saved-host discovery reads the GitHub CLI's own settings folder: ${name}`, async () => {
        const read = [], { native } = fake({ env, platform, home: "C:\\home", readText: async path => { read.push(path); return ""; } });
        assert.deepEqual(await native.readPullHosts(), []);
        assert.deepEqual(read, [expected]);
    });
test("no saved file means no saved account; an unreadable file stays a discovery failure", async () => {
    const missing = fake({ env: {}, readText: async () => { throw Object.assign(Error("missing"), { code: "ENOENT" }); } });
    assert.deepEqual(await missing.native.readPullHosts(), []);
    const locked = fake({ env: {}, readText: async () => { throw Object.assign(Error("locked"), { code: "EACCES" }); } });
    await assert.rejects(locked.native.readPullHosts(), /locked/);
});
test("a GraphQL query longer than the Windows command line travels as one JSON input", async t => {
    const root = resolve(process.env.CONTROL_TOWER_TEST_SCRATCH ?? "watch-sessions/.test-work");
    await mkdir(root, { recursive: true });
    const folder = await mkdtemp(join(root, "pull-command-"));
    t.after(() => rm(folder, { recursive: true, force: true }));
    await writeFile(join(folder, "api"), `import("node:fs").then(({ readFileSync }) =>
        console.log(JSON.stringify({ args: process.argv.slice(2), input: JSON.parse(readFileSync(0, "utf8")) })));`);
    const query = `query{viewer{login}${" ".repeat(33000)}}`;
    const cwd = process.cwd(), native = createActions({ gh: process.execPath });
    try {
        process.chdir(folder);
        const { stdout } = await native.readPullQuery("example.ghe.com", query);
        assert.deepEqual(JSON.parse(stdout), { args: ["graphql", "--hostname", "example.ghe.com", "--input", "-"], input: { query } });
    } finally { process.chdir(cwd); }
});

test("with a stalled network, Live names each saved host and the recorded timeout instead of a general discovery failure", async () => {
    const { native } = fake({ runFile: stalled, env: { GH_CONFIG_DIR: "C:\\gh-config" }, readText: async () => hostsFile });
    const pulls = createReadyPulls({ readPullQuery: native.readPullQuery, readPullHosts: native.readPullHosts, onChange() {}, now: () => 1000 });
    await pulls.refresh();
    const status = pulls.status();
    assert.equal(status.outcome, "failed");
    assert.deepEqual(status.discovery, { attemptAt: 1000, successAt: 1000, failure: false, cause: "" });
    assert.deepEqual(status.hosts.map(h => [h.name, h.failure, h.cause]), [["github.com", "account", "timeout"], ["sample.ghe.com", "account", "timeout"]]);
    assert.deepEqual(pulls.get().notices.map(n => n.host), ["github.com", "sample.ghe.com"]);
});
