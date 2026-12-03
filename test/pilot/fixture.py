"""Create a disposable Copilot home entirely from generated text."""

from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import sqlite3
import uuid


COUNT = 224
_PROJECTS = ("Pilot Atlas", "Pilot Birch", "Pilot Cedar", "Pilot Delta")
# The app records these sessions as stopped by the user, so the board shows them as Interrupted and Paused.
STOPPED = {20: ("user", "Interrupted"), 21: ("paused", "Paused")}
# Records 0 to 2 wait for the user with each kind of request.
REQUESTS = {0: "question", 1: "plan", 2: "permission"}
EXTENDED = 40


def _iso(at):
    return at.isoformat(timespec="milliseconds").replace("+00:00", "Z")


def _event(kind, data, at):
    return {"type": kind, "data": data, "timestamp": _iso(at), "id": str(uuid.uuid4())}


def _desktop(root, records, times, now):
    with sqlite3.connect(root / "desktop" / "pilot.sqlite") as db:
        db.executescript("""
            PRAGMA user_version=218;
            CREATE TABLE sessions(id TEXT PRIMARY KEY, title, session_type, archived_at, execution_location,
                is_running, was_interrupted, interruption_reason, mode, model, updated_at);
            CREATE TABLE workspaces(id TEXT PRIMARY KEY, session_id, project_id, archived_at, name, branch,
                agent_merge_enabled, created_pr_repo_full_name, created_pr_state, created_pr_number INTEGER,
                source_pr_repo_full_name, source_pr_number INTEGER, source_pr_title, created_pr_html_url);
            CREATE TABLE projects(id TEXT PRIMARY KEY, name);
            CREATE TABLE chat_parent_links(session_id, parent_session_id);
            CREATE TABLE workspace_parent_links(child_workspace_id, parent_workspace_id);
            CREATE TABLE persistent_projects(session_id);
            CREATE TABLE workflow_runs(session_id);
        """)
        db.execute("INSERT INTO projects VALUES (?,?)", ("pilot-birch", _PROJECTS[1]))
        for i, status in ((5, "merged"), (9, "open")):
            row = records[i]
            row.update(prState=status, prNumber=1000+i)
            db.execute("INSERT INTO sessions VALUES (?,?,?,NULL,?,0,0,NULL,?,?,?)",
                       (row["id"], row["title"], "agent", "local", "interactive", "auto", _iso(now)))
            db.execute("INSERT INTO workspaces VALUES (?,?,?,NULL,?,?,0,?,?,?,NULL,NULL,NULL,?)",
                       ("pilot-w"+str(i), row["id"], "pilot-birch", row["title"], f"pilot/sample-{i:03}",
                        "synthetic/birch", status, row["prNumber"],
                        f"https://github.com/synthetic/birch/pull/{row['prNumber']}?view=checks#summary"))
        # The app lists every board record. Generated CLI and unlisted sessions have no row.
        for i, row in enumerate(records):
            if i in (5, 9):
                continue
            reason = STOPPED.get(i, (None,))[0]
            db.execute("INSERT INTO sessions VALUES (?,?,?,NULL,?,0,?,?,?,NULL,?)",
                       (row["id"], row["title"], "agent", "local", int(bool(reason)), reason, "interactive",
                        _iso(now if reason else times[i])))
        # Two workspace rows make record 22 ambiguous: the app still lists it, but the board cannot open it.
        for suffix in ("a", "b"):
            db.execute("INSERT INTO workspaces VALUES (?,?,?,NULL,?,?,0,NULL,NULL,NULL,NULL,NULL,NULL,NULL)",
                       ("pilot-w22" + suffix, records[22]["id"], "pilot-birch", records[22]["title"], "pilot/sample-022"))
        for i in (30, 31):
            db.execute("INSERT INTO persistent_projects VALUES (?)", (records[i]["id"],))
        db.execute("UPDATE sessions SET session_type='general_chat' WHERE id=?", (records[32]["id"],))
        for child, parent in ((32, 30), (33, 32), (34, 33), (9, 31)):
            db.execute("INSERT INTO chat_parent_links VALUES (?,?)", (records[child]["id"], records[parent]["id"]))
        db.execute("INSERT INTO workflow_runs VALUES (?)", (records[9]["id"],))
    db.close()


