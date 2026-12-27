const test = require("node:test"), assert = require("node:assert");
const { passagesOf, searcher, pick, verdictOf, openLeads, hash } = require("../scripts/wiki-check.js");

const q = { id: "a-1", question: "Which country borders both Norway and Finland?", options: ["Sweden", "Russia", "Denmark", "Estonia"], answer: "Sweden" };
const x = (o) => ({ n: 1, quote: "", answer: "not shown", option: "none", also: "none", problem: "none", ...o });

test("wiki-check: each kind of answer gets its verdict", () => {
  assert.equal(verdictOf(q, x({ answer: "Sweden", option: "sweden" })), "supported");
  assert.equal(verdictOf(q, x({ answer: "Russia", option: "Russia" })), "contradicted");
  assert.equal(verdictOf(q, x({ answer: "Sweden", option: "Sweden", also: "Russia" })), "also right");
  assert.equal(verdictOf(q, x({ answer: "Sweden", option: "Sweden", also: "Sweden" })), "supported");
  assert.equal(verdictOf(q, x({ answer: "Sweden", option: "Sweden", problem: "It was 1936, not 1955" })), "detail differs");
  assert.equal(verdictOf(q, x({ problem: "It was London" })), "detail differs");
  assert.equal(verdictOf(q, x({ answer: "Lapland" })), "other answer");
  assert.equal(verdictOf(q, x({})), "not found");
});

test("wiki-check: wiki markup is removed and the best passage comes first", () => {
  const pages = { Norway: "'''Norway''' borders [[Sweden|the Swedes]] and [[Russia]].<ref>x</ref>\nIts capital is [[Oslo]], a city on a fjord in the south.", Cheese: "Cheese is made from milk, by Norway's farmers too, as everywhere else." };
  assert.equal(passagesOf("Norway", pages.Norway)[0].text, "Norway borders the Swedes and Russia . Its capital is Oslo, a city on a fjord in the south.".replace("Russia . ", "Russia.  "));
  const search = searcher(pages);
  assert.equal(search(["Norway", "Cheese"], "Which country borders Norway?", 1)[0].title, "Norway");
  assert.deepEqual(search(["Cheese"], "borders Sweden", 3), []);
  assert.ok(pick(search, ["Norway"], q).length === 1);
});

test("wiki-check: leads wait for enough readers and leave out judged and edited questions", () => {
  const flagged = { hash: hash(q), verdict: "also right" }, fine = { hash: hash(q), verdict: "supported" }, lost = { hash: hash(q), verdict: "not found" };
  const kinds = (reads, resolved = {}) => openLeads(reads, [q], resolved, 2).map((l) => l.kind);
  assert.deepEqual(kinds([["m1", { "a-1": flagged }]]), []);
  assert.deepEqual(kinds([["m1", { "a-1": flagged }], ["m2", { "a-1": fine }]]), ["flagged by one"]);
  assert.deepEqual(kinds([["m1", { "a-1": flagged }], ["m2", { "a-1": flagged }]]), ["flagged by more than one"]);
  assert.deepEqual(kinds([["m1", { "a-1": lost }], ["m2", { "a-1": lost }]]), ["not found"]);
  assert.deepEqual(kinds([["m1", { "a-1": lost }], ["m2", { "a-1": fine }]]), []);
  assert.deepEqual(kinds([["m1", { "a-1": flagged }], ["m2", { "a-1": flagged }]], { "a-1": { hash: hash(q) } }), []);
  assert.deepEqual(openLeads([["m1", { "a-1": flagged }], ["m2", { "a-1": flagged }]], [{ ...q, question: "Edited?" }], {}, 2), []);
});

test("wiki-check: --until is the next time the clock shows it", () => {
  const { untilTime } = require("../scripts/wiki-check.js"), at = (d, h, m) => new Date(2026, 0, d, h, m).getTime();
  assert.equal(untilTime("02:50", at(5, 21, 0)), at(6, 2, 50));
  assert.equal(untilTime("02:50", at(5, 1, 0)), at(5, 2, 50));
  assert.equal(untilTime("", 0), Infinity);
  assert.throws(() => untilTime("soon", at(5, 1, 0)));
});

test("wiki-check: a problem that only says the excerpts are silent or agree is not a flag", () => {
  const { emptyProblem } = require("../scripts/wiki-check.js");
  for (const p of ["The excerpts do not name the refrigerant replaced by water.", "The question says it was founded in the year listed; excerpts say founded 1948, consistent.", "The excerpts do not show this, no contradiction is found."]) assert.equal(emptyProblem(p), true, p);
  for (const p of ["The excerpts say it was 1936, not 1955", "The excerpts do not say 1932; they say 1935.", "The excerpts do not mention him as founder but name his brother.", "This is inconsistent with the excerpt", "The excerpts do not state gold; the medal was bronze, however", ""]) assert.equal(emptyProblem(p), false, p);
  const said = (problem) => ({ hash: hash(q), verdict: "detail differs", found: "not shown", problem }), lost = { hash: hash(q), verdict: "not found" };
  const kinds = (a, b) => openLeads([["m1", { "a-1": a }], ["m2", { "a-1": b }]], [q], {}, 2).map((l) => l.kind);
  assert.deepEqual(kinds(said("The excerpts do not say which."), lost), ["not found"]);
  assert.deepEqual(kinds(said("It was London"), lost), ["flagged by one"]);
});
