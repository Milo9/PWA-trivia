// Has a free model draft questions about one subject at a time, from its Wikipedia
// article, and shows it what our bank already asks about that subject. Writes a draft
// file for check-draft and vet-draft; it never touches data/.
//
//   node scripts/draft-from-article.js suggest [--list=Arts] [--count=40]
//   node scripts/draft-from-article.js run --topics=<file> --out=<draft.js>
//        --provider=gemini --model=gemini-3.1-flash-lite [--each=5] [--parallel=2]
//
// `suggest` lists well-known subjects (Wikipedia's "vital articles") that our bank
// mentions three times or less, to pick from by eye. The topics file has one subject a line:
//   Article title | category id | extra search words, comma-separated (optional)
// The words find our own questions on the subject ("Peafowl | animals-nature | peacock, peahen").
// Check the counts it prints: a subject whose questions weren't found gets repeats.
// For a TV show, a title like "friends.fandom.com/The One With The Embryos" reads that fan
// wiki's page instead, and shows the show's own questions closest to the page's text.
//
// --parallel works on that many subjects at once; more than the model's "parallel" in
// ~/.free-agents/limits.json gains nothing, since the extra calls wait their turn.
//
// Progress is in <out>.progress.json: when the model is busy it stops, and the same
// command carries on. Every entry keeps `source` and `evidence` (the article's own
// sentence) for the reader. About half of what comes out is worth keeping
// (2026-12-21 trial), and a matching quote doesn't make a fact true: Wikipedia is wrong
// at times. So everything still goes through check-draft, vet-draft and a full read.

const fs = require("fs");
const os = require("os");
const path = require("path");
const { loadQuestions, onlyPublic, sha, useProvider, currentProvider, askModel, usageMeter } = require("./second-opinion.js");
const { logEvent, teeConsole, claim, warnSameModel } = require("./run-log.js");

const ROOT = path.join(__dirname, "..");
const VITAL_FILE = path.join(os.homedir(), ".offline-trivia", "vital-articles.json");
const VITAL_LISTS = ["Everyday life", "Everyday life/Sports, games and recreation", "Arts", "Society and social sciences", "Technology", "History", "Philosophy and religion",
  "Biology and health sciences/Health", "Biology and health sciences/Animals", "Physical sciences/Earth science", "Geography/Physical"];
const ARTICLE_LENGTH = 12000, MOST_SHOWN = 80;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const plain = (s) => String(s).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, ""); // no capitals or accents
const flat = (s) => plain(s).replace(/[^a-z0-9]+/g, " ").trim();

const SCHEMA = { type: "object", additionalProperties: false, required: ["results"], properties: { results: { type: "array", items: {
  type: "object", additionalProperties: false, required: ["question", "options", "answer", "difficulty", "evidence"],
  properties: { question: { type: "string" }, options: { type: "array", items: { type: "string" } }, answer: { type: "string" },
    difficulty: { type: "string", enum: ["easy", "medium", "tricky", "hard"] }, evidence: { type: "string" } },
} } } };

// Wikipedia asks clients to slow down with a 429 and a retry-after: do as it says.
async function wiki(params) {
  for (let i = 0; ; i++) {
    const r = await fetch("https://en.wikipedia.org/w/api.php?format=json&formatversion=2&" + new URLSearchParams(params), { headers: { "user-agent": "trivia-drafting/1.0" } });
    if (r.ok) return r.json();
    if (i >= 3) throw new Error(`Wikipedia answered ${r.status}: try again later`);
    await sleep(1000 * (Number(r.headers.get("retry-after")) || 8) + 1000);
  }
}

// A fan wiki has no plain-text extracts, so take the page's HTML and keep the prose.
const FAN_PAGE = /^([a-z0-9-]+)\.fandom\.com\/(.+)$/;
const FAN_SKIP = /^(cast|main cast|supporting cast|crew|credits|critics|reception|costume notes|goofs|gallery|stills|screenshots|photos|images|videos?|see also|references|external links|episode navigation|navigation)\b/i;
// Long pages are cut off, so the trivia goes right after the introduction and the quotes last.
const fanOrder = (part) => (!part.startsWith("== ") ? 0 : /^== (trivia|general|notes)\b/i.test(part) ? 1 : /^== quotes\b/i.test(part) ? 3 : 2);
const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const entity = (m, e) => (e[0] === "#" ? String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENTITIES[e] ?? m);

