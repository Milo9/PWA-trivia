#!/usr/bin/env node
// Vets a drafted batch before it is merged, with the same checks the bank gets:
//   1. check-draft.js (shape, wording repeats against the bank and the draft itself)
//   2. a blind fact check: the model answers without seeing the key (second-opinion.js's prompt)
//   3. the quality read: giveaways, unclear wording, broken options (quality-read.js's checklist)
//   4. repeats in meaning: each draft question goes to the model with every bank and draft
//      question that shares its answer (dupe-hunt.js's prompt)
//   5. a stronger model judges every fact and quality flag (it advises; nothing is dropped)
// Every finding is a lead to read before merging, never a verdict.
//
//   node scripts/vet-draft.js <draft.js> [--model=claude-haiku-5-5] [--judge=claude-sonnet-5-5] [--provider=claude|claude-cli]
//   node scripts/vet-draft.js report <draft.js>    # print the last report again
//   node scripts/vet-draft.js record <draft.js>    # after merging and pushing: see below
//
// A draft is not public, so it goes only to the paid Claude API (or the Claude
// Code command line), never to a free model: free tiers may train on what they
// get. The free models check the new questions after the push, as usual.
//
// The report is <draft>.vet.json beside the draft; nothing in audit/ changes.
// `record` then carries the fact check and the quality read over to merged
// questions that are word for word as vetted, so the ship reminder doesn't ask
// for them again. A question edited while merging stays unchecked.

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const facts = require("./second-opinion.js");
const reads = require("./quality-read.js");
const { answerKey, PROMPT: REPEAT_PROMPT, SCHEMA: REPEAT_SCHEMA } = require("./dupe-hunt.js");
const { logEvent, teeConsole, claim } = require("./run-log.js");

const ROOT = path.join(__dirname, "..");
const FACT_BATCH = 40, READ_BATCH = 50, REPEAT_BATCH = 120, JUDGE_BATCH = 20;
const reportFile = (draft) => draft.replace(/\.js$/, "") + ".vet.json";
const marked = (q) => facts.shownOptions(q).map((o) => (o === q.answer ? `*${o}` : o)).join(" | ");

function loadDraft(file) {
  const full = path.resolve(file);
  delete require.cache[full];
  const list = require(full);
  if (!Array.isArray(list)) throw new Error(`${file} must export an array`);
  const cats = new Set(JSON.parse(fs.readFileSync(path.join(ROOT, "data", "categories.json"), "utf8")).map((c) => c.id));
  return list.map((q, i) => {
    const id = `draft-${String(i + 1).padStart(3, "0")}`;
    const problem = !cats.has(q.category) ? `unknown category "${q.category}"`
      : !Array.isArray(q.options) || q.options.length !== 4 || new Set(q.options).size !== 4 ? "needs 4 different options"
      : !q.options.includes(q.answer) ? "answer is not one of the options" : null;
    return { ...q, id, n: i + 1, problem };
  });
}

// Puts a verdict on every flag. A judge's answer can stop short without an error
// (22 of 64 flags, 2026-12-22), so the ones left out are asked once more.
async function judgeFlags(leads, ask) {
  for (let round = 0; round < 2; round++) {
    const todo = leads.filter((l) => !l.judge);
    for (let i = 0; i < todo.length; i += JUDGE_BATCH) {
      const part = todo.slice(i, i + JUDGE_BATCH);
      const byN = new Map((await ask(part)).map((r) => [r.n, r.judge]));
      part.forEach((l, j) => { const v = byN.get(j + 1); if (v) l.judge = v; });
    }
  }
}

