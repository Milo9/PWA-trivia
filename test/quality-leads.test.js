const test = require("node:test");
const assert = require("node:assert/strict");
const Q = require("../scripts/quality-leads.js");

const make = (question, answer, others = ["Cumin", "Turmeric", "Saffron"]) => ({ category: "c", question, options: [answer, ...others], answer });

test("stemNamesAnswer catches an answer word given away by the question", () => {
  assert.equal(Q.stemNamesAnswer(make("Which spice is made from the berries of a sumac shrub?", "Sumac")), "sumac");
  assert.equal(Q.stemNamesAnswer(make("Which spice colours paella yellow?", "Sumac")), null);
  // Shared by a wrong option too, so it gives nothing away.
  assert.equal(Q.stemNamesAnswer(make("Which treaty ended the war?", "Treaty of Ghent", ["Treaty of Paris", "Treaty of Rome", "Treaty of Lund"])), null);
});

test("lengthGiveaway needs an answer that is both long and much longer than the rest", () => {
  assert.equal(Q.lengthGiveaway(make("What is lagniappe?", "A small gift from a merchant")), true);
  assert.equal(Q.lengthGiveaway(make("What is lagniappe?", "A small gift")), false);
  assert.equal(Q.lengthGiveaway(make("What is it?", "A small gift from a merchant", ["A large fine from a merchant", "x", "y"])), false);
});

test("needlessAsOf flags fixed facts, not changing ones", () => {
  assert.equal(Q.needlessAsOf(make("How much firewood is in a full cord as of 2026?", "128 cubic feet")), true);
  assert.equal(Q.needlessAsOf(make("As of 2026, who holds the marathon record?", "X")), false);
  assert.equal(Q.needlessAsOf(make("How much firewood is in a full cord?", "128 cubic feet")), false);
});

test("clumsyWording catches stems cut short, not normal endings", () => {
  assert.equal(Q.clumsyWording(make("Nereid has a very eccentric orbit, with eccentricity about?", "0.75")), true);
  assert.equal(Q.clumsyWording(make("What is age gap between Rachel and Tag?", "Six years")), true);
  for (const ok of ["What is the song about?", "Who is the prize named for?", "What animal is it?", "What is a jeepney decorated with?"]) {
    assert.equal(Q.clumsyWording(make(ok, "X")), false, ok);
  }
});

test("templateRuns groups stems that differ only in names and numbers", () => {
  assert.equal(Q.templateKey("What is the diameter of Saturn's moon Phoebe?"), Q.templateKey("What is the diameter of Jupiter's moon Io?"));
  const moons = Array.from({ length: Q.TEMPLATE_RUN_MIN }, (_, i) => make(`What is the diameter of Saturn's moon M${i}?`, `${i} km`));
  const runs = [...Q.templateRuns([...moons, make("Who wrote Emma?", "Austen")]).values()];
  assert.deepEqual(runs.map((r) => r.length), [moons.length]);
  assert.equal(Q.templateRuns(moons.slice(1)).size, 0);
});
