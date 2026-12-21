# Themes

**Status:** Built. **Decided:** 19 November 2026, when Gabo asked for Light, Dark and Cool Breeze themes and a design review of the look.

## Decision

Control Tower has three complete themes: **Light** (cool blue), **Dark** (deep blue with cyan) and **Cool Breeze** (pale green and teal). Each theme defines every named color for text, accents, states and pull requests in [`board/styles.css`](../../board/styles.css). The native window frame colors in [`launch/main.mjs`](../../launch/main.mjs) change together with them.

## Reason

Gabo asked for light, dark and Cool Breeze themes. A complete palette per theme, instead of a few overrides, keeps every state readable in every theme.

## Rules

- Every new color is added to all three themes at once, by name.
- Every mockup and screenshot is checked in all three themes before it is shown.
- Translucent cards and soft highlights give depth. Backdrop blur is only for the menu and palette, not for scrolling cards.
- In Appearance, each theme button shows a miniature board in that theme's own colors. Changing the current theme must not recolor the other previews. The selected button has a visible outline and a pressed state for screen readers.
- Switching between Appearance and another Settings section never moves or resizes the window. All sections share the space the largest one needs. On shorter screens, only the selected section's content scrolls.

## Samples

| Dark | Light | Cool Breeze |
|---|---|---|
| ![Dark](assets/session-icons-cards-dark.png) | ![Light](assets/session-icons-cards-light.png) | ![Cool Breeze](assets/session-icons-cards-breeze.png) |

## Review record

**21 December 2026, finished.** The [finished board review](cards.md#review-record) covers compact controls and Close outlines, the [Performance review](performance.md#review-record) covers the destructive button and the [pinned review](pinned.md#review-record) explains why the three coloured borders stay.

**18 December 2026, proposed.** The [combined review and recheck](assets/board-display-review.html#review) covers the [Close outline](assets/panel-close.html), [sound controls](assets/sound-names.html) and [Performance colours](assets/item-10-performance-about.html) in all three themes.
