# Review process for design changes

**Status:** In use. The two-reviewer step was added on 24 November 2026.

1. Make a mockup of every proposed screen, in all three themes, before writing code. Animations are shown as GIFs at normal speed.
2. Run an Impeccable critique of all proposed screens with **two independent reviewers**. Merge their findings into one list.
3. Review the findings and the proposed changes with Gabo. Nothing is built until he says to start.
4. After building, run the Impeccable critique again on the finished screens, fix the findings in one batch, and check again.
5. Update this guide: change the topic's status to Built, keep its samples, and move its rule into [DESIGN.md](../../DESIGN.md).
6. Keep the plan in step: when a request, decision or mock changes, update the readable release plan (for example `docs/releases/0.1.6.html`), its Markdown handoff (`docs/releases/0.1.6.md`), the mock in [assets](assets/) and the topic here in the same change. Each request keeps its status, reason, mock and code mapping, and how it will be checked.

**Reason:** Gabo asked for the two-reviewer critique of the proposed screens before he approves a build, so problems are found in mockups rather than in code. Keeping the samples here means a new session can see what was approved and why.
