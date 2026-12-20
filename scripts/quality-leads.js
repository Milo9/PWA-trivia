// Finds badly made questions, as opposed to wrong ones: the answer can be
// guessed from the options or the stem, the wording is clumsy, or one template
// was reused over and over. Pure functions, used by audit.js (`next` prints
// them per question, `quality` lists the whole bank). Every hit is a lead to
// read, not a verdict, so none of this belongs in validate.js.

const GIVEAWAY_MIN_LENGTH = 20;
const GIVEAWAY_RATIO = 1.6;
const TEMPLATE_RUN_MIN = 8;

const words = (text) => text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").match(/[a-z]+/g) || [];

// Looser than validate.js's answerLengthLeak, which would flood validate here.
function lengthGiveaway(q) {
  const longest = Math.max(...q.options.filter((o) => o !== q.answer).map((o) => o.length));
  return q.answer.length >= GIVEAWAY_MIN_LENGTH && q.answer.length > GIVEAWAY_RATIO * longest;
}

// A word of the answer is in the stem but in none of the wrong options.
// Grammar words give nothing away.
const GRAMMAR_WORDS = new Set("about after again against around because before being between could during every other their there these those through under until where which while whose without would".split(" "));
function stemNamesAnswer(q) {
  const stem = new Set(words(q.question));
  const others = new Set(q.options.filter((o) => o !== q.answer).flatMap(words));
  return words(q.answer).find((w) => w.length >= 5 && !GRAMMAR_WORDS.has(w) && stem.has(w) && !others.has(w)) || null;
}

// "As of 2026" on something that doesn't change, like a unit or a rule.
const CHANGEABLE = /\b(current(ly)?|records?|most|least|largest|biggest|longest|highest|tallest|fastest|oldest|youngest|smallest|busiest|richest|only|known|remains?|still|holds?|held|ceo|owns?|owned|estimated?|population|rank(s|ed|ing)?|top|latest|newest|recent|number of|how many|total|members?|headquarter(s|ed)?|host(s|ed)?|leads?|leading|best-selling|highest-grossing|worth|official|recogni[sz]ed?|active|confirmed|serv(es|ing)|president|minister|king|queen|monarch|pope)\b/i;
const needlessAsOf = (q) => /\bas of\b/i.test(q.question) && !CHANGEABLE.test(q.question.replace(/\bas of\b.*?(\d{4}|$)/i, ""));

// Dropped articles and stems that trail off.
const CLUMSY = [
  /\b(about|the|an?|and|than|(?<!\b(it|that|this|he|she|they|there) )(is|was|are|were))\?$/i,
  /^(what|who) (is|was) (forbidden|premise|reason|purpose|age|length|role|function|meaning|capital) /i,
  /^(what|which) (rank|deal|gag|year|day) (did|is|was) \S+ \S+\?$/i,
];
// "What is it about?" is fine; "with an eccentricity about?" isn't.
const FINE_ENDING = /\b(is|was|talk|talks|talking|sings?|singing|lies?|lied|learns?|know|think|worried|joke|write|writes|wrote|complains?|argue|argues|fight|bring|brings|brought|care|cares|all) (\S+ ){0,6}about\?$/i;
const clumsyWording = (q) => CLUMSY.some((p) => p.test(q.question)) && !FINE_ENDING.test(q.question);

// The stem with names, numbers and quotes blanked out, so "What is the diameter
// of Saturn's moon Phoebe?" and "... of Jupiter's moon Io?" share a key.
function templateKey(question) {
  return question
    .replace(/(^|\s)['"‘“][^'"’”]+['"’”]/g, "$1_")
    .replace(/(\S+)/g, (w, _, i) => (i > 0 && /^[("‘“']*[\p{Lu}\d]/u.test(w) ? "_" + (/[?]$/.test(w) ? "?" : "") : w))
    .replace(/_(\s+_)+/g, "_").toLowerCase();
}

// Map of template key -> questions, for keys used TEMPLATE_RUN_MIN+ times in one category.
function templateRuns(questions) {
  const byKey = new Map();
  for (const q of questions) {
    const key = `${q.category} | ${templateKey(q.question)}`;
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(q);
  }
  return new Map([...byKey].filter(([, qs]) => qs.length >= TEMPLATE_RUN_MIN).sort((a, b) => b[1].length - a[1].length));
}

const CHECKS = {
  length: (q) => (lengthGiveaway(q) ? "answer stands out: much longer than the other options" : null),
  stem: (q) => { const w = stemNamesAnswer(q); return w && `stem contains "${w}", which only the answer has`; },
  asof: (q) => (needlessAsOf(q) ? `"as of" on something that may never change` : null),
  wording: (q) => (clumsyWording(q) ? "wording may be clumsy or cut short" : null),
};

// [{ type, text }] for one question.
const qualityLeads = (q) => Object.entries(CHECKS).map(([type, check]) => ({ type, text: check(q) })).filter((l) => l.text);

// Leads nobody has judged yet. ok[id] is "<content hash> <type>,<type>": only
// those types are silenced, so a check added later still speaks up. If you
// change what a type means, rename it, and old judgments stop applying.
function openLeads(q, ok, hash) {
  const [okHash, types = ""] = (ok[q.id] || "").split(" ");
  const judged = okHash === hash ? types.split(",") : [];
  return qualityLeads(q).filter((l) => !judged.includes(l.type));
}

module.exports = { qualityLeads, openLeads, templateKey, templateRuns, lengthGiveaway, stemNamesAnswer, needlessAsOf, clumsyWording, TEMPLATE_RUN_MIN };
