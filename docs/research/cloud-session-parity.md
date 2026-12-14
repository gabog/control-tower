# Local and cloud session parity: feasibility investigation

**Status:** Research, not an approved design or implementation commitment. Its GitHub-hosted status findings feed [issue 19](https://github.com/gabog/control-tower/issues/19). Sessions on other computers and hosts have no open issue; [issue 12](https://github.com/gabog/control-tower/issues/12), closed as not planned, listed them as a deferred idea.

**Date:** 4 December 2026. **Application baseline:** 0.1.6, commit `630f59a9effb6f7a2b40c92fc6a6753eb1abdbd4`.

Gabo asked whether cloud sessions can provide all the information available for local sessions, using the session conducting this investigation as the example. This report separates current support, facts available at the execution host, and access that a separate Control Tower application has actually demonstrated. Real session identifiers, paths, messages, model names and screenshots are intentionally excluded.

## Verdict

**Yes for reading Working on this session. Yes for finding its actual response model, token counts and a recorded charge. No demonstrated end-to-end Windows implementation for every local feature.** Two different reads produced those answers:

1. **Ordinary GitHub API, outside the Copilot app:** a standalone process on Linux used the existing GitHub CLI authentication to read this repository's tasks. The task detail returned the Copilot app's exact active session ID and `in_progress`. On the research subsession the same read returned `in_progress` during the work and `idle` after its handoff. It rejected the wrong session. None of those reads supplied a usable model or usage amount. No task was started, resumed or changed by the observer. [Live results and Windows rerun instructions](#p4-live-github-task-identity-status-and-events).
2. **GitHub session-event reader, available to this investigation:** under that verified ID, one actual model call supplied the model that answered, input/output tokens, both cache counters, reasoning tokens and a recorded charge. The event itself supplied the link to the differently named runtime on the host. The five counters and charge matched the host evidence. This proves those values **exist and can be retrieved for this session**, not that Control Tower on Windows can retrieve every call using its own account, or recover all missed events.
3. **Control Tower today:** its remote reader and renderer still force “Status not confirmed.” They suppress outstanding questions, permissions, Finished and desktop alerts even when given complete synthetic records. That is a product rule, not evidence that the remote agent is idle. [Controlled comparison](#p1-reproducible-synthetic-data-path-experiment).

**What the screenshot settles:** the Copilot app shows a cloud outline on both research rows. Gabo also observed the left-hand dotted indicators animate while the sessions worked. The still image establishes the marks and their positions; the animation is his live observation. This is the reference behavior for these rows. Control Tower renders the cloud mark only for a record explicitly classified `cloud`; the example's desktop-facing record says `remote`. A remote record can also mean another computer. The task read corroborates Working, but does not tell us which signal drives the app's animation or whether every remote machine should get the same icon.

**AHP, in plain language:** the **Agent Host Protocol** is a common language a session runner and a client use to exchange messages such as “here are my sessions,” “this one is working” and “this question needs an answer.” It is not a sign-in, a billing database, or an address for this host. GitHub [says its clients use it][E7]. **It is not a prerequisite for the Working result above.** A separate published reporting format called **OpenTelemetry** records what happened during model calls. We also [tested that format with a real, isolated Copilot CLI](#p5-what-a-newly-instrumented-runtime-actually-exports).

## Scope and vocabulary

| Term | What it means in this investigation |
|---|---|
| Local app session | A Copilot app session whose events, runtime liveness evidence and usage are accessible on the Control Tower computer. Windows is the main supported native environment. |
| Local CLI session | CLI preview cards, currently opt-in. Some actions differ from app sessions; terminal resume is not a shipped action. |
| Remote-host app session | A session the Copilot app runs on another execution host. This is how the example is recorded. It can be cloud-hosted, but the record alone does not identify a cloud provider or sandbox. |
| GitHub cloud-agent task | A GitHub task/session with a real task ID and supported GitHub task APIs. An app session ID is not a task ID. |
| Synced session history | Account-backed history for viewing/querying. History availability does not establish a live connection, pending-request state or background-process liveness. |
| Current cloud support | What today's Control Tower on the desktop can show from a remote/cloud app record without a new connector. Not what Copilot's own client can display. |
| Feasible with a source | The data or consumer behavior exists, but a verified, permitted transport and identity mapping are still required. This is not a claim that the connector works. |

This is monitoring parity with **Control Tower**, not every feature of Copilot. The local dashboard does not answer requests, send prompts, switch models, archive or delete Copilot sessions. Such controls are not prerequisites for monitoring parity.

## Capability matrix

The first two columns describe the **shipped dashboard**, not what the research probes can read. Each condition names the required record or action. The last column explains what new evidence would change the result. A missing measurement is not a measured zero.

The local column describes the existing Windows-oriented product plus its isolated tests. This investigation ran on Linux and did not revalidate a Windows package, Mac behavior or real native actions.

### Identity, navigation and organization

| Capability | Local today | Remote/cloud today | Feasibility / qualification |
|---|---|---|---|
| List app-visible sessions; exclude archived sessions | Yes, from a healthy desktop DB | Yes, if registered in that same desktop DB | Discovering hosts/sessions not registered there needs a new source. [S1] |
| Title, repository/location name, branch, folder text | Yes when recorded | Yes when present in desktop metadata | Text is not proof of a locally accessible folder or pushed branch. [S1, S2] |
| Project/workspace/chat/CLI kind and kind icon | Project root, workspace link, general chat row or explicit CLI client identifies the kind | Same desktop root/workspace/chat rules. Cloud is an additional mark, not a kind | An ambiguous or missing registration does not establish a project/workspace/chat kind. [S1, S2, S3] |
| Project ancestry, child marker, My Copilot, automation mark | Uses the app's recorded relationships | Same: needs a recorded parent/project link, My Copilot ID or workflow run respectively | A host-only child/run is not discovered by reading the desktop. An automation mark does not say whether the automation is running. [S1, S3] |
| Local/remote/cloud identity and host | Shows the recorded location | Shows Remote for `remote`, host identifier if present, cloud icon for `cloud` | The owning app shows a cloud icon on both sample rows; the dashboard does not get that classification from `remote` alone. [S2, S3, P4] |
| Mode and Agent merge setting | Shows recorded mode; On for enabled Agent merge | Same from desktop records. No mode or On label without its field | Neither setting establishes that the agent is busy. [S1, S3] |
| Open original app session; copy session link | Requires installed app, recognized UUID and a unique currently registered visible app record | Same requirements. Not available for ambiguous duplicate records or a stale/disconnected desktop DB | The action targets the app, not the host shell. Destination flags were tested; actual Windows focus was not. [S2, S4, P1-D] |
| Open a verified PR; copy its link | Requires positive PR number and a trusted matching repository address | Same PR requirements. URL or desktop repository record can supply the address; no remote folder inspection | Opening a link does not require polling GitHub. Reading private PR checks additionally requires account access. [S4, P1-D] |
| Open/copy pushed branch URL | Yes after local origin and remote-branch validation | No | Technically plausible from authoritative remote repository/ref facts, but not a shipped path. [S4, P1-D] |
| Open session folder in a terminal on this computer | Yes for confirmed local folders on supported OS | No | A remote path is not a local folder. Opening a remote terminal would be a different action, not literal parity. [S4, P1-D] |
| Dedicated copy-folder action | Yes when the folder action is available | No | Today copy is gated with Open. Read-only remote path copying could be a separate future action. [S4] |
| CLI resume/attach | Copy command only for inactive, confirmed local CLI sessions; no launch | No | Neither needed nor appropriate to prove passive monitoring. [S4] |
| Pin, saved pin order, reorder, unpin | Yes | Yes | Dashboard-owned preferences, not Copilot writes. Existing placement rules still apply. [P1-B, P1-E] |
| Snooze, restore and dismiss | All three; dismissal clears on a new condition | All three dashboard actions work. A timer releases snooze; manual restore works. A new remote turn does not by itself release dismissal | Dismissal tracks a change of lane/reason/request/failure/action, not a title or a timestamp. An always-unknown card cannot distinguish successive remote turns. [S5, P1-B] |
| Title/card-field search, Go to, Project/location/chat/PR filters | Yes | Yes for available metadata | Filtering cannot invent missing relationships, models or messages. [S3, S6] |
| Counts, status filters and group placement | Uses recorded status | Counts the card, but not as Working or Needs you. A linked ready PR can affect placement independently | A correct host state must reach both reader and renderer. PR readiness alone does not prove idle/completed work. [S2, S3, S6] |
| Three themes, keyboard, reduced motion and details panel | Yes | Yes, same renderer | No new UI was built or approved in this investigation. |

### Status, requests and freshness

| Capability | Local today | Remote/cloud today | Feasibility / qualification |
|---|---|---|---|
| Working vs idle, turn start/end | Yes with local event and liveness evidence | No, forced unknown | P4 directly read `in_progress`, then `idle` on the same research subsession, plus historical turn start/end/idle events on the parent. Delay relative to the app and Windows delivery are unmeasured. [S2, P1-B, P4] |
| Unanswered question and choices | Yes when recorded | No current-request state | A mirror alone still suppresses the remote question. Need current request identity and resolution events. [P1-B] |
| Pending tool permission | Yes, kind/tool summary | No current-request state | Not every permission payload is displayed locally either. Needs authoritative pending/answered state. A real runtime's log gave Needs you and cleared on Allow, Deny and Stop. [S2, S7, P1-B, P7] |
| Pending plan approval and summary | Yes when recorded | No current-request state | Requires producer mapping: reviewed AHP core has no dedicated plan discriminator. Locally the runtime logs only the `exit_plan_mode` tool call, with no `permission.*` event, and the reader shows Needs you. [S7, P1-B, E8, P7] |
| Failed state and error summary | Yes from matching event/desktop evidence | No confirmed failure state | A host connection failure is not an agent failure. In P7's provider error, with a healthy matching app row, the log alone gives Quiet and Failed needs the app's error flag, which was assumed, not observed. Without a healthy matching app row, a logged error gives Failed unless a turn is still running; an unsuccessful `session.task_complete` gives Failed either way. [S2, P1-B, P7] |
| Paused/interrupted/stopped | Yes with recorded interruption | No confirmed stopped state | `is_running:false`, disconnected and dormant must not be conflated. Locally the log alone gives Quiet; Stopped needs the app's interruption flag, which was assumed, not observed. [S2, P1-B, P3, P7] |
| Finished retention, measured from turn completion | Yes; default 24 hours | No | Remote completion events are not currently eligible for Finished. A completed turn is not proof the task is done. [S2, S5, P1-B] |
| Waiting on others / PR author and reviewer actions | Yes when facts establish it | Can read PR facts; does not classify the remote session as Waiting or Needs you | A PR can be waiting for review while the agent is still working. [S2, S8] |
| Quiet and Can be archived suggestions | Yes from configured rules | No remote session status | A stale metadata timestamp cannot prove inactivity. Actual archive/delete remains unsupported for both. [S2] |
| Runtime alive after the last turn | Local lock/PID evidence | No trusted desktop-side evidence | A copied PID or lock is meaningless on another computer. Need host observation or a heartbeat with a stale policy. [S5] |
| Attached/detached background command still running | Windows-specific confirmed managed-shell checks | No | AHP can list background shell/subagent work and session-owned terminals. An idle shell can still be open. The task GET has no running-command list, and this host's command coverage was not observed on the wire. [S9, E10] |
| Last activity, working duration, current-state start | Yes when established from events | Metadata Last updated only in normal remote case | A mirrored historical timestamp is not proof of current status. [S2, S3] |
| Latest assistant text and last tool | Yes, bounded preview/current-turn tool | No live content in normal remote case | Message preview is reusable with exact-ID mirrored events; current-tool visibility is tied to confirmed Working. [S2, P1-B] |
| Refresh, retry and explicit data-source failures | Local scan/DB and GitHub source reporting | Metadata refresh only; no remote transport status | New source must expose last attempt/success, connection/auth/stale state and partial coverage. [S5] |
| Changes while Control Tower window is closed | Windows tray worker can monitor | No remote activity reader | Requires the new source in the background worker. Neither local nor remote monitoring runs after Control Tower quits. [S10] |

### Models, usage, history and notifications

| Capability | Local today | Remote/cloud today | Feasibility / qualification |
|---|---|---|---|
| Selected model, including Auto | Yes when recorded | Yes when mirrored in desktop metadata | Auto is a selection, not the response model. [S2, S3] |
| Selected reasoning effort | Yes, from the same record as selection | Shows effort if the selected-model record supplies it; otherwise no effort label | Do not borrow effort from another model or infer Auto's runtime choice. [S2] |
| Last response model | Yes when main response records it | Auto is only the selection without a response record | P4 matched an actual main assistant message to the billed call by call ID and response model. Not the last helper's model and not the task detail's optional `model`. [S2, S7, P1-B, P4] |
| Session cost and coverage of priced calls | Subtotal for calls that have a recorded charge; no charge means “Not recorded” | No cost chip from app metadata alone | P4 found both one real charge and a cumulative checkpoint. No whole-session reconciliation across restarts/helpers or count of all priced calls yet. REST may return an amount and unit; both test reads omitted the amount. [S3, S11, P4] |
| Call count and per-model breakdown | Counts recorded billing rows, including child calls attributed to this session | None from metadata alone | P4 found per-call accounting identity and model. Need complete, deduplicated coverage including child calls; a checkpoint is not a per-model breakdown. [S11, P4] |
| Input and output tokens | Cumulative recorded counts | None from metadata alone | P4 retrieved both from the cloud call and matched host values. They are not the current context size. [S11, P1-B, P4] |
| Cache read and cache write tokens | Both when recorded | None from metadata alone | P4 retrieved and matched both. These are breakdowns, not additional input tokens to add on top. [S3, S11, P4] |
| Reasoning-token breakdown | No dedicated UI/aggregation | No | Source may expose it; this would expand current local functionality, not restore parity. [S3, S11] |
| Current context size/limit or context utilization | No | No | The cloud history sample included `session.usage_info.currentTokens` and `tokenLimit` at the time of an event. Neither dashboard shows this today; a historical value is not today's context. [P4, E3] |
| Provider/account quota, rate limits, cloud compute bill | No | No | Separate from recorded model-call cost. Outside current parity baseline. |
| Recent activity and Notifications history | Yes, bounded event history, not full transcript | PR state changes can appear. Without remote events there is no question/permission/plan history | With mirrored events those requests appear as resolved, even when unanswered; Finished is suppressed. [S5, P1-B] |
| Needs-you count and unread request indicator | Yes | No for remote requests | Counts require current requests, not metadata or historical pending events. [S3, S5] |
| Needs-you native alerts/sounds | Yes on Windows when enabled and backgrounded | No | Explicit `card.remote` exclusion even with data. Must suppress replayed/stale/resolved events after reconnect. [S10, P1-B] |
| Finished native alerts/sounds | Optional; off by default | No | Needs valid completion history and remote alert policy. Failed/stopped events are silent locally. [S10] |
| Read/unread history and retention | Works on saved inbox entries | Can mark or retain a saved PR/history item; cannot mark an event that never reached the dashboard | Retention controls do not acquire missing remote events. [S5] |
| Full-history human/assistant message search | Yes over locally recorded event files | No normally | Exact-ID synthetic mirrored messages are searchable. Needs history access, completeness and privacy rules. [S12, P1-B] |
| Search snippets, speaker, message timestamps | Yes when recorded | No normally | Same requirement as message search; missing history must not be reported as zero matches. [S12] |
| Attachments, tool-result contents, full transcript viewer | No complete viewer/search | No | Intentionally excluded from local message search; not required for parity. [S12] |
| Persistence across restart | Yes, saved preferences/history; usage recomputed | Pins survive; desktop metadata is reread. No remote stream is resumed and missed remote events are not recovered | Synthetic same-ID usage and pin survive restart. [P1-E] |
| PR badge/state and separate Ready to merge checks | PR badge from the recorded link; fresh checks require account access | Same. Without an authorized GitHub read there is no fresh check result | Cloud execution is not required for GitHub PR reads. Separate Ready rows are not proof of session activity. [S8] |
| Review/approval/check icons on every session card | No complete set on every card | Same limitation | PR state and separate Ready rows already exist; the request for per-card review/check icons is [issue 7](https://github.com/gabog/control-tower/issues/7), not a cloud-only gap. |

### Boundaries that apply equally

| Capability | Local today | Remote/cloud today | Qualification |
|---|---|---|---|
| Answer/approve/deny from Control Tower | No | No | Open the owning client. Parity must not introduce session mutation. |
| Send prompt, stop/resume agent, choose model | No | No | A monitor must not acquire an active controller merely to observe. |
| Archive/delete Copilot session | No | No | Can be archived is a suggestion, not an operation. |
| Monitor without model calls | Yes | Current metadata reading does | Future acquisition should use structured records/protocols, not an AI agent polling the dashboard. |
| Local privacy/read-only Copilot records | Yes by design | Current metadata reading does | Remote access adds a network/trust boundary. It must not publish conversation history, borrow secrets or write producer files. |
| Per-session CPU/RAM on execution host | No | No | About measures Control Tower itself on this computer, not each Copilot runtime or a cloud host. |

## What was observed, and what was not

### P1. Reproducible synthetic data-path experiment

Source: [cloud-session-parity-probe.mjs](cloud-session-parity-probe.mjs). This is the complete executable experiment, not production implementation. Run from the package root:

```shell
node docs/research/cloud-session-parity-probe.mjs
```

The script imports the actual reader, native action policy and alert logic. It creates a unique temporary directory with made-up desktop rows, event logs and a usage DB. All native/network actions are mocked and fail if executed. It closes the monitor/databases and deletes only its own temporary directory in `finally`.

**A: default behavior.** With default settings and metadata-only remote/cloud rows, both are unknown and have only the recorded Auto selection.

**B: changed input, not changed product.** It supplies identical events and usage under exactly matching synthetic IDs, even giving each a lock belonging to the probe process. This deliberately favorable local mirror is not a remote connector or proof of host freshness.

Before/during/after a turn, the local card goes Quiet, Working, Needs you, Finished. Remote/cloud cards stay unknown. Exact-ID usage, last-response model and message search work. Requests remain unavailable as current state, remote request history is marked resolved even before an answer, and no remote native alert is delivered. The initial local-error assertion failed because this healthy-desktop fixture contradicted its event error: the app row did not report interruption. Supplying matching desktop interruption evidence, not changing product code, reproduced Failed and Stopped locally while remote cards stayed unknown.

**C: identity.** A synthetic compact runtime ID is ignored by both the folder enumeration and usage filter. A different valid ID's usage is not assigned to the remote card. This supports an explicit mapping adapter, not renaming or heuristics.

**D: navigation.** Mocked Windows destination policy permits app-session and PR links for remote cards, but not local folder, branch or CLI-resume actions. Nothing was opened.

**E: restart.** Exact-ID synthetic usage remains one call, pin order remains saved and remote state remains unknown.

**F: two concrete boundaries.** With one priced main call and one unpriced helper call, both count toward tokens, only one counts toward the dollar subtotal, and the helper does not replace the main response model. Without current app registration or a trusted PR address, neither link action is offered.

Final output, Node 26.13.0, exit 0:

```text
A metadata-only remote records: [{"location":"local","lane":"quiet","selected":"auto","response":null,"cost":null},{"location":"remote","lane":"unknown","selected":"auto","response":null,"cost":null},{"location":"cloud","lane":"unknown","selected":"auto","response":null,"cost":null}]
B same events and usage, turn starts: {"local":"working","remote":"unknown","cloud":"unknown"}
B outstanding question: {"local":{"lane":"needs","question":true},"remote":{"lane":"unknown","question":false},"cloud":{"lane":"unknown","question":false}}
B still-pending question history: {"local":false,"remote":true,"cloud":true}
B outstanding permission: {"local":{"lane":"needs","permission":true},"remote":{"lane":"unknown","permission":false},"cloud":{"lane":"unknown","permission":false}}
B outstanding plan: {"local":{"lane":"needs","plan":true},"remote":{"lane":"unknown","plan":false},"cloud":{"lane":"unknown","plan":false}}
B turn finishes: {"local":{"lane":"done","response":"fixture-response","calls":1,"input":100,"output":25,"completionKnown":true},"remote":{"lane":"unknown","response":"fixture-response","calls":1,"input":100,"output":25,"completionKnown":false},"cloud":{"lane":"unknown","response":"fixture-response","calls":1,"input":100,"output":25,"completionKnown":false}}
B mirrored usage details: {"dollars":0.01,"pricedCalls":1,"cacheRead":50,"cacheWrite":0,"models":1}
B searchable mirrored messages: [{"location":"cloud","status":"recorded","matches":2},{"location":"local","status":"recorded","matches":2},{"location":"remote","status":"recorded","matches":2}]
B remote request history: [{"kind":"plan","resolved":true},{"kind":"permission","resolved":true},{"kind":"asked","resolved":true}]
B native alerts: {"local":3,"remote":0}
B repeat scan does not double usage: true
B board-only controls: {"pinned":true,"snoozed":true,"restored":true}
B failure after a new turn: {"local":{"lane":"failed","failure":true},"remote":{"lane":"unknown","failure":false},"cloud":{"lane":"unknown","failure":false}}
B interruption recorded by desktop: {"local":"stopped","remote":"unknown","cloud":"unknown"}
B after interruption clears: {"local":"quiet","remote":"unknown","cloud":"unknown"}
C identity boundaries: {"compactAccepted":false,"compactCardExists":false,"compactUsageAccepted":false,"separateValidUsageRead":true,"remoteCalls":1}
D action availability (no action executed): [{"location":"local","openSession":true,"copySessionLink":true,"openPR":true,"openBranch":true,"openFolder":true,"copyFolder":true,"copyResume":false},{"location":"remote","openSession":true,"copySessionLink":true,"openPR":true,"openBranch":false,"openFolder":false,"copyFolder":false,"copyResume":false},{"location":"cloud","openSession":true,"copySessionLink":true,"openPR":true,"openBranch":false,"openFolder":false,"copyFolder":false,"copyResume":false}]
E restart: {"pinned":true,"calls":1,"remoteStatus":"unknown"}
F mixed price coverage: {"selectedModel":"auto","lastResponseModel":"fixture-response","models":2,"calls":2,"pricedCalls":1,"dollarsRecorded":0.01,"input":140,"cacheWrite":3}
F missing registration and PR address: {"openSession":false,"copyLink":false,"openPR":false}
All assertions passed: true
```

Existing focused suites also completed successfully before the new experiment:

```shell
node --test --test-reporter=dot watch-sessions/cards.test.mjs watch-sessions/index.test.mjs open-session/actions.test.mjs board/board-model.test.mjs launch/alerts.test.mjs
```

These are synthetic Node tests. Platform-gated Windows cases do not establish Windows behavior when run on Linux. No real profile was used as pilot input, and no Electron package or screen was tested.

### P2. Read-only inspection of the requested real example

The preceding investigation inspected only the example's host event-field names and exact-ID billing rows, without starting Control Tower against the real profile:

- Host records include turn starts/ends, main-response model fields, selected-model changes, input/output/cache/reasoning token fields, and recorded charges.
- The runtime identifier is compact, whereas the reader currently requires a hyphenated UUID.
- The exact host ID has usage rows. The app active-session ID and workspace ID have none. They are different identifiers, not alternative formatting of one value.
- No matching desktop `data.db` was present on that host. The machine showing the dashboard was not directly accessible in this investigation.
- No published GitHub task URL was found in the inspected `session.info` events. This is not proof that no task exists.
- A read of only the SQLite main file using `immutable=1` missed the live WAL schema. A subsequent read-only, WAL-aware read found it. A copied main DB without its consistent WAL is not a reliable transport.

This proves host data availability for the example, not desktop acquisition, complete lifetime coverage, all request kinds, identity mapping, delivery latency or canonical cost reconciliation. Private records and actual usage amounts are not included here.

### P3. Separate-session external-access investigation

A separate child session independently investigated the passive external-access route. It did not change product files or attach a second runtime to the example.

Observed app tool snapshots returned session metadata and active IDs, but reported:

```json
{"status":"unknown","reason":"This session's current activity is not observable from here."}
```

The parent and child could be reported `is_running:true` while their activity remained unknown. A false awaiting-input flag from that snapshot is not independent proof that the remote host has no pending question. These tools are injected into the Copilot session; no equivalent standalone-Windows endpoint/authorization was demonstrated.

The installed tools offered `gh agent-task list/view` and `copilot --connect/--resume`. Only passive help/list operations were attempted. The child ran a task-list request using:

```shell
gh agent-task list --limit 100 --json id --jq '{returned: length, parent_exact_id_matches: map(select(.id == "[REDACTED-PARENT-ID]")) | length, child_exact_id_matches: map(select(.id == "[REDACTED-CHILD-ID]")) | length}'
```

Only the private identifier literals are redacted; the comparison shape is preserved. The command failed before comparison, exit 1:

```text
this command requires an OAuth token. Re-authenticate with: gh auth login
```

No sign-in was performed. This is an authentication-context limitation, not proof that the task is absent or that a correctly authorized user cannot use the command. Do not copy the CLI's suggested sign-in into the monitoring app.

`copilot sessions --help` exposed `import`, not an observer/list subcommand. `copilot sessions list --help` returned:

```text
unrecognized subcommand 'list'
```

The GitHub MCP task-status tool requires a genuine task UUID from a task response/URL; its event reader requires a session ID returned by that status response. At this stage neither was guessed. **P4 subsequently found and verified both IDs.** The OAuth error applies to `gh agent-task`, not to all GitHub API clients.

### P4. Live GitHub task identity, status and events

This is the investigation's **existing cloud session**, not a mock. No direct connection to its host was needed. The [public preview task REST API][E9] accepts a GitHub App **user** token or fine-grained personal token with **Agent tasks: read** for the repository; the docs exclude app installation tokens. We used the existing `gh api` identity, not a new sign-in, and did not inspect the credential or test its maximum privileges.

1. `GET /agents/repos/{owner}/{repo}/tasks?per_page=100&is_archived=false` returned three tasks on one page. Two names matched the research sessions, but **a name only picked candidates**. None of the parent's workspace, active-session or runtime IDs was a task ID.
2. `GET /agents/repos/{owner}/{repo}/tasks/{task_id}` returned `sessions[]`: each matching row had its own `id`, `task_id` and `state`. The parent's row matched the app's **active** ID exactly, not its workspace ID; the child's matched the child's then-current app ID. The task and session both said `in_progress` in each positive read. Feeding the parent task the child's ID failed the exact-match check. This proves an external identity join **for these incarnations only**. Never select `sessions[0]`, join on title, or assume a recreated session will keep its ID.
3. This was an ordinary process on the Linux host, not a tool injected into an agent. The same [standalone probe](cloud-session-task-probe.mjs) can be run with Node and an already-authorized `gh` on Windows. The desktop's own credential, native package and session-tree response time were **not** tested here. Substituting someone else's token is not a test of the desktop's permissions.

```shell
env -u GH_TOKEN -u GITHUB_TOKEN -u GH_ENTERPRISE_TOKEN -u GITHUB_ENTERPRISE_TOKEN -u GH_DEBUG gh api --hostname github.com --method GET -H "X-GitHub-Api-Version: 2026-03-10" "agents/repos/OWNER/REPO/tasks?per_page=100&is_archived=false" --jq ".tasks[] | {id,state,session_count}"
node docs/research/cloud-session-task-probe.mjs OWNER/REPO VERIFIED_TASK_UUID APP_SESSION_UUID
```

In the example above replace the uppercase placeholders with verified values. Follow pagination for a larger repository. `env -u` removes inherited token overrides, so `gh` uses its saved account, and `GH_DEBUG`, which would print the whole response, including fields `--jq` drops; the probe removes the same variables. In PowerShell, remove them first with `Remove-Item Env:GH_TOKEN, Env:GITHUB_TOKEN, Env:GH_ENTERPRISE_TOKEN, Env:GITHUB_ENTERPRISE_TOKEN, Env:GH_DEBUG -ErrorAction SilentlyContinue`. The second command made one GET, exited 0 and printed this same projection for both sessions:

```json
{"exactSessionMatch":true,"taskState":"in_progress","sessionState":"in_progress","modelPresent":false,"usagePresent":false,"usageUnit":null}
```

After the subsession delivered its research handoff, the same command against the same verified IDs returned:

```json
{"exactSessionMatch":true,"taskState":"idle","sessionState":"idle","modelPresent":false,"usagePresent":false,"usageUnit":null}
```

This is a live state transition seen outside the app, not an inference from elapsed time or a stopped animation. Idle means not currently working; it does not mean the user's task succeeded, no detached command remains, or the session should be archived.

The detail schema also allows session-level `model`, `usage:{type,amount}` and `error`. Usage type can be `ai_credits` or `premium_requests`; these are **not interchangeable**. Neither observed detail had a usable model or usage amount. The schema does not break down input, output or cache tokens. `waiting_for_user` can flag attention, but does not tell us what question, permission or plan to show. The sampled GET returned HTTP 200 and rate-limit headers, but no ETag or Last-Modified header. Do not promise cost-free conditional polling. [GitHub rate-limit guidance][E12].

**Reading more than the task summary.** We passed the genuine task ID to `get_copilot_task_status`, then its returned session ID to `get_copilot_session_events`. These are GitHub tools called through MCP (a way for a client to invoke a tool). Page 1 returned `session.requested`; using its opaque `next_after` returned a subsequent, different event. A small sample from the first historical turn established:

| Question | What the actual returned events prove |
|---|---|
| Before, during and after a turn | `session.requested`, then `assistant.turn_start`/`model.call_start`, then `assistant.turn_end`, `assistant.idle` and `session.idle`. The separate current REST snapshot said `in_progress` on the later investigation turn. This is not a measured live busy-to-idle delivery time. |
| Selection vs answer | `session.auto_mode_resolved` contained a routing choice; `assistant.message` had content, model and call ID. That ID and model matched `assistant.usage.apiCallId` and `responseModel`. No model name or message text is retained in this report. |
| Usage attribution | The cloud usage event's `accounting.sourceSessionId` exactly equaled the compact runtime/billing ID on the host. Exactly one host `session.usage_record` matched its `accounting.usageId`. Input, output, cache read, cache write, reasoning tokens and `copilotUsage.totalNanoAiu` matched between them. |
| Independent billing check | In that exact session's SQLite billing rows, one row matched **all five counters and the charge**, and its model agreed. The DB's `event_id` did **not** equal the cloud event's ID or usage ID. This is a value cross-check, not a durable SQL-row join. The cloud `aiCreditsStatus` was `complete` for this call. The `cost` multiplier is not dollars. |
| Totals and replay | A later `session.usage_checkpoint` supplied numeric cumulative `totalNanoAiu` and `totalPremiumRequests`. A checkpoint replaces a prior total; do not add it to per-call charges. A cursor advanced, but event counts grew between reads and the tool does not promise a stable snapshot. No proof of lifetime completeness or replay through an outage. |
| Messages and privacy | The page contains typed events, not just a status label. It can also contain system messages, detailed model inputs and tool data. A dashboard should select only permitted human/main-assistant fields or usage fields, never log raw pages or save these samples as fixtures. |

This online event reader worked in the research environment. A [published read-only GitHub MCP service][E13] exists, but we have not demonstrated that the **same event tool** is advertised to the standalone Windows app using its own account. The separate supported `gh agent-task view VERIFIED_TASK_URL --log` command returned the OAuth error in P3 even with the verified URL. A CLI text log is not a guaranteed substitute for typed events. These limits apply to **detailed history and billing**, not the proven standalone REST status read.

### P5. What a newly instrumented runtime actually exports

We tested another documented source of usage data rather than assuming it worked. The [offline telemetry probe](cloud-session-telemetry-probe.mjs) ran **two real Copilot CLI 1.0.117 processes on Linux**, in separate fresh temporary homes/workspaces, without account credentials. A loopback-only fake model returned fixed counters and a different response model from the selected model. No real model, Copilot session or GitHub task was used. Run `node docs/research/cloud-session-telemetry-probe.mjs` with that CLI on `PATH`.

| Observation | Result |
|---|---|
| Default export settings | Neither the target trace nor final-usage file contained a completed call before, during or after the one request. The runtime still made local session records. |
| File exporter plus `--usage-output-file` | While the provider was waiting to reply, no **completed** model span or final stats existed. After reply and CLI exit both existed. A final-stats file is not an in-progress indicator. |
| Same request through both sources | Trace: `fixture-selected` requested, `fixture-answered` answered, 31 input, 7 output, 9 cache-read. Final usage: one call, same token counts, zero cache-write. The trace's conversation ID matched the CLI's actual `session.start` ID. The two synthetic message markers were absent from the trace with content capture off. |
| Cost coverage | Final stats reported `totalNanoAiu: 0` **and** `aiCreditsStatus: "unavailable"` for the fake provider. Display “not recorded,” not “free.” This case is distinct from P4's real priced call. |

[GitHub's OpenTelemetry reference][E11] documents per-call requested/resolved model, token and cache categories and nano-AI units for the shared Copilot runtime. Do not sum parent and child spans: GitHub specifies the top-level invocation span for aggregate consumption. [AHP can carry optional telemetry][E10] only if that host advertises it; telemetry batches are not replayed. Enabling future host exports cannot backfill this existing session. We did not change its settings. Aggregate [account billing reports](https://docs.github.com/en/rest/billing/usage) are also not interchangeable with an individual session's ledger.

### P6. What the subsession established about a direct host connection

The separate investigator compared the deployed host to GitHub's published `ghcr.io/github/copilot-host/copilotd-sandbox:1.0.15` distribution. It reported matching executable hashes for the sandbox and its supervisor, managed-sandbox configuration, and an environment ID matching the app's recorded remote host ID. **For this example the screenshot's cloud badge has independent host corroboration.** This does not classify an arbitrary user-owned remote machine.

The investigator reported a loopback-only host listener and a service-mediated connection for the GitHub-managed sandbox. In a disposable first-party host test, a client could not turn itself into a read-only observer by setting a flag at connection time. The host can recognize service-assigned passive connections, but we found no published third-party procedure for obtaining one on this sandbox. Attaching a client may also extend the host's idle lifetime. No direct connection to the real session was attempted. **Use the documented task read instead of trying to expose a port, reuse service credentials, or attach a second runtime.**

The host build has representations for pending input, background work and provider-specific usage details. A type in a binary or a field in local storage does not prove a separate Windows client receives it. An experimental direct connection to a host you administer is a different deployment; it cannot establish that GitHub grants access to the managed host. [E6, E7, E8, E10]

### P7. Permission, plan, stop and failure on a non-cloud runtime

The Copilot app refused to create a local child session from this remote session ("Child chats on remote or cloud hosts are unavailable"), so the same public runtime was run directly. The [local-states probe](cloud-session-local-states-probe.mjs) drives a **real Copilot CLI 1.0.117 on Linux**, offline, in a temporary home, against a scripted loopback fake model. It triggers each situation, copies the events the runtime wrote to `events.jsonl` into a temporary Control Tower home, in order and unchanged except that each timestamp is replaced by the replay time, and reads them with the real reader at each step while `watchAlerts` runs with delivery mocked. The results therefore use the runtime's events and their order, not its original timing. Finished alerts, off by default, were turned on so every alert shows. Permission and stop use the CLI's ACP mode with a scripted client. ACP does not offer `exit_plan_mode`, so the plan scenarios run the real terminal UI under a pseudo-terminal and press Enter or Esc. The app's own session row is set to stated values because the desktop database is not readable here. No real session or profile was touched. Run `node docs/research/cloud-session-local-states-probe.mjs` (about 2 minutes; needs Linux, `script` and `copilot` on `PATH`).

| What happened | What the runtime wrote | Board status | Alert |
|---|---|---|---|
| Shell permission asked | `permission.requested` (kind `shell`, tool call ID, command text) | **Needs you**, "Permission request waiting", with kind and tool | "Permission request" |
| Allow once | `permission.completed` approved, tool complete, `assistant.turn_end` | Finished | "Finished a turn" |
| Deny | `permission.completed` denied, tool failed, turn end, `abort` (`user_initiated`) | Quiet | "Finished a turn" |
| Plan ready | `tool.execution_start` for `exit_plan_mode` only, no `permission.*` event | **Needs you**, "Plan waiting for your approval", with the plan text | "Plan ready" |
| Plan accepted | `session.mode_changed` to interactive, `human_response.recorded`, tool complete | Finished | "Finished a turn" |
| Plan dialog cancelled (Esc) | `human_response.recorded`, tool failed, turn end, `abort` (`user_initiated`) | Quiet | "Finished a turn" |
| Stop while a permission waits | `permission.completed` cancelled, turn end, `abort` (`user_abort`) | Quiet, or **Stopped** "Interrupted" if the app row has `was_interrupted=1` | "Finished a turn" when Quiet, none when Stopped |
| Stop while a command runs | `tool.execution_start`, turn end, `abort`; no tool complete | Working until the abort, then Quiet or Stopped as above | same |
| Provider rejects the request (HTTP 400) | turn end, then `session.error` | Quiet, or **Failed** "Stopped by an error" if the app row has `was_interrupted=1` with reason `error` | "Finished a turn" when Quiet, none when Failed |

What this shows, and what it does not:

- **Requests work from the log alone.** Permission and plan requests become Needs you while they wait, alert once, and clear on Allow, Deny, Stop or Esc.
- **In these runs, Stopped and Failed needed the app's record.** With the healthy app row the probe provides, an `abort` or `session.error` leaves the card Quiet; Control Tower needs the row's `was_interrupted` and `interruption_reason` (`cards.mjs:122-138`). The probe sets those as the repository's own tests do. Whether the real app writes them when someone presses Stop or a provider fails was **not verified**. Stopped always needs that record. Failed does not: without a healthy matching app row, a logged error gives Failed unless a turn is still running, and an unsuccessful `session.task_complete` gives Failed either way (`cards.mjs:121-122`, `events.mjs:293-295`). Stopped and Failed are silent by design ([PRODUCT.md](../../PRODUCT.md)).
- **Observed inconsistency, not filed.** For a turn that was denied, stopped, cancelled or failed, `abort` clears the card's Finished state (`events.mjs:227`) but not the Finished notification recorded at `assistant.turn_end` (`events.mjs:147-157`). The board says Quiet while the notification list says Finished, and an alert fires if Finished alerts are on and the app row records no interruption.
- An interrupted tool leaves a `tool.execution_start` with no completion. It did not keep the card Working.
- The reader's background-command tracking only recognizes PowerShell tool names, so this Linux `bash` run does not test the Windows path.

**What it cannot show for a cloud session.** It shows what this runtime writes and what the reader does with a log it can read. A cloud session's log stays on its host, so a cloud card would have to take these states from GitHub's task state or the app's own record. Only a question (`waiting_for_user`) and `idle`/`in_progress` have been observed there. How the task state reports a permission, plan, stop or failure is **not observed**. Cloud-side checks still to run on a disposable session: Stop with `interrupt: true`, a plan-mode kickoff and an invalid model, each read through the task state and the app's `get_session` flags.

## Candidate acquisition paths

| Path | Evidence | Current decision |
|---|---|---|
| Keep reading desktop metadata | Existing implementation and P1-A | Useful for identity and selections; insufficient for monitoring parity. |
| Copy/mirror remote files into the existing reader | P1-B/C proves only some data consumers work | Not a complete design. No transport proven; IDs, WAL consistency, current liveness and deliberate remote gates remain. Never write into Copilot's producer home to impersonate local records. |
| GitHub task list/detail over REST | Both exact active IDs matched; actual `in_progress` and `idle` returned outside the app (P4) | First choice for **task-backed sessions**. A missing match or denied repository is not idle. Windows packaged-client authentication and observation delay still need a native check. |
| GitHub task event history | Typed MCP reader accessed this session; historical message, model, priced counters and turn boundaries verified (P4) | Use if the authorized standalone client advertises the same tool. Screen raw event content, reconcile gaps. `gh agent-task --log` required an unavailable OAuth context here. |
| SDK session events and usage metrics | Documented fields, persistence distinctions and experimental methods | Promising for a session handle already owned by an integration. Obtaining a passive handle to this existing app session is unproven; resume can continue work. |
| Direct Agent Host Protocol connection | GitHub uses it internally; P6 identified a managed host, not a network service offered to this dashboard | Not the recommended integration for this deployment. No documented standalone observer authorization for it. |
| Opt-in runtime telemetry/final usage export | Default vs enabled experiment with real CLI (P5) | Useful for future sessions on a host the user can configure. Does not grant read access to existing cloud sessions, recover missed events or supply the current permission/plan queue. |
| Windows accessibility tree or onscreen observation | The app paints both marks. [Windows Live Inspect](https://learn.microsoft.com/en-us/windows/apps/design/accessibility/accessibility-testing) can inspect properties that an app actually publishes | The screenshot is a visual reference, not a machine-readable feed. For an optional native comparison, inspect one synthetic row idle, working and waiting; record status property changes, not pixels or private session names. No evidence that it works with the window closed or exposes usage. Not needed for REST Working. |
| User-installed read-only host collector | Host files contain useful data | Architecturally feasible, but not a PoC that ran. Requires approved installation, authenticated transport, host liveness, stable identity, bounded data and lifecycle handling. More operational scope than a UI fix. |
| Agent tools polled by another AI session | App tools exist but returned unknown activity | Not a suitable production monitor: tool injection is not a standalone API, observations are incomplete, and AI polling would break the no-model-call design. |

No candidate authorizes opening a network listener on all interfaces, publishing a session, extracting credentials, changing account settings or resuming a real runtime.

### AHP field-level feasibility

The separate-session follow-up found GitHub's [engineering description of AHP deployment][E7]. It explicitly describes the Copilot app, cloud sandboxes, a Rust GitHub Agent Host, and experimental Direct Connections to custom AHP hosts. This is stronger evidence than merely finding a generic protocol.

The following describes the published contract at protocol revision `22202f65f893fd4b559e78826c5aed003db85fa7`. It is not a capture of this host, not a compatibility guarantee and not proof that Control Tower can authenticate. Optional fields may be absent.

| Data needed | Published AHP shape | Remaining gap |
|---|---|---|
| Session discovery and identity | `listSessions` returns `items` and optional `nextCursor`; `SessionSummary` has `resource`, `provider`, `title`, `status`, `createdAt`, `modifiedAt`, optional project/working directories/chats/defaultChat/activity | Host discovery/auth and authoritative links to app/runtime/billing IDs. List cursors are opaque and connection-scoped; root snapshot alone is not a session list. [E8a] |
| Current aggregate status | Status bitset: Idle `1`, Error `2`, InProgress `8`, InputNeeded `24`, IsRead `32`, IsArchived `64`; status aggregates chats | InputNeeded includes InProgress, so enum equality is wrong. `lifecycle` creating/ready/failed is not busy/idle. Per-chat missing status is unknown. [E8b] |
| Questions and tool confirmation | `inputNeeded[]` entries identify owning chat and opaque ID. Variants: `chatInput`, `toolConfirmation`, `toolAuthentication`, `toolClientExecution`; request has optional questions and typed options | Need producer's actual choices, identity/resolution and privacy semantics. Authentication is not an ordinary approval. Client execution is not user input. [E8c] |
| Plan approval | Can potentially be represented by generic input/confirmation or provider `_meta` | No dedicated plan type found in reviewed core schemas. Do not identify it by matching English tool/title text. [E8c] |
| Selected and response model | Draft/message `model` describes selection; turn `usage.model` optionally describes model used | No guarantee that Auto/Fusion exposes actual main-response model or every billed call's model. [E8d] |
| Input/output/cache-read tokens | `UsageInfo` optionally exposes `inputTokens`, `outputTokens`, `cacheReadTokens`, `model`, `_meta` on active/completed turns | Must establish cumulative-vs-delta updates and coverage, then reconcile by turn; absent is not zero. [E8d] |
| Dollars/AI credits/coverage, call counts, cache write, per-call/per-model totals | No standard fields for these in the reviewed core `UsageInfo` | Explicit provider extension or separate canonical usage read required. A working AHP subscription alone cannot promise current local cost parity. [E8d] |
| Transcript and current response | Subscribe to session and chat channels. `ChatState.turns`, `activeTurn`, response parts and optional timing; tool state/input/errors may be represented | Retained turns are not guaranteed complete lifetime history. References may require additional reads. Deferred history materialization emits a shared action, so it is not necessarily state-free. [E8e] |
| Live updates/reconnect | `subscribe` returns `snapshot:{resource,state,fromSeq}`; actions have `serverSeq`; `reconnect` yields replay or fresh snapshot | Root catalogue and telemetry notifications are not replayed; re-list and flag missing coverage. `delivery.maxLatencyMs:0` is a request, not a delivery SLA. [E8f] |
| Background work | `ChatState.backgroundWork?` represents shells/subagents continuing after the initiating call. A terminal claim can identify its session/chat, and, for attached work, turn/tool call. Terminal `lifecycle` is running/exited; per-command completion requires command detection | Do not treat a live terminal as proof a command is running, or a missing optional field as proof there is no job. Not observed for this session via the task API. [E10] |
| Enforced observer-only permissions | List/read/subscribe requests exist; `ChatInteractivity:"read-only"` exists | Chat interactivity is not a credential's observer role. P6 found host-side enforcement for service-assigned passive clients, not a documented third-party grant. [E8g] |

**Specification inconsistency to resolve:** the reviewed session-channel prose associates any nonempty `inputNeeded` list with InputNeeded status, but the newer `toolClientExecution` type documentation explicitly says this variant is delegated execution and does not imply InputNeeded. Verify the negotiated schema and producer before mapping it to Needs you; do not silently choose one rule.

The plain AHP session schema is not the ceiling on what GitHub knows. P4 obtained richer provider-specific fields through the task event service, without AHP access. P6's disposable direct-host test is not a successful connection to the real sandbox.

## Required data contract

This is a research-derived minimum, not a settled API design:

- **Typed identities:** account/provider, host, app workspace/session, runtime incarnation and original billing/session IDs, with producer-supplied links and a stable internal board identity. Do not blindly broaden UUID/path acceptance or construct app/task URLs from host identifiers.
- **Capabilities:** explicit declarations for status, pending requests, replay, messages, usage, background work and verified navigation. Unsupported and inaccessible are distinct.
- **Current snapshot plus ordered updates:** observation time, source sequence/cursor, last successful contact and whether the view is complete. A dropped connection yields unknown/stale, not Finished or Failed.
- **Requests:** exact identity, kind, safe display text/choices and resolution. A request missing from a partial response is not answered. Trust decisions, if exposed, must remain decisions in the owning client.
- **Turn/task/process distinction:** turn started, turn ended, task result, runtime availability and background-command state are separate. A completed turn with an attached job still running must not be called fully idle.
- **Models:** selected model/effort separate from actual main-response model. Child/fusion/call records must not overwrite the main-response label merely because they are most recent.
- **Usage:** canonical units, coverage, per-model/per-agent attribution and stable usage identity or versioned cumulative totals. Never add cumulative snapshots repeatedly, infer dollar charges from token/model pricing, or double-count replayed/child calls.
- **History:** cursor/replay, redaction and completeness. Preserve missing/partial history instead of treating it as no messages; retain local read/unread and pin choices independently.
- **Actions:** opening the existing app/PR remains navigation. Remote folder/terminal or model/session control is a separate capability requiring separate approval.

## Proof gates before a full-parity issue is estimated

| Gate | Required demonstration | Status |
|---|---|---|
| G1. Access | Read without controlling the session | **Proven for task metadata** from independent Linux `gh api`. Next: same probe with the dashboard's Windows account; separately discover the event reader with that account. No direct host connection necessary. |
| G2. Identity | Do not merge unrelated cards or misattribute charges | **Proven for these current IDs:** workspace lookup → active session = task's session; cloud usage event → host runtime → same persisted usage ID. Wrong-session test rejected. Next: repeat after runtime replacement and for same-name sessions in a synthetic account. |
| G3. Working and Needs you | Show the right work/attention state | **Question observed live (2026-12-04, 2 s task GET polling):** `idle` → `in_progress` 04:38:40 → `waiting_for_user` 04:38:45 (seen 04:38:47) → answered → `in_progress` 04:38:58. The task GET carries no question text, choices or request ID; the Copilot app's own session tool did. **Permission, plan, stop and failure:** not observed on a cloud task. A non-cloud runtime run ([P7](#p7-permission-plan-stop-and-failure-on-a-non-cloud-runtime)) shows what the reader does with those logs, not what GitHub's task state reports for them. |
| G4. Background commands | Do not report a finished turn as the end of a long command | **Observed live:** the turn ended with an attached `sleep 120` still running and the task GET reported `idle` 04:39:07 → 04:41:04. Its completion notice then appeared as a new short `in_progress` → `idle` cycle (04:41:04 → 04:41:08). The task GET cannot show a running command and would produce two Finished transitions. |
| G5. Model and money | Correct response attribution and totals | **One real priced call cross-checked**, cumulative checkpoint found; offline unpriced case demonstrated. Next: reconcile an entire authorized run including retries, subagents, routed models, missing charges and restart against its host ledger. Do not promise invoice totals. |
| G6. Reconnect | Never double-charge, repeat stale alerts or turn a disconnected session into Finished | Real event cursor advanced; repeated synthetic scans did not double charges. Need interrupted/restarted observer, deliberate missing page, expired access and duplicate events in a disposable test, including reconciliation to an authoritative snapshot. |
| G7. Message history | Search only permitted human/main assistant messages | Real cloud message read; local search over an exact-ID mirror works. Need independent Windows event access and verified retention range, gap reporting, redaction and bounded retrieval; the telemetry feed has no default transcript. |
| G8. Native UI | Match the cloud mark and activity indicator, counts, sounds and navigation | Screenshot and Gabo's animation observation are the visual baseline. Use a disposable Windows profile, actual package and before/during/after comparison. No package or UI change tested on this Linux host. |
| G9. Resource limits | No AI polling or surprise activity/cost | Task GET reads without a model call or attaching to the host. Rate-limit headers observed, no cache validator on the sample. Measure requests/bytes per scan and time to notice transitions on Windows; use pagination, cancellation and backoff. No load or rate-limit-exhaustion tests against a real account. |

## Proposed next decision, not an implementation plan

1. **Task-backed status is feasible now.** For a Windows check, use a synthetic task's verified ID and the existing desktop account; run the P4 probe before/during/after work and compare to the tree. Capture only the state and exact-match result. Do not label other remote machines from that finding.
2. **Rich details have a separate dependency.** From an authorized standalone client, discover the typed event reader on the read-only service. If available, do G3-G7 on disposable data; if absent, status can still work. Do not replace missing events with a guessed cost or inferred answer.
3. Keep an unlinked, stale or inaccessible record distinguishable from a verified idle session. Only consider a host collector as a separate opt-in project for deployments lacking a task route. [Issue 12](https://github.com/gabog/control-tower/issues/12), closed as not planned, listed sessions from other machines as a deferred idea. No feature or issue is authorized by this report.

## Implementation evidence map

Line references describe the baseline commit above.

| Reference | Source and exact responsibility |
|---|---|
| S1 | `watch-sessions/stores.mjs:90-159`, `sessionRows(db)` joins app session/workspace/project relationships and optional metadata; `index.mjs:261-282`, `showable` and `publish` decide which records appear. |
| S2 | `watch-sessions/cards.mjs:47-55`, `place(raw, host)` distinguishes cloud/remote/local; `identity(entry, app, healthy)` at 83-98 preserves remote path safety; `buildCard(...)` at 110-163 sets `current = !client.remote`, suppressing current requests/live/Finished; `decide(...)` at 193-216 returns unknown for remote first. |
| S3 | `board/app.js:111-153`, `isRemote`, `laneOf`, `cardModel` and costs; `sessionType(card)` at 190-197 emits the cloud mark only for `executionLocation === "cloud"`; `costSection` and `facts` at 505-538 define displayed breakdown/fields. |
| S4 | `open-session/actions.mjs:116-170`, `destination`, `infoFor`, `blocker`, `flags`; `perform` at 196-223 rechecks destinations. `copyOf` at 14 ties folder/branch copies to their Open action. |
| S5 | `watch-sessions/index.mjs:43-76`, `livePid`/`diskEntry` use machine-local PID and exact log identity; `updateInbox` at 187-257 gates current remote requests and remote Finished; `publish` at 274-324 applies hide/count rules. |
| S6 | `board/board-model.js:12-16`, `matchesFilters`; `readyPlacement` at 30-47 and `cardPlace` at 54-59 keep PR placement separate. `board/app.js:337-412` derives counts and groups; search uses known card fields. |
| S7 | `watch-sessions/events.mjs:5`, UUID validation; `helperEvent` at 98 and `consume` at 113-298 distinguish main/helper events, lifecycle, model, asks/plans, permission and failure. Request closure relies on explicit event boundaries/IDs. |
| S8 | `open-session/ready-pulls.mjs` lists/checks authored PRs independently; `open-session/pull-updates.mjs` reads linked PR state only when configured; `cards.mjs:169-217` decides author/reviewer obligations without treating remote metadata as current activity. |
| S9 | `watch-sessions/background.mjs` and `watch-sessions/README.md:62-64`: confirmed Windows managed-shell process checks, expiry and retry; no equivalent remote process source. |
| S10 | `launch/alerts.mjs:20-45`, `watchAlerts` subscribes to new history and rejects `card.remote`; `launch/worker.mjs`/`main.mjs` own worker/tray/native delivery. |
| S11 | `watch-sessions/stores.mjs:162-207`, `usageStore(path)` groups canonical `assistant_usage_events` by session/model, rejects non-UUID IDs, converts nano AI units to dollars by division by `1e11`, and reconciles incremental/full reads. |
| S12 | `watch-sessions/index.mjs:491-510`, `searchMessages`, and `message-search.mjs:9-70`, `searchLog`: exact-ID local files, human/main assistant messages only, missing/partial statuses and bounded snippets. |

Additional existing boundaries include `PRODUCT.md` (read-only local data and no inferred live state), `docs/decisions.md:148-149` (Remote record rationale), `docs/ux/cards.md:45` (cloud mark) and `docs/process.md` (research before implementation, synthetic pilots and Impeccable review).

## External references

- **E1:** [Copilot app sessions and cloud/local sandboxes](https://docs.github.com/en/copilot/how-tos/github-copilot-app/agent-sessions#using-cloud-and-local-sandboxes).
- **E2:** [Session-data storage, sync and privacy](https://docs.github.com/en/copilot/concepts/security-governance-and-network-settings/session-data#session-syncing). Account sync is not a live-control or standalone-observer contract.
- **E3:** [SDK usage and billing](https://docs.github.com/en/copilot/how-tos/copilot-sdk/features/usage-and-billing), [pinned documentation](https://github.com/github/docs/blob/c6821311120f69980bf7a6964d116d7bb11eb68d/content/copilot/how-tos/copilot-sdk/features/usage-and-billing.md#L34-L69). `assistant.usage` is ephemeral; `session.usage.getMetrics` and context APIs are experimental. A per-call `cost` multiplier is not a dollar charge.
- **E4:** [SDK cloud sessions](https://docs.github.com/en/copilot/how-tos/copilot-sdk/features/cloud-sessions), [streaming lifecycle](https://docs.github.com/en/copilot/how-tos/copilot-sdk/features/streaming-events#subscribing-before-a-session-starts). Create/resume and subscribing to a session one owns do not prove passive attachment to another client.
- **E5:** [App deep-link identity distinctions](https://github.com/github/docs/blob/c6821311120f69980bf7a6964d116d7bb11eb68d/content/copilot/how-tos/github-copilot-app/open-with-deep-links.md#L99-L104), [GitHub task CLI](https://github.com/github/docs/blob/c6821311120f69980bf7a6964d116d7bb11eb68d/content/copilot/how-tos/use-copilot-agents/cloud-agent/use-cloud-agent-from-cli.md#L34-L40).
- **E6:** [AHP overview](https://github.com/microsoft/agent-host-protocol/blob/22202f65f893fd4b559e78826c5aed003db85fa7/README.md#overview), [discovery](https://github.com/microsoft/agent-host-protocol/blob/22202f65f893fd4b559e78826c5aed003db85fa7/docs/specification/overview.md#L29-L49), [subscriptions](https://github.com/microsoft/agent-host-protocol/blob/22202f65f893fd4b559e78826c5aed003db85fa7/docs/specification/subscriptions.md#L69-L92). A protocol specification is not proof of the actual host's availability or permission model.
- **E7:** [GitHub engineering: shipping AHP in the Copilot app and cloud sandboxes][E7].
- **E8:** Pinned AHP contract: [listing/summary][E8a], [status and aggregation][E8b], [input variants][E8c], [usage][E8d], [chat/history][E8e], [reconnect][E8f], [chat interactivity][E8g].
- **E9:** [GitHub REST API for agent tasks][E9], especially Get a task by repo: permission, exact session IDs, states, optional usage and unit.
- **E10:** AHP [telemetry delivery and replay][E10], [background shell/subagent schema](https://github.com/microsoft/agent-host-protocol/blob/22202f65f893fd4b559e78826c5aed003db85fa7/types/channels-chat/state.ts#L260-L355) and [terminal state](https://github.com/microsoft/agent-host-protocol/blob/22202f65f893fd4b559e78826c5aed003db85fa7/docs/specification/terminal-channel.md).
- **E11:** [Copilot's OpenTelemetry reporting contract][E11], compared with the installed `copilot help monitoring` and `copilot help billing` and P5's actual output.
- **E12:** [GitHub REST best practices][E12], especially conditional requests, `Retry-After` and exhaustion of the primary rate limit.
- **E13:** [GitHub's remote MCP service][E13], its read-only toolsets and deployment-specific tool availability.

No production changes, issue, release, commit, push or runtime-control actions are part of this investigation.

[E7]: https://blog.github.com/engineering/engineering-principles/building-the-agent-host-protocol-for-sessions-that-continue-across-devices/#shipping-five-clients-and-two-hosts
[E8a]: https://github.com/microsoft/agent-host-protocol/blob/22202f65f893fd4b559e78826c5aed003db85fa7/docs/specification/root-channel.md#L34-L61
[E8b]: https://github.com/microsoft/agent-host-protocol/blob/22202f65f893fd4b559e78826c5aed003db85fa7/types/channels-session/state.ts#L45-L68
[E8c]: https://github.com/microsoft/agent-host-protocol/blob/22202f65f893fd4b559e78826c5aed003db85fa7/types/channels-session/state.ts#L300-L386
[E8d]: https://github.com/microsoft/agent-host-protocol/blob/22202f65f893fd4b559e78826c5aed003db85fa7/types/common/state.ts#L421-L437
[E8e]: https://github.com/microsoft/agent-host-protocol/blob/22202f65f893fd4b559e78826c5aed003db85fa7/docs/specification/chat-channel.md#L35-L85
[E8f]: https://github.com/microsoft/agent-host-protocol/blob/22202f65f893fd4b559e78826c5aed003db85fa7/docs/specification/lifecycle.md#L108-L156
[E8g]: https://github.com/microsoft/agent-host-protocol/blob/22202f65f893fd4b559e78826c5aed003db85fa7/types/channels-chat/state.ts#L420-L441
[E9]: https://docs.github.com/en/rest/agent-tasks/agent-tasks#get-a-task-by-repo
[E10]: https://github.com/microsoft/agent-host-protocol/blob/22202f65f893fd4b559e78826c5aed003db85fa7/docs/specification/telemetry-channel.md
[E11]: https://docs.github.com/en/copilot/reference/enterprise-administrators/opentelemetry-reference
[E12]: https://docs.github.com/en/rest/using-the-rest-api/best-practices-for-using-the-rest-api
[E13]: https://github.com/github/github-mcp-server/blob/main/docs/remote-server.md#remote-mcp-toolsets
