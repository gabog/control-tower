# Control Tower design gap audit

Checked on 24 November 2026 at about 21:45 UTC by reading the source in D:\src\control-tower. The app was not started. Claims in the 0.1.4 handoff were not counted as evidence. The source has no commits (every folder is untracked), and a child session was editing watch-sessions\events.mjs, background.mjs and index.test.mjs at 21:39 UTC, so item 3 reflects work in progress, not the 0.1.4 build.

Sources of the approved items: decisions.md, next-build\change-log.md (items 1 to 34), control-tower-next-changes.html, critique\control-tower-ux-review.html, the mockup pages, checkpoints 456 to 462, and Gabo's messages of 24 November 2026.

## Missing or partly done

1. Filters button is an icon only: three horizontal lines getting shorter (svg path "M4 6h16 M7 12h10 M10 18h4"), with a tooltip and an accessible name, at the right end of the status row. Approved in change-log.md line 23 (24 November 2026, 14:26 UTC) and repeated by Gabo on 24 November 2026. Status: MISSING. Evidence: board\view.html:43 still renders the word "Filters" as the button text, and no "M4 6h16" path exists in board\app.js icon table (app.js:60 to 77). Change: replace the button text with an icon span using that path, keep title "Filters" with its second line, and add aria-label="Filters".

2. Windows alert content: title is the session name; body is the event plus the current status, for example "Finished a turn · Now: Working", plus a message preview of up to 160 characters. Approved in decisions.md around 21:35 to 21:38 UTC on 24 November 2026, and Gabo called the current alert useless the same evening. Status: MISSING. Evidence: launch\main.mjs:80 sets title to message.event and body to message.title (the session name only); launch\alerts.mjs:3 still uses the wording "Finished turn" and alerts.mjs:21 sends no status and no message text; launch\main.test.mjs:82 locks in the old shape. Change: in alerts.mjs pass the card's current status word and the item's text (trimmed to 160 characters); in main.mjs use title = session name and body = "<event> · Now: <status>" on the first line and the preview on the second; update the event words to "Finished a turn", "Question", "Permission request", "Plan ready"; update both tests.

3. A session with a detached command that is still running shows Working, not Finished or Waiting on others. Approved in decisions.md at 21:35 and 21:38 UTC on 24 November 2026 ("FIX IT!"). Status: PARTLY (being written now, not in the 0.1.4 build, not yet verified on the live session <session id>). Evidence: watch-sessions\events.mjs:180 and 189 to 194 now keep detached jobs; background.mjs:20 now looks for detached launchers; cards.mjs:127 sets Working with reason "Background command running" when backgroundRunning is true. Change: finish the child's change, confirm the live session shows Working while its test processes run, then build.

4. Windows alert icon uses the same session type icon as the board card, with a status dot. Approved in change-log.md items 2 and 3 and decisions.md (24 November 2026). Status: PARTLY. Evidence: launch\notice-media.mjs:2 draws only three shapes (terminal, chat, folder) and alerts.mjs:22 picks between them; the board uses Project, Workspace, Chat, My Copilot and CLI types plus child, automation and cloud marks (board\app.js:174 to 179). The status dot is present (notice-media.mjs:13 to 14). Change: send card.sessionKind from alerts.mjs and add the project and repository shapes to notice-media.mjs so the alert icon matches the card.

5. Filters button stays at the right end of the status row in both layouts, with the panel opening beneath it. Approved in change-log.md line 23 (24 November 2026). Status: PARTLY. Evidence: styles.css:279 puts the tools at the right (margin-left: auto), but the narrow layout at styles.css:383 sets width: 100% and margin-left: 0, which moves the button to the left edge. The panel is anchored beneath the button (styles.css:495 to 496). Change: in the narrow rule keep justify-content: flex-end so the icon button stays at the right.

## Done (evidence found in source)