function fanText(html) {
  const text = html.replace(/<(aside|table|style|script|figure|sup)\b[\s\S]*?<\/\1>/g, " ").replace(/<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/g, "\n== $1 ==\n")
    .replace(/<(br|\/p|\/li|\/div|\/dd)\b[^>]*>/g, "\n").replace(/<[^>]+>/g, "").replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, entity);
  return text.split(/\n(?=== )/).map((part) => part.trim()).filter((part) => !FAN_SKIP.test(part.replace(/^== /, "")))
    .sort((a, b) => fanOrder(a) - fanOrder(b)).join("\n").replace(/[ \t\u00a0]+/g, " ").replace(/ ?\n[\n ]*/g, "\n").trim();
}

async function fanPage(site, title) {
  const r = await fetch(`https://${site}.fandom.com/api.php?format=json&formatversion=2&` + new URLSearchParams({ action: "parse", prop: "text", redirects: 1, disableeditsection: 1, disabletoc: 1, page: title }), { headers: { "user-agent": "trivia-drafting/1.0" } });
  if (!r.ok) throw new Error(`${site}.fandom.com answered ${r.status}: try again later`);
  const { parse } = await r.json();
  if (!parse) throw new Error(`no page called "${title}" on ${site}.fandom.com`);
  return { title: parse.title, text: fanText(parse.text).slice(0, ARTICLE_LENGTH), source: `https://${site}.fandom.com/wiki/${encodeURIComponent(parse.title.replace(/ /g, "_"))}` };
}

async function article(title) {
  const fan = title.match(FAN_PAGE);
  if (fan) return fanPage(fan[1], fan[2]);
  const page = (await wiki({ action: "query", prop: "extracts", explaintext: 1, redirects: 1, titles: title })).query.pages[0];
  if (!page.extract) throw new Error(`no Wikipedia article called "${title}"`);
  if (/\bmay refer to:/.test(page.extract.slice(0, 300))) throw new Error(`"${title}" is a list of meanings: give the exact article title`);
  return { title: page.title, text: page.extract.split(/\n== (See also|References|Notes|Further reading|External links)/)[0].slice(0, ARTICLE_LENGTH) };
}

function readTopics(text, categories) {
  const topics = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#")).map((l) => {
    const [title, category, words = ""] = l.split("|").map((s) => s.trim());
    if (!categories.has(category)) throw new Error(`"${l}": the category must be one of ${[...categories].join(", ")}`);
    return { title, category, words: [title.replace(FAN_PAGE, "$2").replace(/ \(.*\)$/, ""), ...words.split(",").map((w) => w.trim()).filter(Boolean)] };
  });
  if (new Set(topics.map((t) => t.title)).size < topics.length) throw new Error("a subject is listed twice");
  return topics;
}

const mentions = (words) => new RegExp(`\\b(${words.map((w) => esc(plain(w))).join("|")})(s|es)?\\b`);
function alreadyAsked(words, bank) {
  const re = mentions(words);
  return bank.filter((q) => re.test(plain(`${q.question} | ${q.answer}`)));
}

// A show's episode page shares no title with our questions on it, so go by the rare words they share.
const rareWords = (s) => new Set(flat(s).split(" ").filter((w) => w.length > 3));
function closest(text, questions, most) {
  const lists = questions.map((q) => rareWords(`${q.question} ${q.answer}`)), count = new Map(), page = rareWords(text);
  for (const l of lists) for (const w of l) count.set(w, (count.get(w) || 0) + 1);
  return questions.map((q, i) => [[...lists[i]].reduce((t, w) => t + (page.has(w) ? Math.log(questions.length / count.get(w)) : 0), 0), q])
    .filter(([score]) => score > 0).sort((a, b) => b[0] - a[0]).slice(0, most).map(([, q]) => q);
}

// Every category has a template, and a planned one has it before it is in the app.
const templateCategories = () => new Set(fs.readdirSync(path.join(ROOT, "templates")).filter((f) => f.endsWith(".md") && f !== "README.md").map((f) => f.slice(0, -3)));

// The audience and entry rules come from the category's own template, so they can't drift apart.
function templateRules(category) {
  const t = fs.readFileSync(path.join(ROOT, "templates", `${category}.md`), "utf8").replace(/\r/g, "");
  const part = (from, to) => { const a = t.indexOf(from), b = t.indexOf(to, a); if (a < 0 || b < 0) throw new Error(`templates/${category}.md: no "${from}" part`); return t.slice(a, b).trim(); };
  // Sports keeps its strictest rule in a part of its own, above the covered themes.
  const casual = t.includes("CASUAL-AUDIENCE RULE") ? [part("CASUAL-AUDIENCE RULE", "ALREADY WELL COVERED")] : [];
  return [...casual, part("\nAUDIENCE:", "OUTPUT FORMAT"), part("Rules for each entry:", "Output just").split("\n").filter((l) => !/No "id"|"category" is/.test(l)).join("\n")].join("\n\n");
}

