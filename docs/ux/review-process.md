# Review process for design changes

**Status:** In use. The two-reviewer step was added on 24 November 2026.

1. Make a mockup of every proposed screen, in all three themes, before writing code. Show errors and warnings, not only the normal state. Animations are shown as GIFs at normal speed. Use fictional names (for example the location Sample.Workshop and the person Kit), label each mockup "not built", and give long pages a generated Contents list.
2. Run an Impeccable critique of all proposed screens with **two independent reviewers**, each working separately, and merge their findings into one list. When the critique is split, reviewer A writes the design assessment and scores it out of 40, and reviewer B runs Impeccable's detector on the changed files: `node "<impeccable skill folder>/scripts/detect.mjs" --json <files or folder>` (exit code 0 means no findings, 2 means findings). Skip the critique's browser overlay step: the board draws only inside Electron with its local server and test data, so a static file shows an empty page. Delete any `.impeccable` folder a run creates in the repository.
3. Review the findings and the proposed changes with Gabo. Nothing is built until he says to start.
4. After building, run the Impeccable critique again on the finished screens, fix the findings in one batch, and check again. Take the evidence from the source app running on the [synthetic pilot](../../test/pilot/README.md) in a scratch profile, in all three themes, never from a real profile.
5. Update this guide: change the topic's status to Built, keep its samples, and move its rule into [DESIGN.md](../../DESIGN.md).
6. Keep the plan in step: when a request, decision or mock changes, update the readable release plan (for example `docs/releases/0.1.6.html`), its Markdown handoff (`docs/releases/0.1.6.md`), the mock in [assets](assets/) and the topic here in the same change. Each request keeps its status, reason, mock and code mapping, and how it will be checked.

Never run Impeccable's step that picks a design direction at random. Keep the look Gabo approved unless he asks for another one. Once a random pick produced an airport flight-board look that nobody asked for.

**Reason:** Gabo asked for the two-reviewer critique of the proposed screens before he approves a build, so problems are found in mockups rather than in code. Keeping the samples here means a new session can see what was approved and why. The wider working rules are in [process.md](../process.md).
