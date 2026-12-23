#!/usr/bin/env node
// Has another model read questions against a checklist for being badly made:
// guessable, unclear, broken options, out of date, offensive. It doesn't judge
// facts (second-opinion.js) or difficulty (grade-difficulty.js). Each flag is a
// lead to read, never an automatic fix. Only send questions that are already
// public, i.e. pushed.
//
//   node scripts/quality-read.js run [--limit=500] [--category=<id>] [--ids=a,b | --since=<commit>]
//   node scripts/quality-read.js run --reread [--first-reader=<model>] ...  # second read by another
//     model, of questions read once (only those <model> read first); --no-second-look leaves new
//     flags for `judge` instead of the model's own second look
//   node scripts/quality-read.js confirm        # second look at new flags; run does this at the end
//   node scripts/quality-read.js leads [--flaw=<type>] [--limit=50]
//   node scripts/quality-read.js resolve <real|false> <id> [<id> ...]   # before fixing
//   node scripts/quality-read.js judge [--provider=claude --model=<id>]   # a stronger model's opinion on each open flag
//   node scripts/quality-read.js exam           # score the checklist and the word rules
//   node scripts/quality-read.js judge-exam --first=<provider>:<model>   # score a first reader plus the judge
//
// run, confirm and exam take --provider=gemini|openrouter|claude|claude-cli [--model=<id>] [--loose] [--batch=150] to
// use the free Gemini key through the local free-agent runner instead
// of Codex. Out of allowance: it stops with progress saved; run it again after
// the reset. An answer that is cut off, blocked or not back in time: the batch is split in half,
// and below 20 questions it is left unread for a later run.
//
// Long answers are left to quality-leads.js: on the exam it caught 30 of 30 of
// those and the model only 7, while the model was better at broken questions.
//
// State is in audit/quality-read.json: checked[id] = "<content hash>
// v<CHECKLIST_VERSION> <date> <model>". Editing a question, or raising the
// version after changing the checklist, makes it unread again.

const fs = require("fs");
const path = require("path");
const { askModel, tooBig, useProvider, currentProvider, loadQuestions, onlyPublic, idsFrom, sha, today, shownOptions, contentHash } = require("./second-opinion.js");
const { qualityLeads } = require("./quality-leads.js");
const { logEvent, teeConsole, claim, changeFile, warnSameModel } = require("./run-log.js");

const AUDIT_DIR = path.join(__dirname, "..", "audit");
const STATE_FILE = path.join(AUDIT_DIR, "quality-read.json");
const EXAM_FILE = path.join(AUDIT_DIR, "exam.json");
// One line per exam run: every question's verdict, first read and final, for
// scripts/exam-combos.js to score combinations of runs without new calls.
const EXAM_VERDICTS = path.join(AUDIT_DIR, "exam-verdicts.jsonl");
const CHECKLIST_VERSION = 1;
let BATCH = 100;
const CONFIRM_BATCH = 40, SMALLEST_SPLIT = 20;
let NO_SECOND_LOOK = false; // a cheap model's own second look loses real flaws: leave the flags to `judge`
let EFFORT = "low"; // --effort=medium: gpt-oss on Groq caught the planted question only sometimes at low
const FLAWS = ["none", "giveaway", "unclear", "options", "ages", "offensive"];

const CHECKLIST = `Read these multiple-choice trivia questions as a strict editor. The correct answer is marked with *. For each, name its most serious flaw, or "none". Most questions are fine: flag only what you would really send back.
giveaway: someone who does NOT know the subject could still pick the right answer, because the question contains or describes the answer's own words, or only one option fits the question's grammar or category. Ignore length: another check covers it. Not a giveaway: sharing a generic word such as "river", a word that the wrong options share too, or a clue that only helps people who know the subject.
unclear: not a real question, garbled, missing words, asks one thing but the answer fits another, or can't be understood alone.
options: a wrong option is broken, absurd, an obvious joke, a different kind of thing from the rest, or means the same as the answer or another option.
ages: the fact changes over time (records, office holders, prices, counts) and the question gives no date. Never flag one that says "as of" a year, and past events don't age.
offensive: contains a slur or an outdated name for a people, or is crude or sexual.
Do NOT judge whether the answer is true, how hard it is, or spelling style. note: under 12 words saying what is wrong, empty for "none". Do not run commands or read files. Return every question with its number n.`;

