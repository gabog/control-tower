# Pinned cards

## Layout

**Status:** Built. **Decided:** 23 November 2026.

Pinned sessions use the same side-by-side cards as every group. A new pin goes first. The saved shortcut keeps its pushpin, spot and coloured Needs you, Failed or Stopped mark. Its ordinary card has no extra mark and sorts and moves with its status group. A Ready to merge row replaces the ordinary card unless the session is in Needs you, Failed, Stopped or Working. These groups keep their cards even during a recheck or failed read. Only the shortcut adds the ready line. Snooze or Dismiss leaves one hidden card; Restore brings back the pin in its saved order.

Search highlights both cards. Go to lists the session once, opens Details and returns focus to the current status card or the ready row that replaces it. Expand a folded destination. If search or filters exclude the session, keep them and return to the previous control instead. Details from either card returns to that card and offers Unpin. Only the shortcut can be dragged. During a glide a drag that starts on any card other than the one pressed is cancelled, without stopping the glide.

If a live update replaces the focused control or the one that opened Details, focus the title on the same card without scrolling. For example, a title that opened Details can now open the session itself. Keep focus on the copy the person used, even if the title changed on both cards. If that card disappears, use the other copy. When a ready row replaces the Waiting card while Details is open, closing Details returns to the shortcut. If Unpin removes the last card, focus that session's link in Ready to merge. If the group is folded, leave it folded and return to Search.

On a shared Ready to merge row, focus follows the session, not its position in the list. This applies both on the board and when closing Details. If the link moves to another row, use the new link. If the link disappears, use the status card, then the shortcut if that is the only card left. Keep the reading position.

**Reason:** on 21 December 2026 Gabo replaced the single placement he chose on 2 December. The Working group should show all working sessions, even those pinned for quick access. The status filters count each session once. The title and bell count its request once. Each group counts its own cards, except [Ready to merge](cards.md#ready-to-merge), which counts only confirmed rows.

| Cards (chosen) | Rows (before) |
|---|---|
| ![Cards](assets/pinned-layout-cards.png) | ![Rows](assets/pinned-layout-rows.png) |

Mockup: [pinned-layout-comparison.html](assets/pinned-layout-comparison.html).

## Highlight when a pinned card changes state

**Status:** Implemented in 0.1.3. **Decided:** 24 November 2026.

When a pinned session changes state, its ordinary card moves to the new group. The shortcut keeps its place in Pinned and shows the change there:

- Its border and a thin 3 px ring take the new state's color.
- The color holds for about half a second and fades back, 2.2 seconds in total.
- With Full effects, a ring also expands from the status dot. Reduced keeps only the color fade.
- It plays once per real state change. If the change happened while the window was hidden or minimized, it plays once when Gabo returns.
- It does not play for a refresh with no change, a message in the same state, or a theme change.

**Reason:** the shortcut keeps its place, so without a highlight Gabo could not see that it changed.

![Pinned card highlight, Full and Reduced](assets/pinned-card-effects.gif)

Mockup: [pinned-change.html](assets/pinned-change.html).

## Session icon tooltips

**Status:** Implemented in 0.1.3. **Decided:** 24 November 2026.

The 0.1.2 icon used the operating system's title tooltip and could not take keyboard focus, whether pinned or not. The comparison did not establish that dragging was the cause of the missing native tooltip.

The icon is now a focusable button. Hover, focus or tapping it opens the board's tooltip without opening the session. A press on the icon does not start reordering. Drag elsewhere on the card to move it; dragging dismisses the tooltip.

**Reason:** session icons need the same explanation in Pinned as in other groups, including for someone using a keyboard.

## Review record

**22 December 2026, closing Details after a live update.** Reviewer A scored the finished screen 35/40 and found no new problem. Reviewer B found only the three approved shortcut borders. Both checked the keyboard outlines and session names in 48 pictures across all three themes at 981 by 760 and 450 by 420. No layout change was needed.

Rechecked both titles, a shared row with a link removed or reordered, a link moving to a different row and the row disappearing. The outline stayed with the original copy when both titles changed. When the row disappeared, it moved to the Working title. All 44 cases, including eight extra cases in Dark at minimum size, kept the reading position on close and reached the intended control in both the source app and the Windows package.

**22 December 2026, keyboard Unpin on a shared Ready to merge row.** Reviewer A scored the finished screen 35/40 and found no new problem. Reviewer B flagged only the three approved shortcut borders, which are unchanged. In all three themes at 981 by 760 and 450 by 420, the focus outline moved to the correct second link. Its tooltip showed the full session name. Enter opened that session's Details and Escape returned to the same link. The board stayed still even when the link was above the window. A folded group stayed folded and focus returned to Search.

**21 December 2026, finished keyboard corrections.** [Both reviewers](cards.md#review-record) found no new focus problem. The detector flagged only the three shortcut borders Gabo approved. In all three themes, focus returned to the shortcut when its control disappeared or a ready row replaced the other card during Details. At 450 by 420, keyboard Unpin and Restore focused the Working title without scrolling to it.

**21 December 2026, finished.** Reviewer A found no new pin design problem in the [finished board review](cards.md#review-record). Reviewer B flagged the three 4px borders. Keep them: Gabo approved these marks for Needs you, Failed and Stopped on the shortcut only. He chose no mark on the status card and chose the status card as the Go to destination. A ready row takes its place only when no higher-priority local status applies.

Rechecked the Windows app in all three themes at 981 by 760 and 450 by 420. The ordinary card moved from Working to Finished over 350 ms while the shortcut kept its spot and showed the 2.2 second ring. A local question kept its Needs you card alongside the shortcut and ready row. A mouse drag that started on the wrong card during a glide left the order unchanged. Dragging after the glide still reordered the pins.

Gabo accepted the recordings on 21 December. At 450px the recording follows the moving card, so part of Pinned scrolls out of view. The wide recordings missed some frames, especially in Dark. The comparison also showed earlier, smoother recordings separately, all at normal speed.

21 December 2026: [Pinned sessions in their status groups](assets/pinned-in-status-group.html) compares the original placement with a second card in the status group. The [proposed-screen review](assets/pinned-in-status-group.html#review) records both independent critiques, the corrections and the reason for keeping the coloured marks.
