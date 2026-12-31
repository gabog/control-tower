# Cards

## Same card grid everywhere

**Status:** Built. **Decided:** 23 November 2026.

Every group uses the same card grid, including Pinned and the groups that used full-width rows before. Matching cards make the board scan the same way in every group. See [Pinned cards](pinned.md) for the comparison Gabo approved.

## Cost and bottom line

Show the same amount in the card, tooltip and Details. With a charge for only some calls, say **At least** and round down: $0.416 shows $0.41 and $0.0036 shows $0.003. Keep the count of priced calls. In the breakdown, put each model's charge in bold, not its name. A complete positive total below half a cent reads **< $0.01**. A recorded zero reads **$0.00**; with no price, omit the chip and show **Not recorded** in Details.

When the session total is incomplete, round each model's recorded amount down the same way in the tooltip and Details. Only a model missing some charges gets **At least**. For example, if Kit cost $0.007 and Workshop had no recorded price, show **At least $0.007** for the session, **$0.007** for Kit and **Not recorded** for Workshop.

Keep a short bottom line together. If it does not fit, let it wrap, giving the model its text width first. Keep the model and Details together, with Details at the end. Ready to merge rows keep their existing layout.

## Status line

**Status:** Built (change-log item 14). **Decided:** 23 November 2026.

A card states its status only where its group does not already say it:

- Working, Finished and Waiting on others: no dot or word, only **Last updated** and how long ago.
- Needs you: the request in bold, **Question**, **Plan approval** or **Permission**. A pull request action, such as a failed required check, a draft to finish or a reviewer to request, shows **Pull request** in bold and the action below it; Details heads it **Pull request action**.
- Stopped: **Interrupted** or **Paused** in bold.
- Pinned, Snoozed and Dismissed: the dot and the status word, because these groups hold sessions in any state.
- Remote cards outside those three groups: **Remote record** before Last updated.

**Reason:** repeating the group name on every card was noise, and Last updated on every card makes a Working card that has been silent for an hour stand out.

| Before | After (Dark) | After (Light) | After (Cool Breeze) |
|---|---|---|---|
| ![Before](assets/card-status-before.png) | ![Dark](assets/card-status-dark.png) | ![Light](assets/card-status-light.png) | ![Cool Breeze](assets/card-status-breeze.png) |

Mockup: [card-status-comparison.html](assets/card-status-comparison.html).

## Session icons

**Status:** Implemented in 0.1.3. **Decided:** 24 November 2026.

The icon before a card title tells what kind of session it is:

| Kind | Icon |
|---|---|
| Project (a session that coordinates child sessions) | Project icon |
| Workspace session (a session with a repository or folder) | Folder |
| Chat | Speech bubble |
| Copilot CLI session | Terminal prompt |

Extra marks sit next to the kind icon and never replace it:

- A **child of a Project** gets a small bent arrow before the icon, and the tooltip names the parent Project.
- An **automation** gets a small clock; a **cloud** session gets a small cloud. Both marks are shown at 72% opacity so the kind icon stays the main shape.
- My Copilot stays a chat, named in the tooltip.

**Reason:** the old icon was the same speech bubble on every card, so it told Gabo nothing. A child can be a chat or a workspace session, so the child marker is added to the kind icon instead of replacing it. Project roots come from the Copilot app's own records of Projects, not from guessing.

**Project filter:** choosing a Project shows that Project's own card together with every session under it, however deep, even when a session in between is hidden. Several chosen Projects show all of their cards. The Chats, location, pull-request and status filters still apply, and the group counts count only the cards that are shown. Added in 0.1.6 (item 2), after filtering by a Project hid its own pinned card.

**Folder paths:** Details and Filters show `\\?\C:\work\example` as `C:\work\example` without changing the recorded path, Location ID or verified Open and Copy targets. Network paths (`\\server\share`, `\\?\UNC\...`) stay unchanged and refused, as do device paths (`\\.\...`), relative paths and paths with control characters. A missing folder still shows "not on this computer".

