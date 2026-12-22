import { open } from "node:fs/promises";

// An optional tally counts the bytes the existing reads return, their read time and cache reuse, for docs/ux/performance.md.
// Never record event content or session identifiers.
export const sessionId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const questions = new Set(["ask_user", "exit_plan_mode"]);
const windowBytes = 256 * 1024;
/** Largest individual event the streaming readers retain. */
export const maxWindow = 16 * 1024 * 1024;
const searchBytes = 1024 * 1024;
// The start of a log that the tail window skipped: it holds the start event and, for Agency sessions, the tool's folder paths.
const headerBytes = 128 * 1024;
const agencyPath = /AppData[\\/]+(?:Local|Roaming)[\\/]+agency[\\/]/i;
// The event types that choose the main model, quoted as they appear in a JSON line.
const choiceTypes = ["session.model_change", "session.resume", "session.start"].map(type => Buffer.from(JSON.stringify(type)));
const humanTypes = [Buffer.from('"user.message"')];
const promptHooks = new Set(["userPromptSubmitted", "userPromptTransformed"]);
const promptId = data => `${data.hookType}:${data.hookInvocationId ?? ""}`;

function activityText(text) {
    if (typeof text !== "string" || !text) return undefined;
    return text.length > 16384 ? `${text.slice(0, 16381)}...` : text;
}

function humanMessage(event, data) {
    return event?.type === "user.message" && !helperEvent(event, data) && (data.source ?? "human") === "human"
        && typeof data.content === "string" && data.content.trim() ? [clean(data.content, 200)] : null;
}

