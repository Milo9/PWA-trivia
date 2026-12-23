#!/usr/bin/env node
// Validates every category's question file against the schema, checks for
// duplicate/near-duplicate questions (within and across categories), and
// flags structural quality issues. Zero dependencies, zero API calls —
// meant to be run after every batch of newly-drafted questions.
//
// Usage: node scripts/validate.js [--all] [--update-baseline]
//   Prints only warnings not in audit/validate-baseline.json (see report()).

const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const DATA_DIR = path.join(ROOT, "data");
const CATEGORIES_FILE = path.join(DATA_DIR, "categories.json");
// Outside data/ so updating it never changes a served file.
const BASELINE_FILE = path.join(ROOT, "audit", "validate-baseline.json");

const REQUIRED_OPTION_COUNT = 4;
const DIFFICULTIES = new Set(require("../game-logic.js").DIFFICULTIES);
const ID_PATTERN = /^[a-z0-9-]+-\d{3,}$/;
const TAG_LIKE_PATTERN = /<[a-zA-Z/!]/;
const NEAR_DUPLICATE_THRESHOLD = 0.7;
// Group size, not answer length, is what actually separates "this answer is
// just a generic reused entity" (Thomas Jefferson answers both a Declaration
// question and a Louisiana Purchase question; William Shakespeare answers a
// dozen different plays) from "this answer is genuinely specific enough that
// two questions sharing it are probably the same fact." Measured against
// this corpus: capping at 2 (an answer used exactly twice) keeps true finds
// like "Scurvy" and "Transpiration" while dropping every multi-question
// generic-entity cluster (Shakespeare, "Theoretical physics", etc.) that a
// length-only or size<=6 filter let through. Answers shared by MORE than
// this many questions are skipped entirely by findAnswerDuplicates.
const MAX_ANSWER_GROUP_SIZE = 2;
// A short length floor on top of the group-size cap — mostly to filter pure
// one-word/number answers ("Six", "Red", "1969") that can still coincidentally
// land in a group of exactly 2.
const MIN_ANSWER_DUPLICATE_LENGTH = 6;
// Floor on question-text overlap for the same-answer check below. Confirmed
// empirically across two full-corpus triage passes (2026-07-31, 2026-08-01):
// sorting same-answer pairs by this score, pairs >= 0.55 are dense with real
// duplicates, while pairs below it are almost all coincidental generic-entity
// reuse (two questions that just happen to both answer "Oxygen" or "Poland").
// Below this floor isn't a useful signal, so don't report it — a warning that
// resolves to "ignore this" on every single run trains reviewers to stop
// reading warnings at all.
const SAME_ANSWER_MIN_OVERLAP = 0.55;
// Hard limits shared with the app and the feedback backend: storage-logic.js
// rejects a saved round containing a longer question/option (the round would
// be unrestorable), and firebase/database.rules.json rejects a report about
// it. Keep these three in sync.
const MAX_QUESTION_LENGTH = 600;
const MAX_OPTION_LENGTH = 300;
const MAX_ID_LENGTH = 64;
// Answer-leak via option length: a sentence-length correct answer among short
// distractors can be picked without knowing anything. Flags an answer of at
// least ANSWER_LEAK_MIN_LENGTH chars that is more than ANSWER_LEAK_RATIO times
// the longest distractor. Replaced audit.js's old "distractors <=22, answer
// >=45" rule (a strict subset) after a 2026-12-04 corpus triage found ~380
// hits under this rule, most of them real.
const ANSWER_LEAK_MIN_LENGTH = 30;
const ANSWER_LEAK_RATIO = 2;

function answerLengthLeak(q) {
  if (!q || !Array.isArray(q.options) || typeof q.answer !== "string") return null;
  const distractors = q.options.filter((o) => typeof o === "string" && o !== q.answer);
  if (distractors.length === 0) return null;
  const longest = Math.max(...distractors.map((o) => o.length));
  if (q.answer.length >= ANSWER_LEAK_MIN_LENGTH && q.answer.length > ANSWER_LEAK_RATIO * longest) {
    return { answerLength: q.answer.length, longestDistractor: longest };
  }
  return null;
}

