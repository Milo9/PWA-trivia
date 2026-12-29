#!/usr/bin/env node
// A live page for watching the checking runs: npm run dashboard, then open
// http://localhost:8795. It reads the run log (scripts/run-log.js), the free
// models' call counts (the free-agent runner's `usage`), and the quality
// read's state. Read-only: it never starts or stops a run. localhost only.

const http = require("http");
const fs = require("fs");
const path = require("path");
const os = require("os");
const { execFile } = require("child_process");
const { readEvents, plansNow, LOG_FILE } = require("./run-log.js");
const { loadQuestions, freeAgentScript } = require("./second-opinion.js");
const { loadState, readAsIs } = require("./quality-read.js");
const checkHistory = require("./check-history.js");
const wiki = require("./wiki-check.js");

const PORT = Number(process.argv[2] || 8795);
const PAGE = path.join(__dirname, "dashboard.html");
const STATE_FILE = path.join(__dirname, "..", "audit", "quality-read.json");

// Cached so a page left open doesn't spawn Python or reread 23,000 questions every few seconds.
const cache = {};
async function cached(key, ms, make) {
  const c = cache[key];
  if (c && Date.now() - c.at < ms) return c.value;
  if (c && c.pending) return c.value;
  cache[key] = { ...(c || {}), pending: true };
  try { cache[key] = { value: await make(), at: Date.now() }; }
  catch (e) { cache[key] = { value: { error: e.message }, at: Date.now() }; }
  return cache[key].value;
}

const usage = (provider) => new Promise((resolve) => {
  let script;
  try { script = freeAgentScript(); } catch (e) { return resolve({ error: e.message }); }
  execFile(process.env.FREE_AGENT_PYTHON || "python", [script, "usage", "--provider", provider], { timeout: 20000 }, (err, out) => {
    try { const u = JSON.parse(out); resolve(u.error ? { ...u, error: u.message || u.error } : u); } catch (e) { resolve({ error: err ? err.message : "no answer" }); }
  });
});

// Codex's monthly allowance, from a local reader script whose path is in
// ~/.offline-trivia/codex-allowance.txt (it prints the rate-limit JSON, then a "now" line).
const codexUsage = () => new Promise((resolve) => {
  const file = path.join(os.homedir(), ".offline-trivia", "codex-allowance.txt");
  if (!fs.existsSync(file)) return resolve({ error: `no Codex reader: put its path in ${file}` });
  execFile(process.env.FREE_AGENT_PYTHON || "python", [fs.readFileSync(file, "utf8").trim()], { timeout: 40000 }, (err, out) => {
    try { const j = JSON.parse(out.slice(0, out.lastIndexOf("}") + 1)); resolve({ usedPercent: j.primary.usedPercent, resetsAt: j.primary.resetsAt * 1000, plan: j.planType }); }
    catch (e) { resolve({ error: err ? err.message : "unreadable answer" }); }
  });
});

// This PC: what LM Studio has loaded (lms ps --json), free RAM, and the card's memory (nvidia-smi).
// Either tool missing just leaves its part out.
// The answer being written now: LM Studio's server log prints "n_gen = <tokens>, tg = <speed> t/s"
// every 3 s during a call. Only the newest log's last 64 KB is read.
function lastGeneration() {
  try {
    const root = path.join(os.homedir(), ".lmstudio", "server-logs");
    const month = fs.readdirSync(root).sort().pop(), dir = path.join(root, month), file = path.join(dir, fs.readdirSync(dir).sort().pop());
    const size = fs.statSync(file).size, fd = fs.openSync(file, "r"), buf = Buffer.alloc(Math.min(size, 65536));
    fs.readSync(fd, buf, 0, buf.length, size - buf.length); fs.closeSync(fd);
    const lines = buf.toString("utf8").split("\n").filter((l) => /n_gen =/.test(l));
    const m = (lines.pop() || "").match(/^\[([\d-]+ [\d:]+)\].*n_gen =\s*(\d+), tg =\s*([\d.]+) t\/s/);
    return m ? { at: new Date(m[1].replace(" ", "T")).toISOString(), tokens: Number(m[2]), perSec: Number(m[3]) } : null;
  } catch (e) { return null; }
}

const run = (cmd, args) => new Promise((resolve) => execFile(cmd, args, { timeout: 10000 }, (err, out) => resolve(err ? null : out)));
async function localState() {
  const lms = fs.existsSync(path.join(os.homedir(), ".lmstudio", "bin", "lms.exe")) ? path.join(os.homedir(), ".lmstudio", "bin", "lms.exe") : "lms";
  const [ps, gpu] = await Promise.all([run(lms, ["ps", "--json"]), run("nvidia-smi", ["--query-gpu=name,memory.total,memory.used", "--format=csv,noheader,nounits"])]);
  let models = null;
  try { models = JSON.parse(ps).map((m) => ({ id: m.identifier, status: m.status, context: m.contextLength, gb: m.sizeBytes / 1e9, queued: m.queued })); } catch (e) {}
  const card = gpu && gpu.trim().split(",").map((x) => x.trim());
  return { models, gen: lastGeneration(), ramFreeGb: os.freemem() / 2 ** 30, ramTotalGb: os.totalmem() / 2 ** 30,
    gpu: card && card.length === 3 ? { name: card[0], totalGb: Number(card[1]) / 1024, usedGb: Number(card[2]) / 1024 } : null };
}

// Changes when any question file does: an edit makes a question unchecked again.
const QUESTIONS = path.join(__dirname, "..", "data", "questions");
const questionStamp = () => fs.readdirSync(QUESTIONS).map((f) => fs.statSync(path.join(QUESTIONS, f)).mtimeMs).join(",");