export function clean(text, max = 220) {
    const flat = String(text ?? "").replace(/<[^>]{1,40}>/g, " ").replace(/[*`#>]/g, "").replace(/\s+/g, " ").trim();
    return flat.length > max ? `${flat.slice(0, max - 3)}...` : flat;
}

/** Indented lines after a YAML block scalar: | keeps line breaks, > folds lines into spaces, and the result is trimmed. */
function blockScalar(lines, folded) {
    const indent = Math.min(...lines.filter(l => l.trim()).map(l => /^[ \t]*/.exec(l)[0].length));
    const body = lines.map(l => l.slice(Number.isFinite(indent) ? indent : 0).trimEnd());
    const text = folded ? body.join("\n").split(/\n{2,}/).map(p => p.replace(/\n/g, " ")).join("\n") : body.join("\n");
    return text.trim();
}

export function parseWorkspace(text) {
    const result = Object.create(null), lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
        const match = /^([a-z_]+):[ \t]*(.*)$/.exec(lines[i]);
        if (!match) continue;
        let value = match[2].trim();
        const block = /^([|>])(?:[1-9][+-]?|[+-][1-9]?)?(?:[ \t]+#.*)?$/.exec(value);
        if (block) {
            const body = [];
            while (i + 1 < lines.length && (/^[ \t]/.test(lines[i + 1]) || !lines[i + 1].trim())) body.push(lines[++i]);
            value = blockScalar(body, block[1] === ">");
        }
        else if (value.startsWith('"')) { try { value = JSON.parse(value); } catch { continue; } }
        else if (/^'.*'$/.test(value)) value = value.slice(1, -1).replaceAll("''", "'");
        if (typeof value === "string" && value !== "null") result[match[1]] = value;
    }
    return result;
}

function object(value) {
    if (typeof value === "string") { try { value = JSON.parse(value); } catch { return {}; } }
    return value && typeof value === "object" ? value : {};
}

function remember(map, key, value, limit) {
    map.set(key, value);
    if (map.size > limit) map.delete(map.keys().next().value);
}

function newFacts(whole) {
    return { questions: new Map(), permissions: new Map(), history: new Map(), answered: new Map(), seen: new Map(), jobs: new Map(), detached: new Set(), shellCalls: new Map(),
        lastEventAt: 0, lastTurnEndAt: 0, lastBoundaryAt: 0, lastTurnSource: null, turnSource: null, turnStartedAt: 0,
        openTurn: false, lastText: "", lastRawText: undefined, lastHumanText: "", hasHumanMessage: false, tool: "", failure: null, lastResponseModel: null,
        selectedModel: null, reasoningEffort: null, modelChosen: false, responseCall: null, needsSince: 0, boundary: whole,
        finishKey: null, pendingPrompts: [], promptCheckKeys: new Set(), legacyFinishes: new Map(), deferredFinishes: [], waitingFinish: null,
        promptStarts: whole ? null : new Map(),
        jobsFrom: whole ? 0 : null, completionKnown: whole, originKnown: whole, missingOrigin: false, afterLifecycle: false, start: {}, mismatch: false, agency: false };
}

/** Applies a start event and reports whether it belongs to this session. */
function readStart(facts, data, id) {
    if (data.sessionId && data.sessionId !== id) { facts.mismatch = true; return false; }
    const context = object(data.context);
    facts.start = { cwd: context.cwd, repository: context.repository, branch: context.branch };
    facts.selectedModel = data.selectedModel || null;
    facts.reasoningEffort = data.reasoningEffort || null;
    return true;
}

/** A resume or model change after the start replaces the pair; an empty effort means the new model has none set. */
function chooseModel(facts, model, effort) {
    facts.selectedModel = model || null;
    facts.reasoningEffort = effort || null;
    facts.modelChosen = true;
}

/** Helper agents write into the same file; their events never describe the main session. */
export const helperEvent = (event, d) => Boolean(event.agentId || d.agentId || d.parentToolCallId || d.usage?.parentToolCallId);

/** The model and effort a main-session event sets, as consume() applies them, or null when it sets none. */
function modelChoice(event, id) {
    if (!event || typeof event !== "object") return null;
    const d = object(event.data);
    if (helperEvent(event, d)) return null;
    switch (event.type) {
        case "session.model_change": return [d.newModel, d.reasoningEffort];
        case "session.resume": return d.selectedModel ? [d.selectedModel, d.reasoningEffort] : null;
        case "session.start": return d.sessionId && d.sessionId !== id ? null : [d.selectedModel, d.reasoningEffort];
        default: return null;
    }
}

/** Record a completion only when the first surviving check has a result. A later turn can already be running. */
function recordFinish(f, finish, current) {
    const prompt = finish.checks[0];
    if (prompt && !prompt.succeeded) return false;
    const prior = prompt ? null : finish.prior;
    const origin = prompt?.key || finish.key;
    const source = prompt ? null : finish.source;
    // Without a prior boundary the check could be inside a turn that started before the read.
    const known = finish.originKnown || Boolean(prompt && finish.boundary);
    if (current) {
        f.waitingFinish = prior;
        f.finishKey = origin;
        f.turnSource = f.lastTurnSource = source;
        f.originKnown = known;
    }
    // Two consecutive turns can both be waiting. If the later check fails it continues this prompt.
    const next = f.deferredFinishes.find(candidate => candidate.prior === finish);
    if (next) {
        next.prior = prior;
        next.key = origin;
        next.source = source;
        next.originKnown = known;
        if (prompt) next.original = undefined;
    }
    if (prior || (!prompt && finish.fallbackRecorded)) return true;
    if (!known) f.missingOrigin = true;
    const key = `done:${origin || finish.at}`;
    const alternatives = finish.checkKeys.filter(k => k !== key);
    // A continuation shares the prompt's key, but older readers could record a separate reply and time.
    if (alternatives.length) remember(f.legacyFinishes, `${key}:${finish.at}`, {key, at:finish.at, rawText:finish.rawText, alternatives}, 300);
    if (!finish.attached && source !== "system" && !f.history.has(key)) {
        const original = !prompt && finish.original;
        remember(f.history, key, original || {kind: "finished", text: finish.text, rawText: finish.rawText, at: finish.at}, 300);
    }
    return true;
}

function deferFinish(f, finish) {
    f.waitingFinish = finish;
    const waiting = f.deferredFinishes;
    waiting.push(finish);
    if (waiting.length <= 64) return;
    // Keep the first reply of a chain. A continuation cannot stand in for it.
    const [first, second, third] = waiting;
    if (second.prior === first) {
        if (third.prior === second) third.prior = first;
        waiting.splice(1, 1);
    } else waiting.shift();
}

function finishPromptCheck(f, data, at) {
    const invocation = promptId(data);
    const apply = checks => {
        const index = checks.findIndex(check => !check.succeeded && check.invocation === invocation && (!at || at >= check.at));
        if (index < 0) return false;
        if (data.success) checks[index].succeeded = true;
        else checks.splice(index, 1);
        return true;
    };
    // Without invocation IDs an old, unanswered check must not take the next prompt's result.
    if (apply(f.pendingPrompts)) return;
    for (let i = f.deferredFinishes.length - 1; i >= 0; i--) {
        const finish = f.deferredFinishes[i];
        if (!apply(finish.checks)) continue;
        const current = finish === f.waitingFinish;
        if (recordFinish(f, finish, current)) f.deferredFinishes.splice(i, 1);
        return;
    }
    // A named result may refer to work before the initial read window, even if a newer user turn was read.
    if (data.hookInvocationId && f.promptStarts && !f.promptStarts.has(invocation)) f.missingOrigin = true;
}

function needsOrigin(f) {
    return f.missingOrigin || f.deferredFinishes.some(finish => !finish.originKnown);
}

function consume(f, event, id) {
    if (!event || typeof event !== "object" || typeof event.type !== "string") return;
    const d = object(event.data);
    const at = Date.parse(event.timestamp) || 0;
    // A partial read starts here, so a shell launched earlier is missing from jobs.
    if (f.jobsFrom === null && at) f.jobsFrom = at;
    if (event.id) {
        if (f.seen.has(event.id)) return;
        remember(f.seen, event.id, true, 512);
    }
    const subagent = helperEvent(event, d);
    f.lastEventAt = Math.max(at, f.lastEventAt);
    if (subagent) return;
    const clearPrompts = () => {
        f.pendingPrompts = [];
        f.promptCheckKeys.clear();
    };
    const prompt = f.pendingPrompts[0];
    const promptKey = prompt && (!at || at >= prompt.at) ? prompt.key : null;
    const begin = (source, requirePrompt = false) => {
        if (at && at < f.lastBoundaryAt) return;
        if (requirePrompt && !promptKey) return;
        f.failure = null;
        if (source || (!f.openTurn && f.afterLifecycle)) f.waitingFinish = null;
        if (source) {
            if (!f.openTurn || promptKey || !f.turnSource || source === "human") f.turnSource = source;
            f.finishKey = event.id || String(at);
            f.originKnown = true;
            clearPrompts();
        }
        if (!f.openTurn) {
            f.openTurn = true;
            f.turnStartedAt = f.boundary ? at : 0;
            if (promptKey && !source) { f.tool = ""; f.lastText = ""; f.lastRawText = undefined; }
            if (!source && (f.afterLifecycle || !f.finishKey)) {
                f.turnSource = null;
                f.finishKey = event.id || String(at);
            }
            f.afterLifecycle = false;
            f.lastTurnEndAt = 0; f.completionKnown = true;
        }
    };
    const closeCall = key => {
        if (!key) return;
        remember(f.answered, key, true, 512);
        f.questions.delete(key);
        f.permissions.delete(key);
        if (!f.questions.size && !f.permissions.size) f.needsSince = 0;
    };
    const end = completed => {
        if (at && at < f.lastBoundaryAt) return;
        for (const key of [...f.questions.keys(), ...f.permissions.keys()]) closeCall(key);
        if (completed) {
            // The read window can split agentStop and turn_end. The second marker still identifies the first finish.
            if (f.openTurn || !f.lastTurnEndAt) {
                f.lastTurnEndAt = f.failure ? 0 : at;
                f.lastTurnSource = f.turnSource;
            }
            if (f.lastTurnEndAt && !f.failure && (!f.waitingFinish || (f.openTurn && promptKey))) {
                const finish = { key: f.finishKey, at: f.lastTurnEndAt, source: f.lastTurnSource, boundary: f.boundary, originKnown: f.originKnown,
                    text: f.lastText || "Finished its turn.", rawText: f.lastRawText, attached: [...f.jobs.keys()].some(key => !f.detached.has(key)),
                    prior: f.waitingFinish, checks: f.openTurn && promptKey ? f.pendingPrompts : [], checkKeys: f.openTurn ? [...f.promptCheckKeys] : [] };
                if (!recordFinish(f, finish, true)) deferFinish(f, finish);
            }
            f.completionKnown = true;
        }
        clearPrompts();
        f.openTurn = false; f.tool = ""; f.boundary = true; f.lastBoundaryAt = at;
    };
    const request = (callId, name, args) => {
        if (!callId || !questions.has(name) || f.answered.has(callId) || (at && at < f.lastBoundaryAt)) return;
        const isPlan = name === "exit_plan_mode";
        const q = { id: callId, kind: isPlan ? "plan" : "question", text: clean(isPlan ? args.summary : args.question, 600),
            choices: (Array.isArray(args.choices) ? args.choices : []).slice(0, 6).map(v => clean(v, 140)), at };
        if (!f.questions.size && !f.permissions.size) f.needsSince = at;
        if (!f.questions.has(callId)) f.questions.set(callId, q);
        const first = f.questions.get(callId);
        const key = `ask:${callId}`;
        if (!f.history.has(key)) remember(f.history, key, { kind: isPlan ? "plan" : "asked", text: first.text, rawText: activityText(isPlan ? args.summary : args.question), at: first.at }, 100);
    };
    const fail = (summary, error = false, rawText) => {
        if (!f.openTurn || !error) clearPrompts();
        f.failure = { at, summary, ...(error ? { error } : {}) };
        if (at >= f.lastTurnEndAt) { f.lastTurnEndAt = 0; f.completionKnown = true; }
        remember(f.history, `failed:${at}`, { kind: "failed", text: summary || "Task failed.", rawText: activityText(rawText), at }, 100);
    };
    const shellCall = (callId, name, args) => {
        if (!callId || !["powershell", "read_powershell", "stop_powershell"].includes(name)) return;
        const key = String(args.shellId || callId);
        remember(f.shellCalls, callId, { key, name, detached: args.detach === true }, 64);
        if (name === "read_powershell" || (name === "powershell" && (args.mode === "async" || args.detach === true))) remember(f.jobs, key, at, 64);
        if (name === "powershell" && args.detach === true) f.detached.add(key);
    };
    const dropJob = key => { f.jobs.delete(key); f.detached.delete(key); };
    const finishShell = () => {
        const call = f.shellCalls.get(d.toolCallId);
        const exits = (Array.isArray(d.result?.contents) ? d.result.contents : []).filter(part => part?.type === "shell_exit");
        for (const part of exits) dropJob(part.shellId);
        if (!call) return;
        f.shellCalls.delete(d.toolCallId);
        if (call.detached) {
            // A detached command keeps running after its turn ends; only its launch failing, its completion notice or a stop ends it.
            const shellId = d.result?.structuredContent?.shellId;
            if (d.success === false || exits.length) dropJob(call.key);
            else if (shellId != null && String(shellId) !== call.key) { dropJob(call.key); remember(f.jobs, String(shellId), at, 64); f.detached.add(String(shellId)); }
            return;
        }
        if (exits.length || d.shellExecution?.exitCode != null || d.success === false || (call.name === "stop_powershell" && d.success === true)) {
            dropJob(call.key); return;
        }
        // Older runtimes end managed-shell results with this receipt, including timed-out synchronous commands.
        const receipt = /<shellId:\s*([^\s<>]+)\s+(running|completed(?: with exit code -?\d+)?)>\s*$/i.exec(String(d.result?.content ?? "").slice(-250));
        if (receipt) {
            f.jobs.delete(call.key);
            if (receipt[2].toLowerCase() === "running") remember(f.jobs, receipt[1], at, 64);
            else f.jobs.delete(receipt[1]);
        } else if (f.jobs.has(call.key)) f.jobs.set(call.key, at);
    };
    switch (event.type) {
        case "session.start":
        case "session.resume":
            if (event.type === "session.resume") { if (d.selectedModel) chooseModel(f, d.selectedModel, d.reasoningEffort); }
            else {
                if (readStart(f, d, id)) f.modelChosen = true;
                f.lastTurnEndAt = 0; f.finishKey = null; f.completionKnown = f.originKnown = true;
                f.waitingFinish = null; f.deferredFinishes = []; f.promptStarts = null;
            }
            end(false); f.afterLifecycle = true; f.failure = null; f.jobs.clear(); f.detached.clear(); f.shellCalls.clear(); f.jobsFrom = 0;
            break;
        case "session.shutdown": end(false); f.afterLifecycle = true; f.jobs.clear(); f.detached.clear(); f.shellCalls.clear(); f.jobsFrom = 0; break;
        case "session.idle":
            if (!f.openTurn) clearPrompts();
            for (const key of [...f.jobs.keys()]) if (!f.detached.has(key)) f.jobs.delete(key);
            for (const key of [...f.detached]) if (!f.jobs.has(key)) f.detached.delete(key);
            f.shellCalls.clear(); f.jobsFrom = 0; break;
        case "system.notification":
            if (["shell_completed", "shell_detached_completed"].includes(d.kind?.type)) dropJob(d.kind.shellId);
            break;
        case "abort": end(false); f.lastTurnEndAt = 0; f.completionKnown = f.originKnown = true; break;
        case "user.message": {
            const source = d.source ?? "human";
            const human = humanMessage(event, d);
            if (human) { f.hasHumanMessage = true; [f.lastHumanText] = human; }
            f.tool = "";
            begin(source);
            break;
        }
        case "assistant.turn_start": begin(null); break;
        case "assistant.turn_end": end(true); break;
        case "assistant.message":
            if (d.content) {
                begin(null, true);
                f.lastText = clean(d.content, 600); f.lastRawText = activityText(d.content);
            }
            if (!d.apiCallId || d.apiCallId !== f.responseCall || !f.lastResponseModel) f.lastResponseModel = responseModel(d.model);
            f.responseCall = d.apiCallId || null;
            f.failure = null;
            break;
        case "session.usage_record":
            if (d.usage?.accounting?.sourceSessionId && d.usage.accounting.sourceSessionId !== id) break;
            if (responseModel(d.usage?.responseModel)) {
                f.lastResponseModel = d.usage.responseModel; f.responseCall = d.usage.apiCallId || null;
            }
            break;
        case "session.model_change": chooseModel(f, d.newModel, d.reasoningEffort); break;
        case "tool.execution_start":
            begin(null, true);
            f.failure = null; f.tool = d.toolName || "";
            shellCall(d.toolCallId, d.toolName, object(d.arguments));
            request(d.toolCallId, d.toolName, object(d.arguments));
            break;
        case "tool.execution_complete": finishShell(); closeCall(d.toolCallId); break;
        case "hook.start": {
            const input = object(d.input);
            if (d.hookType === "preToolUse") {
                begin(null);
                const calls = Array.isArray(input.toolCalls) ? input.toolCalls : [{ id: input.toolCallId, name: input.toolName, args: input.toolArgs }];
                for (const key of f.questions.keys()) if (!calls.some(c => c?.id === key)) closeCall(key);
                for (const c of calls) if (c) { f.tool = c.name || ""; shellCall(c.id, c.name, object(c.args)); request(c.id, c.name, object(c.args)); }
            } else if (["postToolUse", "postToolUseFailure"].includes(d.hookType)) closeCall(input.toolCallId);
            else if (d.hookType === "agentStop") end(true);
            else if (promptHooks.has(d.hookType) && at >= f.lastBoundaryAt) {
                const invocation = promptId(d), key = event.id || String(at);
                if (f.promptStarts && d.hookInvocationId) remember(f.promptStarts, invocation, true, 512);
                // Older readers could save even a failed check's ID. Only pending checks can identify new work.
                if (f.promptCheckKeys.size < 64) f.promptCheckKeys.add(`done:${key}`);
                if ((!f.openTurn || f.pendingPrompts.some(check => !check.succeeded)) && f.pendingPrompts.length < 64) {
                    f.pendingPrompts.push({invocation, key, at, succeeded: false});
                }
            }
            break;
        }
        case "hook.end":
            if (promptHooks.has(d.hookType) && typeof d.success === "boolean") finishPromptCheck(f, d, at);
            break;
        case "human_response.recorded":
            if (d.toolCallId) closeCall(d.toolCallId);
            else if (f.questions.has(d.requestId)) closeCall(d.requestId);
            else if (f.questions.size === 1) closeCall(f.questions.keys().next().value);
            break;
        case "permission.requested": {
            if (!d.requestId || f.answered.has(d.requestId) || (at && at < f.lastBoundaryAt)) break;
            const pr = d.permissionRequest ?? {}, label = { shell: "run a shell command", read: "read files", write: "edit files", url: "open a web address" }[pr.kind];
            const tool = clean(pr.toolName || pr.extensionName || pr.serverName || label || "", 80);
            const permission = { id: d.requestId, kind: clean(pr.kind || "permission", 60), tool, at };
            if (!f.questions.size && !f.permissions.size) f.needsSince = at;
            if (!f.permissions.has(d.requestId)) f.permissions.set(d.requestId, permission);
            remember(f.history, `perm:${d.requestId}`, { kind: "permission", text: "A tool is waiting for your permission.", tool: f.permissions.get(d.requestId).tool, at: f.permissions.get(d.requestId).at }, 100);
            break;
        }
        case "permission.completed": closeCall(d.requestId); break;
        case "session.error": {
            const message = String(d.message ?? "").replace(/^(?:\s*(?:Execution failed|fusion model call failed):\s*)+/i, "");
            fail(clean(message, 300), true, message); break;
        }
        case "session.task_complete":
            if (d.success === false) fail(clean(d.summary), false, d.summary);
            else { f.failure = null; if (d.summary && !f.lastText) { f.lastText = clean(d.summary); f.lastRawText = activityText(d.summary); } }
            break;
    }
}

function responseModel(value) {
    return typeof value === "string" && value && value.toLowerCase() !== "auto" ? value : null;
}

async function bytesAt(file, start, length) {
    const buffer = Buffer.alloc(length);
    let used = 0;
    while (used < length) {
        const { bytesRead } = await file.read(buffer, used, length - used, start + used);
        if (!bytesRead) break;
        used += bytesRead;
    }
    return buffer.subarray(0, used);
}

function lineOf(buffer) {
    try { return JSON.parse(buffer.toString()); } catch { return null; }
}

/** Marks a session whose log names a folder of the Agency tool, as JSON text with doubled backslashes or as a plain path. */
function findAgency(facts, buffer) {
    facts.agency ||= agencyPath.test(buffer.toString("latin1"));
}

function ingest(buffer, facts, id, finalLine) {
    findAgency(facts, buffer);
    let start = 0;
    let end;
    while ((end = buffer.indexOf(10, start)) >= 0) {
        consume(facts, lineOf(buffer.subarray(start, end)), id);
        start = end + 1;
    }
    // Imports sometimes omit the last newline. Do not advance past an incomplete UTF-8/JSON row.
    if (finalLine && buffer.length > start) {
        const last = lineOf(buffer.subarray(start));
        if (last) { consume(facts, last, id); return buffer.length; }
    }
    return start;
}

async function consumeRange(file, offset, size, facts, id, skipping) {
    let carry = Buffer.alloc(0);
    for (let pos = offset; pos < size;) {
        let chunk = await bytesAt(file, pos, Math.min(windowBytes, size - pos));
        if (!chunk.length) break;
        pos += chunk.length;
        if (skipping) {
            const cut = chunk.indexOf(10);
            if (cut < 0) { offset = pos; continue; }
            offset += cut + 1; chunk = chunk.subarray(cut + 1); skipping = false;
        }
        const buffer = carry.length ? Buffer.concat([carry, chunk]) : chunk;
        const used = ingest(buffer, facts, id, pos === size);
        offset += used; carry = buffer.subarray(used);
        if (carry.length > maxWindow) { skipping = true; offset = pos; carry = Buffer.alloc(0); }
    }
    return { offset, skipping };
}

/** Only parse whole lines containing one of the requested quoted values. */
function latestMatch(lines, types, select) {
    const found = types.map(type => lines.lastIndexOf(type));
    for (;;) {
        const at = Math.max(...found);
        if (at < 0) return null;
        const start = lines.lastIndexOf(10, at) + 1, stop = lines.indexOf(10, at);
        const choice = select(lineOf(lines.subarray(start, stop < 0 ? lines.length : stop)));
        if (choice) return choice;
        // A quoted type holds no newline, so a match before this line ends before it. A negative offset would count from the end.
        for (let i = 0; i < found.length; i++) if (found[i] >= start) found[i] = start ? lines.lastIndexOf(types[i], start - 1) : -1;
    }
}

/** Search backward from a line boundary. Stop at the first qualifying record. */
async function findBefore(file, end, types, select) {
    // parts hold the end of the line that began before the bytes read so far, newline included.
    let parts = [], held = 0, oversized = false;
    for (let pos = end; pos > 0;) {
        const length = Math.min(searchBytes, pos);
        pos -= length;
        let chunk = await bytesAt(file, pos, length);
        if (chunk.length < length) return null;
        if (oversized) {
            // The line being skipped began after this chunk's last newline. The forward reader skips such lines too.
            const cut = chunk.lastIndexOf(10);
            if (cut < 0) continue;
            chunk = chunk.subarray(0, cut + 1); oversized = false;
        }
        const newline = pos ? chunk.indexOf(10) : -1;
        if (pos && newline < 0) {
            parts.unshift(chunk); held += chunk.length;
            if (held > maxWindow) { oversized = true; parts = []; held = 0; }
            continue;
        }
        const lines = chunk.subarray(newline + 1);
        const choice = latestMatch(parts.length ? Buffer.concat([lines, ...parts]) : lines, types, select);
        if (choice) return choice;
        parts = [chunk.subarray(0, newline + 1)]; held = newline + 1;
    }
    return null;
}

/** Replay enough earlier events to identify a completion or match a late check result. */
async function recoverTurn(file, first, size, facts, id, tail) {
    let turn;
    for (let length = windowBytes; ; length *= 4) {
        const start = Math.max(0, first - length);
        turn = newFacts(start === 0);
        await consumeRange(file, start, first, turn, id, start > 0);

        // Keep the original reply for a continuation, but never import unrelated, possibly expired notifications.
        const previous = turn.history;
        // A result can confirm a waiting reply from before the window. Failure must not replay its older fallback.
        for (const finish of turn.deferredFinishes) finish.fallbackRecorded = previous.has(`done:${finish.key}`);
        turn.history = new Map();
        turn.missingOrigin = false;
        if (tail) ingest(tail, turn, id, true);
        else await consumeRange(file, first, size, turn, id, false);
        if (start > 0 && (!turn.originKnown || needsOrigin(turn))) continue;
        for (const [key, item] of turn.history) {
            if (item.kind === "finished" && previous.has(key)) turn.history.set(key, previous.get(key));
        }
        // The check may finish on a later scan. Only a continuation needs the earlier reply.
        for (const finish of turn.deferredFinishes) finish.original = previous.get(`done:${finish.key}`);
        break;
    }
    // Keep the original tail's other facts, including the earliest time its shell evidence covers.
    for (const k of ["lastTurnEndAt","lastTurnSource","finishKey","pendingPrompts","promptCheckKeys","promptStarts","legacyFinishes",
        "deferredFinishes","waitingFinish","turnSource","lastText","lastRawText"]) facts[k] = turn[k];
    if (tail) for (const [k,e] of facts.history) if (e.kind === "finished") facts.history.delete(k);
    for (const [k,e] of turn.history) if (e.kind === "finished") remember(facts.history,k,e,300);
    facts.missingOrigin = false; facts.originKnown = true;
}

/**
 * Replays a bounded tail at startup, then consumes new bytes. A late prompt result can require earlier records.
 * A short overlap detects truncate-and-regrow.
 * When the tail holds no model choice, the bytes before it are searched backward for one. A caller that takes the model
 * from elsewhere passes findModel false; the result then carries modelGap, and a later call that needs the model reads afresh.
 */
export async function readEvents(path, id, previous, { findModel = true, findHuman = false, tally = null } = {}) {
    if ((previous?.modelGap && findModel) || (previous?.humanGap && findHuman)) previous = null;
    const handle = await open(path, "r");
    // Wrapping the handle counts every read path (tail, backward search, recovery) without changing any of them.
    const file = tally ? { stat: o => handle.stat(o), close: () => handle.close(), async read(...a) {
        const at = performance.now(), r = await handle.read(...a);
        tally.readMs += performance.now() - at; tally.bytes += r.bytesRead; tally.reads++; return r;
    } } : handle;
    try {
        const s = await file.stat({ bigint: true });
        const size = Number(s.size);
        const identity = `${s.dev}:${s.ino}:${s.birthtimeNs}`;
        const stamp = `${identity}:${size}:${s.mtimeNs}:${s.ctimeNs}`;
        if (previous?.stamp === stamp) { if (tally) tally.reused++; return previous; }
        let offset = 0, facts, skipping = false, modelGap = false, humanGap = false;
        if (previous?.identity === identity && size > previous.size && previous.offset <= size) {
            const anchor = await bytesAt(file, previous.offset - previous.anchor.length, previous.anchor.length);
            if (anchor.equals(previous.anchor)) {
                facts = structuredClone(previous.facts); offset = previous.offset; skipping = previous.skipping; modelGap = Boolean(previous.modelGap); humanGap = Boolean(previous.humanGap);
            }
        }
        if (!facts) {
            let length = Math.min(windowBytes, size), first, buffer;
            for (;;) {
                facts = newFacts(length === size);
                first = size - length;
                buffer = await bytesAt(file, first, length);
                if (first) {
                    const newline = buffer.indexOf(10);
                    const skip = newline < 0 ? buffer.length : newline + 1;
                    first += skip; buffer = buffer.subarray(skip);
                }
                offset = first + ingest(buffer, facts, id, true);
                if (length === size || length >= maxWindow || (facts.completionKnown && facts.boundary && (!facts.openTurn || facts.turnStartedAt))) break;
                length = Math.min(length * 4, size, maxWindow);
            }
            if (length < size && (!facts.boundary || !facts.completionKnown)) {
                // No turn boundary proves older requests are closed. Stream back through this one session.
                facts = newFacts(true);
                ({ offset, skipping } = await consumeRange(file, 0, size, facts, id, false));
            } else if (length < size) {
                if (needsOrigin(facts)) await recoverTurn(file, first, size, facts, id, buffer);
                // A model choice in the window is the latest one. Without one, the choice lies in the bytes before the window.
                const chosen = facts.modelChosen, pair = [facts.selectedModel, facts.reasoningEffort];
                const header = await bytesAt(file, 0, Math.min(headerBytes, size));
                findAgency(facts, header);
                const start = lineOf(header.subarray(0, header.indexOf(10)));
                if (start?.type === "session.start") readStart(facts, object(start.data), id);
                if (chosen) [facts.selectedModel, facts.reasoningEffort] = pair;
                else if (findModel) { const choice = await findBefore(file, first, choiceTypes, event => modelChoice(event, id)); if (choice) chooseModel(facts, ...choice); }
                else modelGap = true;
                if (!facts.hasHumanMessage && findHuman) {
                    const match = await findBefore(file, first, humanTypes, event => humanMessage(event, object(event?.data)));
                    if (match) { facts.hasHumanMessage = true; [facts.lastHumanText] = match; }
                } else humanGap = !facts.hasHumanMessage;
            }
        } else {
            const first = offset;
            ({ offset, skipping } = await consumeRange(file, offset, size, facts, id, skipping));
            if (facts.missingOrigin) await recoverTurn(file, first, size, facts, id);
            modelGap &&= !facts.modelChosen;
            humanGap &&= !facts.hasHumanMessage;
        }
        const length = Math.min(offset, 96);
        return { stamp, identity, size, offset, skipping, anchor: await bytesAt(file, offset - length, length), facts, modelGap, humanGap };
    } finally { await file.close(); }
}
