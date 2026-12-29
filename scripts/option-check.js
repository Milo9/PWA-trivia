// Has a model judge every option of a question on its own, without saying which one is keyed, and look for
// false claims in the question itself. The other checks ask for the best answer, which hides a second right one.
// Every flag is a lead to read, never a verdict.
//
//   node scripts/option-check.js run --provider=gemini --model=<m> [--batch=10] [--limit=<questions>]
//   node scripts/option-check.js exam --provider=<p> --model=<m> [--part=1/3]   # score a model on faults we fixed, before trusting it
//   node scripts/option-check.js leads [--ids]    # open flags, with the question
//   node scripts/option-check.js done <id> ...    # settled: fixed or cut
//   node scripts/option-check.js fine <id> ...    # settled: nothing wrong with it
//
// A question is read once, by one model. Each model saves its own file in audit/option-check/, so several can
// run side by side: each starts at its own place in the list and skips what any other has read. An edited
// question is read again. What was settled is in its own file, so flags can be settled during a run. Only pushed questions are sent. Shows and catchphrases are left out: models invent scenes.

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const { loadQuestions, onlyPublic, contentHash, sha, today, useProvider, currentProvider, askModel, tooBig, usageMeter } = require("./second-opinion.js");
const { logEvent, teeConsole, claim, warnSameModel } = require("./run-log.js");

const DIR = path.join(__dirname, "..", "audit", "option-check");
const SKIP = new Set(["friends", "big-bang-theory", "catchphrases", "tv-catchphrases"]);
const LETTERS = ["a", "b", "c", "d"];

const PROMPT = `Below are trivia questions with four options each. The options are in random order and we don't tell you which one is keyed as correct. Do two separate jobs for each question.
JOB 1. Judge EVERY option on its own, as if it were the only one: turn the question and that option into a plain statement and decide whether that statement is true. More than one can be true, or none. Do not pick a best answer and do not assume that exactly one is right. Verdicts: "true"; "false"; "arguable": a player who chose it and was marked wrong would have a fair complaint, because it also fits the question as worded, is another name for or a part of the right thing, is true in some cases, or sources differ. Look for such complaints: a player who knows the subject well will.
JOB 2. Read the question's own wording. If it states something as fact that is false (a wrong date, "the only", "the first", a wrong name or number), say what is wrong in "false_claim", under 20 words; otherwise "".
For any option you call true or arguable, give the reason in "why", under 20 words.
Do not run commands or read files.`;
const VERDICT = { type: "string", enum: ["true", "false", "arguable"] };
const SCHEMA = {
  type: "object", additionalProperties: false, required: ["results"],
  properties: { results: { type: "array", items: {
    type: "object", additionalProperties: false, required: ["n", ...LETTERS, "why", "false_claim"],
    properties: { n: { type: "integer" }, ...Object.fromEntries(LETTERS.map((l) => [l, VERDICT])), why: { type: "string" }, false_claim: { type: "string" } },
  } } },
};

