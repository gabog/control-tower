# Review process for design changes

**Status:** In use. The two-reviewer step was added on 24 November 2026.

Find `impeccable` in the current session's skills. Open its instructions and use `critique` from the repository root so it reads [PRODUCT.md](../../PRODUCT.md) and [DESIGN.md](../../DESIGN.md). The detector below is relative to the skill's installation folder. If Impeccable is missing, stop and report that to Gabo. Do not use a substitute or claim the review ran.

1. Make a mockup of every proposed screen, in all three themes, before writing code. Show errors and warnings, not only the normal state. Animations are shown as GIFs at normal speed. Use fictional names (for example the location Sample.Workshop and the person Kit), label each mockup "not built", and give long pages a generated Contents list.
2. Run an Impeccable critique of all proposed screens with **two independent reviewers**, each working separately, and merge their findings into one list. When the critique is split, reviewer A writes the design assessment and scores it out of 40, and reviewer B runs Impeccable's detector on the changed files: `node "<impeccable skill folder>/scripts/detect.mjs" --json <files or folder>` (exit code 0 means no findings, 2 means findings). Skip the critique's browser overlay step: the board draws only inside Electron with its local server and test data, so a static file shows an empty page. Delete any `.impeccable` folder a run creates in the repository.
3. Review the findings and the proposed changes with Gabo. Nothing is built until he says to start.
4. After building, repeat the independent Impeccable reviews on the finished screens, fix the findings in one batch, and check again. Take the evidence from the source app running on the [synthetic pilot](../../test/pilot/README.md) in a scratch profile, in all three themes, never from a real profile.
5. Mark the implemented topic Built, keep its samples, and put its rule in [DESIGN.md](../../DESIGN.md). Review the [product](../../PRODUCT.md), [architecture](../../ARCHITECTURE.md), related Markdown and diagrams in the same pull request. Render and inspect each changed diagram. Keep earlier samples clearly identified as history when a new design replaces them.
6. Keep the issue in step: when a request, decision or mock changes, update the issue, and change the mock in [assets](assets/) and the topic here in the same pull request. The issue keeps its type, reason, mock and code mapping, and how it will be checked. The plans in `docs/releases/` are records and are not updated.

Never run Impeccable's step that picks a design direction at random. Keep the look Gabo approved unless he asks for another one. Once a random pick produced an airport flight-board look that nobody asked for.

## Review record

For each critique, open the screen's topic from the [style guide index](README.md). Under **Review record**, record the date, proposed or finished screen, both reviewers' findings (including no findings), what changed, what Gabo accepted and the result of checking again. If the record is in a design artifact instead, link it from that heading in the topic.

**Reason:** Gabo asked for the two-reviewer critique of the proposed screens before he approves a build, so problems are found in mockups rather than in code. Keeping the samples here means a new session can see what was approved and why. The wider working rules are in [process.md](../process.md).