async function vet(file, { provider, model, judge }) {
  const draft = loadDraft(file);
  const ok = draft.filter((q) => !q.problem);
  for (const q of draft.filter((x) => x.problem)) console.log(`#${q.n}: ${q.problem}, left out of the model checks`);

  console.log(`\n== check-draft ==`);
  const cd = spawnSync(process.execPath, [path.join(__dirname, "check-draft.js"), file], { stdio: "inherit" });

  const meter = facts.usageMeter(), usage = meter.total, onUsage = meter.add;
  const todo = ok.length * 3;
  let done = 0, flagged = 0;
  const started = Date.now();
  const step = (size, found) => { done += size; flagged += found; logEvent("batch", { done, todo, size, secs: 0, tokens: meter.take(), model, totalFlagged: flagged, perMin: done / ((Date.now() - started) / 60000) }); };
  facts.useProvider(provider, model);
  logEvent("run_start", { tool: "vet-draft", ...facts.currentProvider(), todo });

  // Facts: answered blind.
  console.log(`\n== Fact check (${model}, answering without the key) ==`);
  const factLeads = [];
  for (let i = 0; i < ok.length; i += FACT_BATCH) {
    const batch = ok.slice(i, i + FACT_BATCH);
    const byN = new Map((await facts.askModel(facts.buildPrompt(batch), { onUsage })).map((r) => [r.n, r]));
    let found = 0;
    batch.forEach((q, j) => {
      const lead = facts.compare(q, byN.get(j + 1));
      if (lead === undefined) factLeads.push({ id: q.id, kind: "unanswered" });
      else if (lead) { factLeads.push(lead); if (lead.kind !== "note") found++; }
    });
    step(batch.length, found);
  }

  // Quality: the checklist, with a planted broken question in every call.
  console.log(`== Quality read (${model}) ==`);
  const readLeads = [];
  for (let i = 0; i < ok.length; i += READ_BATCH) {
    const batch = ok.slice(i, i + READ_BATCH);
    const res = await reads.readBatch(batch, { onUsage });
    res.forEach((r, j) => { if (r.flaw !== "none") readLeads.push({ id: batch[j].id, flaw: r.flaw, note: r.note }); });
    step(batch.length, res.filter((r) => r.flaw !== "none").length);
  }

  // Repeats in meaning: every group of shared answers that holds a draft question.
  console.log(`== Repeats in meaning (${model}) ==`);
  const groups = new Map();
  for (const q of [...facts.loadQuestions(), ...ok]) { const k = answerKey(q.answer); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(q); }
  const todoGroups = [...groups.values()].filter((qs) => qs.length > 1 && qs.some((q) => q.id.startsWith("draft-")));
  const calls = [];
  let cur = [], size = 0;
  for (const g of todoGroups) { if (size && size + g.length > REPEAT_BATCH) { calls.push(cur); cur = []; size = 0; } cur.push(g); size += g.length; }
  if (cur.length) calls.push(cur);
  const repeats = [];
  for (const call of calls) {
    const numbered = [];
    const lines = call.map((g, gi) => [`Group ${gi + 1}:`, ...g.map((q) => { numbered.push(q); return `${numbered.length}. ${q.question} (answer: ${q.answer})`; })].join("\n"));
    const res = await facts.askModel([REPEAT_PROMPT, ...lines].join("\n"), { schema: REPEAT_SCHEMA, effort: "medium", onUsage });
    let found = 0;
    for (const p of res) {
      const a = numbered[p.a - 1], b = numbered[p.b - 1];
      if (!a || !b || a === b || answerKey(a.answer) !== answerKey(b.answer)) continue;
      if (!a.id.startsWith("draft-") && !b.id.startsWith("draft-")) continue; // a bank pair is dupe-hunt.js's job
      repeats.push({ ids: [a.id, b.id], why: p.why.trim() }); found++;
    }
    step(call.reduce((n, g) => n + g.filter((q) => q.id.startsWith("draft-")).length, 0), found);
  }
  const unpaired = ok.length - todoGroups.reduce((n, g) => n + g.filter((q) => q.id.startsWith("draft-")).length, 0);

  // A stronger model weighs every fact and quality flag.
  facts.useProvider(provider, judge);
  console.log(`== Judging the flags (${judge}) ==`);
  const byId = new Map(ok.map((q) => [q.id, q]));
  const judgeAll = (leads, prompt, schema, line) => judgeFlags(leads, async (part) => {
    const res = await facts.askModel([prompt, ...part.map((l, j) => `${j + 1}. ${line(byId.get(l.id), l)}`)].join("\n"), { schema, effort: "medium", onUsage });
    return res.map((r) => ({ n: r.n, judge: { model: judge, real: r.real, why: r.why.trim() } }));
  });
  const factFlags = factLeads.filter((l) => l.kind === "mismatch" || l.kind === "also-correct");
  await judgeAll(factFlags, facts.FACT_JUDGE, facts.FACT_JUDGE_SCHEMA,
    (q, l) => `[${q.category}] ${q.question} (${marked(q)}) CHALLENGE: ${l.kind === "mismatch" ? `picked "${l.picked}"` : `also accepted "${l.also.join('", "')}"`}`);
  await judgeAll(readLeads, reads.JUDGE, reads.JUDGE_SCHEMA, (q, l) => `[${q.category}] ${q.question} (${marked(q)}) COMPLAINT ${l.flaw}: ${l.note}`);
  step(0, 0); // logs the judge's tokens

  const report = {
    draft: path.basename(file), date: facts.today(), provider, model, judge, usd: +(usage.usd || 0).toFixed(4), checkDraftExit: cd.status,
    // content hashes, so `record` can recognise a question that was merged unchanged
    entries: draft.map((q) => ({ n: q.n, id: q.id, hash: q.problem ? null : facts.contentHash(q), problem: q.problem })),
    facts: factLeads, quality: readLeads, repeats, unpaired,
  };
  fs.writeFileSync(reportFile(file), JSON.stringify(report, null, 1) + "\n");
  logEvent("run_end", { tool: "vet-draft", done: ok.length, flagged: factFlags.length + readLeads.length + repeats.length, left: 0, mins: +((Date.now() - started) / 60000).toFixed(1), tokens: usage, usd: usage.usd || 0 });
  printReport(file, report, draft);
}

