# Control Tower UX style guide

This guide records the user interface decisions for Control Tower, why each was made, and the samples that were approved. It exists so the reasoning is kept in the repository and does not depend on any one chat session. [DESIGN.md](../../DESIGN.md) is the short rule set for the board; this guide holds the history and samples behind those rules.

Each topic states the decision, the reason, the date, and whether it is **Built** (in the app today) or **Proposed** (approved for the next version, not built yet). Some topics say **Approved, not built**, which means the same as Proposed. When a proposed item is built, change its status here and move the rule into DESIGN.md in the same change.

The latest UI plan is the [0.1.6 handoff](../releases/0.1.6.md) with its readable [HTML plan](../releases/0.1.6.html). The current [0.1.7 handoff](../releases/protected-main-and-builds.md) and [HTML plan](../releases/protected-main-and-builds.html) change release engineering only: PR checks, automatic Windows pre-releases and version/retention rules. They introduce no app screen, motion or mockup changes. Work after 0.1.6 is tracked as [GitHub issues](https://github.com/gabog/control-tower/issues).

| Topic | What it covers | Status |
|---|---|---|
| [Themes](themes.md) | Light, Dark and Cool Breeze | Built |
| [Cards](cards.md) | Card grid, status line, session icons and ready pull requests | Implemented |
| [Pinned cards](pinned.md) | Pinned layout, tooltips and state-change highlight | Implemented |
| [Moving sessions between groups](session-transitions.md) | Work statuses, [timing settings](session-transitions.md#session-timing-settings), pin and hide rules, PR reviews, diagrams and examples | All rules approved 2 December 2026; Built for 0.1.6 |
| [Motion](motion.md) | Card glide, lift and land, Visual effects | Implemented |
| [Refresh timing](refresh-timing.md) | Update frequency and last check | Implemented |
| [Board updates](board-updates.md) | Live hover summary and Board updates panel | Built for 0.1.6 |
| [Local performance measurements](performance.md) | Local resource and timing history, About controls, privacy and baseline evidence | Built for 0.1.6, not released |
| [GitHub-hosted remote session status](remote-session-status.md) | Exact task matching, status precedence, transition history and alerts | Proposal for review in [issue #19](https://github.com/gabog/control-tower/issues/19); not approved, no version assigned |
| [Review process](review-process.md) | How a design change gets approved | In use |

All samples live in [assets](assets/). The HTML samples are self-contained mockups that open in any browser; the PNG and GIF files are screenshots and recordings of them.

## 0.1.6 screen mockups

The readable plan embeds these examples and links to the standalone pages. They were drawn before the build. Where an approved mockup and the app differ, the difference is fixed or Gabo accepts it, as described in [process](../process.md#plans-and-mockups). Item 3 uses the account-read warning and recovery states in the existing [Board updates mockup](assets/board-updates-0.1.6.html), so its wording has one source.

- Item 2: [Project filter includes its own session](assets/item-2-project-filter.html).
- Item 4: [Moving a card keeps your reading place](assets/item-4-scroll-stability.html).
- Item 5: [Confirmed and unknown pull-request readiness](assets/item-5-ready-to-merge.html).
- Item 7: [App name and version in the title bar](assets/item-7-titlebar-version.html).
- Item 8: [Recognizing an existing extended local folder path](assets/item-8-extended-folder-path.html).
- Item 9: [Status order and timing settings](assets/item-9-status-and-timings.html).
- Item 10: [Performance measurements in About](assets/item-10-performance-about.html).

## Proposals under review

These mockups belong to open issues. They are not approved and are not assigned to a version; the version is whatever the merge build calculates when the work ships.

- [GitHub-hosted remote session status](assets/remote-session-status.html) for [issue #19](https://github.com/gabog/control-tower/issues/19). Synthetic data only; not built.

## Earlier approved mockups

These come from the 0.1.3 review on 24 November 2026. Later decisions changed parts of them: a ready pull request appears only in Ready to merge, and approvals show as "Approved (2)". The proposal and review pages they belong to are in [history](../history/README.md).

- [Ready to merge and refresh timing](assets/ready-to-merge-and-refresh-2026-11-24.html), with approvals and checks as icons and pull request review states such as "In review" on session cards. Neither part is built yet ([issue 7](https://github.com/gabog/control-tower/issues/7)).
- [Bell marks](assets/bell-marks.html): a neutral unread count, with only the request mark in the Needs you color.

## Rules for every change

- Plain words in the interface. Pair every state with a word, never color alone.
- No long dashes (the em dash and en dash characters) anywhere in the interface or these documents.
- Keep the look Gabo approved. A new look needs his explicit approval.
- An approved mockup is part of the requirement. Before a version is called finished, the real app is compared with each approved mockup side by side.
- Mockups come before code, and every proposed screen goes through the [review process](review-process.md).
