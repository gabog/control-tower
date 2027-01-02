# Pull requests, builds and releases

## The everyday routine

**No direct commits or pushes to `main` or `release/*`.** GitHub refuses direct pushes to `main`. `release/*` is not protected yet, so for it these are instructions every session follows.

Work on a topic branch, open a pull request, and wait for **Windows test and package** to pass. If the target branch moved, merge it into the topic branch and run the checks again. Gabo reads the diff and selects **Squash and merge**. Sessions never merge for him. See [the full process](process.md#main-is-locked-every-change-is-a-pull-request).

Each pull request into `main` closes one issue, sometimes more. Each merge builds the next number, for example:

| What Gabo merges | Windows download |
|---|---|
| A change | `0.1.7` |
| The next change | `0.1.8` |
| Another change | `0.1.9` |

Each merge, including documentation-only changes, starts a Windows build. Successful builds appear on [Releases](https://github.com/gabog/control-tower/releases) as **pre-releases** with a Setup.exe and portable ZIP. A pre-release is a development build, not a claim that the app is ready for public use. GitHub writes each pre-release's notes, listing the pull requests merged since the previous release; each pull request names the issues it closes.

Publication creates a draft through the GitHub API and reads it by the returned release ID, without waiting for the release list to include it. The helper checks ownership and source, uploads and verifies both files, then publishes. A normal merge needs no manual rerun.

PR checks build and open the actual ZIP using the [synthetic Windows pilot](../test/pilot/README.md). A second run deliberately fails a board check and verifies that the pilot reports it and the packaged app exits in under a second. The checks then verify installer installation and removal. They never publish. A manual **Actions > Build Windows > Run workflow** also builds without publishing and keeps its files on the run page for one day.

## Versions stay at 0 for now

Only the last number increases automatically. Gabo chooses the first two numbers.

- Normal development: `0.1.7`, `0.1.8`, `0.1.9`.
- If Gabo requests the next minor: a PR sets `0.2.0`; its merge builds `0.2.0`, then the next merge builds `0.2.1`.
- When Gabo explicitly authorizes going public: a PR starts the chosen `1.x.x` line, for example `1.0.0`. Neither repository visibility nor a workflow changes the major automatically. Do not make the repository public as part of a version bump.

The committed `package.json` and `package-lock.json` hold a **starting version**, not a counter edited after every merge. The workflow counts first-parent commits since that version last changed, then stamps both manifests in its temporary checkout. For example, starting version `0.1.7` plus two subsequent squash merges builds `0.1.9`. Dependency edits do not reset the count. No bot commits back to `main`.

A retry of the same commit gets the same number. Failed builds can leave gaps in the downloadable versions; never reuse a number for different source code. Local `npm start` and ordinary `npm run package` keep the committed starting version. To see the calculated number, run `node launch/version.mjs` in a full checkout; do not commit a calculated patch bump. PR preview numbers are provisional until squash merge.

## Keep two main pre-releases

After a new build is completely uploaded and published, automation keeps the **two highest version numbers** among completed automated pre-releases from `main`. Every completed automated pre-release from a `release/*` branch is excluded from cleanup and stays on Releases until Gabo promotes or deletes it.

New releases record their source branch and carry the v2 ownership marker, which requires one exact branch line for publication, retries and cleanup. New `main` releases also carry the v1 marker so an older workflow finishing late or retrying still counts them toward its two-build limit. Maintenance releases carry only v2, so older publishers cannot delete them. The current publisher excludes missing, malformed, duplicate or conflicting branch metadata from cleanup and refuses to adopt it on retry. Only legacy v1-only releases with no branch line are treated as older `main` builds. Historical publishers do not validate branch metadata; they recognize v1, while the v2 marker alone protects maintenance downloads from them.

Example: after `0.1.9` publishes from `main`, retain the two highest `main` builds, such as `0.1.8` and `0.1.9`; remove older `main` release pages and binaries, but keep every release-branch build regardless of its version. A slower `main` build finishing later cannot replace a newer build. Source tags remain, so we can still identify each source commit.

Official releases, drafts and manually created releases are never pruned. A failed upload does not delete the previous good builds. Cleanup failures are reported as failed workflow jobs, not hidden. Promote a build before merging more work if it must be retained permanently.

Temporary Actions copies expire after one day, including manual builds. This is separate from Release retention and does not guarantee staying inside the Free storage allowance: overlapping runs, old workflow artifacts and other account usage still count. Existing artifacts from before this workflow keep their original expiry.

## Updates in Settings

The Windows app uses Windows proxy settings to read the public release list and download packages without signing in. GitHub's Latest endpoint omits previews. An official install looks only for official releases. A development copy can also see completed automated previews from `main`. An unrelated maintenance preview, draft, same version or older version is never offered. Packaging records the source release type so pruning a main preview, or deleting a maintenance preview, cannot change the type of the running copy. A build with no recorded or published type only sees official releases. Promotion of an unchanged build still takes effect on its next check.

The app compares version numbers and looks for the Windows package for its processor and copy type. It only opens Setup or saves a ZIP to Downloads after a user action and verification of the bytes against GitHub's size and SHA-256 digest. Each download redirect must stay on the allowed GitHub storage hosts. A slow download can continue while data arrives; the app stops it after ten minutes without a response or new bytes. If the matching download cannot be verified, About explains the problem and offers another check. A digest check does not sign the app or replace Windows SmartScreen. Setup shows the version being installed and uses the existing per-user upgrade path. The app removes its temporary Setup after it exits and retries cleanup on a later launch when needed.

## When Gabo is ready for an official release

Only Gabo authorizes an official release. An official release contains every pull request merged since the previous official release. The first public line starts at Gabo's chosen `1.x.x`. Publishing a normal release and changing repository visibility are separate, explicit decisions.

For example, after the public-launch version PR produces a checked `1.0.0`:

1. Pause merges into `main`. Choose its latest successful build **at the current tip**, and check the downloaded package on Windows. Do not rebuild it for publication.
2. With Gabo's authorization, create `release/1.0` at that exact tagged commit. Creating the branch checks the package but does not publish a duplicate.
3. Gabo promotes that existing pre-release to a normal release and marks it Latest. Automation never promotes or demotes an official release. Its automatic notes cover only the merges since the previous pre-release, so he edits the release, chooses the previous official release as **Previous tag** and selects **Generate release notes**. The notes then list every pull request since that release. The first official release has no previous one: he chooses the oldest tag and adds the work merged up to and including it, because the generated notes start after that tag.
4. Merge a PR setting the manifests to `1.1.0` before any other development merges. Its build is `1.1.0`, then `1.1.1`. Resume normal work.
5. If `1.0.0` needs a fix, fix it on `main` first, then cherry-pick the fix with `-x` onto a **topic branch based on `release/1.0`** and open a PR against `release/1.0`. Its description links the issue and the fix on `main` instead of closing the issue, because GitHub closes issues only from pull requests into `main` (see [process](process.md#issues-plans-and-mockups)). Do not copy the version-bump commit. Gabo squash-merges it; the branch builds `1.0.1`. That build remains available through later `main` merges until Gabo promotes or deletes it.

The same procedure works for later minors. Release branches are maintenance lines, not feature branches, and are never merged back into `main`. Pausing merges during the cut prevents both lines allocating the same patch number. Choosing an older already-surpassed commit needs a separately agreed versioning plan.

## When a job fails

| Failure | What to do |
|---|---|
| Tests, packaging or startup fails | Read the failing step. Retry a transient failure; fix code through another PR. Nothing is published by a failed build job. |
| Upload or publication fails | Rerun the release job while its one-day artifacts exist. A matching automation-owned draft can resume. If artifacts expired, rerun all jobs at that same commit. |
| Same version already published | The helper verifies the source tag and both assets. A valid retry does not replace binaries or change release status. |
| Cleanup fails | Correct the permission/service problem, then retry. Existing good downloads are not overwritten. |
| Tag names a different commit, or an old release was pruned | Stop. Do not move/delete the tag or change an old release. Inspect the history and resolve through a new version or correction PR. |
| Publish job is cancelled because its queue filled | Rerun it. The serialized publication queue holds at most 100 waiting jobs; Windows builds themselves are not cancelled by later merges. |

Full-history checkout is required for counting. Publication uses the exact build SHA, not whichever commit is newest when the upload finishes. Only the trusted push job has `contents: write`; PR jobs have read-only permissions. Release jobs are serialized so pruning cannot race another automated publication.

## What this does not change

The app remains unsigned. Background checks never install an update. No macOS release build, paid-plan upgrade, repository-visibility change or GitHub branch-protection configuration is included. Before outside contributors arrive, review licensing, history/privacy and fork-workflow approval settings. GitHub does not allow an author to approve their own PR: for now Gabo's review means reading it and merging it, not submitting a self-approval.

The plan that set up this routine, [PR-only work and automatic Windows builds](releases/protected-main-and-builds.md), records what was decided and checked before its merge.