let errors = [];
let warnings = [];

function err(msg) {
  errors.push(msg);
}
function warn(msg) {
  warnings.push(msg);
}

function normalize(text) {
  return text
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const STOPWORDS = new Set([
  "a", "an", "the", "is", "are", "was", "were", "what", "who", "which",
  "whose", "do", "does", "did", "in", "on", "at", "of", "to", "for",
  "and", "or", "his", "her", "their", "its", "this", "that",
]);

// A date like "as of 2026" is left out: it made the same question, asked with
// and without it, look different enough to pass the near-duplicate check.
const AS_OF_DATE = /\bas of (early |late |mid-?)?\d{4}\b/gi;

function wordSet(text) {
  return new Set(
    normalize(text.replace(AS_OF_DATE, " "))
      .split(" ")
      .filter((w) => w && !STOPWORDS.has(w))
  );
}

// Normalizes an answer for cross-question comparison: same lowercase/
// punctuation-stripping as normalize(), plus dropping a leading article or
// honorific so "The Beatles" and "Beatles" (or "Dr. Watson" and "Watson")
// group together.
function normalizeAnswer(text) {
  return normalize(text).replace(/^(a|an|the|mr|mrs|ms|dr)\s+/, "");
}

function jaccard(setA, setB) {
  if (setA.size === 0 && setB.size === 0) return 1;
  let intersection = 0;
  for (const w of setA) if (setB.has(w)) intersection++;
  const union = setA.size + setB.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

function loadJson(filePath, label) {
  if (!fs.existsSync(filePath)) {
    err(`${label}: file not found at ${filePath}`);
    return null;
  }
  const raw = fs.readFileSync(filePath, "utf8");
  try {
    return JSON.parse(raw);
  } catch (e) {
    err(`${label}: invalid JSON — ${e.message}`);
    return null;
  }
}

// The app shuffles options, so one that refers to the others by position or
// as a group ("All of the above") can land anywhere, including first.
function isPositionalOption(text) {
  return /^(all|none|both|any|either|neither) of (the above|these|those|them)\b|\bof the above\b/i.test(String(text).trim());
}

function validateQuestion(q, categoryId, file, seenIds) {
  const where = `${file} (${q && q.id ? q.id : "<no id>"})`;

  if (!q.id || typeof q.id !== "string") {
    err(`${where}: missing/invalid "id"`);
  } else {
    if (!ID_PATTERN.test(q.id) || q.id.length > MAX_ID_LENGTH) {
      // An error, not a warning: the app's saved-round validation and the
      // feedback rules both reject ids outside this pattern.
      err(`${where}: id "${q.id}" doesn't match <category>-<number> (lowercase, max ${MAX_ID_LENGTH} chars)`);
    }
    if (seenIds.has(q.id)) {
      err(`${where}: duplicate id "${q.id}" (already used elsewhere in the dataset)`);
    }
    seenIds.add(q.id);
  }

  // "category" is implied by the containing file and stripped from the
  // stored files by stamp-version.js; a freshly merged batch may still
  // carry it, in which case it has to agree with the file it landed in.
  if (q.category !== undefined && q.category !== categoryId) {
    err(`${where}: category field "${q.category}" doesn't match containing category "${categoryId}"`);
  }

  if (!q.question || typeof q.question !== "string" || !q.question.trim()) {
    err(`${where}: missing/empty "question"`);
  } else if (q.question.length > MAX_QUESTION_LENGTH) {
    err(`${where}: question is ${q.question.length} chars; the app can't save rounds with questions over ${MAX_QUESTION_LENGTH}`);
  } else if (q.question.length < 8 || q.question.length > 220) {
    warn(`${where}: question length (${q.question.length} chars) looks unusual — double check it`);
  }

  // The app renders all of these with textContent, so markup would show up
  // literally rather than render — but nothing legitimate looks like a tag,
  // so treat it as a drafting artifact. A bare "<" or ">" (e.g. a question
  // about angle brackets) is fine; only "<" followed by a letter, "/" or "!"
  // (tag-shaped) is flagged.
  for (const text of [q.question, q.answer, ...(Array.isArray(q.options) ? q.options : [])]) {
    if (typeof text === "string" && TAG_LIKE_PATTERN.test(text)) {
      err(`${where}: contains HTML-like markup: ${JSON.stringify(text)}`);
    }
  }

  for (const option of Array.isArray(q.options) ? q.options : []) {
    if (isPositionalOption(option)) err(`${where}: option ${JSON.stringify(option)} refers to the other options, but options are shuffled — reword the question`);
  }

  if (!Array.isArray(q.options)) {
    err(`${where}: "options" must be an array`);
  } else {
    if (q.options.length !== REQUIRED_OPTION_COUNT) {
      err(`${where}: expected ${REQUIRED_OPTION_COUNT} options, found ${q.options.length}`);
    }
    const seenOptions = new Set();
    for (const opt of q.options) {
      if (typeof opt !== "string" || !opt.trim()) {
        err(`${where}: found an empty/invalid option`);
        continue;
      }
      if (opt.length > MAX_OPTION_LENGTH) {
        err(`${where}: option is ${opt.length} chars; the app can't save rounds with options over ${MAX_OPTION_LENGTH}`);
      }
      const key = opt.trim().toLowerCase();
      if (seenOptions.has(key)) {
        err(`${where}: duplicate option text "${opt}"`);
      }
      seenOptions.add(key);
    }

    if (typeof q.answer !== "string" || !q.answer.trim()) {
      err(`${where}: missing/invalid "answer"`);
    } else {
      const matches = q.options.filter((o) => o === q.answer).length;
      if (matches === 0) {
        err(`${where}: "answer" ("${q.answer}") does not exactly match any option (check punctuation/casing)`);
      } else if (matches > 1) {
        err(`${where}: "answer" matches more than one option — options must be unique`);
      }
      const leak = answerLengthLeak(q);
      if (leak) {
        warn(`${where}: possible answer-leak by length: answer is ${leak.answerLength} chars vs. longest distractor ${leak.longestDistractor} — trim the answer or lengthen the distractors`);
      }
    }
  }

  if (!q.difficulty || !DIFFICULTIES.has(q.difficulty)) {
    err(`${where}: "difficulty" must be one of ${[...DIFFICULTIES].join(", ")}`);
  }
}

function findDuplicates(questions) {
  const normalizedText = new Map(); // exact-normalized -> question
  const withWordSets = questions.map((q) => ({
    q,
    words: wordSet(q.question || ""),
    norm: normalize(q.question || ""),
  }));

  for (const entry of withWordSets) {
    const existing = normalizedText.get(entry.norm);
    if (existing && entry.norm) {
      err(
        `Exact duplicate question text: "${existing.q.id}" and "${entry.q.id}" ("${entry.q.question}")`
      );
    } else {
      normalizedText.set(entry.norm, entry);
    }
  }

  for (const [i, j, sim] of nearDuplicatePairs(withWordSets.map((e) => e.words), NEAR_DUPLICATE_THRESHOLD)) {
    const a = withWordSets[i];
    const b = withWordSets[j];
    if (a.norm === b.norm) continue; // already reported as exact duplicate
    warn(
      `Possible near-duplicate (similarity ${sim.toFixed(2)}): "${a.q.id}" ("${a.q.question}") vs "${b.q.id}" ("${b.q.question}")`
    );
  }
}

// Every pair (i < j) of word sets with jaccard >= threshold, in (i, j)
// order — exactly what an all-pairs loop finds, without the ~300M
// comparisons that loop costs on a 24k-question corpus (it took ~70s).
// Prefix filtering: order each set's words rarest-first. If
// jaccard(A, B) >= t then |A ∩ B| >= ceil(t * |A|), and two sets sharing
// that many words must share one within their first |A| - ceil(t*|A|) + 1
// rarest words. So only pairs sharing a "prefix" word need scoring, and
// rare words make those candidate lists short. Two empty sets score 1
// (see jaccard), so they're paired up separately.
function nearDuplicatePairs(sets, threshold) {
  const df = new Map();
  for (const set of sets) for (const w of set) df.set(w, (df.get(w) || 0) + 1);
  const rarestFirst = (a, b) => df.get(a) - df.get(b) || (a < b ? -1 : a > b ? 1 : 0);
  const index = new Map(); // word -> ids of sets with that word in their prefix
  const prefixes = sets.map((set, id) => {
    // The epsilon only ever lengthens the prefix (more candidates), never
    // shortens it, so float rounding in threshold * size can't drop a pair.
    const prefixLength = set.size - Math.ceil(threshold * set.size - 1e-9) + 1;
    const prefix = [...set].sort(rarestFirst).slice(0, prefixLength);
    for (const w of prefix) {
      if (!index.has(w)) index.set(w, []);
      index.get(w).push(id);
    }
    return prefix;
  });
  const empties = [];
  sets.forEach((set, id) => { if (set.size === 0) empties.push(id); });

  const pairs = [];
  for (let i = 0; i < sets.length; i++) {
    const candidates = new Set();
    if (sets[i].size === 0) {
      for (const j of empties) if (j > i) candidates.add(j);
    } else {
      for (const w of prefixes[i]) for (const j of index.get(w)) if (j > i) candidates.add(j);
    }
    for (const j of [...candidates].sort((x, y) => x - y)) {
      const sim = jaccard(sets[i], sets[j]);
      if (sim >= threshold) pairs.push([i, j, sim]);
    }
  }
  return pairs;
}

// Catches "same fact, different wording" duplicates that findDuplicates()
// misses because the question text itself has little word overlap (e.g.
// "What weapon is Robin Hood skilled with?" -> "Bow and arrow" vs. "What is
// Robin Hood's signature skill?" -> "Archery"). Same underlying fact usually
// means the same correct answer, regardless of phrasing, so grouping by
// normalized answer surfaces candidates a text-similarity threshold can't.
//
// A general-knowledge bank reuses common answers (countries, historical
// figures, round numbers) across genuinely unrelated facts far more than a
// single-show bank reuses character names, so this only flags pairs whose
// question text is BELOW the near-duplicate threshold — pairs at or above it
// are already reported by findDuplicates(), and re-flagging them here just
// adds noise without adding a new finding.
// dupeGroupOf(categoryId) maps a category to the broader group it should be
// compared within for this check — see categories.json's optional
// "dupeGroup" field. Categories split out of a formerly-single bucket (e.g.
// general's ~12-way split into history/geography/science-technology/...)
// share a dupeGroup so a same-answer pair that now lands in two different
// sub-categories is still caught; categories that were always distinct
// (friends, big-bang-theory) fall back to their own id.
function findAnswerDuplicates(questions, dupeGroupOf) {
  const groupKey = dupeGroupOf || ((catId) => catId);
  const groups = new Map();
  for (const q of questions) {
    if (!q.answer || typeof q.answer !== "string") continue;
    const key = normalizeAnswer(q.answer);
    if (!key || key.length < MIN_ANSWER_DUPLICATE_LENGTH) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ q, words: wordSet(q.question || "") });
  }

  for (const group of groups.values()) {
    if (group.length < 2 || group.length > MAX_ANSWER_GROUP_SIZE) continue;
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        const a = group[i];
        const b = group[j];
        if (groupKey(a.q.category) !== groupKey(b.q.category)) continue; // cross-dupeGroup match is almost always coincidence
        const sim = jaccard(a.words, b.words);
        if (sim >= NEAR_DUPLICATE_THRESHOLD) continue; // already reported by findDuplicates()
        if (sim < SAME_ANSWER_MIN_OVERLAP) continue; // below this, it's coincidental generic-entity reuse, not signal
        warn(
          `Same answer ("${a.q.answer}"), low word-overlap questions (${sim.toFixed(2)}) in "${a.q.category}" — check whether it's the same fact reworded: "${a.q.id}" ("${a.q.question}") vs "${b.q.id}" ("${b.q.question}")`
        );
      }
    }
  }
}

