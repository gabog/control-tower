import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { nativeFixture } from "./native-fixture.test-support.mjs";
import { restoreWindow, trackWindow } from "./window-state.mjs";

test("maximized windows restore normal bounds, or a reachable position when the display goes away", async t => {
    const root = await nativeFixture(t), primary = { workArea: { x: 0, y: 0, width: 1000, height: 700 } };
    const secondary = { workArea: { x: -1200, y: 0, width: 1200, height: 900 } };
    let displays = [primary, secondary];
    const screen = { getPrimaryDisplay: () => primary, getAllDisplays: () => displays }, restored = () => restoreWindow(root, screen);
    const bounds = { x: -1100, y: 30, width: 900, height: 800 };
    assert.deepEqual(restored(), { bounds: { width: 1000, height: 700 }, maximized: false });
    let minimized = false;
    const win = Object.assign(new EventEmitter(), { isDestroyed: () => false, isMinimized: () => minimized, isFullScreen: () => false,
        isMaximized: () => true, getNormalBounds: () => bounds });
    trackWindow(root, win, { width: 0, height: 0 }); win.emit("move"); win.emit("close");
    assert.deepEqual(restored(), { bounds, maximized: true });
    minimized = true; win.getNormalBounds = () => ({ x: -32000 }); win.emit("close");
    assert.deepEqual(restored().bounds, bounds);
    displays = [primary]; assert.deepEqual(restored(), { bounds: { width: 900, height: 700 }, maximized: true });
    await writeFile(join(root, "window.json"), "invalid");
    assert.deepEqual(restored().bounds, { width: 1000, height: 700 });
});

for (const maximized of [false, true]) {
    test(`the saved ${maximized ? "maximized" : "normal"} window stays the same size over five scaled restarts`, async t => {
        const root = await nativeFixture(t), path = join(root, "window.json");
        const display = { workArea: { x: 0, y: 0, width: 1664, height: 1062 } };
        const screen = { getPrimaryDisplay: () => display, getAllDisplays: () => [display] };
        const saved = { x: 40, y: 100, width: 1226, height: 803, maximized };
        await writeFile(path, JSON.stringify(saved));
        const grown = { width: 2, height: 4 };
        for (let i = 0; i < 5; i++) {
            const state = restoreWindow(root, screen), { width, height } = state.bounds;
            const win = Object.assign(new EventEmitter(), { isDestroyed: () => false, isMinimized: () => false, isFullScreen: () => false,
                isMaximized: () => state.maximized, getNormalBounds: () => ({ ...state.bounds, width: width + 2, height: height + 4 }) });
            trackWindow(root, win, grown);
            win.emit("close");
            assert.deepEqual(JSON.parse(await readFile(path, "utf8")), saved);
        }
    });
}
