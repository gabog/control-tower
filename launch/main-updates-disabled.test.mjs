import test from "node:test";
import { checkPackagedUpdates } from "./main-updates.test-support.mjs";

test("packaged Windows updates respect the test opt-out", { skip: process.platform !== "win32" }, t => checkPackagedUpdates(t, true));