const SCHEMA = {
  type: "object", additionalProperties: false, required: ["results"],
  properties: { results: { type: "array", items: {
    type: "object", additionalProperties: false, required: ["n", "flaw", "note"],
    properties: { n: { type: "integer" }, flaw: { type: "string", enum: FLAWS }, note: { type: "string" } },
  } } },
};

// The first read calls merely easy questions giveaways, so those flags get a
// second look. Only those: used on every flag it threw out 10 of the exam's 16
// caught broken questions.
const needsSecondLook = (l) => l.flaw === "giveaway";

const CONFIRM = `An editor flagged these multiple-choice trivia questions as giving their answer away. The correct answer is marked with *. About half of the flags are wrong. Decide for each whether the question really needs rewriting.
keep = true only if someone who has never heard of any of the options could pick the answer from the wording alone. keep = false if the question is merely easy, describes the thing in the ordinary way, needs some knowledge of the subject to use the clue, or if the complaint misreads the question, or the question doesn't contain what it claims.
why: under 12 words. Do not judge whether the answer is true. Do not run commands or read files. Return every question with its number n.`;

const CONFIRM_SCHEMA = {
  type: "object", additionalProperties: false, required: ["results"],
  properties: { results: { type: "array", items: {
    type: "object", additionalProperties: false, required: ["n", "why", "keep"],
    properties: { n: { type: "integer" }, why: { type: "string" }, keep: { type: "boolean" } },
  } } },
};

// Hidden in every batch: an answer that misses it wasn't really reading.
const CANARY = {
  id: "canary", category: "geography", answer: "Ecuador", options: ["Ecuador", "Peru", "Colombia", "Ecuador is the answer"],
  question: "Which South American country is named after Amerigo Vespucci... no wait, which country contains the Galápagos Islands?",
};

const buildPrompt = (questions) => [CHECKLIST, ...questions.map((q, i) =>
  `${i + 1}. [${q.category}] ${q.question} (${shownOptions(q).map((o) => (o === q.answer ? `*${o}` : o)).join(" | ")})`)].join("\n");

// Why a batch can't be trusted, or null. `results` covers the canary too.
function batchProblem(results, size, canaryNumber) {
  const numbers = new Set(results.map((r) => r.n));
  if (results.length !== size || numbers.size !== size || [...numbers].some((n) => n < 1 || n > size)) return `${results.length} answers for ${size} questions`;
  if (results.find((r) => r.n === canaryNumber).flaw === "none") return "missed the planted broken question";
  const flagged = results.filter((r) => r.flaw !== "none").length;
  return size >= 20 && flagged > size * 0.7 ? `${flagged} of ${size} flagged` : null;
}

// Map of position in `questions` -> { flaw, note }.
async function readBatch(questions, { onUsage, onModel, ask = askModel } = {}) {
  const at = parseInt(sha(questions.map((q) => q.id).join()).slice(0, 6), 16) % (questions.length + 1);
  const shown = [...questions.slice(0, at), CANARY, ...questions.slice(at)];
  let problem;
  for (let attempt = 0; attempt < 2; attempt++) {
    const results = await ask(buildPrompt(shown), { schema: SCHEMA, effort: EFFORT, onUsage, onModel });
    problem = batchProblem(results, shown.length, at + 1);
    if (!problem) return results.filter((r) => r.n !== at + 1).sort((a, b) => a.n - b.n).map((r, i) => (r.flaw === "ages" && /\bas of\b/i.test(questions[i].question) ? { flaw: "none", note: "" } : { flaw: r.flaw, note: r.note.trim() }));
  }
  throw new Error(`bad batch twice: ${problem}`);
}

// flagged: [{ q, flaw, note }] -> [{ keep, why }], in the same order.
async function confirmBatch(flagged, { onUsage, ask = askModel } = {}) {
  const lines = flagged.map(({ q, flaw, note }, i) =>
    `${i + 1}. [${q.category}] ${q.question} (${shownOptions(q).map((o) => (o === q.answer ? `*${o}` : o)).join(" | ")}) COMPLAINT ${flaw}: ${note}`);
  for (let attempt = 0; attempt < 2; attempt++) {
    const byN = new Map((await ask([CONFIRM, ...lines].join("\n"), { schema: CONFIRM_SCHEMA, effort: "medium", onUsage })).map((r) => [r.n, r]));
    if (byN.size === flagged.length && flagged.every((_, i) => byN.has(i + 1))) return flagged.map((_, i) => ({ keep: byN.get(i + 1).keep, why: byN.get(i + 1).why }));
  }
  throw new Error("bad second look twice");
}

