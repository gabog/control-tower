import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { createRepositoryReader } from "./repository.mjs";
import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);
const url = "https://github.com/example/project.git";
// Git runs without system or personal settings, so only the files these tests write count.
const env = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key))), GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" };
const options = { env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] };
const identity = ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false"];
const hasGit = (() => { try { execFileSync("git", ["--version"], options); return true; } catch { return false; } })();
const skip = !hasGit && "Git is not installed";
const sorted = set => [...set].sort();
let root;

const git = (dir, ...args) => execFileSync("git", ["-C", dir, ...args], { ...options, encoding: "utf8" });
const branch = (dir, name) => git(dir, "update-ref", `refs/remotes/origin/${name}`, "HEAD");
// Creates a repository with one commit and, unless origin is null, an origin.
function repository(name, { origin = url, args = [] } = {}) {
    const dir = join(root, name);
    execFileSync("git", ["init", "-q", "-b", "main", ...args, dir], options);
    git(dir, ...identity, "commit", "-q", "--allow-empty", "-m", "x");
    if (origin) git(dir, "remote", "add", "origin", origin);
    return dir;
}
// The origin address as Git itself reports it: its output without the final line break, or nothing when it fails.
function gitOrigin(dir) {
    try { return execFileSync("git", ["-C", dir, "config", "--local", "--get", "remote.origin.url"], options).toString("utf8").replace(/\n$/, ""); }
    catch (error) { if (typeof error.status !== "number") throw error; return ""; }
}

before(async () => {
    if (!hasGit) return;
    root = await mkdtemp(join(tmpdir(), "control-tower-"));
    env.GIT_CONFIG_GLOBAL = join(root, "empty-config");
    writeFileSync(env.GIT_CONFIG_GLOBAL, "");
});
after(() => root && rm(root, { recursive: true, force: true, maxRetries: 5 }));

test("finds packed and loose origin branches by their exact names without running Git", { skip }, async () => {
    const dir = repository("references"), calls = [];
    branch(dir, "packed/one");
    git(dir, "pack-refs", "--all");
    branch(dir, "loose/one");
    branch(dir, "Topic/Case");
    const wanted = ["packed/one", "loose/one", "Topic/Case", "topic/case", "TOPIC/CASE", "loose", "main", "missing", "../heads/main", "loose//one", "loose/one/"];
    // Git's own list of origin branches. for-each-ref matches names exactly, where show-ref --verify would also
    // find topic/case on a file system that ignores case.
    const listed = new Set(git(dir, "for-each-ref", "--format=%(refname)", "refs/remotes/origin/").split(/\r?\n/).filter(Boolean).map(name => name.slice("refs/remotes/origin/".length)));
    const runFile = (...args) => { calls.push(args); throw new Error("Git ran"); };
    const { origin, branches } = await createRepositoryReader({ git: "git", runFile })(dir, wanted);
    assert.equal(origin, url);
    assert.deepEqual(sorted(branches), wanted.filter(name => listed.has(name)).sort());
    assert.deepEqual(sorted(branches), ["Topic/Case", "loose/one", "packed/one"]);
    assert.deepEqual(calls, []);
});

test("gives the same answer from a subfolder and from a linked worktree", { skip }, async () => {
    const dir = repository("main-worktree"), worktree = join(root, "linked-worktree"), read = createRepositoryReader();
    branch(dir, "packed/one");
    git(dir, "pack-refs", "--all");
    branch(dir, "loose/one");
    git(dir, "worktree", "add", "-q", "--detach", worktree);
    mkdirSync(join(dir, "sub", "deeper"), { recursive: true });
    mkdirSync(join(worktree, "nested"));
    for (const folder of [dir, join(dir, "sub", "deeper"), worktree, join(worktree, "nested")]) {
        const { origin, branches } = await read(folder, ["packed/one", "loose/one", "missing"]);
        assert.deepEqual({ origin, branches: sorted(branches) }, { origin: url, branches: ["loose/one", "packed/one"] }, folder);
    }
});

test("gives no origin when the repository has none", { skip }, async () => {
    assert.deepEqual(await createRepositoryReader()(repository("no-origin", { origin: null }), ["main"]), { origin: null, branches: new Set() });
});

test("gives no origin outside a repository", { skip }, async t => {
    const inside = (() => { try { git(root, "rev-parse", "--git-dir"); return true; } catch { return false; } })();
    if (inside) return t.skip("The temporary folder is inside a repository");
    const plain = join(root, "plain"), read = createRepositoryReader();
    mkdirSync(plain);
    for (const folder of [plain, join(root, "missing", "folder")]) assert.deepEqual(await read(folder, ["main"]), { origin: null, branches: new Set() }, folder);
});

test("notices when Git packs or deletes origin branches", { skip }, async () => {
    const dir = repository("changes"), read = createRepositoryReader();
    const has = async () => sorted((await read(dir, ["a", "b"])).branches);
    branch(dir, "a");
    branch(dir, "b");
    assert.deepEqual(await has(), ["a", "b"]);
    git(dir, "pack-refs", "--all");
    assert.deepEqual(await has(), ["a", "b"]);
    git(dir, "update-ref", "-d", "refs/remotes/origin/a");
    assert.deepEqual(await has(), ["b"]);
    branch(dir, "a");
    git(dir, "pack-refs", "--all");
    git(dir, "update-ref", "-d", "refs/remotes/origin/b");
    assert.deepEqual(await has(), ["a"]);
});

