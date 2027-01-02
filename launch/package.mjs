import { packager } from "@electron/packager";
import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { buildInstaller } from "./installer.mjs";
import { appId } from "./windows-updates.mjs";
import { nameCrashHelper, packagedFiles } from "./package-files.mjs";
import { withRenameRetries } from "./rename-retry.mjs";
import { buildUpdateChannel } from "./update-releases.mjs";

const exec = promisify(execFile), root = fileURLToPath(new URL("../", import.meta.url));
const target = process.platform, arch = process.env.CONTROL_TOWER_ARCH || process.arch;
if (!["win32","darwin"].includes(target) || !["x64","arm64"].includes(arch)) throw new Error("Build on Windows or Mac for x64 or arm64.");
const output = resolve(process.env.CONTROL_TOWER_OUTPUT || join(root, "out")), scratch = process.env.CONTROL_TOWER_SCRATCH || output;
await mkdir(output, { recursive: true }); await mkdir(scratch, { recursive: true });
const stage = await mkdtemp(join(scratch, "control-tower-package-")), source = join(stage, "source");
try {
    const meta = JSON.parse(await readFile(join(root,"package.json"), "utf8"));
    await mkdir(source);
    await writeFile(join(source, "package.json"), JSON.stringify({ name: meta.name, productName: meta.productName, author: meta.author, version: meta.version,
        type: meta.type, main: meta.main, private: true, updateChannel: buildUpdateChannel(process.env.GITHUB_REF, meta.version) }));
    for (const file of await packagedFiles(root)) {
        await mkdir(join(source, dirname(file)), { recursive: true });
        await cp(join(root, file), join(source, file));
    }
    const [bundle] = await withRenameRetries(() => packager({ dir: source, out: output, tmpdir: stage, platform: target, arch,
        name: meta.productName, executableName: meta.productName, electronVersion: meta.devDependencies.electron, appVersion: meta.version,
        icon: join(root, "launch", "assets", `control-tower.${target === "win32" ? "ico" : "icns"}`),
        appBundleId: appId, asar: true, prune: false, overwrite: true }));
    if (target === "win32") await nameCrashHelper(bundle, meta.productName);
    const zip = join(output, `Control-Tower-${meta.version}-${target === "win32" ? "Windows" : "macOS"}-${arch}.zip`);
    if (target === "darwin") await exec("/usr/bin/ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", join(bundle, "Control Tower.app"), zip]);
    else await exec("tar.exe", ["-a", "-cf", zip, "-C", dirname(bundle), basename(bundle)]);
    console.log(zip);
    if (target === "win32")
        console.log(await buildInstaller({ root, bundle, output, scratch: stage, version: meta.version, arch, electronVersion: meta.devDependencies.electron }));
} finally {
    await rm(stage, { recursive: true, force: true });
}
