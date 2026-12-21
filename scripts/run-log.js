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

// Every checking script loads its audit/ state file once and saves it whole, so two of
// them on one file would each wipe out the other's work. A script calls claim() with the
// files it will save before loading them: it throws if a live run has claimed one.
// A run counts as busy while its process is alive, even after run_end (a quality read's
// second look still saves). Windows reuses process ids, so one silent for 45 min
// (longer than any call) is gone.
const stateName = (file) => path.relative(path.join(__dirname, "..", "audit"), file).replace(/\\/g, "/");
function liveRuns(events = readEvents(20000), now = Date.now()) {
  const runs = new Map();
  for (const e of events) {
    if (!runs.has(e.run)) runs.set(e.run, { run: e.run, pid: e.pid, files: new Set() });
    const r = runs.get(e.run);
    r.last = e.ts;
    if (e.type === "run_start" || e.type === "exam_start" || e.type === "judge_start") { r.name = e.name; r.model = e.model; }
    if (e.type === "run_end" || e.type === "exam_end" || e.type === "judge_end" || e.type === "stop" || e.type === "error") r.ended = true;
    if (e.type === "saving") e.files.forEach((f) => r.files.add(f));
  }
  return [...runs.values()].filter((r) => {
    if (r.pid === process.pid || now - new Date(r.last) > 45 * 60 * 1000) return false;
    try { process.kill(r.pid, 0); return true; } catch (err) { return err.code === "EPERM"; }
  });
}

function claim(files, events, now) {
  const names = files.map(stateName);
  const other = liveRuns(events, now).find((r) => names.some((f) => r.files.has(f)));
  if (other) throw new Error(`audit/${names.find((f) => other.files.has(f))} is being saved by another run (${other.model || "no model"}, pid ${other.pid}), and saving it twice would lose work: wait for that run or stop it`);
  logEvent("saving", { files: names });
}

// The free-agent runner mostly lets one call per model through at a time, so a second
// run on the same model only queues, and slows the first.
function warnSameModel({ name, model }, events, now) {
  const other = liveRuns(events, now).find((r) => !r.ended && r.name === name && r.model === model);
  if (other) console.error(`Another run (pid ${other.pid}) is using ${model}: the two may only take turns, and time out waiting. A different model would run alongside it.`);
  return !!other;
}

// `node scripts/run-log.js [count]`: the latest runs, newest first, and how each one ended.
function printLatest(count) {
  const events = readEvents(50000), live = new Set(liveRuns(events).map((r) => r.run)), runs = new Map();
  for (const e of events) { if (!runs.has(e.run)) runs.set(e.run, []); runs.get(e.run).push(e); }
  const started = [...runs].filter(([, ev]) => ev.some((e) => /^(run|exam|judge)_start$/.test(e.type))).slice(-count).reverse();
  for (const [id, ev] of started) {
    const start = ev.find((e) => /_start$/.test(e.type)), end = ev.find((e) => /_end$/.test(e.type)), stop = ev.filter((e) => e.type === "stop" || e.type === "error").pop();
    const last = ev[ev.length - 1], batch = ev.filter((e) => e.type === "batch").pop(), time = (ts) => new Date(ts).toLocaleString();
    const state = stop ? `STOPPED ${time(stop.ts)}: ${String(stop.reason || stop.message).slice(0, 120)}` : end ? `finished ${time(end.ts)}` : live.has(id) ? `running, last sign of life ${time(last.ts)}` : `DIED without a summary after ${time(last.ts)}`;
    const what = start.type === "exam_start" ? "exam" : start.type === "judge_start" ? "judge" : start.tool || (start.check === "fact" ? "fact check" : "run");
    console.log(`${what} on ${start.model}: ${batch ? `${batch.done} of ${batch.todo}, ${batch.totalFlagged} flagged, ` : ""}${state}`);
  }
}
if (require.main === module) printLatest(Number(process.argv[2]) || 6);

module.exports = { LOG_FILE, logEvent, readEvents, teeConsole, liveRuns, claim, warnSameModel };
