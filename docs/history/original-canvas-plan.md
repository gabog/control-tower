# Session monitor canvas: original plan

## Problem
197 sessions in the Copilot app (18 busy, 1 waiting for a question, 1 blocked at the time of the check). The sidebar is too crowded to tell which ones need Gabo, which are working, and which can be archived.

## Is there something ready-made?
- **AgentEye** (github.com/JeffSteinbok/agenteye, also forked as TheLarkInn/ghcpCliDashboard): a local web dashboard with three states (working, waiting for you, idle), notifications and a tray icon. It reads Copilot command-line session files only. It does not know the app's pull requests, projects, parent and child sessions, or archive state, cannot jump into the app, and is not a canvas. Installing it is a PyPI package from a personal repo: not checked whether the approved package proxy carries it, and its source has not been reviewed.
- The app itself groups the sidebar by state and has the Watch desk for pull requests, but nothing that gives one visual page of all sessions.
- Conclusion: build a custom canvas extension. It is small: the Team standup canvas already installed here has the same shape (extension.mjs starts a local web server and returns its URL).

## Approach
User-scope extension `%USERPROFILE%\.copilot\extensions\session-monitor\` (never in a repo):
- `extension.mjs`: registers the canvas, starts a web server bound to 127.0.0.1 only.
- `monitor.mjs`: reads session state from disk, classifies each session, pushes changes to the page.
- `view.html`, `app.js`, `styles.css`: the visual page.

### Data sources (all read-only)
- `session-state\<id>\workspace.yaml`: name, folder, last update.
- `session-state\<id>\events.jsonl` (read only the last part; some files are 30+ MB): a turn that started and has not ended means working; an `ask_user` call with no result means waiting for Gabo; error events mean failed.
- `session-state\<id>\inuse.<pid>.lock`: a live process holds the session.
- `agent-inbox-index\<id>.json`: the app's own record of pending questions; used only to cross-check, because its format (version 3) may change.
- Pull request, project, parent session and Agent merge facts exist only in the app tool `get_sessions_status`. The canvas gets them from a snapshot file that a canvas action fills when Gabo asks for it ("refresh pull request info"). No scheduled model turns, because each one costs money and rings a sound.

### Lanes and colors (dark theme, Fluent palette)
1. **Needs you** (red/amber): pending question, plan approval, error, failing pull request checks.
2. **Working** (green, pulsing dot): turn in progress, with time spent and last tool.
3. **Waiting on others** (blue): pull request open and under review, Watch desk items.
4. **Ready to archive** (teal/grey): idle and pull request merged or closed, or idle for more than 3 days with nothing pending.
5. **Quiet** (collapsed): everything else.

### Card
Colored left edge, status dot, session name, project chip, branch, pull request badge, "3m ago", one line of the last thing it said; on a Needs-you card, the question itself. Top strip with the five counts. Search, filter by project, sort by last activity.

```
 [ 3 Needs you ] [ 7 Working ] [ 12 Waiting ] [ 41 Ready to archive ]      Refresh  (updated 2s ago)
 +---------------+ +---------------+ +---------------+ +----------------+
 | NEEDS YOU     | | WORKING       | | WAITING       | | READY TO ARCH. |
 | [card]        | | [card]        | | [card]        | | [card]         |
 | [card]        | | [card]        | |               | | [card]  ...    |
 +---------------+ +---------------+ +---------------+ +----------------+
 Tabs: Board | Inbox
```

### Inbox tab (what you missed)
Time-ordered feed: asked you a question, finished, failed, pull request merged or got a comment. Unread dot, "mark read", "mark all read", filter "since I was away". Read state is saved in the extension's `artifacts\read-state.json`.

### Refresh
Server checks active sessions every 3 seconds (file modified times only) and does a full scan every 30 seconds; it pushes changes to the page over server-sent events. A Refresh button forces a full scan. The page shows when it last updated.

### Jump into a session
Card click opens `ghapp://sessions/<id>`. **Unverified from inside a canvas panel**, so this is the first spike. Fallback: a button that copies the link, or a canvas action that lets the agent call `navigate_to`.

### Keeping the sidebar calm
The extension cannot change the app's sidebar, so two other things keep it calm:
- The same web address can open as a standalone Edge app window (`msedge --app=http://127.0.0.1:<port>`) on a second monitor, always visible.
- The Ready-to-archive lane gives the exact list; with Gabo's OK the agent archives them (`archive_session`), so the sidebar keeps only what he is actively working on.

## Version 1 scope (proposed)
Read-only monitor with jump, board, inbox, archive suggestions. No buttons that change sessions from the page (the page cannot call app tools; it would have to ask an agent).

## Risks
- `session-state` holds 2672 folders but the app lists 197 sessions: need the right way to select only the app's sessions (spike).
- Canvas panel may block custom protocol links (spike).
- The classifier is inferred from event files, not an official API: measure it against `get_sessions_status` before trusting it.

## Verification
- Classifier unit tests using real event tails (working, waiting, failed, idle, huge file).
- Break the classifier on purpose, one rule at a time, and confirm the right test fails.
- Compare counts with `get_sessions_status` (running, busy, awaiting input).
- Open the canvas in the app, look at it, click a card, wait for an update, check the Inbox.
- Confirm the server listens only on 127.0.0.1.

## Todos
See SQL todos.
