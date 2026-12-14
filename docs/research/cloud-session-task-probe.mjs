// Opt-in research probe for an existing task. Only the documented repository task GET is used.
import { execFileSync } from "node:child_process";

const [repo, task, active] = process.argv.slice(2);
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
if (!/^[\w.-]+\/[\w.-]+$/.test(repo || "") || repo.split("/").some(part => /^\.+$/.test(part))
    || !uuid.test(task) || !uuid.test(active)) {
  throw new Error("Usage: node cloud-session-task-probe.mjs OWNER/REPO VERIFIED_TASK_UUID APP_SESSION_UUID");
}
// Project away the prompt, names and other sessions' content inside gh, before reading its output.
const select = `{state, id, sessions:[.sessions[]? | {id, task_id, state,
  modelPresent:((.model|type)=="string" and (.model|length)>0),
  usagePresent:(.usage.amount|type=="number"), usageUnit:.usage.type}]}`;
// Use the saved github.com account: an inherited token could pick another account, and GH_DEBUG could print fields --jq drops.
// Windows matches variable names in any case, so Gh_Token counts as GH_TOKEN.
const blocked = new Set(["GH_TOKEN", "GITHUB_TOKEN", "GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN", "GH_DEBUG"]);
const env = { ...process.env, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1" };
for (const key of Object.keys(env)) if (blocked.has(key.toUpperCase())) delete env[key];
const data = JSON.parse(execFileSync("gh", ["api", "--hostname", "github.com", "--method", "GET",
  "-H", "X-GitHub-Api-Version: 2026-03-10", `agents/repos/${repo}/tasks/${task}`, "--jq", select],
{ encoding: "utf8", timeout: 15000, env }));
const matches = data.sessions.filter(s => s.id === active && s.task_id === data.id);
if (data.id !== task || matches.length !== 1) throw new Error("No unique matching session under this task; do not attach its data to this card.");
const { state, modelPresent, usagePresent, usageUnit } = matches[0];
console.log(JSON.stringify({ exactSessionMatch: true, taskState: data.state, sessionState: state,
  modelPresent, usagePresent, usageUnit }));
