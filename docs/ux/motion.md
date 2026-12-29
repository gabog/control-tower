# Motion

## Built today

- When session activity changes the board, visible cards lift, travel and land in 350 ms. A card that moves to another group then gets one 320 ms border highlight in the new group's color. Several cards can travel together.
- Nothing travels on first load, filtering, searching, expanding a group or restoring the window. A [pinned card](pinned.md) that changed state while hidden gets one color highlight on return instead.
- **Settings > Window and motion > Visual effects** offers **Match Windows** (default), **Full** and **Reduced**. Reduced keeps fades and color changes, but nothing slides, rises, pops or grows. Match Windows follows the Windows animation setting, which Remote Desktop also turns off.
- **Animate card moves** is a separate switch: with Full it gives glide and highlight, with Reduced only the highlight, and off gives neither.
- When the board is scrolled down, it normally keeps the card being read in place. The card being read is the fully visible one with keyboard focus, otherwise the fully visible one under the pointer or nearest the middle of the window. Other cards travel around it. When that card is itself the one that moves, the card just above where it was stays still instead. This is the same in Full and Reduced, at every window width.
- Opening [Settings](settings.md) remembers that reading position before hiding the board. On return, use the cards' resting positions, not the start of their entrance animation. A live update above the reading card can change the scroll offset without moving the card on screen.
- When a background update reorders the same cards and the heading of the group being read stays in the same position in the board, the board keeps its scroll position while any part of that heading is visible. This holds when rows change height, when another request is pending, and when the board draws updates after being hidden. If shorter rows put the old position past the end, scrolling stops at the new end. A card under a resting pointer can move with its group without moving the whole board. A fully visible card with keyboard focus still takes priority. At the top, a reorder leaves the board at the top. Scrolling, Go to a session and pin dragging keep their existing behavior.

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

## Review record

**22 December 2026, [Board jumps when cards reorder after scrolling down](https://github.com/gabog/control-tower/issues/56).** The proposed Impeccable design review supported preserving visible headings while retaining keyboard reading. It identified the partially visible heading and asked for the pointer rule to be documented. The independent mockup scan found only its existing font-size and pin-border choices. Gabo approved the local fix without a new visual design.

The finished Impeccable design review found no new visual issue across Light, Dark and Cool Breeze on the generated Windows board. The independent scan found three existing accent-border warnings on unchanged styles. The final look was checked again after covering partially visible headings; the toolbar, neighboring headings, pin shortcuts, colors and spacing still matched the approved design. Only the cards in the reordered group moved.

**23 December 2026, [review follow-up](https://github.com/gabog/control-tower/pull/57).** The proposed design review supported keeping headings still when an update was deferred or rows shorten, and asked for coverage at the scroll limit. The finished review compared the two-column Waiting on others group before and after the tall cards came together. The heading and styling were unchanged. The independent scan found only the existing accent-border warnings. The generated Windows run checked both deferred-update paths, keyboard focus, card movement and the browser's scroll limit.
