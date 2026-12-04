# Moving sessions between groups

**Design for 0.1.6, updated 2 December 2026. Gabo approved every rule on this page on 2 December 2026, including the open, non-draft delivery PR rule, Quiet before Can be archived, customizable session timings, pinned cards that never leave Pinned, and Needs you for a comment with no clear owner. All of it was built and checked on 3 December 2026 as part of 0.1.6 and first published in the 0.1.7 pre-release on 4 December 2026. The paragraph on how Control Tower recognizes a reviewer policy was added later, on 4 December 2026 in [pull request 23](https://github.com/gabog/control-tower/pull/23), and first published in the 0.1.8 pre-release.** See the [illustrated release plan](../releases/0.1.6.html#transitions).

## One session, one place

**Choose the status from who has the next action. Then decide where to show the card.** Pinned, Snoozed and Dismissed are the three places a person chooses. They are not work statuses. A card can be **Working** or **Needs you** while it sits in **Pinned**, but it never also sits in Working or Needs you. A pinned card never leaves Pinned on its own: when it needs you, fails or stops, it gets a coloured Needs you, Failed or Stopped mark and still counts in the attention total. **Ready to merge** is special for a different reason: its rows represent pull requests, not individual sessions, so a pinned session's pull request also gets a Ready to merge row.

**When the session's own pull request is confirmed open and not a draft, its default is Waiting on others.** Ending a turn or passing the idle limit never sends it to Finished, Quiet or Can be archived while that remains true. Show Needs you, Failed, Stopped or Working when those apply. Show Ready to merge when your manual merge is the only action left. If missing facts could change the decision, show Status not confirmed until the check finishes. Pinning and hiding still affect where the card appears, not its status.

For example, the agent submits a fix and ends its turn: **Waiting on others**. A reviewer asks for another change: **Needs you**. The session starts that fix: **Working**. It sends the fix for review and ends its turn: **Waiting on others** again, with no stop in Finished.

**Bottom of the board:** Status not confirmed, **Quiet**, **Can be archived**. Only Snoozed and Dismissed, the cards you chose to hide, follow them. Can be archived is the last work status, not an automatic archive or a stage every session must reach. The Session timing settings table below distinguishes what you could change before 0.1.6 from the controls added in 0.1.6.

## When session work changes

Compare the first two lines: both turns end, but only one has an open, non-draft pull request of its own. Read each line from left to right. Each path assumes no other action takes priority. The rules below cover jumps between paths.

```mermaid
flowchart LR
    a1["Quiet"] -->|Turn starts| a2["Working"] -->|Ends without a PR| a3["Finished"]
    f1["Quiet"] -->|Turn starts| f2["Working"] -->|Ends with open non-draft PR| f3["Waiting on others"]
    b1["Working"] -->|Question opens| b2["Needs you"] -->|Answer and resume| b3["Working"]
    c1["Working"] -->|Run fails| c2["Failed"] -->|Retry starts| c3["Working"]
    d1["Working"] -->|Run interrupted| d2["Stopped"] -->|Resume starts| d3["Working"]
    e1["Finished"] -->|Window ends| e2["Quiet"] -->|Idle limit passes| e3["Can be archived"]
    classDef work fill:#e0f0fb,stroke:#36708e,color:#173448;
    classDef ask fill:#fff0cd,stroke:#966420,color:#513513;
    classDef error fill:#fbe5e8,stroke:#a15260,color:#672b37;
    classDef done fill:#dff3ea,stroke:#417a60,color:#244e3c;
    classDef wait fill:#eaeafa,stroke:#716b99,color:#3e3b61;
    classDef rest fill:#edf1f4,stroke:#72818d,color:#334652;
    class a2,f2,b1,b3,c1,c3,d1,d3 work;
    class b2,d2 ask;
    class c2 error;
    class a3,e1 done;
    class a1,f1,e2,e3 rest;
    class f3 wait;
```

## When a pull request changes

These paths are for **your session's own open, non-draft pull request**. Passing either time limit does not move it. If you are reviewing someone else's pull request instead, the default does not apply: for example, a review assigned to you is Needs you. The manual merge path assumes you can merge and auto-merge is off.

```mermaid
flowchart LR
    e1["Waiting on others"] -->|Finished window ends| e2["Waiting on others"] -->|Idle limit passes| e3["Waiting on others"]
    a1["Waiting on others"] -->|Changes requested| a2["Needs you"] -->|Agent starts fix| a3["Working"]
    f1["Working"] -->|Fix sent and turn ends| f2["Waiting on others"] -->|Your merge is all that remains| f3["Ready to merge"]
    b1["Waiting on others"] -->|Last check passes| b2["Ready to merge"] -->|Merged with no work left| b3["Can be archived"]
    c1["Ready to merge"] -->|Enters merge queue| c2["Waiting on others"] -->|Queue needs your fix| c3["Needs you"]
    d1["Ready to merge"] -->|Recheck begins| d2["Ready to merge, checking, not counted"] -->|Ready confirmed| d3["Ready to merge"]
    classDef ask fill:#fff0cd,stroke:#966420,color:#513513;
    classDef done fill:#dff3ea,stroke:#417a60,color:#244e3c;
    classDef wait fill:#eaeafa,stroke:#716b99,color:#3e3b61;
    classDef rest fill:#edf1f4,stroke:#72818d,color:#334652;
    classDef work fill:#e0f0fb,stroke:#36708e,color:#173448;
    class a2,c3 ask;
    class b2,c1,d1,d3,f3 done;
    class a1,b1,c2,e1,e2,e3,f2 wait;
    class a3,f1 work;
    class b3,d2 rest;
```

In the merge example the Finished time window has already ended. Once the PR merges or closes, check the session again: if its original Finished window is still open, show Finished for the time left; otherwise, with no work left, show Can be archived. Returning the PR to draft also ends the default; use the draft rules below. A new change request can take a session straight from Ready to merge to Needs you.

## When you pin or hide a card

A pinned card stays in Pinned, in its saved spot, whatever its status. Its status shows as a mark on the card. Only Snooze or Dismiss takes it out, and it returns to the same spot. A snooze holds until its time ends, even if a question arrives; a new request brings back a dismissed card.

```mermaid
flowchart LR
    a1["Pinned, Working"] -->|Question opens| a2["Pinned, Needs you mark"] -->|Answer and resume| a3["Pinned, Working"]
    b1["Pinned, Waiting"] -->|Manual merge ready| b2["Pinned, plus a Ready to merge row"] -->|Merged| b3["Pinned, Can be archived"]
    c1["Pinned, snoozed"] -->|Question arrives| c2["Still Snoozed"] -->|Time up| c3["Pinned, Needs you mark"]
    d1["Waiting on others"] -->|You dismiss| d2["Dismissed"] -->|Your review requested| d3["Needs you"]
    classDef pin fill:#e1f1f3,stroke:#46808b,color:#214f57;
    classDef ask fill:#fff0cd,stroke:#966420,color:#513513;
    classDef done fill:#dff3ea,stroke:#417a60,color:#244e3c;
    classDef wait fill:#eaeafa,stroke:#716b99,color:#3e3b61;
    classDef rest fill:#edf1f4,stroke:#72818d,color:#334652;
    class a1,a3,b1,b3 pin;
    class a2,c3 ask;
    class d3 ask;
    class b2 done;
    class d1 wait;
    class c1,c2,d2 rest;
```

## Which status wins

Read the table **from the top; the first true row wins**. Apply it on the first complete read and again on a session event, changed review, check, account or commit, loss or recovery of evidence, or a time limit. Use current facts about the same session and work: a newer retry supersedes an old failure. If several reasons still apply, keep them in Details but show one card. If nothing relevant changed, the card stays put.

| Status, in decision order | Enter when | Leave when |
|---|---|---|
| **Needs you** | A real question, permission or plan awaits you, you owe a review or reply, or our side must fix or decide something and nobody is doing it. A pull request comment whose owner cannot be established also lands here, labelled "Check who must answer this comment" with a link to the comment, because only a person can settle it. Show the actual action. A lone manual merge has its own row below. | The request is answered, withdrawn, superseded, or work on that specific fix is confirmed. Another outstanding action keeps it here. Reading a comment or starting unrelated work does not clear it. |
| **Failed** | The current session run failed. A red build on a pull request is not a failed session. A pending question still comes first. | A retry or new run supersedes the failure, or the source corrects it. A clear without a new run goes through the rules again. Age alone never clears it. |
| **Stopped** | The current local run was explicitly paused or interrupted before finishing, without an error or unanswered request. Closing Control Tower is not an interruption. | A real resume, new run or later completion supersedes the stop. Age alone never clears it. |
| **Working** | A current turn or attached background job is actually running, including a confirmed fix or review. An open app, enabled automation, process lock alone, or the board merely polling a build is not work. | It asks for input, fails, is interrupted or stops running. If live evidence disappears and nothing confirms the outcome, use Status not confirmed, not Finished. |
| **Status not confirmed** | A missing fact could change the next decision: remote activity is unavailable, the session identity is ambiguous, or a relevant host read is missing, partial, expired, failed or checking. Name the missing fact. | Fresh evidence settles it, or a higher confirmed action takes priority. No linked pull request is different from a linked one that could not be checked. |
| **Ready to merge** | The only remaining action on your own pull request is a manual merge you can make. All required facts are current and positive under the rules below. This is not permission to merge. | A finished check finds any requirement changed or unknown; someone enables auto-merge; the request enters the queue, closes or merges; or higher-priority session work appears. While a pull request that was ready is checked again, or after its refresh failed, it keeps its place here with checking or unavailable text instead of old facts, stays unconfirmed and never counts as ready. Never keep yesterday's ready result here. |
| **Waiting on others** | The session owns a confirmed open, non-draft PR and no higher row applies. Name the reviewer, build or queue if known; otherwise say the PR is open, without inventing a blocker. For someone else's PR, a confirmed external next action and nothing owed here are still required. | Take a higher row as soon as it applies. Recheck when the PR merges, closes or returns to draft. Neither the end of a turn nor elapsed time moves an open, non-draft delivery PR to Finished, Quiet or Can be archived. |
| **Finished** | A non-system turn actually ended, no job is still running, and no higher row applies. Means **the turn ended**, not that the task is done. | A higher row becomes true, or the saved time window ends. Opening, marking read, normal process shutdown or restarting Control Tower neither shortens nor restarts it. |
| **Quiet** | The session is known to be idle, no earlier row applies, and **neither archive reason below applies**. This includes a verified local session that has never started a turn. Missing activity data is not proof of quiet. | New work or an outstanding action takes priority. Move to Can be archived when either archive reason applies. With no change, stay here. |
| **Can be archived** | No work, outstanding action or open tracked delivery remains. Either the session's own delivery PR is confirmed merged or closed and no follow-up remains, or a non-running local session has exceeded the saved idle limit since real activity. The Finished window takes precedence. | New work, a reopened delivery, an outstanding action or a change to the idle setting removes the reason. It is a suggestion only; Control Tower never archives or deletes. |

**Timing.** Keep the saved settings. The current defaults are 24 hours for Finished, 3 days for an idle archive suggestion, and 1 hour for Snoozed. Finished ends exactly at the recorded completion plus the chosen duration; zero skips it. The idle suggestion requires *more than* the chosen duration; disabling it removes only the age-based suggestion. Use the activity event, not a file modification, notification read or polling time. A newer turn supersedes the older completion even if the newer turn never finishes. A system-only scheduled turn does not start a new Finished window. Do not suggest archiving a session known to own ongoing work, such as a recurring automation or an active child assignment, just because its last turn is old.

## Session timing settings

**0.1.6 requirement, approved and built (3 December 2026), in Board menu > Session timing:** every duration that decides when a card changes status, appears or returns, or when the board checks the evidence for that decision, must have a saved setting. Quiet has no separate countdown. Waiting on an open delivery PR, a pending question, a failure, a stop and a dismissal do not end just because time passes.

| What the time controls | Default, and what could be changed before 0.1.6 | Where it is changed in 0.1.6 (built, `board/timing-rows.js`) |
|---|---|---|
| Finished, inactivity before suggesting archive, and snooze | Already editable: 24 hours, 3 days (or never for inactivity), and 1 hour respectively. | Keep the three existing Session timing controls. Changing the snooze default affects future snoozes, not a deadline already chosen. |
| Visibility of an inactive command-line session | Fixed at 3 days for the preview; a running session with a human message does not age out. This is separate from the archive setting. | Sessions, next to the command-line preview switch. |
| Read notification history | Alerts and sounds offers 1, 3, 7 or 30 days; default 7. Unread notifications do not expire for age. | Keep the presets and allow a custom number of days in Alerts and sounds. Keep the existing limit on the number of entries. |
| Checks for missed session changes and full rereads | The app uses 1 minute and 10 minutes. The reader accepts startup options, but there are no Board menu controls. | Session timing > Advanced: set the two intervals independently. File changes still trigger reads; Check again still works immediately. |
| Pull request results and retries | Both PR readers use 5 minutes before rechecking a result; the linked PR reader waits at least 1 minute after failure before trying again. Neither is editable in the menu. | Advanced: maximum age of a PR result, shared by both readers, and retry delay after a failed linked PR read. Failed, expired or rechecking evidence never counts as Ready to merge. |
| Evidence that a background command is still working | The Windows reader limits checks to one per 30 seconds; last confirmation lasts 90 seconds. Failed checks retry after 30, 60, 120, then 240 seconds. These times are fixed. | Advanced: minimum check interval, confirmation lifetime, first retry delay and maximum retry delay. Double the retry delay up to the saved maximum. |
| How long before Board updates says Still waiting | 15 seconds, approved by Gabo on 2 December 2026 (item 1, "Show what the board is doing while it updates") and built in 0.1.6. The notice does not cancel or repeat a slow request. | Advanced: delay before the notice. Board updates and About describe the actual saved timings wherever they show them. |

Show units, defaults and valid ranges beside each control. Preserve existing profiles and offer Restore timing defaults. Reject invalid or unsafe combinations with an explanation, without silently changing another field. For example, the maximum retry delay cannot be shorter than the first retry delay, and background confirmation must last long enough for the next scheduled check. Apply changes without restarting or starting overlapping reads. Recalculate from the original activity or completion time; changing a setting is not activity. Never revive a failed, invalidated or expired PR result by extending its lifetime: require a fresh successful check.

Before release, exercise every row with a non-default value, at the exact boundary and just after it, then restart and verify the saved value, actual group or read schedule, and displayed explanation. Cover disabled inactivity, zero Finished time, an existing snooze, a failed read and an open delivery PR. Animation durations, command safety timeouts and performance sampling are not session transitions and are outside this settings change.

## Pull requests, reviews and checks

First establish the relationship: **your delivery**, **someone else's pull request you are reviewing**, or **a link for information only**. Match the host, repository and pull number, not a title, branch name or mention in a message. The author and reviewer columns below assume an idle session with no higher local condition. Ignore a reference that is not part of this session's work. A generic "blocked" or "check expected" is not proof that a particular person owes an action.

| What the host or session confirms | You wrote the pull request | You are reviewing someone else's |
|---|---|---|
| Open, not a draft; current facts show no action for you and no manual merge to make | **Waiting on others**, even just after the turn ends or well past the idle limit. A named external blocker is not required. | No automatic change. Follow the actual review assignment or external wait; an information-only link does not change the session's status. |
| Draft | **Working** while a turn is preparing it; otherwise **Needs you** to finish it or mark it ready. A draft by itself is not waiting for review. | **Waiting on others** only if this session is following the author and no review is due from you. An explicit request for your feedback is **Needs you**, even on a draft. |
| A review or another required approval is outstanding | **Waiting on others** if an eligible reviewer has the next action. **Needs you** if you must request a reviewer, find a replacement for an unavailable approver, or take another step. You cannot supply your own required approval. | **Needs you** if the request is assigned to you, including an explicit re-review. Your approval of this version clears your request, not everybody else's. A team request without a known owner is not automatically yours. |
| Reviewer requests changes or opens an actionable thread | **Needs you** for the fix or reply, even after the turn finished or other reviewers approved. **Working** once a session actually takes that fix and no personal decision remains. | After you ask for a change, **Waiting on others** while the author owes the fix. When they explicitly return it for your verification, **Needs you**. |
| Reply, resolved thread, outdated comment or information only | An explicit handoff to a reviewer can make it **Waiting on others**. A thank-you, already resolved discussion or historical comment does not itself move the card. A reply is not proof that a required change was accepted. | Same rule: next action, not total comments, authorship of the last message or unread count. An outdated line is not the same as a resolved thread. |
| Required checks pending or running | **Waiting on others** if a build is running and nothing is owed here. If a check needs you to start it, authorize it or fix it, **Needs you**. A reviewer policy awaiting sign-off is a review, not a broken build. | If your review can proceed, **Needs you**. Otherwise **Waiting on others** only if the external check is what actually blocks your review and you have no action. |
| A required check failed; there is a conflict or a required branch update | **Needs you** when our side must repair or retry. **Working** for a confirmed agent repair; **Waiting on others** for a confirmed external retry requiring no action here. An unrelated optional check is not a required failure. | Do not ask the reviewer to fix the author's build or conflict. **Waiting on others** if that is all that remains; a separate actionable review still wins. |
| Somebody approves; another commit is pushed; an approval is dismissed | Recheck the rules for the **current commit**. Count only approvals the host still accepts, including required owners. One approval or a green check alone is never ready. If another reviewer is now required, **Waiting on others**; if a change is required from our side, **Needs you**. | A fresh request for your review is **Needs you**. Do not demand a second approval on every push: the repository decides whether an existing review still counts. |
| Everything required has passed | **Ready to merge** only for an open, non-draft, mergeable pull request, with all required checks and reviews satisfied or explicitly not required, no action owed on feedback, current permission to merge, auto-merge off and not queued. | Approval is not ownership of the merge. **Waiting on others** if following the author's merge; otherwise fall back to the session's own status. |
| Auto-merge enabled or in the merge queue | **Waiting on others** if only the service has work. If it ejects the pull request or needs a fix or decision from you, **Needs you**. If auto-merge turns off, check every manual-merge condition again. | No manual-merge card. Use your actual review obligation. |
| Closed, merged or reopened | End the old PR action on confirmed closure; check for other work. Keep any unexpired Finished window, then consider **Can be archived**. Closed without merging is not proof of delivery. Reopening cancels a closure-based archive suggestion immediately. | A closed source PR ends the review obligation, not the whole session. Return to its local status; a reference to a closed PR is never an archive reason by itself. |
| Incomplete read, unknown owner, stale approval or unsupported host | An unresolved comment or a team review request whose owner cannot be established: **Needs you**, labelled "Check who must answer this comment". A read that is incomplete, stale or unsupported: **Status not confirmed** if that fact could change the result. A confirmed lack of merge permission rules out Ready to merge; with no other action or uncertainty, the open, non-draft default applies. | Same evidence rule. A current, independently confirmed question or personal review request still wins. An unsupported provider does not mean zero comments or zero required approvals. |

**How Control Tower recognizes a reviewer policy.** GitHub does not mark a check as a reviewer policy, so Control Tower knows one only by its name: today `GitOps/OwnershipEnforcer` and `reviewer-check` (`reviewPolicyChecks` in `open-session/pull-updates.mjs`). While one of these required checks is red or pending, a review is still required. The session shows Waiting on others while reviewers are requested, and Needs you, "Request a reviewer", when none are. Any other red required check counts as a failed build.

**What counts as actionable.** Use a pending review assignment, a formal changes request, a confirmed unresolved request for a fix or answer on our side, or an explicit handoff back to us. Do not classify by matching words in a comment. A thread marked resolved removes that thread only; it does not clear another thread or a still-active changes request. If an unresolved thread could require our action and its owner or purpose cannot be established, use Needs you with the reason "Check who must answer this comment" and a link to the thread, not Waiting or Finished. It is safe to show a confirmed action from a partial response; it is not safe to infer that no other actions exist.

**Which facts belong together.** Tie review policy, approvals, required checks and merge readiness to the same host, account, pull request and current commit. Refetch or discard a partial page, account switch, changed commit or late result from an older read. During a recheck the card may say what is being checked, but must not count as ready. Failure on one host does not change sessions on another. An enabled agent is not proof it has started a fix. Nothing in this design approves, replies, resolves a thread, enables auto-merge or merges.

## Which place wins

First decide whether the session belongs on the board at all, using the existing source and archive visibility rules. **Loading** is a board condition, not a session bucket; an unreadable list is not an empty list. A confirmed archive or deletion in Copilot removes the session card. Restoring an archived session in Copilot makes it eligible for classification again. Control Tower does neither. Compute the status above for each eligible session, then apply the first matching placement below.

| Place | Entry and priority | Exit and return |
|---|---|---|
| **Dismissed** | You dismiss the current condition. Hide that condition, not the session forever. Use the identity of the request, failure, completed turn or PR action, not display text. A valid dismissal wins if an older profile also has a snooze. | **Restore** clears both hide choices. A different confirmed status or a new action releases the dismissal, even if two successive questions both say Needs you. A repeated read, changed wording, pin reorder, or temporary loss of the same PR facts does not release it. Reapply any unexpired snooze, then the current rules. |
| **Snoozed** | You chose to put the card aside until a specific time. Keep that deadline across restart. Keep updating the status inside the card; do not make a second card for a new question. A new question does not end the snooze early. | **Restore** or the deadline, whichever comes first. Show the status at that moment, not the status at snooze time. If an unanswered request arrived, go directly to Needs you, or to Pinned with a Needs you mark if the card is pinned. |
| **Pinned** | You pinned the session and no hide choice applies. Keep its actual status visible as a mark, including Needs you, Failed, Stopped, Working, Waiting, Finished, Status not confirmed, Can be archived or Quiet. Needs you, Failed and Stopped marks are coloured and count in the attention total and in status filters. A new pin goes first; dragging alone changes the saved order. | Unpin to show its actual group. Only Snooze or Dismiss moves the card out, without deleting its pin. A state change while it stays pinned gets the existing highlight, not a move. If its own pull request is ready for your manual merge, the pull request also gets a Ready to merge row; that row is a pull request, not a second session card. |
| **Needs you, Failed, Stopped or Ready to merge** | With no active hide choice and no pin, these statuses take priority. Manual merge is the one PR action with its own group. | When the reason clears, run the rules again. |
| **Its own status group** | No hide choice or pin changes its placement. | A new status, pin, snooze or dismissal can move it immediately. Filters, search, folding a group, opening Details and marking a notification read do not reclassify it. |

**One card and one count.** Use a single placement result for the board and its counts. Ready to merge keeps one row per distinct confirmed authored pull request. Two linked sessions whose place is Ready share that row. A linked session with a question stays only in Needs you, or in Pinned with a Needs you mark; a link in the PR's Details is navigation, not another session card. A pinned session whose own pull request is ready keeps its Ready to merge row. A confirmed PR without a session still has a PR-only row and adds zero to the session total. If every linked session was explicitly hidden, do not put it back through the PR row. A session is represented by at most one ready row; if a future source supplies several delivery PRs, use the explicitly primary one, or the first by host, repository and number if none is primary. Other confirmed PRs remain PR-only rows.

Apply the current Project, chat, location, search and status filters without changing ownership or pin order. A PR-only row cannot satisfy a session filter without a matching visible session. The Ready heading counts **pull requests**; session totals count **distinct sessions** and exclude Snoozed and Dismissed from the active total. Hidden groups have their own counts. Never add a PR count to a session total. A Project does not inherit a child's question just because it is the parent.

## Cases to check before building

| Starting point and event | Expected result | What must not happen |
|---|---|---|
| Pinned and Working. A question arrives, you read it, then answer; work continues. | Pinned with a Needs you mark, still the mark after reading, then Pinned and Working, in the same pin slot throughout. The attention total includes it while the mark shows. | No duplicate card, no move out of Pinned, lost pin order or answer inferred from reading. |
| Pinned and Waiting on others. Its own pull request becomes ready for your manual merge, then merges. | The card stays Pinned; a Ready to merge row for the pull request appears, then goes away when it merges. | No second session card and no move out of Pinned. |
| A reviewer leaves an unresolved comment that tags nobody on a pull request with two authors. | Needs you, labelled "Check who must answer this comment", with a link to the comment. | No Waiting on others, Finished or Status not confirmed for this case. |
| An otherwise idle local card reaches the saved inactivity limit, then passes it. You increase the limit so it has not passed. | At the limit: Quiet. Just after: Can be archived. After the edit: Quiet again, unless a separate archive reason applies. Quiet is immediately above Can be archived in the visible work groups when both are shown. | No automatic archive. Quiet must not catch a closed delivery with no remaining work or unexpired Finished window, even with inactivity suggestions disabled. |
| The session opens its own non-draft PR and ends its turn. All facts stay current, no specific external blocker is named, and the Finished and idle limits both pass. | Working, then Waiting on others immediately. It stays there at both time limits and after restart. | No visit to Finished, Quiet or Can be archived. Do not name a reviewer unless one is known. |
| The author's session is waiting. A new change request arrives while a build is running. The session takes the fix, then sends it for re-review. | Needs you for the change, Working during the fix, Waiting on others for the reviewer if nothing else is owed. | Neither the finished turn nor the running build hides the action. |
| You requested changes on somebody else's work. They ask you to review the update. You approve; the author must merge. | Waiting on others, Needs you, then Waiting on others if this session follows the merge. | Never show the reviewer's session as eligible to merge someone else's work. |
| An approved, ready PR is checked again. An old success arrives after a newer commit. A fresh read says a required approval is missing. | The row keeps its place in Ready to merge during the read, marked as being checked and not counted as ready; ignore the old success; Waiting on others for an eligible reviewer. If a local question opens during the read, Needs you wins. | No Ready count from stale data, and no global move for unrelated hosts. |
| Two sessions share one ready PR. One receives a local permission request. The other is snoozed, then restored. | One distinct PR; the first session appears only in Needs you. The second appears only in Snoozed, then is represented by the ready row. | Do not duplicate either session, change the PR count because there are two links, or bring a hidden session back through a PR. |
| A run fails or pauses. Its age passes the idle limit. A real retry begins. | Failed or Stopped until retry, then Working. | Age, opening the app or marking an alert read is not recovery. |
| A turn ends, the PR closes, the session is opened, and Control Tower restarts just before Finished expires. | Keep the original end instant. At exact expiry, Can be archived if nothing remains; if there is new work, use its status. | No new retention window, lost completion, automatic archive or claim that a closed PR was merged. |
| A question arrives during Snoozed; another question replaces a dismissed one; a remote session has no live record. | Snoozed until its deadline or Restore; a new request releases Dismissed; remote activity without evidence is Status not confirmed. | No early snooze wake-up, permanent dismissal of later requests, or inferred quiet time for a remote record. |

## Evidence and decisions

**How it is built.** [The session reader](../../watch-sessions/cards.mjs) decides the status in `decide()`. A session's own open, non-draft pull request is Waiting on others unless the linked pull request read shows an action for you: changes requested, a failed required check, a conflict, a branch that must be updated, a review comment to answer, or no reviewer requested yet. [The linked PR reader](../../open-session/pull-updates.mjs) reads, for each linked pull request on the chosen host, the review requests, each reviewer's latest review, the unresolved review threads that are not outdated, the commit authors and the required checks of the current commit (`reviewFacts()`). A thread is ours when its newest comment is from someone else and tags us, or tags nobody while we are the only commit author; a thread that tags nobody in any other case gives "Check who must answer this comment". [The ready PR reader](../../open-session/ready-pulls.mjs) reads the signed-in author's open pull requests and decides Ready to merge from mergeability, the review decision, checks, merge permission, auto-merge and queue membership.

**Where the code lives.** The [event reader](../../watch-sessions/events.mjs) supplies request, failure and turn identities; [card construction](../../watch-sessions/cards.mjs) combines them with the pull request facts above. Each review action carries its own identity, such as `thread:<comment link>` or `changes:<commit>:<reviewers>`, so a dismissal hides only that action. If a source cannot supply a needed fact, the card says so instead of guessing. The [board reader](../../watch-sessions/index.mjs) owns hide choices and saved pin order, and [the board renderer](../../board/app.js) places the cards. Reads stay local or use the existing read-only host access: no sign-in, no monitoring of unrelated pull requests and no other provider.

**Evidence for acceptance.** Replay the cases above with synthetic records in [session-reader tests](../../watch-sessions/index.test.mjs), [PR tests](../../open-session/ready-pulls.test.mjs) and the [board fixture](../../test/pilot/changes.mjs). Test transitions both ways, at the exact time boundaries, after restart and with contradictory or out-of-order facts. Check actual group membership, links, counts, saved pin order, scroll and keyboard focus, not just the label on a card. These checks are required before item 9 is called done.

**Decisions, 2 December 2026.** Gabo approved the priority table and every rule on this page. A pinned card never leaves Pinned: it gets a coloured Needs you, Failed or Stopped mark and still counts in the attention total, and its ready pull request also gets a Ready to merge row. A timed snooze holds even for a new question; a genuinely new request releases a dismissal. A comment with no clear owner is Needs you, labelled "Check who must answer this comment". These rules are built in 0.1.6.
