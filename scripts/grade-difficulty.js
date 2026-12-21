#!/usr/bin/env node
// Grades how many ordinary players would know each question, from 1 (easy) to
// 5 (expert), by asking another model. Only question text and options are sent.
//
//   node scripts/grade-difficulty.js run [--limit=1000]
//   node scripts/grade-difficulty.js no-idea <id> [<id> ...]  # a player had no idea: level 5
//   node scripts/grade-difficulty.js no-idea                   # review the marks, with the model's own grades
//   node scripts/grade-difficulty.js no-idea --remove <id> ... # back to the model's grade, and stays removed
//   node scripts/grade-difficulty.js status                 # spread by level and category
//   node scripts/grade-difficulty.js list --level=5 [--category=<id>] [--limit=50]
//   node scripts/grade-difficulty.js run --recheck --provider=<p> --model=<m>   # a second grader, recorded apart
//   node scripts/grade-difficulty.js compare --model=<m> [--gap=2]              # where it differs from the app's grades
//   node scripts/grade-difficulty.js settle --second=<m> --third=<m>            # far apart: take the middle of three
//
// Grades are in audit/difficulty.json, as "<content hash> <level> <date>
// <model> v<rubric version>". A question is graded again only if it was edited, so an interrupted
// run just continues; `--ids=a,b` grades only those, `--since=<commit>` only what changed since. See docs/auditing.md for how the grades were checked.

const fs = require("fs");
const path = require("path");
const { MODEL, askModel, useProvider, currentProvider, loadQuestions, onlyPublic, idsFrom, sha, today, shownOptions, contentHash } = require("./second-opinion.js");
const { claim, warnSameModel } = require("./run-log.js");

const MAIN_FILE = path.join(__dirname, "..", "audit", "difficulty.json");
// `--recheck` grades with another model into audit/difficulty-recheck/<model>.json,
// leaving the grades the app uses alone; `compare` then shows where the two disagree.
const RECHECK_DIR = path.join(__dirname, "..", "audit", "difficulty-recheck");
let STATE_FILE = MAIN_FILE, BY = MODEL;
// 100 per call at low effort graded as well as 50 at medium, for 40% fewer tokens.
// id -> date, or "removed <date>" (kept, or the next feedback-pull would add
// the mark again from the database). A player's 🤷 always means level 5, whatever the model says and
// however the question is edited later. `npm run feedback-pull` adds these.
const NO_IDEA_FILE = path.join(__dirname, "..", "audit", "no-idea.json");
let BATCH = 100;
const EFFORT = "low";
// Raise after changing RUBRIC: every question then needs a new grade. Grades
// with no version were given by version 1.
const RUBRIC_VERSION = 1;

// Grade only: asking for a "how many would know" figure as well made the model
// put the wrong one in each field and spoiled whole batches.
const SCHEMA = {
  type: "object", additionalProperties: false, required: ["results"],
  properties: { results: { type: "array", items: {
    type: "object", additionalProperties: false, required: ["n", "grade"],
    properties: { n: { type: "integer" }, grade: { type: "integer", enum: [1, 2, 3, 4, 5] } },
  } } },
};

const RUBRIC = `Grade how hard each multiple-choice trivia question is for PEOPLE, from 1 to 5. You know far more than a person does, so never grade by how easy it is for you. Picture 100 ordinary adults who enjoy casual trivia and picked this category (for a sitcom category: people who have watched the show once or twice, not superfans). They see four options. Estimate how many really KNOW it or can reason it out, not counting lucky guesses.
1 Easy: 80 or more. "What is the capital of France?" "What colour is Milton's stapler in Office Space?" (obvious or iconic)
2 Fair: 55 to 79. "Who painted The Night Watch?" "Which ocean is the Gulf of Guinea part of?"
3 Tricky: 30 to 54. "Which treaty ended the Mexican-American War?" "What does DRS stand for in Formula 1?"
4 Hard: 10 to 29. "Who wrote The Darkling Thrush?" "How many permanent teeth does an adult pig have?"
5 Expert: under 10, only a specialist or superfan. "What is the orbital period of asteroid 433 Eros?" "Which 1995 My Dying Bride album features 'The Cry of Mankind'?"
If the wording or options give the answer away, grade it lower. Exact years and figures are usually 4 or 5 unless famous. Use the whole scale. Do not run commands or read files. For each question return n (its number) and grade (1 to 5).`;

