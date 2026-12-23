// Unit tests for the pure game logic in game-logic.js. Run with `npm test`
// (node:test, no dependencies). `npm run ship` runs these before validating.
const test = require("node:test");
const assert = require("node:assert/strict");
const L = require("../game-logic.js");

// Deterministic rng: a tiny LCG, so shuffles are reproducible per test.
function seededRng(seed = 1) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function makeCategory(id, count, difficulty = "easy") {
  return {
    id,
    name: id,
    questions: Array.from({ length: count }, (_, i) => ({
      id: `${id}-${String(i + 1).padStart(3, "0")}`,
      category: id,
      difficulty: typeof difficulty === "function" ? difficulty(i) : difficulty,
      question: `${id} question ${i + 1}?`,
      options: ["A", "B", "C", "D"],
      answer: "A",
    })),
  };
}

test("shuffle returns a permutation and leaves the input alone", () => {
  const input = [1, 2, 3, 4, 5, 6];
  const out = L.shuffle(input, seededRng(3));
  assert.deepEqual(input, [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(out.slice().sort(), input);
});

test("filterByDifficulty: 'any' passes everything through", () => {
  const qs = makeCategory("x", 6, (i) => ["easy", "medium", "hard"][i % 3]).questions;
  assert.equal(L.filterByDifficulty(qs, "any").length, 6);
  assert.equal(L.filterByDifficulty(qs, "hard").length, 2);
});

test("requestedCountFor caps standard rounds at the pool and survival at the cap", () => {
  assert.equal(L.requestedCountFor({ mode: "standard", count: 20 }, 7), 7);
  assert.equal(L.requestedCountFor({ mode: "standard", count: 20 }, 500), 20);
  assert.equal(L.requestedCountFor({ mode: "survival", count: 10 }, 5000), L.SURVIVAL_POOL_CAP);
  assert.equal(L.requestedCountFor({ mode: "survival", count: 10 }, 40), 40);
});

test("buildRound balances a mixed round across categories of very different sizes", () => {
  const small = makeCategory("small", 30);
  const big = makeCategory("big", 900);
  const { questions } = L.buildRound([small, big], { mode: "standard", count: 20, difficulty: "any" }, {}, seededRng(7));
  assert.equal(questions.length, 20);
  const fromSmall = questions.filter((q) => q.category === "small").length;
  assert.equal(fromSmall, 10, "round-robin should give each category half the round");
  assert.equal(new Set(questions.map((q) => q.id)).size, 20, "no repeats within a round");
  for (const q of questions) {
    assert.deepEqual(q.shuffledOptions.slice().sort(), q.options.slice().sort());
  }
});

test("buildRound draws from every selected category, not just the first ones listed", () => {
  // Select All (19 categories) with a 10-question round used to draw only
  // from the first 10 categories in categories.json, in a fixed cycle.
  const cats = Array.from({ length: 19 }, (_, i) => makeCategory(`cat${i}`, 30));
  const rng = seededRng(42);
  const drawn = new Set();
  const orders = new Set();
  for (let i = 0; i < 50; i++) {
    const { questions } = L.buildRound(cats, { mode: "standard", count: 10, difficulty: "any" }, {}, rng);
    assert.equal(new Set(questions.map((q) => q.category)).size, 10, "still one question per category");
    for (const q of questions) drawn.add(q.category);
    orders.add(questions.map((q) => q.category).join());
  }
  assert.equal(drawn.size, 19);
  assert.ok(orders.size > 1, "category order varies between rounds");
});

test("buildRound doesn't play a mixed round as a fixed category cycle", () => {
  const cats = ["a", "b", "c"].map((id) => makeCategory(id, 30));
  const { questions } = L.buildRound(cats, { mode: "standard", count: 9, difficulty: "any" }, {}, seededRng(3));
  const order = questions.map((q) => q.category).join("");
  assert.notEqual(order, order.slice(0, 3).repeat(3), `order ${order} is a fixed cycle`);
});

test("lifelineEliminations picks two distinct wrong options", () => {
  const q = { options: ["A", "B", "C", "D"], answer: "C" };
  const rng = seededRng(9);
  const seen = new Set();
  for (let i = 0; i < 40; i++) {
    const out = L.lifelineEliminations(q, rng);
    assert.equal(out.length, 2);
    assert.equal(new Set(out).size, 2);
    assert.ok(!out.includes("C"));
    seen.add(out.slice().sort().join());
  }
  assert.equal(seen.size, 3, "every pair of wrong options can come up");
});

test("buildRound skips already-seen questions until a category's pool runs dry", () => {
  const cat = makeCategory("c", 12);
  const seen = { c: new Set(cat.questions.slice(0, 7).map((q) => q.id)) };
  const { questions, resetCategoryIds } = L.buildRound([cat], { mode: "standard", count: 5, difficulty: "any" }, seen, seededRng(1));
  assert.equal(questions.length, 5);
  assert.deepEqual(resetCategoryIds, []);
  for (const q of questions) assert.ok(!seen.c.has(q.id), `${q.id} was already seen`);
});

test("buildRound resets only the exhausted category, not its neighbours", () => {
  const a = makeCategory("a", 4);
  const b = makeCategory("b", 40);
  const seen = {
    a: new Set(a.questions.map((q) => q.id)), // fully exhausted
    b: new Set(b.questions.slice(0, 5).map((q) => q.id)),
  };
  const result = L.buildRound([a, b], { mode: "standard", count: 8, difficulty: "any" }, seen, seededRng(11));
  assert.equal(result.questions.length, 8);
  assert.deepEqual(result.resetCategoryIds, ["a"]);
  assert.equal(result.seenByCat.a.size, 0, "exhausted category's seen set was cleared");
  assert.equal(result.seenByCat.b.size, 5, "the other category's history is untouched");
  assert.equal(seen.a.size, 4, "input seen sets are not mutated");
  assert.equal(result.questions.filter((q) => q.category === "a").length, 4);
  for (const q of result.questions.filter((q) => q.category === "b")) assert.ok(!seen.b.has(q.id));
});

test("buildRound resets only the current difficulty's ids when that pool is exhausted", () => {
  const cat = makeCategory("c", 10, (i) => (i < 4 ? "easy" : "hard"));
  const easyIds = cat.questions.filter((q) => q.difficulty === "easy").map((q) => q.id);
  const hardIds = cat.questions.filter((q) => q.difficulty === "hard").map((q) => q.id);
  const seen = { c: new Set([...easyIds, ...hardIds.slice(0, 2)]) };
  const result = L.buildRound([cat], { mode: "standard", count: 10, difficulty: "easy" }, seen, seededRng(5));
  assert.equal(result.questions.length, 4, "easy pool only has 4 questions");
  assert.deepEqual(result.resetCategoryIds, ["c"]);
  for (const id of hardIds.slice(0, 2)) assert.ok(result.seenByCat.c.has(id), "hard-difficulty history survives an easy reset");
  for (const id of easyIds) assert.ok(!result.seenByCat.c.has(id));
});

test("buildRound never repeats a question inside one round even after a mid-draw reset", () => {
  const cat = makeCategory("c", 6);
  const seen = { c: new Set(cat.questions.slice(0, 5).map((q) => q.id)) };
  const { questions } = L.buildRound([cat], { mode: "standard", count: 6, difficulty: "any" }, seen, seededRng(2));
  assert.equal(questions.length, 6);
  assert.equal(new Set(questions.map((q) => q.id)).size, 6);
});

test("buildRound survival mode caps the pool", () => {
  const cat = makeCategory("c", 400);
  const { questions } = L.buildRound([cat], { mode: "survival", count: 10, difficulty: "any" }, {}, seededRng(9));
  assert.equal(questions.length, L.SURVIVAL_POOL_CAP);
});

test("buildRound with an empty pool returns no questions", () => {
  const cat = makeCategory("c", 5, "easy");
  const { questions } = L.buildRound([cat], { mode: "standard", count: 10, difficulty: "hard" }, {}, seededRng(1));
  assert.equal(questions.length, 0);
});

test("reconcileResume lands on the first unanswered question, even if the index lagged", () => {
  const saved = { roundQuestions: new Array(10), answers: new Array(3), currentIndex: 2, mode: "standard" };
  const r = L.reconcileResume(saved);
  assert.equal(r.currentIndex, 3);
  assert.equal(r.finished, false);
  assert.equal(r.answeredCount, 3);
});

test("reconcileResume marks a fully-answered standard round finished", () => {
  const r = L.reconcileResume({ roundQuestions: new Array(5), answers: new Array(5), currentIndex: 4 });
  assert.equal(r.finished, true);
  assert.equal(r.mode, "standard");
});

test("reconcileResume marks a survival round with no lives left finished", () => {
  const r = L.reconcileResume({ roundQuestions: new Array(150), answers: new Array(12), currentIndex: 11, mode: "survival", lives: 0 });
  assert.equal(r.finished, true);
  const alive = L.reconcileResume({ roundQuestions: new Array(150), answers: new Array(12), currentIndex: 11, mode: "survival", lives: 1 });
  assert.equal(alive.finished, false);
  assert.equal(alive.currentIndex, 12);
});

test("starRating thresholds", () => {
  assert.equal(L.starRating(10, 10), 3);
  assert.equal(L.starRating(9, 10), 3);
  assert.equal(L.starRating(7, 10), 2);
  assert.equal(L.starRating(5, 10), 1);
  assert.equal(L.starRating(4, 10), 0);
  assert.equal(L.starRating(0, 0), 0);
});

test("applyGameResult updates totals, bests, today bucket and per-category stats without mutating input", () => {
  const stats = L.defaultStats("2026-09-18");
  const answers = [
    { category: "a", wasCorrect: true },
    { category: "a", wasCorrect: false },
    { category: "b", wasCorrect: true },
  ];
  const next = L.applyGameResult(stats, { score: 2, total: 3, answers, bestStreak: 2, mode: "standard" }, "2026-09-18");
  assert.equal(stats.gamesPlayed, 0, "input not mutated");
  assert.equal(next.gamesPlayed, 1);
  assert.equal(next.totalQuestions, 3);
  assert.equal(next.totalCorrect, 2);
  assert.ok(Math.abs(next.bestPct - 66.67) < 0.01);
  assert.equal(next.bestStreak, 2);
  assert.deepEqual(next.byCategory, { a: { totalQuestions: 2, totalCorrect: 1 }, b: { totalQuestions: 1, totalCorrect: 1 } });
  assert.deepEqual(next.today, { date: "2026-09-18", gamesPlayed: 1, totalQuestions: 3, totalCorrect: 2 });
  assert.deepEqual(next.lastGame, { score: 2, total: 3, pct: (2 / 3) * 100, mode: "standard" });
});

test("applyGameResult: survival scores don't touch bestPct, and a new day resets the today bucket", () => {
  let stats = L.defaultStats("2026-09-17");
  stats = L.applyGameResult(stats, { score: 8, total: 10, answers: [], bestStreak: 4, mode: "standard" }, "2026-09-17");
  const after = L.applyGameResult(stats, { score: 25, total: 27, answers: [], bestStreak: 9, mode: "survival" }, "2026-09-18");
  assert.equal(after.bestPct, 80, "survival run must not raise bestPct");
  assert.equal(after.bestSurvivalScore, 25);
  assert.equal(after.bestStreak, 9);
  assert.deepEqual(after.today, { date: "2026-09-18", gamesPlayed: 1, totalQuestions: 27, totalCorrect: 25 });
});

test("todayBucket returns the stored bucket only for the same date", () => {
  const stats = { today: { date: "2026-09-18", gamesPlayed: 2, totalQuestions: 20, totalCorrect: 15 } };
  assert.equal(L.todayBucket(stats, "2026-09-18"), stats.today);
  assert.deepEqual(L.todayBucket(stats, "2026-09-19"), { date: "2026-09-19", gamesPlayed: 0, totalQuestions: 0, totalCorrect: 0 });
});

// ---- Daily Challenge ----
function dailyFixture(extra = 0) {
  const cats = [];
  for (let c = 0; c < 8; c++) {
    const id = `cat${c}`;
    const questions = [];
    for (let i = 0; i < 60 + extra; i++) {
      questions.push({ id: `${id}-${String(i).padStart(3, "0")}`, category: id, difficulty: ["easy", "medium", "hard"][i % 3], question: `Q${i}?`, options: ["A", "B", "C", "D"], answer: "A" });
    }
    cats.push({ id, questionCount: questions.length, questions });
  }
  return cats;
}

test("daily: no question that gives away another, and none twice in the scheduled days", () => {
  const { refreshSchedule } = require("../scripts/daily-schedule.js"), cats = dailyFixture(100);
  const ids = Object.values(refreshSchedule({}, cats, "2026-12-24").schedule).flat().map((e) => e[1]);
  assert.equal(new Set(ids).size, ids.length);
  // Half of each category has one and the same answer: at most one of those a day.
  for (const c of cats) c.questions.forEach((q, i) => { if (i % 2) { q.options = ["Paris", "B", "C", "D"]; q.answer = "Paris"; } });
  for (let i = 0; i < 30; i++) { const d = L.shiftDate("2026-12-24", i); assert.ok(L.dailyRound(L.dailyCategories(cats, d), d).filter((q) => q.answer === "Paris").length <= 1, d); }
});

test("daily round is deterministic per date, 10 questions from 5 categories, easy to hard", () => {
  const cats = dailyFixture();
  const pick = (date) => L.dailyRound(L.dailyCategories(cats, date), date);
  const a = pick("2026-12-09"), b = pick("2026-12-09"), c = pick("2026-12-10");
  assert.equal(a.length, 10);
  assert.deepEqual(a.map((q) => q.id), b.map((q) => q.id));
  assert.deepEqual(a.map((q) => q.shuffledOptions), b.map((q) => q.shuffledOptions));
  assert.notDeepEqual(a.map((q) => q.id), c.map((q) => q.id));
  assert.equal(new Set(a.map((q) => q.category)).size, 5);
  const order = { easy: 0, medium: 1, tricky: 2, hard: 3 };
  for (let i = 1; i < a.length; i++) assert.ok(order[a[i - 1].difficulty] <= order[a[i].difficulty]);
  for (const q of a) assert.deepEqual([...q.shuffledOptions].sort(), ["A", "B", "C", "D"]);
});

test("daily round barely changes when the corpus grows (ranked, not shuffled)", () => {
  const date = "2026-12-20";
  const before = L.dailyRound(L.dailyCategories(dailyFixture(), date), date).map((q) => q.id);
  const grown = dailyFixture(3); // ~5% more questions in every category, like a batch merge
  const after = L.dailyRound(L.dailyCategories(grown, date), date).map((q) => q.id);
  const kept = before.filter((id) => after.includes(id)).length;
  assert.ok(kept >= 8, `only ${kept}/10 survived a corpus change`); // a seeded reshuffle keeps ~0
  // Adding questions can only displace a pick, never reorder survivors' categories.
  assert.deepEqual(L.dailyCategories(grown, date).map((c) => c.id), L.dailyCategories(dailyFixture(), date).map((c) => c.id));
});

test("daily mix: every day 3 easy, 3 medium, 2 tricky, 2 hard, two per category; a replaced question keeps it", () => {
  const { refreshSchedule } = require("../scripts/daily-schedule.js");
  const cats = dailyFixture(300); for (const c of cats) c.questions.forEach((q, i) => { q.difficulty = ["hard", "expert", "hard", "tricky", "medium", "easy"][i % 6]; });
  const level = (id) => cats.flatMap((c) => c.questions).find((q) => q.id === id).difficulty;
  const mix = (ids) => ids.map(level).sort().join(), want = Object.entries(L.DAILY_MIX).flatMap(([l, n]) => Array(n).fill(l)).sort().join();
  const { schedule } = refreshSchedule({}, cats, "2026-12-24");
  for (const day of Object.values(schedule)) {
    assert.equal(mix(day.map((e) => e[1])), want);
    assert.ok(Object.values(Object.groupBy(day, (e) => e[0])).every((g) => g.length === L.DAILY_PER_CATEGORY));
  }
  const cut = schedule["2027-01-05"][0][1];
  for (const c of cats) c.questions = c.questions.filter((q) => q.id !== cut);
  assert.equal(mix(refreshSchedule(schedule, cats, "2026-12-24").schedule["2027-01-05"].map((e) => e[1])), want);
});

test("scheduled daily: every build plays the listed questions, in order, with the same A/B/C/D", () => {
  const { refreshSchedule } = require("../scripts/daily-schedule.js");
  const date = "2026-12-24", { schedule, added } = refreshSchedule({}, dailyFixture(), date);
  assert.equal(added, 62); // yesterday (for phones west of here) to 60 days ahead
  const old = L.scheduledDailyRound(schedule[date], dailyFixture(), date), grown = L.scheduledDailyRound(schedule[date], dailyFixture(40), date);
  assert.deepEqual(old, L.dailyRound(L.dailyCategories(dailyFixture(), date), date)); // the picking rule itself is unchanged
  assert.deepEqual(grown, old);
  assert.notDeepEqual(L.dailyRound(L.dailyCategories(dailyFixture(40), date), date), old); // what phones did before
  assert.equal(L.scheduledDailyRound(undefined, dailyFixture(), date), null);
  assert.equal(L.scheduledDailyRound([...schedule[date].slice(1), ["cat1", "cat1-999"]], dailyFixture(), date), null);
});

test("daily schedule: days never change, except a question that is gone or Expert", () => {
  const { refreshSchedule, scheduleProblems, formatSchedule } = require("../scripts/daily-schedule.js");
  const today = "2026-12-24", { schedule } = refreshSchedule({}, dailyFixture(), today);
  // More questions, next day: nothing changes, so no app update either.
  const same = refreshSchedule(schedule, dailyFixture(9), "2026-12-25");
  assert.equal(formatSchedule(same.schedule), formatSchedule(schedule)); assert.equal(same.added, 0);
  // One cut, one Expert.
  const day = "2027-01-05", [[catA, cut], [catB, expert]] = schedule[day], cats = dailyFixture();
  for (const c of cats) { c.questions = c.questions.filter((q) => q.id !== cut); for (const q of c.questions) if (q.id === expert) q.difficulty = "expert"; }
  assert.ok(scheduleProblems(schedule, cats, today).some((p) => p.includes(cut)));
  const fixed = refreshSchedule(schedule, cats, today);
  assert.deepEqual(scheduleProblems(fixed.schedule, cats, today), []);
  assert.deepEqual(fixed.schedule[day].slice(2), schedule[day].slice(2)); assert.deepEqual(fixed.schedule[day].slice(0, 2).map((e) => e[0]), [catA, catB]);
  assert.ok(fixed.replaced.some((r) => r.date === day && r.id === cut));
  // A played day keeps what it had.
  const later = refreshSchedule(schedule, cats, "2027-01-20"); assert.deepEqual(later.schedule[day], schedule[day]); assert.equal(later.added, 0);
  // Fewer than 20 days left: new days at the end, old ones as they were, long-past ones dropped.
  const more = refreshSchedule(schedule, dailyFixture(9), "2027-02-05");
  assert.equal(Object.keys(more.schedule).sort().pop(), "2027-04-06"); assert.deepEqual(more.schedule["2027-02-20"], schedule["2027-02-20"]); assert.ok(!more.schedule["2027-01-05"] && more.schedule["2027-01-30"]);
  // Nobody shipped for months: start again from yesterday.
  const late = refreshSchedule(schedule, dailyFixture(), "2027-08-01"); assert.equal(Object.keys(late.schedule).sort()[0], "2027-07-31");
});

test("daily streak: consecutive days extend, a gap restarts, a replayed date changes nothing", () => {
  const right = [{ wasCorrect: true }, { wasCorrect: false }, { wasCorrect: true }];
  let d = L.applyDailyResult(L.defaultDaily(), "2026-12-31", right);
  assert.deepEqual(d, { lastDate: "2026-12-31", streak: 1, bestStreak: 1, played: 1, lastScore: 2, lastTotal: 3, lastResults: "101" });
  d = L.applyDailyResult(d, "2027-01-01", right); // across a year boundary
  assert.equal(d.streak, 2);
  assert.equal(L.applyDailyResult(d, "2027-01-01", []), d);
  assert.equal(L.applyDailyResult(d, "2026-12-30", []), d);
  assert.equal(L.currentDailyStreak(d, "2027-01-02"), 2);
  assert.equal(L.currentDailyStreak(d, "2027-01-03"), 0);
  d = L.applyDailyResult(d, "2027-01-03", right);
  assert.equal(d.streak, 1);
  assert.equal(d.bestStreak, 2);
  assert.equal(d.played, 3);
  assert.equal(L.shiftDate("2028-03-01", -1), "2028-02-29");
});

test("daily share text is a spoiler-free grid", () => {
  assert.equal(L.dailyNumber("2026-12-09"), 1);
  assert.equal(L.dailyShareText("2026-12-11", "1101111110", 3), "Offline Trivia Daily #3 · 8/10\n🟦🟦🟧🟦🟦\n🟦🟦🟦🟦🟧\n🔥 3-day streak");
  assert.ok(!L.dailyShareText("2026-12-11", "1", 1).includes("streak"));
});

test("a daily quit part-way records the unanswered questions as misses", () => {
  const d = L.applyDailyResult(L.defaultDaily(), "2026-12-09", [{ wasCorrect: true }, { wasCorrect: true }], 10);
  assert.equal(d.lastResults, "1100000000");
  assert.equal(d.lastScore, 2);
  assert.equal(d.lastTotal, 10);
  assert.equal(d.streak, 1);
});

const hardRuns = (questions) => questions.filter((q, i) => i > 0 && q.difficulty === "hard" && questions[i - 1].difficulty === "hard").length;
const countHard = (questions) => questions.filter((q) => q.difficulty === "hard").length;

test("buildRound 'any': hard questions are capped and never back to back", () => {
  // Half the category is hard, far more than the real bank.
  const cat = makeCategory("c", 600, (i) => (i % 2 ? "hard" : "medium"));
  for (const settings of [{ mode: "standard", count: 10 }, { mode: "standard", count: 20 }, { mode: "survival", count: 10 }]) {
    for (let seed = 1; seed <= 200; seed++) {
      const { questions } = L.buildRound([cat], { ...settings, difficulty: "any" }, {}, seededRng(seed));
      assert.ok(countHard(questions) <= Math.ceil(questions.length * L.MAX_HARD_SHARE));
      assert.equal(hardRuns(questions), 0);
      assert.equal(new Set(questions.map((q) => q.id)).size, questions.length);
    }
  }
});

test("buildRound still fills a round when hard questions are all that's left or asked for", () => {
  const cat = makeCategory("c", 40, (i) => (i < 30 ? "hard" : "easy"));
  assert.equal(countHard(L.buildRound([cat], { mode: "standard", count: 10, difficulty: "hard" }, {}, seededRng(1)).questions), 10);
  const seen = { c: new Set(cat.questions.filter((q) => q.difficulty === "easy").map((q) => q.id)) };
  const { questions, resetCategoryIds } = L.buildRound([cat], { mode: "standard", count: 10, difficulty: "any" }, seen, seededRng(1));
  assert.equal(questions.length, 10);
  assert.deepEqual(resetCategoryIds, [], "new hard questions are used before any repeat");
});

test("Expert questions come up only when Expert is picked", () => {
  const cats = ["a", "b", "c", "d", "e"].map((id) => makeCategory(id, 60, (i) => L.DIFFICULTIES[i % 5]));
  const levels = (difficulty, mode = "standard") => new Set(L.buildRound(cats, { mode, count: 40, difficulty }, {}, seededRng(3)).questions.map((q) => q.difficulty));
  for (const mode of ["standard", "survival"]) assert.ok(!levels("any", mode).has("expert"));
  assert.deepEqual([...levels("expert")], ["expert"]);
  for (let d = 1; d <= 28; d++) {
    const daily = L.dailyRound(cats, `2027-02-${String(d).padStart(2, "0")}`);
    assert.ok(daily.every((q) => q.difficulty !== "expert"));
    const ranks = daily.map((q) => L.DIFFICULTIES.indexOf(q.difficulty));
    assert.deepEqual(ranks, [...ranks].sort((a, b) => a - b), "easiest first");
  }
});

test("buildRound keeps a question out of a round that already gives its answer away", () => {
  const ask = (n, question, answer) => ({ id: `c-00${n}`, category: "c", difficulty: "easy", question, answer, options: [answer, "x", "y", "z"] });
  const told = ask(1, "Which country hosted the first World Cup?", "The Côte d'Ivoire");
  const teller = ask(2, "Which river is the longest in Cote d’Ivoire?", "Bandama");
  const twin = ask(3, "Which river crosses Lake Kossou?", "The Bandama");
  const numbers = [ask(4, "How many sides has a square?", "4"), ask(5, "How many legs has a cow?", "4")];
  const ids = (questions, count, seed, seen = {}) => {
    const round = L.buildRound([{ id: "c", name: "c", questions }], { mode: "standard", count, difficulty: "any" }, seen, seededRng(seed));
    return round.questions.map((q) => q.id).sort().join(" ");
  };
  for (let seed = 1; seed <= 60; seed++) {
    const round = ids([told, teller, twin, ...numbers], 3, seed);
    assert.ok(!round.includes("c-001 c-002") && !round.includes("c-002 c-003"), round);
  }
  // Short answers repeat freely, and a small pool is still played in full.
  assert.equal(ids(numbers, 2, 1), "c-004 c-005");
  assert.equal(ids([told, teller, twin], 3, 1), "c-001 c-002 c-003");
  // A skipped question isn't used up, so it still comes before any repeat.
  assert.equal(ids([told, teller, numbers[0]], 2, 1, { c: new Set(["c-004"]) }), "c-001 c-002");
});
