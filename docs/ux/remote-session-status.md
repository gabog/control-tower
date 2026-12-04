# GitHub-hosted remote session status

**Status:** Proposal for review in [issue #19](https://github.com/gabog/control-tower/issues/19); not approved for implementation and not assigned to a version. Prepared 4 December 2026. The issue is the source of truth for scope, decisions and the proof checklist; this page holds the design and mockup.

## Decision for review

Limit this proposal to Copilot sessions that can be matched to a GitHub-hosted task by the exact session ID. Other remote machines and unsupported hosts remain **Status not confirmed**. Preserve Control Tower's existing board, card grid, status vocabulary, themes and Notifications drawer.

Show **Working** only from fresh exact-match evidence. Show **Needs you · Input requested** when the task reports `waiting_for_user`, without request text, choices or a guessed request type. The generic state may include a question, permission or plan; those request types and their contents are not part of this proposal. For an idle task, apply existing PR rules only after checking for higher-priority input, stop, failure and background work.

**Stopped**, **Failed** and a running background command are proof-gated. Show them only if a supported Windows source distinguishes them from idle or missing data. Otherwise show **Status not confirmed**, document the missing evidence and return the scope for a decision.

Record only status transitions actually observed after monitoring begins. Do not add a synthetic current-state history item or replay an active state after startup or reconnect. Desktop alerts are limited to new Needs you, Stopped and Failed transitions. Reuse the existing Needs you alert toggle and selected sound for all three remote alerts; add no settings. Working, idle and PR placement do not alert; repeated reads do not create duplicate history or alerts.

## Mockup

The [interactive mockup](assets/remote-session-status.html) shows the current board with a state selector, a simulated Windows-alert preview and the Notifications drawer in Light, Dark and Cool Breeze. Every session name and time is invented. The page makes no network calls and does not control a session. It is not built and is not approval to implement.

| State | Dark | Light | Cool Breeze |
|---|---|---|---|
| Working | ![Working in Dark](assets/remote-session-status-working-dark.png) | ![Working in Light](assets/remote-session-status-working-light.png) | ![Working in Cool Breeze](assets/remote-session-status-working-breeze.png) |
| Needs you | ![Needs you in Dark](assets/remote-session-status-needs-dark.png) | ![Needs you in Light](assets/remote-session-status-needs-light.png) | ![Needs you in Cool Breeze](assets/remote-session-status-needs-breeze.png) |
| Status not confirmed | ![Unconfirmed in Dark](assets/remote-session-status-unknown-dark.png) | ![Unconfirmed in Light](assets/remote-session-status-unknown-light.png) | ![Unconfirmed in Cool Breeze](assets/remote-session-status-unknown-breeze.png) |

## Proof before approval to build

- Verify exact task/session matching and the Windows task read from the packaged app, with measured before/during/after update delay.
- Test unmatched, stale, unsupported, access-denied and recovered reads.
- Test `waiting_for_user` as a generic input-needed state without implying its request type or exposing content.
- Exercise a controlled stop, controlled failure and long-running background command. Do not map `idle`, missing data or a closed connection to Stopped or Failed.
- Verify PR precedence, filters, counts, restart and reconnect behavior, transition-only history and the three allowed alert types.
- Use a disposable session and synthetic Windows pilot only. Complete the two independent Impeccable reviews before Gabo approves implementation.

## Likely code areas, subject to proof

`watch-sessions/cards.mjs`, `watch-sessions/index.mjs`, `watch-sessions/stores.mjs`, `launch/worker.mjs`, `launch/alerts.mjs`, notification history and the board renderer. No code change is authorized by this proposal.

## How it will be checked if approved

Exact identity matching; current and stale data; unmatched task; access denial and recovery; `in_progress`, `waiting_for_user` and `idle`; stop, failure and background-command proof; PR precedence; transition-only history; no replay or duplicate alerts; all three allowed remote alert types obey the existing Needs you toggle and selected sound, with no new setting; card counts and filters; restart behavior; Windows package and synthetic pilot; all three themes; keyboard and reduced motion. A missing source field is reported as unknown, never as a guessed state or zero.

## Not included

Other computers and hosts, separately identified permissions or plan approvals, request text, chat history, model or cost information, and session-control actions. This proposal does not explain or close [issue #18](https://github.com/gabog/control-tower/issues/18). Other machines are tracked in [issue #12](https://github.com/gabog/control-tower/issues/12).
