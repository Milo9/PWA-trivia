// Pure game logic shared by app.js (loaded as a plain <script> before it —
// no build step, per CLAUDE.md) and test/game-logic.test.js (loaded via
// require). Nothing in here touches the DOM, localStorage, timers, or
// Math.random directly: anything random takes an `rng` argument so tests
// can pin it. Keep it that way — this file exists so the round-building,
// resume, and stats rules can be unit-tested without a browser.

(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.GameLogic = api;
})(typeof self !== "undefined" ? self : this, function () {
  // Easiest first. Expert questions are ones almost nobody knows, so they only
  // come up when a player picks Expert: never in "any" rounds or the daily.
  const DIFFICULTIES = ["easy", "medium", "tricky", "hard", "expert"];
  const SURVIVAL_LIVES = 3;
  // Capped well below "the whole selected pool" — the active round is
  // serialized to localStorage on every answer, and an uncapped select-all
  // survival round (thousands of questions) would blow past localStorage's
  // ~5MB quota on iOS Safari and silently break resume.
  const SURVIVAL_POOL_CAP = 150;
  // In an "any difficulty" round, at most this share of the questions are hard.
  const MAX_HARD_SHARE = 0.3;

  function shuffle(array, rng = Math.random) {
    const copy = array.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function filterByDifficulty(questions, difficulty) {
    return questions.filter((q) => (difficulty === "any" ? q.difficulty !== "expert" : q.difficulty === difficulty));
  }

  function requestedCountFor(settings, poolSize) {
    return settings.mode === "survival"
      ? Math.min(SURVIVAL_POOL_CAP, poolSize)
      : Math.min(settings.count, poolSize);
  }

  const isHard = (q) => q.difficulty === "hard";

  // Random play order in which no two hard questions are adjacent: each goes
  // into its own random gap between the others. A plain shuffle put 2+ in a row
  // in up to 44% of single-category rounds, and a chain of unknowns is no fun.
  // With more hard questions than gaps (a "Hard" round), it's a plain shuffle.
  function pacedOrder(questions, rng = Math.random) {
    const hard = shuffle(questions.filter(isHard), rng);
    const rest = shuffle(questions.filter((q) => !isHard(q)), rng);
    if (hard.length > rest.length + 1) return shuffle(questions, rng);
    const gaps = new Set(shuffle(Array.from({ length: rest.length + 1 }, (_, i) => i), rng).slice(0, hard.length));
    const ordered = [];
    for (let i = 0; i <= rest.length; i++) {
      if (gaps.has(i)) ordered.push(hard.pop());
      if (i < rest.length) ordered.push(rest[i]);
    }
    return ordered;
  }

  const MIN_TOLD_LENGTH = 4; // shorter answers ("5", "Two") turn up in any question
  const MAX_CLASH_SKIPS = 30; // keeps a 150-question survival draw fast

  function plainWords(text) {
    const plain = text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    return ` ${plain.replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;
  }

  function clashWords(q) {
    const answer = plainWords(q.answer).replace(/^ (?:the|an?) /, " ");
    return { question: plainWords(q.question), answer: answer.trim().length >= MIN_TOLD_LENGTH && /\p{L}/u.test(answer) ? answer : null };
  }

  // Two questions that shouldn't share a round: they have the same answer, or
  // one prints the other's answer. Takes clashWords() results.
  function clashes(a, b) {
    if (a.answer && a.answer === b.answer) return true;
    const tells = (x, y) => y.answer !== null && x.question.includes(y.answer);
    return tells(a, b) || tells(b, a);
  }

  function clashesWithAny(q, others) {
    const words = clashWords(q);
    return others.some((o) => clashes(clashWords(o), words));
  }

  // Builds a round's question list from the selected categories.
  //
  // Balanced across categories: questions are drawn round-robin, one per
  // category per pass, so a small category isn't drowned out by a large one
  // in a mixed round (uniform sampling from the combined pool gave a
  // 852-question category ~30% of a round against a 1978-question one).
  //
  // Repeat avoidance is per category *and* per difficulty pool: a category
  // whose unseen questions (at this difficulty) run dry mid-draw has just
  // that pool's ids cleared from its seen set — other selected categories,
  // and the same category's other difficulties, keep their history.
  //
  // `seenByCat` maps categoryId -> Set<questionId> and is treated as
  // read-only; the returned `seenByCat` is a fresh copy with any resets
  // applied, and `resetCategoryIds` lists which categories were reset so
  // the caller can persist those.
  function buildRound(categories, settings, seenByCat, rng = Math.random) {
    const nextSeen = {};
    for (const cat of categories) nextSeen[cat.id] = new Set(seenByCat[cat.id] || []);

    // Pool order is shuffled: with more categories selected than questions
    // requested (Select All = 19 categories, 10 questions), a fixed order
    // meant the last categories in categories.json were never drawn at all.
    const pools = shuffle(categories, rng).map((cat) => {
      const filtered = filterByDifficulty(cat.questions, settings.difficulty);
      return {
        cat,
        filtered,
        unseen: shuffle(filtered.filter((q) => !nextSeen[cat.id].has(q.id)), rng),
        reset: false,
      };
    });

    const poolSize = pools.reduce((n, p) => n + p.filtered.length, 0);
    const requested = requestedCountFor(settings, poolSize);
    const picked = [];
    const pickedIds = new Set();
    const pickedWords = [];
    const resetCategoryIds = [];
    let hardLeft = settings.difficulty === "any" ? Math.ceil(requested * MAX_HARD_SHARE) : Infinity;

    while (picked.length < requested) {
      let progressed = false;
      for (const pool of pools) {
        if (picked.length >= requested) break;
        if (pool.unseen.length === 0 && !pool.reset && pool.filtered.length > 0) {
          // This category's difficulty pool is exhausted: forget just those
          // ids and refill with whatever this round hasn't already taken.
          pool.reset = true;
          resetCategoryIds.push(pool.cat.id);
          for (const q of pool.filtered) nextSeen[pool.cat.id].delete(q.id);
          pool.unseen = shuffle(pool.filtered.filter((q) => !pickedIds.has(q.id)), rng);
        }
        if (pool.unseen.length === 0) continue;
        // Once the round has its share of hard questions, skip past them. If
        // only hard ones are unseen, a new hard question beats a repeat.
        // Likewise for one that clashes with a question already in the round: it
        // stays unseen for another round, unless nothing better is near.
        let at = -1, words = null;
        for (let i = pool.unseen.length - 1, skips = 0; i >= 0 && skips < MAX_CLASH_SKIPS; i--) {
          if (hardLeft <= 0 && isHard(pool.unseen[i])) continue;
          const candidate = clashWords(pool.unseen[i]);
          if (at < 0) [at, words] = [i, candidate];
          if (!pickedWords.some((w) => clashes(w, candidate))) {
            [at, words] = [i, candidate];
            break;
          }
          skips++;
        }
        if (at < 0) {
          at = pool.unseen.length - 1;
          words = clashWords(pool.unseen[at]);
        }
        const [q] = pool.unseen.splice(at, 1);
        pickedWords.push(words);
        if (isHard(q)) hardLeft--;
        picked.push(q);
        pickedIds.add(q.id);
        progressed = true;
      }
      if (!progressed) break;
    }

    // Round-robin picks come out as a fixed A, B, C, A, B, C cycle; shuffle the
    // play order so the balance holds without the pattern.
    const questions = pacedOrder(picked, rng).map((q) => ({ ...q, shuffledOptions: shuffle(q.options, rng) }));
    return { questions, seenByCat: nextSeen, resetCategoryIds };
  }

  // The 50:50 lifeline: two of the question's wrong options, at random.
  function lifelineEliminations(question, rng = Math.random) {
    return shuffle(question.options.filter((o) => o !== question.answer), rng).slice(0, 2);
  }

  // Works out where a saved round should pick back up. The index is only
  // checkpointed after "Next," so a save that landed right after an answer
  // (before "Next" was tapped) would otherwise re-render an already-answered
  // question and double-count it once the user answers again.
  function reconcileResume(saved) {
    const total = saved.roundQuestions.length;
    const answeredCount = Math.min(saved.answers.length, total);
    const mode = saved.mode || "standard";
    const lives = typeof saved.lives === "number" ? saved.lives : 0;
    const finished = mode === "survival"
      ? lives <= 0 || answeredCount >= total
      : answeredCount >= total;
    return {
      answeredCount,
      mode,
      lives,
      finished,
      currentIndex: Math.max(saved.currentIndex || 0, answeredCount),
    };
  }

  function starRating(score, total) {
    const pct = total > 0 ? (score / total) * 100 : 0;
    if (pct >= 90) return 3;
    if (pct >= 70) return 2;
    if (pct >= 50) return 1;
    return 0;
  }

  function dateKey(d = new Date()) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  }

  function defaultStats(today = dateKey()) {
    return {
      gamesPlayed: 0,
      totalQuestions: 0,
      totalCorrect: 0,
      bestPct: 0,
      bestStreak: 0,
      bestSurvivalScore: 0,
      lastGame: null, // { score, total, pct, mode }
      today: { date: today, gamesPlayed: 0, totalQuestions: 0, totalCorrect: 0 },
      byCategory: {}, // { [categoryId]: { totalQuestions, totalCorrect } }
      daily: defaultDaily(),
    };
  }

  // Returns stats.today if it's still today's bucket, otherwise a fresh
  // zeroed-out bucket for the current date (doesn't mutate).
  function todayBucket(stats, today = dateKey()) {
    if (stats.today && stats.today.date === today) return stats.today;
    return { date: today, gamesPlayed: 0, totalQuestions: 0, totalCorrect: 0 };
  }

  // Pure version of "record this game": returns a new stats object. `answers`
  // carries the category each question actually belonged to, so a mixed
  // round attributes each question to its own category. bestPct only makes
  // sense for a fixed-length standard round — a survival run is structurally
  // almost-all-correct, so it gets its own bestSurvivalScore instead.
  function applyGameResult(stats, { score, total, answers, bestStreak, mode }, today = dateKey()) {
    const next = {
      ...stats,
      byCategory: { ...stats.byCategory },
      gamesPlayed: stats.gamesPlayed + 1,
      totalQuestions: stats.totalQuestions + total,
      totalCorrect: stats.totalCorrect + score,
    };
    const pct = total > 0 ? (score / total) * 100 : 0;
    if (mode === "survival") {
      if (score > next.bestSurvivalScore) next.bestSurvivalScore = score;
    } else if (pct > next.bestPct) {
      next.bestPct = pct;
    }
    if (bestStreak > next.bestStreak) next.bestStreak = bestStreak;

    const bucket = { ...todayBucket(stats, today) };
    bucket.gamesPlayed += 1;
    bucket.totalQuestions += total;
    bucket.totalCorrect += score;
    next.today = bucket;
    next.lastGame = { score, total, pct, mode };

    for (const a of answers || []) {
      if (!a.category) continue;
      const prev = next.byCategory[a.category] || { totalQuestions: 0, totalCorrect: 0 };
      next.byCategory[a.category] = {
        totalQuestions: prev.totalQuestions + 1,
        totalCorrect: prev.totalCorrect + (a.wasCorrect ? 1 : 0),
      };
    }
    return next;
  }

  // ---- Daily Challenge -------------------------------------------------
  // Everyone gets the same 10 questions on a given date, with no server.
  // data/daily.json lists them per date (scripts/daily-schedule.js makes it with the
  // functions below), so phones on different builds agree. For a date it doesn't
  // have, the phone picks them itself. Picks are made by *rank* (lowest
  // hash(date|id) wins), not by a seeded shuffle, so a ship that adds or cuts
  // questions changes at most a slot or two instead of reshuffling the whole
  // day. Phones on slightly different builds still mostly agree.
  const DAILY_CATEGORY_COUNT = 5;
  const DAILY_PER_CATEGORY = 2;
  // Every day's mix, easiest first (the user's decision, 2026-12-23: a random draw gave
  // days with 1 easy and 5 hard). Adds up to the day's 10 questions.
  const DAILY_MIX = { easy: 3, medium: 3, tricky: 2, hard: 2 };
  const DAILY_EPOCH = "2026-12-09"; // Daily #1

  // FNV-1a, 32-bit.
  function hashString(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return h >>> 0;
  }

  // mulberry32: a tiny seeded PRNG returning floats in [0, 1).
  function seededRng(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function rankBy(items, date, keyOf) {
    return items
      .map((item) => ({ item, rank: hashString(`${date}|${keyOf(item)}`) }))
      .sort((a, b) => a.rank - b.rank || (keyOf(a.item) < keyOf(b.item) ? -1 : 1))
      .map((r) => r.item);
  }

  function dayNumber(date) {
    const [y, m, d] = date.split("-").map(Number);
    return Math.round(Date.UTC(y, m - 1, d) / 86400000);
  }

  function shiftDate(date, days) {
    const t = new Date((dayNumber(date) + days) * 86400000);
    return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, "0")}-${String(t.getUTCDate()).padStart(2, "0")}`;
  }

  function dailyNumber(date) {
    return dayNumber(date) - dayNumber(DAILY_EPOCH) + 1;
  }

  // Which categories today's challenge draws from. Takes categories that only
  // need { id } plus a nonzero question count, so the caller can decide what
  // to load before any question file is fetched.
  function dailyCategories(categories, date) {
    return rankBy(categories, date, (c) => c.id).slice(0, DAILY_CATEGORY_COUNT);
  }

  // A category's questions in the order the daily takes them on that date.
  function dailyRanked(questions, date) {
    return rankBy(filterByDifficulty(questions, "any"), date, (q) => q.id);
  }

  const withDailyOptions = (q, date) => ({ ...q, shuffledOptions: shuffle(q.options, seededRng(hashString(`${date}|options|${q.id}`))) });

  // The scheduled day's round, in the schedule's order, or null if the schedule
  // doesn't have the date or a question isn't in the (loaded) categories.
  // `entries` is schedule[date]: [[categoryId, questionId], ...].
  function scheduledDailyRound(entries, categories, date) {
    if (!Array.isArray(entries) || !entries.length) return null;
    const round = entries.map(([cat, id]) => categories.find((c) => c.id === cat)?.questions?.find((q) => q.id === id));
    return round.every(Boolean) ? round.map((q) => withDailyOptions(q, date)) : null;
  }

  // A date's round, from the (loaded) categories dailyCategories() chose: the date
  // deals the mix's levels out over the categories, and each takes its first question
  // of that level, or its first of any level if it has none. Skips a question that
  // clashes with one already picked, and those in `used` (other scheduled days).
  // Played easy → hard so the day builds; option order is seeded per question
  // so everyone sees the same A/B/C/D.
  function dailyRound(categories, date, used = new Set()) {
    const picked = [];
    const levels = shuffle(Object.entries(DAILY_MIX).flatMap(([level, n]) => Array(n).fill(level)), seededRng(hashString(`${date}|levels`)));
    for (const cat of categories) {
      const ranked = dailyRanked(cat.questions, date);
      for (const level of levels.splice(0, DAILY_PER_CATEGORY)) {
        const free = (x) => !picked.includes(x), fits = (x) => free(x) && !used.has(x.id) && !clashesWithAny(x, picked);
        const q = ranked.find((x) => x.difficulty === level && fits(x)) || ranked.find(fits) || ranked.find(free);
        if (q) picked.push(q);
      }
    }
    return picked
      .map((q) => ({ q, rank: hashString(`${date}|order|${q.id}`) }))
      .sort((a, b) => DIFFICULTIES.indexOf(a.q.difficulty) - DIFFICULTIES.indexOf(b.q.difficulty) || a.rank - b.rank)
      .map(({ q }) => withDailyOptions(q, date));
  }

  function defaultDaily() {
    return { lastDate: null, streak: 0, bestStreak: 0, played: 0, lastScore: 0, lastTotal: 0, lastResults: "" };
  }

  // Records one finished daily. Playing the day after the last one extends
  // the streak; any gap restarts it at 1; a date already recorded (or older
  // than the last one, e.g. a clock change) changes nothing. A daily quit
  // part-way is recorded with `total` > answers.length: the unanswered
  // questions count as misses, so quitting can't buy a second attempt.
  function applyDailyResult(daily, date, answers, total = answers.length) {
    const prev = daily || defaultDaily();
    if (prev.lastDate && prev.lastDate >= date) return prev;
    answers = answers.concat(Array.from({ length: Math.max(0, total - answers.length) }, () => ({ wasCorrect: false })));
    const streak = prev.lastDate === shiftDate(date, -1) ? prev.streak + 1 : 1;
    const score = answers.filter((a) => a.wasCorrect).length;
    return {
      lastDate: date,
      streak,
      bestStreak: Math.max(prev.bestStreak, streak),
      played: prev.played + 1,
      lastScore: score,
      lastTotal: answers.length,
      lastResults: answers.map((a) => (a.wasCorrect ? "1" : "0")).join(""),
    };
  }

  // The streak as it stands today: still alive if the last daily was today
  // or yesterday, otherwise broken (0).
  function currentDailyStreak(daily, today) {
    if (!daily || !daily.lastDate) return 0;
    return daily.lastDate === today || daily.lastDate === shiftDate(today, -1) ? daily.streak : 0;
  }

  // Two rows of five. Blue/orange, not green/red, so colorblind players can tell them apart.
  function dailyGridText(results) {
    const squares = [...results].map((r) => (r === "1" ? "🟦" : "🟧"));
    const rows = [];
    for (let i = 0; i < squares.length; i += 5) rows.push(squares.slice(i, i + 5).join(""));
    return rows.join("\n");
  }

  // Wordle-style spoiler-free result. `results` is a "1"/"0" string.
  function dailyShareText(date, results, streak) {
    const score = [...results].filter((r) => r === "1").length;
    const lines = [`Offline Trivia Daily #${dailyNumber(date)} · ${score}/${results.length}`, dailyGridText(results)];
    if (streak > 1) lines.push(`🔥 ${streak}-day streak`);
    return lines.join("\n");
  }

  return {
    DAILY_CATEGORY_COUNT,
    DAILY_PER_CATEGORY,
    DAILY_MIX,
    clashesWithAny,
    hashString,
    seededRng,
    shiftDate,
    dailyNumber,
    dailyCategories,
    dailyRanked,
    dailyRound,
    scheduledDailyRound,
    defaultDaily,
    applyDailyResult,
    currentDailyStreak,
    dailyGridText,
    dailyShareText,
    SURVIVAL_LIVES,
    SURVIVAL_POOL_CAP,
    MAX_HARD_SHARE,
    pacedOrder,
    shuffle,
    DIFFICULTIES,
    filterByDifficulty,
    requestedCountFor,
    buildRound,
    lifelineEliminations,
    reconcileResume,
    starRating,
    dateKey,
    defaultStats,
    todayBucket,
    applyGameResult,
  };
});