function main() {
  const categories = loadJson(CATEGORIES_FILE, "categories.json");
  if (!categories) {
    report();
    process.exit(1);
  }

  const seenIds = new Set();
  const allQuestions = [];
  const dupeGroupByCategory = new Map();
  let totalCount = 0;

  for (const cat of categories) {
    if (!cat.id || !cat.name || !cat.file) {
      err(`categories.json: entry missing id/name/file — ${JSON.stringify(cat)}`);
      continue;
    }
    dupeGroupByCategory.set(cat.id, cat.dupeGroup || cat.id);
    const filePath = path.join(DATA_DIR, cat.file);
    const questions = loadJson(filePath, cat.file);
    if (!questions) continue;
    if (!Array.isArray(questions)) {
      err(`${cat.file}: expected an array of questions`);
      continue;
    }

    for (const q of questions) {
      validateQuestion(q, cat.id, cat.file, seenIds);
      allQuestions.push({ ...q, category: cat.id });
    }

    console.log(`${cat.name}: ${questions.length} questions loaded`);
    totalCount += questions.length;
  }

  // The phone falls back to its own pick when a scheduled question is missing, and builds disagree again.
  const daily = require("./daily-schedule.js"), byCategory = categories.map((c) => ({ id: c.id, questions: allQuestions.filter((q) => q.category === c.id) }));
  for (const p of daily.scheduleProblems(daily.loadSchedule(), byCategory, daily.localDate())) err(`daily.json: ${p}. Run "npm run stamp", which repairs it`);

  findDuplicates(allQuestions);
  findAnswerDuplicates(allQuestions, (catId) => dupeGroupByCategory.get(catId) || catId);

  console.log(`\nTotal questions across all categories: ${totalCount}`);
  report();

  process.exit(errors.length > 0 ? 1 : 0);
}

