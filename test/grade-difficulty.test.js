const test = require("node:test");
const assert = require("node:assert/strict");
const { buildPrompt, batchProblem, gradeOf } = require("../scripts/grade-difficulty.js");
const { contentHash } = require("../scripts/second-opinion.js");

const q = { id: "general-001", category: "general", question: "Capital of France?", options: ["Paris", "Lyon", "Nice", "Lille"], answer: "Paris" };
const answers = (grades) => grades.map((grade, i) => ({ n: i + 1, grade }));

test("batchProblem rejects missing, repeated and all-one-level answers", () => {
  const mixed = Array.from({ length: 50 }, (_, i) => (i % 5) + 1);
  assert.equal(batchProblem(answers(mixed), 50), null);
  assert.ok(batchProblem(answers(mixed.slice(1)), 50));
  assert.ok(batchProblem(answers(mixed).map((r) => ({ ...r, n: 1 })), 50));
  assert.ok(batchProblem(answers(mixed.map(() => 1)), 50));
  assert.equal(batchProblem(answers([2, 2, 2]), 3), null, "a short last batch may agree");
});

test("an edited question loses its grade, and the prompt doesn't mark the answer", () => {
  const state = { [q.id]: `${contentHash(q)} 4 2026-12-19 m` };
  assert.equal(gradeOf(state, q), 4);
  assert.equal(gradeOf(state, { ...q, question: "Capital of France today?" }), null);
  assert.equal(gradeOf({}, q), null);
  const listed = buildPrompt([q]).split("\n").pop();
  for (const o of q.options) assert.equal(listed.split(o).length, 2);
});