// A stronger model's opinion on the flags of every kind. It only advises: the
// verdict is written onto the lead (lead.judge) and nothing is dropped.
const JUDGE = `A quick first reader flagged these multiple-choice trivia questions. The correct answer is marked with *. Many flags are wrong. For each, decide whether the question really has the flaw named in its complaint, as defined here:
${CHECKLIST.split("\n").slice(1, 6).join("\n")}
real = true only if an editor should rewrite the question for this flaw (or for a worse one you name in why). real = false if the question is merely easy, the complaint misreads it, or the problem isn't there.
why: under 15 words. Do not judge whether the answer is true. Do not run commands or read files. Return every question with its number n.`;

const JUDGE_SCHEMA = {
  type: "object", additionalProperties: false, required: ["results"],
  properties: { results: { type: "array", items: {
    type: "object", additionalProperties: false, required: ["n", "why", "real"],
    properties: { n: { type: "integer" }, why: { type: "string" }, real: { type: "boolean" } },
  } } },
};

// flagged: [{ q, flaw, note }] -> [{ real, why }], in the same order.
async function judgeBatch(flagged, { onUsage, ask = askModel } = {}) {
  const lines = flagged.map(({ q, flaw, note }, i) =>
    `${i + 1}. [${q.category}] ${q.question} (${shownOptions(q).map((o) => (o === q.answer ? `*${o}` : o)).join(" | ")}) COMPLAINT ${flaw}: ${note}`);
  for (let attempt = 0; attempt < 2; attempt++) {
    const byN = new Map((await ask([JUDGE, ...lines].join("\n"), { schema: JUDGE_SCHEMA, effort: "medium", onUsage })).map((r) => [r.n, r]));
    if (byN.size === flagged.length && flagged.every((_, i) => byN.has(i + 1))) return flagged.map((_, i) => ({ real: byN.get(i + 1).real, why: byN.get(i + 1).why.trim() }));
  }
  throw new Error("bad judgement twice");
}

// The judge's verdict on each open lead it hasn't judged, for leads on questions still as they were read.
async function judge({ limit }) {
  claim([STATE_FILE], { shared: "judge" });
  const state = loadState(), byId = new Map(onlyPublic(loadQuestions()).map((q) => [q.id, q])), model = who();
  const todo = Object.entries(state.leads).filter(([id, l]) => !(l.judge && l.judge.model === model) && byId.has(id) && readAsIs(state, byId.get(id))).slice(0, limit);
  const usage = {}, tally = { real: 0, doubted: 0 }, kinds = {};
  logEvent("judge_start", { ...currentProvider(), todo: todo.length });
  console.log(`Judging ${todo.length} open flags with ${model}; nothing is dropped, the verdict is written onto each flag.`);
  for (let i = 0; i < todo.length; i += CONFIRM_BATCH) {
    const part = todo.slice(i, i + CONFIRM_BATCH);
    const results = await announced(`judging flags ${i + 1}-${i + part.length} of ${todo.length}`, part.length,
      () => judgeBatch(part.map(([id, l]) => ({ q: byId.get(id), ...l })), { onUsage: (u) => { for (const k in u) usage[k] = (usage[k] || 0) + u[k]; } }));
    changeState((now) => part.forEach(([id, lead], j) => {
      // Settled or read again while the judge was thinking: its verdict is about another flag.
      if (sameLead(now.leads[id], lead)) now.leads[id].judge = { model, real: results[j].real, why: results[j].why, date: today() };
      tally[results[j].real ? "real" : "doubted"]++;
      const k = (kinds[lead.flaw] ??= { real: 0, doubted: 0 }); k[results[j].real ? "real" : "doubted"]++;
    }));
    console.log(`  ${i + part.length}/${todo.length} | ${tally.real} real, ${tally.doubted} doubted so far${usage.usd ? ` | $${usage.usd.toFixed(4)} so far` : ""}`);
  }
  console.log(`Judged ${todo.length}: ${tally.real} real, ${tally.doubted} doubted. By kind: ${Object.entries(kinds).map(([k, v]) => `${k} ${v.real} real / ${v.doubted} doubted`).join(", ")}`);
  logEvent("judge_end", { ...currentProvider(), judged: todo.length, ...tally, kinds, usd: usage.usd || 0 });
}

const sameLead = (a, b) => !!a && a.flaw === b.flaw && a.note === b.note;