6. Filters panel: title "Filters", Clear all, live match count, search for a project or location. view.html:44 to 47, app.js:406.
7. Projects shown apart from Sessions, more than one Project allowed, descendants included. view.html:48, app.js:418 to 420.
8. Sessions holds Chats and an expandable Locations list. view.html:49 to 50.
9. Each location shows checkbox, type icon and name, and the icon tooltip gives type, path and repository URL, saying "Not recorded" when missing. app.js:410 to 415. (Order is icon then checkbox; the approved order was checkbox, icon, name. See note A.)
10. Sorting by language order, ignoring case and accents, with natural number order. board\board-model.js:1 and 4.
11. Chips labelled Type:, Location:, Project:. app.js:420 and 428.
12. How choices combine is explained beside the controls and in the empty state. view.html:48 to 49, app.js:400 to 401.
13. Group order: Needs you, Ready to merge, Failed, Stopped, Pinned, Working, Finished, Waiting on others, Status not confirmed, Can be archived, Quiet, Snoozed, Dismissed. app.js:6.
14. Four everyday groups always show and say "No matches" when filtered empty. app.js:7 and 371.
15. Card request word in Needs you (Question, Plan approval, Permission) and Interrupted or Paused in Stopped. app.js:162 to 163.
16. "Last updated X ago" on every card. app.js:155 and 165.
17. CLI tag with Preview mark and Agency tag below the title on narrow cards. app.js:168 to 171, styles.css:339 to 340.
18. Session type icons 14 px with a 4 px gap, plus child arrow (tooltip names the parent), automation clock and cloud marks. app.js:173 to 179, styles.css:503 to 504.
19. Ready to merge card shows checks, "Approved (N)", "Auto-merge off", and the related session or "No related session". app.js:393 to 397.
20. Ready to merge counts confirmed items only, with a separate count of items not confirmed or being checked. app.js:360 to 361, tip at app.js:11.
21. Pull request checking hint is a small mark on the Live control: a spinner while checking, a warning shape only on failure, nothing in the middle of the board. app.js:543 to 549, styles.css:165 to 168.
22. Live is a bordered control that opens a panel with live changes, a check every minute, a full reread every 10 minutes and the last check time; About repeats the facts. view.html:17 to 18 and 162, styles.css:170, app.js:550 to 552.
23. Go to and Refresh beside search, moving to More board actions when narrow. view.html:30 to 33.
24. Bell replaces Inbox: neutral unread pill, request mark in the Needs you colour, tooltip explaining both. view.html:34, styles.css:501 and 524, app.js:348 to 349.
25. Notification retention: 1, 3, 7 or 30 days, default 7, cap 1,000, unread never expire for age. view.html:131 to 132, watch-sessions\preferences.mjs:4 and 20.
26. Settings window with categories on the left: Appearance, Alerts and sounds, Session timing, Sessions, Window and motion, About. view.html:107 to 163.
27. Settings window does not change size between sections: every section sits in the same grid cell and hidden ones keep their space. styles.css:526 to 535.
28. Each sound has a play button that reports the result. view.html:126 and 128, app.js:1126 to 1128.
29. Alert and sound controls have distinct names (finding 11). view.html:125 to 128.
30. Needs you alerts on and Finished alerts off by default. watch-sessions\preferences.mjs:3.
31. Alerts play only while the window is in the background, and a missing custom sound falls back to a Windows beep and is labelled unavailable. launch\main.mjs:74 to 86, launch\sounds.mjs:85, view.html:129.
32. Clicking an alert opens the session. launch\main.mjs:82.
33. Three themes offered in Appearance (Light, Dark, Cool Breeze) with colour swatches. view.html:118 to 121. (See note B.)
34. Visual effects setting with Match Windows, Full and Reduced, and Animate card moves kept. view.html:146 to 154.
35. Card moves lift, travel and land over 350 ms; arrival glow 320 ms. app.js:683 and 694 to 695.
36. Pinned state highlight over 2.2 seconds with a dot ring only with Full effects. app.js:637 to 639.
37. Details: small, quiet copy buttons beside each value. app.js:491 to 496, styles.css:505 to 506.
38. Details scrollbar space reserved. styles.css:259 and 507.
39. Recent activity renders lists, paragraphs and code blocks as text elements only (no raw HTML), with plain text as fallback. app.js:520 to 527.
40. Find in this session is a button. view.html:85.
41. Finished keeps its configured period from completion, even after the session is opened. app.js:12.
42. Sessions settings have two switches (app sessions and CLI sessions, CLI marked preview). view.html:141 to 143.
43. Window size and position restored. launch\window-state.mjs:5 and 18.
44. Session timing offers Never for archive suggestions. view.html:136.
45. DESIGN.md updated for pins, retention, icons and Go to placement (finding 14). DESIGN.md:22, 25, 34 and 36.
46. Tower drawing stays decorative. view.html:15 (aria-hidden="true").

## Notes

A. Location row order: the approved order was checkbox, then 16 px type icon, then name (change-log.md, 24 November 2026). app.js:415 places the icon before the checkbox. Treat as a small gap to fix with item 1.
B. Theme previews: the proposal asked for three theme previews. The source shows a two-colour swatch per theme, not a small picture of the board. Whether the swatch meets the approved mockup was not checked against the mockup image.
C. Not checked in this audit: that a pinned card that fails or stops returns to its pin position afterwards; that a session whose pull request is ready shows only in Ready to merge; scrolling smoothness. These need the running app.

## Count

46 approved items checked (plus notes A and B). 2 missing (items 1 and 2), 3 partly done (items 3, 4 and 5), 41 done by source reading, and 2 small gaps in notes A and B.
