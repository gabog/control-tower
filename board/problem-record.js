// Only these fields can cross the loopback connection for a board error. Never send a raw Error or its message.
const boardFiles = ["app.js", "app-update-view.js", "board-model.js", "board-updates.js", "command-search.js", "performance-view.js",
  "problem-record.js", "scroll-anchor.js", "settings.js", "sound-choice.js", "start-board.js", "timing-rows.js", "troubleshooting.js"];
const nativeFiles = ["main.mjs", "worker.mjs", "start-worker.mjs", "server.mjs", "alerts.mjs", "sounds.mjs",
  "notice-media.mjs", "window-state.mjs", "performance.mjs", "diagnostics.mjs", "troubleshooting.mjs", "app-updates.mjs", "update-releases.mjs", "windows-updates.mjs",
  "index.mjs", "deferred.mjs", "settings.mjs", "preferences.mjs", "timing.mjs", "cards.mjs", "events.mjs", "stores.mjs",
  "background.mjs", "relationships.mjs", "message-search.mjs", "actions.mjs", "ready-pulls.mjs", "pull-updates.mjs", "repository.mjs"];
const categories = new Map([["TypeError", "type-error"], ["RangeError", "range-error"], ["ReferenceError", "reference-error"],
  ["SyntaxError", "syntax-error"], ["URIError", "uri-error"], ["AggregateError", "aggregate-error"], ["Error", "error"]]);
const codes = ["EACCES", "EPERM", "ENOENT", "ENOSPC", "EDQUOT", "EIO", "EBUSY", "EEXIST", "EROFS", "EMFILE", "ENFILE",
  "ENOTDIR", "EISDIR", "EPIPE", "ETIMEDOUT", "ECONNREFUSED", "SQLITE_BUSY", "SQLITE_ERROR", "ERR_MODULE_NOT_FOUND"];
const lineNumber = n => Number.isSafeInteger(n) && n > 0 && n <= 1000000;

/** Reduces a stack to known app files and line numbers under the trusted app root. */
export function errorFacts(error, root, board = false) {
  const result = {};
  try {
    result.category = categories.get(error?.name) || "error";
    const code = error?.code, stack = error?.stack;
    if (codes.includes(code)) result.code = code;
    const frames = [];
    if (root && typeof stack === "string") {
      for (const frame of stack.slice(0, 16384).split("\n").slice(1)) {
        const match = /^\s*at (?:async )?(?:.*? \()?([^()]+):(\d+):\d+\)?\s*$/.exec(frame);
        if (!match || !lineNumber(+match[2])) continue;
        const source = match[1].replaceAll("\\", "/");
        if (!source.startsWith(root)) continue;
        const relative = source.slice(root.length);
        const file = relative.split("/").at(-1);
        if (board ? relative !== file || !boardFiles.includes(file) :
          !/^(?:launch|watch-sessions|open-session)\/[^/]+$/.test(relative) || !nativeFiles.includes(file)) continue;
        frames.push({ file, line: +match[2] });
        if (frames.length === 8) break;
      }
    }
    if (frames.length) result.frames = frames;
  } catch {
    // A rejected value can define a throwing name or stack getter.
    return { category: "error" };
  }
  return result;
}

/** Checks the optional error details again when reading local records or accepting board reports. */
export function validErrorFacts(record, board = false) {
  return (record.category === undefined || [...categories.values()].includes(record.category)) &&
    (record.code === undefined || codes.includes(record.code)) &&
    (record.frames === undefined || (Array.isArray(record.frames) && record.frames.length <= 8 &&
      record.frames.every(frame => frame && Object.keys(frame).length === 2 && lineNumber(frame.line) &&
        (board ? boardFiles : nativeFiles).includes(frame.file))));
}

/** Validates the entire board event, not just the fields the reader happens to use. */
export function validBoardProblem(input) {
  return !!input && ["board-error", "board-rejection"].includes(input.kind) &&
    Object.keys(input).every(key => ["kind", "category", "code", "frames"].includes(key)) && validErrorFacts(input, true);
}
