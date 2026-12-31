import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { buildInstaller, setupProgressTemplate } from "./installer.mjs";
import { appId, installerGuid } from "./windows-updates.mjs";
import { nativeFixture } from "./native-fixture.test-support.mjs";

test("Setup.exe gives its shortcuts the ID the running app gives Windows, so notifications belong to the installed app", async () => {
    const main = await readFile(new URL("./main.mjs", import.meta.url), "utf8");
    const setup = await readFile(new URL("./installer.mjs", import.meta.url), "utf8");
    for (const source of [main, setup]) assert.match(source, /import \{[^}]*\bappId\b[^}]*\} from "\.\/windows-updates\.mjs"/);
    assert.match(main, /setAppUserModelId\(appId\)/);
    assert.match(setup, /config: \{\s*appId,/);
});

test("the one-click installer shows the package version without replacing the installation steps", () => {
    const original = 'before\n    SendMessage $0 ${WM_SETTEXT} 0 "STR:$(installing)"\n    !insertmacro CHECK_APP_RUNNING\nafter';
    const progress = setupProgressTemplate(original);
    assert.match(progress, /Installing \$\{PRODUCT_NAME\} \$\{VERSION\}\. Please wait\.\.\./);
    assert.match(progress, /\$\(installing\) \(\$\{PRODUCT_NAME\} \$\{VERSION\}\)/);
    assert.match(progress, /^before\n.*\n    !insertmacro CHECK_APP_RUNNING\nafter$/s);
    assert.throws(() => setupProgressTemplate("upstream moved the progress line"), /locate/);
    assert.throws(() => setupProgressTemplate(`${original}\n${original}`), /locate/);
});

test("the installer passes the progress include to the existing per-user Setup builder", async t => {
    const root = await nativeFixture(t), version = "0.1.8";
    let options;
    const setup = await buildInstaller({ root, bundle: "sample bundle", output: root, scratch: root, version, arch: "x64", electronVersion: "45.3.2" },
        async () => ({ build: async value => { options = value; }, Arch: { x64: 1 }, Platform: { WINDOWS: { createTarget: (...args) => args } } }));
    const config = options.config;
    assert.equal(config.appId, appId);
    assert.equal(config.nsis.guid, installerGuid);
    assert.equal(config.nsis.perMachine, false);
    assert.equal(config.nsis.deleteAppDataOnUninstall, false);
    assert.equal(options.publish, "never");
    const nsis = await readFile(join(dirname(config.nsis.include), "installSection.nsh"), "utf8");
    assert.match(nsis, /Installing \$\{PRODUCT_NAME\} \$\{VERSION\}\. Please wait/);
    assert.match(nsis, /!insertmacro CHECK_APP_RUNNING/);
    assert.equal(setup, join(root, "Control-Tower-0.1.8-Windows-x64-Setup.exe"));
});
