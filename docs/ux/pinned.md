# Pinned cards

## Layout

**Status:** Built. **Decided:** 23 November 2026.

Pinned sessions use the same side-by-side cards as every other group, instead of full-width rows. A pushpin marks them, not a star. New pins go first, and dragging sets their saved order. A pinned session never leaves Pinned on its own. When it needs Gabo, failed or stopped, it gets a coloured Needs you, Failed or Stopped mark, keeps its saved spot and still counts in the attention total. When its own pull request is ready for a manual merge, the pull request also gets a row in Ready to merge. Only Snooze or Dismiss takes it out of Pinned.

**Reason:** Gabo compared the two layouts with the same sessions and chose matching cards. On 2 December 2026 he decided that pinned cards always stay pinned (changed in 0.1.6, built 3 December 2026); the coloured mark and the attention count keep failures and stops visible.

| Cards (chosen) | Rows (before) |
|---|---|
| ![Cards](assets/pinned-layout-cards.png) | ![Rows](assets/pinned-layout-rows.png) |

Mockup: [pinned-layout-comparison.html](assets/pinned-layout-comparison.html).

## Highlight when a pinned card changes state

**Status:** Implemented in 0.1.3. **Decided:** 24 November 2026.

When a pinned session changes state but stays in Pinned, the card does not move. Instead:

- Its border and a thin 3 px ring take the new state's color.
- The color holds for about half a second and fades back, 2.2 seconds in total.
- With Full effects, a ring also expands from the status dot. Reduced keeps only the color fade.
- It plays once per real state change. If the change happened while the window was hidden or minimized, it plays once when Gabo returns.
- It does not play for a refresh with no change, a message in the same state, or a theme change.

**Reason:** a pinned card stays in place, so without a highlight Gabo could not see that it changed.

![Pinned card highlight, Full and Reduced](assets/pinned-card-effects.gif)

Mockup: [pinned-change.html](assets/pinned-change.html).

## Session icon tooltips

**Status:** Implemented in 0.1.3. **Decided:** 24 November 2026.

The 0.1.2 icon used the operating system's title tooltip and could not take keyboard focus, whether pinned or not. The comparison did not establish that dragging was the cause of the missing native tooltip.

The icon is now a focusable button. Hover, focus or tapping it opens the board's tooltip without opening the session. A press on the icon does not start reordering. Drag elsewhere on the card to move it; dragging dismisses the tooltip.

**Reason:** session icons need the same explanation in Pinned as in other groups, including for someone using a keyboard.
