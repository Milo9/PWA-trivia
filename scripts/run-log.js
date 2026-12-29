// One JSON line per event of a checking run, for the dashboard
// (scripts/dashboard.js) to show live. Kept outside the repo, in
// ~/.offline-trivia/runs.jsonl (RUN_LOG overrides it, for tests). Logging
// never stops a run: a write that fails is ignored.

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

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
// files it will save before loading them: it throws if a live run has claimed one
// (unless both share it, see claim).
// A run counts as busy while its process is alive, even after run_end (a quality read's
// second look still saves). Windows reuses process ids, so a claiming run logs "exit" as
// it closes; one that was killed can't, and counts as gone once silent for 45 min
// (longer than any call).
const stateName = (file) => path.relative(path.join(__dirname, "..", "audit"), file).replace(/\\/g, "/");
function liveRuns(events = readEvents(20000), now = Date.now()) {
  const runs = new Map();
  for (const e of events) {
    if (!runs.has(e.run)) runs.set(e.run, { run: e.run, pid: e.pid, files: new Set() });
    const r = runs.get(e.run);
    r.last = e.ts;
    if (e.type === "run_start" || e.type === "exam_start" || e.type === "judge_start") { r.name = e.name; r.model = e.model; r.tool = e.tool; }
    if (e.type === "run_end" || e.type === "exam_end" || e.type === "judge_end" || e.type === "stop" || e.type === "error") r.ended = true;
    if (e.type === "exit") r.exited = true;
    if (e.type === "saving") e.files.forEach((f) => { r.files.add(f); r.shared = e.shared; });
  }
  return [...runs.values()].filter((r) => {
    if (r.exited || r.pid === process.pid || now - new Date(r.last) > 45 * 60 * 1000) return false;
    try { process.kill(r.pid, 0); return true; } catch (err) { return err.code === "EPERM"; }
  });
}

// A command that makes every save through changeFile() passes `shared`, naming what it does.
// Two such commands may run together unless `clash(the other's name)` says otherwise, or
// both have the same name; one that saves its own whole copy still has the file to itself.
let exitLogged = false;
// Windows can answer for a process that was killed, while a handle to it is open or its id is reused.
// Only its task list tells for sure; it takes a moment, so it is asked only before refusing.
function reallyRuns(pid) {
  if (process.platform !== "win32") return true;
  try { return /^"node\.exe"/im.test(execFileSync("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], { encoding: "utf8", timeout: 15000 })); } catch (e) { return true; }
}
function claim(files, { shared, clash = () => false, events, now } = {}) {
  const names = files.map(stateName);
  const blocks = (r) => !(shared && r.shared) || (shared !== "resolve" && r.shared === shared) || clash(r.shared);
  const other = liveRuns(events, now).find((r) => names.some((f) => r.files.has(f)) && blocks(r) && reallyRuns(r.pid));
  if (other) throw new Error(`audit/${names.find((f) => other.files.has(f))} is being saved by another run (${other.model || "no model"}, pid ${other.pid}), and saving it twice would lose work: wait for that run or stop it`);
  if (!exitLogged) process.on("exit", () => logEvent("exit"));
  exitLogged = true;
  logEvent("saving", { files: names, shared });
}

// Reads, changes and saves a file as one step that no other process can get in between.
// change() returns { text, result }. The lock is a file beside the run log, held for the
// moment of the save only; one older than 30 s was left by a process that was killed.
function changeFile(file, change) {
  const lock = path.join(path.dirname(LOG_FILE), `${stateName(file).replace(/[^\w.-]/g, "_")}.lock`);
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  for (const started = Date.now(); ;) {
    try { fs.closeSync(fs.openSync(lock, "wx")); break; } catch (e) {
      if (!["EEXIST", "EPERM", "EBUSY"].includes(e.code)) throw e;
      try { if (Date.now() - fs.statSync(lock).mtimeMs > 30000) { fs.unlinkSync(lock); continue; } } catch (gone) { /* just released */ }
      if (Date.now() - started > 60000) throw new Error(`could not lock ${stateName(file)} for a minute`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
  try {
    const { text, result } = change();
    fs.writeFileSync(`${lock}.new`, text); // written whole first, so a kill can't leave half a file
    fs.copyFileSync(`${lock}.new`, file);
    fs.unlinkSync(`${lock}.new`);
    return result;
  } finally { try { fs.unlinkSync(lock); } catch (e) { /* gone already */ } }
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
// `node scripts/run-log.js plan "2026-12-26 03:10" <pid> <what>`: tells the dashboard that the waiting process <pid>
// will start <what> then; `wakeup` in place of the pid when the session has a wake-up set and no process waits. A later plan for the same thing replaces it.
function plan(at, pid, what) {
  const t = new Date(at.replace(" ", "T"));
  if (!(t > 0) || !(Number(pid) || pid === "wakeup") || !what) throw new Error('plan "YYYY-MM-DD HH:MM" <pid|wakeup> <what>');
  logEvent("plan", { at: t.toISOString(), waiting: Number(pid) || null, what });
}
// The latest plan for each thing until it is due, and whether its process is still there to start it.
function plansNow(events, now = Date.now()) {
  const byWhat = new Map(events.filter((e) => e.type === "plan").map((e) => [e.what, e]));
  return [...byWhat.values()].filter((e) => new Date(e.at) > now).map((e) => {
    let waiting = true;
    try { if (e.waiting) process.kill(e.waiting, 0); } catch (err) { waiting = err.code === "EPERM"; }
    return { what: e.what, at: e.at, waiting };
  });
}
if (require.main === module) { if (process.argv[2] === "plan") plan(process.argv[3] || "", process.argv[4], process.argv.slice(5).join(" ")); else printLatest(Number(process.argv[2]) || 6); }

module.exports = { LOG_FILE, logEvent, readEvents, teeConsole, liveRuns, claim, changeFile, warnSameModel, plansNow };