const fileOf = (model) => path.join(DIR, `${model.replace(/[^\w.-]/g, "_")}.json`);
const loadState = (file) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : { checked: {}, leads: {} });
// Written beside the file and moved into place, so the other run never reads half a file. Windows refuses the
// move while the other run has the file open, for a moment: try again.
function saveState(file, s) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.new`, JSON.stringify(s, null, 1) + "\n");
  for (let i = 0; ; i++) {
    try { return fs.renameSync(`${file}.new`, file); }
    catch (e) { if (i >= 100 || !["EPERM", "EACCES", "EBUSY"].includes(e.code)) throw e; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20); }
  }
}
const SETTLED = path.join(DIR, "settled.json");
const loadSettled = () => (fs.existsSync(SETTLED) ? JSON.parse(fs.readFileSync(SETTLED, "utf8")) : {}); // id -> "hash date real|fine"
const files = () => (fs.existsSync(DIR) ? fs.readdirSync(DIR).filter((f) => f.endsWith(".json") && f !== "settled.json").map((f) => path.join(DIR, f)) : []);
const readBy = (states) => new Set(states.flatMap((s) => Object.entries(s.checked).map(([id, v]) => `${id} ${v.split(" ")[0]}`)));
const keyOf = (q) => `${q.id} ${contentHash(q)}`;
// Questions no model has read as they are now, for can-run.
const unread = (questions, seen = readBy(files().map(loadState))) => questions.filter((q) => !SKIP.has(q.category) && !seen.has(keyOf(q)));

// The options in an order that has nothing to do with the bank's.
const shown = (q) => [...q.options].sort((a, b) => (sha(q.id + a) < sha(q.id + b) ? -1 : 1));
const buildPrompt = (qs) => [PROMPT, ...qs.map((q, i) => `\n${i + 1}. ${q.question}\n${shown(q).map((o, k) => `  ${LETTERS[k]}) ${o}`).join("\n")}`)].join("\n");

// What one answer says against a question, or null (openLeads leaves out those with key "false").
function flagOf(q, r) {
  const said = shown(q).map((o, k) => [o, r[LETTERS[k]]]);
  const also = said.filter(([o, v]) => o !== q.answer && v !== "false").map(([o, v]) => (v === "true" ? o : `${o} (arguable)`));
  const key = said.find(([o]) => o === q.answer)?.[1], claim = r.false_claim.trim().replace(/^(none|n\/a|no)\.?$/i, "");
  return also.length || key === "false" || claim ? { also, key, claim, why: r.why.trim() } : null;
}

// Everything it touches can be passed in, so the tests need no model, state file or git.
async function check({ batch, limit, questions, pushed, state, others = () => new Set(), ask = askModel, save, log = logEvent }) {
  const { model } = currentProvider(), start = sha(model);
  const place = new Map(questions.map((q) => [q.id, sha(q.id)])), order = (a, b) => (place.get(a.id) < place.get(b.id) ? -1 : 1);
  const taken = others(); // once: it reads every saved file
  const all = unread(onlyPublic(questions, pushed), readBy([state])).filter((q) => !taken.has(keyOf(q))).sort(order);
  const todo = [...all.filter((q) => place.get(q.id) >= start), ...all.filter((q) => place.get(q.id) < start)].slice(0, limit), total = todo.length;
  console.log(`Judging every option with ${model}: ${total} questions, ${batch} per call`);
  log("run_start", { tool: "option-check", ...currentProvider(), todo: total });
  const started = Date.now(), usage = usageMeter();
  let done = 0, found = 0, skipped = 0, size = batch;
  while (todo.length) {
    const seen = others(), call = [];
    while (todo.length && call.length < size) { const q = todo.shift(); if (seen.has(keyOf(q))) skipped++; else call.push(q); }
    if (!call.length) break;
    const t0 = Date.now();
    console.log(`  Asking ${model}: ${call.length} questions, ${done} of ${total} done so far...`);
    let res;
    try { res = await ask(buildPrompt(call), { schema: SCHEMA, effort: "medium", onUsage: usage.add }); }
    catch (e) {
      if (!tooBig(e)) { console.error(`Stopped, progress saved: ${e.message}`); log("stop", { reason: e.message, kind: e.kind }); process.exitCode = 1; return; }
      if (call.length > 1) { size = Math.ceil(call.length / 2); todo.unshift(...call); console.error(`  ${e.message}: asking again with ${size}`); log("split", { size: call.length, reason: e.message }); }
      else { console.error(`  ${e.message}: ${call[0].id} left for a later run`); log("skip", { size: 1, reason: e.message }); skipped++; }
      continue;
    }
    size = batch; // a timeout is mostly a busy provider: back to full calls after one answer
    let here = 0;
    for (const r of res) {
      const q = call[r.n - 1];
      if (!q) continue;
      state.checked[q.id] = `${contentHash(q)} ${today()}`;
      delete state.leads[q.id];
      const flag = flagOf(q, r);
      if (flag) { state.leads[q.id] = { ...flag, hash: contentHash(q), date: today() }; here++; found++; }
    }
    save(state);
    done += call.length;
    const secs = (Date.now() - t0) / 1000, perMin = done / (Math.max(1, Date.now() - started) / 60000);
    log("batch", { done, todo: total, size: call.length, secs, tokens: usage.take(), model, totalFlagged: found, perMin });
    console.log(`  ${done}/${total} | this call: ${here} flagged in ${secs.toFixed(0)}s | ${found} so far | ~${Math.ceil((total - done - skipped) / perMin)} min left`);
  }
  log("run_end", { done, flagged: found, skipped, left: total - done - skipped, mins: +((Date.now() - started) / 60000).toFixed(1), tokens: usage.total });
}

async function run({ batch, limit }) {
  const file = fileOf(currentProvider().model);
  claim([file]);
  warnSameModel(currentProvider());
  const others = () => readBy(files().filter((f) => f !== file).map(loadState));
  await check({ batch, limit, questions: loadQuestions(), state: loadState(file), others, save: (s) => saveState(file, s) });
}

// Questions from which we once took a wrong option that was also right, as they were before, among as many of
// today's questions that earlier checks passed. All of it was public. Saves nothing.
const EXAM = { from: "cf3bb22", to: "cb27ce7" };
async function exam({ batch, part }) {
  const git = (...a) => execFileSync("git", a, { cwd: path.join(__dirname, ".."), maxBuffer: 3e8, encoding: "utf8" });
  const bankAt = (c) => new Map(git("ls-tree", "--name-only", c, "data/questions/").trim().split("\n").flatMap((f) => JSON.parse(git("show", `${c}:${f}`)).map((q) => [q.id, { ...q, category: path.basename(f, ".json") }])));
  const before = bankAt(EXAM.from), after = bankAt(EXAM.to), faults = new Map();
  for (const [id, a] of before) {
    const b = after.get(id), gone = b && a.options.filter((o) => !b.options.includes(o));
    if (b && !SKIP.has(a.category) && a.question === b.question && a.answer === b.answer && gone.length === 1) faults.set(id, gone[0]);
  }
  const clean = loadQuestions().filter((q) => !SKIP.has(q.category) && before.has(q.id) && contentHash(before.get(q.id)) === contentHash(q)).sort((a, b) => (sha(a.id) < sha(b.id) ? -1 : 1)).slice(0, faults.size);
  const [nth, parts] = part.split("/").map(Number);
  const questions = [...[...faults.keys()].map((id) => before.get(id)), ...clean].filter((_, i) => i % parts === nth - 1), state = { checked: {}, leads: {} }, t = Date.now();
  let stopped = false; // in the run log as an exam, so the dashboard shows it, also when the model was too busy
  const log = (type, d) => { if (type === "stop") stopped = true;
    if (type === "run_start") logEvent("exam_start", { ...d, check: "options", questions: d.todo }); else if (type === "batch") logEvent("exam_part", { done: d.done, of: d.todo, secs: d.secs }); else if (type !== "run_end") logEvent(type, d); };
  await check({ batch, limit: 1e9, questions, pushed: new Map(questions.map((q) => [q.id, contentHash(q)])), state, save() {}, log });
  const read = (id) => state.checked[id], hit = [...faults].filter(([id, o]) => state.leads[id]?.also.some((x) => x === o || x === `${o} (arguable)`));
  const noise = clean.filter((q) => state.leads[q.id]);
  const of = [...faults.keys()].filter(read).length, good = clean.filter((q) => read(q.id)).length;
  if (!stopped) logEvent("exam_end", { ...currentProvider(), check: "options", caught: hit.length, of, falseAlarms: noise.length, good });
  console.log(`Exam: ${hit.length} of ${of} known second answers found; ${noise.length} of ${good} other questions flagged; ${Math.round((Date.now() - t) / 1000)} s`);
}

// Open: flagged, not settled, and the question still as it was read. A flag that calls our own answer false is
// left out: in the first 132 flags that was 46 times, always the model mixing up its letters (the reason often
// named our answer), and the fact checks already look for wrong answers.
function openLeads(questions = loadQuestions(), settled = loadSettled(), states = files().map((f) => [path.basename(f, ".json"), loadState(f)])) {
  const byId = new Map(questions.map((q) => [q.id, q]));
  return states.flatMap(([model, s]) => Object.entries(s.leads).map(([id, l]) => ({ id, ...l, q: byId.get(id), model })))
    .filter((l) => l.key !== "false" && l.q && contentHash(l.q) === l.hash && settled[l.id]?.split(" ")[0] !== l.hash);
}
function leads(idsOnly) {
  for (const l of openLeads()) {
    if (idsOnly) { console.log(l.id); continue; }
    console.log(`${l.id}  ${l.q.question}\n   => ${l.q.answer} | ${l.q.options.filter((o) => o !== l.q.answer).join(" / ")}`
      + `${l.also.length ? `\n   also right: ${l.also.join("; ")}` : ""}${l.key === "true" ? "" : `\n   our answer: ${l.key}`}${l.claim ? `\n   false claim: ${l.claim}` : ""}\n   why: ${l.why}`);
  }
}

// Works on questions already fixed or cut too: the flag's own hash is what counts. A question reworded between two
// models' reads has a flag from each: the open one goes first, then the newest.
const flagsById = (states, open) => new Map([...states.flatMap((s) => Object.entries(s.leads)).sort(([, a], [, b]) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)), ...open.map((l) => [l.id, l])]);
function settle(ids, verdict) {
  claim([SETTLED]);
  const flags = flagsById(files().map(loadState), openLeads()), wrong = ids.filter((id) => !flags.has(id));
  if (wrong.length) throw new Error(`no flag for ${wrong.join(" ")}`);
  saveState(SETTLED, { ...loadSettled(), ...Object.fromEntries(ids.map((id) => [id, `${flags.get(id).hash} ${today()} ${verdict}`])) });
}

// For the dashboard's table of checks.
function progress(questions) {
  const states = files().map((f) => [path.basename(f, ".json"), loadState(f)]), settled = Object.values(loadSettled());
  const eligible = questions.filter((q) => !SKIP.has(q.category)), dates = states.flatMap(([, s]) => Object.values(s.checked).map((v) => v.split(" ")[1])).sort();
  return { of: eligible.length, covered: eligible.length - unread(questions, readBy(states.map(([, s]) => s))).length, open: openLeads(questions, loadSettled(), states).length,
    flagged: settled.length, real: settled.filter((v) => v.endsWith(" real")).length, last: dates.pop() || null, by: Object.fromEntries(states.map(([m, s]) => [m, Object.keys(s.checked).length])) };
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const flag = (name) => (rest.find((a) => a.startsWith(`--${name}=`)) || "").split("=")[1];
  if (command === "run" || command === "exam") {
    if (!flag("provider")) throw new Error(`${command} needs --provider and --model`);
    useProvider(flag("provider"), flag("model"), { loose: rest.includes("--loose") });
    teeConsole();
    await (command === "run" ? run : exam)({ batch: Number(flag("batch") || 10), limit: Number(flag("limit") || 1e9), part: flag("part") || "1/1" });
  } else if (command === "leads") leads(rest.includes("--ids"));
  else if ((command === "done" || command === "fine") && rest.length) settle(rest, command === "done" ? "real" : "fine");
  else throw new Error("usage: option-check.js run|exam|leads|done|fine (see the top of this file)");
}

module.exports = { check, flagOf, flagsById, shown, unread, openLeads, progress, loadState, saveState };

if (require.main === module) main().catch((e) => { console.error(e.message); process.exit(1); });
