import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { writeFile } from "node:fs/promises";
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
    trackWindow(root, win); win.emit("move"); win.emit("close");
    assert.deepEqual(restored(), { bounds, maximized: true });
    minimized = true; win.getNormalBounds = () => ({ x: -32000 }); win.emit("close");
    assert.deepEqual(restored().bounds, bounds);
    displays = [primary]; assert.deepEqual(restored(), { bounds: { width: 900, height: 700 }, maximized: true });
    await writeFile(join(root, "window.json"), "invalid");
    assert.deepEqual(restored().bounds, { width: 1000, height: 700 });
});
