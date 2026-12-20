const test = require("node:test");
const assert = require("node:assert/strict");
const S = require("../storage-logic.js");
const L = require("../game-logic.js");
const F = require("../feedback-queue.js");
const question = { id: "history-001", category: "history", difficulty: "easy", question: "A question?", options: ["A", "B", "C", "D"], shuffledOptions: ["B", "A", "C", "D"], answer: "A" };
const saved = () => ({ currentCategoryIds: ["history"], roundQuestions: [question], currentIndex: 100, answers: [], score: 100, mode: "survival", lives: -10, seenByCat: { history: ["history-001", null] } });

test("settings and preferences recover invalid persisted types", () => {
  assert.deepEqual(S.settings({ count: -1, mode: "oops", difficulty: null }), S.settings(null));
  const defaults = { sound: false, autoAdvance: true, theme: "dark" };
  assert.deepEqual(S.prefs({ sound: "true", autoAdvance: null, theme: "oops" }, defaults), defaults);
});

test("stats sanitize nested corruption and preserve completion identities", () => {
  const actual = S.stats({ totalQuestions: 5, totalCorrect: 200, bestPct: Infinity, today: null, byCategory: { history: { totalQuestions: 2, totalCorrect: -1 }, bad: null }, completedRoundIds: ["round-1", "round-1", {}, "<script>"] }, L.defaultStats());
  assert.equal(actual.totalCorrect, 5);
  assert.equal(actual.bestPct, 0);
  assert.equal(actual.byCategory.history.totalCorrect, 0);
  assert.deepEqual(actual.completedRoundIds, ["round-1"]);
  assert.doesNotThrow(() => L.applyGameResult(actual, { score: 1, total: 1, answers: [], bestStreak: 1, mode: "standard" }));
});

test("round validation rejects malformed, unsupported, or mismatched saves", () => {
  for (const bad of [null, {}, { roundQuestions: [{}] }, { ...saved(), v: 2 }, { ...saved(), answers: [{}] }, { ...saved(), roundQuestions: [{ ...question, shuffledOptions: ["A", "A", "B", "C"] }] }, { ...saved(), currentCategoryIds: ["friends"] }]) assert.equal(S.round(bad), null);
});

test("legacy rounds derive score, lives, streak and resume position from valid answers", () => {
  const value = saved();
  value.answers = [{ selected: "B" }];
  const actual = S.round(value);
  assert.equal(actual.score, 0);
  assert.equal(actual.lives, 2);
  assert.equal(actual.currentIndex, 1);
  assert.equal(actual.answers[0].id, question.id);
  assert.equal(actual.seenByCat, undefined, "the old write-only seen copy is dropped");
  assert.deepEqual(actual.eliminatedOptions, []);
});

test("the 50:50's removed options survive only as two wrong options of the current question", () => {
  const two = { ...question, id: "history-002" };
  const base = () => ({ ...saved(), mode: "standard", roundQuestions: [question, two], lifelineUsed: true });
  assert.deepEqual(S.round({ ...base(), eliminatedOptions: ["B", "C"] }).eliminatedOptions, ["B", "C"]);
  for (const bad of [["A", "B"], ["B", "B"], ["B"], ["B", "Z"], "B,C", null]) {
    assert.deepEqual(S.round({ ...base(), eliminatedOptions: bad }).eliminatedOptions, [], JSON.stringify(bad));
  }
  assert.deepEqual(S.round({ ...base(), lifelineUsed: false, eliminatedOptions: ["B", "C"] }).eliminatedOptions, []);
  // Once every question is answered there's no current question to apply them to.
  assert.deepEqual(S.round({ ...base(), answers: [{ selected: "A" }, { selected: "A" }], eliminatedOptions: ["B", "C"] }).eliminatedOptions, []);
});

test("feedback recovery keeps malformed records exportable without recursive wrapping", () => {
  const input = [null, { report: { id: "broken" } }];
  const queue = S.queue(input);
  assert.equal(queue.length, 2);
  assert.ok(queue.every(item => item.failed));
  assert.deepEqual(S.queue(queue), queue);
  assert.deepEqual(queue[1].original, input[1]);
  assert.deepEqual(F.dueItems(queue, Infinity), []);
});

test("valid queued feedback recovers invalid retry metadata", () => {
  const report = F.createReport({ id: "a".repeat(22), question, selected: "A", comment: "", context: "results", deviceId: "b".repeat(22), appBuild: 1, now: 1234 });
  assert.ok(S.report(report));
  const [actual] = S.queue([{ report, attempts: "NaN", nextAttemptAt: Infinity, lastError: null }]);
  assert.equal(actual.attempts, 0);
  assert.equal(actual.nextAttemptAt, 0);
  assert.equal(actual.failed, false);
});

test("storage limits stay in sync with the game rules they validate", () => {
  assert.equal(S.SURVIVAL_LIVES, L.SURVIVAL_LIVES);
  assert.deepEqual(S.DIFFICULTIES, L.DIFFICULTIES);
  for (const d of ["any", ...L.DIFFICULTIES]) assert.equal(S.settings({ difficulty: d }).difficulty, d);
  assert.equal(S.MAX_ROUND_QUESTIONS, L.SURVIVAL_POOL_CAP);
  assert.ok(Math.max(...S.COUNT_OPTIONS) <= S.MAX_ROUND_QUESTIONS);
  const many = n => Array.from({ length: n }, (_, i) => ({ ...question, id: `history-${String(i + 1).padStart(3, "0")}` }));
  assert.notEqual(S.round({ ...saved(), roundQuestions: many(L.SURVIVAL_POOL_CAP) }), null);
  assert.equal(S.round({ ...saved(), roundQuestions: many(L.SURVIVAL_POOL_CAP + 1) }), null);
  assert.equal(S.round(saved()).lives, L.SURVIVAL_LIVES);
});

test("completed-round ids are capped to the most recent ones", () => {
  const ids = Array.from({ length: S.MAX_COMPLETED_ROUND_IDS + 20 }, (_, i) => `round-${i}`);
  const kept = S.stats({ completedRoundIds: ids }, L.defaultStats()).completedRoundIds;
  assert.equal(kept.length, S.MAX_COMPLETED_ROUND_IDS);
  assert.equal(kept[kept.length - 1], ids[ids.length - 1]);
  assert.equal(kept[0], ids[20]);
});

test("daily streak and daily rounds survive validation; older stats read as never played", () => {
  const old = S.stats({ gamesPlayed: 3, totalQuestions: 30, totalCorrect: 20 }, L.defaultStats());
  assert.deepEqual(old.daily, L.defaultDaily());
  const daily = { lastDate: "2026-12-09", streak: 4, bestStreak: 6, played: 9, lastScore: 99, lastTotal: 99, lastResults: "1101" };
  assert.deepEqual(S.stats({ daily }, L.defaultStats()).daily, { ...daily, lastScore: 3, lastTotal: 4 });
  assert.equal(S.stats({ daily: { ...daily, lastDate: "<x>" } }, L.defaultStats()).daily.lastDate, null);
  const value = { ...saved(), mode: "standard", lives: 0, daily: "2026-12-09" };
  assert.equal(S.round(value).daily, "2026-12-09");
  assert.equal(S.round({ ...value, daily: "tomorrow" }).daily, null);
  assert.equal(S.round({ ...value, daily: undefined }).daily, null);
});
