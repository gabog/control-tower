# Control Tower working process

**Status:** In use. Collected on 3 December 2026 from the sessions that built versions 0.1.0 to 0.1.6, so a new session can continue from this repository alone.

This file covers how work is agreed with Gabo, what needs his OK, and how changes are designed, built, tested and checked. The reasons behind product and design choices are in [decisions.md](decisions.md). The design review steps are in [review-process.md](ux/review-process.md).

## Working with Gabo

- Build something he can try with made-up data. A static page without data does not help him judge a design.
- While he is giving feedback, collect it; do not start fixing. Fix after he says the list is complete.
- Show a few options before building, and check that every action you propose is actually possible before you propose it.
- For new areas, research first (GitHub's documentation, the Copilot app's own behavior and code), show what you found, then agree how it maps to the board. Larger new work gets a GitHub issue and research before anything is built.
- Approving an issue or a plan is not permission to build. Ask whether he wants to start, and begin only when he says so. "Queue until I say go" means start nothing.
- Keep a running list of everything he asked for in a session and check it before saying anything is done. Nothing on it is dropped unless he says so: "you don't get to leave anything out, I tell you what to leave out".
- When answers get buried in a long session, give one summary of every request and where each stands.
- Ask him only when a decision is really his. Choices his requests leave open are made, written down with the reason, and reported.
- Check documentation on every pull request, not just when the screen changes. Update [product requirements](../PRODUCT.md), [design](../DESIGN.md), [architecture](../ARCHITECTURE.md), affected Markdown, diagrams and samples in the same change as the code. Render changed Mermaid diagrams and inspect the result. List the documents in the pull request. Keep the issue and the style guide topic in step.
- Watch long runs (builds, benchmarks, helper sessions) for stalls. When one stops making progress, say so at once, with the last finished step and what happens next. This rule came from overnight work during 0.1.6 where Gabo had to ask several times whether the work was still moving.
- Start each issue, or any larger piece of work, in a new session that works from these documents and the GitHub issues, not from an old conversation. A long session is summarized again and again, and each summary loses details. Before a session ends, write anything the next session needs into these documents or an issue.

## Issues, plans and mockups

