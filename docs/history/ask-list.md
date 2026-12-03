# Control Tower, round 2: every ask and where it stands

This lists every request Gabo made about the canvas and the app, from the first canvas message to the round 2 feedback. Each one is done in this round, already in the app, blocked, deferred or answered. Decision numbers refer to `decisions.md`.

## Done in this round

| Ask | How it was done |
|---|---|
| Review all asks | This file. |
| A child session opens inside its Project | The link `ghapp://sessions/<childId>` opens it there. A test opened `ghapp://sessions/<session id>` inside the ACS auth repair Project as a tab in its right panel, and the live board shows 110 child session cards. |
| Clickable pull request, branch (opens the browser) and folder (opens a terminal) | Decisions 10 and 14. |
| Equal icon buttons in the details, under the title | Decision 17. |
| Glass look, brighter but not neon | Decision 20. |
| Small, consistent icons, not a Christmas tree | Decision 18. |
| Impeccable reviews every UI change without reminders | Decision 38. |
| An Inbox of missed notifications that is easy to find; the title opens the session, the body opens the details | Decisions 1 and 24. |
| No animations, the UI is stiff | Decisions 22 and 23. |
| What the "not verified" text means | Decisions 10 and 25. |
| Opening a session is slow | Decision 10; clicks now take 51.3 to 73.1 ms (decision 37). |
| A Ctrl+K palette that jumps to a session | Decision 16. |
| Pin is unclear, star icon, Pinned section missing | Decision 19. |
| Pull request state icons: merged, open, draft, closed | Decision 18. |
| The Personal prefs question did not show on the board | It shows in Needs you: real-data check 3 (decision 37), and pilot run `ui-20261122T202113Z-66046524` in `files\control-tower-pilot`. |
| Smooth scrolling, low CPU | Decisions 20 and 39. The 20 ms frame goal is not met over Remote Desktop (decision 37) and still needs a check on a local 60 Hz display. |
| Slow startup; a splash screen if needed | Decisions 6, 13 and 37. The window now appears within half a second, so no splash screen was added. |
| A title bar merged with the content and the theme, like Teams | Decision 15. |
| Tooltips on every button, with line breaks; consistent button colours and alignment | Decisions 17 and 21. |
| The top bar reflows when the window is narrow | The header stays one row. Labels hide at 760 pixels, the tower drawing and the word Live at 560, and the window stops shrinking at 450 by 420 (decision 15). |
| The UI is different from the canvas | Decisions 2, 20 and 22. |

## Already in the app

| Ask | Where |
|---|---|
| Visual cards with colours; active, needs-you and archivable sessions; live updates; jump to a session | Board groups, live updates, the title opens the session |
| Cost in dollars, with a collapsed breakdown by model and a ? help | "Cost so far" section |
| Details order, collapsible recent activity, button placement | Title, state line, actions, current message, choices, facts, cost, then a collapsible "Recent activity" (`board\app.js` lines 331 to 351); real-data check 4 (decision 37) |
| A failed session was not showing | The Failed state is read from the session events. It is covered by unit tests only (`watch-sessions\index.test.mjs` lines 224, 475 to 492 and 531), because the real data had no failed session |
| The Failed panel only when something failed | Failed group hidden when empty |
| Alerts when a session needs you, snooze or dismiss, a Failed state | Desktop alerts (off until turned on; fixed in decision 30), Snooze, Dismiss, Failed group |
| Inbox in time order like email; a project wrongly marked failed | Newest first; the "Failed earlier" label; the Inbox pill (decision 24) |
| Hamburger menu with theme, alerts and About; a sci-fi single pane | Board menu |
| Working sessions missing from the board | The reader covers the desktop app and the CLI, and a session running a background command stays in Working (decision 32) |
| Names refresh, new sessions appear, footer wording | Live updates; footer moved to About |
| Needs you items with nothing to do | Needs you holds only unanswered requests |
| One port for all windows | One local server per app |
| Status pills lead back to All | A second click returns to All |
| Quiet sessions showing Unknown; session not found | Remote records say "Remote record" with when they were last updated, under "Status not confirmed" (decision 37) |
| Unclear pause, slow and normal refresh controls; how often it refreshes | Controls removed; live updates; About explains how updates work |
| Search opens groups that have matches | Board search |
| A standalone app for the CLI and the desktop app, on Windows and Mac | Electron app; the Mac build is blocked (below) |
| Light, Dark and Cool Breeze themes | Menu, Appearance, with the canvas palettes back (decision 20) |
| The title opens the session, the card opens the details, the pull request badge opens the browser, no "Open to answer" | Card and details handlers |
| A With PR filter | With PR checkbox |
| The current model in the details (on the card if there is room), and the reasoning effort | Model and effort on each card; 982 of 982 terminal sessions match a full read (decision 11) |

## Blocked

| Ask | Why |
|---|---|
| Archive and Delete like the app menu | No supported way works for every session |
| A ZIP for Windows and Mac | The Windows ZIP is done; a Mac is needed to build and test the Mac one |

## Deferred

| Ask | Why |
|---|---|
| An icon-only open-in-window button with a better icon | The app is already its own window, so the button has nothing to do (decision 4) |
| A chat connector: a Copilot chat asks the board for session counts and sessions ready to archive | Gabo: "we'll do that connector thing later" |

## Answered

| Ask | Answer |
|---|---|
| Hold agents accountable for their decisions | Sent unchanged to the Personal prefs chat, which waits for Gabo's OK; this round keeps a decisions log (`decisions.md`) |
| Performance, prerequisites, Mac, a stunning UI | Answered in chat; measured in decisions 6, 9, 14 and 39 |

At the end of round 2 the app still used Electron's default icon. In the following Windows 0.1.0 local build, the existing board tower was embedded in all nine EXE icon sizes and verified on the live window. The Mac icon asset exists; no Mac build or runtime check is claimed. The Windows build now lives under the source tree's ignored `out/`, not in another numbered evidence folder. Costs and model/effort are shown on cards when recorded; details retain the breakdown and help. The earlier measurements above describe those earlier builds, not a new performance run.
