const test = require("node:test");
const assert = require("node:assert/strict");
const R = require("../scripts/quality-read.js");
const H = require("../scripts/health.js");
const G = require("../scripts/grade-difficulty.js");
const { openLeads } = require("../scripts/quality-leads.js");
const { contentHash, onlyPublic, changedQuestions } = require("../scripts/second-opinion.js");

const make = (n) => ({ id: `general-${String(n).padStart(3, "0")}`, category: "general", question: `Question ${n}?`, options: ["Paris", "Lyon", "Nice", "Lille"], answer: "Paris" });

test("a batch that misses the planted question, or flags nearly everything, is rejected", () => {
  const results = (flaws) => flaws.map((flaw, i) => ({ n: i + 1, flaw, note: "" }));
  assert.equal(R.batchProblem(results(["none", "unclear", "none"]), 3, 2), null);
  assert.match(R.batchProblem(results(["unclear", "none", "none"]), 3, 2), /planted/);
  assert.match(R.batchProblem(results(["none", "unclear"]), 3, 2), /answers/);
  assert.match(R.batchProblem(results(Array(30).fill("options")), 30, 2), /flagged/);
});

test("readBatch hides the planted question and lines results up with the questions", async () => {
  const qs = Array.from({ length: 12 }, (_, i) => make(i));
  // A stand-in model: flags the planted question and Question 7.
  const ask = async (prompt) => prompt.split("\n").filter((l) => /^\d+\. \[/.test(l)).map((l) => ({
    n: Number(l.split(".")[0]), flaw: /no wait|Question 7\?/.test(l) ? "unclear" : "none", note: " x ",
  })).reverse();
  const out = await R.readBatch(qs, { ask });
  assert.equal(out.length, 12);
  assert.deepEqual(out.map((r, i) => (r.flaw === "none" ? null : i)).filter((i) => i !== null), [7]);
  await assert.rejects(R.readBatch(qs, { ask: async (p) => (await ask(p)).map((r) => ({ ...r, flaw: "none" })) }), /bad batch twice/);
});

test("the exam counts caught flaws and false alarms separately", () => {
  const exam = [{ flaw: "broken", bad: "b1", good: "g1" }, { flaw: "broken", bad: "b2", good: null }];
  assert.deepEqual(R.scoreExam(exam, (q) => q === "b1" || q === "g1"), { broken: { caught: 1, bad: 2, falseAlarms: 1, good: 1 } });
});

test("a judged lead stays quiet, but a different kind of lead on the same question doesn't", () => {
  const q = { ...make(1), question: "Which Paris is it as of 2026?" };
  assert.deepEqual(openLeads(q, {}, "h").map((l) => l.type), ["stem", "asof"]);
  assert.deepEqual(openLeads(q, { [q.id]: "h stem" }, "h").map((l) => l.type), ["asof"]);
  assert.deepEqual(openLeads(q, { [q.id]: "h stem,asof" }, "edited").map((l) => l.type), ["stem", "asof"]);
});

test("grades from another rubric version don't count; ones without a version are version 1", () => {
  const q = make(1), h = contentHash(q);
  assert.equal(G.gradeOf({ [q.id]: `${h} 3 2026-12-19 m` }, q), 3);
  assert.equal(G.gradeOf({ [q.id]: `${h} 3 2026-12-19 m v1` }, q), 3);
  assert.equal(G.gradeOf({ [q.id]: `${h} 3 2026-12-19 m v99` }, q), null);
});

test("rechecks: due a year after the last look, and again at once if edited", () => {
  const q = { ...make(1), question: "As of 2026, who holds the record?" }, h = contentHash(q);
  assert.ok(H.isTimeSensitive(q));
  assert.ok(!H.isTimeSensitive({ ...q, question: "As of 2026, which letter is a single dot in Morse code?" }));
  const state = { checked: { [q.id]: `${h} 2026-12-01 m` } };
  assert.equal(H.recheckDue(q, {}, state), "2027-12-01");
  assert.equal(H.recheckDue(q, { [q.id]: `${h} 2027-06-01` }, state), "2028-05-31");
  assert.equal(H.recheckDue({ ...q, question: "As of 2027, who holds the record?" }, {}, state), null);
});

test("changedQuestions finds new and edited ones only", () => {
  const a = make(1), b = make(2), c = make(3);
  const committed = new Map([[a.id, contentHash(a)], [b.id, "old"]]);
  assert.deepEqual(changedQuestions([a, b, c], committed).map((q) => q.id), [b.id, c.id]);
});

test("a new or edited question isn't sent to the model until it's pushed", () => {
  const [same, edited, added] = [make(1), make(2), make(3)];
  const pushed = new Map([[same.id, contentHash(same)], [edited.id, contentHash({ ...edited, question: "Old wording?" })]]);
  assert.deepEqual(onlyPublic([same, edited, added], pushed).map((q) => q.id), [same.id]);
});

test("the second look lines up its verdicts and insists on one per question", async () => {
  const flagged = [1, 2, 3].map((n) => ({ q: make(n), flaw: "unclear", note: "x" }));
  const all = [{ n: 3, keep: true, why: "c" }, { n: 1, keep: false, why: "a" }, { n: 2, keep: true, why: "b" }];
  assert.deepEqual((await R.confirmBatch(flagged, { ask: async () => all })).map((r) => r.keep), [false, true, true]);
  await assert.rejects(R.confirmBatch(flagged, { ask: async () => all.slice(1) }), /second look twice/);
});

test("a grammar word shared by the question and the answer isn't a giveaway", () => {
  const { stemNamesAnswer } = require("../scripts/quality-leads.js");
  const options = ["The hall where he teaches", "A park", "A cafe", "A museum"];
  assert.equal(stemNamesAnswer({ question: "Where does Ross hide?", options, answer: options[0] }), null);
  assert.equal(stemNamesAnswer({ question: "In which hall or place teaches Ross?", options, answer: options[0] }), "teaches");
});

test("repeats are found across wordings, and differing answers are kept apart", () => {
  const { findPairs, groupPairs } = require("../scripts/repeats.js");
  const ask = (n, question, answer) => ({ ...make(n), question, answer });
  const bank = [
    ask(1, "Which Norwegian dish is rehydrated with lye?", "Lutefisk"),
    ask(2, "What Norwegian dish is stockfish rehydrated in lye?", "The lutefisk"),
    ask(3, "How many tiles does a Scrabble rack hold?", "Seven"),
    ask(4, "In Scrabble, how many tiles does a rack hold?", "7 tiles"),
    ask(5, "How many tiles does a full Scrabble rack hold?", "Eight"),
    ask(6, "Which show is 'More power' from?", "Friends"),
    ask(7, "Which show is 'Bazinga' from?", "Friends"),
  ];
  const ids = (kind) => groupPairs(findPairs(bank, kind, 0.4)).map((g) => g.map((q) => bank.indexOf(q) + 1).sort().join(" ")).sort();
  assert.deepEqual(ids("list"), ["1 2", "3 4"]);
  assert.deepEqual(ids("clash"), ["3 4 5"]);
});
