# Control Tower design decisions

This file records the design decisions behind Control Tower, the desktop board of GitHub Copilot sessions, with the date each one was made and the reason for it. The decisions were made between 18 November and 3 December 2026 in planning conversations that no longer exist, so this file is now the only record of why the app works the way it does. When two entries conflict, the newer decision wins. When you make a new decision, add it under the matching topic with its date, and move the decision it replaces into that topic's "Replaced decisions" list instead of deleting it. Each topic lists the current decisions first, then the replaced decisions, then the options Gabo rejected. Links point to the documents that describe the current behavior.

Topics: Scope and audience; Desktop app and packaging; Board groups and statuses; Cards; Pinned cards; Search and filters; Details; Notifications and alerts; Settings and timing; Board updates and Live; Themes, look and motion; Pull requests and Ready to merge; Copilot CLI sessions; Copilot app records; Privacy and data; Performance; Tests and the pilot; Documents and plans; Release and distribution; Tools outside the repository; Ideas proposed but not built; Source layout.

## Scope and audience

**A board of colorful cards instead of the Copilot app's navigation bar.** Decided 18 November 2026.
Gabo wanted one place that shows every Copilot session as a card, grouped by what the session needs, because the navigation bar of the Copilot desktop app is crowded and does not show which sessions need him. See [PRODUCT.md](../PRODUCT.md).

