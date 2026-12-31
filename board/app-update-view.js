const busyStates = new Set(["checking", "downloading", "verifying"]);
const downloadStates = new Set(["available", "download-failed", "verify-failed", "open-failed"]);

/** Describes the current update state without exposing a download URL or local path. */
export function appUpdatePresentation(info, formatTime = time => new Date(time).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })) {
    const { state, kind, offer, checkedAt, filename, rateLimited, protectionFailed } = info;
    const portable = kind === "portable", version = offer?.version, label = `Version ${version}${offer?.preview ? " preview" : ""}`;
    const cases = {
        idle: ["", ""],
        checking: ["Checking for updates...", ""],
        current: ["Control Tower is up to date.", `${checkedAt ? `Last checked at ${formatTime(checkedAt)}. ` : ""}Control Tower checks once a day and downloads only when you choose.`],
        available: [`${label} is available.`, portable ? "Choose where to save the ZIP. This copy won't change." :
            "Setup can close and reopen Control Tower. It keeps your settings."],
        downloading: [`Downloading version ${version}...`, "Keep About open to finish this download."],
        verifying: ["Verifying the download...", "Keep About open to finish this download."],
        "check-failed": ["Couldn't check for updates.", rateLimited ? "GitHub is limiting requests. Try again later." : "Check your internet connection and try again."],
        "download-failed": ["Couldn't download the update.", portable ? "No ZIP was saved." : "Nothing was installed."],
        "verify-failed": protectionFailed ? ["Couldn't prepare the download.", "Windows couldn't apply its download protection. Control Tower didn't open or save it."] :
            ["Couldn't verify the download.", "The file didn't match GitHub's published copy. Control Tower didn't open or save it."],
        unverified: [`${label} is available, but its download can't be verified.`, "GitHub hasn't provided the information needed to check the file. Try again later."],
        "open-failed": ["Couldn't open Control Tower Setup.", "Windows or your company may have blocked the file. Keep Windows protection on."],
        opened: portable ? ["ZIP saved in the folder you chose.", `Extract ${filename} to a new folder. Choose Quit from Control Tower's icon beside the clock before opening the new copy.`] :
            ["Control Tower Setup was requested.", "Continue in Windows. If you cancel Setup, check for updates to try again."],
    };
    const [title, detail] = cases[state] ?? cases["check-failed"];
    const canDownload = Boolean(offer && downloadStates.has(state)), canCancel = state === "downloading" || state === "verifying";
    return { title, detail, busy: busyStates.has(state), canDownload, canCancel, canCheckAgain: state === "check-failed" || state === "unverified",
        notes: Boolean(offer && (canDownload || canCancel || state === "opened" || state === "unverified")),
        error: state.endsWith("-failed") || state === "unverified",
        downloadLabel: (portable ? "Download ZIP" : "Download and install") + (state === "available" ? "" : " again") };
}

/** Connects About's update controls to the main process through the private window server. */
export function setupAppUpdateView(post, onSupport = () => {}) {
    const get = id => document.getElementById(id);
    const check = get("app-update-check"), result = get("app-update-result"), status = get("app-update-status"), detail = get("app-update-detail");
    const download = get("app-update-download"), cancel = get("app-update-cancel"), retry = get("app-update-retry"), notes = get("app-update-notes");
    const actions = get("app-update-actions"), about = get("about"), feedback = get("app-update-feedback");
    let active = false, info, starting = false, needsCancel = false, failedAction;
    function text(node, value) { if (node.textContent !== value) node.textContent = value; }
    function paint(next) {
        if (!next || typeof next.supported !== "boolean" || (next.supported && typeof next.state !== "string")) throw new Error("Unreadable app update status.");
        if (next.supported && next.revision < (info?.revision ?? 0)) return;
        const supportChanged = info?.supported !== next.supported;
        info = next;
        check.hidden = !info.supported;
        result.hidden = !info.supported;
        if (supportChanged) onSupport();
        if (!info.supported) return;
        const view = appUpdatePresentation(info), focused = document.activeElement;
        result.dataset.state = info.state;
        text(status, view.title); text(detail, view.detail);
        status.classList.toggle("error", view.error);
        check.setAttribute("aria-disabled", String(view.busy));
        download.hidden = !view.canDownload; cancel.hidden = !view.canCancel; retry.hidden = !view.canCheckAgain; notes.hidden = !view.notes;
        actions.hidden = download.hidden && cancel.hidden && retry.hidden && notes.hidden;
        text(download, view.downloadLabel);
        notes.setAttribute("aria-label", `Release notes on GitHub for version ${info.offer?.version ?? ""}`);
        if (!active) return;
        if (focused === download && download.hidden) (view.canCancel ? cancel : status).focus({ preventScroll: true });
        if (focused === cancel && cancel.hidden) (view.canDownload ? download : status).focus({ preventScroll: true });
        if (focused === retry && retry.hidden) check.focus({ preventScroll: true });
    }
    async function send(action, button) {
        const version = info?.offer?.version;
        if (button) { failedAction = undefined; text(feedback, ""); }
        try {
            paint(await post(`app-update/${action}`, action === "notes" || action === "download" ? { version } : {}));
            if (failedAction === action) { failedAction = undefined; text(feedback, ""); }
        } catch {
            if (!info && active && /win/i.test(navigator.userAgentData?.platform || navigator.platform)) {
                check.hidden = result.hidden = false;
                onSupport();
            }
            const message = action === "notes" ? "Couldn't open release notes on GitHub." :
                action === "cancel" ? "Couldn't stop the download." : "Couldn't read the update status. Try again.";
            failedAction = action;
            text(feedback, message);
        }
    }
    function checkNow() {
        if (check.getAttribute("aria-disabled") === "true") return;
        about.scrollTop = 0;
        void send("check", check);
    }
    check.onclick = retry.onclick = checkNow;
    download.onclick = async () => {
        if (starting || !active) return;
        starting = true;
        try { await send("download", download); }
        finally {
            starting = false;
            if (needsCancel) { needsCancel = false; void send("cancel"); }
        }
    };
    cancel.onclick = () => void send("cancel", cancel);
    notes.onclick = event => { event.preventDefault(); void send("notes", notes); };
    return {
        check,
        prime() { if (!info) void send("status"); },
        refresh() { if (active) void send("status"); },
        show(visible) {
            if (visible === active) return;
            active = visible;
            if (active) void send("status");
            else if (starting) needsCancel = true;
            else if (info?.state === "downloading" || info?.state === "verifying") void send("cancel");
        },
    };
}