const buildPrompt = (questions) => [RUBRIC, ...questions.map((q, i) => `${i + 1}. [${q.category}] ${q.question} (${shownOptions(q).join(" | ")})`)].join("\n");

// Why a batch can't be trusted, or null. A random batch never comes back with
// nearly every question on one level; a confused answer does.
function batchProblem(results, size) {
  const numbers = new Set(results.map((r) => r.n));
  if (results.length !== size || numbers.size !== size || [...numbers].some((n) => n < 1 || n > size)) return `${results.length} answers for ${size} questions`;
  const most = Math.max(...[1, 2, 3, 4, 5].map((g) => results.filter((r) => r.grade === g).length));
  return size >= 20 && most > size * 0.7 ? `${most} of ${size} on one level` : null;
}

async function gradeBatch(questions, { effort = EFFORT, onUsage } = {}) {
  let problem;
  for (let attempt = 0; attempt < 2; attempt++) {
    const results = await askModel(buildPrompt(questions), { schema: SCHEMA, effort, onUsage });
    problem = batchProblem(results, questions.length);
    if (!problem) return new Map(results.map((r) => [questions[r.n - 1].id, r.grade]));
  }
  throw new Error(`bad batch twice: ${problem}`);
}

const loadState = () => (fs.existsSync(STATE_FILE) ? JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) : {});
// The grade of a question as it stands, or null if never graded or edited since.
function gradeOf(state, q, noIdea = {}) {
  if (isMarked(noIdea, q.id)) return 5;
  const [hash, level, , , version = "v1"] = (state[q.id] || "").split(" ");
  return hash === contentHash(q) && version === `v${RUBRIC_VERSION}` ? Number(level) : null;
}

const isMarked = (marks, id) => !!marks[id] && !marks[id].startsWith("removed");
const loadNoIdea = () => (fs.existsSync(NO_IDEA_FILE) ? JSON.parse(fs.readFileSync(NO_IDEA_FILE, "utf8")) : {});
// Returns the ids that weren't marked before.
function markNoIdea(ids, file = NO_IDEA_FILE) {
  const marks = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {};
  const added = [...new Set(ids)].filter((id) => !marks[id]);
  for (const id of added) marks[id] = today();
  if (added.length) fs.writeFileSync(file, JSON.stringify(marks, null, 1) + "\n");
  return added;
}

function removeNoIdea(ids, file = NO_IDEA_FILE) {
  const marks = JSON.parse(fs.readFileSync(file, "utf8")), missing = ids.filter((id) => !isMarked(marks, id));
  if (missing.length) throw new Error(`not marked: ${missing.join(", ")}`);
  for (const id of ids) marks[id] = `removed ${today()}`;
  fs.writeFileSync(file, JSON.stringify(marks, null, 1) + "\n");
}

function printNoIdea() {
  const state = loadState(), marks = loadNoIdea(), byId = new Map(loadQuestions().map((q) => [q.id, q]));
  const ids = Object.keys(marks).filter((id) => isMarked(marks, id));
  for (const id of ids) {
    const q = byId.get(id);
    console.log(q ? `${id} (marked ${marks[id]}, model's grade ${gradeOf(state, q) ?? "none yet"}) ${q.question} -> ${q.answer}` : `${id}: question no longer exists`);
  }
  console.log(`${ids.length} marked`);
}

