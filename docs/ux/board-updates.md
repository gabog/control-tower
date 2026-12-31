# Board updates

**Status:** Built (in 0.1.6). Gabo approved this design on 25 November 2026 for the [0.1.6 plan](../releases/0.1.6.md) (item 1). Its rules now live in [DESIGN.md](../../DESIGN.md#board-updates); they are kept below as the approved record.

## Decision

The Live control in the header becomes a two-step status control. Hover or keyboard focus gives a short summary. A visible arrow and click, Enter, Space or tap open a persistent Board updates panel. The panel keeps session reading separate from pull-request checking and states the consequence of any warning before Problem details are expanded.

The [approved mock](assets/board-updates-0.1.6.html) is the source for exact wording, actions and consequences. It holds an interactive catalogue of every example state (healthy, checking, starting, empty, CLI only, partial, account, discovery, GitHub command line not found, GitHub command line cannot start, two hosts with different failures, session, database, duplicates, stale, unknown pull request, unsupported, untrusted, both failing, reconnect, first failure, invalid response), retry outcomes, copying outcomes, all three themes, and narrow and short windows. The hover-only variant in the mock is kept for reference and was not chosen.

## Rules

1. **Severity:** error, then warning, then checking, then healthy. A lost or unreadable board, a failed first read with no usable board, or several failing sources is an error. Starting the first read is neutral, not a failure. One failing source, partly unreadable records, an expired pull-request result or a configuration problem is a warning. Every source's own result stays visible.
2. **Header words:** Live, Check updates, Updates failed and Reconnecting, each with a symbol as well as color. The control does not resize when the status changes. When the Windows buttons leave too little room for search, the title bar uses the symbol and arrow instead of clipping the words. The accessible name always includes the full status, and so does the tooltip when the words are hidden. [Design](../../DESIGN.md#board-updates) gives the width rule.
3. **First and empty reads:** show Reading until a usable board arrives. Before that first result, never show invented sessions, zero counts implying a successful read, or success times. An empty successful read says nothing matched. A CLI-only user without the desktop database is normal, not an error.
4. **Warnings:** a short colored message in the panel says what is unavailable and what still works. No banner above the cards, no sound and no desktop notification for routine checks.
5. **Check again:** uses the existing combined Refresh. Keep its accent fill and contrasting label on hover and while Space or the mouse button is held. In high contrast, keep the system colors. Show the whole keyboard focus outline without moving the buttons. Disable Check again while a request runs. It never clears a failure at the start, and one source recovering never clears another source's failure.
6. **Slow requests:** after the saved delay (default 15 seconds) say Still waiting, not failed. This is a notice, not a timeout or a repeat. A late valid result replaces it. Use the actual saved check intervals in the panel; the mock illustrates the defaults. See [Session timing settings](session-transitions.md#session-timing-settings).
7. **Connection and board recovery:** an open connection or completed retry is not enough. Keep Reconnecting, a first-read failure or an unreadable-response error until a fresh valid board arrives.
8. **Timestamps:** keep last attempt, last success and current failure separately for sessions and for each GitHub host. The board scan time is not proof of success. With no success, say No successful check recorded. This is new data work.
9. **Pull-request truth:** never say ready while any readiness fact is unknown, expired or being rechecked. A failed host read leaves its pull requests unconfirmed. An incomplete details read affects only the pull requests whose readiness could not be checked; already confirmed rows on the same host stay ready. A ready row replaces the ordinary card unless the session is in Needs you, Failed, Stopped or Working. Keep the shortcut and hold the row through a recheck. Keep pin order, board scroll and unrelated cards in place.
10. **Configuration problems:** no retry button for missing tools, unsupported providers or a blocked host. No sign-in, install, restart, host-edit or external-page button. The panel never changes accounts or trusted hosts.
11. **Causes:** distinguish a missing GitHub command line from a command that could not start. When missing, name the search locations without expanding personal paths, show installation and sign-in instructions and require a restart. A failed start names the host and keeps Check again. Suggest reinstalling only when all failed hosts report that cause. Name authentication, access or timeout failures only when recorded. An account-read failure does not identify a host or prove sign-out.
12. **Copying:** copy only the visible summary, the host name and a reviewed error category. Never raw output, tokens, account identity, session text, local paths or database contents. If the clipboard fails, show the safe text to copy by hand.
13. **Hover, keyboard and touch:** tooltip after 350 ms, stays while the pointer is over it, hides 250 ms after leaving both. Focus shows it at once; Escape hides it. Opening the panel focuses Close. Close, Escape or a second click closes and returns focus. Clicking outside closes without taking focus. Touch never needs hover.
14. **Panel lifetime and layout:** background updates change text in place and keep expanded explanations, focus and scroll. A resolved problem stays expanded, marked Resolved, until closed. No animation for status changes. Header, Close and footer stay reachable; the body and an unusually long footer scroll independently within narrow or short windows. All three themes and reduced motion apply.
15. **Mock controls** (example state, retry and copy outcomes, window size buttons) exist only for review and are not part of the app.

## Source responsibilities

| Source | Responsibility |
|---|---|
| `board/app.js`, `board/view.html`, `board/styles.css` | Header control, tooltip, panel, state precedence and copy |
| `watch-sessions/index.mjs` | Session read outcome and last-attempt and last-success times |
| `open-session/ready-pulls.mjs` | Per-host GitHub read outcome, recorded cause and readiness facts |
| `launch/server.mjs` | The existing refresh route used by Check again |

The mock cites the current starting points: `board/app.js:544-560`, `board/view.html:17-18`, `watch-sessions/index.mjs:377-404`, `open-session/ready-pulls.mjs:165-207` and `launch/server.mjs:113`. Line numbers may move.

## Verification

Exercise every catalogue state with its exact copy, each source recovering alone, full recovery, a failed request, a late result and blocked copying, in Light, Dark and Cool Breeze, wide, narrow and short windows, with keyboard, touch and reduced motion. Then follow the [review process](review-process.md). When built, change the status here to Built, move the rules into [DESIGN.md](../../DESIGN.md) and update [Refresh timing](refresh-timing.md).

## Reason

The current panel does not say which source failed, what still works or what to do, and a generic failed command must not read as a sign-out. The approved design pairs a quick hover summary with a panel that opens on click, so details stay in place while they are read.

## Review record

**30 December 2026, status words and cleared search.** The proposed critique scored 33/40 and found that the search icon and shortcut would disappear in the approved 981px example. The adjusted width keeps them there. The finished critique scored 37/40 and found no further issue. The detector found only the three approved pinned-card borders and no issue in the [narrow search example](assets/narrow-search.html).

The Windows app kept the full prompt after clearing either search scope at 500px with both notification marks visible. At 800px, the status symbol and arrow fit, and hover and keyboard focus gave the full status in Light, Dark and Cool Breeze, for normal, warning and error states. The full label returned when enough space was available, without clipping.

**30 December 2026.** The [compact title-bar review](cards.md#review-record) confirms that the symbol, arrow, tooltip and keyboard action remain available when Windows leaves too little room for the full button label.

**30 December 2026, compact arrow recheck.** The proposed and finished design reviews both scored 33/40. The 12px arrow now fits beside each status symbol without reducing the search space. In the actual Windows app at 450 by 420, the normal, warning and error states fit in Light, Dark and Cool Breeze. Keyboard focus showed the summary, and Enter opened Board updates in each case. The detector found only the unchanged, approved pinned-card borders.

**26 December 2026, partial readiness warning.** Reviewer A scored the wording and existing panel 36/40. On the shortest window, the pull request row starts below the visible part of the panel, so the warning at the top now says both what could not be checked and what stays ready. Reviewer B found that this warning could still promise readiness during a full retry; the warning now says readiness is being checked again and retains the earlier reason. The detector found only the three approved [Pinned status marks](pinned.md#layout). The synthetic board in Edge without a desktop window kept the warning and actions reachable in Light, Dark and Cool Breeze at 981 by 660 and 450 by 420. Keyboard focus still returns to the header control on Escape.

**22 December 2026, finished Check again correction.** Reviewer A scored the panel 37/40. Both reviewers found the label readable on hover and during a press, but the scrolling footer clipped the left side of the keyboard focus outline. Reviewer B's three border warnings were the approved [Pinned status marks](pinned.md#layout).

The footer now leaves room for the outline without moving either button. In the example and the Windows app, all four sides were visible on Tab and while holding Space in Light, Dark and Cool Breeze at 981 by 760 and 450 by 420, with ordinary colors and emulated high contrast. The system hover border remained visible. Cancelling either press kept the panel open without starting a check.

**22 December 2026, proposed Check again correction.** Reviewer A scored the [example](assets/board-updates-0.1.6.html) 37/40. Both reviewers found the label readable but saw the system hover border disappear in high contrast. Limiting the fill change to ordinary colors restored that border on hover and mouse press in all three themes at 981 by 760 and 450 by 420. Reviewer B's wording warning concerned existing instructions about actions the panel must not take. Those instructions stay.

**21 December 2026, finished.** Neither reviewer found a problem with the three GitHub command line warnings. The [finished board review](cards.md#review-record) covers the other controls in the header. Gabo approved separate recovery text for a missing program, a program that cannot start and different failures across hosts.

Rechecked the Windows app against the approved examples in Light, Dark and Cool Breeze at 981 by 760 and 450 by 420. The reason and recovery matched in all 18 comparisons.

On 21 December Gabo accepted the differences in times, line wrapping, keyboard focus and scroll position.

**18 December 2026, proposed.** [GitHub command line not found, unable to start and mixed host failures](assets/board-updates-0.1.6.html). The [combined review record](assets/board-display-review.html#review) covers both critiques and the recheck of the warning and recovery text at both sizes.
