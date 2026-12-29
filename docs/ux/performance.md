# Local performance measurements

**Status:** Built on 3 December 2026. The collector is `launch/performance.mjs` and the About view model is `board/performance-view.js`. Scope requested on 30 November 2026; Gabo approved the defaults, budget and interaction contract below on 2 December 2026.

**Reason:** Learn how much processor time, memory and disk activity Control Tower uses during ordinary work, and which part causes a delay. Use the evidence to choose improvements in later releases, not to assume that TypeScript, Rust or another desktop framework will help.

**Plan:** [Readable specification](../releases/0.1.6.html#performance) and [implementation handoff, item 10](../releases/0.1.6.md#10-new-feature-record-how-much-processor-memory-and-time-control-tower-uses).

## Scope and limits

Measure Control Tower, not Copilot's own resource use, user productivity, model usage or session content. No remote collector, analytics account, new sign-in, automatic upload, continuous profiler, heap dump, screenshot or transcript capture. Existing GitHub reads remain unchanged; measurement adds no network requests beyond the app's private loopback connection.

The current app has last-scan times and startup drawing marks, plus a separate manual benchmark. Those are not a persistent performance history. Historical runs are not a measurement of the current package. This item adds measurement and a baseline report, not a rewrite, new performance guarantee or a promise to fix every older performance issue.

## Recording and storage

- **Default:** Record performance on this computer is on for a new or previously unconfigured profile. Preserve a saved off choice across launches and upgrades. Show the setting and explanation in About; do not interrupt startup with a dialog.
- **Collection:** take one resource sample every 5 seconds in the main process, including when minimized or closed to the notification area. Record actual elapsed time, not an assumed timer interval. Count and time operations where they already happen; do not reread sessions or run extra GitHub checks for measurements.
- **Aggregation:** retain counts, totals, duration distributions and sampled resource values as 60-second summaries. Keep startup and failure summaries separately, within the same storage limit. Use bounded distributions with documented bucket limits; label derived percentiles approximate and never average percentiles across windows.
- **Storage:** write asynchronously under Electron's user-data directory in `performance\`, outside Copilot records. Keep at most 7 days and 10 MiB combined, whichever removes older data first. One MiB is 1,048,576 bytes. Include temporary and rotated files in that cap. Keep at most 1 MiB of pending measurement data in memory; count dropped records and report gaps rather than blocking the board.
- **Lifecycle:** rotate and prune only measurement files. Serialize writes; reject malformed records without exposing their text; recover valid complete records after interruption. Suspend/resume, process restarts and missing samples end an interval rather than creating a false spike. Flush on normal Quit within the existing shutdown allowance; never leave a measurement process or extend shutdown indefinitely.
- **Off:** stop resource timers, performance observers and measurement writes; take the original application path without telemetry counters or wrappers. Saving the off preference is allowed. Existing records remain until cleared or expired; on next launch prune expired measurement files without resuming collection. This bounded housekeeping is not sampling. Re-enabling starts a new measurement run.
- **Failures:** a failed collector or disk write must not stop session monitoring. Show Measurements incomplete in About with a safe category, last successful write and missing/dropped counts. Do not retry in a tight loop or write to another location silently.

## Measurements and their definitions

### Processor and memory

The first tile says **Control Tower CPU use** and **Relative to one logical processor, not the whole computer**. It covers the Control Tower processes measured by Electron, not Copilot or other applications. A value of 100% represents one fully busy logical processor. Several can work at once, so values above 100% are valid. The tile adds the average for each process over its own valid samples. It is not a total number of CPU seconds: processes may have been measured for different lengths of time.

Use Electron's `app.getAppMetrics()` from one sampler only. Identify a process internally by process ID and creation time, because operating systems reuse IDs. Store and export a role and run-local ordinal, not the operating-system ID or arbitrary process name.

- Report main, board renderer, graphics and helper processes separately. The session worker is a thread inside the main process, not another process to add to totals.
- Prefer differences in cumulative CPU seconds divided by monotonic elapsed seconds, times 100. This is a percentage of one logical processor and can exceed 100. Also record the number of logical processors. If the packaged Electron API lacks that counter, verify and document the conversion of its interval percentage against the independent Windows job measurement; do not guess the units.
- The first CPU read establishes a baseline, not a measured zero. A new process, reset counter, exited process or missing interval is explicit. Short-lived external commands such as `gh` may be outside Electron's process list: record their duration and outcome, mark their CPU/memory unmeasured, and never label the Electron total a complete process-tree total.
- Show per-process resident memory, meaning memory currently in physical RAM. Summed resident memory can count shared pages more than once, so label it as such. On Windows also show private committed memory, meaning memory reserved only for those processes; it is not necessarily all in physical RAM. Do not call either total the app's unique RAM use.
- Record sampled peak and trend with the observation window. Do not add process lifetime peaks as if they occurred together. Unsupported memory fields are Not available, never zero.
- For JavaScript memory, record used heap and heap limit where the runtime exposes them; keep worker and renderer heaps separate and do not add them to process memory. Measure repeated-work growth without forcing garbage collection.

Electron API references: [process metrics](https://www.electronjs.org/docs/latest/api/structures/process-metric), [CPU usage](https://www.electronjs.org/docs/latest/api/structures/cpu-usage), [memory information](https://www.electronjs.org/docs/latest/api/structures/memory-info). Check the installed Electron version's available fields during implementation; current website documentation is not proof of package support.

### Startup and responsiveness

- Time from application entry to native window ready, worker ready, first loading board and first usable board. Record first launch after installation separately from later launches. The app cannot measure OS launch time before its own entry; the external benchmark supplies that boundary.
- Record main and worker event-loop delay (time their queued JavaScript work waited) and event-loop utilization (the fraction of an interval spent executing rather than idle). Do not add these to CPU usage; they answer a different question.
- Record foreground renderer long tasks over 50 milliseconds where supported, with count and duration only. Frame intervals come only from existing drawing or a bounded active-scroll observation; never run a permanent animation loop just to sample an idle screen. End the observation after 1 second without scrolling.
- Time board-update JavaScript separately from next-frame acknowledgment. A frame callback is an approximation, not proof pixels reached the display. Record how many cards were created, reused, updated and removed; record notification and rendered-element counts without walking the whole document for each sample.
- Time input to visible acknowledgment for search, filters, Details, Notifications and opening a destination. Record completion separately, including search cancellation and action failure. An OS handoff does not prove that Copilot opened the intended session.
- Record change detection to board publication, receipt and next-frame acknowledgment using a temporary update sequence, not a session ID. Measure each process with its own monotonic clock and a bounded acknowledgment round trip across processes; never subtract unrelated `performance.now()` origins. Detection is not the time the source was written: only a controlled fixture can measure write-to-display latency.

### Reading and delivery

- Separate startup, watched-file change, periodic reconciliation, full reread and manual-check scans. Record queue wait, scan duration, folders inspected, sessions considered/changed and errors.
- Count file read operations, actual bytes returned and parsed event records at the existing read sites; distinguish reused cached data and metadata checks. Counts of folders or file sizes are not bytes read. Record read and parse time separately, including partial reads. These are application reads, not physical disk I/O, because the operating system may cache them.
- Separate desktop and usage database reads, with open/query/close duration, rows returned, cache hits/misses and safe failure categories. SQL text, row contents and database paths are excluded. Do not reopen a database solely to measure it.
- Record card-building time, preference/history save duration and bytes written, active file-watch count, scan queue depth, oldest queued work age and combined/dropped update counts.
- Record server preparation/serialization duration, board payload bytes, connected stream count, delivery backpressure and reconnect counts. Backpressure means the window is not accepting updates as quickly as they are produced. No full payload is logged.
- Time existing GitHub host discovery and pull-request batches, including counts, queue wait, success/failure/timeout and cache reuse. Use source kind and run-local host ordinal rather than hostname. No command arguments, output, account, repository, URL or pull-request identifiers enter these records.
- Time title search separately from message search, with histories scanned, bytes read, result count and complete/partial/cancelled/error outcomes. Do not collect query text or matching excerpts.

### Reliability, workload and context

Count reader errors, reconnects, native launch failures, renderer exits, worker failures and dropped measurement records using fixed categories. Record clean Quit versus an unclean prior exit, without inventing a crash reason. If a failure prevents measurement, label the interval missing rather than healthy.

Every summary includes schema version, app/build identity, Electron/Node versions, OS version and architecture, logical processor count, total physical memory, window size, theme, effective motion choice and measurement settings. Record display scale and local/remote display context only when reliably known; otherwise Unknown. Keep display hardware identifiers and machine/user names out.

Separate startup from steady state and visible-focused, visible-unfocused, minimized and closed-to-notification-area intervals. Split a summary on state change. Exclude sleep and collection gaps from active-duration denominators and show the excluded duration. Do not confuse closing to the tray with Quit.

Record aggregate workload counts: known sessions, scanned sessions, displayed/filtered cards, retained notifications, watched files, existing GitHub batches and bytes read. Label fixture versus ordinary-use data. Report resource cost while work occurs and while idle separately. Do not store per-session timelines or exact click histories.

## About and report behavior

Use **Settings > About Control Tower > Performance on this computer**, without adding a title-bar indicator or changing Live's meaning. The [Settings page](settings.md) keeps the heading and Close in place. Performance follows Troubleshooting, Copilot app records and Board updates. Review and Clear each replace the detail pane until the person confirms or cancels. Return focus to the button that opened that step.

The overview shows processor use, memory, slowest measured reader/render/search work, last measurement time, observation window and coverage. Default to the last 5 minutes of the current window state, showing the actual shorter duration when necessary. Label older data with its version and date; never combine app versions or window states into one headline.

Start with a short readable summary, then expandable Process details and Reading and drawing. Explain units beside the values. Show median, approximate 95th percentile (the time within which about 95 of 100 operations finish), maximum, count and failures for durations. With fewer than 20 completed observations, show individual range/count and Not enough samples instead of a percentile.

Use these states and actions:

- **Waiting for measurements:** no valid interval yet. No zero values or green success. First CPU sample is still a baseline.
- **Recording on this computer:** current measurements and received/expected sample coverage, with state transitions and excluded time accounted for.
- **Recording off:** say that no new measurements are being collected. Any retained summary is dated and labelled historical.
- **Measurements incomplete:** identify the failed component or safe storage category and show what is missing. Keep available results; no ready/fast verdict.
- **Measurement not supported:** identify the unavailable metric and platform, without blocking supported measurements.
- **Record performance on this computer:** persistent switch, with text: "Keeps timing and resource measurements on this computer. No session text is recorded. Nothing is uploaded."
- **Export performance report:** include all retained intervals for the current build, with runs and window states kept separate, not just About's last 5 minutes. First show the exact allowed fields, time range, version, coverage and local summary to be saved. Confirming opens the native Save dialog and saves one versioned JSON report. Cancelling writes nothing. Sharing remains a separate user action. A write failure stays visible and reports no success.
- **Clear saved measurements:** confirm deletion of performance records only. Only the final Clear measurements button uses the failure colour, with system button colours in high contrast. Cancel and Escape return to the opening button. Suspend the writer, clear queued and saved measurements and current aggregates, and start a fresh measurement window if recording is on. Keep preferences and all Copilot records unchanged. Failed deletion is explicit, never a false cleared state.
- **Pressed buttons:** Clear measurements and Choose save location keep their label colours while the mouse button or Space is held. In high contrast both use system button colours.

**Troubleshooting is a separate report.** It reads only [nearby saved intervals](../diagnostics.md#reviewed-report) for the problem's build and recording run. It keeps valid CPU and queue-delay counts and unsupported measures separate from the total number of resource reads. It never ends the current interval, changes a recording choice, starts a second collector or adds problem records to the Performance export.

Turning recording off ends the association with that run before its last write finishes. Turning recording back on or clearing measurements while recording creates a different run. A problem recorded after the reset belongs to the new run even while the state file is being written or if deleting old files failed. The earlier problem must never pick up that new run's samples. Clearing measurements discards the troubleshooting preview but keeps problem logs, dumps and files saved by the user. Opening either Performance action does not interrupt a pending problem read.

Keep controls usable by keyboard in narrow and short windows. Do not announce every changing sample through a screen reader. Update only the visible Performance section, no faster than the resource cadence; telemetry must not publish the whole board, reset focus/scroll or wake a hidden renderer to draw itself.

## Privacy and record contract

Use a small versioned allowlist of numbers, booleans, fixed categories and approved version strings. Allow one random measurement-run ID which is regenerated for a new run, not a stable person/machine ID. Unknown fields, unexpected strings, excessive array sizes and non-finite/out-of-range values are rejected and counted. The server validates renderer reports with its existing origin, private-prefix, content-type and request-size checks; no renderer-supplied path is accepted.

Exclude session titles, IDs and messages, prompts, completions, search text, file paths, URLs, hostnames, usernames, repositories, branch names, credentials, command lines, raw error messages and stacks from both stored and exported performance data. Do not hash those values as a substitute for excluding them. Allow aggregate counts and run-local roles only. Existing About diagnostics are not automatically included in the export.

The saved report contains: record schema and measurement settings; build/platform and workload context; exact observation start/end and excluded intervals; sampled resource series; operation counts/totals/distributions; safe error counts; coverage and dropped-record counts. Include definitions and units so future code can compare the same measures. Export is a snapshot and never silently changes after sharing. User-saved exports are outside automatic retention and the confirmation says so.

## Implementation mapping

Keep the existing folder layout. Add one bounded local collector/writer, `launch/performance.mjs`, rather than a new service or general analytics framework. The worker owns aggregation and storage; main and renderer send validated, bounded summaries. Read the recording preference before starting collectors. Main-process failure reporting must work when the worker is unavailable, using a bounded pending notice and the next-start unclean-exit record, not another unlimited writer.

- `launch/main.mjs`: resource sampler, native lifecycle, validated export/clear actions and Save dialog.
- `launch/worker.mjs`: collector ownership, main/worker timing and bounded aggregation.
- `launch/server.mjs`: existing delivery timing and a separate validated measurement/report path, never a measurement-to-board feedback loop.
- `watch-sessions/index.mjs`: scan/queue, card construction, persistence and aggregate workload counters.
- `watch-sessions/events.mjs`, `watch-sessions/stores.mjs`, `watch-sessions/message-search.mjs`: actual reads, parse/query duration and search outcomes.
- `watch-sessions/preferences.mjs`: persisted recording choice, validated through the existing preference path; date the new flag when implemented. Off bypasses collection as described above.
- `open-session/ready-pulls.mjs`: existing host-discovery and batch timing/outcomes, without new queries.
- `board/app.js`, `board/view.html`: About content, startup/update/interaction timings and bounded renderer observations. `board/settings.js` and `board/settings.css` provide navigation and report review.
- `launch/troubleshooting.mjs`: reads saved measurements and selects permitted numbers for the problem report. The run identifier stays internal to this match.
- `launch/package-files.mjs`: include the new runtime collector explicitly and continue excluding measurement data, tests and reports.

`board/performance-view.js` turns a summary into the About copy, so the "Not available" and historical rules are tested without a window.

## Acceptance and future decisions

1. Reconcile CPU measurements with an independent Windows process-tree/job measurement on the same interval; disclose external-command and exited-process gaps. Compare memory fields with the same OS counter, not a differently named Task Manager column. Test unavailable fields without a Windows-only assumption.
2. With known fixtures, prove counts for scans, bytes, cache hits/misses, rows, dropped updates and failures match work actually done. Inject read, write, parse, query, queue, render and search delays; show the correct timing changes, including cancelled work. Account for all operations as complete, failed, cancelled or still pending.
3. Use a disposable profile for automated benchmarks, never a real profile or live session. Normal authorized use may record content-free measurements in place; do not replay, resume or alter that work for a benchmark. Extend the existing synthetic Windows pilot only when implementation starts.
4. Compare the same package with collection on and off, and a blank Electron window, on the same machine and deterministic workload. Run three paired trials per idle/window state, each with a 60-second warmup followed by five measured minutes, plus controlled startup, scroll/search, update-burst and repeated-work cases. Keep fixtures, display/power conditions and settings identical, vary run order and retain raw aggregate samples outside the package. Mark Remote Desktop and untested Mac results explicitly. Build the first report from 0.1.6, never from historical snippets.
5. Approved collector budget: no more than 1 additional percentage point of one logical processor on average while idle and 5 MiB additional sampled private memory on Windows versus off, in each paired trial. These limits are choices to verify, not observed results. Show foreground delays with collection on/off too; no new repeatable pause over 50 milliseconds. If exceeded, reduce collection cost before release rather than hiding samples or changing the budget without review.
6. Check a sustained bounded-storage run, process churn, a forced interruption/restart, sleep/resume, disk full/unwritable files, malformed records, opt-out/re-enable, clear/export cancellation and failed export. Prove retention, the 10-MiB disk and 1-MiB pending limits, and cleanup on Quit. Verify recording off preserves existing application behavior.
7. Seed sensitive test strings at every input and prove none reaches persisted records or reports. Verify no remote telemetry requests or sign-in occur, and no data/report is packaged.
8. Inspect the packaged About screen and exported report, across all themes, narrow/short windows, keyboard and reduced motion. Prove the existing board does not redraw merely because a sample arrives. Follow the [review process](review-process.md).
9. Produce a baseline report identifying the measured build, settings, workloads, coverage and limits. Rank actual costs and suggest the next change with evidence: main/worker reads, repeated queries, rendering work, memory growth or Electron's baseline. If evidence cannot distinguish them, say so. No Rust/framework change is justified solely by a high total.

Earlier processor, scroll, click and freshness targets remain comparison references, not measured promises or a restored colleague pilot. Keep the report's baseline fixed after it is shared; future versions use the same definitions and workload, or explicitly explain why the comparison is not equivalent.

## Review record

**28 December 2026, proposed CPU wording.** Gabo approved naming Control Tower and stating the scale below the percentage. The design review scored the sample 31/40. The explanation wrapped without clipping, including at the two-pane boundary. The review asked for the earlier wording to be replaced in the current guides and checks. The detector found only the three existing [pinned status borders](pinned.md#review-record).

**28 December 2026, finished CPU wording.** The independent design review scored the tile 32/40. It matched the approved wording and line breaks, including the last word on its own line at 656 px. The detector reported only the same pinned status borders. The source recheck covered 1280, 656, 650 and 450 px in all three themes. The text stayed inside the tile. After clearing, the tile said Not available instead of zero. The [Windows app comparison](settings.md#review-record) also checked the label and explanation with measured values at 1280 and 450 px in each theme. The measurement and calculation are unchanged.

**28 December 2026.** See [Settings and About](settings.md#review-record) for the full-page review and confirmation steps.

**21 December 2026, finished pressed buttons.** Gabo approved correcting both confirmation labels. [Reviewer A](cards.md#review-record) found no new problem and Reviewer B flagged only the approved shortcut borders. In the Windows app across three themes and both sizes, computed contrast at rest, on hover, with Space held and with the mouse button down was at least 6.51:1 for Clear measurements and 5:1 for Choose save location. Both used system button text at 21:1 in emulated forced colours.

**21 December 2026, finished.** Neither reviewer found a new problem with the approved processor wording or Clear button in the [finished board review](cards.md#review-record). Clear keeps the failure colour and Save stays blue.

Rechecked at 981 by 760 and 450 by 420. The processor explanation appeared in all three themes. The Clear button's text and background measured 6.51:1 in Light and Cool Breeze and 7.19:1 in Dark. Both light and dark forced-colour settings emulated in the Windows app measured 21:1. These are the button's computed colours, not measurements of a physical display.

On 21 December Gabo accepted the app's one decimal place (112.0% rather than 112% in the example) and the keyboard outline on Cancel.

**18 December 2026, proposed.** [Processor wording and Clear measurements](assets/item-10-performance-about.html). The [combined review record](assets/board-display-review.html#review) covers both critiques, text contrast, dialog focus and the recheck.
