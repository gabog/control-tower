import { open, readFile, readdir, realpath, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

// Characters as Git's own config parser classifies them: ASCII only, whatever the user's locale.
const isSpace = c => c === " " || c === "\t" || c === "\n" || c === "\r";
const isLetter = c => (c >= "a" && c <= "z") || (c >= "A" && c <= "Z");
const isKey = c => isLetter(c) || (c >= "0" && c <= "9") || c === "-";
const lower = c => c >= "A" && c <= "Z" ? String.fromCharCode(c.charCodeAt(0) + 32) : c;
const escapes = new Map([["t", "\t"], ["b", "\b"], ["n", "\n"], ["\\", "\\"], ["\"", "\""]]);
const packedRemote = /^[0-9a-f]{40}(?:[0-9a-f]{24})? refs\/remotes\/origin\/([^\r\n]+)/gm;
// Git hands names and values on as C strings, so anything after a NUL byte is lost.
const cString = text => text.split("\0", 1)[0];

async function bytesAt(path, size) {
    const file = await open(path, "r");
    try {
        const buffer = Buffer.alloc(size), { bytesRead } = await file.read(buffer, 0, size, 0);
        return buffer.subarray(0, bytesRead);
    } finally { await file.close(); }
}
const exists = path => stat(path).then(() => true, () => false);

// Git's test for a repository folder: HEAD names a branch or a commit, and the shared folder that commondir points to
// (the folder itself when there is no commondir) holds objects and refs.
async function commonFolder(path) {
    try {
        const head = (await bytesAt(join(path, "HEAD"), 255)).toString("latin1");
        if (!/^ref:[ \t\n\r]*refs\//.test(head) && !/^[0-9a-fA-F]{40}/.test(head)) return null;
        let common = path;
        try {
            const text = await readFile(join(path, "commondir"), "utf8");
            if (!text) return null;
            common = resolve(path, text.replace(/[\r\n]+$/, ""));
        } catch (error) { if (error.code !== "ENOENT") return null; }
        return await exists(join(common, "objects")) && await exists(join(common, "refs")) ? common : null;
    } catch { return null; }
}

// A .git file, as in a linked worktree or a submodule, names the repository folder.
async function linked(file) {
    try {
        const text = await readFile(file, "utf8");
        if (!text.startsWith("gitdir: ")) return null;
        const target = text.replace(/[\r\n]+$/, "").slice(8);
        return target ? await commonFolder(resolve(dirname(file), target)) : null;
    } catch { return null; }
}

// Walks up from the folder as Git does, starting from its real path, which is what Git sees as its working folder.
async function locate(start) {
    let dir = await realpath(start).catch(() => resolve(start));
    for (;;) {
        const dotGit = join(dir, ".git"), info = await stat(dotGit).catch(() => null);
        // Git stops at a .git file it cannot use rather than looking further up.
        if (info?.isFile()) return info.size > 1024 * 1024 ? null : linked(dotGit);
        const found = (info && await commonFolder(dotGit)) || await commonFolder(dir);
        if (found || dirname(dir) === dir) return found;
        dir = dirname(dir);
    }
}

// Matches every part of the name exactly, as Git lists loose references, even where the file system ignores case.
async function loose(common, branch) {
    const parts = branch.split("/");
    if (parts.some(part => !part || part === "." || part === "..")) return false;
    let dir = join(common, "refs", "remotes", "origin");
    if (!(await stat(join(dir, ...parts)).catch(() => null))?.isFile()) return false;
    for (const [index, part] of parts.entries()) {
        const entry = (await readdir(dir, { withFileTypes: true }).catch(() => [])).find(item => item.name === part);
        if (!entry || !(index < parts.length - 1 ? entry.isDirectory() : entry.isFile())) return false;
        dir = join(dir, part);
    }
    return true;
}

// A port of Git's own config file parser (config.c), so a file that Git refuses gives no values here either.
// Returns every entry in order as [name, value], with a null value for a key written without one,
// or null for the whole file when Git would stop with an error.
function parseConfig(bytes) {
    const text = bytes.toString("latin1"), entries = [];
    let at = 0, eof = false;
    function next() {
        if (at >= text.length) { eof = true; return "\n"; }
        const c = text[at++];
        if (c === "\r" && text[at] === "\n") { at++; return "\n"; }
        return c;
    }
    function extended(name, c) {
        do { if (c === "\n") return null; c = next(); } while (isSpace(c));
        if (c !== "\"") return null;
        name += ".";
        for (;;) {
            c = next();
            if (c === "\n") return null;
            if (c === "\"") break;
            if (c === "\\" && (c = next()) === "\n") return null;
            name += c;
        }
        return next() === "]" ? name : null;
    }
    function header() {
        let name = "";
        for (;;) {
            const c = next();
            if (eof) return null;
            if (c === "]") return name;
            if (isSpace(c)) return extended(name, c);
            if (!isKey(c) && c !== ".") return null;
            name += lower(c);
        }
    }
    function parseValue() {
        let out = "", quote = false, comment = false, trim = 0;
        for (;;) {
            let c = next();
            if (c === "\n") return quote ? null : trim ? out.slice(0, trim) : out;
            if (comment) continue;
            if (isSpace(c) && !quote) {
                if (!trim) trim = out.length;
                if (out) out += c;
                continue;
            }
            if (!quote && (c === ";" || c === "#")) { comment = true; continue; }
            trim = 0;
            if (c === "\\") {
                c = next();
                if (c === "\n") continue;
                if (!escapes.has(c)) return null;
                out += escapes.get(c);
            } else if (c === "\"") quote = !quote;
            else out += c;
        }
    }
    // Git skips a whole UTF-8 byte order mark at the start but refuses part of one.
    if (text[0] === "\xEF") {
        if (!text.startsWith("\xEF\xBB\xBF")) return null;
        at = 3;
    }
    let comment = false, section = "";
    for (;;) {
        const c = next();
        if (c === "\n") {
            if (eof) return entries;
            comment = false;
            continue;
        }
        if (comment || isSpace(c)) continue;
        if (c === "#" || c === ";") { comment = true; continue; }
        if (c === "[") {
            const name = header();
            if (!name) return null;
            section = `${name}.`;
            continue;
        }
        if (!isLetter(c)) return null;
        let name = section + lower(c), d = next();
        while (!eof && isKey(d)) { name += lower(d); d = next(); }
        while (d === " " || d === "\t") d = next();
        let value = null;
        if (d !== "\n") {
            if (d !== "=") return null;
            if ((value = parseValue()) === null) return null;
        }
        entries.push([cString(name), value === null ? null : cString(Buffer.from(value, "latin1").toString("utf8"))]);
    }
}

/**
 * Reads a folder's origin address and which of the wanted branches its repository has on origin, from Git's own files.
 * Only repositories that keep references in the reftable format need the Git program, and only to check branches;
 * without it the result says needsGit.
 */
export function createRepositoryReader({ git = null, runFile } = {}) {
    // Branch names listed in each repository's packed-refs file, read again only when that file changes.
    const packed = new Map();
    async function packedNames(common) {
        const now = Date.now();
        for (const [folder, entry] of packed) if (now - entry.used > 10 * 60 * 1000) packed.delete(folder);
        const path = join(common, "packed-refs");
        let info;
        try { info = await stat(path); } catch (error) {
            if (error.code !== "ENOENT") throw error;
            packed.delete(common);
            return new Set();
        }
        const key = `${info.mtimeMs}:${info.size}:${info.ino}`;
        let entry = packed.get(common);
        if (entry?.key !== key) {
            const names = readFile(path, "utf8").then(text => new Set(Array.from(text.matchAll(packedRemote), match => match[1])));
            entry = { key, names, used: now };
            packed.set(common, entry);
            names.catch(() => { if (packed.get(common) === entry) packed.delete(common); });
        }
        entry.used = now;
        return entry.names;
    }
    return async function read(dir, wanted = []) {
        const common = await locate(dir), empty = { origin: null, branches: new Set() };
        if (!common) return empty;
        let bytes;
        try { bytes = await readFile(join(common, "config")); } catch (error) {
            if (error.code !== "ENOENT") throw error;
            bytes = Buffer.alloc(0);
        }
        const entries = parseConfig(bytes) ?? [];
        // Git uses the last value when a key appears more than once.
        const last = name => entries.findLast(([key]) => key === name)?.[1];
        const origin = last("remote.origin.url") ?? null;
        if (!origin) return empty;
        const names = [...new Set(wanted)], branches = new Set();
        try {
            const reftable = last("extensions.refstorage") === "reftable" || Boolean((await stat(join(common, "reftable")).catch(() => null))?.isDirectory());
            if (reftable) {
                if (!git) return { origin, branches, needsGit: true };
                for (const name of names) {
                    const args = ["-C", dir, "show-ref", "--verify", "--quiet", `refs/remotes/origin/${name}`];
                    if (await runFile(git, args).then(() => true, () => false)) branches.add(name);
                }
            } else {
                const inPacked = await packedNames(common);
                for (const name of names) if (inPacked.has(name) || await loose(common, name)) branches.add(name);
            }
        } catch { branches.clear(); }
        return { origin, branches };
    };
}
