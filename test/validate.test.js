const test = require("node:test");
const assert = require("node:assert/strict");
const { jaccard, nearDuplicatePairs } = require("../scripts/validate.js");

// nearDuplicatePairs replaced an all-pairs loop; it must find exactly the
// same pairs (validate's warnings are compared run to run by humans).
test("nearDuplicatePairs matches a brute-force all-pairs scan", () => {
  let seed = 7;
  const rng = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  const vocab = Array.from({ length: 30 }, (_, i) => `w${i}`);
  const sets = Array.from({ length: 400 }, () => {
    const size = Math.floor(rng() * 7); // includes empty sets, which score 1 against each other
    return new Set(Array.from({ length: size }, () => vocab[Math.floor(rng() ** 2 * vocab.length)]));
  });
  for (const threshold of [0.5, 0.7, 0.85]) {
    const expected = [];
    for (let i = 0; i < sets.length; i++) {
      for (let j = i + 1; j < sets.length; j++) {
        const sim = jaccard(sets[i], sets[j]);
        if (sim >= threshold) expected.push([i, j, sim]);
      }
    }
    assert.ok(expected.length > 50, "fixture should produce plenty of matches");
    assert.deepEqual(nearDuplicatePairs(sets, threshold), expected);
  }
});

const { answerLengthLeak, splitWarnings } = require("../scripts/validate.js");

test("answerLengthLeak flags a long answer among much shorter distractors", () => {
  const q = (answer, ...distractors) => ({ answer, options: [answer, ...distractors] });
  assert.deepEqual(answerLengthLeak(q("A dagger-like inner toe claw on its legs", "A venomous bite", "Electric feathers", "A strong beak")), { answerLength: 40, longestDistractor: 17 });
  // Long but balanced: not a leak.
  assert.equal(answerLengthLeak(q("The Lord of the Rings: The Return of the King", "Master and Commander: The Far Side", "Lost in Translation", "Mystic River")), null);
  // Short answers never count, however short the distractors are.
  assert.equal(answerLengthLeak(q("Sleeping sickness", "Malaria", "Dengue", "Polio")), null);
  // The old audit.js rule (distractors <= 22, answer >= 45) is a subset.
  assert.ok(answerLengthLeak(q("x".repeat(45), "y".repeat(22), "z", "w")));
});

test("splitWarnings separates new warnings from the reviewed baseline", () => {
  const result = splitWarnings(["a", "b", "c"], new Set(["b", "c", "gone"]));
  assert.deepEqual(result, { fresh: ["a"], reviewed: 2, resolved: 1 });
});

const { isPositionalOption } = require("../scripts/validate.js");

test("isPositionalOption catches options that break when shuffled", () => {
  for (const bad of ["All of the above", "None of the above", "Both of these", "none of them"]) assert.ok(isPositionalOption(bad), bad);
  for (const ok of ["Both parents", "Neither", "She largely ignores both of them", "All of Me", "No country"]) assert.ok(!isPositionalOption(ok), ok);
});

test("an \"as of 2026\" can't hide a repeated question", () => {
  const { wordSet, jaccard } = require("../scripts/validate.js");
  assert.equal(jaccard(wordSet("What is the capital of the Maldives?"), wordSet("As of 2026, what is the capital of the Maldives?")), 1);
  assert.ok(jaccard(wordSet("Who won in 1998?"), wordSet("Who won in 2002?")) < 1, "other years still count");
});
