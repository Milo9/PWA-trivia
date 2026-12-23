#!/usr/bin/env node
// What can run now: each free model's calls left today, beside the work that is waiting.
// Look here before calling the day finished because one model is out. Read-only, no model calls.
//
//   npm run can-run
//
// Which model suits which check is in docs/auditing.md; which ones draft well, in docs/adding-questions.md.

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");
const { readEvents, liveRuns } = require("./run-log.js");

const BUSY_MIN = 60, PROVIDERS = ["gemini", "openrouter", "groq", "nvidia"];

// Groq's count is as old as its last answer, and its day rolls: calls come back evenly until
// full_again_in_s has passed. dashboard.html counts it the same way.
function groqLeft(g, now) {
  if (!g.at || !g.full_again_in_s) return g.requests_left;
  const age = (now - new Date(g.at)) / 1000, gone = g.requests_per_day - g.requests_left;
  return Math.min(g.requests_per_day, g.requests_left + Math.floor((gone * age) / g.full_again_in_s));
}

// One row per model that can still be called. `events` tell which are in use or were busy lately.
function modelsLeft(usage, events, live, now = Date.now()) {
  const last = new Map();
  for (const run of new Map(events.filter((e) => /_start$/.test(e.type)).map((e) => [e.run, e])).values())
    for (const e of events) if (e.run === run.run && ["batch", "stop", "error"].includes(e.type)) { const k = `${run.name} ${run.model}`; if (!last.has(k) || last.get(k).ts <= e.ts) last.set(k, e); }
  const rows = [];
  for (const [name, u] of Object.entries(usage)) {
    if (!u || !u.models) { rows.push({ name, model: "?", left: null, note: `no count: ${(u && u.error) || "no answer"}` }); continue; }
    for (const [model, v] of Object.entries(u.models)) {
      const left = u.account ? u.account.left : (v.groq_said ? groqLeft(v.groq_said, now) : v.left);
      if (left === 0 || (left == null && !v.ok)) continue; // used up, or it has never answered today
      const e = last.get(`${name} ${model}`), age = e && (now - new Date(e.ts)) / 60000, why = e && (e.reason || e.message || "");
      rows.push({ name, model, left: left ?? null, note: live.some((r) => !r.ended && r.name === name && r.model === model) ? "in use now"
        : e && e.type !== "batch" && age < BUSY_MIN ? `stopped ${Math.round(age)} min ago: ${/503|429|high demand/.test(why) ? "busy" : /no answer within/.test(why) ? "timed out" : why.slice(0, 50)}` : "free" });
    }
  }
  return rows;
}

// Drafts whose subject list isn't finished: <name>.topics.txt against <name>.progress.json.
// One untouched for a day was given up, or its subjects went to another list.
function openDrafts(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith(".topics.txt"))
    .filter((f) => [f, f.replace(/\.topics\.txt$/, ".progress.json")].some((x) => fs.existsSync(path.join(dir, x)) && Date.now() - fs.statSync(path.join(dir, x)).mtimeMs < 86400000)).map((f) => {
    const file = path.join(dir, f), saved = file.replace(/\.topics\.txt$/, ".progress.json");
    const topics = fs.readFileSync(file, "utf8").split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#")).map((l) => l.split("|")[0].trim());
    const done = fs.existsSync(saved) ? JSON.parse(fs.readFileSync(saved, "utf8")) : {};
    return { name: f.replace(/\.topics\.txt$/, ""), total: topics.length, left: topics.filter((t) => !done[t]).length };
  }).filter((d) => d.left);
}

function waitingWork() {
  const facts = require("./second-opinion.js"), reads = require("./quality-read.js"), { loadChecks } = require("./health.js");
  const bank = facts.loadQuestions(), work = [];
  for (const c of loadChecks()) work.push([`${c.name}, first`, bank.filter((q) => !c.current(q)).length, `node scripts/${c.command} run`]);
  const state = reads.loadState(), dir = path.join(__dirname, "..", "audit", "fact-recheck");
  work.push(["quality read, second", bank.filter((q) => reads.readAsIs(state, q) && !reads.rereadAsIs(state, q)).length, "node scripts/quality-read.js run --reread"]);
  const again = fs.readdirSync(dir).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")));
  work.push(["facts, second", bank.filter((q) => !again.some((s) => facts.checkedAsIs({ checked: s.checked || {} }, q))).length, "node scripts/second-opinion.js run --recheck"]);
  return work.filter(([, count]) => count);
}

const usageOf = (provider) => new Promise((resolve) => {
  let script;
  try { script = require("./second-opinion.js").freeAgentScript(); } catch (e) { return resolve({ error: e.message }); }
  execFile(process.env.FREE_AGENT_PYTHON || "python", [script, "usage", "--provider", provider], { timeout: 20000 }, (err, out) => {
    try { resolve(JSON.parse(out)); } catch (e) { resolve({ error: err ? err.message.split("\n")[0] : "no answer" }); }
  });
});

async function main() {
  const usage = Object.fromEntries(await Promise.all(PROVIDERS.map(async (p) => [p, await usageOf(p)])));
  const events = readEvents(50000), live = liveRuns(events);
  console.log("Free models with calls left today:");
  for (const r of modelsLeft(usage, events, live)) console.log(`  ${`${r.name} ${r.model}`.padEnd(54)}${r.left == null ? "no limit known" : `${r.left} left`.padEnd(14)}  ${r.note}`);
  const work = waitingWork(), drafts = openDrafts(path.join(os.homedir(), ".offline-trivia", "drafts"));
  console.log("\nWaiting to be done:");
  for (const [what, count, command] of work) console.log(`  ${what.padEnd(24)}${String(count).padStart(6)} questions  ${command}`);
  for (const d of drafts) console.log(`  ${"draft".padEnd(24)}${String(d.left).padStart(6)} of ${d.total} subjects  ${d.name}`);
  if (!work.length && !drafts.length) console.log("  nothing");
}

module.exports = { modelsLeft, openDrafts };
if (require.main === module) main().catch((e) => { console.error(e.message); process.exit(1); });
