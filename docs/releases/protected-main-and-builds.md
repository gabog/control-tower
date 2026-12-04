# Control Tower: PR-only work and automatic Windows builds

**Record.** Approved to implement on 4 December 2026 and merged in [PR #17](https://github.com/gabog/control-tower/pull/17) the same day. This plan records what was asked, decided and checked before the merge, and is not updated. Checks that could only happen after the merge are issues: [#25](https://github.com/gabog/control-tower/issues/25) (each merge so far needed a manual rerun to publish) and [#26](https://github.com/gabog/control-tower/issues/26) (only the two newest pre-releases are kept). The first merge build delivered the ZIP intact; [PR #22](https://github.com/gabog/control-tower/pull/22) has that check.

Gabo chose to stay private on GitHub Free, follow PR-only rules through source instructions, keep the two newest pre-releases, and keep major version 0 until he explicitly authorizes the public `1.x.x` launch. He accepted the remaining examples, including starting at `0.1.7`, squash merging, updating branches before merge and keeping official releases separate.

For the short everyday explanation, read [Pull requests, builds and releases](../releasing.md). This handoff and the [readable HTML plan](protected-main-and-builds.html) describe the same scope. There is no app-screen change, so no UI mockup applies.

## Item types

| Item | Type | Status |
|---|---|---|
| 1. Get a numbered Windows download after every PR merge | Release engineering | Built |
| 2. Keep the ZIP intact when publishing downloads | Bug | Built |

Each item has exactly one type, using the definitions in the [0.1.6 plan](0.1.6.md#item-types).

## 1. Get a numbered Windows download after every PR merge

**Why:** Gabo wants contributor-ready habits without paying for Pro yet, and a Windows build for each merged change.

**Rules:** every change uses a PR; Gabo reviews and squash-merges; sessions never commit/push directly to `main` or a release branch and never merge PRs. Windows checks run on PRs. Merge builds use a history-derived patch, starting at `0.1.7`. Major and minor change only at Gabo's request. Public launch starts the chosen `1.x.x` line, not automatically when visibility changes.

**Downloads:** publish successful merge builds as pre-releases, keep the two highest automated pre-release versions across branches, and retain source tags. Protect official releases, drafts and manual releases from cleanup. Temporary workflow files expire after one day. Publish only after both files are uploaded; retries must not overwrite an existing published version. Serialize publication and cleanup, not Windows builds.

**Official releases, later:** Gabo checks the latest green build at `main`'s tip, freezes merges, cuts `release/<major>.<minor>` at that commit, promotes the existing package and merges the next-minor/reset-to-zero PR before development resumes. Fixes reach maintenance branches through backport PRs. No official release, new release branch or public launch is requested now.

**Code:** `.github/workflows/build-windows.yml`, `launch/version.mjs`, `launch/prereleases.mjs`, their tests, `launch/main.test.mjs`, both manifests, `.github/PULL_REQUEST_TEMPLATE.md` and `.github/CODEOWNERS`.

**Source instructions:** `AGENTS.md`, `README.md`, `PRODUCT.md`, `docs/process.md`, `docs/decisions.md`, `docs/releasing.md` and this plan. Build helpers stay outside the packaged app through the existing `launch/package-files.mjs` allowlist.

**Checks:** synthetic Git histories cover squash merges, retries, unrelated manifest edits, minor/major resets and backports. Fake GitHub responses cover pagination, failed uploads, tag collisions, retries, out-of-order finishes, official-release protection and retention. Run the existing suites, coverage and deliberate-break checks. The Windows PR run builds the actual package, opens its ZIP with the synthetic pilot and checks installation/removal.

## 2. Keep the ZIP intact when publishing downloads

**What people see:** the 0.1.6 workflow built both files, but its release step could not find the ZIP. There is no 0.1.6 release to download.

**Cause:** inferred from the recorded failure and the download action's contract: `archive: false` uploads the ZIP itself, while the download action decompresses it unless `skip-decompress: true` is set. Tracked in [#8](https://github.com/gabog/control-tower/issues/8).

**Correction:** set `skip-decompress: true` on both download steps in `.github/workflows/build-windows.yml`. The approved first new version is `0.1.7`; do not recreate or publish 0.1.6 as part of this work.

**Check:** a real post-merge run must attach the installer and the still-zipped portable app. Local unit tests and a green PR build alone do not prove that transfer.

## Rollout

1. Implement everything on the approved `gabog/pull-requests-only` topic branch and open one PR. Two sequential PRs are no longer needed: Gabo chose no GitHub protection-settings change between them.
2. Review the Windows check and the up-to-date branch. Gabo squash-merges.
3. Inspect the first merge run, tag and both downloadable files for `0.1.7`. Inspect real retention after a third pre-release exists.
4. Keep hard protection, paid plans and visibility changes deferred. The written rule is not a technical lock.

## Evidence and remaining checks

- Before implementation: existing Linux Node suites passed; overall measured line coverage was 97.47%.
- After implementation: all existing and added Linux Node suites passed; overall measured line coverage was 97.53%. `version.mjs` has 100% line coverage; `prereleases.mjs` has 98.77%.
- Deliberate breaks were caught: increment patches twice; ignore the version anchor; retain one pre-release; accept a wrong source tag; delete a promoted release. Each mutation was restored in `finally` and its source hash checked.
- Workflow lint passed apart from `queue: max`: actionlint 1.7.12 does not recognize this newer, documented GitHub field. Only that diagnostic was excluded. GitHub accepted the workflow and started its Windows job after Gabo approved the run.
- First real GitHub Windows run and an unchanged retry failed at the native-window test's custom-sound selection, before packaging. That simulated test still called real PowerShell, with a 3-second limit, to check its fixture drive; with the new suites running in parallel it timed out. `main`'s unchanged workflow passed the same test on the same runner image, so the cause is this PR's extra test load. The test now mocks that OS response alongside the registry response, matching Node's `{ stdout, stderr }` promise shape (a first attempt returned a bare string and failed fast). The separate sound tests still exercise the real drive check. No application behavior changed.
- Windows check passed on GitHub ([run 47363564744](https://github.com/gabog/control-tower/actions/runs/47363564744)): version `0.1.7` calculated from history; 377 of 377 tests passed; Setup.exe and the ZIP built; the packaged ZIP opened with synthetic sessions; Setup.exe installed and the uninstaller removed the app.
- Every PR run so far waited for Gabo's approval on GitHub before starting (`action_required`).
- Checks after the merge: see the record note at the top of this plan.
- Public release and release-branch operation: not performed; no authorization to release now.

Earlier cloud-session research is unrelated and is excluded from this PR.

## Decisions and sources

We use [GitHub flow](https://docs.github.com/en/get-started/using-github/github-flow) with maintenance release branches. GitHub's [self-approval rule](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/reviewing-changes-in-pull-requests/approving-a-pull-request-with-required-reviews) explains why one required approval would block a sole maintainer. The [ruleset documentation](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/about-rulesets) describes future server enforcement.

History-derived numbers avoid bot pushes, extra bump PRs, concurrent tag-number allocation and workflow counters that cannot reset for a minor. The [concurrency contract](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency) supports a queued, serialized publisher without cancelling pending merges by default. [Actions storage](https://docs.github.com/en/billing/concepts/product-billing/github-actions) and [Release assets](https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases) are different storage mechanisms.