function printReport(file, r, draft = loadDraft(file)) {
  const byId = new Map([...facts.loadQuestions(), ...draft].map((q) => [q.id, q]));
  const show = (q) => `${q.id.startsWith("draft-") ? `#${q.n}` : q.id} [${q.difficulty}] ${q.question}\n     ${marked(q)}`;
  const verdict = (l) => (l.judge ? ` || judge: ${l.judge.real ? "REAL" : "doubts it"}, ${l.judge.why}` : " || NO VERDICT");
  const sources = (q) => (q.source ? `\n     source: ${q.source}` : "");
  console.log(`\n=== ${r.draft}: ${r.entries.length} questions, vetted ${r.date} by ${r.model}, flags judged by ${r.judge} ($${r.usd}) ===`);
  if (r.checkDraftExit) console.log(`check-draft exited ${r.checkDraftExit}: read its output above.`);
  const real = (l) => l.judge?.real;
  const sorted = (ls) => [...ls].sort((a, b) => (real(b) ? 1 : 0) - (real(a) ? 1 : 0));
  const fl = r.facts.filter((l) => l.kind === "mismatch" || l.kind === "also-correct");
  console.log(`\n-- Facts: ${fl.length} flagged, ${fl.filter(real).length} judged real --`);
  for (const l of sorted(fl)) { const q = byId.get(l.id); console.log(`${show(q)}\n     ${l.kind === "mismatch" ? `answered ${l.picked}` : `also ${l.also.join(", ")}`}${l.note ? ` (${l.note})` : ""}${verdict(l)}${sources(q)}`); }
  const unjudged = [...fl, ...r.quality].filter((l) => !l.judge).length;
  if (unjudged) console.log(`\nWARNING: ${unjudged} flag(s) got no verdict from the judge. Check those yourself; they are not cleared.`);
  const notes = r.facts.filter((l) => l.kind === "note");
  if (notes.length) { console.log(`\n-- Fact notes (weakest leads): ${notes.length} --`); for (const l of notes) console.log(`#${byId.get(l.id).n}: ${l.note}`); }
  const missing = r.facts.filter((l) => l.kind === "unanswered").length;
  if (missing) console.log(`(${missing} not answered by the model)`);
  console.log(`\n-- Quality: ${r.quality.length} flagged, ${r.quality.filter(real).length} judged real --`);
  for (const l of sorted(r.quality)) console.log(`${show(byId.get(l.id))}\n     ${l.flaw}: ${l.note}${verdict(l)}`);
  console.log(`\n-- Repeats in meaning: ${r.repeats.length} pair(s); ${r.unpaired} draft question(s) share no answer, so only check-draft compared them --`);
  for (const p of r.repeats) { const [a, b] = p.ids.map((id) => byId.get(id)); console.log(`${show(a)}\n  ${show(b)}\n     (${p.why})`); }
}

