import test from "node:test";
import { checkPackagedUpdates } from "./main-updates.test-support.mjs";

test("packaged Windows updates work in a separate profile", { skip: process.platform !== "win32" }, t => checkPackagedUpdates(t, false));
