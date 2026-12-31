import { createRequire } from "node:module";
import { cp, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { withRenameRetries } from "./rename-retry.mjs";
import { appId, installerGuid } from "./windows-updates.mjs";

const progressLine = 'SendMessage $0 ${WM_SETTEXT} 0 "STR:$(installing)"';

/** Adds the package version to the existing one-click progress label, retaining its localized text outside English. */
export function setupProgressTemplate(source) {
    if (source.split(progressLine).length !== 2) throw new Error("Cannot locate the one-click Setup progress label.");
    return source.replace(progressLine, [
        '${If} $LANGUAGE == ${LANG_ENGLISH}',
        '      SendMessage $0 ${WM_SETTEXT} 0 "STR:Installing ${PRODUCT_NAME} ${VERSION}. Please wait..."',
        '    ${Else}',
        '      SendMessage $0 ${WM_SETTEXT} 0 "STR:$(installing) (${PRODUCT_NAME} ${VERSION})"',
        '    ${EndIf}',
    ].join("\n"));
}

async function setupProgressInclude(stage) {
    const fromBuilder = createRequire(import.meta.resolve("electron-builder"));
    const nsis = join(dirname(fromBuilder.resolve("app-builder-lib/package.json")), "templates", "nsis");
    const include = join(stage, "setup-progress.nsh");
    const quoted = path => `"${path.replaceAll("$", () => "$$")}"`;
    // Keep the stock include order, especially multiUser.nsh, which has the same name as an NSIS library include.
    await cp(nsis, stage, { recursive: true });
    await writeFile(join(stage, "installSection.nsh"), setupProgressTemplate(await readFile(join(nsis, "installSection.nsh"), "utf8")));
    await writeFile(include, `!cd ${quoted(stage)}\n`);
    return include;
}

/**
 * Wraps an already packaged Windows app folder in a Setup.exe and returns its path. Setup.exe installs for the current
 * user without administrator rights, adds Start menu and desktop shortcuts and an Installed apps entry, upgrades an
 * earlier installed copy in place, and leaves Control Tower's settings behind when uninstalled.
 */
export async function buildInstaller({ root, bundle, output, scratch, version, arch, electronVersion }, loadBuilder = () => import("electron-builder")) {
    const { build, Platform, Arch } = await loadBuilder();
    const name = `Control-Tower-${version}-Windows-${arch}-Setup.exe`;
    const include = await setupProgressInclude(join(scratch, "setup"));
    await withRenameRetries(() => build({
        projectDir: root, prepackaged: bundle, publish: "never",
        targets: Platform.WINDOWS.createTarget("nsis", Arch[arch]),
        config: {
            appId, electronVersion, publish: null, directories: { output },
            win: { icon: join(root, "launch", "assets", "control-tower.ico") },
            nsis: { artifactName: name, include, guid: installerGuid, oneClick: true, perMachine: false, deleteAppDataOnUninstall: false },
        },
    }));
    return join(output, name);
}
