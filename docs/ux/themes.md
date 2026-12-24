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
- Switching between Appearance and another Settings section never moves the title, close button or category list. The Board menu's height follows the selected section; on shorter screens, only the selected section's content scrolls.
- The Board menu starts 13 px below the window top and can extend to 13 px above the bottom. At 540 px wide and narrower, the categories stay above the selected section in three columns. [Settings fits its content](assets/settings-fits-content-2026-12-21.html) shows all six sections, the warning and error states, and the approved dimensions.

## Samples

| Dark | Light | Cool Breeze |
|---|---|---|
| ![Dark](assets/session-icons-cards-dark.png) | ![Light](assets/session-icons-cards-light.png) | ![Cool Breeze](assets/session-icons-cards-breeze.png) |

## Review record

**23 December 2026, source renderer.** Reviewer A scored the paired screens 30/40 and asked to check the minimum width and recapture the warning after the dialog finished opening. Reviewer B found only the three [approved pinned status borders](pinned.md#review-record). In the recheck, the old and new mockup frames and the source renderer all measured 416 px wide at 450 by 420. The warning matched the approved height and wording in all three themes. No design change was needed. This review used made-up data in the board renderer, without a desktop window.

**18 December 2026, proposed.** Reviewer A scored the design 28/40 and found that allowing a height change needed Gabo's explicit approval. It also asked how far the bottom moves, what clicking outside does and how the wider category list changes line wrapping. The mockup shows all three. Reviewer B found no issue in the proposed rules; the detector findings covered the board's existing card marks and the mockup page's note box and code font. Gabo approved the exact rule and mockup on 21 December 2026.

**21 December 2026, finished.** The [finished board review](cards.md#review-record) covers compact controls and Close outlines, the [Performance review](performance.md#review-record) covers the destructive button and the [pinned review](pinned.md#review-record) explains why the three coloured borders stay.

**18 December 2026, proposed.** The [combined review and recheck](assets/board-display-review.html#review) covers the [Close outline](assets/panel-close.html), [sound controls](assets/sound-names.html) and [Performance colours](assets/item-10-performance-about.html) in all three themes.