function buildPrompt({ title, text, category, have, each }) {
  return ["You are drafting trivia questions for a multiple-choice trivia app.", `TOPIC: ${title}`,
    `COUNT: up to ${each} questions. Return fewer, or none, rather than pad with a weak, obscure or obvious one.`,
    have.length ? `ALREADY ASKED: these questions on or near this topic exist. Don't ask the same fact again in other words, in reverse, or as a more obscure version:\n${have.map((q) => `- ${q.question} (${q.answer})`).join("\n")}` : "",
    templateRules(category),
    `ALSO:
- The answer is never a year, a number, a percentage or an amount of money.
- No "which of these is NOT", no "according to the article", no plain definition or statement of the obvious.
- Say in the question what it is about: the player hasn't seen the article.
- If the article seems to contradict itself, or what you know, skip that fact.`,
    `SOURCE: write only from the article below. For each question copy into "evidence" one sentence, word for word, that proves the whole question, including any "first", "only" or "most".\n\nARTICLE\n${text}`,
  ].filter(Boolean).join("\n\n");
}

// What a script can tell for certain. Everything else is for the checks and the reader.
function problem(q, articleText) {
  if (!Array.isArray(q.options) || q.options.length !== 4 || new Set(q.options.map(flat)).size !== 4 || q.options.some((o) => !o.trim())) return "not 4 different options";
  if (!q.options.includes(q.answer)) return "answer not among the options";
  if (!q.question.trim().endsWith("?")) return "not a question";
  if (/^[\s$£€~]*[\d.,]+\s*(%|percent|thousand|million|billion|trillion|years?|hours?|[ap]\.?m\.?)?$/i.test(q.answer.trim())) return "bare figure";
  if (/according to the (article|text|passage)/i.test(q.question) || /\bNOT\b/.test(q.question)) return "about the article, or a NOT question";
  const e = flat(q.evidence);
  return e.length > 15 && flat(articleText).includes(e) ? null : "quote not in the article";
}

const shuffled = (q) => [...q.options].sort((a, b) => (sha(q.question + a) < sha(q.question + b) ? -1 : 1));
const progressFile = (out) => out.replace(/\.js$/, "") + ".progress.json";

function save(out, state, topics) {
  fs.writeFileSync(progressFile(out), JSON.stringify(state, null, 1) + "\n");
  const draft = topics.flatMap((t) => state[t.title]?.questions || []);
  fs.writeFileSync(out, `module.exports = ${JSON.stringify(draft, null, 1)};\n`);
  return draft.length;
}

// Everything it reaches for can be passed in, so the tests need no model or network.
async function draft({ topics, out, each, parallel = 1, bank, state, ask = askModel, fetchArticle = article, log = logEvent, pause = 2000 }) {
  const { model } = currentProvider(), todo = topics.filter((t) => !state[t.title]), usage = usageMeter(), started = Date.now();
  console.log(`Drafting with ${model}: ${todo.length} subject(s) to do, ${topics.length - todo.length} done before`);
  log("run_start", { tool: "draft-from-article", ...currentProvider(), todo: todo.length });
  const queue = [...todo];
  let done = 0, dropped = 0, stopped = false;
  // Once one subject fails, the others finish the page they are on and take no more.
  async function worker() { for (let t; !stopped && (t = queue.shift());) {
    const t0 = Date.now(), fan = FAN_PAGE.test(t.title);
    let have = fan ? [] : alreadyAsked(t.words, bank);
    // The rest of a long list would go unseen, and come back as repeats.
    if (have.length > MOST_SHOWN) console.log(`  ${t.title}: we have ${have.length} questions on it and only ${MOST_SHOWN} are shown; use a narrower subject or fewer words`);
    let page, results;
    try {
      page = await fetchArticle(t.title);
      if (fan) have = closest(page.text, bank.filter((q) => q.category === t.category), MOST_SHOWN);
      console.log(`  Asking ${model}: ${t.title}, ${have.length} question(s) of ours on it, ${done} of ${todo.length} subjects done so far...`);
      results = await ask(buildPrompt({ ...page, category: t.category, have: have.slice(0, MOST_SHOWN), each }), { schema: SCHEMA, effort: "medium", onUsage: usage.add });
    } catch (e) {
      console.error(`Stopped at "${t.title}", progress saved: ${e.message}`);
      if (!stopped) log("stop", { reason: e.message, kind: e.kind });
      stopped = true; process.exitCode = 1; return;
    }
    const questions = [], bad = {};
    for (const q of results) {
      const why = problem(q, page.text);
      if (why) { bad[why] = (bad[why] || 0) + 1; dropped++; continue; }
      questions.push({ category: t.category, difficulty: q.difficulty, question: q.question.trim(), options: shuffled(q), answer: q.answer,
        source: page.source || `https://en.wikipedia.org/wiki/${encodeURIComponent(page.title.replace(/ /g, "_"))}`, evidence: q.evidence });
    }
    state[t.title] = { model, date: new Date().toISOString().slice(0, 10), ours: have.length, dropped: bad, questions };
    const total = save(out, state, topics);
    done++;
    const why = Object.entries(bad).map(([k, n]) => `${n} ${k}`).join(", ");
    log("batch", { done, todo: todo.length, size: 1, secs: (Date.now() - t0) / 1000, tokens: usage.take(), model, totalFlagged: dropped, perMin: done / (Math.max(1, Date.now() - started) / 60000) });
    console.log(`  ${done}/${todo.length} | ${t.title}: ${questions.length} written${why ? `, dropped ${why}` : ""} | ${total} in the draft`);
    if (queue.length) await sleep(pause);
  } }
  await Promise.all(Array.from({ length: parallel }, worker));
  if (stopped) return;
  log("run_end", { done, flagged: dropped, left: 0, mins: +((Date.now() - started) / 60000).toFixed(1), tokens: usage.total });
  console.log(`Draft: ${out}\nNext: npm run check-draft -- ${out}, then vet-draft, then read every question.`);
}

