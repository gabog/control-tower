import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

// Only needed after editing the tower SVG. Ordinary builds use the prepared assets.
const assets = new URL("./assets/", import.meta.url);
const svg = await readFile(new URL("control-tower.svg", assets), "utf8");
const browser = await chromium.launch({ channel: "msedge", headless: true });
let png;
try {
    const page = await browser.newPage({ viewport: { width: 1024, height: 1024 }, offline: true });
    await page.setContent(`<style>html,body{margin:0;background:transparent}svg{display:block}</style>${svg}`);
    png = await page.screenshot({ omitBackground: true });
} finally {
    await browser.close();
}
execFileSync(process.argv[2] || (process.platform === "win32" ? "python" : "python3"), ["-c", `
import io, sys
from pathlib import Path
from PIL import Image
data = sys.stdin.buffer.read()
image = Image.open(io.BytesIO(data)).convert("RGBA")
assets = Path(sys.argv[1])
(assets / "control-tower.png").write_bytes(data)
image.save(assets / "control-tower.ico", sizes=[(n,n) for n in (16,20,24,32,40,48,64,128,256)])
image.save(assets / "control-tower.icns")
`, fileURLToPath(assets)], { input: png, stdio: ["pipe", "inherit", "inherit"] });
