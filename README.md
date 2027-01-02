# Control Tower

Control Tower is a desktop app for people working in several GitHub Copilot sessions at once. Open it separately from Copilot. It reads local records, shows outstanding questions at the top, and keeps a separate history of what happened while you were away.

For a new checkout or session, start with the [contributor guide](AGENTS.md), [how we work](docs/process.md), [design decisions](docs/decisions.md), [product requirements](PRODUCT.md), [architecture](ARCHITECTURE.md) and [board design](DESIGN.md). Work is planned and tracked as [GitHub issues](https://github.com/gabog/control-tower/issues), and each pull request into `main` closes one or more of them. The plans in [docs/releases](docs/releases/) record earlier work, such as the [0.1.6 plan](docs/releases/0.1.6.html), and are not updated. **Major stays 0 until Gabo explicitly authorizes the public 1.x.x launch.**

## License and contributions

Control Tower's source code and documentation use the [MIT license](LICENSE). You may use, modify and redistribute them, including commercially, provided you retain the copyright and license notice. Dependencies keep their own licenses.

Repository access is separate from the license. Only the owner, `gabog`, has write access and decides which changes are merged and which releases are published. Others may work in their own forks and propose changes through pull requests; opening a pull request does not grant write access or guarantee acceptance. The package's `private: true` setting prevents accidental publication to npm, not public access on GitHub.

## Install a build

Successful merge builds appear on the repository's [Releases](https://github.com/gabog/control-tower/releases) page as pre-releases. Only the two newest automated `main` pre-releases are retained; automated builds from `release/*` branches stay until Gabo promotes or deletes them. Official releases are kept. Anyone can download them. Each pre-release's notes list the pull requests it adds.

- **Windows installer (recommended):** download `Control-Tower-<version>-Windows-x64-Setup.exe` and run it. It installs Control Tower for you only, without administrator rights, opens it, and adds it to the Start menu, the desktop and **Settings > Apps > Installed apps**. The Setup progress screen shows the version being installed. To upgrade, use **Settings > About Control Tower > Check for updates** or run a newer Setup.exe; Setup offers to close a running copy first and keeps your settings. Uninstalling from **Installed apps** also keeps Control Tower's settings.
- **Windows portable ZIP:** extract the entire `Control-Tower-<version>-Windows-x64.zip`, then double-click `Control Tower.exe`. Keep the files beside it in the same folder.
- **Mac:** use a build for your Mac's processor. Extract the ZIP, move `Control Tower.app` into Applications and open it. No Mac build exists yet: the GitHub workflow builds Windows only, and Mac packaging and actions have never been tested on a Mac. The local packaging command does not sign releases for distribution or submit them to Apple.
- The runtime is included. Recipients do not need Node.js or Rust. The builds are not signed yet, so Windows SmartScreen may warn about Setup.exe, and company policy may block it. Do not turn off security checks to run it.
- On Windows, closing the window normally leaves Control Tower monitoring beside the clock. Click its icon to reopen the board, or choose **Quit** from the icon's menu to stop it. **Quit when the window closes** and **Start when I sign in** are both off at first. Quit fully before opening an earlier version. Removing the application does not remove any Copilot sessions.

On Windows, About checks GitHub quietly after startup if a check is due, then once a day. **Check for updates** works at any time. A background check never downloads, installs or restarts anything. **Download and install** verifies a temporary file before opening Windows Setup and removes it after Setup exits. Leaving About or selecting **Cancel download** stops a download before Setup takes over. Failed and canceled downloads are cleaned up. A portable copy offers **Download ZIP** instead: the verified ZIP goes to Downloads without a prompt or overwriting another file. Extract it to a new folder and **Quit** the running copy before opening the new one. See [how versions are selected](docs/releasing.md#updates-in-settings).

## Using the board

**Needs you** shows requests to answer, not every unfinished conversation. The window title counts outstanding requests. **Notifications** keeps up to 1,000 notifications (see **Keep read notification history for** below). Its exclamation mark means an answer is still needed, not just that an event is unread. A finished turn is not necessarily a finished task.

Open [Settings](docs/ux/settings.md) with the gear on the right. Settings takes the place of the board. Use **Find in Settings** (Ctrl+F) to find a setting by name. In a narrow window, choose a category, then use the back arrow to return to the list. **Close settings** returns to the board without clearing your search or filters.

The board shows the sessions the Copilot app lists. To also see recent Copilot CLI sessions, turn on **Copilot CLI sessions (preview: not fully tested)** in **Settings > Sessions**; those cards carry a **CLI** tag and open only their details. If the Copilot app's records cannot be read, every session shows and Settings explains why the switches cannot hide them. **About Control Tower** gives the Copilot database version that was read, or why it could not be read. A session that Copilot's records list more than once keeps its card but can be opened only from the Copilot app.

**Settings > Window and motion > Visual effects** follows Windows (**Match Windows**) unless you choose **Full** or **Reduced**. Full turns motion on in Control Tower only; it does not change Windows.

Click a session title to open a verified destination or the rest of the card for details. The copy button beside a clickable folder, branch or pull request copies its full destination without opening it. Pinning adds a shortcut in Pinned without removing the session from its status group. New shortcuts appear first. Drag a shortcut within Pinned to set its place. Snoozing or dismissing affects only the board and leaves one card in Snoozed or Dismissed.

Search starts with session titles and ignores capitalization. Press **Ctrl+F** to search titles, or choose **All available text** beside the search box (**Ctrl+Shift+F**) to search card details and recorded user and assistant messages. Matching words are highlighted. Select a message match to see excerpts and their times in session details. From details, **Find in this session** or **Ctrl+F** searches only that session. On a Mac use Command in place of Ctrl.

Filters keeps sessions that belong to any selected Project, at any depth. Select Chats, locations or both to narrow those results. **With PR** includes linked pull requests in any state. **Clear filters** removes restrictions without erasing the query. **Go to a session** (**Ctrl+K**) searches card information without board filters. Go to and Refresh sit beside search or in **More board actions** in a narrow window. Message search reads local event files, not a complete Copilot transcript. Missing or partly readable histories are identified; files, attachments and tool output are not searched. Press Enter in a message search to read the records again.

In **Settings > Alerts and sounds**, Windows users can pick separate sounds for Needs you and Finished, or **None**. Use **Play** beside either choice to preview it. The result stays visible even if the sound list finishes loading afterwards. Needs you alerts start on and Finished alerts start off unless a choice was already saved. Banners and audio are for background events; Windows notification settings can prevent delivery. A missing installed sound shows its file name followed by **(missing)**. A missing sound uses the Windows default. Failed and Stopped are silent. Turning alerts off does not turn off history.

**Session timing** sets the idle archive suggestion (3 days by default), completed turns in Finished (24 hours from completion by default) and new snoozes (1 hour by default). Opening a session or reading its notification does not shorten that period. New work, errors and unanswered requests take priority. Choose **Never** to turn off only the inactivity reason, not the suggestion for a closed or merged pull request. These are suggestions, not archive or delete actions. Use Copilot for those actions. Under **Advanced**, the same section sets how often sessions are checked (1 minute) and fully reread (10 minutes), how long a pull request result is kept (5 minutes) and retried (1 minute), the background command checks, and when Board updates says Still waiting (15 seconds). **Sessions** sets how long inactive Copilot CLI sessions stay visible (3 days). Changes apply without restarting; existing Snooze deadlines stay unchanged.

A session whose own pull request is open and not a draft stays in **Waiting on others** instead of aging into Finished, Quiet or Can be archived, unless it needs you, failed, stopped, is working or is ready for your merge. When a pinned session moves to Needs you, Failed or Stopped, its shortcut keeps its place and gets a coloured mark. A **Ready to merge** row can replace the ordinary card, but never the shortcut or a card in Needs you, Failed, Stopped or Working.

**Alerts and sounds > Keep read notification history for** offers 1, 3, 7 or 30 days or a custom number, with 7 days as the default. Age never removes unread notifications. A fixed maximum of 1,000 applies to all retained notifications, including hidden ones: discard the oldest read items first, then the oldest unread only if necessary. All retained visible items can be reached in Notifications. This changes notification history only, not sessions, board timing or Copilot records.

Select **Live** for the most recent session check. When space is tight, select the status symbol and arrow at the left of the title bar. **Settings > About Control Tower** shows the same information. In **Appearance**, select a preview to apply its theme. The bell's neutral number counts unread notifications. Only its colored exclamation mark means an answer is waiting.

## Troubleshooting

After a startup error, a crash or a freeze, open **Settings > About Control Tower > Troubleshooting on this computer**. Select **Review troubleshooting report** to inspect the problem and any matching performance measurements already saved. If Control Tower can no longer verify the problem or its recovery, it keeps the details on screen. Select **Retry** to check again. The report says when records or measurements are missing. **Show exact file contents** shows the JSON that **Choose save location** will save. Cancelling writes nothing. Nothing is sent anywhere.

Problem recording starts on. **Open problem records folder** is available even when the only records are other errors that do not qualify for a report. The [local logs](docs/diagnostics.md) can include app file names and line numbers. The report excludes those details, session text, titles, prompts, paths and crash dumps. Share only a report you have reviewed, not the folder. A report you save does not expire when the logs do.

**Keep crash dumps on this computer** starts off. A dump can contain private text from memory. Changes to this separate setting take effect after you **Quit** and reopen Control Tower. Closing to the notification area does not stop the app.

## Data and prerequisites

Local histories come from `COPILOT_HOME` (normally `.copilot` in your home folder). The desktop database is optional and is opened read-only. It decides which sessions show. Any database version is read; the read fails only when a table or column Control Tower needs is missing, and About names it. Set `CONTROL_TOWER_DESKTOP_DB` to its full path if stored elsewhere. A local history is not proof that the CLI created it. Where the source is uncertain, use details instead of opening the wrong session. The monitor never starts a competing CLI process.

Preferences and locally remembered activity go in the app's own user-data directory, not in Copilot's home. `CONTROL_TOWER_USER_DATA` overrides that location for a test or a separate profile. Packaged Windows copies can still check for updates with a separate profile. Set `CONTROL_TOWER_DISABLE_UPDATES=1` for offline tests. There is no shared service or usage telemetry. The board listens only on `127.0.0.1`. Do not share its private address, app settings, history or real screenshots.

[Local performance measurements](docs/ux/performance.md) record Control Tower's resource use and operation timings on this computer. About shows **Performance on this computer** for the current window state's last 5 minutes. **Control Tower CPU use** compares the app's measured processes with one logical processor, not the whole computer. It does not measure Copilot. Several processors can work at once, so the value can exceed 100%.

**Record performance on this computer** starts on and preserves a saved off choice. Review the report before saving it through the Save dialog. Confirm **Clear saved measurements** to remove the history, otherwise kept for at most 7 days and 10 MiB. No session text or private identifiers, automatic upload or external telemetry service is included.

Desktop deep links require the Copilot desktop app. Local folder actions use Windows Terminal or Terminal on Mac. Ordinary web links use your external browser. For an existing Windows Edge profile named `Default`, set `CONTROL_TOWER_EDGE_PATH` to the full path of the installed Edge executable. A branch link requires a known Git origin, a tracked branch and a remote check using the existing `gh` sign-in when clicked. Other GitHub Enterprise Server hosts can be allowed by setting `CONTROL_TOWER_GITHUB_HOST` to the exact hostname. No sign-in is started by the monitor.

**Ready to merge** automatically checks your open pull requests on github.com and .ghe.com hosts where the GitHub CLI already has an active signed-in account. Host discovery reads the GitHub CLI's local account file (`hosts.yml` in the CLI's settings folder) for each host's active user, without a network call, refreshing credentials or starting a sign-in; token lines are skipped and never kept. A slow or stalled connection therefore shows as a failed check on the named host, with the timeout as its recorded cause. Set `CONTROL_TOWER_PR_HOST` before starting the app to check only that exact trusted host instead. Other Enterprise Server hosts also require `CONTROL_TOWER_GITHUB_HOST`. Azure DevOps is not supported. The group counts only confirmed requests with auto-merge off; unconfirmed requests have a separate count. Select a pull request title to open it, or a related session name to see its details. The Live dot quietly indicates checking; select Live for progress and any failure explanation. Only failures give Live a warning border and triangle. Existing cards stay in place while checking, with old readiness facts replaced by an explicit unknown status; a successful read can add or remove cards. A failure keeps old records unconfirmed, never ready. Select Refresh to retry. It does not send session names or messages. Linked session pull-request states still come from local records unless the explicit host override enables their live checks.

Session cards put the review and check results inside the pull request mark, including drafts and requests written by someone else. Hover or focus the mark for the facts, or open Details to see reviewers, checks, unresolved comments and auto-merge. The new facts do not change a session's group or how linked pull-request states are used to place it.

## Build from source

Install Node.js 25 or later; the GitHub workflow uses Node 26. One test's stand-in page uses `Uint8Array.fromBase64`, which Node 24 does not have. The app itself runs on the Node inside Electron 45.3.2 (Node 24.22.2), so this applies only to building and testing. Use the existing package registry configured on your machine, then run:

```shell
npm ci
npm test
npm start
npm run package
```

`npm run package` creates the runnable application folder and ZIP in `out/`, which Git ignores. On Windows x64, run `out\Control Tower-win32-x64\Control Tower.exe`. On Windows, the command also wraps that folder in `Control-Tower-<version>-Windows-<arch>-Setup.exe`. On macOS, the application is `out/Control Tower-darwin-<arch>/Control Tower.app`. Keep the whole application folder together. Close an app running from `out/` before rebuilding, because the next build replaces it.

Temporary packaging files stay in the output folder and are removed after the build. `CONTROL_TOWER_OUTPUT` overrides `out/`; `CONTROL_TOWER_SCRATCH` selects a separate temporary packaging folder. Build on a Mac for macOS. Packages include the app and Electron, not tests, local settings or Copilot records. A successful build is not a clean-machine test, signature or permission to publish.

The app icon uses the existing tower symbol. Its editable source and Windows, macOS and window-image assets live in `launch/assets/`. The package command embeds the platform icon; the window loads its PNG from the application package. Only after changing the SVG, run `node launch/render-icon.mjs` from the checkout. This optional command uses installed Microsoft Edge through `playwright-core` and Python with Pillow. Pass the Python executable as its first argument if needed. Normal builds need neither Edge nor Python.

## Rebuilding an app in use

1. Note the full executable path of the copy in use. On Windows, use Task Manager's **Open file location**, or `Get-Process -Name 'Control Tower' | Select-Object Id,Path,MainWindowTitle` in PowerShell. A second launch with the same profile normally brings the existing window forward; it does not prove the new build ran.
2. Choose **Quit** from the Windows notification-area icon and wait for processes from that exact path to exit. Closing the window alone normally leaves the app running. If a file is still locked, recheck its full path and PID. Terminate only a confirmed remaining process from that build if necessary; never stop by name. Do not stop Copilot or delete settings.
3. Run `npm run package`. Launch the new executable from `out/` without test environment overrides, or, for an installed copy, run the new Setup.exe from `out/`. Confirm the full running path, that the board responds, and the version under **Settings > About Control Tower**. Only then remove an obsolete extracted build or ZIP that you intend to discard.

## Versioning

Each merge builds the next patch number, for example **0.1.8**, then **0.1.9**, and so on. The workflow calculates the patch from the merged commit's history and stamps its temporary checkout; it never pushes version commits to `main`. Retrying a commit keeps its number. Do not manually raise the patch for an ordinary change.

Gabo owns major and minor. Major stays **0** until he explicitly requests his chosen **1.x.x** line. Minor or major changes update both manifests in a PR using `npm version <chosen-version> --no-git-tag-version --ignore-scripts`.

Local rebuilds keep the committed starting version. `node launch/version.mjs` shows the history-derived number in a full checkout. About, native metadata and download names all use the stamped manifest version in CI. `CONTROL_TOWER_ARCH` may select `x64` or `arm64`; building for a processor is not testing on it. See [version examples and retries](docs/releasing.md).

## Publishing a Windows release

Every PR into `main` or a release branch runs **Windows test and package**: Node tests, the actual Windows build, a synthetic startup check of the portable ZIP, and installer installation/removal. Gabo reviews the green, up-to-date PR and uses **Squash and merge**. Sessions never merge or push directly to those branches. GitHub refuses direct pushes to `main`; release branches are not protected yet.

After each merge, **Build Windows** publishes both files as a pre-release. It retains only the two newest automated builds from `main`; builds from `release/*` branches remain until Gabo promotes or deletes them. Official releases are untouched, and source tags remain. Temporary workflow copies expire after one day. **Run workflow** still makes an unpublished test build; there is no Publish checkbox.

Only Gabo promotes an official release or authorizes a release branch. The [release guide](docs/releasing.md#when-gabo-is-ready-for-an-official-release) explains the branch cut, the next minor reset and backport PRs. Builds remain unsigned, and no Mac release build is published.

The release job downloads the build's Setup.exe and ZIP unchanged (`skip-decompress: true`), so the published ZIP is the one the checks opened.
