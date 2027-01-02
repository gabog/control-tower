const busyStates = new Set(["checking", "downloading", "verifying", "saving", "opening"]);
const downloadStates = new Set(["available", "download-failed", "save-failed", "verify-failed", "open-failed"]);

/** Describes the current update state without exposing a download URL or local path. */
export function appUpdatePresentation(info, formatTime = time => new Date(time).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })) {
    const { state, kind, offer, checkedAt, filename, rateLimited, protectionFailed } = info;
    const portable = kind === "portable", version = offer?.version, label = `Version ${version}${offer?.preview ? " preview" : ""}`;
    const cases = {
        idle: ["", ""],
        checking: ["Checking for updates...", ""],
        current: ["Control Tower is up to date.", `${checkedAt ? `Last checked at ${formatTime(checkedAt)}. ` : ""}Control Tower checks once a day and downloads only when you choose.`],
        available: [`${label} is available.`, portable ? "The ZIP goes to Downloads. This copy won't change." :
            "Setup can close and reopen Control Tower. It keeps your settings."],
        downloading: [`Downloading version ${version}...`, "Keep About open to finish this download."],
        verifying: ["Verifying the download...", "Keep About open to finish this download."],
        opening: ["Opening Control Tower Setup...", "Windows may ask you to confirm. Cancel is no longer available here."],
        saving: ["Saving the ZIP...", "The final save can't be canceled."],
        "check-failed": ["Couldn't check for updates.", rateLimited ? "GitHub is limiting requests. Try again later." : "Check your internet connection and try again."],
        "download-failed": ["Couldn't download the update.", portable ? "No ZIP was saved." : "Nothing was installed."],
        "save-failed": portable
            ? ["Couldn't save the ZIP to Downloads.", "No ZIP was saved. Make sure Downloads exists on this computer, isn't a link to another folder, and has free space. Check that you can save files there, then try again."]
            : ["Couldn't save the temporary installer.", "Nothing was installed. Check that this computer has free space and that Control Tower can write to the folder where it keeps its settings. Then try again."],
        "verify-failed": protectionFailed ? ["Couldn't prepare the download.", "Windows couldn't apply its download protection. Control Tower didn't open or save it."] :
            ["Couldn't verify the download.", "The file didn't match GitHub's published copy. Control Tower didn't open or save it."],
        unverified: [`${label} is available, but its download can't be verified.`, "GitHub hasn't provided the information needed to check the file. Try again later."],
        "open-failed": ["Couldn't open Control Tower Setup.", "Windows or your company may have blocked the file. Keep Windows protection on."],
        opened: portable ? ["ZIP saved to Downloads.", `Extract ${filename} to a new folder. Choose Quit from Control Tower's icon beside the clock before opening the new copy.`] :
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
    let active = false, info, starting, failedAction;
    function text(node, value) { if (node.textContent !== value) node.textContent = value; }
    const disabled = node => node.getAttribute("aria-disabled") === "true";
    function paint(next) {
        if (!next || typeof next.supported !== "boolean" || (next.supported && typeof next.state !== "string")) throw new Error("Unreadable app update status.");
        if (next.supported && next.revision < (info?.revision ?? 0)) return;
        const supportChanged = info?.supported !== next.supported;
        info = next;
        check.hidden = !info.supported;
        result.hidden = !info.supported;
        if (supportChanged) onSupport();
        if (!info.supported) return;
        const view = appUpdatePresentation(info), focused = document.activeElement, quiet = info.backgroundCheck;
        result.dataset.state = info.state;
        text(status, view.title); text(detail, view.detail);
        status.classList.toggle("error", view.error);
        check.setAttribute("aria-disabled", String(view.busy));
        for (const [node, visible] of [[download, view.canDownload], [cancel, view.canCancel], [retry, view.canCheckAgain], [notes, view.notes]]) {
            const keepFocus = active && quiet && focused === node;
            node.hidden = !visible && !keepFocus;
            node.setAttribute("aria-disabled", String(!visible));
        }
        actions.hidden = download.hidden && cancel.hidden && retry.hidden && notes.hidden;
        if (view.canDownload) text(download, view.downloadLabel);
        if (view.notes) notes.setAttribute("aria-label", `Release notes on GitHub for version ${info.offer.version}`);
        if (!active || quiet) return;
        if (focused === download && download.hidden) (view.canCancel ? cancel : status).focus({ preventScroll: true });
        if (focused === cancel && cancel.hidden) (view.canDownload ? download : status).focus({ preventScroll: true });
        if (focused === retry && retry.hidden) check.focus({ preventScroll: true });
        if (focused === notes && notes.hidden) (view.title ? status : check).focus({ preventScroll: true });
    }
    async function send(action, body = {}, button) {
        if (button) { failedAction = undefined; text(feedback, ""); }
        try {
            const signal = action === "download" ? AbortSignal.timeout(10000) : undefined;
            paint(await post(`app-update/${action}`, body, signal));
            if (failedAction === action) { failedAction = undefined; text(feedback, ""); }
            return true;
        } catch {
            if (!info && active && /win/i.test(navigator.userAgentData?.platform || navigator.platform)) {
                check.hidden = result.hidden = false;
                onSupport();
            }
            const message = action === "notes" ? "Couldn't open release notes on GitHub." :
                action === "cancel" ? "Couldn't stop the download." : action === "download" ? "Couldn't start the download. Try again." :
                    "Couldn't read the update status. Try again.";
            failedAction = action;
            text(feedback, message);
            return false;
        }
    }
    function stopDownload(revision, button) {
        if (Number.isSafeInteger(revision)) void send("cancel", { revision }, button);
    }
    function checkNow(button) {
        if (disabled(check) || disabled(button)) return;
        about.scrollTop = 0;
        void send("check", {}, button);
    }
    check.onclick = () => checkNow(check);
    retry.onclick = () => checkNow(retry);
    download.onclick = async () => {
        if (starting || !active || disabled(download) || !info?.offer) return;
        const { revision, offer: { version } } = info, request = { revision, cancelled: false };
        starting = request;
        const answered = await send("download", { version, revision }, download);
        starting = undefined;
        if (request.cancelled || !answered) stopDownload(revision);
    };
    cancel.onclick = () => { if (!disabled(cancel)) stopDownload(info?.transferRevision, cancel); };
    notes.onclick = event => {
        event.preventDefault();
        if (!disabled(notes) && info?.offer) void send("notes", { version: info.offer.version }, notes);
    };
    for (const node of [download, retry, notes]) node.onblur = () => queueMicrotask(() => { if (info?.backgroundCheck) paint(info); });
    return {
        check,
        prime() { if (!info) void send("status"); },
        refresh() { if (active) void send("status"); },
        show(visible) {
            if (visible === active) return;
            active = visible;
            if (active) void send("status");
            else if (starting) {
                starting.cancelled = true;
                stopDownload(starting.revision);
            } else if (info?.state === "downloading" || info?.state === "verifying") stopDownload(info.transferRevision);
        },
    };
}