function coverage() {
  const stamp = `${fs.statSync(STATE_FILE).mtimeMs} ${questionStamp()}`;
  if (cache.cov && cache.cov.stamp === stamp) return cache.cov.value;
  const questions = loadQuestions(), state = loadState(), byId = new Map(questions.map((q) => [q.id, q]));
  const read = questions.filter((q) => readAsIs(state, q));
  const models = {};
  for (const q of read) { const m = state.checked[q.id].split(" ")[3] || "?"; models[m] = (models[m] || 0) + 1; }
  const leads = Object.entries(state.leads).map(([id, l]) => {
    const q = byId.get(id);
    return { id, ...l, question: q && q.question, options: q && q.options, answer: q && q.answer };
  });
  const value = { total: questions.length, read: read.length, byModel: models, leads, resolved: state.resolved.length };
  cache.cov = { stamp, value };
  return value;
}

// How far the whole Wikipedia check is: counted again only when it has saved something or a question changed.
function wikiProgress() {
  const stamp = wiki.progressStamp() + questionStamp();
  if (cache.wiki?.stamp !== stamp) cache.wiki = { stamp, value: wiki.progress(loadQuestions()) };
  return cache.wiki.value;
}

// The cumulative record of checks. The bank day by day comes from git alone and takes 4 s: counted again only after a
// commit. The table of checks takes 1 s: again when an audit or question file changed, but at most once a minute,
// because a run saves its file every few seconds (rebuilding each time froze the page).
const CHECKS_EVERY = 60000;
function history() {
  const audit = path.join(__dirname, "..", "audit");
  const files = fs.readdirSync(audit, { recursive: true }).filter((f) => String(f).endsWith(".json"));
  let head = "";
  try { head = fs.readFileSync(path.join(__dirname, "..", ".git", "HEAD"), "utf8"); const ref = head.match(/ref: (.*)/); if (ref) head = fs.readFileSync(path.join(__dirname, "..", ".git", ref[1].trim()), "utf8"); } catch (e) { /* no git */ }
  if (cache.days?.head !== head) cache.days = { head, value: checkHistory.bankHistory() };
  const stamp = head + questionStamp() + files.map((f) => fs.statSync(path.join(audit, f)).mtimeMs).join(",");
  if (cache.checks?.stamp !== stamp && !(Date.now() - cache.checks?.at < CHECKS_EVERY)) cache.checks = { stamp, value: checkHistory.summary(), at: Date.now() };
  return { checks: cache.checks.value, days: cache.days.value };
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };

// The run log for the page, and which of its processes are still alive.
function runsNow() {
  // Printed lines are most of the log: keep the newest 400 of them, and every other event.
  const all = readEvents(50000), outs = all.filter((e) => e.type === "out").slice(-400);
  const events = [...all.filter((e) => e.type !== "out"), ...outs].sort((a, b) => (a.ts < b.ts ? -1 : a.ts > b.ts ? 1 : 0));
  // Every kind of start: a kind left out here shows as "no summary" while it is still working.
  const pids = [...new Set(events.filter((e) => /_start$/.test(e.type)).map((e) => e.pid))];
  return { events, plans: plansNow(events), alive: Object.fromEntries(pids.map((p) => {
    // Windows reuses process ids: a run silent for over 45 min (longer than any call's time limit) is gone.
    const last = events.filter((e) => e.pid === p).pop();
    return [p, alive(p) && !!last && Date.now() - new Date(last.ts) < 45 * 60 * 1000];
  })) };
}

// Earlier printed lines of some runs, for the page's console: the newest `max` up to a time.
function olderOutput(runs, before, max = 400) {
  const outs = readEvents(200000).filter((e) => e.type === "out" && runs.includes(e.run) && (!before || e.ts <= before));
  return { lines: outs.slice(-max), more: outs.length > max };
}

async function snapshot() {
  const [local, gemini, openrouter, groq, nvidia, claude, codex] = await Promise.all([cached("local", 5000, localState), cached("gemini", 30000, () => usage("gemini")), cached("openrouter", 30000, () => usage("openrouter")), cached("groq", 30000, () => usage("groq")), cached("nvidia", 30000, () => usage("nvidia")),
    cached("claude", 30000, () => usage("claude")), cached("codex", 120000, codexUsage)]);
  let cov;
  try { cov = coverage(); } catch (e) { cov = { error: e.message }; }
  let hist;
  try { hist = history(); } catch (e) { hist = { error: e.message }; }
  let wikiNow = null;
  try { wikiNow = wikiProgress(); } catch (e) { wikiNow = { error: e.message }; }
  return { now: new Date().toISOString(), page: fs.statSync(PAGE).mtimeMs, wiki: wikiNow, log: LOG_FILE, ...runsNow(), usage: { local, gemini, openrouter, groq, nvidia, claude, codex }, coverage: cov, history: hist };
}

const server = http.createServer(async (req, res) => {
  try {
    if (req.url === "/api/state") {
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      return res.end(JSON.stringify(await snapshot()));
    }
    if (req.url.startsWith("/api/output?")) {
      const q = new URL(req.url, "http://localhost").searchParams;
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      return res.end(JSON.stringify(olderOutput((q.get("runs") || "").split(","), q.get("before"))));
    }
    if (req.url === "/" || req.url === "/index.html") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      return res.end(fs.readFileSync(PAGE));
    }
    res.writeHead(404); res.end("not found");
  } catch (e) { res.writeHead(500); res.end(e.message); }
});

if (require.main === module) {
  server.listen(PORT, "localhost", () => console.log(`Dashboard: http://localhost:${PORT}  (Ctrl+C to stop)`));
}

module.exports = { snapshot, runsNow, olderOutput, coverage, history, server };