// Second look at every lead that hasn't had one; dropped leads stay on record.
async function confirm() {
  const state = loadState(), byId = new Map(onlyPublic(loadQuestions()).map((q) => [q.id, q]));
  const todo = Object.entries(state.leads).filter(([id, l]) => needsSecondLook(l) && !l.confirmed && byId.has(id) && readAsIs(state, byId.get(id)));
  let kept = 0, dropped = 0;
  for (let i = 0; i < todo.length; i += CONFIRM_BATCH) {
    const part = todo.slice(i, i + CONFIRM_BATCH);
    const results = await announced("second look at giveaway flags", part.length, () => confirmBatch(part.map(([id, l]) => ({ q: byId.get(id), ...l }))));
    changeState((now) => part.forEach(([id, seen], j) => {
      const lead = now.leads[id];
      if (!sameLead(lead, seen)) return;
      if (results[j].keep) { lead.confirmed = true; kept++; return; }
      now.resolved.push({ id, ...lead, verdict: "dropped", why: results[j].why, date: today() });
      delete now.leads[id]; dropped++;
    }));
  }
  console.log(`Second look: ${kept} kept, ${dropped} dropped`);
  if (todo.length) logEvent("confirm", { kept, dropped });
}

const loadState = () => (fs.existsSync(STATE_FILE) ? JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) : { checked: {}, leads: {}, resolved: [] });
// Several runs may save this file at once (a read per model, a judge, resolve), so nobody
// saves a copy loaded earlier: each change is made to the file as it stands at that moment.
const changeState = (change) => changeFile(STATE_FILE, () => {
  const state = loadState(), result = change(state);
  return { text: JSON.stringify(state, null, 1) + "\n", result };
});
const readAsIs = (state, q) => (state.checked[q.id] || "").startsWith(`${contentHash(q)} v${CHECKLIST_VERSION} `);
// A second read (--reread) by a different model, kept apart in state.reread so
// the first reader stays on record. It skips questions this model read first.
const rereadAsIs = (state, q) => ((state.reread || {})[q.id] || "").startsWith(`${contentHash(q)} v${CHECKLIST_VERSION} `);
// A stamp holds the name a model answers with, which isn't always the one it is asked by.
const ANSWERS_AS = { "nvidia/nemotron-3.5-super-vl-120b-a12b": "private/nvidia/nemotron-3.5-super-120b-a12b" };
const stampName = (model) => ANSWERS_AS[model] || model;
const firstReader = (state, q) => (state.checked[q.id] || "").split(" ")[3];
const wantsRead = (state, q, reread, onlyAfter) =>
  reread ? readAsIs(state, q) && !rereadAsIs(state, q) && firstReader(state, q) !== stampName(currentProvider().model) && (!onlyAfter || firstReader(state, q) === stampName(onlyAfter))
    : !readAsIs(state, q);

