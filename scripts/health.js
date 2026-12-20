#!/usr/bin/env node
// One view of how well the question bank is checked. Reads the state files in
// audit/; changes nothing except `recheck-done`.
//
//   npm run health                              # the whole report
//   node scripts/health.js changed              # new or edited questions missing a check (ship prints this)
//   node scripts/health.js recheck [--by=YYYY-MM-DD]   # time-sensitive questions due for another look
//   node scripts/health.js recheck-done <id> ...       # looked up today and still right
//
// Time-sensitive questions come due RECHECK_DAYS after they were last looked up
// (audit/recheck.json), or failing that after their blind fact check.

const fs = require("fs");
const path = require("path");
const facts = require("./second-opinion.js");
const grades = require("./grade-difficulty.js");
const reads = require("./quality-read.js");
const { qualityLeads, needlessAsOf } = require("./quality-leads.js");

const ROOT = path.join(__dirname, "..");
const RECHECK_FILE = path.join(ROOT, "audit", "recheck.json");
const RECHECK_DAYS = 365;

const loadJson = (file, fallback) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : fallback);

// The one list of checks every question should have. Add a new sweep here and
// the report and the ship warning both pick it up.
function loadChecks() {
  const factState = facts.loadState(), gradeState = grades.loadState(), readState = reads.loadState();
  return [
    { name: "facts", command: "second-opinion.js", current: (q) => facts.checkedAsIs(factState, q), ever: (q) => !!factState.checked[q.id] },
    { name: "difficulty", command: "grade-difficulty.js", current: (q) => grades.gradeOf(gradeState, q) !== null, ever: (q) => !!gradeState[q.id] },
    { name: "quality read", command: "quality-read.js", current: (q) => reads.readAsIs(readState, q), ever: (q) => !!readState.checked[q.id] },
  ];
}

const DATED = /\bas of\b|\bcurrent(ly)?\b|\bmost recent\b|\blatest\b|\bto date\b/i;
const isTimeSensitive = (q) => DATED.test(q.question) && !needlessAsOf(q);

// "YYYY-MM-DD" a question is due for another look, or null if never looked up as it stands.
function recheckDue(q, recheck, factState) {
  const hash = facts.contentHash(q);
  const last = [recheck[q.id], factState.checked[q.id]].map((e) => (e || "").split(" ")).find(([h]) => h === hash);
  if (!last) return null;
  return new Date(Date.parse(last[1]) + RECHECK_DAYS * 86400000).toISOString().slice(0, 10);
}

function dueBy(questions, by) {
  const recheck = loadJson(RECHECK_FILE, {}), factState = facts.loadState();
  return questions.filter(isTimeSensitive).map((q) => ({ q, due: recheckDue(q, recheck, factState) })).filter(({ due }) => !due || due <= by);
}

// Questions whose text differs from the last commit, or that are new.
function changedQuestions(questions, committed) {
  return questions.filter((q) => committed.get(q.id) !== facts.contentHash(q));
}

function printChanged() {
  const changed = changedQuestions(facts.loadQuestions(), facts.hashesAt("HEAD"));
  if (!changed.length) return;
  const open = loadChecks().map((c) => ({ ...c, ids: changed.filter((q) => !c.current(q)).map((q) => q.id) })).filter((c) => c.ids.length);
  if (!open.length) return;
  console.log(`\nNote: ${changed.length} new or edited question(s) still need checks. After this push (the checks only take public text):`);
  for (const c of open) console.log(`  ${c.name}: node scripts/${c.command} run ${c.ids.length <= 40 ? `--ids=${c.ids.join(",")}` : `  # ${c.ids.length} questions`}`);
}

function report() {
  const questions = facts.loadQuestions(), total = questions.length, pct = (n) => `${((100 * n) / total).toFixed(n === total ? 0 : 1)}%`;
  console.log(`${total} questions\n\nChecked as they stand:`);
  for (const c of loadChecks()) {
    const now = questions.filter(c.current).length, ever = questions.filter((q) => !c.current(q) && c.ever(q)).length;
    console.log(`  ${c.name.padEnd(14)}${pct(now).padStart(6)}  ${now} current, ${ever} edited or outdated since, ${total - now - ever} never`);
  }
  const progress = loadJson(path.join(ROOT, "audit", "progress.json"), null);
  if (progress) console.log(`  ${"chunk audit".padEnd(14)}pass ${progress.pass}: ${progress.chunks.filter((c) => c.status === "done").length} of ${progress.chunks.length} chunks done`);

  const factState = facts.loadState(), readState = reads.loadState(), ok = loadJson(path.join(ROOT, "audit", "quality-ok.json"), {});
  const tally = (list) => { const t = {}; for (const x of list) t[x] = (t[x] || 0) + 1; return Object.entries(t).map(([k, n]) => `${k} ${n}`).join(", ") || "none"; };
  const { openLeads } = require("./quality-leads.js");
  console.log(`\nOpen leads to read:`);
  console.log(`  facts         ${tally(Object.values(factState.leads).map((l) => l.kind))}`);
  console.log(`  quality read  ${tally(Object.values(readState.leads).map((l) => l.flaw))}`);
  console.log(`  word rules    ${tally(questions.flatMap((q) => openLeads(q, ok, facts.contentHash(q))).map((l) => l.type))}`);

  const gradeState = grades.loadState(), noIdea = grades.loadNoIdea(), levels = [0, 0, 0, 0, 0];
  for (const q of questions) { const g = grades.gradeOf(gradeState, q, noIdea); if (g) levels[g - 1]++; }
  console.log(`\nDifficulty, level 1 to 5: ${levels.join(" / ")} (${Object.keys(noIdea).filter((id) => grades.isMarked(noIdea, id)).length} set by a player's "no idea")`);

  const sensitive = questions.filter(isTimeSensitive), now = facts.today(), dates = dueBy(sensitive, "9999").map((x) => x.due || now).sort();
  console.log(`Time-sensitive: ${sensitive.length}, of which ${dueBy(sensitive, now).length} due for a recheck now${dates.length ? `; next due ${dates.find((d) => d > now) || "now"}` : ""}`);
}

function main() {
  const [command = "report", ...rest] = process.argv.slice(2);
  if (command === "report") report();
  else if (command === "changed") printChanged();
  else if (command === "recheck") {
    const by = (rest.find((a) => a.startsWith("--by=")) || `--by=${facts.today()}`).slice(5), due = dueBy(facts.loadQuestions(), by);
    for (const { q, due: date } of due) console.log(`${q.id} (due ${date || "now"}) ${q.question} -> ${q.answer}`);
    console.log(`${due.length} due by ${by}`);
  } else if (command === "recheck-done") {
    const byId = new Map(facts.loadQuestions().map((q) => [q.id, q])), unknown = rest.filter((id) => !byId.has(id));
    if (!rest.length || unknown.length) throw new Error(rest.length ? `no such question: ${unknown.join(", ")}` : "usage: recheck-done <id> [<id> ...]");
    const recheck = loadJson(RECHECK_FILE, {});
    for (const id of rest) recheck[id] = `${facts.contentHash(byId.get(id))} ${facts.today()}`;
    fs.writeFileSync(RECHECK_FILE, JSON.stringify(recheck, null, 1) + "\n");
  } else throw new Error("usage: health.js [report|changed|recheck|recheck-done] (see the top of this file)");
}

if (require.main === module) {
  try { main(); } catch (e) { console.error(e.message); process.exit(1); }
}

module.exports = { isTimeSensitive, recheckDue, changedQuestions, RECHECK_DAYS };
