#!/usr/bin/env node
// What can run now: each free model's calls left today, beside the work that is waiting.
// Look here before calling the day finished because one model is out. Read-only, no model calls.
//
//   npm run can-run
//   node scripts/can-run.js --plain     for a person: no commands, no START NOW lines
//   node scripts/can-run.js --wait [--every=10] [--not="<work>;<work>"]
//
// It ends with one START NOW line for each free model that suits waiting work. --wait looks every 10 minutes and
// ends as soon as there is such a line: run in the background, its end wakes the session, so nobody has to ask.
// --not leaves out work that is on hold.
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
function modelsLeft(usage, events, live, now = Date.now(), usedUp = []) {
  const last = new Map();
  for (const run of new Map(events.filter((e) => /_start$/.test(e.type)).map((e) => [e.run, e])).values())
    for (const e of events) if (e.run === run.run && ["batch", "stop", "error"].includes(e.type)) { const k = `${run.name} ${run.model}`; if (!last.has(k) || last.get(k).ts <= e.ts) last.set(k, e); }
  const rows = [];
  for (const [name, u] of Object.entries(usage)) {
    if (!u || !u.models) { rows.push({ name, model: "?", left: null, note: `no count: ${(u && (u.message || u.error)) || "no answer"}` }); continue; }
    for (const [model, v] of Object.entries(name === "openrouter" ? { ...Object.fromEntries(OPENROUTER.map((m) => [m, {}])), ...u.models } : u.models)) {
      const left = u.account ? u.account.left : (v.groq_said ? groqLeft(v.groq_said, now) : v.left);
      if (left === 0) usedUp.push(`${name} ${model}`);
      if (left === 0 || (left == null && !v.ok && !Object.values(SUITS).flat().includes(model))) continue; // used up, or untested and silent today
      const e = last.get(`${name} ${model}`), age = e && (now - new Date(e.ts)) / 60000, why = e && (e.reason || e.message || "");
      rows.push({ name, model, left: left ?? null, note: live.some((r) => !r.ended && r.name === name && r.model === model) ? "in use now"
        : e && e.type !== "batch" && age < BUSY_MIN ? `stopped ${Math.round(age)} min ago: ${/503|429|high demand/.test(why) ? "busy" : /no answer within/.test(why) ? "timed out" : /tokens per day/.test(why) ? "its words for the day are used up, though calls are left" : why.slice(0, 50)}` : "free" });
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

// The models that passed our tests for each kind of work, best first. A new kind of check needs a line here and
// one in waitingWork, or nobody is told that it is waiting.
const LITE31 = "gemini-3.1-flash-lite", LITE35 = "gemini-3.5-flash-lite", OSS = "openai/gpt-oss-120b", NEMOTRON = "nvidia/nemotron-3.5-super-vl-120b-a12b";
const PARTICLE = "particle-ai/particle-1:free", INTELLECT = "prime-intellect/intellect-4:free";
const WIKI_READERS = [LITE35, LITE31, NEMOTRON, PARTICLE, INTELLECT, "gemini-3.8-flash", "gemini-3.6-flash", "gemini-4-hydrogen", "gemini-helium"];
const SUITS = {
  "facts, first": [LITE31, LITE35], "facts, second": [OSS],
  "quality read, first": [LITE31], "quality read, second": [OSS],
  "difficulty, first": [LITE31], "reversed repeats": ["qwen/qwen3.8-27b", LITE31, LITE35],
  "Wikipedia, find articles": [OSS, LITE35], "Wikipedia, read": WIKI_READERS, "every option": [LITE31, LITE35, PARTICLE, "gemini-helium", "gemini-3.6-flash"],
};
// OpenRouter only counts models that were called today, so these are listed even when it names none.
const OPENROUTER = [PARTICLE, INTELLECT];
// What each reader needs, from its test (docs/auditing.md).
const SETTINGS = { [NEMOTRON]: "--batch=5 --jobs=2", [PARTICLE]: "--batch=20 --jobs=1", [INTELLECT]: "--batch=20 --jobs=1" }, SLOW = new Set(OPENROUTER);
// The Flash-Lites keep 20 calls for the checks after a ship; under 5 calls isn't worth a start.
const spare = (r) => r.left == null || r.left >= (r.model === LITE31 || r.model === LITE35 ? 21 : 5);

// One line per free model: the first waiting work that suits it. `work`: [what, count, command, {model: count}?].
function startNow(rows, work, not = []) {
  return rows.filter((r) => r.note === "free" && spare(r)).flatMap((r) => {
    const w = work.find(([what, , , each]) => !not.includes(what) && (SUITS[what] || []).includes(r.model) && (!each || each[r.model] > 0));
    return w ? [`START NOW: ${w[0]}, ${w[3] ? w[3][r.model] : w[1]} questions, on ${r.name} ${r.model}: ${SLOW.has(r.model) ? "ASK_TIMEOUT_S=180 " : ""}${w[2]} --provider=${r.name} --model=${r.model}${w[3] && SETTINGS[r.model] ? ` ${SETTINGS[r.model]}` : ""}`] : [];
  });
}

function waitingWork(live = []) {
  const facts = require("./second-opinion.js"), reads = require("./quality-read.js"), { loadChecks } = require("./health.js"), { mirrorsWaiting } = require("./dupe-hunt.js"), options = require("./option-check.js");
  const bank = facts.onlyPublic(facts.loadQuestions()), work = [], wiki = require("./wiki-check.js").waiting(bank, WIKI_READERS);
  for (const c of loadChecks()) work.push([`${c.name}, first`, bank.filter((q) => !c.current(q)).length, `node scripts/${c.command} run`]);
  const state = reads.loadState(), dir = path.join(__dirname, "..", "audit", "fact-recheck");
  work.push(["quality read, second", bank.filter((q) => reads.readAsIs(state, q) && !reads.rereadAsIs(state, q)).length, "node scripts/quality-read.js run --reread"]);
  const again = fs.readdirSync(dir).map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")));
  work.push(["facts, second", bank.filter((q) => !again.some((s) => facts.checkedAsIs({ checked: s.checked || {} }, q))).length, "node scripts/second-opinion.js run --recheck"]);
  work.push(["reversed repeats", mirrorsWaiting(bank), "node scripts/dupe-hunt.js run --mirror"]);
  if (wiki) {
    // Only one run at a time may look for articles.
    if (!live.some((r) => !r.ended && r.tool === "wiki-find")) work.push(["Wikipedia, find articles", wiki.find, "node scripts/wiki-check.js find --ids-file=<ids.txt>"]);
    work.push(["Wikipedia, read", Math.max(...Object.values(wiki.read)), "node scripts/wiki-check.js run", wiki.read]);
  }
  work.push(["every option", options.unread(bank).length, "node scripts/option-check.js run"]);
  return work.filter(([, count]) => count);
}

const usageOf = (provider) => new Promise((resolve) => {
  let script;
  try { script = require("./second-opinion.js").freeAgentScript(); } catch (e) { return resolve({ error: e.message }); }
  execFile(process.env.FREE_AGENT_PYTHON || "python", [script, "usage", "--provider", provider], { timeout: 20000 }, (err, out) => {
    try { resolve(JSON.parse(out)); } catch (e) { resolve({ error: err ? err.message.split("\n")[0] : "no answer" }); }
  });
});

async function look(not, plain) {
  const usage = Object.fromEntries(await Promise.all(PROVIDERS.map(async (p) => [p, await usageOf(p)])));
  const events = readEvents(50000), live = liveRuns(events);
  const usedUp = [], rows = modelsLeft(usage, events, live, Date.now(), usedUp);
  console.log("Free models with calls left today:");
  for (const r of rows) console.log(`  ${`${r.name} ${r.model}`.padEnd(54)}${r.left == null ? "no limit known" : `${r.left} left`.padEnd(14)}  ${r.note}`);
  if (usedUp.length) console.log(`Used up for now: ${usedUp.join(", ")}`);
  const work = waitingWork(live), drafts = openDrafts(path.join(os.homedir(), ".offline-trivia", "drafts"));
  console.log("\nWaiting to be done:");
  for (const [what, count, command] of work) console.log(`  ${what.padEnd(24)}${String(count).padStart(6)} questions${plain ? "" : `  ${command}`}`);
  for (const d of drafts) console.log(`  ${"draft".padEnd(24)}${String(d.left).padStart(6)} of ${d.total} subjects  ${d.name}`);
  if (!work.length && !drafts.length) console.log("  nothing");
  const start = startNow(rows, work, not);
  if (plain) return console.log(start.length ? "\nSome of this can run now. The agents start it; there is nothing to do here." : work.length ? "\nNothing can run now: no suitable free model has calls to spare." : drafts.length ? "\nOnly unfinished drafts are waiting. The agents go on with them; there is nothing to do here." : "\nNothing is waiting, so nothing needs to run.");
  console.log(`\n${start.join("\n") || "Nothing to start: no free model that suits the waiting work has calls to spare."}`);
  return start.length > 0;
}

async function main() {
  const opt = (k) => (process.argv.find((a) => a.startsWith(`--${k}=`)) || "").split("=").slice(1).join("=");
  const not = opt("not").split(";").filter(Boolean), log = console.log;
  if (!process.argv.includes("--wait")) return look(not, process.argv.includes("--plain"));
  for (let said; ; await new Promise((r) => setTimeout(r, (+opt("every") || 10) * 60000))) {
    said = []; console.log = (s) => said.push(s);
    let found = false;
    try { found = await look(not); } catch (e) { said = [`can-run failed: ${e.message}`]; found = true; } finally { console.log = log; }
    if (found) return console.log(said.join("\n"));
  }
}

module.exports = { modelsLeft, openDrafts, startNow };
if (require.main === module) main().catch((e) => { console.error(e.message); process.exit(1); });
