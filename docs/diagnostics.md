# Local problem records

Open **Settings > About Control Tower > Troubleshooting on this computer** after a startup error, crash or freeze. The newest recorded problem includes its time in UTC. No record does not mean nothing happened: power loss, a failure before initialization, or an interrupted write can leave no usable entry. A slow Quit or an unclean performance run is not proof of a crash.

**Record problems on this computer** starts on. Turning it off stops new structured records without erasing saved ones or hiding the outcome of a freeze. **Open problem records folder** opens the local logs, not a saved report or a dump folder. If only other errors were recorded, About shows their count and latest time and offers the folder without enabling a report. Local logs can include Control Tower file names and line numbers. Review the report rather than sharing the entire folder.

**Keep crash dumps on this computer** is a separate choice, off by default. A dump is a copy of process memory and can contain private text. It is not a structured record. [Electron's crash reporter](https://www.electronjs.org/docs/latest/api/crash-reporter) cannot be stopped once started, so changes take effect after Quit and reopen. Closing to the notification area is not Quit. While a change is waiting, the switch says **On after restart** or **Off after restart**. The app never uploads dumps or includes them in a report.

## Storage

The main process owns the writer even if the session reader fails. Before recording or cleanup, it checks the physical log and dump destinations separately from the board folder. Startup stops if either overlaps the configured or default Copilot data folder, including through a directory junction. The log and dump folders themselves cannot be links. At a valid location, if saved settings cannot be read, problem and performance recording start on and crash dumps stay off. Cleanup runs regardless of the recording choices. About checks for expired records and changes to the dump warning after each hourly cleanup. If cleanup at startup or after a process exits changes that warning, About updates immediately.

The writer serializes asynchronous writes, with at most 128 entries waiting. The app's logs directory has a dedicated `problems` folder containing `problems-<start time in milliseconds>.jsonl` files. One line holds one JSON object. A file rotates before it would exceed 1 MB (1,000,000 bytes). Keep at most five files in creation order, removing the oldest first. A whole file expires 14 days after the later of its start time and last modification. Reads ignore expired records immediately. Startup and hourly cleanup remove expired entries from files that still contain newer ones.

Board errors and rejected promises stop entering the queue when 64 writes are pending. They can use remaining space in the fourth file but cannot create or use the fifth file or remove a retained file to make room. The writer counts any missing line break when checking whether the record fits. The remaining space is for incidents such as startup failures, exits and freezes. A record dropped because of a limit makes the history incomplete.

The board treats a request as accepted only after the log write succeeds. If the write fails or the record cannot fit, the next occurrence can be recorded again, within the page limit. Main likewise suppresses matching rejections only while a write is pending or after it succeeds.

One unreadable file does not hide usable records from the others. Skip invalid lines without displaying their text. About warns when the history is incomplete and offers Retry if no records could be read. If the latest read fails, the previous observation stays visible but cannot be used for a new report until the records can be checked again. A failed write does not stop monitoring.

The native reporter starts only on a saved opt-in, before the board window is created. It uses `uploadToServer: false`, no server address and the app's separate `problem-dumps` folder under user data. Keep at most five dumps for up to 14 days. Cleanup runs at startup and hourly while running, including after opt-out. Cleanup after a fatal exit can only happen when the app runs again. If capture could not start, About shows that dumps are off despite the saved choice. If old dumps could not be removed, it reports the cleanup failure separately. The packaged Windows helper, when present, is named `Control Tower_wer.dll` to match the executable. Windows' own error reporting is separate.

## Structured record contract

Each record contains only the following fields. Keys with no observed value are left out unless specified. The writer validates each record and the reader checks it again. No arbitrary exception message, stack text, command output, environment variable, user name, machine name, email address, session data, prompt, title, path, URL, repository, branch, pull request or account is stored in these records or copied into the export.

| Field | Meaning |
| --- | --- |
| `schema` | Local format, currently 1. |
| `app` | `version`, `electronVersion`, `platform`, `osVersion`, `architecture`. Versions use a constrained version format; unavailable versions are null. |
| `launch` | A random identifier for this launch, local only. |
| `performance`, `run` | `off`, `unknown` or `recording`, with the existing random performance run identifier when known, otherwise null. Local only. |
| `startupFinished` | Whether the first read and the board page had both completed. Local only. |
| `freezeId` | Random identifier shared only by a freeze and its recovery, even if another freeze starts at the same time. Local only. |
| `kind`, `observedAtUtc` | Event below and its UTC timestamp. Recovery retains the original freeze time. |
| `stage` | `prepare-profile`, `start-session-reader`, `start-server`, `open-window`, `load-board`, `read-sessions` or `running`. |
| `process` | `main`, `reader`, `board`, `graphics` or `helper`. The reader is a thread, not a separate process in the performance totals. |
| `category`, `code` | Recognized error category and system code only. An unknown error type becomes `error`; an unknown code is omitted. |
| `frames` | Up to eight local stack entries with a known app `file` name and positive `line` number. No directory, function, argument or column. Never exported. |
| `reason`, `exitCode` | `abnormal-exit`, `killed`, `crashed`, `oom`, `launch-failed`, `integrity-failure`, `memory-eviction` or `unknown`, and the observed integer exit code if available. |
| `outcome`, `durationMs` | `recovery-not-recorded`, or `recovered` with the measured duration in milliseconds. Missing recovery is never a zero duration. |

| Event | Observation |
| --- | --- |
| `startup-error`, `app-error` | The app's failure path during or after startup. The usual error box and Quit remain. |
| `main-exception` | The exception monitor observes an uncaught main-process exception without replacing Electron's error handler. An observation during startup does not prove startup failed. |
| `main-rejection` | An unhandled promise rejection keeps the failure exit code without forcing a crash. While recording, the console warning gives the category and known code, never the raw rejection text or stack. Log up to 20 distinct rejections per launch, counting each combination of category, code and reduced app frames once. |
| `board-error`, `board-rejection` | Board module load failure, JavaScript error or unhandled rejection. The page suppresses duplicates of pending or accepted requests by kind, category, code and reduced app frames. If a request fails or is refused, a later occurrence can try again. Every attempt counts toward the limit of 20 per page. |
| `process-exit` | Unexpected board, graphics or helper exit reported by Electron. Normal exits and orderly shutdown do not count. |
| `reader-error`, `reader-exit` | A reader failure is recorded once, even when an error is followed by exit. |
| `board-freeze` | Electron reported an unresponsive window. The duration starts at that notification and ends when Electron reports recovery. It excludes any delay before detection. Sleep, shutdown, turning recording off or losing the window ends the pairing without inferring recovery. |

## Reviewed report

**Review troubleshooting report** prepares one local JSON file. An ordinary nonfatal board error or rejection can accompany a problem but does not replace the last crash, startup error or freeze. The preview identifies the recorded build, date, missing coverage and file contents. **Choose save location** opens the native Save dialog. Cancel writes nothing. A failed write keeps the same preview for another attempt. Only a confirmed write reports success. A file you save does not expire with the logs.

- `schema`, `app` and `problemRecords` describe the latest problem and at most 19 other records from the same launch and build, in the period starting five minutes before and ending one minute after that problem. Each exported record contains only the event fields from `kind` through `durationMs` above, excluding `frames`. Local identifiers are never included.
- `incomplete` is true if the reader could not use a file or line or the running writer lost a record. False means no such loss was detected, not that every failure was captured. `omittedProblemRecords` counts only readable nearby records beyond the report limit. A report can be incomplete with zero omitted records.
- `performance.state` is `matched`, `partial`, `off-at-problem`, `no-match` or `unavailable`. Never infer the earlier recording choice from today's switch. Only saved [performance measurements](ux/performance.md) from the same build and exact run can be used. Read at most the existing 10 MiB storage budget. A gap, unsupported measurement, expired run or cleared file is not a measured zero. No new sampling or live-interval flush is requested.
- With measurements, `requestedFromUtc`, `requestedToUtc`, `omittedIntervals` and `intervals` describe up to eight nearest overlapping saved intervals in time order. Each retains its original `fromUtc`, `toUtc`, `windowState`, `samples`, `expectedSamples`, `excludedMs`, `gaps` and `droppedSoFar`. The last is a running count, not a per-interval total.
- `samples` counts resource reads, not valid values for every measure. `mainProcessorSamples` and `boardProcessorSamples` count valid CPU readings for each role. `mainQueueDelaySamples` and `readerQueueDelaySamples` count recorded queue delays. A missing count is unknown. The collector does not keep a separate sample count for private memory.
- `unsupported`, `mainUnsupported` and `boardUnsupported` list unavailable measures for the interval or the indicated process role, when reported: `processor`, `privateMemory`, `residentMemory`, `heap`, `longTasks` or `loopDelay`. A reported limitation, a missing process or peak, or a short sample count makes coverage `partial`, even if all six minutes are present. A long task is an event, not an expected reading on each sample.
- Available measures are `mainProcessorPeakPercentOfOneCore`, `boardProcessorPeakPercentOfOneCore`, `mainPrivateMemoryPeakKiB`, `boardPrivateMemoryPeakKiB`, `mainQueueDelayMaxMs`, `readerQueueDelayMaxMs`, `boardLongTaskCount` and `boardLongTaskMaxMs`. Processor peaks refer to one logical processor, memory to private committed kibibytes and times to milliseconds. Peaks are not simultaneous process totals.

Review reads the records again. An incomplete read that loses the known problem, returns an older problem or drops a known recovery produces no preview. About keeps the details and offers Retry. An incomplete read that retains the observation or finds a newer problem can still produce a report with the missing-history warning.

The worker holds the reviewed bytes, not a renderer-provided destination or report body. A different preview, dismissal, successful save or clearing measurements invalidates that snapshot. The native main process owns the destination. The regular Performance export, its recording preference and its clear action remain independent of the local problem records.