**Location names:** use the same natural, case-insensitive comparison to sort names and find repeats. Sort ties by the plain path shown, then repository URL and ID. Only repeated names get a small grey line underneath. Show the plain folder, otherwise the repository URL, otherwise "Path not recorded". The checkbox, focusable type icon and label stay together. Search matches names only.

**Compact controls:** below 560px, both board search scopes show "Find…" and keep their full accessible names, even with both notification marks and the Windows buttons. The Clear button does not take space in an empty field. The tower and its keyboard tooltip stay visible at exactly 560px. In narrow [Settings](settings.md) sections, each sound list and Play share a row below the label. Hover or focus shows the full choice above the row when it fits, wrapping long names and never revealing the name of a custom file. Settings, Notifications and Details use the same inset Close outline as Board updates.

**Size and alignment:** icons are 14 px, drawn with a 1.65 stroke, with a 4 px gap. They are centered on the **first line** of the title, not the top of the card: the icon box is given the height of one title line (15 px text at line height 1.3, so 19.5 px) and centers its icon inside it. This keeps the icon level with the text when the title wraps to two lines. Gabo noticed the first version sat 1 to 2 px high; the centered version measures within 0.75 px of the first line's middle in all three themes.

![Session icons on cards, Dark](assets/session-icons-cards-dark.png)

Samples: [session-icons.html](assets/session-icons.html) (every icon and mark) and [session-icons-cards.html](assets/session-icons-cards.html) (real-size cards, theme switch at the top).

## Ready to merge

A confirmed pull request gets one card below Needs you, including links to its related sessions. Do not repeat its Finished session underneath. Needs you, Failed, Stopped and Working keep their ordinary cards alongside the pull request row and any pinned shortcut, even during a recheck or failed read. The group count includes confirmed pulls only. Show unconfirmed pulls after them, with a separate count and a written warning. Show checks, approvals and auto-merge as marks with words; put the approval count in parentheses.

Only the current check result counts as ready. A pull request that is being checked again, could not be read, or whose earlier result has expired is not confirmed and never counts as ready, even if it was ready before. While a pull request that was ready is being checked again, or its refresh failed, its row and its sessions keep their place and show checking or unavailable text instead of old facts, so a refresh never moves cards. Once a finished check says it is not ready, its sessions return to their own groups. Each session shows on one pull request row only: rows that keep their place first, then by host, repository and number. The shortcut stays in Pinned while the pull request has a row. Leave out a row whose linked sessions are all hidden.

## Pull request marks

**Status:** Built. **Decided:** 21 December 2026. See [the approved marks](assets/pull-request-marks-2026-12-21.html).

Keep the existing number, icon, colour and click. Add the review word and, when there is a check result to show, a check mark inside the same pill. This applies to drafts and pull requests written by someone else, too. When the host is not read, the number alone keeps the recorded state colour. A first read says **Checking**. A failed or expired result says **Not confirmed** with a warning, not passed or approved. A routine recheck keeps the last confirmed facts until it finishes, but a retry after failure does not bring them back. Only the Pinned shortcut shows **Ready to merge** or its recheck state; the ordinary card follows its usual group and shows the same mark as an unpinned card. The shortcut keeps its height during the ready recheck so shorter text does not shift the groups below it. Display facts never decide whether a session changes groups.

The tooltip opens on hover or keyboard focus. Its first line is the accessible name; the rest names the reviewers, unresolved comments and when the request was last checked. Details shows review, checks, unresolved comments and auto-merge, or one status line while the read is not confirmed. When a partial page of threads proves only a minimum number of unresolved comments, show that minimum without claiming the rest are unresolved. Keep the approved bottom-line wrapping and keep Details inside the card.

### Review record