async function run(limit, ids) {
  claim([STATE_FILE]);
  warnSameModel(currentProvider());
  const state = loadState();
  // Hash order mixes the categories, so batches and partial runs are a fair sample.
  const open = onlyPublic(loadQuestions()).filter((q) => (!ids || ids.includes(q.id)) && !gradeOf(state, q)).sort((a, b) => (sha(a.id) < sha(b.id) ? -1 : 1));
  const todo = open.slice(0, limit);
  const { logEvent } = require("./run-log.js");
  console.log(`Asking ${BY}: ${todo.length} question(s) in ${Math.ceil(todo.length / BATCH)} call(s)`);
  logEvent("run_start", { tool: "grade-difficulty", ...currentProvider(), todo: todo.length });
  const started = Date.now();
  let done = 0;
  for (let i = 0; i < todo.length; i += BATCH) {
    const batch = todo.slice(i, i + BATCH);
    let grades;
    const t0 = Date.now(), used = {};
    try { grades = await gradeBatch(batch, { onUsage: (u) => { for (const k in u) used[k] = (used[k] || 0) + u[k]; } }); }
    catch (e) { console.error(`Stopped, progress saved: ${e.message}`); logEvent("stop", { reason: e.message, kind: e.kind }); process.exitCode = 1; break; }
    for (const q of batch) state[q.id] = `${contentHash(q)} ${grades.get(q.id)} ${today()} ${BY} v${RUBRIC_VERSION}`;
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 1) + "\n");
    done += batch.length;
    const secs = (Date.now() - t0) / 1000, perMin = done / ((Date.now() - started) / 60000);
    logEvent("batch", { done, todo: todo.length, size: batch.length, secs, tokens: used, model: BY, totalFlagged: 0, perMin });
    console.log(`  ${done}/${todo.length} graded in ${secs.toFixed(0)}s | ~${Math.ceil((todo.length - done) / perMin)} min left`);
  }
  console.log(`${done} graded, ${open.length - done} still to go`);
  if (!process.exitCode) logEvent("run_end", { done, flagged: 0, left: open.length - done, mins: +((Date.now() - started) / 60000).toFixed(1), tokens: {} });
}

function printStatus() {
  const state = loadState(), noIdea = loadNoIdea(), rows = {}, total = [0, 0, 0, 0, 0, 0];
  for (const q of loadQuestions()) {
    const row = (rows[q.category] ??= [0, 0, 0, 0, 0, 0]), g = gradeOf(state, q, noIdea) ?? 0;
    row[g]++; total[g]++;
  }
  const line = (name, r) => console.log(name.padEnd(22), r.slice(1).map((n) => String(n).padStart(6)).join(""), String(r[0]).padStart(9));
  console.log("".padEnd(22), [1, 2, 3, 4, 5].map((l) => `L${l}`.padStart(6)).join(""), "ungraded".padStart(9));
  for (const [name, r] of Object.entries(rows)) line(name, r);
  line("all", total);
  console.log(`${Object.keys(noIdea).filter((id) => isMarked(noIdea, id)).length} marked "no idea" by a player`);
}

function printList({ level, category, limit }) {
  const state = loadState(), noIdea = loadNoIdea();
  for (const q of loadQuestions().filter((x) => gradeOf(state, x, noIdea) === level && (!category || x.category === category)).slice(0, limit)) {
    console.log(`${q.id} [${q.difficulty}] ${q.question} -> ${q.answer}`);
  }
}

// Where a second model's grades differ from the app's. Neighbouring levels are
// noise (two runs of one model agree within a level ~97% of the time).
function compare(model, { gap = 2, show = 40 } = {}) {
  const main = JSON.parse(fs.readFileSync(MAIN_FILE, "utf8")), other = JSON.parse(fs.readFileSync(path.join(RECHECK_DIR, `${model.replace(/[\/:]/g, "_")}.json`), "utf8"));
  const noIdea = loadNoIdea(), rows = [], grid = {};
  for (const q of loadQuestions()) {
    const a = gradeOf(main, q, noIdea), b = gradeOf(other, q);
    if (!a || !b) continue;
    grid[a] ??= {}; grid[a][b] = (grid[a][b] || 0) + 1;
    if (Math.abs(a - b) >= gap && !isMarked(noIdea, q.id)) rows.push({ q, a, b });
  }
  console.log(`app grade (rows) against ${model} (columns):`);
  for (const a of [1, 2, 3, 4, 5]) console.log(`  ${a}: ${[1, 2, 3, 4, 5].map((b) => String(grid[a]?.[b] || 0).padStart(6)).join("")}`);
  const n = Object.values(grid).flatMap((r) => Object.entries(r)), total = n.reduce((t, [, c]) => t + c, 0);
  const same = [1, 2, 3, 4, 5].reduce((t, g) => t + (grid[g]?.[g] || 0), 0);
  console.log(`${total} graded by both: ${((100 * same) / total).toFixed(0)}% the same, ${rows.length} differ by ${gap}+`);
  for (const { q, a, b } of rows.slice(0, show)) console.log(`${a}->${b} ${q.id}: ${q.question} => ${q.answer}`);
}