// Reviewed warnings. Hundreds of standing warnings (judgment calls already
// made) used to bury the few a new batch adds, so a warning listed here is
// counted but not printed. Refresh it with --update-baseline only after
// reading every new warning; --all prints everything.
function loadBaseline() {
  if (!fs.existsSync(BASELINE_FILE)) return new Set();
  return new Set(JSON.parse(fs.readFileSync(BASELINE_FILE, "utf8")));
}

function splitWarnings(all, baseline) {
  const fresh = all.filter((w) => !baseline.has(w));
  const current = new Set(all);
  const resolved = [...baseline].filter((w) => !current.has(w)).length;
  return { fresh, reviewed: all.length - fresh.length, resolved };
}

function report() {
  const args = process.argv.slice(2);
  if (args.includes("--update-baseline") && !errors.length) {
    fs.writeFileSync(BASELINE_FILE, JSON.stringify([...new Set(warnings)].sort(), null, 2) + "\n");
    console.log(`Baseline updated: ${new Set(warnings).size} reviewed warning(s) in ${path.relative(ROOT, BASELINE_FILE)}.`);
  }
  const showAll = args.includes("--all");
  const { fresh, reviewed, resolved } = splitWarnings(warnings, loadBaseline());
  console.log(`\n${errors.length} error(s), ${warnings.length} warning(s): ${fresh.length} new, ${reviewed} already reviewed${resolved ? `, ${resolved} reviewed one(s) no longer occur` : ""}\n`);
  if (errors.length) {
    console.log("ERRORS (must fix):");
    for (const e of errors) console.log("  ✗ " + e);
  }
  const shown = showAll ? warnings : fresh;
  if (shown.length) {
    console.log(`\n${showAll ? "WARNINGS" : "NEW WARNINGS"} (review, may be fine):`);
    for (const w of shown) console.log("  ! " + w);
  }
  if (fresh.length && !showAll) {
    console.log("\nAfter reviewing the new warnings: node scripts/validate.js --update-baseline");
  }
  if (!errors.length && !fresh.length) {
    console.log(warnings.length ? "No new warnings (--all lists the reviewed ones)." : "All clear.");
  }
}

if (require.main === module) {
  main();
}

module.exports = {
  normalize,
  wordSet,
  jaccard,
  nearDuplicatePairs,
  NEAR_DUPLICATE_THRESHOLD,
  normalizeAnswer,
  answerLengthLeak,
  isPositionalOption,
  splitWarnings,
  MAX_ANSWER_GROUP_SIZE,
  MIN_ANSWER_DUPLICATE_LENGTH,
  SAME_ANSWER_MIN_OVERLAP,
};
