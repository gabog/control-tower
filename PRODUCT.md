# Product

<!-- impeccable:product-schema 1 -->

## Platform
web

## Users
The primary user is a software developer who runs several sessions in GitHub Copilot desktop or Copilot CLI and needs to see which sessions need an answer, are still working, have finished, or have gone quiet. Colleagues using Windows or macOS are a second audience.

## Product Purpose
Control Tower is a local desktop board for finding and prioritizing Copilot sessions. Success means a developer can see their current work, find a question that needs an answer, catch up on recent session activity, and open the correct destination without opening each session first.

## Positioning
Unlike a usage report or one Copilot chat, Control Tower combines available local records from Copilot desktop and CLI in one live attention view. It keeps records and preferences on the user's own computer.

## Operating Context
The app runs in its own Electron window on the developer's desktop. The same product is intended for Windows and macOS. It can read Copilot's local session files and, when available, the desktop app database in read-only mode. The user may run CLI only, desktop only, both, or neither. No Copilot chat needs to run for Control Tower to start.

## Capabilities and Constraints
- Show the current state and source of each session without claiming an uncertain source or activity time as fact.
- Show the sessions the Copilot app lists. Copilot CLI sessions the app does not list are a preview, off by default in Settings, and limited to sessions a person wrote in that are running or were active in the last 3 days. When the app's records cannot be read, hide nothing rather than guess. Explain in Settings why the session choices cannot be applied.
- Put unanswered questions, permission requests and plans first. A local interruption with no pending request belongs in Stopped, or Failed for an error. Do not infer completion of the task from the end of one turn.
- Keep Notifications separate from current status. Show when an event happened, what it was and what the session is doing now. Reading does not answer a request. Failed and stopped events are silent.
- Measure Finished from the turn's completion, not the last time the person opened it. Keep confirmed ready-to-merge work separate from unanswered requests. Never count an unconfirmed pull request as ready.
- Permanent rule: a pull request whose readiness is unknown, expired or missing never counts as ready. While a previously ready pull request is checked again, or after its refresh failed, its row stays in place with checking or unavailable text instead of old facts.
- Each session has one status and counts once. A pin adds a shortcut in Pinned without taking away the ordinary card or Ready to merge row. Snooze and Dismiss hide both placements and leave one card in the chosen group. Gabo approved this change on 21 December 2026.
- Selecting a Project shows its own session and its descendants at any depth, in their usual groups and pin order. Chat and work location filters still apply. A matching name is not evidence that two records belong together.
- Restore the user's view and preferences when an update replaces the application. New defaults must not override a saved choice. Windows monitoring can continue from the notification area while the board is closed.
- On Windows, check for newer compatible GitHub releases from About and quietly once a day. Downloads need an explicit request and must match GitHub's published digest before Setup opens or a portable ZIP is saved. Don't ask for a destination or leave failed or canceled downloads behind. Remove the app's temporary Setup file when Setup exits. Its progress screen shows the version it installs. Save successful portable ZIPs to Downloads without replacing any existing ZIP or the running copy.
- Replace the board with [Settings](docs/ux/settings.md) in the same window. Let people search all six categories, work in two panes or one as space allows, and return to their reading position even after live updates. Do not squeeze the categories beside a narrow page.
- Open only destinations confirmed from current local records and safe local paths.
- Keep monitor preferences separate from Copilot data. Never modify, delete or archive Copilot sessions.
- Support Light, Dark and Cool Breeze themes, keyboard use, readable status without color alone, and reduced motion. Visual effects follow Windows by default; Full and Reduced override it for Control Tower only and never change Windows settings.
- Listen only on the local computer. Do not send session histories or telemetry to a shared service.
- Keep the last recorded startup error, crash or freeze current in **About Control Tower**. [Problem recording](docs/diagnostics.md) starts on and can be stopped independently of Performance. Reserve space for these incidents even when other errors repeat. Keep other saved errors accessible in the local folder. Let people review one local report with matching saved measurements. If preparing it loses the displayed problem or its recovery, keep the known details and offer Retry. Identify missing records and partial measurements in the saved file as well as the preview. Never include session information, paths, stack frames or memory dumps. Keep any crash dumps separate, local and off unless the person opts in. Never upload a report or dump. Never write logs or clean up dumps in Copilot's data folders.
- Local-only resource and timing measurements explain Control Tower's own cost and guide later improvements. They are bounded, content-free and controllable from About; reports are saved only after review, never uploaded automatically. See [item 10](docs/releases/0.1.6.md#10-new-feature-record-how-much-processor-memory-and-time-control-tower-uses) and the [measurement contract](docs/ux/performance.md).
- Electron provides the desktop window and Node runtime. Build each operating-system package on that system. Mac packaging and testing remain unverified until tested on a Mac.
- Public repository: https://github.com/gabog/control-tower. Commits and pushes still need Gabo's go-ahead; every change reaches main through a PR he squash-merges. On `main`, GitHub enforces the pull request and a passing Windows check; Gabo's go-ahead and his squash merge remain our own rules, which GitHub does not check. `release/*` branches are not protected yet. Major stays 0 until he explicitly authorizes the public 1.x.x launch.
- Distribution: each merge builds a Windows per-user Setup.exe and portable ZIP. Successful packages are published automatically as development pre-releases; retain the two newest automated `main` pre-releases, preserving all automated pre-releases from `release/*` branches until Gabo promotes or deletes them, as well as official releases and source tags. Only Gabo promotes official releases. PRs test but never publish; manual runs remain unpublished test builds. See [release rules](docs/releasing.md) and the [plan that set them up](docs/releases/protected-main-and-builds.md). Source code and documentation use the MIT license; dependencies keep their own licenses. Only the repository owner has write access and controls merges and publication. Signing and Mac release builds are separate.
## Brand Commitments
The app name is Control Tower. The user asked for a clear, visual mission-control board that feels like sci-fi mission control, while remaining easy to scan and not overdecorated. Keep the existing Light, Dark and Cool Breeze choices.

## Evidence on Hand
- Twenty recorded feedback entries from the existing personal Session monitor canvas.
- The [architecture](ARCHITECTURE.md) describes local-data boundaries and action checks; the [board design](DESIGN.md) records current behavior and outstanding checks.
- The original Session monitor canvas is a reference implementation. The standalone app does not load it, modify it or require it to be installed.
- No permission to use customer histories, screenshots or real session text as demonstration data.

## Product Principles
- Make the next action and current status clear at a glance.
- Treat explicit requests differently from inferred or historical events.
- Keep session records on the user's computer.
- Never offer a destination or operation the app has not verified.
- Keep the dashboard quick to scan with keyboard and assistive technology.

## Accessibility & Inclusion
Use keyboard-operable controls, visible focus, accessible names for icon-only buttons, reduced-motion support, and status text that remains understandable without color.
