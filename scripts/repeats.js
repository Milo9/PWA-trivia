#!/usr/bin/env node
// Finds questions in the whole bank that repeat each other in different words.
// Free and local. Every hit is a lead to read, not a verdict.
//
//   node scripts/repeats.js list [--min=0.4]           same answer, however written
//   node scripts/repeats.js clash [--min=0.6]          alike, but the answers differ: a
//                                                      repeat, or one of them is wrong
//   node scripts/repeats.js mirror [--min=0.5]         one fact asked both ways round ("Who painted X?", "What
//                                                      did Y paint?"). Mostly noise: dupe-hunt.js run --mirror sorts them
//   node scripts/repeats.js ok <id> <id> [<id> ...]    read, and all different enough
//
// validate.js has a stricter version for drafts. It skips answers shared by more
// than two questions, where most of the repeats in a big bank are.

const fs = require("fs");
const path = require("path");
const { loadQuestions, contentHash } = require("./second-opinion.js");

const OK_FILE = path.join(__dirname, "..", "audit", "repeats-ok.json");
const MIN = { list: 0.4, clash: 0.6, mirror: 0.5 };

const plain = (s) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const STOP = new Set("what which who whom whose does did was were are the and that with from this have has had for into its their when where how name named called known between about most type term used one two his her they you your".split(" "));
const answerKey = (s) => plain(s).replace(/\(.*?\)/g, "").replace(/^(the|a|an|in|by|to|at|on) /, "").replace(/[^a-z0-9 ]/g, "").trim().replace(/s$/, "") || plain(s);
// First six letters, so "improvised" meets "improvisation".
const wordsOf = (s) => new Set((plain(s).match(/[a-z0-9]+/g) || []).filter((w) => w.length > 2 && !STOP.has(w)).map((w) => w.slice(0, 6)));
const quoted = (s) => (s.match(/["“][^"”]+["”]|(?<=^|[\s(])['‘].+?['’](?=$|[\s?,.)])/g) || []).join(" ");
const overlaps = (a, b) => [...a].some((w) => b.has(w));
// "Geneva" and "Geneva, Switzerland", "Teacher" and "A gym teacher".
function answersAlike(a, b) {
  if (a.answer === b.answer) return true;
  const [few, many] = [a.answerWords, b.answerWords].sort((x, y) => x.size - y.size);
  return few.size > 0 && [...few].every((w) => many.has(w));
}
// Every word and digit counts here, with "four" as "4".
const DIGITS = { one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", ten: "10", eleven: "11", twelve: "12" };
const answerWords = (s) => new Set((plain(s.replace(/(\d),(?=\d)/g, "$1")).match(/[a-z0-9]+/g) || []).filter((w) => !/^(the|an?|of|in|to|and|his|her|it|is|was|by|at|on|for|with)$/.test(w)).map((w) => (DIGITS[w] || w).slice(0, 6)));
const pairKey = (a, b) => [a.id, b.id].sort().join(" ");
const pairHash = (a, b) => [a, b].sort((x, y) => (x.id < y.id ? -1 : 1)).map(contentHash).join(" ");

// Pairs as { a, b, share }, rare words counting more. For "list", share is how
// much of the shorter question's wording the other one has; "clash" needs both alike.
function findPairs(questions, kind, min = MIN[kind], ok = {}) {
  const items = questions.map((q) => ({ q, words: wordsOf(q.question), quote: quoted(q.question), answer: answerKey(q.answer), answerWords: answerWords(q.answer) }));
  const having = new Map();
  items.forEach((it, i) => it.words.forEach((w) => having.has(w) ? having.get(w).push(i) : having.set(w, [i])));
  const weigh = (w) => Math.log((items.length + 1) / having.get(w).length);
  for (const it of items) it.weight = [...it.words].reduce((sum, w) => sum + weigh(w), 0) || 1;
  const pairs = [];
  items.forEach((a, i) => {
    const shared = new Map();
    for (const w of a.words) for (const j of having.get(w)) if (j > i) shared.set(j, (shared.get(j) || 0) + weigh(w));
    for (const [j, weight] of shared) {
      const b = items[j], share = weight / (kind === "list" ? Math.min(a.weight, b.weight) : a.weight + b.weight - weight);
      // Answers that only partly match need more overlap: "Seven" is in "Seven Samurai".
      if (share < (kind === "list" && a.answer !== b.answer ? min + 0.15 : min) || answersAlike(a, b) !== (kind === "list")) continue;
      // "Which show is 'X' from?" and "... 'Y' from?" ask different things.
      if (a.quote && b.quote && !overlaps(wordsOf(a.quote), wordsOf(b.quote))) continue;
      if (ok[pairKey(a.q, b.q)] === pairHash(a.q, b.q)) continue;
      pairs.push({ a: a.q, b: b.q, share });
    }
  });
  return pairs.sort((x, y) => y.share - x.share);
}

// One fact asked both ways round: a question that prints the other's answer. If each prints the other's, one
// more shared word is enough; if only one does, the wording has to be alike (min). A year against a name isn't
// a repeat (knowing the battle isn't knowing its date), nor are "who says X" and "which show is X from".
const YEAR = /^\D{0,12}\d{3,4}\D{0,4}$/;
function findMirrors(questions, min = MIN.mirror, ok = {}) {
  const items = questions.filter((q) => !YEAR.test(q.answer)).map((q) => ({ q, words: answerWords(q.question), answer: answerWords(q.answer), key: answerKey(q.answer) }));
  for (const it of items) for (const w of it.words) if (STOP.has(w) || (w.length < 3 && !/\d/.test(w))) it.words.delete(w);
  const having = new Map();
  for (const it of items) { it.all = new Set([...it.words, ...it.answer]); for (const w of it.all) having.has(w) ? having.get(w).push(it) : having.set(w, [it]); }
  const weigh = (w) => Math.log((items.length + 1) / having.get(w).length) ** 2, sum = (ws) => ws.reduce((n, w) => n + weigh(w), 0);
  for (const it of items) it.size = Math.sqrt(sum([...it.all])) || 1;
  const prints = (a, b) => b.answer.size > 0 && [...b.answer].every((w) => a.words.has(w)), catchy = (q) => /catchphrases/.test(q.category);
  const pairs = [], place = new Map(items.map((it, i) => [it, i]));
  for (const a of items) {
    // The rarest word of an answer finds every question that prints it.
    const rare = [...a.answer].sort((x, y) => having.get(x).length - having.get(y).length)[0];
    for (const b of having.get(rare) || []) {
      if (a === b || a.key === b.key || !prints(b, a) || (catchy(a.q) && catchy(b.q))) continue;
      const both = prints(a, b);
      if (both && place.get(b) < place.get(a)) continue; // met from the other side
      const shared = [...a.all].filter((w) => b.all.has(w)), share = sum(shared) / (a.size * b.size);
      if (!(both && shared.some((w) => !a.answer.has(w) && !b.answer.has(w))) && share < min) continue;
      if (ok[pairKey(a.q, b.q)] === pairHash(a.q, b.q)) continue;
      pairs.push({ a: a.q, b: b.q, share });
    }
  }
  return pairs.sort((x, y) => y.share - x.share);
}

// Chains of pairs, so five versions of one question are read together.
function groupPairs(pairs) {
  const group = new Map();
  for (const { a, b } of pairs) {
    const merged = new Set([...(group.get(a) || [a]), ...(group.get(b) || [b])]);
    for (const q of merged) group.set(q, merged);
  }
  return [...new Set(group.values())].map((g) => [...g]);
}

const loadOk = () => (fs.existsSync(OK_FILE) ? JSON.parse(fs.readFileSync(OK_FILE, "utf8")) : {});

function main() {
  const [command, ...rest] = process.argv.slice(2), questions = loadQuestions();
  if (command === "list" || command === "clash" || command === "mirror") {
    const flag = rest.find((a) => a.startsWith("--min=")), min = flag ? Number(flag.slice(6)) : MIN[command];
    if (!(min > 0 && min <= 1)) throw new Error("--min must be between 0 and 1");
    const pairs = command === "mirror" ? findMirrors(questions, min, loadOk()) : findPairs(questions, command, min, loadOk());
    const groups = command === "mirror" ? pairs.map((p) => [p.a, p.b]) : groupPairs(pairs);
    for (const g of groups) console.log(g.map((q) => `${q.id} ${q.question}${command !== "list" ? ` => ${q.answer}` : ""}`).join("\n") + (command === "list" ? `\n  => ${[...new Set(g.map((q) => q.answer))].join(" / ")}\n` : "\n"));
    console.log(`${pairs.length} pair(s) in ${groups.length} group(s)`);
  } else if (command === "ok") {
    const byId = new Map(questions.map((q) => [q.id, q])), ok = loadOk(), ids = [...new Set(rest)], missing = ids.filter((id) => !byId.has(id));
    if (ids.length < 2 || missing.length) throw new Error(missing.length ? `no such question: ${missing.join(", ")}` : "give at least two ids");
    ids.forEach((x, i) => ids.slice(i + 1).forEach((y) => { const a = byId.get(x), b = byId.get(y); ok[pairKey(a, b)] = pairHash(a, b); }));
    for (const k of Object.keys(ok)) if (k.split(" ").some((id) => !byId.has(id))) delete ok[k];
    fs.writeFileSync(OK_FILE, JSON.stringify(ok, null, 1) + "\n");
    console.log(`${ids.length} marked as different enough.`);
  } else throw new Error("usage: repeats.js list|clash|mirror [--min=0.4] | ok <id> <id> ...");
}

if (require.main === module) {
  try { main(); } catch (e) { console.error(e.message); process.exitCode = 1; }
}

module.exports = { findPairs, findMirrors, groupPairs };
