// Run before the application module graph so a failed import is observable even if app.js never runs.
const root = new URL(".", import.meta.url).href;
const reported = new Set();
let recording = true, attempts = 0, reduceError;

/** Applies the last accepted board's problem recording preference. Main also checks the saved choice. */
export function setProblemRecording(on) {
  recording = on;
}

/** Sends a JSON request to the board's own server. Only the server's explanation is suitable for display. */
export async function post(route, body = {}, signal) {
  const reply = await fetch(`api/${route}`, { method: "POST", signal, cache: "no-store", headers: { "Content-Type": "application/json", "X-Monitor-Request": "1" }, body: JSON.stringify(body) });
  if (!reply.ok) throw Object.assign(new Error("Request failed"), { status: reply.status, detail: (await reply.json().catch(() => null))?.error });
  if (reply.status === 204) return null;
  return reply.json();
}

async function reportProblem(kind, error) {
  if (!recording || attempts >= 20) return;
  const facts = reduceError ? reduceError(error, root, true) : { category: "error" };
  const problem = { kind, ...facts }, signature = JSON.stringify(problem);
  if (reported.has(signature)) return;
  reported.add(signature);
  attempts++;
  try {
    if ((await post("problems/event", problem))?.accepted === true) return;
  } catch {
    console.warn("A board problem could not be recorded.");
  }
  // A later occurrence can try again. Never retry automatically or refund a request.
  reported.delete(signature);
}

window.addEventListener("error", event => void reportProblem("board-error", event.error));
window.addEventListener("unhandledrejection", event => void reportProblem("board-rejection", event.reason));
document.querySelector('script[src="app.js"]').addEventListener("error", () => void reportProblem("board-error"));
try {
  ({ errorFacts: reduceError } = await import("./problem-record.js"));
} catch (error) {
  // If the reducer itself is missing, report only the fixed category, never the exception.
  void reportProblem("board-error", error);
}