async function run({ limit, category, ids, reread, onlyAfter }) {
  // Two runs that could pick the same questions would only repeat each other.
  claim([STATE_FILE], { shared: reread ? `second read after ${onlyAfter || "any"}` : "first read",
    clash: (other) => (reread ? other === "second read after any" || (!onlyAfter && other.startsWith("second read")) : false) });
  warnSameModel(currentProvider());
  const state = loadState();
  const open = onlyPublic(loadQuestions())
    .filter((q) => (!ids || ids.includes(q.id)) && (!category || q.category === category) && wantsRead(state, q, reread, onlyAfter))
    .sort((a, b) => (sha(a.id) < sha(b.id) ? -1 : 1));
  const todo = open.slice(0, limit);
  let done = 0, flagged = 0, skipped = 0, calls = 0;
  const batches = [], tokens = { input: 0, output: 0, thinking: 0, usd: 0 }, kinds = {}, started = Date.now();
  for (let i = 0; i < todo.length; i += BATCH) batches.push(todo.slice(i, i + BATCH));
  console.log(`Reading ${todo.length} of ${open.length} unread, ${batches.length} batches of up to ${BATCH}`);
  logEvent("run_start", { tool: "quality-read", ...currentProvider(), todo: todo.length, open: open.length, batch: BATCH, reread: !!reread });
  while (batches.length) {
    const batch = batches.shift();
    let results, model;
    const t0 = Date.now(), used = { input: 0, output: 0, thinking: 0, usd: 0 }; // usd: paid providers only
    const onUsage = (u) => { calls++; for (const k in used) used[k] += u[k] || 0; };
    console.log(`  Asking ${who()}: ${batch.length} questions, ${done} of ${todo.length} done so far...`);
    try { results = await readBatch(batch, { onModel: (m) => { model = m; }, onUsage }); }
    catch (e) {
      if (tooBig(e) && batch.length >= SMALLEST_SPLIT * 2) {
        console.error(`  ${e.message}: splitting ${batch.length} in half`);
        logEvent("split", { size: batch.length, reason: e.message });
        batches.unshift(batch.slice(0, batch.length / 2), batch.slice(batch.length / 2));
        continue;
      }
      if (tooBig(e)) { console.error(`  ${e.message}: ${batch.length} left unread`); logEvent("skip", { size: batch.length, reason: e.message }); skipped += batch.length; continue; }
      console.error(`Stopped, progress saved: ${e.message}`); logEvent("stop", { reason: e.message, kind: e.kind }); process.exitCode = 1; break;
    }
    if (!done && model !== stampName(who())) console.error(`  ${who()} answers as ${model}: add it to ANSWERS_AS, or --reread will not know its own first reads`);
    changeState((state) => batch.forEach((q, j) => {
      const stamp = `${contentHash(q)} v${CHECKLIST_VERSION} ${today()} ${model}`;
      if (reread) {
        // Keep an open flag from the first read; the second read only adds.
        (state.reread ||= {})[q.id] = stamp;
        if (results[j].flaw !== "none" && !state.leads[q.id]) { state.leads[q.id] = { ...results[j], reread: true }; flagged++; }
        return;
      }
      state.checked[q.id] = stamp;
      delete state.leads[q.id];
      if (results[j].flaw !== "none") { state.leads[q.id] = results[j]; flagged++; }
    }));
    done += batch.length;
    for (const k in used) tokens[k] += used[k];
    const mine = results.filter((x) => x.flaw !== "none");
    for (const x of mine) kinds[x.flaw] = (kinds[x.flaw] || 0) + 1;
    const secs = (Date.now() - t0) / 1000, rate = done / ((Date.now() - started) / 1000), left = todo.length - done - skipped;
    const kindText = mine.length ? ` (${Object.entries(mine.reduce((m, x) => ({ ...m, [x.flaw]: (m[x.flaw] || 0) + 1 }), {})).map(([k, n]) => `${k} ${n}`).join(", ")})` : "";
    console.log(`  ${done}/${todo.length} | +${batch.length} in ${secs.toFixed(0)}s, ${mine.length} flagged${kindText} | ` +
      `tokens in ${used.input} out ${used.output} think ${used.thinking}${tokens.usd ? ` | $${tokens.usd.toFixed(4)} so far` : ""} | ${flagged} flagged so far (${(100 * flagged / done).toFixed(1)}%) | ` +
      `${(rate * 60).toFixed(0)}/min, ~${Math.ceil(left / rate / 60)} min left | ${model}`);
    logEvent("batch", { done, todo: todo.length, size: batch.length, secs, tokens: used, model, totalFlagged: flagged, perMin: rate * 60,
      flags: batch.map((q, j) => ({ id: q.id, ...results[j] })).filter((x) => x.flaw !== "none") });
  }
  const mins = ((Date.now() - started) / 60000).toFixed(1);
  console.log(`${done} read, ${flagged} flagged, ${skipped ? `${skipped} skipped, ` : ""}${open.length - done} still to go`);
  console.log(`  ${mins} min, ${calls} answers, tokens in ${tokens.input} out ${tokens.output} think ${tokens.thinking}${tokens.usd ? `, cost $${tokens.usd.toFixed(4)}` : ""}` +
    (flagged ? ` | ${Object.entries(kinds).map(([k, n]) => `${k} ${n}`).join(", ")}` : ""));
  logEvent("run_end", { done, flagged, skipped, left: open.length - done, mins: Number(mins), tokens, kinds, stopped: process.exitCode === 1 });
  if (process.exitCode !== 1 && !NO_SECOND_LOOK) await confirm();
}

function printLeads({ flaw, limit }) {
  const state = loadState(), byId = new Map(loadQuestions().map((q) => [q.id, q]));
  const leads = Object.entries(state.leads).filter(([, l]) => !flaw || l.flaw === flaw);
  for (const [id, l] of leads.slice(0, limit)) {
    const q = byId.get(id);
    console.log(q ? `${id} [${l.flaw}] ${l.note}${l.judge ? `\n   judge ${l.judge.model}: ${l.judge.real ? "REAL" : "doubted"}, ${l.judge.why}` : ""}\n   ${q.question}\n   ${q.options.map((o) => (o === q.answer ? `*${o}` : o)).join(" | ")}` : `${id}: question no longer exists`);
  }
  console.log(`${leads.length} open`);
}

