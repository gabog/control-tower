# Settings and About

**Status:** Built. **Decided:** 28 December 2026.

[Approved interactive sample](assets/control-tower-settings.html) | [Board design](../../DESIGN.md#settings-and-about) | [Local records](../diagnostics.md)

## Layout

Gabo found the old floating dialog too tall and narrow. He chose the way Teams gives a section the full width when two panes no longer fit. Control Tower keeps its own title bar, actions, icons, themes and controls. The board is hidden, not dimmed behind a panel. No second window opens.

```mermaid
flowchart LR
    gear["Settings gear: close drawers and remember the reading card"] -->|656 px or wider| split["Categories beside section"]
    gear -->|Below 656 px| list["Categories only"]
    list -->|Choose| detail["Full-width section"]
    detail -->|Back| selected["List with selection focused"]
    split -->|Narrow with focus in section| detail
    split -->|Choose About| about["About Control Tower"]
    about -->|Review verified| review["Report in detail pane"]
    about -->|Review loses details| retry["Keep known problem and offer Retry"]
    review -->|Cancel or Back| origin["About with Review focused"]
    classDef nav fill:#e4f2fb,color:#19384e,stroke:#5a829c;
    classDef section fill:#edeafa,color:#332e49,stroke:#877ca1;
    classDef focus fill:#e1f3eb,color:#173a2d,stroke:#54866e;
    class gear,list,split nav;
    class detail,about,review section;
    class selected,origin,retry focus;
```

- Settings fills the window below the 48 px title bar, down to the 450 by 420 minimum. Do not resize the window to fit each section.
- At 656 px and wider, the left pane uses 29% of the window width, between 280 and 420 px. Keep **Find in Settings** above the categories and **About Control Tower** at the bottom. The active category has a check and a contrasting background. The section heading and Close stay still while the contents scroll.
- Below 656 px, opening Settings shows the category list. Show **Selected** next to the check. Choosing a category replaces the list with its contents. The arrow beside the heading goes back to the selected category. A report goes back to About first. Resizing an open section or report preserves it.
- Use outlined groups and pair switches with **On** or **Off**. Keep the setting name and explanation together. Let long controls wrap below their labels rather than narrowing the label to a few letters. Only the current section is available to the keyboard.

## Search and keyboard

The top bar keeps the board query but its search box is inactive while Settings is open. Ctrl+F (Command+F on Mac) focuses **Find in Settings**. Filter the six categories by their titles, setting names and descriptions. **CPU** finds About before the first measurement loads. Enter opens the first matching category and focuses the matching setting or group. Explain when no setting matches. Clearing the search shows all categories.

When a search is active and the window narrows, keep the results if the person is searching. If focus is inside a section, keep that control visible and clear the search as its pane hides. Never move focus to a filtered-out category.

Escape clears a Settings query, then cancels an open review, otherwise closes Settings. A preset saves when selected. Inside a custom time field, Escape cancels that edit first and returns to the dropdown. Arrow keys change the proposed value; Enter or leaving the field saves a valid edit. Leaving an untouched field does not replace **Never** or **Until tomorrow**. Typing the suggested number counts as an edit even if the final number is unchanged.

Opening Settings by keyboard or pointer closes Notifications and Details. The gear keeps the accessible name **Settings**. Its pressed state tells whether the page is open. Close and the gear return to the board, with focus on the gear. Preserve the board's search, filters and [reading position](motion.md), including when updates move other cards. Preserve the last visible heights of ready and pinned cards while pull requests are checked behind Settings. Ctrl+K opens **Go to a session** on the board.

## Sections

| Category | Contents |
| --- | --- |
| Appearance | [Light, Dark and Cool Breeze](themes.md) with a miniature board in each theme's own colors. |
| Alerts and sounds | Needs you and Finished alerts, [sounds and Play results](cards.md#sound-previews), and read notification history. |
| Session timing | Finished, archive suggestions, Snooze and [advanced check intervals](session-transitions.md#session-timing-settings). |
| Sessions | Copilot app and Copilot CLI switches and inactive command-line session visibility. If app records are unavailable, explain why sessions stay visible regardless of the switches. Otherwise warn when both sources are off. |
| Window and motion | Start at sign-in and Quit on close on Windows, Animate card moves and [Visual effects](motion.md). |
| About Control Tower | Running version, [Windows app updates](#app-updates), troubleshooting, Copilot app record availability, Board updates and [Performance on this computer](performance.md). |

## App updates

[About update examples](assets/control-tower-update-settings.html) | [Setup version example](assets/control-tower-setup-version.html)

Put **Check for updates** beside the running version on Windows. Set the version and action below the heading when the content pane is narrow. Back, Close and the category divider stay in place. Find in Settings for **Check for updates** focuses the button. Updates are different from **Board updates**, which describes reading sessions and pull requests.

Show checking, the last successful up-to-date check, an available version with its preview status and link to release notes, download and verification progress, and a failure with a way to retry. Keep results and errors in About. Background checks do not download, restart, announce updates outside Settings, or move focus. If a quiet check would remove the action with keyboard focus, keep it visible and disabled until focus leaves or the action is available again.

**Download and install** explains that Setup may close and reopen Control Tower and keeps its settings. Setup's own progress line names the version being installed. If the temporary installer cannot be saved, say that nothing was installed and suggest checking free space and whether Control Tower can write to the folder where it keeps its settings. A portable copy offers **Download ZIP** and saves the completed ZIP to Downloads without opening a picker or replacing an existing ZIP. If a ZIP cannot be saved, say that nothing was saved and explain that Downloads must exist on this computer, not be a link to another folder, have free space, and allow files to be saved. Both errors offer a retry. Name the completed ZIP and say to use **Quit** from the notification area before opening the extracted copy.

Cancel, leave About, or close the window to stop a download before handing it to Windows Setup or starting the final ZIP save. Show **Opening Control Tower Setup...** or **Saving the ZIP...** without Cancel during that final step. If Release notes had keyboard focus when it disappears, move focus to the handoff status. A disabled action keeps the unavailable look on hover and in Windows High Contrast. After Setup takes over or the ZIP is saved, remove the download button until the next check. Failed and canceled staging files are cleaned up, and the app removes its copy of Setup when Setup exits.

## Troubleshooting

Start with the most recent recorded startup error, crash or freeze, its time in UTC and what was observed. Update the open section when a problem or recovery arrives. A main-process exception during startup is a **Control Tower error**, not proof the app failed to start. A recorded recovery includes a duration. Without it, show **Recovery not recorded. Duration unknown.** A slow Quit or missing measurement is not proof of a freeze.

Distinguish an empty history, recording off, and an unreadable log with Retry. Keep readable records and warn about missing ones. A partial read must not replace a known problem with an older one or erase a recorded recovery. Keep the last known details and offer **Retry** before enabling Review again. Report a failed retry. A newer observation can replace the old one, and a successful read after expiry removes it. Announce changed problem details without moving focus away from an available control. An older problem keeps its details and remains reviewable when recording is off. If only other errors were saved, show how many and when, with **Open problem records folder** available and Review disabled.

The same rule applies to the separate read when someone selects Review. In the sample, choose **Review loses recovery details** and press Review. Stay on About and show **The report was not opened.** Move keyboard focus from the disabled Review button to Retry. After a successful retry, return focus to Review without opening the report. The dump cleanup warning below its switch updates independently.

**Record problems on this computer** starts on. **Keep crash dumps on this computer** starts off and explains that dumps can contain private text. When the saved and running choices differ, show what is active until Quit and reopen. Neither switch changes performance recording.

The separate [Performance section](performance.md#processor-and-memory) names **Control Tower CPU use** and explains the scale under the value. This is Control Tower's own use relative to one logical processor, not a percentage of the whole computer.

**Review troubleshooting report** replaces the section, not the whole window. Start with the recorded problem, any missing records, measurement coverage and privacy exclusions. Offer **Show exact file contents** before the event list. State whether measurements are missing, incomplete, unavailable or were off at the time. Only use [saved intervals from that run](../diagnostics.md#reviewed-report). Keep Cancel and **Choose save location** reachable at minimum size. New records, a cancelled Save or a failed write do not change the file under review. After a successful save, show confirmation in About and return focus to Review. Nothing is uploaded.

## Review record

**Windows app updates, proposed.** Two independent reviewers checked the About examples. The first review scored 28/40 and found unclear retries, missing portable Quit instructions, possible repeat installs and a narrow heading alignment problem. The detector found only the existing pinned status borders. The revised sample keeps the recorded problem visible, shows the preview and last check, and clarifies cancellation, retries and the result of saving or opening Setup. Windowless Edge exercised the installed and portable states in Light, Dark and Cool Breeze at three widths. Gabo then asked for the Setup progress line to include the package version and approved building it with the About design.

**Setup progress, proposed.** The independent review scored 19/20 across the five applicable checks and found that the mockup used bold text when the existing progress line did not. The detector found nothing. The sample uses the existing text weight and Windows colors, regardless of the app's theme.

**Windows app updates, finished screen.** The independent design review scored 33/40. The detector found only the existing pinned status borders and nothing in Setup. The first status error now leaves a way to retry, and the sample shows the separate messages for a GitHub limit and for Windows refusing to mark the download. Opening a troubleshooting report leaves About and stops a download, as does choosing another category. The download message tells users to keep About open.

**31 December 2026, app update review fixes.** The proposed critique found that the mockup kept keyboard focus only on Download during a quiet check. The sample and app keep Download, Check again or Release notes visible and disabled while focused. The finished critique found that Cancel still showed after handing Setup to Windows. Both the Setup handoff and final ZIP save show their own status without Cancel. The proposed and finished detector scans found only the existing pinned borders. The packaged Settings comparison covered these four states in Light, Dark and Cool Breeze at 1280, 656 and 450 px. Native dialogs and Setup were not part of this comparison.

**31 December 2026, automatic Downloads proposal.** Gabo removed the portable folder picker and asked for cleanup on failure or after installation. The independent mockup review scored 29/32 and recommended clearer save failure text and disabled links in high contrast. The revised sample explains that no ZIP was saved and preserves the unavailable appearance. The detector found only the existing pinned borders.

**31 December 2026, automatic Downloads finished screen.** The independent critique scored 31/32 and the detector found only the existing pinned borders. The packaged Settings comparison paired ZIP available, Downloads unavailable and ZIP saved with the approved sample in all three themes at 1280, 656 and 450 px. The copy, layout and actions matched; only the pixels drawing the save error heading differed. Keyboard focus moved to the handoff status, and hovering over a disabled action did not change its colors in the normal or Windows High Contrast styles. The comparison used made-up releases and no native Setup.

**1 January 2027, save error wording proposal.** Gabo approved distinct guidance for the installed copy and portable ZIP. The independent critique scored 32/40 and noted that some users may not know where Control Tower stores its settings. The approved text and layout stay unchanged. The detector found only the existing pinned borders. Both error messages and retry buttons fit in Light, Dark and Cool Breeze at 1280, 656 and 450 px.

**1 January 2027, finished save errors.** The independent critique scored 32/40 and caught a portable failure that pointed to Downloads before the app could prepare its own update folder. That case keeps the previous download error; the new temporary installer message applies only to installed copies. The detector found only the existing pinned borders. Both error cards were compared at all three widths and themes using the packaged Settings page. The text, layout and actions matched; only the pixels drawing the error headings differed.

**28 December 2026, proposed.** The independent design review scored the first full-page sample 30/40. It found that the incident was easy to miss, both search boxes advertised the same shortcut and the Clear label needed stronger contrast. The detector identified three existing pinned-card borders, not Settings issues. The revised preview puts the problem and coverage first, the board search stops advertising the shortcut, Clear uses the contrasting label color and a performance switch keeps focus after a change. The recheck covered the six sections, three themes, compact Back, search, problem states and simulated saves. Gabo approved the replacement page and separately chose app-only file names and line numbers in local logs and opt-in dumps.

**28 December 2026, finished page.** The independent design review scored the first implementation 31/40. It found stale save confirmations, a lost report on Ctrl+F in a narrow window, unclear dump errors and differences in the report heading, feedback colors, sound layout and confirmation text. The detector reported only the same three [pinned status borders](pinned.md#review-record) in the board and the example. The changes restore the approved text and layout, clear old messages when leaving About and keep the report on screen. A failed start now says dumps are off; failed cleanup explains that removal will be retried.

The source recheck used a generated Windows pilot profile in windowless Edge. It covered all six sections at seven sizes in Light, Dark and Cool Breeze. The report examples, exact file contents, cancellation, failed write, successful save and dump restart notice were compared at 1280 by 840 and 450 by 420. The detector's pinned borders stay.

**28 December 2026, packaged Windows app.** The comparison paired 19 views per theme with the sample: six sections at both sizes, About at 656 and 650 px, Back at minimum size, and the CPU tile and report at both sizes. The live status, generated session name, sound availability, timestamps, measurements and resulting line wraps or scrollbars differ from the fixed examples. The native frame reserves space for Windows controls. Back focused the selected category. A controlled freeze showed the time from Electron's first warning to recovery, not the time before detection.

With a disposable profile, cancelling the Windows Save dialog kept the preview and wrote no file. Saving wrote exactly the reviewed bytes and returned focus to Review. After opting in and reopening, a forced crash produced a local dump with uploads disabled. The report after reopening contained neither dumps nor stack entries.

**29 December 2026, proposed corrections.** The independent design review scored the sample 29/40. It found that arrow keys could save a custom time too early, a hidden search could consume Escape, the folder was hard to find when no report was available, and the missing-history warning came too late. The detector found only the three approved pinned-card borders. The sample keeps edits pending, clears a hidden query, names the board window's CPU readings, shows the other errors' count and latest time, and puts missing history first. The recheck covered the changed examples in all three themes at 1280 by 840 and 450 by 420 and cancellation of valid, invalid and stepped values. The approved layout stays unchanged.

**29 December 2026, finished corrections.** The independent design review scored the page 31/40. It found unexplained gaps outside CPU use, silent updates that could replace a known recovery with a read error, and too much emphasis on disabled Review. The detector found the same three pinned-card borders in the board and sample. The rendered comparison also showed a difference in disabled text color. The page names missing measures, updates a status region, retains known facts with Retry after a failed read and highlights Review only when available. Presets still save immediately, as required by the keyboard checks. Custom edits can be cancelled.

The windowless recheck compared 61 pairs per theme, including all 11 problem examples at both sizes. The navigation stayed in place and the report contents matched. The generated board's update status, names, sound availability, times and measurements differ from the fixed examples, with corresponding line wraps, scrollbar and control hover differences. In Full and Reduced motion, reordering a card above the reader while Settings was open moved the reading card by less than one pixel after Close at both 1200 and 450 px.

**29 December 2026, additional examples.** The design review scored the sample 33/40. It found that turning either source on hid the warning even though filtering was still unavailable. The warning now follows record availability instead of the switches and points to About. The detector found only the three approved pinned-card borders. The sample recheck covered all three themes, both widths, the stable gear name and changing **Never** to an explicitly typed three days.

**29 December 2026, additional finished states.** The design review scored the page 29/40. It found that an incomplete read could replace a known recovery with an older event, Enter could lose focus, the command-line time limit still appeared to apply without app records and a failed retry was silent. The detector found only the same three pinned-card borders in the board and sample. The page retains the known recovery, reports the retry result, returns focus to the dropdown on Enter and explains when the time limit does not apply. The recheck compared 63 pairs per theme. The unavailable-source section and all report views matched the sample below the title bar. The approved two-pane and compact layouts stay unchanged.

**29 December 2026, proposed report failure.** The design review scored the proposed use of Retry 34/40. The example needed to show the failed action separately from a dump warning. The updated sample shows both together and keeps the observed recovery. The detector flagged only the three approved pinned-card borders.

**29 December 2026, finished report failure.** The design review scored the page 32/40. It confirmed the two messages stayed separate and found a one-pixel focus outline difference. The detector flagged only the approved borders. The sample now matches the board's Retry outline and clears the report failure on success. The comparison matched the affected controls in Light, Dark and Cool Breeze at 1280 by 840 and 450 by 420. With only the recovery file unreadable, About kept the duration, offered Retry and opened no report. Restoring the file made the same duration available for review again.
