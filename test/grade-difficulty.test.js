const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const { buildPrompt, batchProblem, gradeOf, markNoIdea, removeNoIdea } = require("../scripts/grade-difficulty.js");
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

test("a player's no-idea mark means level 5, even after an edit, and isn't added twice", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "no-idea-")), file = path.join(dir, "no-idea.json");
  try {
    assert.deepEqual(markNoIdea([q.id, q.id], file), [q.id]);
    assert.deepEqual(markNoIdea([q.id], file), []);
    const marks = JSON.parse(fs.readFileSync(file, "utf8"));
    const state = { [q.id]: `${contentHash(q)} 1 2026-12-19 m` };
    assert.equal(gradeOf(state, q), 1);
    assert.equal(gradeOf(state, q, marks), 5);
    assert.equal(gradeOf(state, { ...q, question: "Edited?" }, marks), 5);
    // A removed mark goes back to the model's grade, and the next pull can't re-add it.
    removeNoIdea([q.id], file);
    assert.equal(gradeOf(state, q, JSON.parse(fs.readFileSync(file, "utf8"))), 1);
    assert.deepEqual(markNoIdea([q.id], file), []);
    assert.throws(() => removeNoIdea([q.id], file), /not marked/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