**26 December 2026, pinned recheck.** Reviewer A scored this change 40/40 and found no new issue. Reviewer B found only the three [approved pinned status borders](pinned.md#review-record). The synthetic board renderer stayed in place through all 30 ready, checking, failure and retry transitions at 981 and 450 px in Light, Dark and Cool Breeze. At 450 px the old renderer moved the group below Pinned up by about 54 px when the shorter Checking mark let the footer fit on one line. The shortcut now keeps its height without keeping old readiness visible.

**23 December 2026, source renderer.** Reviewer A scored the paired screens 30/40. The Draft pill, the Ready to merge facts and the new Details rows matched the approved examples apart from the sample data. Reviewer B found only the three [approved pinned status borders](pinned.md#review-record). No design change was needed.

The recheck used made-up sessions in the board renderer, without a desktop window. It covered Light, Dark and Cool Breeze at the five widths in the pilot. The follow-up showed the Open mark without a check icon and the single Details line for Checking and Not confirmed in all three themes.

**18 December 2026, proposed.** Reviewer A scored the design 29/40 and asked for a divider before the check mark, a circled cross to distinguish failure from Close, plain review text that does not imply a group change, clear conditions for Ready to merge, one Details line for an unconfirmed read, and different wording for a first read and running checks. Reviewer B found no detector issue in the proposal and found two contrast failures: the Needs you colour on Changes requested in Dark and the green check on a ready mark in Light. The approved mockup fixes these findings. Gabo approved it on 21 December 2026.

## Notification history

**Status:** Implemented in 0.1.4. **Decided:** 24 November 2026.

Alerts and sounds offers 1, 3, 7 or 30 days of read notifications, defaulting to 7. Unread notifications never expire for age. Visible and hidden history share a fixed maximum of 1,000: discard the oldest read items first, then the oldest unread only if necessary. Every retained visible notification remains reachable. Reading a request does not answer it or change its session's state.

**Reason:** Gabo approved a time-based history setting with unread age protection and a fixed safety cap. Notifications uses browser-managed offscreen rendering so a longer retained list does not require drawing every event when the drawer opens.

## Sound previews

**Status:** Built. **Decided:** 17 December 2026.

Keep the two Play buttons independent. The line below them reports the latest action: opening Settings, choosing a sound or pressing Play. If an earlier request for sound choices finishes after Play, update both lists but keep the Play result. If that request fails, keep the result too. Reopening Settings or choosing a sound can show a new list notice.

For a saved installed sound that is no longer usable, show its file name followed by **(missing)** in the list and tooltip. If Windows can use the file after its name changed case, show the installed name without changing the saved selection. Keep the installed file available as a new choice in both menus. Only the menu that saved the old choice keeps it selected, without offering it as a second choice. Keep the Windows default sound behavior. A custom file stays **Selected sound file**, even if it is missing.

**Reason:** Reading installed sounds can take longer than a preview. A late notice used to hide whether the sound played, no sound was selected or playback failed.

The sample shows the same line at five different times, not five lines at once.

![Alerts and sounds in Light, Dark and Cool Breeze, with list notices, no sound, playback failure and success](assets/sound-preview.png)

### Review record

**30 December 2026, restored sound choices.** The proposed critique scored 34/40 and the finished critique scored 39/40. Neither found a blocker. The native field still clips a long label; its existing tooltip shows the full name. The detector found only the three approved pinned-card borders.

In the Windows app, keyboard selection saved the installed file from either menu in Light, Dark and Cool Breeze without changing the other menu's older saved choice. Only one selectable copy of the restored file appeared in each menu.

**30 December 2026, [approved mockup audit](https://github.com/gabog/control-tower/issues/15).** In the proposed review, reviewer A scored the corrections 34/40 and found that the short prompt could still clip in All text. The layout now leaves room for the whole prompt with both marks, including with focus, without shrinking the targets. Reviewer B found no warning against the proposed corrections.

In the finished review, reviewer A scored the screen 35/40. Both scopes showed **Find…** at the Windows minimum in Light, Dark and Cool Breeze. The tower showed its version tooltip from the keyboard at 560px, and the missing sound showed its plain file name in the list and tooltip. Reviewer B found only the unchanged, approved pinned-card borders. The correction keeps the Board updates action in the title bar with its full status accessible. The longer search prompts above the compact breakpoint still depend on the space available.

**21 December 2026, finished review corrections.** Reviewer A scored the corrected screens 35/40 and found no new problem. Reviewer B's detector flagged only the three [approved pinned status borders](pinned.md#review-record), which stay. Gabo approved correcting model rounding, repeated locations, keyboard focus and pressed confirmation colours. In all three themes at 981 by 760 and 450 by 420, the tooltip and Details agreed for $0.416 and $0.007, and both spellings of the same location showed their plain paths in drive order. See [Pinned](pinned.md#review-record) and [Performance](performance.md#review-record) for the other results.

**21 December 2026, finished cost and sound corrections.** Gabo approved keeping exact cents in partial totals and removing empty sound tooltips. Reviewer A (32/40) found that a name arriving after focus would not appear until the user left the list and returned. Reviewer B found only the three [approved pinned status borders](pinned.md#review-record). A late name now appears while the list still has focus or the pointer is over it.

Rechecked Light, Dark and Cool Breeze at 981 by 760 and 450 by 420 in the Windows app. An empty list showed no tooltip or description while loading or after failure. Losing the selection closed the tooltip, and the name returned with the selection. The card, tooltip, Details and model all showed **At least $0.80** for $0.70 plus $0.10. A total one recorded unit below $0.80 still rounds down to $0.79.

**21 December 2026, finished.** Gabo chose option B: wrap only when needed. Reviewer A scored the finished screens 35/40. A sound tooltip covered the next row, an uninterrupted sound name could overflow, the sample repository address wrapped its last letter and Details emphasised the model rather than the price. The tooltip now prefers the space above the row and wraps long names. Removing the label's side padding gives the address more room. Details now emphasises the amount. Checking both notification marks together also exposed a cut-off search prompt, so below 480px the controls use less space inside their edges. Reviewer B's detector found only the three [approved pinned status borders](pinned.md#review-record).

Rechecked the Windows app in all three themes at 981 by 760 and 450 by 420. The crowded bottom line wrapped and the short one did not. All three Close buttons had inset outlines. The example address fitted on one line, Details emphasised the amount in all eight cost examples, and all four sound explanations appeared above their rows. An uninterrupted sound name wrapped without overflowing. With the attention mark and 1,000 unread notifications, both search prompts fitted at 450, 479, 480, 559, 560 and 981px.

Gabo accepted the side-by-side comparison on 21 December. The app keeps the full toolbar, filters, scrollbars, times and keyboard outlines. Short windows show fewer cards, and Details and tooltips open separately. The compact search controls keep both marks visible. The taller sound tooltip can briefly cover the preceding checkbox label, but not the sound choice or the next alert.

**18 December 2026, proposed.** [Cost](assets/card-cost.html), [both bottom-line options](assets/card-bottom-line.html), [folder paths](assets/details-folder.html), [repeated locations](assets/filter-locations.html), [Close](assets/panel-close.html), [search](assets/narrow-search.html) and [sound names](assets/sound-names.html). The [combined review record](assets/board-display-review.html#review) covers both independent critiques, the changes and the recheck.

**17 December 2026, proposed.** Reviewer A scored the design 33/40 and recommended keeping the existing controls and messages, including when two previews finish out of order. Reviewer B found only the three pinned-card borders required by [Board and Notifications](../../DESIGN.md#board-and-notifications), outside this menu. Gabo approved fixing the message order and the pilot together, keeping the wording, layout and playback unchanged.

**17 December 2026, finished.** Reviewer A scored the source app 35/40 and found no new design issues. Reviewer B found only the same three borders. No visual changes were needed. All 15 menu images matched the reference pixel for pixel. With the list delayed, each Play result stayed visible in all three themes. The check also covered reversed preview replies, a late save, a list error, keyboard activation and focus returning to Board menu after Escape.
