# Cards

## Same card grid everywhere

**Status:** Built. **Decided:** 23 November 2026.

Every group uses the same card grid, including Pinned and the groups that used full-width rows before. Matching cards make the board scan the same way in every group. See [Pinned cards](pinned.md) for the comparison Gabo approved.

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

**Folder paths:** a session folder written in the Windows extended form, such as `\\?\C:\work\example`, is read as its plain form `C:\work\example`, so the open-folder, open-branch and open-pull-request buttons work and both forms share one Location. Network paths (`\\server\share`, `\\?\UNC\...`), device paths (`\\.\...`), relative paths and paths with control characters are still refused, and a folder that no longer exists still shows "not on this computer". Fixed in 0.1.6 (item 8), after an existing folder was reported missing.

**Size and alignment:** icons are 14 px, drawn with a 1.65 stroke, with a 4 px gap. They are centered on the **first line** of the title, not the top of the card: the icon box is given the height of one title line (15 px text at line height 1.3, so 19.5 px) and centers its icon inside it. This keeps the icon level with the text when the title wraps to two lines. Gabo noticed the first version sat 1 to 2 px high; the centered version measures within 0.75 px of the first line's middle in all three themes.

![Session icons on cards, Dark](assets/session-icons-cards-dark.png)

Samples: [session-icons.html](assets/session-icons.html) (every icon and mark) and [session-icons-cards.html](assets/session-icons-cards.html) (real-size cards, theme switch at the top).

## Ready to merge

A confirmed pull request gets one card below Needs you, including links to its related sessions. Do not repeat its Finished session underneath. A session with a request, failure or interruption still needs its own card. The group count includes confirmed pulls only. Show unconfirmed pulls after them, with a separate count and a written warning. Name the check and auto-merge states; put the approval count in parentheses.

Only the current check result counts as ready. A pull request that is being checked again, could not be read, or whose earlier result has expired is not confirmed and never counts as ready, even if it was ready before. While a pull request that was ready is being checked again, or its refresh failed, its row and its sessions keep their place and show checking or unavailable text instead of old facts, so a refresh never moves cards. Once a finished check says it is not ready, its sessions return to their own groups. Each session shows on one pull request row only: rows that keep their place first, then by host, repository and number. A pinned session stays in Pinned while its pull request still gets a row, and a row whose linked sessions are all hidden is left out. Changed in 0.1.6.

## Notification history

**Status:** Implemented in 0.1.4. **Decided:** 24 November 2026.

Alerts and sounds offers 1, 3, 7 or 30 days of read notifications, defaulting to 7. Unread notifications never expire for age. Visible and hidden history share a fixed maximum of 1,000: discard the oldest read items first, then the oldest unread only if necessary. Every retained visible notification remains reachable. Reading a request does not answer it or change its session's state.

**Reason:** Gabo approved a time-based history setting with unread age protection and a fixed safety cap. Notifications uses browser-managed offscreen rendering so a longer retained list does not require drawing every event when the drawer opens.

## Sound previews

**Status:** Built. **Decided:** 17 December 2026.

Keep the two Play buttons independent. The line below them reports the latest action: opening Board menu, choosing a sound or pressing Play. If an earlier request for sound choices finishes after Play, update both lists but keep the Play result. If that request fails, keep the result too. Reopening the menu or choosing a sound can show a new list notice.

**Reason:** Reading installed sounds can take longer than a preview. A late notice used to hide whether the sound played, no sound was selected or playback failed.

The sample shows the same line at five different times, not five lines at once.

![Alerts and sounds in Light, Dark and Cool Breeze, with list notices, no sound, playback failure and success](assets/sound-preview.png)

### Review record

**17 December 2026, proposed.** Reviewer A scored the design 33/40 and recommended keeping the existing controls and messages, including when two previews finish out of order. Reviewer B found only the three pinned-card borders required by [Board and Notifications](../../DESIGN.md#board-and-notifications), outside this menu. Gabo approved fixing the message order and the pilot together, keeping the wording, layout and playback unchanged.

**17 December 2026, finished.** Reviewer A scored the source app 35/40 and found no new design issues. Reviewer B found only the same three borders. No visual changes were needed. All 15 menu images matched the reference pixel for pixel. With the list delayed, each Play result stayed visible in all three themes. The check also covered reversed preview replies, a late save, a list error, keyboard activation and focus returning to Board menu after Escape.