async function run(flag) {
  const out = flag("out"), categories = templateCategories();
  if (!out?.endsWith(".js") || !flag("topics") || !flag("provider")) throw new Error("run needs --topics=<file> --out=<draft.js> --provider and --model");
  const topics = readTopics(fs.readFileSync(flag("topics"), "utf8"), categories), saved = progressFile(out);
  if (fs.existsSync(out) && !fs.existsSync(saved)) throw new Error(`${out} exists and isn't this script's: choose another name`);
  claim([saved]);
  warnSameModel(currentProvider());
  await draft({ topics, out, each: Number(flag("each") || 5), parallel: Number(flag("parallel") || 1), bank: onlyPublic(loadQuestions()), state: fs.existsSync(saved) ? JSON.parse(fs.readFileSync(saved, "utf8")) : {} });
}

async function suggest({ list, count }) {
  if (!fs.existsSync(VITAL_FILE)) {
    console.log("Fetching Wikipedia's lists of vital articles (once)...");
    const found = {};
    for (const l of VITAL_LISTS) {
      const page = await wiki({ action: "parse", page: `Wikipedia:Vital articles/Level/4/${l}`, prop: "links", redirects: 1 });
      if (!page.parse) { console.error(`  no list called "${l}"`); continue; }
      for (const x of page.parse.links) if (x.ns === 0 && x.exists !== false) found[x.title] ??= l;
      await sleep(3000);
    }
    fs.writeFileSync(VITAL_FILE, JSON.stringify(found));
  }
  const bank = loadQuestions().map((q) => plain([q.question, ...q.options].join(" | "))).join("\n");
  const low = Object.entries(JSON.parse(fs.readFileSync(VITAL_FILE, "utf8"))).filter(([, l]) => !list || l.toLowerCase().includes(list.toLowerCase()))
    .map(([title, l]) => ({ title, l, hits: (bank.match(new RegExp(mentions([title.replace(/ \(.*\)$/, "")]).source, "g")) || []).length })).filter((r) => r.hits <= 3);
  console.log(`${low.length} subjects with 0-3 mentions; a random ${Math.min(count, low.length)}:`);
  for (const r of low.map((r) => [Math.random(), r]).sort((a, b) => a[0] - b[0]).slice(0, count)) console.log(`${r[1].title} (${r[1].hits}) [${r[1].l.split("/")[0]}]`);
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const flag = (name) => rest.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
  if (command === "run") {
    if (flag("provider")) useProvider(flag("provider"), flag("model"));
    teeConsole();
    await run(flag);
  } else if (command === "suggest") await suggest({ list: flag("list"), count: Number(flag("count") || 40) });
  else throw new Error("usage: draft-from-article.js run|suggest (see the top of this file)");
}

module.exports = { templateCategories, readTopics, alreadyAsked, closest, fanText, templateRules, buildPrompt, problem, draft };

if (require.main === module) main().catch((e) => { console.error(e.message); process.exit(1); });