// After merging and pushing: carry the checks over to the merged questions that
// are word for word as vetted. Edited ones stay unchecked for the usual runs.
function record(file) {
  const r = JSON.parse(fs.readFileSync(reportFile(file), "utf8"));
  const vetted = new Map(r.entries.filter((e) => e.hash).map((e) => [e.hash, e]));
  const factFlags = new Set(r.facts.filter((l) => l.kind === "mismatch" || l.kind === "also-correct").map((l) => l.id));
  claim([facts.STATE_FILE, reads.STATE_FILE]);
  const factState = facts.loadState(), readState = reads.loadState();
  let n = 0;
  for (const q of facts.loadQuestions()) {
    const e = vetted.get(facts.contentHash(q));
    if (!e || factState.checked[q.id] || readState.checked[q.id]) continue; // only new questions, never overwrite a record
    // A flag left as it stood was settled as fine before the merge.
    factState.checked[q.id] = `${e.hash} ${r.date} ${r.model}`;
    if (factFlags.has(e.id)) factState.resolved.push({ id: q.id, verdict: "false", date: facts.today(), note: "vet-draft flag, kept as vetted" });
    readState.checked[q.id] = `${e.hash} v${reads.CHECKLIST_VERSION} ${r.date} ${r.model}`;
    n++;
  }
  fs.writeFileSync(facts.STATE_FILE, JSON.stringify(factState, null, 1) + "\n");
  fs.writeFileSync(reads.STATE_FILE, JSON.stringify(readState, null, 1) + "\n");
  console.log(`Recorded the fact check and quality read for ${n} of ${vetted.size} vetted question(s); the rest were edited or not merged.`);
}

async function main() {
  const args = process.argv.slice(2);
  const flag = (name, dflt) => (args.find((a) => a.startsWith(`--${name}=`)) || `=${dflt}`).split("=").slice(1).join("=");
  const files = args.filter((a) => !a.startsWith("--"));
  if (files[0] === "record") return record(files[1]);
  if (files[0] === "report") return printReport(files[1], JSON.parse(fs.readFileSync(reportFile(files[1]), "utf8")));
  if (!files[0]) throw new Error("usage: vet-draft.js <draft.js> | record <draft.js> | report <draft.js>");
  const provider = flag("provider", "claude");
  // A draft isn't public: only the paid Claude API, or a model on this PC (lmstudio), may see it. The user's decision, 2026-12-21.
  if (!["claude", "claude-cli", "lmstudio"].includes(provider)) throw new Error("a draft isn't public yet, so it goes only to Claude (--provider=claude or claude-cli) or a local model (--provider=lmstudio)");
  teeConsole();
  await vet(files[0], { provider, model: flag("model", "claude-haiku-5-5"), judge: flag("judge", "claude-sonnet-5-5") });
}

if (require.main === module) main().catch((e) => { console.error(e.message); try { logEvent("stop", { reason: e.message, kind: e.kind }); } catch {} process.exit(1); });
module.exports = { loadDraft, record, judgeFlags };