// For questions the app's grade and a second grader put 2+ levels apart, and a
// third grader has also graded: the app's grade becomes the middle of the three.
// The entry keeps all three as "middle:<app>/<second>/<third>" in its model field.
function settle(second, third) {
  claim([MAIN_FILE]);
  const main = JSON.parse(fs.readFileSync(MAIN_FILE, "utf8")), noIdea = loadNoIdea();
  const [A, B] = [second, third].map((m) => JSON.parse(fs.readFileSync(path.join(RECHECK_DIR, `${m.replace(/[\/:]/g, "_")}.json`), "utf8")));
  let changed = 0, same = 0, waiting = 0;
  for (const q of loadQuestions()) {
    if (isMarked(noIdea, q.id)) continue;
    const l = gradeOf(main, q), a = gradeOf(A, q);
    if (!l || !a || Math.abs(l - a) < 2) continue;
    const b = gradeOf(B, q);
    if (!b) { waiting++; continue; }
    const mid = [l, a, b].sort((x, y) => x - y)[1];
    main[q.id] = `${contentHash(q)} ${mid} ${today()} middle:${l}/${a}/${b} v${RUBRIC_VERSION}`;
    if (mid === l) same++; else changed++;
  }
  fs.writeFileSync(MAIN_FILE, JSON.stringify(main, null, 1) + "\n");
  console.log(`${changed} regraded, ${same} kept their grade, ${waiting} still need a third grade`);
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const flag = (name) => (rest.find((a) => a.startsWith(`--${name}=`)) || "").split("=")[1];
  const limit = Number(flag("limit") || (command === "run" ? 1000 : 50));
  if (!Number.isInteger(limit) || limit < 1) throw new Error("--limit must be a positive whole number");
  if (flag("batch")) BATCH = Number(flag("batch"));
  if (flag("provider")) { useProvider(flag("provider"), flag("model"), { loose: rest.includes("--loose") }); BY = currentProvider().model; }
  if (rest.includes("--recheck")) { fs.mkdirSync(RECHECK_DIR, { recursive: true }); STATE_FILE = path.join(RECHECK_DIR, `${BY.replace(/[\/:]/g, "_")}.json`); }
  if (command === "run") { require("./run-log.js").teeConsole(); await run(limit, idsFrom(flag)); }
  else if (command === "settle") settle(flag("second"), flag("third"));
  else if (command === "compare" && !flag("model")) throw new Error("compare needs --model=<m>");
  else if (command === "compare") compare(flag("model"), { gap: Number(flag("gap") || 2), show: limit });
  else if (command === "no-idea") {
    const ids = rest.filter((a) => !a.startsWith("--"));
    const known = new Set(loadQuestions().map((q) => q.id)), unknown = ids.filter((id) => !known.has(id));
    if (unknown.length) throw new Error(`no such question: ${unknown.join(", ")}`);
    if (rest.includes("--remove")) {
      if (!ids.length) throw new Error("usage: no-idea --remove <id> [<id> ...]");
      removeNoIdea(ids);
      console.log(`${ids.length} removed`);
    } else if (!ids.length) printNoIdea();
    else console.log(`${markNoIdea(ids).length} newly marked`);
  } else if (command === "status") printStatus();
  else if (command === "list") printList({ level: Number(flag("level")), category: flag("category"), limit });
  else throw new Error("usage: grade-difficulty.js run|no-idea|status|list|compare|settle (see the top of this file)");
}

if (require.main === module) main().catch((e) => { console.error(e.message); process.exit(1); });

module.exports = { buildPrompt, batchProblem, gradeBatch, gradeOf, loadState, loadNoIdea, isMarked, markNoIdea, removeNoIdea };