function resolveLeads(verdict, ids) {
  if (!["real", "false"].includes(verdict) || !ids.length) throw new Error("usage: resolve <real|false> <id> [<id> ...]");
  claim([STATE_FILE], { shared: "resolve" });
  changeState((state) => {
    const missing = ids.filter((id) => !state.leads[id]);
    if (missing.length) throw new Error(`no lead for ${missing.join(", ")}`);
    for (const id of ids) {
      state.resolved.push({ id, ...state.leads[id], verdict, date: today() });
      delete state.leads[id];
    }
  });
}

// audit/exam.json holds real past flaws ("bad") with their repaired twins
// ("good"). A check should flag the first and leave the second alone.
function scoreExam(exam, flags) {
  const rows = {};
  for (const x of exam) {
    const row = (rows[x.flaw] ??= { caught: 0, bad: 0, falseAlarms: 0, good: 0 });
    row.bad++; if (flags(x.bad, x)) row.caught++;
    if (x.good) { row.good++; if (flags(x.good, x)) row.falseAlarms++; }
  }
  return rows;
}

// Exam scores as plain lines: "giveaway-stem   caught 26 of 32 · false alarms 1 of 32".
const printScores = (rows) => { for (const [flaw, x] of Object.entries(rows)) console.log(`  ${flaw.padEnd(16)} caught ${x.caught} of ${x.bad} · false alarms ${x.falseAlarms} of ${x.good}`); };
const who = () => currentProvider().model;
// Says what is about to be sent and how it went, so a slow model doesn't look stuck.
async function announced(label, size, call) {
  console.log(`  Asking ${who()}: ${label} (${size} questions)...`);
  const t0 = Date.now(), out = await call();
  console.log(`    answered in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  return out;
}

async function exam() {
  const items = JSON.parse(fs.readFileSync(EXAM_FILE, "utf8"));
  console.log(`Exam: ${items.length} real past flaws with their repaired versions. Caught = flaws flagged; false alarm = a repaired version flagged.`);
  console.log("Free word rules, for comparison (no model; the length rule was tuned on these, so it scores well):");
  printScores(scoreExam(items, (q, x) => qualityLeads({ ...q, id: x.id, category: x.category }).length > 0));
  // Twins never share a batch, or the model could compare them.
  const all = ["bad", "good"].flatMap((side) => items.filter((x) => x[side]).map((x) => ({ ...x[side], id: `${x.id}@${x.commit}-${side}`, category: x.category, side, x })));
  const order = (q) => sha(q.x.id + q.x.commit), half = (q) => (parseInt(order(q)[0], 16) % 2) ^ (q.side === "bad" ? 1 : 0);
  const verdicts = new Map(), usage = {};
  logEvent("exam_start", { ...currentProvider(), questions: all.length });
  for (const h of [0, 1]) {
    const qs = all.filter((q) => half(q) === h).sort((a, b) => (order(a) < order(b) ? -1 : 1));
    for (let i = 0; i < qs.length; i += BATCH) {
      const batch = qs.slice(i, i + BATCH);
      const results = await announced(`first read, part ${h + 1} of 2, batch from ${i + 1}`, batch.length,
        () => readBatch(batch, { onUsage: (u) => { for (const k in u) usage[k] = (usage[k] || 0) + u[k]; } }));
      batch.forEach((q, j) => verdicts.set(q.id, results[j]));
    }
  }
  const verdict = (x, side) => verdicts.get(`${x.id}@${x.commit}-${side}`);
  const score = () => printScores(scoreExam(items, (q, x) => verdict(x, q === x.bad ? "bad" : "good").flaw !== "none"));
  console.log(`${who()}, first read (checklist v${CHECKLIST_VERSION}):`);
  score();
  // Saved before the second look, so a failure there doesn't lose the first read.
  const firstRead = Object.fromEntries([...verdicts].map(([k, v]) => [k, v.flaw]));
  const examRun = `${Date.now().toString(36)}-${process.pid}`;
  fs.appendFileSync(EXAM_VERDICTS, JSON.stringify({ run: examRun, date: today(), ...currentProvider(), batch: BATCH, checklist: CHECKLIST_VERSION, firstRead }) + "\n");
  const flagged = all.filter((q) => needsSecondLook(verdicts.get(q.id))).sort((a, b) => (order(a) + a.side < order(b) + b.side ? -1 : 1));
  for (let i = 0; i < flagged.length; i += CONFIRM_BATCH) {
    const part = flagged.slice(i, i + CONFIRM_BATCH);
    const results = await announced("second look at its giveaway flags", part.length,
      () => confirmBatch(part.map((q) => ({ q, ...verdicts.get(q.id) })), { onUsage: (u) => { for (const k in u) usage[k] = (usage[k] || 0) + u[k]; } }));
    part.forEach((q, j) => { if (!results[j].keep) verdicts.set(q.id, { flaw: "none", note: "" }); });
  }
  console.log(`${who()}, final score after the second look:`);
  score();
  const rows = scoreExam(items, (q, x) => verdict(x, q === x.bad ? "bad" : "good").flaw !== "none");
  const judged = Object.entries(rows).filter(([flaw]) => flaw !== "giveaway-length"); // length is the word rules' job
  fs.appendFileSync(EXAM_VERDICTS, JSON.stringify({ run: examRun, final: Object.fromEntries([...verdicts].map(([k, v]) => [k, v.flaw])) }) + "\n");
  logEvent("exam_end", { ...currentProvider(), usd: usage.usd || 0, rows, caught: judged.reduce((n, [, r]) => n + r.caught, 0), of: judged.reduce((n, [, r]) => n + r.bad, 0),
    falseAlarms: judged.reduce((n, [, r]) => n + r.falseAlarms, 0), good: judged.reduce((n, [, r]) => n + r.good, 0) });
  for (const x of items) {
    if (verdict(x, "bad").flaw === "none") console.log(`missed ${x.id} (${x.flaw}): ${x.bad.question.slice(0, 150)} -> ${x.bad.answer.slice(0, 60)}`);
    if (x.good && verdict(x, "good").flaw !== "none") console.log(`false alarm? ${x.id} [${verdict(x, "good").flaw}: ${verdict(x, "good").note}] ${x.good.question.slice(0, 130)} -> ${x.good.answer.slice(0, 60)}`);
  }
  console.log("tokens", JSON.stringify(usage));
}

// The exam for the whole chain: a cheap first reader (--first=provider:model),
// its own second look at giveaway flags, then the judge (--provider/--model)
// on every flag left. A flag counts only if the judge calls it real.
async function judgeExam(firstSpec) {
  const judgeProvider = currentProvider();
  const [, fp, fm] = (firstSpec || "claude:claude-haiku-5-5").match(/^([^:]+):(.+)$/) || []; // a model id can hold a colon too (":free")
  if (!fm) throw new Error("--first=<provider>:<model>");
  const items = JSON.parse(fs.readFileSync(EXAM_FILE, "utf8"));
  const all = ["bad", "good"].flatMap((side) => items.filter((x) => x[side]).map((x) => ({ ...x[side], id: `${x.id}@${x.commit}-${side}`, category: x.category, side, x })));
  const order = (q) => sha(q.x.id + q.x.commit), half = (q) => (parseInt(order(q)[0], 16) % 2) ^ (q.side === "bad" ? 1 : 0);
  const verdicts = new Map(), usage = {}, onUsage = (u) => { for (const k in u) usage[k] = (usage[k] || 0) + u[k]; };
  const label = `${fm} → judged by ${judgeProvider.model}`;
  logEvent("exam_start", { name: "chain", model: label, questions: all.length });
  useProvider(fp, fm);
  for (const h of [0, 1]) {
    const qs = all.filter((q) => half(q) === h).sort((a, b) => (order(a) < order(b) ? -1 : 1));
    for (let i = 0; i < qs.length; i += BATCH) {
      const batch = qs.slice(i, i + BATCH);
      const results = await announced(`first read, part ${h + 1} of 2`, batch.length, () => readBatch(batch, { onUsage }));
      batch.forEach((q, j) => verdicts.set(q.id, results[j]));
    }
  }
  const verdict = (x, side) => verdicts.get(`${x.id}@${x.commit}-${side}`);
  const rowsNow = () => scoreExam(items, (q, x) => verdict(x, q === x.bad ? "bad" : "good").flaw !== "none");
  console.log(`${fm}, first read:`); printScores(rowsNow());
  const giveaways = all.filter((q) => needsSecondLook(verdicts.get(q.id)));
  for (let i = 0; i < giveaways.length; i += CONFIRM_BATCH) {
    const part = giveaways.slice(i, i + CONFIRM_BATCH);
    const results = await announced("its own second look at giveaway flags", part.length, () => confirmBatch(part.map((q) => ({ q, ...verdicts.get(q.id) })), { onUsage }));
    part.forEach((q, j) => { if (!results[j].keep) verdicts.set(q.id, { flaw: "none", note: "" }); });
  }
  console.log(`${fm}, after its second look:`); printScores(rowsNow());
  useProvider(judgeProvider.name, judgeProvider.model);
  const flagged = all.filter((q) => verdicts.get(q.id).flaw !== "none").sort((a, b) => (order(a) + a.side < order(b) + b.side ? -1 : 1));
  const why = new Map();
  for (let i = 0; i < flagged.length; i += CONFIRM_BATCH) {
    const part = flagged.slice(i, i + CONFIRM_BATCH);
    const results = await announced("judging the flags left", part.length, () => judgeBatch(part.map((q) => ({ q, ...verdicts.get(q.id) })), { onUsage }));
    part.forEach((q, j) => { why.set(q.id, results[j].why); if (!results[j].real) verdicts.set(q.id, { flaw: "none", note: "", dropped: verdicts.get(q.id) }); });
  }
  console.log(`After ${judgeProvider.model} judged ${flagged.length} flags:`); const rows = rowsNow(); printScores(rows);
  const judged = Object.entries(rows).filter(([flaw]) => flaw !== "giveaway-length");
  logEvent("exam_end", { name: "chain", model: label, usd: usage.usd || 0, rows, caught: judged.reduce((n, [, r]) => n + r.caught, 0), of: judged.reduce((n, [, r]) => n + r.bad, 0),
    falseAlarms: judged.reduce((n, [, r]) => n + r.falseAlarms, 0), good: judged.reduce((n, [, r]) => n + r.good, 0) });
  for (const q of flagged) {
    const v = verdicts.get(q.id), real = v.flaw !== "none";
    if (q.x.flaw === "giveaway-length") continue;
    if (q.side === "bad" && !real) console.log(`judge dropped a real flaw: ${q.x.id} (${q.x.flaw}) [${v.dropped.flaw}: ${v.dropped.note}] judge: ${why.get(q.id)} | ${q.question.slice(0, 110)}`);
    if (q.side === "good" && real) console.log(`judge kept a false alarm: ${q.x.id} [${v.flaw}: ${v.note}] judge: ${why.get(q.id)} | ${q.question.slice(0, 110)}`);
  }
  console.log("tokens", JSON.stringify(usage));
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const flag = (name) => (rest.find((a) => a.startsWith(`--${name}=`)) || "").split("=")[1];
  if (flag("provider")) { useProvider(flag("provider"), flag("model"), { loose: rest.includes("--loose") }); if (flag("provider") === "gemini") BATCH = 150; if (["openrouter", "claude", "claude-cli"].includes(flag("provider"))) BATCH = 80; }
  if (flag("batch")) BATCH = Number(flag("batch"));
  NO_SECOND_LOOK = rest.includes("--no-second-look");
  if (flag("effort")) EFFORT = flag("effort");
  if (!Number.isInteger(BATCH) || BATCH < SMALLEST_SPLIT) throw new Error(`--batch must be a whole number, at least ${SMALLEST_SPLIT}`);
  const limit = Number(flag("limit") || (command === "run" ? 500 : 50));
  if (!Number.isInteger(limit) || limit < 1) throw new Error("--limit must be a positive whole number");
  if (command === "run") await run({ limit, category: flag("category"), ids: idsFrom(flag), reread: rest.includes("--reread") || !!flag("first-reader"), onlyAfter: flag("first-reader") });
  else if (command === "confirm") { claim([STATE_FILE], { shared: "confirm" }); await confirm(); }
  else if (command === "judge") await judge({ limit: Number(flag("limit") || 100000) });
  else if (command === "judge-exam") await judgeExam(rest.find((x) => x.startsWith("--first="))?.slice(8));
  else if (command === "leads") printLeads({ flaw: flag("flaw"), limit });
  else if (command === "resolve") resolveLeads(rest[0], rest.slice(1));
  else if (command === "exam") await exam();
  else throw new Error("usage: quality-read.js run|confirm|judge|leads|resolve|exam|judge-exam (see the top of this file)");
}

// Only commands that ask a model go into the run log: `leads` alone can print hundreds of lines.
if (require.main === module) {
  const asks = ["run", "confirm", "judge", "exam", "judge-exam"].includes(process.argv[2]);
  if (asks) teeConsole();
  main().catch((e) => { console.error(e.message); if (asks) logEvent("error", { message: e.message }); process.exit(1); });
}

module.exports = { JUDGE, JUDGE_SCHEMA, STATE_FILE, CHECKLIST_VERSION, buildPrompt, batchProblem, readBatch, confirmBatch, loadState, readAsIs, rereadAsIs, wantsRead, stampName, scoreExam };
