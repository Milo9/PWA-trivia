const test = require("node:test");
const assert = require("node:assert/strict");
const { buildPrompt, compare, shownOptions, contentHash } = require("../scripts/second-opinion.js");

const q = { id: "general-001", question: "Capital of France?", options: ["Paris", "Lyon", "Nice", "Lille"], answer: "Paris" };
const letter = (option) => "ABCD"[shownOptions(q).indexOf(option)];
const result = (over) => ({ n: 1, best: letter("Paris"), also_defensible: [], confidence: "high", note: "", ...over });

test("compare maps letters back through the shown order", () => {
  assert.equal(compare(q, result()), null);
  assert.equal(compare(q, result({ best: letter("Lyon") })).kind, "mismatch");
  assert.equal(compare(q, result({ best: letter("Lyon") })).picked, "Lyon");
  assert.deepEqual(compare(q, result({ also_defensible: [letter("Nice"), letter("Paris")] })).also, ["Nice"]);
  assert.equal(compare(q, result({ note: "outdated" })).kind, "note");
  assert.equal(compare(q, undefined), undefined);
});

test("the prompt never marks the stored answer, and edits change the hash", () => {
  const prompt = buildPrompt([q]);
  for (const o of q.options) assert.equal(prompt.split(o).length, 2);
  assert.doesNotMatch(prompt, /\*|general-001|stored/);
  assert.notEqual(contentHash(q), contentHash({ ...q, answer: "Lyon" }));
  assert.equal(contentHash(q), contentHash({ ...q, options: [...q.options].reverse() }));
});