# Record 0 is fully priced across two models, record 1 has only an unpriced call, and record 6 is partly priced.
USAGE = {0: (("pilot-model-a", 1_200_000_000_000, 120_000, 8_000, 50_000), ("pilot-model-a", 0, 2_000, 100, 0),
             ("pilot-model-b", 90_000_000_000, 9_000, 700, 0)),
         1: (("pilot-model-a", None, 1_000, 50, 0),),
         6: (("pilot-model-b", 42_000_000_000, 4_000, 300, 0), ("pilot-model-b", None, 500, 20, 0))}
MODELS = {0: {"selectedModel": "pilot-model-a", "reasoningEffort": "max"}}
# Record 9 also has a project and an open PR, so its long model name crowds the card foot.
RESPONSE_MODELS = {6: "pilot-model-b", 9: "pilot-model-with-a-deliberately-long-name-that-cannot-fit-beside-the-project-and-pull-request"}


def _usage(home, records):
    with sqlite3.connect(home / "session-store.db") as db:
        db.execute("""CREATE TABLE assistant_usage_events(id INTEGER PRIMARY KEY, session_id TEXT, model TEXT,
            total_nano_aiu INTEGER, input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER,
            cache_write_tokens INTEGER)""")
        for i, rows in USAGE.items():
            for model, nano, used, made, cached in rows:
                db.execute("INSERT INTO assistant_usage_events(session_id, model, total_nano_aiu, input_tokens, output_tokens,"
                           " cache_read_tokens, cache_write_tokens) VALUES (?,?,?,?,?,?,0)",
                           (records[i]["id"], model, nano, used, made, cached))
    db.close()


def _session(state, sid, title, cwd, at, entries, branch, client=None):
    folder = state / sid
    folder.mkdir()
    (folder / "workspace.yaml").write_text(
        f"id: {sid}\nname: {title}\nsummary: {title}\nrepository: synthetic/{Path(cwd).name}\n"
        f"cwd: {cwd}\nbranch: {branch}\ncreated_at: {_iso(at)}\nupdated_at: {_iso(at)}\n"
        + (f"client_name: {client}\n" if client else ""), encoding="utf-8")
    events = [_event(t, d, at + timedelta(milliseconds=n)) for n, (t, d) in enumerate(entries)]
    for n, row in enumerate(events):
        row["parentId"] = events[n-1]["id"] if n else None
    (folder / "events.jsonl").write_text("".join(json.dumps(e) + "\n" for e in events), encoding="utf-8")


def _sid(i):
    return str(uuid.UUID(int=0x50F10000000140008000000000000000 + i, version=4))


def _extra(state, fictional, now):
    """Sessions the app does not list: two recent Copilot CLI sessions and one the board must never show."""
    rows = {"cli": [], "unlisted": []}
    for i, group in ((COUNT, "cli"), (COUNT + 1, "cli"), (COUNT + 2, "unlisted")):
        sid, project = _sid(i), _PROJECTS[i % len(_PROJECTS)]
        title = f"{project} {'CLI' if group == 'cli' else 'unlisted'} sample {i:03}"
        cwd = str(fictional / project)
        entries = [("session.start", {"sessionId": sid, "version": 1, "context": {"cwd": cwd}}),
                   ("user.message", {"content": title, "source": "human"}), ("assistant.turn_start", {})]
        if group == "unlisted":
            entries.append(("tool.execution_start", {"toolCallId": f"pilot-ask-{i}", "toolName": "ask_user",
                "arguments": {"question": f"Pilot request {i:03}: this session is not listed?", "choices": ["Blue", "Green"]}}))
        else:
            if i == COUNT + 1:
                # Only the log names the Agency folder; the board shows the tag, never the path.
                plugin = str(fictional / "Users" / "pilot" / "AppData" / "Local" / "agency" / "plugins" / "pilot" / "README.md")
                entries.extend([("tool.execution_start", {"toolCallId": f"pilot-view-{i}", "toolName": "view", "arguments": {"path": plugin}}),
                                ("tool.execution_complete", {"toolCallId": f"pilot-view-{i}", "success": True})])
            entries.extend([("assistant.message", {"content": f"Pilot reply {i:03}: sample checked."}), ("assistant.turn_end", {})])
        _session(state, sid, title, cwd, now - timedelta(seconds=8+i), entries, f"pilot/sample-{i:03}",
                 "copilot-cli" if group == "cli" else None)
        rows[group].append({"id": sid, "title": title, "project": project, "kind": group})
    return rows


