# Local problem records

Open **Settings > About Control Tower > Troubleshooting on this computer** after a startup error, crash or freeze. The newest recorded problem includes its time in UTC. No record does not mean nothing happened: power loss, a failure before initialization, or an interrupted write can leave no usable entry. A slow Quit or an unclean performance run is not proof of a crash.

**Record problems on this computer** starts on. Turning it off stops new structured records without erasing saved ones. **Open problem records folder** opens the local logs, not a saved report or a dump folder. Local logs can include Control Tower file names and line numbers. Review the report rather than sharing the entire folder.

**Keep crash dumps on this computer** is a separate choice, off by default. A dump is a copy of process memory and can contain private text. It is not a structured record. [Electron's crash reporter](https://www.electronjs.org/docs/latest/api/crash-reporter) cannot be stopped once started, so changes take effect after Quit and reopen. Closing to the notification area is not Quit. While a change is waiting, the switch says **On after restart** or **Off after restart**. The app never uploads dumps or includes them in a report.

## Storage

The main process owns the writer even if the session reader fails. It serializes asynchronous writes, with at most 128 entries waiting. The app's logs directory has a dedicated `problems` folder containing `problems-<start time in milliseconds>.jsonl` files. One line holds one JSON object. A file rotates before it would exceed 1 MB (1,000,000 bytes). Keep at most five files and 14 days, removing the oldest first. Reject malformed lines and report missing data rather than displaying the line. A failed write does not stop monitoring.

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
| `main-exception` | The exception monitor observes an uncaught main-process exception without replacing Electron's error handler. |
| `main-rejection` | An unhandled promise rejection sets the existing failure exit code without forcing a crash. |
| `board-error`, `board-rejection` | Board JavaScript error or unhandled rejection. Only reduced fields are sent to the private server. |
| `process-exit` | Unexpected board, graphics or helper exit reported by Electron. Normal exits and orderly shutdown do not count. |
| `reader-error`, `reader-exit` | A reader failure is recorded once, even when an error is followed by exit. |
| `board-freeze` | Electron reported an unresponsive window. The duration starts at that notification and ends when Electron reports recovery. It excludes any delay before detection. Sleep, shutdown, turning recording off or losing the window ends the pairing without inferring recovery. |

## Reviewed report

**Review troubleshooting report** prepares one local JSON file. An ordinary nonfatal board error or rejection can accompany a problem but does not replace the last crash, startup error or freeze. The preview identifies the recorded build, date, missing coverage and file contents. **Choose save location** opens the native Save dialog. Cancel writes nothing. A failed write keeps the same preview for another attempt. Only a confirmed write reports success. A file you save does not expire with the logs.

- `schema`, `app`, `problemRecords` and `omittedProblemRecords` describe the latest problem and at most 19 other records from the same launch and build, in the period starting five minutes before and ending one minute after that problem. Each exported record contains only the event fields from `kind` through `durationMs` above, excluding `frames`. Local identifiers are never included.
- `performance.state` is `matched`, `partial`, `off-at-problem`, `no-match` or `unavailable`. Never infer the earlier recording choice from today's switch. Only saved [performance measurements](ux/performance.md) from the same build and exact run can be used. Read at most the existing 10 MiB storage budget. A gap, unsupported measurement, expired run or cleared file is not a measured zero. No new sampling or live-interval flush is requested.
- When matched, `requestedFromUtc`, `requestedToUtc`, `omittedIntervals` and `intervals` describe up to eight nearest overlapping saved intervals in time order. Each retains its original `fromUtc`, `toUtc`, `windowState`, `samples`, `expectedSamples`, `excludedMs`, `gaps` and `droppedSoFar`. The last is a running count, not a per-interval total.
- Available measures are `mainProcessorPeakPercentOfOneCore`, `boardProcessorPeakPercentOfOneCore`, `mainPrivateMemoryPeakKiB`, `boardPrivateMemoryPeakKiB`, `mainQueueDelayMaxMs`, `readerQueueDelayMaxMs`, `boardLongTaskCount` and `boardLongTaskMaxMs`. Processor peaks refer to one logical processor, memory to private committed kibibytes and times to milliseconds. Peaks are not simultaneous process totals.

The worker holds the reviewed bytes, not a renderer-provided destination or report body. A different preview, dismissal, successful save or clearing measurements invalidates that snapshot. The native main process owns the destination. The regular Performance export, its recording preference and its clear action remain independent of the local problem records.
