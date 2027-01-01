import assert from "node:assert/strict";
import { setImmediate as tick } from "node:timers/promises";
import test from "node:test";
import { appUpdatePresentation, setupAppUpdateView } from "./app-update-view.js";

const offer = { version: "0.1.8", preview: true };

test("the update text distinguishes an installed preview from a saved portable ZIP", () => {
    const installed = appUpdatePresentation({ state: "available", offer, kind: "installed" });
    assert.match(installed.title, /0\.1\.8 preview is available/);
    assert.match(installed.detail, /close and reopen.*keeps your settings/);
    assert.equal(installed.downloadLabel, "Download and install");
    const portable = appUpdatePresentation({ state: "opened", offer, kind: "portable", filename: "Sample Workshop.zip" });
    assert.match(portable.title, /ZIP saved/);
    assert.match(portable.detail, /Sample Workshop\.zip.*Quit/);
    assert.equal(portable.canDownload, false);
    assert.equal(portable.notes, true);
    const current = appUpdatePresentation({ state: "current", checkedAt: 123 }, () => "11:16 AM");
    assert.match(current.detail, /11:16 AM.*downloads only when you choose/);
});

for (const [state, flags, expected] of [
    ["checking", {}, /Checking for updates/],
    ["downloading", {}, /Downloading version/],
    ["verifying", {}, /Verifying/],
    ["opening", { kind: "installed" }, /Windows may ask you to confirm/],
    ["saving", { kind: "portable" }, /The final save can't be canceled/],
    ["check-failed", { rateLimited: true }, /GitHub is limiting requests/],
    ["verify-failed", { protectionFailed: true }, /Windows couldn't apply its download protection/],
    ["unverified", {}, /can't be verified/],
    ["open-failed", {}, /Keep Windows protection on/],
]) {
    test(`the ${state} message names the state and a safe next action`, () => {
        const view = appUpdatePresentation({ state, offer, ...flags });
        assert.match(`${view.title} ${view.detail}`, expected);
        assert.equal(view.canCancel, ["downloading", "verifying"].includes(state));
        if (state === "unverified") assert(view.canCheckAgain && !view.canDownload);
        if (state === "verify-failed" || state === "open-failed") assert.match(view.downloadLabel, /again$/);
    });
}

for (const [kind, title, detail, action] of [
    ["portable", "Couldn't save the ZIP to Downloads.", "No ZIP was saved. Make sure Downloads exists on this computer, isn't a link to another folder, and has free space. Check that you can save files there, then try again.", "Download ZIP again"],
    ["installed", "Couldn't save the temporary installer.", "Nothing was installed. Check that this computer has free space and that Control Tower can write to the folder where it keeps its settings. Then try again.", "Download and install again"],
]) test(`the ${kind} save error gives the approved guidance and lets the user retry`, () => {
    const view = appUpdatePresentation({ state: "save-failed", kind, offer });
    assert.deepEqual([view.title, view.detail, view.downloadLabel], [title, detail, action]);
    assert(view.error && view.canDownload && !view.canCancel);
});

function fixture(t) {
    const elements = new Map(), calls = [];
    const document = { getElementById(id) {
        if (!elements.has(id)) elements.set(id, { id, hidden: false, textContent: "", attrs: {}, dataset: {}, classList: { toggle() {} },
            setAttribute(name, value) { this.attrs[name] = value; }, getAttribute(name) { return this.attrs[name]; },
            focus() { document.activeElement = this; } });
        return elements.get(id);
    } };
    globalThis.document = document;
    t.after(() => { delete globalThis.document; });
    let response = { supported: true, state: "available", kind: "installed", offer, revision: 1 };
    const view = setupAppUpdateView(async (url, body) => { calls.push([url, body]); return typeof response === "function" ? response(url) : response; });
    return { view, document, get: document.getElementById, calls, set: value => { response = value; } };
}

test("leaving About cancels immediately and again after the delayed start reply", async t => {
    const { view, document, get, calls, set } = fixture(t);
    view.prime(); await tick();
    view.show(true); await tick();
    const button = get("app-update-download"), result = get("app-update-result"), saved = Promise.withResolvers();
    set(url => url.endsWith("download") ? saved.promise : { supported: true, state: "available", offer, revision: 3 });
    button.focus();
    const starting = button.onclick();
    view.show(false);
    assert.deepEqual(calls.slice(-2), [["app-update/download", { version: "0.1.8", revision: 1 }],
        ["app-update/cancel", { revision: 1 }]]);
    saved.resolve({ supported: true, state: "downloading", offer, revision: 2 });
    await starting; await tick();
    assert.deepEqual(calls.at(-1), ["app-update/cancel", { revision: 1 }]);
    assert.equal(result.dataset.state, "available");
    assert.equal(document.activeElement, button);
});

for (const state of ["opening", "saving"]) test(`Release notes returns focus to the ${state} status at handoff`, async t => {
    const { view, document, get, set } = fixture(t);
    set({ supported: true, state: "verifying", offer, revision: 1 });
    view.show(true); await tick();
    const notes = get("app-update-notes");
    notes.focus();
    set({ supported: true, state, offer, revision: 2 });
    view.refresh(); await tick();
    assert(notes.hidden);
    assert.equal(document.activeElement, get("app-update-status"));
});

test("a rejected download request explains what could not start", async t => {
    const { view, get, set, calls } = fixture(t);
    view.show(true); await tick();
    set(async url => {
        if (url.endsWith("/download")) throw new Error("Cannot accept request");
        return { supported: true, state: "available", offer, revision: 2 };
    });
    await get("app-update-download").onclick(); await tick();
    assert.equal(get("app-update-feedback").textContent, "Couldn't start the download. Try again.");
    assert.deepEqual(calls.at(-1), ["app-update/cancel", { revision: 1 }]);
});

for (const [action, initialState] of [["download", "available"], ["retry", "check-failed"], ["notes", "available"]]) test(
    `a quiet check keeps the focused ${action} action visible but unavailable until focus leaves`, async t => {
    const { view, document, get, calls, set } = fixture(t);
    set({ supported: true, state: initialState, offer, kind: "installed", revision: 1 });
    view.show(true); await tick();
    const focused = get(`app-update-${action}`), initialLabel = focused.textContent;
    focused.focus();
    set({ supported: true, state: "checking", offer: null, revision: 2, backgroundCheck: true });
    view.refresh(); await tick();
    assert.equal(document.activeElement, focused);
    assert.equal(focused.hidden, false);
    assert.equal(focused.getAttribute("aria-disabled"), "true");
    assert.equal(focused.textContent, initialLabel);
    await focused.onclick({ preventDefault() {} });
    assert(calls.every(([route]) => route === "app-update/status"));
    set({ supported: true, state: "current", offer: null, revision: 3, backgroundCheck: true });
    view.refresh(); await tick();
    assert.equal(document.activeElement, focused);
    assert.equal(focused.hidden, false);
    get("app-update-check").focus();
    focused.onblur(); await tick();
    assert(focused.hidden);
});

test("the retry and notes use private actions and a stale read cannot restore the install button", async t => {
    const { view, document, get, calls, set } = fixture(t);
    set({ supported: true, state: "check-failed", revision: 3 });
    view.show(true); await tick();
    get("app-update-retry").focus();
    set({ supported: true, state: "checking", revision: 4 });
    get("app-update-retry").onclick(); await tick();
    assert.equal(document.activeElement, get("app-update-check"));
    assert.deepEqual(calls.at(-1), ["app-update/check", {}]);
    set({ supported: true, state: "opened", offer, revision: 5 });
    view.refresh(); await tick();
    get("app-update-notes").onclick({ preventDefault() {} }); await tick();
    assert.deepEqual(calls.at(-1), ["app-update/notes", { version: "0.1.8" }]);
    set({ supported: true, state: "available", offer, revision: 2 });
    view.refresh(); await tick();
    assert.equal(get("app-update-download").hidden, true);
    set(async () => { throw new Error("private error"); });
    get("app-update-notes").onclick({ preventDefault() {} }); await tick();
    assert.equal(get("app-update-feedback").textContent, "Couldn't open release notes on GitHub.");
    set({ supported: false });
    view.refresh(); await tick();
    assert(get("app-update-check").hidden && get("app-update-result").hidden);
});

test("a failed first status read on Windows still explains how to retry the check", async t => {
    const { view, get, set, calls } = fixture(t);
    t.mock.getter(globalThis, "navigator", () => ({ platform: "Win32" }));
    get("app-update-result").hidden = get("app-update-check").hidden = true;
    set(async () => { throw new Error("Cannot connect"); });
    view.show(true); await tick();
    assert.equal(get("app-update-result").hidden, false);
    assert.equal(get("app-update-check").hidden, false);
    assert.equal(get("app-update-feedback").textContent, "Couldn't read the update status. Try again.");
    set({ supported: true, state: "checking", revision: 1 });
    get("app-update-check").onclick(); await tick();
    assert.deepEqual(calls.at(-1), ["app-update/check", {}]);
    assert.equal(get("app-update-feedback").textContent, "");
});
