# Motion

## Built today

- When session activity changes the board, visible cards lift, travel and land in 350 ms. A card that moves to another group then gets one 320 ms border highlight in the new group's color. Several cards can travel together.
- Nothing travels on first load, filtering, searching, expanding a group or restoring the window. A [pinned card](pinned.md) that changed state while hidden gets one color highlight on return instead.
- **Board menu > Window and motion > Visual effects** offers **Match Windows** (default), **Full** and **Reduced**. Reduced keeps fades and color changes, but nothing slides, rises, pops or grows. Match Windows follows the Windows animation setting, which Remote Desktop also turns off.
- **Animate card moves** is a separate switch: with Full it gives glide and highlight, with Reduced only the highlight, and off gives neither.
- When the board is scrolled down, a change keeps the card being read at the same place in the window, so the page does not jump. The card being read is the one with keyboard focus, else the one under the pointer, else the one nearest the middle of the window. Other cards travel around it. When that card is itself the one that moves, the card just above where it was stays still instead, and the moving card travels away. This is the same in Full and Reduced, at every window width. Built in 0.1.6 (item 4).

Interactive preview of travel, landing and the pinned state change: [motion-preview.html](assets/motion-preview.html).

## Lift, fly and land

**Status:** Implemented in 0.1.3. **Decided:** 24 November 2026.

When session activity moves a card within or between groups, the card lifts slightly from the panel (a small size increase and a deeper shadow), moves to its new position, and settles back to its normal size and shadow. Reduced does not travel and keeps the arrival highlight. Turning Animate card moves off suppresses both.

**Reason:** Gabo found the 240 ms movement too fast to notice, asked to slow it down a little, then asked for the card to look like it lifts off, flies and lands.

![Lift, fly and land](assets/card-movement-lift.gif)

The slower flat movement shown before the lift was added: [card-movement-slower.gif](assets/card-movement-slower.gif).

## Rules

- Motion explains a change; it never decorates.
- Keep heavy effects out of the scroll path.
- Respect forced colors and the Visual effects setting in every new animation.