- Work is planned in [GitHub issues](https://github.com/gabog/control-tower/issues). Each pull request into `main` closes one issue, sometimes more, with `Closes #N` in its description. Each merge becomes the next pre-release, and an official release contains every pull request merged since the previous official release, so the issues those pull requests close say what a release contains.
- A backport into a `release/*` branch cannot close an issue: GitHub closes issues only from pull requests into the default branch. The fix on `main` closes the issue, and the backport's description links that issue and the fix. If a separate issue tracks the backport, the session that opened the backport closes it after Gabo merges, with a link to the merged pull request.
- The issue is the plan. It gives one type (below), the reason, the design and approved mockups the work must match, the code it touches and how it will be checked. Its title says what changes for people. Requests that arrive after the work starts are added to the issue. A longer write-up or mockups stay in the repository (mockups in `docs/ux/assets/`, rules in the style-guide topic), linked from the issue.
- Every issue has exactly one type:
  - **New feature:** something people can do or see that Control Tower does not have today.
  - **Improvement:** a change to something that already exists and works, to make it clearer or easier to use. Nothing is broken.
  - **Bug:** Control Tower does something wrong today. It states what people see, how well the cause is known and how the fix will be proven.
  - **Regression:** a bug where something that worked before, or a rule already agreed, stopped working. It names the rule or earlier behavior it breaks.
  - **Design decision:** a question to settle and write down before anyone builds.
  - **Test work:** checks that prove something works. It does not change behavior; a problem found becomes its own bug.
  - **Release engineering:** how Control Tower is built, packaged and delivered to people. It does not change what the app does.
- A bug's cause is confirmed (the code that does the wrong thing was found and named), inferred (a likely explanation not yet proven) or not known. When it is not known, the first step is to reproduce or capture the failure and write the cause down before fixing it.
- "File a bug" means opening a GitHub issue of the bug type.
- Documents describe what is on `main`. A document never says which version contains something, whether it is released, or that a check is still pending, because the next merge makes that out of date. GitHub keeps those facts: each pull request page shows when it merged and which issues it closed, each build keeps its version tag, and each release lists the pull requests it adds. A check that can only happen after a merge is an issue. Version numbers appear only as examples, as in [releasing](releasing.md). Records keep the versions they mention: [decisions.md](decisions.md), the [history](history/README.md), the plans in `docs/releases/` and older status lines such as "Implemented in 0.1.3". When history matters, give the date and the pull request or issue. Link to pull requests, issues, commits and tags, which last; a `main` pre-release is removed when it falls below the two highest `main` versions, while `release/*` pre-releases remain until Gabo manages them. Run logs expire.
- The plans in `docs/releases/`, such as [0.1.6](releases/0.1.6.md) and [pull-request-only work and automatic builds](releases/protected-main-and-builds.md), are records of what was decided and checked before their merge. They are not updated.
- Every change to the screen in an issue has a mockup, in all three themes (Light, Dark and Cool Breeze), showing errors and warnings as well as the normal state. Motion is shown as a GIF at normal speed. Mockups use made-up names only (the location Sample.Workshop and the person Kit), carry a "not built" label, and long pages get a generated Contents list.
- An approved mockup is part of the requirement, not an illustration. Every visible detail in it (icons, marks, states, wording and placement) must be built unless Gabo removes it. When an issue's text and an approved mockup disagree, stop and ask Gabo; neither one wins on its own. Keep approved mockups in the repository, for example in `docs/ux/assets/`, so they outlive the session that made them.
- This rule comes from a miss found after 0.1.6. The mockup reviewed on 24 November 2026 showed approvals and checks as icons and an "In review" mark on session cards. The 0.1.3 build brief described those cards only in words and said mockups count last when sources disagree, so neither detail was built ([issue 7](https://github.com/gabog/control-tower/issues/7)).
- Mockups follow the app's real layout rules: the header changes at 760 and 560 pixels wide, [Settings](ux/settings.md) switches to one pane below 656 pixels, the window is at least 450 by 420 pixels, and keyboard focus returns to the opener after a page or dialog closes.
- Design reviews are HTML pages: for each issue, a picture, the proposed fix and our recommendation, with the calls Gabo must make highlighted.

## Building in a child session

- Building is done in a separate child session that works from one settled written brief, normally the issue, not from the chat history. Requests that arrive after the build starts are sent to that child as messages and added to the issue.
- The brief names every approved mockup the build must match, by its path in the repository, and lists each visible detail in it. A description of a mockup in words is not enough, because words drop details. Never tell a builder that the brief's text outranks a mockup; when they disagree, the builder stops and asks.
- The main session checks what the child reports (reads its diff, runs its tests, looks at the screen) before telling Gabo it is done.
- Before asking for the merge of work that implements an approved mockup, take a screenshot of the real app in the same state, theme and width as the mockup, and put each pair side by side on one page. List every difference. Each difference is fixed, or Gabo accepts it, before the merge, and Gabo sees that page.
- Wording changes to documents can also go to a child session on its own branch; the main session reads its diff before anything is committed.

## Design review

Run the Impeccable design skill's critique on every change to the screen, without being asked. The full steps are in [review-process.md](ux/review-process.md). In short:

- Proposed screens are reviewed by two independent reviewers before Gabo approves a build. Reviewer A writes a design assessment scored out of 40. Reviewer B runs the detector: `node "<impeccable skill folder>/scripts/detect.mjs" --json board` (exit code 0 means no findings, 2 means findings).
- Skip the critique's browser overlay step: the board draws only inside Electron with its local server, so a static file shows an empty page.
- Delete any `.impeccable` folder a run creates in the repository.
- Never use the step that picks a design direction at random, and tell helpers to keep the approved look. A random pick once produced an airport flight-board look nobody asked for, and it was reversed.

## Testing

- `npm test` runs the Node test suites locally and in the Windows workflow. [The runner](../test/run.mjs) discovers the same files for both, runs the ordinary tests in parallel, then runs files that start processes or exercise file notifications one at a time. Add new process-heavy files to its serial set. Test the part you changed first, for example `node --test "launch/**/*.test.mjs"`.
- Before a change is pushed, every touched file needs at least 80% line coverage and the overall number must not drop. Read the number for each file, not only the total. `npm test -- --experimental-test-coverage` prints a separate report for each group. For one combined Node report, run this in PowerShell from the package root before and after the change:

  ```powershell
  node --test --experimental-test-coverage --test-concurrency=1 "board\**\*.test.mjs" "launch\**\*.test.mjs" "open-session\**\*.test.mjs" "watch-sessions\**\*.test.mjs"
  ```

- Prove the tests are real: break the code on purpose, one behavior at a time, and check that the right test fails. Make each break inside a try and finally block that puts the file back, and confirm by file hash that every file was restored. Record each break with the test that caught it.
- Tests write to the folder named by the `CONTROL_TOWER_TEST_SCRATCH` environment variable, or to `watch-sessions/.test-work` when it is not set. The app refuses a settings folder inside Copilot's own data folder, so a scratch folder there makes tests fail.
- Window, data and timing checks use the [synthetic pilot](../test/pilot/README.md) with made-up sessions, never a real profile.
- Pilot waits that proved reliable: after Escape, wait for the dialog's close event; under Full motion, wait for the cards to settle before dragging a pinned card; allow up to 1 second for Filters to close.
- The About check saves the performance recording setting off and on, and fails if About ever shows null, undefined or NaN. Exercise troubleshooting separately: a simulated Save, recovery or crash is not evidence that the native operation works.
- Checks that copy text put the clipboard back afterwards.
- Do not call the Azure DevOps command line from tests or helpers: it can open a sign-in window even for a read.

## Timing and performance measurements

- Compare before and after with one rule: three runs before and three after, on the 224-session pilot, with the raw samples kept. Runs that were disturbed are kept apart and not counted.
- Release pilots start Electron with `--disable-features=CalculateNativeWinOcclusion`, so covering the window does not pause an interaction halfway.
- `loop.main` measures the delay from the previous timer firing. `render.ack` comes from a message sent inside the drawing frame.
- Run nothing else on the machine during a measurement, not even `npm test`. Stop a run when the share of time the window had focus drops below 95%, wait until there has been no keyboard or mouse input for 2 minutes, and start again.
- On Remote Desktop, stay connected and do not minimize the window: a disconnected session has no foreground window, so focused states cannot be measured.
- A failed write of the progress file never fails a measurement, and progress checks must not hold that file open.

## Replacing the running app

1. Measure the test baseline before changing anything.
2. Run the tests, the deliberate breaks and the coverage check above.
3. Run the pilot on the source and on the built package, and check the version shown in About.
4. Back up the settings folder.
5. Stop the old app by its process ID, after checking its full path. Never stop processes by name.
6. Start the new app detached with `Start-Process`. The app can also keep running if its launching console closes.
7. Delete old builds only after the new one is confirmed working.

Ordinary rebuilds keep their version; CI calculates a patch for each merged change. Only Gabo requests major/minor changes, through a PR updating both manifests. Major stays 0 until his explicit public-launch decision. See [releasing](releasing.md) and the [README](../README.md#rebuilding-an-app-in-use).

## Git and publishing

### `main` is locked: every change is a pull request

GitHub locks `main`: a direct push, a force push or deleting it is refused, a change needs a pull request whose **Windows test and package** check passed on a branch that includes the latest `main`, and the rule applies to Gabo too. `release/*` maintenance branches are not protected yet, so treat them as locked anyway. Every session follows the rules below, including for a one-line or documents-only change and for `release/*` maintenance branches.

1. **Never commit on `main` and never push to `main` or `release/*`.** Not even a typo, and not even when Gabo's request sounds like "just put it in". Check with `git branch --show-current` before committing or pushing. If changes are already on a locked branch, get the topic name confirmed and use `git switch -c gabog/<topic>` before committing; preserve unrelated uncommitted files.
2. **One topic, one branch, one pull request.** Start from current `main` (`git fetch origin`, then branch from `origin/main`). The branch is named `gabog/<topic>` and Gabo confirms the name first.
3. **Open the pull request when Gabo says so.** The title says what changes for people, because squash merging makes it the line in `main`'s history. Fill in the [pull request template](../.github/PULL_REQUEST_TEMPLATE.md): the issue, the checks you ran and the documents you updated.
4. **Run the checks before asking for a merge.** `npm test` and the current revision's **Windows test and package** check must pass. That workflow builds and opens the actual ZIP with synthetic sessions and checks installation/removal. Never put `[skip ci]` or other workflow-skip directives in commits or squash messages. For a screen change, also the design review and a screenshot of the real app (see Design review). Document checks not run; a session never treats a missing, pending or failed check as green, and GitHub will not merge into `main` until it passes.
5. **A session never merges a pull request.** It reports the pull request to Gabo. He reads the diff and merges it with **Squash and merge** (never a merge commit or rebase), so `main` gets one commit per pull request. The branch is deleted after the merge.
6. **When the target moved while the pull request was open,** fetch and merge `origin/main` (or the PR's release-branch base) into the topic, rerun tests and wait for its new Windows result before asking for the merge. Never rebase or force-push a branch that has been pushed.
7. **Review comments are answered on the same branch.** Push more commits to it; the pull request updates itself.
8. **If something reaches `main` directly by mistake,** tell Gabo at once. Do not force-push, reset or rewrite `main`. The fix is a normal pull request that reverts or corrects it.
9. **Do not raise the patch manually.** Each merge calculates its own patch in CI from the starting version in `package.json`. Gabo's chosen major/minor changes use a PR updating both manifests. Major remains 0 until his explicit public 1.x.x launch. The [release guide](releasing.md) covers retries, the two-pre-release limit, official releases and backports.

### Other rules

- Source code and documentation use the [MIT license](../LICENSE), which permits reuse, modification and redistribution, including commercial use, while requiring the copyright and license notice to be kept. Dependencies keep their own licenses.
- Only the repository owner, `gabog`, has write access, merges changes and publishes releases. Other people may fork the repository and propose changes through pull requests; reuse permission is not permission to change this repository.
- Commits, pushes and anything that needs a sign-in each need Gabo's go-ahead. The approved workflow publishes development pre-releases after merges, keeps the two newest from `main`, and leaves `release/*` builds for Gabo to manage; only Gabo promotes an official release or authorizes a maintenance branch or public launch.
- Branches are named `gabog/<topic>`, and he confirms the name first.
- When a push is refused, merge the remote branch in. Never rebase or force-push a branch that has been pushed.
- Commits carry the trailer `Co-authored-by: Copilot App <223556219+Copilot@users.noreply.github.com>`.
- Keep the repository free of personal data: no real session IDs, no paths into a user's profile, no real names other than the maintainer's, and no screenshots of real sessions.
- Remaining work, bugs and open questions are [GitHub issues](https://github.com/gabog/control-tower/issues).
