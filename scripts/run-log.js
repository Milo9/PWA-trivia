// One JSON line per event of a checking run, for the dashboard
// (scripts/dashboard.js) to show live. Kept outside the repo, in
// ~/.offline-trivia/runs.jsonl (RUN_LOG overrides it, for tests). Logging
// never stops a run: a write that fails is ignored.

const fs = require("fs");
const os = require("os");
const path = require("path");

const LOG_FILE = process.env.RUN_LOG || path.join(os.homedir(), ".offline-trivia", "runs.jsonl");
const runId = `${Date.now().toString(36)}-${process.pid}`;

function logEvent(type, fields = {}) {
  try {
    fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
    fs.appendFileSync(LOG_FILE, JSON.stringify({ ts: new Date().toISOString(), run: runId, pid: process.pid, type, ...fields }) + "\n");
  } catch (e) { /* the dashboard is a nicety */ }
}

// Copies everything the script prints (console.log/error/table) into the log
// as "out" events, line by line, for the dashboard's output window.
function teeConsole() {
  const util = require("util");
  for (const [name, stream] of [["log", "out"], ["info", "out"], ["error", "err"], ["warn", "err"]]) {
    const original = console[name].bind(console);
    console[name] = (...args) => {
      original(...args);
      for (const text of util.format(...args).split("\n")) logEvent("out", { stream, text });
    };
  }
}

// The last `max` events, oldest first.
function readEvents(max = 5000) {
  if (!fs.existsSync(LOG_FILE)) return [];
  const lines = fs.readFileSync(LOG_FILE, "utf8").split("\n").filter(Boolean).slice(-max);
  return lines.flatMap((l) => { try { return [JSON.parse(l)]; } catch (e) { return []; } });
}

module.exports = { LOG_FILE, logEvent, readEvents, teeConsole };
