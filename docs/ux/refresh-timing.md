# Refresh timing

**Status:** Implemented in 0.1.3, with pull-request progress refined in 0.1.4. The Live control and Board updates panel were replaced in 0.1.6; see [Board updates](board-updates.md) and the rules in [DESIGN.md](../../DESIGN.md#board-updates).

For 0.1.6 the intervals below are defaults. The board reads them, and the Still waiting delay, through one function, `timingSettings` in [`watch-sessions/timing.mjs`](../../watch-sessions/timing.mjs), which keeps each valid saved value and uses the default for the rest. [Session timing settings](session-transitions.md#session-timing-settings) lists every duration; each one can be changed in **Board menu > Session timing**, and a change applies at the next check without a restart. Live and About describe the saved values, not the defaults.

## Decision

Hover over or focus the Live control in the header for a short summary; select it, or its arrow, to open the Board updates panel. The panel shows session reading and pull-request checking separately. For session reading, and for each GitHub host, it keeps the last attempt, the last success and the current failure apart, so a failure never hides when the last good result arrived. The board scan time is not taken as proof that a read worked; with no success the panel says No successful check recorded. Name only recorded causes: a command that could not start, authentication failure, access denial or timeout. Name only known hosts. A missing GitHub command line is different: Control Tower searches only at startup, so a new installation requires a restart, not Check again.

A change to a session file normally updates the board directly. The reader also checks for missed changes every minute and rereads all sessions every ten minutes, by default; both are saved settings. Before the first result, the control says Reading instead of displaying the current clock time or zero counts.

Check again in the panel uses the existing combined Refresh route. It is disabled while a request runs and never clears a failure at the start. When a request takes longer than the saved delay (15 seconds by default), the panel says Still waiting; that is a notice, not a failure, and a late valid result replaces it.

Pull-request checking uses a small ring in the same Live control. The control and board keep their positions when checking starts, finishes or fails. Only failure adds a warning border and triangle. Existing pull-request cards remain in place while their old readiness facts become explicitly unconfirmed; a successful read may add or remove cards.

## Reason

Gabo could not tell whether the board was current or how long to wait for a change to appear.

On 24 November 2026, Gabo said the checking banner moved the screen and was disruptive. Routine background work needs a quiet hint, not a banner between cards.

## Samples

The [Live panel](assets/live-panel.png) is the approved historical placement sample, kept unchanged. The current panel also contains pull-request progress and failure details. Go to and Refresh stay next to search when they fit; both are in the actions menu in a narrow window.

## Review record

**21 December 2026, finished.** See the [board review](cards.md#review-record) for narrow search with both notification marks and the [Board updates review](board-updates.md#review-record) for the command line warnings. Neither review called for a change to the check intervals.

**18 December 2026, proposed.** [Narrow search](assets/narrow-search.html) and [GitHub command line failures](assets/board-updates-0.1.6.html). See the [combined review and recheck](assets/board-display-review.html#review).
