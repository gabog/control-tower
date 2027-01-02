# Control Tower UX style guide

This guide records the user interface decisions for Control Tower, why each was made, and the samples that were approved. It exists so the reasoning is kept in the repository and does not depend on any one chat session. [DESIGN.md](../../DESIGN.md) is the short rule set for the board; this guide holds the history and samples behind those rules.

Each topic states the decision, the reason, the date, and whether it is **Built** (in the app today) or **Proposed** (approved, not built yet). Some topics say **Approved, not built**, which means the same as Proposed. When a proposed item is built, change its status here and move the rule into DESIGN.md in the same change.

Work is planned in [GitHub issues](https://github.com/gabog/control-tower/issues); an issue that changes the screen links its approved mockups here. The [0.1.6 plan](../releases/0.1.6.html) and its [handoff](../releases/0.1.6.md) record earlier screen changes with their mockups, and are not updated.

| Topic | What it covers | Status |
|---|---|---|
| [Themes](themes.md) | Light, Dark and Cool Breeze | Built |
| [Settings and About](settings.md) | Search, narrow navigation, keyboard focus, [Windows app updates](settings.md#app-updates), [local problem records](../diagnostics.md), reviewed reports and crash dump consent | Built |
| [Cards](cards.md) | Card grid, status line, session icons and ready pull requests | Implemented |
| [Alerts and sounds](cards.md#sound-previews) | Play feedback, [review record](cards.md#review-record) and [notification history](cards.md#notification-history) | Built |
| [Pinned cards](pinned.md) | Pinned layout, tooltips and state-change highlight | Implemented |
| [Moving sessions between groups](session-transitions.md) | Work statuses, [timing settings](session-transitions.md#session-timing-settings), pin and hide rules, PR reviews, diagrams and examples | Built. Priority approved 2 December 2026; pin placement changed 21 December 2026 |
| [Motion](motion.md) | Card glide, lift and land, Visual effects | Implemented |
| [Refresh timing](refresh-timing.md) | Update frequency and last check | Implemented |
| [Board updates](board-updates.md) | Live hover summary and Board updates panel | Built |
| [Local performance measurements](performance.md) | Local resource and timing history, About controls, privacy and baseline evidence | Built |
| [GitHub-hosted remote session status](remote-session-status.md) | Exact task matching, status precedence, transition history and alerts | Proposal for review in [issue #19](https://github.com/gabog/control-tower/issues/19); not approved, no version assigned |
| [Review process](review-process.md) | How a design change gets approved | In use |

All samples live in [assets](assets/). The HTML samples are self-contained mockups that open in any browser; the PNG and GIF files are screenshots and recordings of them.

The [board display review](assets/board-display-review.html) links the separate card, [pinned session](assets/pinned-in-status-group.html), Filters, search, earlier Board menu, Performance and Board updates comparisons. It includes both bottom-line options and the [proposed-screen review record](assets/board-display-review.html#review). Use the [Settings page](assets/control-tower-settings.html) for the current layout.

## 0.1.6 screen mockups

The readable plan embeds these examples and links to the standalone pages. They were drawn before the build. Where an approved mockup and the app differ, the difference is fixed or Gabo accepts it, as described in [process](../process.md#issues-plans-and-mockups). Item 3 uses the account-read warning and recovery states in the existing [Board updates mockup](assets/board-updates-0.1.6.html), so its wording has one source.

- Item 2: [Project filter includes its own session](assets/item-2-project-filter.html).
- Item 4: [Moving a card keeps your reading place](assets/item-4-scroll-stability.html).
- Item 5: [Confirmed and unknown pull-request readiness](assets/item-5-ready-to-merge.html).
- Item 7: [App name and version in the title bar](assets/item-7-titlebar-version.html).
- Item 8: [Recognizing an existing extended local folder path](assets/item-8-extended-folder-path.html).
- Item 9: [Status order and timing settings](assets/item-9-status-and-timings.html). Its pin example predates the [21 December 2026 decision](pinned.md): the shortcut keeps its place and the ordinary card moves with its status.
- Item 10: [Performance measurements in About](assets/item-10-performance-about.html).

## Proposals under review

These mockups belong to open issues. They are not approved and are not assigned to a version; the version is whatever the merge build calculates when the work ships.

- [GitHub-hosted remote session status](assets/remote-session-status.html) for [issue #19](https://github.com/gabog/control-tower/issues/19). Synthetic data only; not built.

## Approved mockups for issues

- [Windows app updates in About](assets/control-tower-update-settings.html) and the [Setup version line](assets/control-tower-setup-version.html) for [issue 61, Check for and install Control Tower updates from Settings](https://github.com/gabog/control-tower/issues/61).
- [Full-page Settings and local troubleshooting](assets/control-tower-settings.html), approved 28 December 2026 for [issue 1, Keep local crash and freeze records on this computer](https://github.com/gabog/control-tower/issues/1). The example includes the separate crash dump choice. See the [navigation and review record](settings.md).
- [Pull request marks on session cards](assets/pull-request-marks-2026-12-21.html), approved 21 December 2026 for [issue #7](https://github.com/gabog/control-tower/issues/7).
- [Settings fits its content](assets/settings-fits-content-2026-12-21.html) for [issue #4](https://github.com/gabog/control-tower/issues/4) records the earlier floating dialog approved 21 December 2026. Full-page Settings replaces it.

## Earlier approved mockups

These come from the 0.1.3 review on 24 November 2026. Later decisions changed parts of them: a ready pull request appears only in Ready to merge, and approvals show as "Approved (2)". The proposal and review pages they belong to are in [history](../history/README.md).

- [Ready to merge and refresh timing](assets/ready-to-merge-and-refresh-2026-11-24.html), with approvals and checks as icons and pull request review states such as "In review" on session cards.
- [Bell marks](assets/bell-marks.html): a neutral unread count, with only the request mark in the Needs you color.

## Rules for every change

- Plain words in the interface. Pair every state with a word, never color alone.
- No long dashes (the em dash and en dash characters) anywhere in the interface or these documents.
- Keep the look Gabo approved. A new look needs his explicit approval.
- An approved mockup is part of the requirement. Before a version is called finished, the real app is compared with each approved mockup side by side.
- Mockups come before code, and every proposed screen goes through the [review process](review-process.md).