**Existing tools were not reused.** Decided 18 November 2026.
Gabo reviewed comparable tools before building Control Tower. [AgentEye](https://github.com/JeffSteinbok/agenteye) was rejected because it reads only Copilot CLI files and its README says it is no longer maintained, and [ghc-cli-dashboard](https://github.com/microsoft/ghc-cli-dashboard) was rejected because it only analyzes usage. Some ideas were taken from comparable tools: alerts, snooze or hide, and a Failed group came from tools such as AgentEye, AgentPulse and CrewView (20 November 2026).

**The app only reads.** Decided 18 November 2026.
The first version of the board only reads session records and never changes them. The Copilot app database is opened read-only. See [AGENTS.md](../AGENTS.md) and [README.md](../README.md).

**No model turns.** Decided 18 November 2026.
The board does not use scheduled model turns to find out what sessions are doing, because each turn costs money and makes the Copilot app play a sound.

**A standalone app so colleagues can use it.** Decided 22 November 2026.
The board first ran as a canvas inside the Copilot app. Gabo chose to make it a standalone desktop app so that it works with no canvas or chat open and so that colleagues can use it. A chat connector was left for later. See [PRODUCT.md](../PRODUCT.md).

**The app must work for people other than Gabo.** Decided 23 November 2026; confirmed 24 November 2026.
Features must not depend on Gabo's own machine, accounts or habits. For example, Ready to merge finds "your" pull requests from the account signed in to the repository host, not from a configured user name.

**The repository will become public.** Decided 23 November 2026.
Gabo plans to make the repository public one day. Documents, tests and samples therefore hold no personal data, private paths or internal project names. It became public on 11 December 2026, after its history was rewritten to remove a work email address and internal project names. Workflow runs from outside contributors wait for Gabo's approval.

**Reuse is allowed; repository changes remain the owner's decision.** Decided 5 December 2026.
Gabo chose to allow others to reuse the code while keeping repository write access for himself. He approved preparing the MIT license, which permits commercial use, modification and redistribution with the copyright and license notice retained. Dependencies keep their own licenses. Forks and proposed pull requests do not grant write access. Preparing this license does not authorize a commit, push or change to repository visibility. See [README.md](../README.md#license-and-contributions) and [the license](../LICENSE).

**A Mac version goes to the backlog.** Decided 24 November 2026.
Windows comes first. A Mac version is in the later backlog of the [0.1.6 plan](releases/0.1.6.md), and the release builds cover Windows only (25 November 2026), because there is no Mac to test on.

**Opening and resuming Copilot CLI sessions is out of scope.** Decided 24 November 2026.
Control Tower shows CLI sessions but does not open or resume them in a terminal. Real resume is in the later backlog of the [0.1.6 plan](releases/0.1.6.md).

**Future work goes to GitHub issues and new sessions.** Decided 3 December 2026.
Gabo chose to track future work as GitHub issues in this repository and to start new work from the repository alone, so the repository holds everything a new contributor needs.

### Replaced decisions

**Five lanes became the current groups.** The first plan (18 November 2026) had five lanes. They grew into the groups described under "Board groups and statuses" as new cases appeared.

**The canvas became a standalone app.** On 22 November 2026 the "Open in a separate window" canvas option and the idea of a standalone Edge app window on a second monitor were replaced by the Electron desktop app.

### Rejected

**A static mockup instead of a working board.** Rejected 22 November 2026. Gabo wanted a working board, not a picture of one.

**Features tied to Gabo's own setup.** Rejected 23 November 2026. Anything that only works on Gabo's machine or with his accounts is not accepted.

## Desktop app and packaging

**Electron, not Tauri.** Decided 22 November 2026.
The app uses Electron with plain JavaScript. Electron bundles its own Node runtime, so the people who receive the app do not need to install Node.js or Rust. Gabo rejected Tauri and Rust. See [README.md](../README.md) and [PRODUCT.md](../PRODUCT.md).

**Unzip and run.** Decided 22 November 2026.
The first packages were folders that people unzip and run, with no installer. An installer was added later (see "Release and distribution").

**The title bar merges with the content.** Decided 22 November 2026.
The window has no separate system title bar; the board's own header acts as the title bar. Inner corners are rounded and Windows draws the outer corners of the window (23 November 2026). See [DESIGN.md](../DESIGN.md).

**The header shows only the icon.** Decided 20 November 2026.
The header shows the tower icon without the app name as text.

**Only one copy of the app can run.** Decided 21 November 2026.
Starting Control Tower a second time brings the running window forward instead of opening another copy.

**App icon.** Decided 23 November 2026.
The native icon reuses the board's cyan tower outline (#9cddf5) on a dark rounded tile (#0c1925) with a transparent edge, for Windows and macOS. The ICO file holds the sizes 16, 20, 24, 32, 40, 48, 64, 128 and 256 pixels, and an ICNS file is built too. An optional rebuild command renders the icon with Microsoft Edge and Python with Pillow. The reason is to keep the approved look, stay readable on light and dark desktops, and rebuild it without adding a dependency to the app. Gabo rejected a new symbol, a bare transparent symbol, a manual export described only in prose, and an icon library. See [DESIGN.md](../DESIGN.md) and [README.md](../README.md).

**Windows app ID.** Decided 23 November 2026.
The Windows app ID is io.github.gabog.controltower, because Windows groups the taskbar button and the alerts by this ID.

**No registry or desktop changes.** Decided 23 November 2026.
The app makes no registry changes and changes no desktop settings. A Windows setting that Gabo used on his own machine to work around a display effect (ForceEffectMode=2) is not a requirement for other users. See [DESIGN.md](../DESIGN.md).

**Package folder.** Decided 23 November 2026.
The ignored out folder is both the package destination and the temporary staging folder, following the Electron Packager convention. Packages hold no source or personal data. Gabo rejected a dist folder and numbered build folders. See [README.md](../README.md) and [AGENTS.md](../AGENTS.md).

**Versions.** Decided 23 November 2026.
Versions follow semantic versioning from 0.1.0. Each shared build gets a new patch version, and local rebuilds keep the same version. About shows the version of the running package as a text line read by the local server. Gabo asked for 0.1 and a new version for each shared build. Gabo rejected a new version for every local build, date versions, and passing the version through the main process. See [README.md](../README.md).

**Tower mark in the title bar.** Decided 24 November 2026; changed 2 December 2026.
The tower icon is a focusable element with the image role and one tooltip drawn by the board. Its text is the app name and version, taken from the running package (0.1.6 plan item 7, the app name and version in the title bar). It hides below 560 pixels. The board draws the tooltip because a tooltip drawn by the operating system cannot be reached with the keyboard. Gabo rejected a button, showing the icon on narrow windows, and the operating system tooltip. See [DESIGN.md](../DESIGN.md) and the [0.1.6 plan](releases/0.1.6.md).

**Stack versions.** Recorded 23 November 2026.
The app was built with Electron 45.3.2, @electron/packager 20.3.0 and playwright-core 1.65.1.

### Replaced decisions

**Fixed port.** The board first listened on the fixed port 47823 (date not recorded). It was replaced by a random port and a random path for each launch (22 November 2026), so other programs cannot guess the address.

**Two-row header.** The header first had two rows (date not recorded). On 22 November 2026 it became one row, with layout breakpoints at 760 and 560 pixels.

**Four-tiles icon.** The first icon was four tiles. On 22 November 2026 Gabo replaced it with the tower icon.

**Console write errors.** The original workaround was to start the app detached with `Start-Process`. The app can outlive its console, so `launch/main.mjs` ignores EPIPE (a write to a closed pipe) on standard output and standard error. Other write errors still reach the normal error handler.

### Rejected

**Rust or Tauri.** Rejected 22 November 2026, as described under "Electron, not Tauri".

**Header text.** Rejected 20 November 2026. The header shows only the icon.

**Several copies running at once.** Rejected 21 November 2026.

## Board groups and statuses

**Group order.** Decided 23 November 2026; changed 24 November 2026 and 3 December 2026.
The groups appear in this order: Needs you, Ready to merge, Failed, Stopped, Pinned, Working, Finished, Waiting on others, Status not confirmed, Quiet, Can be archived, then the hidden Snoozed and Dismissed groups (the groups list in board/app.js). Ready to merge comes right after Needs you because action comes first and the group lasts after the session ends. A status is decided in a different order: watch-sessions/cards.mjs checks the lanes in the order needs, failed, stopped, working, unknown, waiting, done, quiet, archive, and Ready to merge comes from readyPlacement in board/board-model.js. Gabo rejected Pinned before Needs you, a Ready to merge chip only, a Ready to merge group inside Needs you, and a ready lane inside cards.mjs. See [DESIGN.md](../DESIGN.md) and [session-transitions.md](ux/session-transitions.md).

**Failed means an error.** Decided 22 November 2026.
A session goes to Failed only when its interruption reason is an error. Any other interruption makes it Stopped.

**Stopped group.** Decided 23 November 2026.
One Stopped group holds sessions that are Interrupted or Paused, with the exact reason on the card. It holds current local sessions that are not archived and not waiting for input. Stopped and Failed hide when empty and make no sound. Gabo chose this in a question card because stopping is neither a failure nor a question. Gabo rejected treating a stop as Failed or Needs you, and one group per label. See [DESIGN.md](../DESIGN.md).

**Quiet replaced Unknown.** Decided 22 November 2026.
Sessions with no recent activity are labelled Quiet instead of Unknown.

**Empty groups.** Decided 23 November 2026.
Needs you, Working, Finished and Waiting on others always show, with a message when empty. The other groups hide when empty, and Pinned is hidden when no card is pinned. While searching or filtering, those four groups stay and say "No matches", and the other groups show only when they have matches, because an empty lane during a search is noise. See [DESIGN.md](../DESIGN.md).

**One status per session.** Proposed 1 December 2026; approved 2 December 2026.
Each session has one current work status, decided by one order of priority: a personal action (except a lone merge), failure, interruption, active work, uncertainty, a manual merge, waiting on others, a recently ended turn, an archive suggestion, then Quiet. The status is decided by who owes the next action on the current revision; when that cannot be decided, the card shows Status not confirmed. Gabo rejected counting comments and treating pinning as a work status. On 21 December 2026 Gabo replaced the 25 November one-place rule: a pin adds a shortcut, not a second status, request or count. See [session-transitions.md](ux/session-transitions.md).

**Quiet before Can be archived.** Decided 2 December 2026.
Quiet comes right before Can be archived, both on the board and in the first-match decision table. A session does not have to pass through Quiet before it can be suggested for archiving, and both archive reasons are excluded from Quiet. See [session-transitions.md](ux/session-transitions.md).

**Waiting on others for the session's own pull request.** Decided 2 December 2026.
A session whose own pull request is confirmed open and not a draft goes to Waiting on others. It never ages into Finished, Quiet or Can be archived. Needs you, Failed, Stopped and Working still take priority. See [session-transitions.md](ux/session-transitions.md).

**Snooze and Dismiss stay.** Decided 2 December 2026.
Snooze and Dismiss remain. A snooze holds until its time; a new request from the session releases a dismissal. See [session-transitions.md](ux/session-transitions.md).

**No archive suggestion for sessions with an automation.** Decided 3 December 2026.
A session with a session automation never gets an archive suggestion for being idle. Child session assignments cannot be detected, so they do not count.

**Duplicate records show Status not confirmed.** Decided 3 December 2026.
A session that the Copilot app lists more than once, and that has no urgent status, shows Status not confirmed with the note "Copilot lists this session more than once". Gabo rejected Quiet for this case.

**Group tooltips.** Decided 23 November 2026; wording added 2 December 2026.
Group tooltips describe what each group holds, and show the durations chosen in Session timing instead of fixed numbers. Stopped has its own tooltip. Later hints include "Newest request first", "Kept near the top", "Review in Copilot" and "Restore to show on the board". The reports do not record who chose these hint words.

**Visible sessions.** Decided 23 November 2026.
The board shows the sessions the Copilot app lists, plus Copilot CLI sessions when that switch is on. Warm-up sessions, sessions with no client and VS Code sessions are hidden: of 2,267 hidden records, 2,129 were warm-up sessions that had appeared as "New session" cards. A card with no title takes its name from the session summary. Gabo rejected showing unlisted sessions that are in use, and a third switch. See [PRODUCT.md](../PRODUCT.md).

**Remote records.** Decided 22 November 2026; wording 24 November 2026.
A card for a session recorded on another computer shows "Remote record" and "Last updated" instead of a live status, because its real state cannot be confirmed from this computer. See [DESIGN.md](../DESIGN.md) and [cards.md](ux/cards.md).

**Finished is measured from the end of the turn.** Decided 24 November 2026; mechanism 3 December 2026.
A session stays in Finished for the chosen number of hours counted from when its turn ended, so the time survives a restart. Cards carry finishedUntil (completion time plus the Finished hours, or zero for system, failed or background turns), and a pure function, settle, picks the non-urgent group each time the board is built. A change to the setting therefore recalculates from the original times. Storing the group was rejected. See [session-transitions.md](ux/session-transitions.md).

### Replaced decisions

**One place per session.** Decided 25 November 2026, replaced 21 December 2026. A session was never in two groups. A pinned session now keeps its shortcut as well as its ordinary place, with one status and one count.

**Pinned after Stopped with no Ready to merge group.** The first group order (23 November 2026) put Pinned after Stopped and had no Ready to merge group. It was replaced on 24 November 2026 by Ready to merge right after Needs you, and the code order was settled on 3 December 2026.

**Unknown.** The label Unknown was replaced by Quiet on 22 November 2026.

**Search showed only groups with matches.** On 23 November 2026 search first opened only the groups with matches. Later that day it was changed so the four main groups stay and say "No matches".

**Interrupted and Paused as separate states.** On 23 November 2026 Interrupted and Paused were merged into Stopped, which makes no sound.

### Rejected

**Group tooltips that only say "shows or hides this group".** Rejected 23 November 2026. Tooltips must say what the group holds.

**Tooltips that are too detailed.** Rejected 23 November 2026. Gabo found some tooltip text too fine-grained to be useful.

**A title-bar click that empties the board.** Rejected 23 November 2026.

## Cards

**The title opens the session and the body opens Details.** Decided 22 November 2026.
Clicking the card title opens the session in Copilot, and clicking the rest of the card opens Details. The separate "Open to answer" action was removed. The pull request and branch open in the browser, and the folder opens a terminal. See [DESIGN.md](../DESIGN.md) and [cards.md](ux/cards.md).

**Same card design in every group.** Decided 23 November 2026.
Pinned and all status groups use the same card design and the same card grid. Gabo approved this and rejected changing only Pinned.

**Card status line.** Decided 23 November 2026.
A card does not repeat its group's status. The function cardStatus(card, group) decides the status line: in Pinned, Snoozed and Dismissed it shows a dot, a status word and "Last updated"; in Needs you it shows Question, Plan approval or Permission in bold; in Stopped it shows Interrupted or Paused in bold; elsewhere it shows "Last updated". Durations moved into Details, and Details has no separate Status fact. The reason is the approved mockup and avoiding repetition. Gabo rejected a time next to the title and a Status fact in Details. See [DESIGN.md](../DESIGN.md) and [cards.md](ux/cards.md).

**Cost and model on the card.** Decided 21 November 2026; confirmed 23 November 2026.
The card shows the session cost in dollars and the model. Cost is computed from total_nano_aiu with 1 AI credit equal to $0.01. Neither the field meaning nor the rate was confirmed against an official source when this was decided.

**Partial cost.** Decided 18 December 2026.
Say "At least" and round down, to cents or one significant digit below a cent. Rounding up would overstate the known amount. Keep a recorded zero distinct from no recorded cost.

**Card footer overflow.** Decided 21 December 2026.
Gabo chose [option B](ux/assets/card-bottom-line.html), replacing the 23 November one-line rule. Wrap only when needed so the location and model stay readable beside a pull request. Gabo rejected hiding the model. Give the model its text width first and keep it with Details on the last line. Leave Ready to merge rows unchanged.

**Board display and recovery.** Decided 18 December 2026; examples approved 21 December 2026.
Gabo chose small grey paths under repeated location names, the failure colour for Clear measurements and "100% means one processor fully busy". The [approved examples](ux/assets/board-display-review.html) also show the short search prompt, sound choices, inset Close outlines, plain drive paths and separate help for a missing GitHub command line and a command that cannot start.

**Session icons.** Decided 24 November 2026.
Each session kind has one outline icon: Project, workspace session, chat and CLI, plus a bent-arrow marker for a child session. Automation and location are shown separately. My Copilot is a named variant of a chat, and the persistent_projects table identifies a Project. A child can be a chat or a workspace, so Gabo rejected a generic child icon and an icon for every combination. Icons are centered on the first line of the title. See [cards.md](ux/cards.md).

**Empty and failed board messages.** Decided 24 November 2026; extended 2 December 2026.
When the Copilot app switch is off and the board is empty, the board says "Copilot app sessions are turned off. Turn them on in Board menu > Sessions." The existing empty and loading messages stay. When the first read fails, the board says "No usable board yet. Check again to retry." The old text was wrong, and the new text is more specific. Gabo rejected "No sessions found" and replacing all the messages. See [DESIGN.md](../DESIGN.md).

**Loading is a board state.** Decided 22 November 2026; changed 23 November 2026.
A loading board appears at once while the first read runs, which cut the time to the first picture from 1,110 ms to 360 ms. Loading was first shown on each card and became one board state on 23 November 2026.

**Stale pull request text.** Decided 2 December 2026.
A card whose pull request facts are out of date says "Status unavailable. Open Board updates for details." Gabo rejected "Open Live".

**Open the comment.** Decided 3 December 2026.
"Open the comment" uses an open-comment board action that opens the same browser as Open pull request, and only when the comment address belongs to the card's own verified pull request. A team request without a link to the person's own comment offers Open pull request instead. The board never opens addresses it has not checked, so a raw link was rejected. See [ARCHITECTURE.md](../ARCHITECTURE.md).

**Snooze wording.** Decided 3 December 2026.
Snooze actions read "Snooze for 15 minutes" and "Snooze until tomorrow", following the mockup.

**Unconfirmed facts in plain sentences.** Decided 22 November 2026.
Facts the app cannot confirm are explained in a plain sentence instead of a "not verified" note.

### Replaced decisions

**One-line card footer.** Decided 23 November 2026, replaced 21 December 2026. Gabo rejected wrapping at the time. Items other than the pull request and Details shrank with an ellipsis to keep the footer on one line.

**Open to answer.** The "Open to answer" action was removed on 22 November 2026 when the card title became the way to open the session.

**Status fact in Details.** Details had a Status fact until 23 November 2026, when the card status line replaced it.

### Rejected

**The star.** Rejected 21 November 2026. The pushpin replaced it (see "Pinned cards").

**"Not verified" notes.** Rejected 22 November 2026, as described under "Unconfirmed facts in plain sentences".

**Too many icons.** Rejected 22 November 2026. Icons are few and consistent.

## Pinned cards

**A pushpin instead of a star.** Decided 21 November 2026.
Cards are pinned with a pushpin icon.

**Pinned uses the card grid; new pins go first.** Decided 23 November 2026.
Pinned uses the same card grid as the other groups. A new pin goes first, and pins can be reordered by dragging. See [pinned.md](ux/pinned.md).

**Pinned and current status.** Decided 21 December 2026.
Gabo approved the [six examples](ux/assets/pinned-in-status-group.html). Keep the saved shortcut and show the ordinary status card so the group no longer omits pinned work. Go to targets the status card, which has no extra mark, or the ready row that replaces it. If search or filters exclude the session, open Details and return to the previous control without clearing them. Only the shortcut has the pushpin, ring, coloured mark, drag action and ready line. Needs you, Failed, Stopped and Working keep their ordinary card even alongside a ready row, including through rechecks and failed reads. Hiding leaves just one hidden card. Each session counts once.

**Pinned change highlight.** Decided 24 November 2026; changed 3 December 2026.
When a pinned card's state changes, it shows a border plus a 3 pixel ring in the new state color, held for 0.5 seconds and faded by 2.2 seconds. It plays once per real change, and once more when the card comes back into view if it was hidden. Since 3 December 2026 the ring plays whenever a pinned card starts or stops needing you, fails or stops. The highlight must be visible with Reduced effects and stay quiet. Gabo rejected a blurred glow, a looping pulse and a badge. See [pinned.md](ux/pinned.md).

**Pinned icon tooltips.** Decided 24 November 2026.
The icons on pinned cards have tooltips. See [pinned.md](ux/pinned.md).

### Replaced decisions

**Pinned cards never leave Pinned.** Decided 2 December 2026, replaced 21 December 2026.
A pinned card stayed in Pinned and counted in its status group's total without appearing there. Gabo rejected moving urgent pins out of Pinned and colouring every mark. He kept the 4px coloured edge and status pill for Needs you, Failed and Stopped despite the detector warning on 3 December. The new rule keeps those marks on the shortcut and restores the ordinary card.

**Pinned cards moved to their attention group.** On 23 November 2026 a pinned card that failed or stopped moved to Failed or Stopped, and on 1 December 2026 a proposal had Needs you, Failed, Stopped and manual merge take a card out of Pinned. Pinned cards were also duplicated in their status group at one point. These were replaced on 2 December 2026 by "Pinned cards never leave Pinned".

**Some state changes skipped the highlight.** Until 3 December 2026 the pinned highlight skipped some state changes; it now plays on every change into or out of Needs you, Failed or Stopped.

## Search and filters

**Search was built, not left as a proposal.** Decided 23 November 2026.
Gabo asked for search to be built in the same release, not written up as a proposal.

**Search opens the groups that have matches.** Decided 22 November 2026.
Groups with matches open while searching (see also "Empty groups").

**Search scope and shortcuts.** Decided 23 November 2026.
Search covers titles by default and opens with Ctrl+F (Cmd+F on a Mac). Ctrl+Shift+F searches all available text. A compact scope button beside the search box shows these choices, and they also appear in menus. Results show counts, limits and removable filters above the groups, one highlighted reason on each card, and a find view in Details with the speaker's role and the local time. Most searches are for names, and the title bar is narrow. Gabo rejected a broad default search, hidden shortcuts, a second dialog and two inputs. See [DESIGN.md](../DESIGN.md) and [README.md](../README.md).

**Message search.** Decided 23 November 2026.
Searching messages reads each session's events.jsonl from the start when asked, with no index, and only for sessions on the board. Rows over 16 MiB are skipped and the result is marked partial. Details shows the last 100 matches. Pressing Enter searches again; there is no automatic search when sessions update. Event records hold roles, text and times, and memory stays bounded. Gabo rejected searching only the inbox, a copy of the database, reading only the end of the file, and searching again on each update. See [watch-sessions/README.md](../watch-sessions/README.md).

**Skipped log start.** Decided 24 November 2026.
The start of a log that the reader skips is searched only for unlisted CLI sessions, so early messages from a person can be found. Results are cached while the file does not change. Reading every transcript in full was rejected.

**Go to a session.** Decided 22 November 2026.
Ctrl+K opens Go to, a command palette for jumping to a session.

**Go to and Refresh beside search.** Decided 24 November 2026.
Go to a session and Refresh sit beside the search box when they fit, and move into a menu when they do not. They are used on the board, so Gabo rejected leaving them in Settings. See [DESIGN.md](../DESIGN.md).

**One Filters button.** Decided 23 November 2026; extended 24 November 2026.
One Filters button covers locations (repository, folder or collection), Chats and With PR, with a separate Project choice, and every selection shows as a removable chip. Several locations match any of them; With PR and status narrow the result. Names are sorted alphabetically for the user's language, ignoring case and accents, with numbers in natural order; selections keep their place, and ties are broken by full path or address, then by record ID. Gabo rejected renaming All projects, three new pills, requiring every location to match, and listing selected items first. See [DESIGN.md](../DESIGN.md) and [README.md](../README.md).

**Filters button shape.** Decided 24 November 2026.
Filters is a 34 pixel icon-only button with a funnel shape (SVG path "M4 6h16M7 12h10M10 18h4") at the right end of the status row, with its tooltip and accessible name kept. Below 720 pixels it stays at the right end. Its panel is a flyout that always opens below the button and shrinks to no less than 160 pixels. Gabo rejected the word Filters next to or instead of the icon, wrapping to the left, and a panel that moves up over the button.

**Project filter.** Decided 24 November 2026; corrected 3 December 2026.
Projects are a separate choice from Locations. Chats and expandable Locations sit under Sessions. Choosing a Project shows the Project's own card and its descendants, and several Projects combine. This follows Copilot's own grouping. The rule that a Project includes its own root card was a bug fix (0.1.6 plan item 2, a chosen Project hid its own card). Gabo rejected grouping Projects with Locations, allowing only one Project, and requiring every Project to match. See [PRODUCT.md](../PRODUCT.md), [cards.md](ux/cards.md) and the [0.1.6 plan](releases/0.1.6.md).

**Location filter identity.** Decided 24 November 2026.
Registered locations are saved by record ID. Folders that are not registered, such as CLI or local folders, are saved by a stable path or repository identity and are not treated as Projects. Old filters keep working. Gabo rejected dropping such folders and merging them by display name. See [ARCHITECTURE.md](../ARCHITECTURE.md).

**Location icons.** Decided 24 November 2026.
Each location has a 16 pixel outline icon for its type, between the check box and the name, with a tooltip that gives the type and the path. Gabo rejected placing the icon after the name and a larger icon.

**With PR filter.** Decided 22 November 2026.
A With PR filter shows only sessions linked to a pull request.

### Replaced decisions

**Project drop-down and With PR check box.** On 23 November 2026 one Filters button with removable chips replaced the project drop-down and the With PR check box.

**Project filter of descendants only.** On 24 November 2026 a chosen Project showed only its descendants. This was replaced by a filter that includes the Project's own card (0.1.6 plan item 2).

### Rejected

**Search left as a proposal.** Rejected 23 November 2026.

**A drop-down that did not line up.** Rejected 23 November 2026.

**The word Filters instead of the icon.** Rejected 24 November 2026.

**A half-done Filters panel.** Rejected 24 November 2026. Gabo asked for the whole design to be built, not parts of it.

## Details

**Details shows the total cost.** Decided 22 November 2026.
Details shows the total cost with a collapsed breakdown and a "?" help button. Gabo removed the invoice disclaimer.

**Details shows the model.** Decided 22 November 2026.
Details shows the model the session used. The selected model and the model of the last response are shown separately. See [DESIGN.md](../DESIGN.md).

**No Archive or Delete.** Decided 22 November 2026.
Details has no Archive or Delete action, because Copilot offers no supported way to do either from outside the app. Archive and delete are in the later backlog of the [0.1.6 plan](releases/0.1.6.md).

**Copy buttons.** Decided 23 November 2026.
A small copy button sits 10 pixels from each clickable path or address in Details and shows "Copied". The button is released as soon as the clipboard call ends. Gabo wanted to copy without opening. He rejected click to copy, a context menu and a fixed 900 ms pause. See [DESIGN.md](../DESIGN.md) and [README.md](../README.md).

**Details scrollbar.** Decided 24 November 2026.
Details reserves space for the scrollbar so the text width does not change. Gabo rejected scrollbars that are always visible or hidden, and scrollbars that shift the text. See [DESIGN.md](../DESIGN.md).

**Recent activity formatting.** Decided 24 November 2026.
Expanded Recent activity in Details shows a safe subset of Markdown: paragraphs, lists, bold, inline code and code blocks. A small text-only parser draws them into fixed elements. Raw HTML and links stay as text, and cards stay plain. The full chat opens in the Copilot app instead. Gabo rejected formatting on cards, clickable links, a Markdown package and an HTML parser. See [ARCHITECTURE.md](../ARCHITECTURE.md) and [watch-sessions/README.md](../watch-sessions/README.md).

**Raw activity text.** Decided 24 November 2026.
Raw activity text stays in memory only, up to 16 KiB per event, and saved notifications keep plain text, so settings never hold a copy of the session. Gabo rejected saving long copies and unbounded transcripts.

**Flyouts are not modal.** Decided 24 November 2026.
Details and Notifications are popovers that do not block the board. They keep dialog elements, the backdrop, Escape, closing on an outside click and returning focus. Settings and Go to stay modal. Flyouts sit over the board and never push or resize it. A modal dialog caused a 561 ms style recalculation of the whole board; after the change the cost went from 567 ms to 251 ms. Gabo rejected blocking dialogs and making room for flyouts on wide windows. See [DESIGN.md](../DESIGN.md).

### Replaced decisions

**Blur behind Details.** Details first had a blurred background. It was dropped on 22 November 2026 because blur behind scrolling content caused pauses over 50 ms.

### Rejected

**The invoice disclaimer.** Rejected 22 November 2026.

**Ugly copy icons.** Rejected 24 November 2026. The copy buttons were redrawn.

## Notifications and alerts

**Notifications replaced Inbox.** Decided 23 November 2026.
A Notifications button with a bell replaced the Board and Inbox tabs. Notifications are listed newest first, a "!" marks a request that is still waiting, and notification settings survive updates. See [DESIGN.md](../DESIGN.md) and [README.md](../README.md).

**Replace Copilot's own alerts.** Decided 23 November 2026.
The goal is that Control Tower's alerts can replace the Copilot app's own alerts, so every sound can be silenced and chosen. Gabo rejected sounds that are not needed.

**Notifications button marks.** Decided 23 November 2026; confirmed 24 November 2026.
The bell shows unread notifications and unanswered requests as separate marks over a history in time order. The unread count is neutral and never red; only the request mark uses the Needs you color, because reading is not answering. Gabo rejected one badge, a red unread count, and an inbox icon. See [DESIGN.md](../DESIGN.md).

**Notification rows.** Decided 23 November 2026.
Notification rows reuse the card status line with a symbol for the source or type, a distinct label for a stop, and a separate history line, so meanings stay the same. A new icon set was rejected.

**Notification visibility.** Decided 23 November 2026.
A notification shows if its card can show, if the Copilot app archived the session, or if it was recorded by version 0.1.2 or later. Hidden entries are marked hidden after a real read and kept apart, and the mark clears when they show again. When the database cannot be read, all entries show. The unread count, the window title count and alerts count only entries that show. Hidden sessions must not leak, and history must never be lost, so Gabo rejected deleting entries and keeping two lists. See [DESIGN.md](../DESIGN.md).

**Notification retention.** Decided 24 November 2026.
Read notifications are kept for 1, 3, 7 or 30 days (7 by default), set in Alerts and sounds. Every kept notification that can show is shown. Unread notifications are never removed for age. One shared limit of 1,000 entries, for shown and hidden entries together, keeps the app fast; at the limit the oldest read entry goes first, then the oldest unread. Gabo approved the wording. He rejected a count limit, expiring unread entries, a separate settings section and a second limit of 1,000 for hidden entries. See [DESIGN.md](../DESIGN.md) and [ARCHITECTURE.md](../ARCHITECTURE.md).

**Keys for removed notifications.** Decided 24 November 2026.
When a notification is removed, its key is kept without text while the source can still replay it, and removed when the source moves on, so it is not imported again as unread. See [ARCHITECTURE.md](../ARCHITECTURE.md).

**Alert start and keys.** Decided 23 November 2026.
Alerts start from the first complete history, and new keys are used up even when alerts are off or the window is active. The app tracks its start time and a bounded set of used history keys, so old events are not replayed when one disappears and comes back. Gabo rejected alerting on unread entries at start and comparing snapshots.

**Finished turn key.** Decided 23 November 2026.
Each confirmed finished turn is kept under its own turn key, so two turns never merge into one notification. System turns, unfinished background jobs and failed turns are ignored. Keeping only the latest turn was rejected.

**Alert defaults.** Decided 23 November 2026.
Needs you alerts are on and Finished alerts are off by default, because the Copilot app already alerts when a turn finishes. Stopped and Failed make no sound. Alerts fire only while Control Tower is not the active window, and clicking an alert opens the session. See [README.md](../README.md).

**Sounds.** Decided 23 November 2026.
A sound can be one of the Copilot app's installed sounds, played from the Copilot folder and never copied, a Windows Media sound, a file the user picks, or None. When a file is missing, a Windows sound plays. Custom files come only through the native file picker. Mapped network drives and links are refused, and the drive type is checked without passing the path to a command, because a drive letter does not prove a file is local. Gabo rejected shipping copies of the sounds, starting a media program, and treating every drive as local. Settings preview each sound (24 November 2026). See [README.md](../README.md) and [PRODUCT.md](../PRODUCT.md).

**Sound preview messages.** Decided 17 December 2026.
An older request for installed sounds could overwrite the result of Play. The [shared message](ux/cards.md#sound-previews) follows the latest user action. Keep filling both lists rather than discarding the choices or making people wait to press Play.

**Native notices.** Decided 23 November 2026.
Windows notices are silent and the app plays one chosen sound per new event, so sounds never double. Choosing and playing alerts go through private app routes that expose only the installed choices or the native picker, and an alert opens a session only through a checked action. The board needs no file access. Gabo rejected two sounds and passing paths from the window. See [ARCHITECTURE.md](../ARCHITECTURE.md).

**Alert content.** Decided 24 November 2026; built in 0.1.5.
The Windows alert title is the session name. The first body line is "<event> · Now: <status label>", for example "Question · Now: Needs you". The second line is a preview of up to 160 characters: the last result for Finished, the question or plan text, or "Permission needed: <tool>". The alert icon is the session type icon. Gabo said the earlier alert was useless and approved this content. He rejected the event as the title, custom notification XML, and wording that names only the action.

**Alert picture.** Decided 24 November 2026; built in 0.1.5.
The alert picture has no dark tile. The type icon is drawn on a clear background in the Windows alert text color: white on dark or accent backgrounds, near-black on light ones. The color comes from the SystemUsesLightTheme value read with reg.exe, and falls back to Electron's nativeTheme flag. Gabo called the black square on orange amateur. He rejected a dark tile, a cyan icon, the logo alone and the Electron flag alone.

**Needs you count in the window title.** Decided 23 November 2026.
The title-bar Needs you button was removed. The Needs you pill stays, and the window title shows the count as "(n)", which is the only alert left when the board is scrolled or filtered. See [DESIGN.md](../DESIGN.md) and [README.md](../README.md).

### Replaced decisions

**Board and Inbox tabs.** The Board and Inbox tabs (22 November 2026) were replaced by Notifications on 23 November 2026.

**300 and 200 notification limits.** On 23 November 2026 the app kept 300 notifications and showed the newest 200, with hidden entries kept apart up to 300. On 24 November 2026 this became the retention setting and one shared limit of 1,000.

**Keep Copilot's alerts.** At first Control Tower was meant to work beside the Copilot app's alerts. On 23 November 2026 the goal became replacing them.

**Earlier alert wording.** A banner with no message text (23 November 2026) and two wording drafts (24 November 2026) were replaced on 24 November 2026 by the alert content above.

### Rejected

**A Needs you button in the title bar.** Rejected 23 November 2026.

**Notifications shown with text and an inbox icon.** Rejected 24 November 2026.

**A red unread count.** Rejected 24 November 2026.

**Alerts with a black tile.** Rejected 24 November 2026.

**Sounds that are not needed.** Rejected 23 November 2026.

## Settings and timing

**Settings replaces the board.** Decided 28 December 2026.
Gabo rejected the tall, narrow dialog and a wider floating panel. He approved the [full-page design](ux/assets/control-tower-settings.html) based on the way Teams changes from two panes to one. Control Tower keeps its title bar above Settings. From 656 px the search and categories sit beside the page. Below that width show the list or the selected section, with Back returning focus to the selected category. Keep Close in the heading. This replaces the menu, modal and content-height decisions below, not the saved choices or command palette. See [Settings and About](ux/settings.md).

**Settings storage.** Decided 23 November 2026.
Settings are stored in Electron's per-user storage, not beside the program, with no cloud sync. Preferences extend the reader settings for each source and are validated. Window size and position are saved separately. Settings survive moving or updating the app, and the window's private address changes at every launch, so Gabo rejected portable or synced settings and browser local storage. See [ARCHITECTURE.md](../ARCHITECTURE.md) and [README.md](../README.md).

**Window restore.** Decided 23 November 2026.
The app saves and restores window size, position and maximized state in a small profile file, fits them to the work area, uses a default position when the saved one is off screen, and restores them before the board loads. On scaled displays, Electron can add pixels to the requested window size. The app measures that difference before maximizing and subtracts it when saving so it does not accumulate across restarts. Gabo rejected saving filters only and saving in the reader settings. See [ARCHITECTURE.md](../ARCHITECTURE.md).

**First frame.** Decided 23 November 2026.
The saved theme and close preference are loaded before the first scan so the first frame is correct. Node tests use a mocked Electron boundary instead of the live app. Reading on the main thread and starting the live app in tests were rejected.

**Start when I sign in.** Decided 23 November 2026.
Preference changes are validated and saved in order. The Windows sign-in change is checked before saving and undone on failure, and changes to Windows are refused from other profiles or from runs that are not packaged, because only an explicit change in the installed app may change Windows. Gabo rejected applying the setting again at every start. See [README.md](../README.md).

**Settings recovery.** Decided 23 November 2026.
When one saved field cannot be read, the other valid fields are recovered one by one and the damaged setting is reported without quoting its value, so one bad value does not erase other choices. Resetting the whole file was rejected.

**Settings backup.** Decided 24 November 2026.
A private backup holds window bounds, preferences, the notification switch, the theme, pins and saved filters, with no notification text, history or Copilot records. Copying the whole profile was rejected.

**Timing settings exist.** Decided 23 November 2026.
Timing settings were added so a person can change how long sessions stay in each group.

**Every timing can be changed.** Decided 2 December 2026.
A person can change every duration for session status, card visibility and checks of session or pull request status from Settings. Existing settings are kept. This is part of 0.1.6 plan item 9 (how cards move between status groups). See the [0.1.6 plan](releases/0.1.6.md).

**Session timing section.** Decided 23 November 2026 to 3 December 2026.
One Session timing section applies to the whole board. Ordinary durations come first (Finished, archive suggestion, snooze), then an Advanced heading (session checks, pull requests, background commands and Board updates, including the checks for missed session changes and full rereads). CLI visibility sits in Sessions, and notification history sits in Alerts and sounds. Each row shows "Default X" and its range. The inactivity setting has a Never option. Changes apply without a restart, and "Restore timing defaults" resets them all and uses a quiet button style. The section scrolls with no nested scroll box. A timer must not hide a request, users can turn off suggestions based on age, and a nested scroll box traps the mouse wheel. Gabo rejected settings per session, a fixed list, a check box for Never, one panel, plain inputs and nested scrolling. See [DESIGN.md](../DESIGN.md), [README.md](../README.md) and [session-transitions.md](ux/session-transitions.md).

**Timing keys.** Decided 2 December 2026; changed 3 December 2026.
The function timingSettings(saved) in watch-sessions/timing.mjs reads optional saved timing keys with bounds and with defaults equal to the old fixed values: fullReread 600000, reconcileEvery 60000, pullLifetime 300000, pullRetry 60000, backgroundInterval 30000, backgroundFresh 90000, backgroundRetry 30000, backgroundRetryMax 240000 (milliseconds), stillWaiting 15000, and cliVisibleDays 3. Gabo rejected values hard-coded in each module, a count of cycles and values without bounds. See [DESIGN.md](../DESIGN.md) and [refresh-timing.md](ux/refresh-timing.md).

**Timing controls are lists.** Decided 3 December 2026.
Timing controls are drop-down lists with the mockup's preset choices. A saved value outside the presets shows as an extra choice. Default snooze offers 15 minutes, 1 hour, 4 hours and Until tomorrow. Custom Finished, archive and snooze values are limited to 365 days, and larger saved values show "(saved)". Free number inputs and no limit were rejected.

**Timing errors.** Decided 3 December 2026.
Three error messages explain timing pairs that do not fit together. A mistyped Custom value keeps the number and shows the error. A value the server rejects closes Custom and shows the saved value with the reason. Escape cancels. Restore saves the timing first, then the other preferences, with one message. A generic message and always resetting were rejected. See [session-transitions.md](ux/session-transitions.md).

**Timing rows module.** Decided 3 December 2026.
board/timing-rows.js holds the table of timing rows and their checks, and app.js only draws and saves them, so the rules can be tested.

**Timing application.** Decided 3 December 2026.
A full reread runs when the check time added since the last full read reaches fullReread. There is no timer per card: the regular check moves cards within one minute. A missing pull request is retried alone after the retry delay. The worker follows the board timing and passes it to the pull request readers, and the check for missed changes restarts when its value changes. With default values this matches the old behavior. Gabo rejected triggers based on the clock or on a count, timers per card, and failing the whole batch.

**Timers that stay fixed.** Decided 3 December 2026.
The folder and branch check in open-session/actions.mjs follows "Check for missed session changes". These stay fixed and are not settings: the 10-minute removal of packed-refs data, the 1-minute age clock, command time limits and the inbox entry limit, because they do not decide status.

### Replaced decisions

**Settings live in a menu.** Decided 22 November 2026.
Settings moved into a menu opened from a gear, the Board menu, which stays on the right (23 November 2026). Gabo chose a menu plus a command palette, and did not choose an icon rail. See [DESIGN.md](../DESIGN.md).

**Settings dialog.** Decided 24 November 2026.
The gear opens Settings, a dialog inside the app with categories on the left and settings on the right, like the Copilot app's settings. Sessions holds the two source switches. Window and motion holds Visual effects next to Animate card moves. Each section name has a 16 pixel outline icon (globe, bell, clock, list, window, info). Appearance shows previews of the three themes. Gabo pointed to the Copilot app's settings and approved the mockups. He rejected a full page, a flyout, text only and a theme drop-down. The reports disagree on one point: report three describes Settings as a separate fixed-size window, while the later decision record says Gabo rejected a separate operating system window in favor of a dialog. The dialog is what was built. See [DESIGN.md](../DESIGN.md) and [themes.md](ux/themes.md).

**Settings fit the selected section.** Decided 21 December 2026.
Settings keeps its width, its top edge 13 pixels below the window top, its title, its close button and its category list in every section. Its height follows the selected section, between the height of the category list and the window height minus 13 pixels at the top and bottom, and a taller section scrolls inside it. The bottom edge moves at once, with no animation. Inactive sections are not displayed. The category list is as wide as its longest name, so "Window and motion" stays on one line. On 3 December 2026 Gabo called the tall, mostly empty panel ugly, long and inelegant ([issue 4, Settings fits its content instead of filling the window with empty space](https://github.com/gabog/control-tower/issues/4)); on 21 December 2026 he approved the [mockup](ux/assets/settings-fits-content-2026-12-21.html) and this rule. One shared height for the three short sections was considered and not recommended. See [DESIGN.md](../DESIGN.md) and [themes.md](ux/themes.md).

**The ⋯ menu.** The first menu, opened with ⋯, became the gear Board menu on 23 November 2026.

**Settings as a flyout.** On 24 November 2026 Settings was first a flyout; later that day it became the Settings dialog.

**Settings keep one size.** From 24 November 2026 Settings was sized from all six sections placed in one CSS grid cell, with the inactive sections invisible and inert, so the frame never changed size; About was the tallest section. Gabo called a Settings window that changes size "horrible". From 3 December 2026 a section could scroll at 981 pixels wide only when the dialog already filled the window height; Gabo rejected fixed pixel sizes, measuring with JavaScript, shrinking About and named exceptions. On 21 December 2026 this became Settings fit the selected section.

**Theme drop-down.** The theme drop-down was replaced by theme previews on 24 November 2026.

**Never as a check box.** On 23 November 2026 the Never choice for inactivity was a check box. On 3 December 2026 it became a choice in the list.

**fullEvery.** On 2 December 2026 the full reread was set by fullEvery, a count of check cycles. On 3 December 2026 it became fullReread in milliseconds.

**Folder and branch caches fixed at 60 seconds.** On 3 December 2026 these caches were first fixed at 60 seconds, then made to follow "Check for missed session changes" the same day.

**Only Session timing may scroll.** Early on 3 December 2026 only the Session timing section could scroll. Later that day this became the rule that any section may scroll only when the dialog fills the window height.

**Refreshes every 3 and 30 seconds.** The first plan checked file times every 3 seconds and read everything every 30 seconds, sending updates by server-sent events. On 23 November 2026 this became a check for missed changes every minute and a full reread every 10 minutes, with a worker thread watching files. See [ARCHITECTURE.md](../ARCHITECTURE.md).

### Rejected

**A Settings window that changes size.** Rejected 24 November 2026. On 21 December 2026 Gabo approved a narrower version of it: only the bottom edge moves, while the width, top edge, title, close button and category list stay still. See Settings fit the selected section.

**The menu panel design.** Rejected 24 November 2026. Gabo gave the menu panel design a very low grade, and the Settings dialog replaced it.

**A title with a close X.** Rejected 24 November 2026 for the Settings design.

## Board updates and Live

**Live stays visible.** Decided 22 November 2026.
The Live indicator stays visible in the header.

**Checking banner became a hint.** Decided 24 November 2026.
The banner shown while checking was replaced by a small hint. See [refresh-timing.md](ux/refresh-timing.md).

**Board updates panel.** Decided 24 November 2026; approved 25 November 2026.
Routine pull request progress shows in the Live control and in an anchored Board updates panel with a muted checking ring. Failure detail sits in the panel, and only its button gets a warning border and triangle. Hovering over Live shows a summary, and a click opens the details. The only action is the existing refresh of everything, plus a local explanation and a copy button. The panel has a fixed place and does not change the board layout, and failures need readable details and a retry. Gabo rejected an inline banner, an overlay, hover only, and invented retry, pause or sign-in buttons. This is 0.1.6 plan item 1 (the Live indicator explains its status). See [DESIGN.md](../DESIGN.md), [board-updates.md](ux/board-updates.md) and the [0.1.6 plan](releases/0.1.6.md).

**Board updates rules location.** Decided 2 December 2026.
The rules live in a "Board updates" section of DESIGN.md after the title bar; board-updates.md keeps the status and a pointer. See [DESIGN.md](../DESIGN.md).

**Board updates module.** Decided 2 December 2026.
A pure module, board/board-updates.js, builds the label, tip, rows and copy text, so it can be tested with node --test. The copy text starts "Control Tower board updates", and the mockup's example words are not used. Strings inside app.js were rejected.

**Board updates states.** Decided 2 December 2026.
"Updates failed" shows only when a session failure and a GitHub failure happen together; otherwise the button says "Check updates". A recovered message follows Check again. The 15 seconds before "still waiting" come from the saved stillWaiting value. The mockup is the source of the words, filled with real data. Gabo rejected showing only the most severe case, keeping example words, and showing a disabled source as a problem. See [DESIGN.md](../DESIGN.md).

**Live control size and panel.** Decided 2 December 2026; changed 3 December 2026.
The Live control keeps 12 pixel header text, the app's chevron and a fixed width of 152 pixels, or 148 pixels under 560 pixels. The panel is a popover under the control, with a width of 410 pixels or the window width minus 16, whichever is smaller. It is as tall as its content, up to the space below, with a fixed header and a footer of at most 44 percent. A click outside closes it without taking focus. The control matches its neighbors and its width never changes. Gabo rejected a modal, a drawer and a fixed height. See [DESIGN.md](../DESIGN.md).

**Hover summary.** Decided 2 December 2026.
The hover summary has its own element and timers (350 ms to show, 250 ms to hide) instead of the shared tooltip. It stays while the pointer is over it and never shows while the panel is open. A touch tap opens the panel; only mouse and pen get the summary. See [DESIGN.md](../DESIGN.md).

**Colors come from theme tokens.** Decided 2 December 2026.
Mockup colors map to theme tokens: errors use --failed, warnings --archive, healthy states --done, and the panel --popover, --border and --float-shadow. Check again uses the accent fill. Literal colors were rejected. See [DESIGN.md](../DESIGN.md).

**Reconnecting and recovery marks.** Decided 2 December 2026.
A board that arrives over the update stream clears Reconnecting and Invalid; an HTTP reply to Check again does not. The recovered mark clears on a new problem, the next Check again or closing the panel. A connection failure stays until stream data arrives. See [DESIGN.md](../DESIGN.md).

**About shows update times.** Decided 2 December 2026.
About shows the saved timing sentence and the time of the last session read instead of the scan time, because a scan time does not prove the read succeeded. The panel's Copilot records detail reuses the records note from About.

**Read-state records.** Decided 2 December 2026.
The GitHub read state is published as board.pullStatus (discovery, and for each host the attempt time, success time, failure, cause, outcome, check time and lifetime) and board.sessionRead (attempt time, success time and failure), so the pull request contract stays the same. Adding fields to each item was rejected.

**Failure causes.** Decided 2 December 2026.
A failure is recorded as a timeout only when a time limit stopped the read, as authentication only for HTTP 401 or an authentication message, as denied only for HTTP 403 or a "forbidden" message, and otherwise as a generic failure. Only the actual cause is recorded, so guessing a sign-in failure was rejected. See [DESIGN.md](../DESIGN.md).

**Account read warning.** Decided 3 December 2026.
Live no longer says that reading GitHub accounts failed when the command worked later (0.1.6 plan item 3). The cause was that the GitHub command line's account status command checks every saved account; the fix reads the account file instead (see "Pull request host discovery"). Item 3 is checked by unit tests and the real read path in Node, with no new pilot check. See the [0.1.6 plan](releases/0.1.6.md).

**Checking ring motion.** Decided 24 November 2026.
The checking ring rotates with Full effects and stays still with Reduced effects.

### Replaced decisions

**Refresh timing panel.** On 24 November 2026 a refresh timing panel opened from the Live indicator and About. Later that day it was replaced by the Board updates panel. [refresh-timing.md](ux/refresh-timing.md) keeps its status "Implemented with a note" by decision (25 November 2026).

**Live width 132 and 128 pixels.** On 2 December 2026 the Live control was 132 pixels wide, or 128 pixels on narrow windows. On 3 December 2026 it became 152 and 148 pixels.

### Rejected

**The Live tooltip.** Rejected 24 November 2026. The hover summary and the Board updates panel replaced it.

## Themes, look and motion

**Three themes.** Decided 19 November 2026.
The board has three themes: Light, Dark and Cool Breeze. They were restyled after the Impeccable design review. See [themes.md](ux/themes.md) and [DESIGN.md](../DESIGN.md).

**Glass look.** Decided 19 November 2026.
A glass look replaced solid colors. It stays bright but not neon. Gabo rejected solid colors and neon.

**Mission control look with few icons.** Decided 22 November 2026.
The look is sci-fi mission control, with few icons used the same way everywhere. Gabo rejected a stiff look.

**Canvas look restored.** Decided 22 November 2026.
After a redesign that looked like an airport display, Gabo restored the look of the original canvas.

**No blur behind scrolling cards.** Decided 22 November 2026.
Blur is not used behind scrolling cards, because it caused pauses over 50 ms. Only the menu and the command palette keep it. See [DESIGN.md](../DESIGN.md).

**Visual effects setting.** Decided 23 November 2026.
Visual effects has three choices: Match Windows (the default), Full and Reduced. Animate card moves is a separate switch. Match Windows follows the Windows animation setting. Gabo asked for this after the board was slow over Remote Desktop, and Reduced was made the default on his Cloud PC (24 November 2026). See [DESIGN.md](../DESIGN.md) and [motion.md](ux/motion.md).

**Subtle motion.** Decided 23 November 2026.
Motion must be subtle, noticed out of the "corner of my eye", in Gabo's words. See [motion.md](ux/motion.md).

**Card moves.** Decided 24 November 2026.
When a card changes group, it lifts, travels and lands over 350 ms, then shows a 320 ms highlight. There is no limit on the number of cards that move together. Gabo rejected a 240 ms move and a limit of three cards. See [motion.md](ux/motion.md).

**Scroll anchor.** Decided 3 December 2026.
When cards move above the visible part of the board, the board keeps the card the person is looking at in place, so the view does not jump. The old rule jumped by 4,239 pixels in one test. This is 0.1.6 plan item 4 (the board jumps when a card moves while scrolled down). See [motion.md](ux/motion.md) and the [0.1.6 plan](releases/0.1.6.md).

**Design review fixes.** Decided 3 December 2026.
After the design review on 3 December 2026, Gabo approved these fixes: expand triangles on collapsible sections, one scroll area, thin scrollbars, a busy button that keeps full contrast, and a "1 run" tile. See [review-process.md](ux/review-process.md).

### Replaced decisions

**Airport look.** The airport display look was dropped on 22 November 2026.

**Glide with a glow.** Card moves first glided with a glow (23 November 2026), then took 240 ms, and on 24 November 2026 became the 350 ms lift, travel and land.

**Solid colors.** Solid colors were replaced by the glass look on 19 November 2026.

### Rejected

**Solid colors and neon.** Rejected 19 November 2026.

**A stiff look.** Rejected 22 November 2026.

**The airport look.** Rejected 22 November 2026.

**Scrollbars that shift text.** Rejected 24 November 2026.

## Pull requests and Ready to merge

**Ready to merge group.** Decided 23 November 2026; changed 24 November 2026 and 21 December 2026.
Ready to merge holds the person's own pull requests that do not use auto-merge and can be merged now, with icons for approval and checks. It is its own group, right after Needs you. A ready row never replaces the shortcut in Pinned or a Needs you, Failed, Stopped or Working card. Approvals show as "Approved (2)" with the number of approvals. The reason given in the decision record is that only Gabo can merge his own pull requests; report three adds that the group must not be tied to one person, so it works for any signed-in user. See [DESIGN.md](../DESIGN.md) and [PRODUCT.md](../PRODUCT.md).

**Ready to merge count.** Decided 24 November 2026.
The Ready to merge count includes only confirmed pull requests. A separate count shows unconfirmed ones. Gabo rejected one combined count.

**Unknown readiness is never ready.** Decided 25 November 2026.
A pull request whose state is not known is never shown as Ready to merge. This rule is a bullet in PRODUCT.md under Capabilities and Constraints, not a separate Invariants section, which Gabo rejected. See [PRODUCT.md](../PRODUCT.md).

**Own pull requests.** Decided 24 November 2026; confirmed 3 December 2026.
Own pull requests are found from the signed-in account and the viewerDidAuthor field, not from a configured user name, which Gabo rejected.

**Pull request host discovery.** Decided 3 December 2026.
Ready to merge uses existing GitHub access on github.com and .ghe.com hosts only. It finds hosts by reading the user lines of the GitHub command line's hosts.yml file, never the tokens. The CONTROL_TOWER_PR_HOST variable can limit which hosts are read. It never uses Azure DevOps and never starts a new sign-in; the Azure DevOps command line is never called, because it can open a sign-in window (24 November 2026). See [README.md](../README.md) and [ARCHITECTURE.md](../ARCHITECTURE.md).

**Readiness rules.** Decided 24 November 2026.
Readiness reads the merge decision, the checks and each reviewer's latest opinion. Gabo rejected a fixed number of reviews.

**Ready pull request identity.** Decided 24 November 2026.
Each ready pull request has a 64-character ID, and the board opens it through the route POST api/ready-pull/open.

**Ready to merge placement.** Decided 24 November 2026; changed 3 December 2026 and 21 December 2026.
A ready pull request is shown once, with confirmed rows first. When its status needs checking again, its row stays in place. This does not remove local work or the Pinned shortcut. See the [0.1.6 plan](releases/0.1.6.md) and the 21 December 2026 decision on pinned cards.

**A ready row keeps its place while checked again.** Decided 2 December 2026; confirmed 3 December 2026.
While a ready pull request is checked again, or after a failed refresh, its row keeps its place in Ready to merge. It is marked unconfirmed and is not counted. Commit 303ddaa8697ba750306e17693085d279feed0e49, "Match the documents to the ready pull request recheck behavior", matched the documents to this. See [DESIGN.md](../DESIGN.md).

**The app's own pull request state counts.** Decided 3 December 2026.
The pull request state that the Copilot app records counts as confirmed. While the board checks, the row says "Checking the pull request...".

**Pull request marks on session cards.** Decided 21 December 2026.
The review word and check symbol sit inside the existing mark, with a divider before the symbol. Drafts and other people's linked pull requests also get the marks. Unresolved comments appear in the tooltip and Details only. The marks never change a card's group, and a number-only mark keeps its state colour. Only the Pinned shortcut shows the ready mark and its rechecks; its second card follows the ordinary group's rule. Gabo approved the [mockup](ux/assets/pull-request-marks-2026-12-21.html) and one pull request to build it and [Settings fit the selected section](#settings-and-timing) together.

**Review facts.** Decided 3 December 2026; changed 21 December 2026.
The own pull request read keeps facts for every open pull request, including drafts, without adding calls for non-drafts. If the board shows linked pull requests from other people on a signed-in host, it reads up to 40 in one extra call per host per refresh. The explicit linked reader supplies the same facts for its host without that extra call. A failed linked read does not change Ready to merge.

**Comment owner.** Decided 2 December 2026; refined 3 December 2026.
A rule decides who must answer a pull request comment. When the board cannot tell, it says "Check who must answer this comment". See [session-transitions.md](ux/session-transitions.md).

**Review states.** Decided 3 December 2026.
Cards show review states such as "Changes requested by <reviewer>" and "Review requested". The author's own order of reasons is kept, and read sequence numbers decide which facts are newest. See [session-transitions.md](ux/session-transitions.md).

**Clipboard permission.** Decided 3 December 2026.
The app allows only the clipboard-sanitized-write permission.

**With PR and Ready to merge.** Decided 24 November 2026.
Ready to merge appears only in its own group and not as a filter.

### Replaced decisions

**Review facts only from the own pull request read.** On 3 December 2026 the board kept the existing read and added no call. On 21 December Gabo added a batched read for other people's linked pull requests.

**Ready to merge as a card label.** Ready to merge was first a label on cards, then a place inside Needs you, and on 24 November 2026 became its own group.

**A ready card in two groups.** On 24 November 2026 a design critique showed a ready card in both Ready to merge and Finished. The same day this was changed so the card appears only in Ready to merge.

**Approved yes or no.** Approval was first shown as yes or no; on 24 November 2026 it became "Approved (2)".

**Host variable, then account status.** Ready to merge was first off until CONTROL_TOWER_PR_HOST was set (24 November 2026). It then used the GitHub command line's account status command (24 November 2026). On 3 December 2026 it became the hosts.yml read, with the variable kept as a limit. Report two describes this as one step to automatic discovery; the decision record shows the three steps.

**A rechecked pull request leaves Ready to merge.** Until 3 December 2026 a pull request being checked again was taken out of Ready to merge. It now keeps its place.

**Unconfirmed sessions kept their place.** Early on 3 December 2026, unconfirmed sessions kept their own place on the board; about half an hour later this was changed so they are shown once, by their Ready to merge row.

## Copilot CLI sessions

**CLI preview switch.** Decided 23 November 2026; refined 24 November 2026.
Copilot CLI sessions are an optional preview, off by default and labelled Preview. Only CLI sessions that the Copilot app does not list get the CLI tag, the Preview mark and an Agency tag when found, and they open Details only. Such a session shows when a person wrote in it and it is running or was active in the last 3 days. Gabo rejected the label "alpha", showing every CLI session and tagging every card from the CLI client. See [README.md](../README.md) and [PRODUCT.md](../PRODUCT.md).

**Agency detection.** Decided 23 November 2026.
The reader scans the first 128 KB of events.jsonl, plus later lines, to find whether a session was started with Agency. Gabo rejected reading the whole file and a 64 KB limit.

**Finding a person's message.** Decided 24 November 2026.
The CLI reader finds a message from a person across long logs, so long sessions are not hidden.

### Replaced decisions

**A CLI tag on every CLI card.** On 23 November 2026 every card from the CLI client had a CLI tag. Later that day the tag was limited to unlisted CLI sessions.

### Rejected

**A CLI switch that shows nothing.** Rejected 24 November 2026.

**A vague answer about CLI sessions.** Rejected 24 November 2026. Gabo wanted a clear rule for which CLI sessions show.

## Copilot app records

**Sources.** Decided 18 November 2026.
The reader uses workspace.yaml, the end of events.jsonl, lock files, and the inbox as a cross-check. The Copilot app database is optional and read-only. Records are combined only when their identity agrees. See [ARCHITECTURE.md](../ARCHITECTURE.md).

**Any database version.** Decided 23 November 2026.
The database is read by column name, with no version limit, so newer versions of the Copilot app keep working. About says "Copilot app records". Duplicate records keep their card. See [ARCHITECTURE.md](../ARCHITECTURE.md).

**Visibility filter step.** Decided 23 November 2026.
The visibility filter runs in the reader's publish step, and only when the database read succeeded.

**Project ancestry.** Decided 24 November 2026.
The reader works out which Project each session belongs to.

**Detached shells count.** Decided 24 November 2026.
Shell commands launched detached count as running jobs.

**Sessions open through ghapp links.** Decided 18 November 2026.
Sessions are opened through ghapp:// links handled by the Copilot app. Opening a session must reach the right session (0.1.6 plan item 6). Gabo approved checking item 6 with his own app and a throwaway chat (3 December 2026). See the [0.1.6 plan](releases/0.1.6.md).

**Extended folder paths.** Decided 3 December 2026.
A local folder written with the extended path prefix is no longer reported as missing (0.1.6 plan item 8). See the [0.1.6 plan](releases/0.1.6.md).

### Replaced decisions

**Database version limit.** The reader first refused database versions above 218 (23 November 2026). Later that day it was changed to read by column with no limit.

## Privacy and data

**Keep problem records local.** Decided 28 December 2026.
For [issue 1, Keep local crash and freeze records on this computer](https://github.com/gabog/control-tower/issues/1), Gabo approved one reviewed troubleshooting report instead of sharing the raw logs proposed in the issue. It uses only permitted problem fields and saved performance intervals from the same recording run and build. A different run or an unclean exit alone does not explain a crash. Recording starts on, independently of Performance. Local error records may include only app file names and line numbers from a stack. The report contains neither. See [local problem records](diagnostics.md).

**Crash dumps are a separate choice.** Decided 28 December 2026.
A dump may contain private text. Gabo chose a separate opt-in, off by default, not a side effect of recording problems. Electron cannot stop its reporter once started, so changes apply after Quit and reopen. Dumps stay on this computer and are never part of either report.

**Only local access.** Decided 18 November 2026.
The local server listens only on 127.0.0.1. The app makes no model calls and sends no telemetry. See [ARCHITECTURE.md](../ARCHITECTURE.md).

**Telemetry plan.** Decided 23 November 2026.
Telemetry moved to issue 1, "Telemetry for diagnostics, performance and feature use". The first phase is local diagnostics. Later, optional Sentry and Aptabase reporting would stay off until the person agrees. Gabo rejected hosted reporting first, Off as the only default, Azure Monitor, PostHog and running his own server.

**No personal data in the repository.** Decided 23 November 2026.
Because the repository will be public, mockups use made-up names such as Sample.Workshop and Kit, and a filter problem is described without the real project name (3 December 2026). Work in progress was pushed with made-up names (3 December 2026). Gabo rejected removing examples. See [AGENTS.md](../AGENTS.md).

### Rejected

**A message search copy of the database.** Rejected 23 November 2026, as described under "Message search".

## Performance

**Name the app and the processor scale.** Decided 28 December 2026.
Gabo found that the percentage in About looked like a share of the whole computer. The title is now "Control Tower CPU use" and the text below the value is "Relative to one logical processor, not the whole computer". This replaces the earlier explanation without changing the calculation. The app cannot derive an exact total in CPU seconds from averages over different sample counts. See [Processor and memory](ux/performance.md#processor-and-memory).

**Loading board first.** Decided 22 November 2026.
The board appears in a loading state while the first read runs, cutting the time to the first picture from 1,110 ms to 360 ms.

**About shows timings.** Decided 23 November 2026.
About shows how long the board took to start and to read.

**Content visibility.** Decided 24 November 2026.
Groups use the CSS rule content-visibility:auto, which brought a measured step down to 49 ms. See [performance.md](ux/performance.md).

**Local measurements.** Decided 30 November 2026; refined 3 December 2026.
The app records processor, memory and time use locally (0.1.6 plan item 10). It is on by default, samples every 5 seconds, writes summaries every 60 seconds, keeps 7 days and at most 10 MiB, holds at most 1 MiB in memory before writing, and can export JSON. Files are named perf-<start ms>-<n>.jsonl. Gabo rejected external analytics, SQLite and making it opt-in only. See [performance.md](ux/performance.md) and the [0.1.6 plan](releases/0.1.6.md).

**Measurement fixes.** Decided 3 December 2026.
The main loop delay (loop.main) and the time until a board is drawn (render.ack) are measured through a MessageChannel.

**Measurement trials.** Decided 24 November 2026; refined 3 December 2026.
Performance changes are measured with three runs before and three after on the 224-session pilot. A trial fails when less than 95 percent of its samples were taken in the intended window state. The runner that takes the baseline lives outside the repository. See [performance.md](ux/performance.md).

### Replaced decisions

**Old performance targets.** The first performance targets went to the backlog on 25 November 2026.

### Rejected

**An incomplete slowdown fix.** Rejected 24 November 2026. Gabo asked for the whole fix, not part of it.

## Tests and the pilot

**Release pilot.** Decided 23 November 2026.
The release pilot drives the packaged app with playwright-core and covers the renderer. A fixture of 224 sessions gives a realistic board. See [test/pilot/README.md](../test/pilot/README.md).

**Pilot waits.** Decided 24 November 2026; refined 3 December 2026.
The pilot waits for real board states instead of fixed pauses.

**Board updates pilot.** Decided 2 December 2026; refined 3 December 2026.
test/pilot/updates.mjs checks 20 Board updates states in the three themes and three window sizes.

**Scroll pilot.** Decided 3 December 2026.
test/pilot/scroll.mjs checks the scroll anchor with a 2 pixel tolerance.

**About pilot.** Decided 3 December 2026.
The pilot checks the states of the About section.

**Test scratch folder.** Decided 23 November 2026; confirmed 3 December 2026.
Tests write to the folder named by CONTROL_TOWER_TEST_SCRATCH, or to watch-sessions/.test-work when it is not set.

**Design critique screenshots.** Decided 24 November 2026.
Screenshots for design critiques come from the synthetic pilot in a scratch profile, in all three themes, with a detector script. Gabo rejected a live overlay server. See [review-process.md](ux/review-process.md).

### Replaced decisions

**The colleague pilot as a release step.** At first a pilot with colleagues had to pass before a release. On 25 November 2026 it was removed; releases come from GitHub.

## Documents and plans

**Check the documents with every pull request.** Decided 28 December 2026.
Gabo asked that the product requirements, design, architecture, related Markdown and diagrams match the app. Check them on every pull request and update affected documents, samples and diagram sources in the same change. See [the working process](process.md#working-with-gabo).

**Root documents.** Decided 23 November 2026.
PRODUCT.md, DESIGN.md, ARCHITECTURE.md and a contributor file sit at the root, and the release steps are in README.md. Gabo rejected one long README and a docs folder for these files. See [README.md](../README.md).

**UX guide.** Decided 24 November 2026; extended 25 November 2026.
The UX guide is an index with one file per topic, each marked Built or Proposed; "Approved, not built" was added on 25 November 2026. The guide lives with the source and is not packaged. Gabo rejected one long file and keeping the history in DESIGN.md. See [ux/README.md](ux/README.md).

**Two reviewers.** Decided 24 November 2026.
Two reviewers run the Impeccable design critique separately, and their findings are merged. See [review-process.md](ux/review-process.md).

**Recent feedback apart from the backlog.** Decided 24 November 2026.
Recent feedback is kept apart from the older backlog and is never added to the backlog silently. GitHub management and readiness to go public became backlog item 21 on 23 November 2026.

**Item types.** Decided 30 November 2026.
Plan items have seven types: new feature, improvement, bug, regression, design decision, test work and release engineering. A bug has a Cause field. Items have no priority, and titles are plain sentences of what the person sees. Gabo rejected investigation and instrumentation types, priorities and grouping by type.

**Item numbers.** Decided 2 December 2026; extended 3 December 2026.
The items were renumbered 1 to 10 on 2 December 2026, and Gabo approved all of them for building that day. Item 11 was added on 3 December 2026.

**Mockups.** Decided 2 December 2026.
Each item gets its own mockup that stands alone, uses the theme tokens and real names, carries a "not built" label and a generated Contents list, uses the 760 and 560 pixel breakpoints and a 450 by 420 pixel minimum, and returns focus after dialogs. Gabo rejected one page for all mockups and a new style.

**Noun headings.** Decided 3 December 2026.
Question-word labels in the documents were renamed to noun labels. The app label "How updates work" stays.

**Issues are the plan; documents describe `main`.** Decided 4 December 2026.
Gabo asked why a plan named specific versions and asked for a more durable way. Each pull request into `main` closes one issue, sometimes more; each merge becomes the next pre-release, and an official release contains every pull request merged since the previous official release. So work is planned in GitHub issues, each with one of the item types above, instead of a plan for each version. Documents describe what is on `main` and never say which version contains something, whether it is released or that a check is pending, because the next merge makes such lines wrong. GitHub keeps those facts on pull requests, tags and releases, and a check that can only happen after a merge becomes an issue. The plans already in `docs/releases/` are records and are not updated. Version numbers appear only as examples, as in [releasing](releasing.md). See [process](process.md#issues-plans-and-mockups). Rejected: correcting status lines after every merge, which went stale within a day ([issue 14](https://github.com/gabog/control-tower/issues/14)).

**Branch names.** Decided 3 December 2026.
Branches are named gabog/<topic>. See [AGENTS.md](../AGENTS.md).

**No numbered build folders.** Decided 23 November 2026.
Numbered build folders are not allowed. See [AGENTS.md](../AGENTS.md).

### Replaced decisions

**Items keep their numbers.** On 30 November 2026 items kept their original numbers. On 2 December 2026 they were renumbered.

**Plan footer text.** The plan's footer status text was replaced by status lines on each item on 3 December 2026.

**HTML plan.** From 25 November 2026 each version's plan had an HTML copy beside the Markdown handoff that embedded the Live mockup; a portable copy with generic host names lives in the UX guide. Gabo rejected a plan kept only in a chat and a mockup in an opaque sandbox. Issues replaced version plans on 4 December 2026. See [0.1.6.html](releases/0.1.6.html).

**Plan layout.** From 25 November 2026 the plan was a numbered list of items, each with Status, Why, Mock or code docs, and Done when, followed by Removed, Deferred and Later backlog. Gabo rejected tables. Issues replaced version plans on 4 December 2026. See the [0.1.6 plan](releases/0.1.6.md).

**Plan status lines.** On 3 December 2026 status lines said "merged into main on 3 December 2026, not released yet", with a dated note keeping the approval history. From 4 December 2026 every merge published a pre-release, so these lines went stale at once; documents stopped carrying release status that day.

### Rejected

**A plan that is hard to read.** Rejected 25 November 2026.

**Item titles that mean nothing to the reader.** Rejected 30 November 2026.

**Diagrams that oversimplify.** Rejected 2 December 2026.

**A contents list that does not match its headings.** Rejected 2 December 2026.

**Miscounted items.** Rejected 2 December 2026.

## Release and distribution

**Releases from GitHub, Windows only.** Decided 25 November 2026.
The colleague pilot was removed and releases come from GitHub. Release builds are for Windows only, because macOS support was removed with the colleague pilot and there is no Mac to test on. See [PRODUCT.md](../PRODUCT.md).

**Windows installer or ZIP.** Decided 3 December 2026.
People download the app from GitHub Releases as a Windows installer or a ZIP (0.1.6 plan item 11). It was merged through pull request [3](https://github.com/gabog/control-tower/pull/3). See the [0.1.6 plan](releases/0.1.6.md) and [README.md](../README.md).

**Publish workflow.** Decided 3 December 2026.
A Publish workflow replaced releases created from tags on 3 December. The merge-triggered pre-release workflow below supersedes that manual Publish checkbox.

**`main` changes only through pull requests, written down because GitHub cannot enforce it yet.** Decided 4 December 2026.
Until then Gabo pushed straight to `main`. He wants the habit in place before contributors arrive, without upgrading to Pro. Every session treats `main` and maintenance branches as locked; only Gabo squash-merges their PRs after the current Windows check passes. The [process](process.md#main-is-locked-every-change-is-a-pull-request) and [AGENTS.md](../AGENTS.md) carry the rules. Written instructions do not technically prevent a direct push. GitHub does not let an author approve their own PR, so Gabo reads and merges rather than self-approves. Rejected for now: upgrading, making the repository public and requiring an approval a sole maintainer cannot supply.

**GitHub locks `main`.** Decided 11 December 2026.
After the repository became public, Gabo asked for GitHub to enforce the pull-request rule. Branch protection on `main` refuses direct pushes, force pushes and deletion, requires a pull request whose Windows check passed on a branch that includes the latest `main`, requires linear history and applies to administrators, because sessions push with Gabo's own account. No approval is required, because Gabo cannot approve his own pull requests. `release/*` branches are not protected yet.

**A deterministic patch and a Windows pre-release after each merge.** Approved to implement 4 December 2026.
Gabo accepted starting at 0.1.7. CI adds the number of subsequent first-parent commits to the last explicitly changed manifest version, then stamps only the runner's manifests. PRs are squash-merged, so one merged change adds one patch. Retries reuse their version. Rejected: direct bot bumps (break PR-only), a bump PR after every merge (extra work and conflicts), workflow run numbers (do not represent merges or reset by minor), and allocating from the latest tag (races). Windows PR checks test and package without publication; only trusted push jobs publish. See [releasing](releasing.md).

**Keep only two automated pre-releases; keep major 0 until public launch.** Decided 4 December 2026.
Gabo said to keep the last two pre-release versions and remain on 0.x.x until he is ready to go public on 1.x.x. Cleanup keeps the two highest complete automated versions across branches, not the two most recently finished jobs, so an older delayed job cannot evict newer work. It removes release pages and binaries, never source tags, drafts, manual or official releases. Temporary Actions copies expire after one day; this does not guarantee staying inside the Free allowance. Major/minor changes and official promotions remain Gabo's decisions; changing repository visibility never bumps the major automatically.

**Keep release-branch pre-releases until Gabo manages them.** Decided 5 December 2026.
Issue [#30](https://github.com/gabog/control-tower/issues/30) changes cleanup to keep only the two highest automated pre-releases from `main`, while leaving every automated pre-release from `release/*` available until Gabo promotes or deletes it. Release metadata records the source branch so cleanup can apply the correct policy. This may accumulate assets across maintenance lines; Gabo owns their promotion and deletion. See [release rules](releasing.md#keep-two-main-pre-releases).

**Cut maintenance branches from the shipped build, then advance main.** Approved 4 December 2026.
When Gabo requests an official release, freeze merges, use the latest green build at main's tip, cut `release/<major>.<minor>` at that same commit, promote the tested download and merge a next-minor/reset-to-zero PR before resuming development. Fix on main first and use backport PRs. Never merge a maintenance branch back. The freeze avoids assigning the same version to different source on two lines. No official release, visibility change or maintenance branch is authorized now.

**Polish on the laptop.** Decided 23 November 2026.
Final visual polish happens on Gabo's laptop. Builds go to the out folder.

**Installing a new pilot build.** Decided 23 November 2026.
When a new build is installed over a running one, the profile is copied and checked before the old app is stopped. Gabo rejected skipping locked files.

**Chat connector deferred.** Decided 25 November 2026.
The connector to the Copilot chat stays deferred.

### Replaced decisions

**Packages deferred.** On 2 December 2026 the packaging item (then item 7) was deferred. On 3 December 2026 it came back as item 11 and joined 0.1.6 through pull request [3](https://github.com/gabog/control-tower/pull/3).

**Releases from tags.** Releases were first created from tags. The Publish workflow replaced this on 3 December 2026.

**Windows and macOS builds.** Builds for Windows and macOS were planned until 25 November 2026, when release builds became Windows only.

## Tools outside the repository

**Junk session cleanup.** Decided 23 November 2026.
A script outside the repository removes junk sessions. It runs as a dry run by default and deletes only with --delete, after making a ZIP backup.

**Performance baseline runner.** Decided 24 November 2026.
The runner that measures the performance baseline lives outside the repository (see "Measurement trials").

## Ideas proposed but not built

These ideas came from the original canvas plan (about 18 to 19 November 2026) and the standalone app proposal (about 22 November 2026). Their exact dates are not recorded. Unless stated, no reason for not building them was recorded.

**A standalone Edge app window on a second monitor.** Proposed in the original canvas plan, November 2026, date not recorded. The Electron window replaced it.

**An Inbox filter for what happened while away.** Proposed in the original canvas plan, November 2026, date not recorded. It would have kept read state in a read-state.json file. Notifications replaced the Inbox.

**Checking group counts against the Copilot app's session status.** Proposed in the original canvas plan, November 2026, date not recorded.

**Archiving sessions in a "Ready to archive" group with Gabo's approval.** Proposed in the original canvas plan, November 2026, date not recorded. Copilot offers no supported way to archive from outside the app; general archiving is in the later backlog of the [0.1.6 plan](releases/0.1.6.md).

**Focusing a running terminal.** Proposed in the standalone app proposal, November 2026, date not recorded.

**A Details layout with a Pin and Snooze row and a More menu.** Proposed in the standalone app proposal, November 2026, date not recorded. The reports do not say whether it was built.

**The status text "Failed earlier · Now working".** Proposed in the standalone app proposal, November 2026, date not recorded.

**A Quiet count.** Proposed in the standalone app proposal, November 2026, date not recorded.

**The wording "Source not confirmed".** Proposed in the standalone app proposal, November 2026, date not recorded.

**Cost wording "100 AI credits equal $1" and "Cost available for 8 of 10 calls".** Proposed in the standalone app proposal, November 2026, date not recorded.

**A public release checklist.** Proposed in the standalone app proposal, November 2026, date not recorded. It was postponed to backlog item 21, and parts of it are in the [0.1.6 plan](releases/0.1.6.md).

**Updating only the cards that changed.** Proposed in the standalone app proposal, November 2026, date not recorded.

**Measuring cold and warm start times separately.** Proposed in the standalone app proposal, November 2026, date not recorded.

**Status for GitHub-hosted remote sessions.** Proposed 4 December 2026 in [issue #19](https://github.com/gabog/control-tower/issues/19); not approved for implementation and not assigned to a version. Match only by the exact Copilot session ID. Show generic Needs you for a fresh `waiting_for_user` task state without exposing or guessing the request type; other states such as Stopped, Failed and a running background command require authoritative Windows evidence. Record newly observed transitions only, never synthesize or replay them on startup or reconnect. Alert only for new Needs you, Stopped and Failed transitions, reusing the existing Needs you alert toggle and selected sound without adding settings. Other remote machines remain in the separate backlog. A per-version plan (0.1.9) was drafted and dropped on 4 December 2026 because versions are calculated at merge; the issue holds the scope and proof checklist. See the [style-guide proposal](ux/remote-session-status.md) and [mockup](ux/assets/remote-session-status.html).

## Source layout

**Code organized by feature.** Decided 22 November 2026.
The source is grouped by feature: board, watch-sessions, open-session and launch. See [ARCHITECTURE.md](../ARCHITECTURE.md).