test("asks Git about branches only in a reftable repository, and says when Git is missing", { skip }, async t => {
    try { execFileSync("git", ["init", "-q", "--ref-format=reftable", join(root, "reftable-check")], options); }
    catch { return t.skip("This Git cannot create reftable repositories"); }
    const dir = repository("reftable", { args: ["--ref-format=reftable"] }), calls = [];
    branch(dir, "r/one");
    const runFile = (file, args) => { calls.push(args); return execute(file, args, { env, windowsHide: true }); };
    const { origin, branches } = await createRepositoryReader({ git: "git", runFile })(dir, ["r/one", "r/two", "r/one"]);
    assert.deepEqual({ origin, branches: sorted(branches) }, { origin: url, branches: ["r/one"] });
    assert.deepEqual(calls, ["r/one", "r/two"].map(name => ["-C", dir, "show-ref", "--verify", "--quiet", `refs/remotes/origin/${name}`]));
    assert.deepEqual(await createRepositoryReader()(dir, ["r/one"]), { origin: url, branches: new Set(), needsGit: true });
});

// Each case writes the repository's config file, then checks that Git and the reader both find the expected origin.
const section = '[remote "origin"]\n';
const configs = [
    ["a plain entry", `${section}\turl = ${url}\n`, url],
    ["a whole byte order mark", `\xEF\xBB\xBF${section}\turl = ${url}\n`, url],
    ["part of a byte order mark", `\xEF\xBB${section}\turl = ${url}\n`, ""],
    ["Windows line endings", `[remote "origin"]\r\n\turl = ${url}\r\n`, url],
    ["a carriage return inside the value", `${section}\turl = https://a\rb\n`, "https://a\rb"],
    ["a quoted value", `${section}\turl = "${url}"\n`, url],
    ["quotes around part of the value", `${section}\turl = "https://github.com"/example/project.git\n`, url],
    ["comment characters inside quotes", `${section}\turl = "a ; b # c"\n`, "a ; b # c"],
    ["escapes", `${section}\turl = a\\tb\\\\c\\"d\\be\\nf\n`, "a\tb\\c\"d\be\nf"],
    ["an unknown escape", `${section}\turl = a\\xb\n`, ""],
    ["a continued line", `${section}\turl = https://git\\\nhub.com/x/y\n`, "https://github.com/x/y"],
    ["a continued Windows line", `[remote "origin"]\r\n\turl = https://git\\\r\nhub.com/x/y\r\n`, "https://github.com/x/y"],
    ["a continuation at the end of the file", `${section}\turl = ${url}\\`, url],
    ["whitespace inside the value", `${section}\turl = a  b\t c\n`, "a  b\t c"],
    ["whitespace around the value", `${section}\turl =  \t ${url} \t \n`, url],
    ["spaces before the equals sign", `${section}\turl \t = ${url}\n`, url],
    ["a comment after the value", `${section}\turl = ${url} # note\n`, url],
    ["a comment touching the value", `${section}\turl = ${url};note\n`, url],
    ["comment lines and a comment after the section", `# a\n; b\n[remote "origin"] ; c\n\turl = ${url}\n`, url],
    ["a key with no value", `${section}\turl\n`, ""],
    ["an empty value", `${section}\turl =\n`, ""],
    ["two values, of which Git uses the last", `${section}\turl = https://first.example/a/b\n\turl = ${url}\n`, url],
    ["a later key with no value", `${section}\turl = ${url}\n\turl\n`, ""],
    ["the section repeated", `${section}\turl = https://first.example/a/b\n${section}\turl = ${url}\n`, url],
    ["capital letters in the section and key", `[REMOTE "origin"]\n\tURL = ${url}\n`, url],
    ["capital letters in the remote name", `[remote "Origin"]\n\turl = ${url}\n`, ""],
    ["the old dotted section form", `[remote.ORIGIN]\n\turl = ${url}\n`, url],
    ["an escaped letter in the remote name", `[remote "orig\\in"]\n\turl = ${url}\n`, url],
    ["a tab before the remote name", `[remote\t"origin"]\n\turl = ${url}\n`, url],
    ["a space before the closing bracket", `[remote "origin" ]\n\turl = ${url}\n`, ""],
    ["a line break inside the remote name", `[remote "ori\ngin"]\n\turl = ${url}\n`, ""],
    ["a section header cut off at the end of the file", `${section}\turl = ${url}\n[remote`, ""],
    ["an empty section name", `[]\n${section}\turl = ${url}\n`, ""],
    ["no line break at the end of the file", `${section}\turl = ${url}`, url],
    ["a broken line after the value", `${section}\turl = ${url}\n!\n`, ""],
    ["an unterminated quote", `${section}\turl = "${url}\n`, ""],
    ["a character that keys cannot hold", `${section}\turl_x = ${url}\n`, ""],
    ["a NUL byte inside the value", `${section}\turl = https://a\0b\n`, "https://a"],
    ["a NUL byte that cuts the name short", `[remote "origin.url\0junk"]\n\tx = ${url}\n`, url],
    ["bytes that are not UTF-8", `${section}\turl = https://a\xFFb\n`, "https://a\uFFFDb"],
    ["UTF-8 letters", `${section}\turl = https://caf\xC3\xA9.example/a/b\n`, "https://caf\u00e9.example/a/b"],
];
let configRepository;
for (const [name, text, expected] of configs) {
    test(`reads the origin as Git does: ${name}`, { skip }, async () => {
        configRepository ??= repository("config", { origin: null });
        writeFileSync(join(configRepository, ".git", "config"), Buffer.from(text, "latin1"));
        assert.equal(gitOrigin(configRepository), expected, "Git itself");
        assert.equal((await createRepositoryReader()(configRepository)).origin ?? "", expected);
    });
}