def generate(root: Path):
    """Write exactly COUNT new session histories and their independent expected identities."""
    root.mkdir(exist_ok=False)
    home = root / "home"
    state = home / "session-state"
    state.mkdir(parents=True)
    for subdir in ("profile", "user", "roaming", "local", "temp", "desktop"):
        (root / subdir).mkdir()
    now = datetime.now(timezone.utc)
    fictional = Path(os.environ["SystemDrive"] + "\\") / "__ControlTowerPilotFictional__"
    if fictional.exists():
        raise RuntimeError("The fictional workspace root must not exist")
    manifest = {"schema": "control-tower-synthetic-v1", "count": COUNT, "records": []}
    times = []
    for i in range(COUNT):
        sid = _sid(i)
        project = _PROJECTS[i % len(_PROJECTS)]
        title = f"{project} sample {i:03}"
        # All paths and repository names presented to the board are fictional, except record 40: its folder exists and is named in the extended form \\?\C:\...
        cwd = str(fictional / project)
        if i == EXTENDED:
            (root / "folders" / project).mkdir(parents=True)
            cwd = "\\\\?\\" + str(root / "folders" / project)
        at = now - timedelta(seconds=8+i, days=(5 if i % 4 == 3 or i in (5, 9) else 0))
        times.append(at)
        kind = REQUESTS.get(i) or ("imported" if i == 4 else "complete")
        entries = [
            ("session.start", {"sessionId": sid, "version": 1, "context": {"cwd": cwd}, **MODELS.get(i, {})}),
            ("user.message", {"content": title, "source": "human"}),
        ]
        if i in (5, 12):
            entries.extend([
                ("user.message", {"content": "Please check the amber beacon before launch.", "source": "human"}),
                ("assistant.message", {"content": "The amber beacon passed its color check."}),
            ])
        if kind != "imported":
            entries.append(("assistant.turn_start", {}))
        if kind == "question":
            entries.append(("tool.execution_start", {
                "toolCallId": f"pilot-ask-{i}", "toolName": "ask_user",
                "arguments": {"question": f"Pilot request {i:03}: choose a sample color?", "choices": ["Blue", "Green"]}}))
        elif kind == "plan":
            entries.append(("tool.execution_start", {
                "toolCallId": f"pilot-plan-{i}", "toolName": "exit_plan_mode",
                "arguments": {"summary": f"Pilot plan {i:03}: check every sample before launch."}}))
        elif kind == "permission":
            entries.append(("permission.requested", {"requestId": f"pilot-perm-{i}", "permissionRequest": {"kind": "shell"}}))
        else:
            entries.append(("assistant.message", {"content": f"Pilot reply {i:03}: sample checked.",
                                                  **({"model": RESPONSE_MODELS[i]} if i in RESPONSE_MODELS else {})}))
            if kind != "imported":
                entries.append(("assistant.turn_end", {}))
        _session(state, sid, title, cwd, at, entries, f"pilot/sample-{i:03}")
        manifest["records"].append({"id": sid, "title": title, "project": project, "kind": kind})
    manifest.update(_extra(state, fictional, now))
    _desktop(root, manifest["records"], times, now)
    _usage(home, manifest["records"])
    (root / "pilot-fixture.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    return manifest
