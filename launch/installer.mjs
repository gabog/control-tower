import { join } from "node:path";
import { withRenameRetries } from "./rename-retry.mjs";

// Windows matches notifications to the Start menu shortcut that carries the ID launch/main.mjs gives the running app.
export const appId = "io.github.gabog.controltower";

/**
 * Wraps an already packaged Windows app folder in a Setup.exe and returns its path. Setup.exe installs for the current
 * user without administrator rights, adds Start menu and desktop shortcuts and an Installed apps entry, upgrades an
 * earlier installed copy in place, and leaves Control Tower's settings behind when uninstalled.
 */
export async function buildInstaller({ root, bundle, output, version, arch, electronVersion }) {
    const { build, Platform, Arch } = await import("electron-builder");
    const name = `Control-Tower-${version}-Windows-${arch}-Setup.exe`;
    await withRenameRetries(() => build({
        projectDir: root, prepackaged: bundle, publish: "never",
        targets: Platform.WINDOWS.createTarget("nsis", Arch[arch]),
        config: {
            appId, electronVersion, publish: null, directories: { output },
            win: { icon: join(root, "launch", "assets", "control-tower.ico") },
            nsis: { artifactName: name, oneClick: true, perMachine: false, deleteAppDataOnUninstall: false },
        },
    }));
    return join(output, name);
}
