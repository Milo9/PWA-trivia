// Open-book check: a free model answers each question from Wikipedia passages alone, never told our answer.
// Finds wrong facts that every model "remembers". Results, limits and how to read the flags: docs/auditing.md, "Wikipedia check".
//   node scripts/wiki-check.js find --provider=<p> --model=<m> [--limit=1000] [--ids-file=f]   # get the passages ready
//        [--ask=50] [--jobs=1] [--until=02:50]: questions a call, calls at once, and when to start no new block (local time, within a day)
//   node scripts/wiki-check.js run --provider=<p> --model=<m> [--limit=n] [--batch=10] [--jobs=2]   # read them; once for each model
//        [--skip=n]: leave the first n to other models running at the same time, so that they don't all read the same ones
//   node scripts/wiki-check.js status
//   node scripts/wiki-check.js leads [--readers=2]        # flags still to judge, once that many models have read the question
//   node scripts/wiki-check.js judge --provider=<p> --model=<m> [--limit=n] [--max-usd=3]   # a stronger model weighs the open flags; leads then shows REAL first
//   node scripts/wiki-check.js resolve <real|false> <id> ...    # before editing the question
// Every command carries on where it stopped. State is in ~/.offline-trivia/wiki-check/; only public questions are sent.
const fs = require("fs"), path = require("path"), os = require("os");
const S = require("./second-opinion.js"), { logEvent, teeConsole, claim, warnSameModel } = require("./run-log.js");

const DIR = path.join(os.homedir(), ".offline-trivia", "wiki-check"), BLOCKS = path.join(DIR, "blocks"), READS = path.join(DIR, "reads");
const BLOCK = 150, PASSAGE_CHARS = 600;
const flag = (n) => { const a = process.argv.find((x) => x.startsWith(`--${n}=`)); return a && a.slice(n.length + 3); };
const readJson = (f, none) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : none);
// Written whole first, so a stop can't leave half a file.
const writeJson = (f, x) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(`${f}.new`, JSON.stringify(x)); fs.renameSync(`${f}.new`, f); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hash = (q) => S.sha(JSON.stringify([q.question, [...q.options].sort(), q.answer])).slice(0, 12);
const fold = (s) => String(s).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
const flat = (s) => fold(s).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const none = (s) => !s || /^(none|no problem|n\/a|not shown)\b/i.test(s.trim());
const listOf = (props) => ({ type: "object", additionalProperties: false, required: ["results"], properties: { results: { type: "array", items: { type: "object", additionalProperties: false, required: Object.keys(props), properties: props } } } });
const str = { type: "string" }, int = { type: "integer" };

// ---- finding passages ----
// Wikipedia allows about ten requests a minute without an account, so ask for many pages at once and wait when told to.
async function wiki(params) {
  for (let i = 0; ; i++) {
    let wait = 5;
    try {
      const r = await fetch("https://en.wikipedia.org/w/api.php?" + new URLSearchParams({ action: "query", format: "json", formatversion: 2, ...params }), { headers: { "user-agent": "trivia-checking/1.0" } });
      if (r.ok) return await r.json();
      wait = Number(r.headers.get("retry-after")) || 10;
      if (i >= 6) throw new Error(`Wikipedia answered ${r.status}: try again later`);
    } catch (e) { if (i >= 6) throw e; }
    await sleep(1000 * wait + 500);
  }
}
async function fetchPages(titles) {
  const pages = {}, at = {};
  for (let i = 0; i < titles.length; i += 50) {
    const b = titles.slice(i, i + 50), to = Object.fromEntries(b.map((t) => [t, t]));
    for (let more = {}; more;) {
      const j = await wiki({ prop: "revisions", rvprop: "content", rvslots: "main", redirects: 1, titles: b.join("|"), ...more });
      for (const m of [...(j.query?.normalized || []), ...(j.query?.redirects || [])]) for (const t of b) if (to[t] === m.from) to[t] = m.to;
      for (const p of j.query?.pages || []) { const t = p.revisions?.[0]?.slots?.main?.content; if (t) pages[p.title] = t; }
      more = j.continue;
    }
    for (const t of b) if (pages[to[t]]) at[t] = to[t];
  }
  return { pages, at };
}
const plain = (t) => t.replace(/<!--[\s\S]*?-->/g, " ").replace(/<ref[^>]*\/>|<ref[\s\S]*?<\/ref>/g, " ").replace(/<(gallery|style|math)[\s\S]*?<\/\1>/g, " ")
  .replace(/\[\[(?:File|Image|Category):[^\]]*\]\]/gi, " ").replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, "$1").replace(/\[https?:\S+ ?([^\]]*)\]/g, "$1")
  .replace(/\{\{(?:cite|sfn|efn|short desc|use |refn|harv|r\||reflist|webarchive|main\||see also)[^{}]*\}\}/gi, " ")
  .replace(/\{\{(?:convert|cvt)\|([^|}]*)\|([^|}]*)[^}]*\}\}/gi, "$1 $2").replace(/\{\{(?:lang|transl|transliteration)\|[^|}]*\|([^|}]*)[^}]*\}\}/gi, "$1")
  .replace(/<[^>]+>/g, " ").replace(/'{2,}/g, "").replace(/\{\{|\}\}/g, " ").replace(/[ \t\u00a0]+/g, " ");
function passagesOf(title, text) {
  const out = []; let cur = "";
  const push = () => { if (cur.trim().length > 30) out.push({ title, text: cur.trim() }); cur = ""; };
  for (const s of plain(text).split(/\n+|(?<=[.!?]) (?=[A-Z"])/)) { if (cur.length + s.length > PASSAGE_CHARS) push(); cur += s.slice(0, 2 * PASSAGE_CHARS) + " "; }
  push();
  return out;
}
const STOP = new Set("the a an of to in on at is was are were be been and or for with by from as that this it its his her he she they their them who whom which what when where why how does do did has have had not after before into about during one two first these whose would could can name called known according most many".split(" "));
const words = (s) => fold(s).replace(/['’]s\b/g, "").split(/[^\p{L}\p{N}]+/u).filter((w) => w && !STOP.has(w)).map((w) => (w.length > 4 ? w.replace(/(ing|ed|es|s|ly)$/, "") : w));
// BM25 with word weights from all the pages; each question searches only its own pages.
function searcher(pages) {
  const by = {}, df = new Map(); let count = 0, total = 0;
  for (const [title, text] of Object.entries(pages)) for (const p of (by[title] = passagesOf(title, text))) {
    p.tf = new Map();
    for (const w of [...words(title), ...words(p.text)]) p.tf.set(w, (p.tf.get(w) || 0) + 1);
    p.len = [...p.tf.values()].reduce((a, b) => a + b, 0); count++; total += p.len;
    for (const w of p.tf.keys()) df.set(w, (df.get(w) || 0) + 1);
  }
  const weigh = (p, list) => list.reduce((a, w) => { const n = p.tf.get(w), d = df.get(w); return n ? a + Math.log(1 + (count - d + 0.5) / (d + 0.5)) * n * 2.2 / (n + 1.2 * (0.25 + 0.75 * p.len * count / total)) : a; }, 0);
  return (titles, text, k) => { const list = [...new Set(words(text))]; return titles.flatMap((t) => by[t] || []).map((p) => [weigh(p, list), p]).filter((x) => x[0] > 0).sort((a, b) => b[0] - a[0]).slice(0, k).map((x) => x[1]); };
}
// Passages for every option, not only ours, so that the choice of text doesn't give our answer away.
function pick(search, titles, q) {
  const got = new Set(search(titles, `${q.question} ${q.answer}`, 5));
  for (const o of q.options) if (o !== q.answer) for (const p of search(titles, `${q.question} ${o}`, 1)) got.add(p);
  for (const p of search(titles, q.question, 8)) if (got.size < 9) got.add(p);
  return [...got].map((p) => ({ title: p.title, text: p.text.replace(/\s+/g, " ") }));
}
// "02:50" is the next time the clock shows that; without a time, never.
function untilTime(hhmm, now) {
  if (!hhmm) return Infinity;
  const [h, m] = hhmm.split(":").map(Number), d = new Date(now); d.setHours(h, m, 0, 0);
  if (!(d.getTime() > 0)) throw new Error("--until=HH:MM");
  return d.getTime() > now ? d.getTime() : d.setDate(d.getDate() + 1);
}
const blockFiles = () => (fs.existsSync(BLOCKS) ? fs.readdirSync(BLOCKS).filter((f) => f.endsWith(".json")).sort() : []);
async function find() {
  claim([path.join(DIR, "blocks")]);
  S.useProvider(flag("provider"), flag("model")); warnSameModel(S.currentProvider());
  const ready = new Set(), files = blockFiles();
  for (const f of files) for (const q of readJson(path.join(BLOCKS, f))) ready.add(`${q.id} ${q.hash}`);
  const bank = new Map(S.onlyPublic(S.loadQuestions()).map((q) => [q.id, q]));
  const ids = flag("ids-file") ? fs.readFileSync(flag("ids-file"), "utf8").split(/\s+/).filter(Boolean) : [...bank.keys()];
  const waiting = ids.map((id) => bank.get(id)).filter((q) => q && !ready.has(`${q.id} ${hash(q)}`)), todo = waiting.slice(0, +(flag("limit") || 1000));
  let next = files.length ? parseInt(files[files.length - 1], 10) + 1 : 1, done = 0;
  const start = Date.now(), { name, model } = S.currentProvider();
  const ask = +(flag("ask") || 50), stopAt = untilTime(flag("until"), start), meter = S.usageMeter();
  if (todo.length) logEvent("run_start", { tool: "wiki-find", name, model, todo: todo.length, ...(stopAt < Infinity ? { until: new Date(stopAt).toISOString() } : {}) });
  for (let i = 0; i < todo.length && Date.now() < stopAt; i += BLOCK) {
    const qs = todo.slice(i, i + BLOCK), titles = new Map(), t0 = Date.now();
    const chunks = []; let failed = 0;
    for (let k = 0; k < qs.length; k += ask) chunks.push(qs.slice(k, k + ask));
    const work = async () => { for (let b; (b = chunks.shift());) {
      let got;
      // A slow or busy call is asked again; three in one block, or no allowance left, end the run.
      try { got = await S.askModel(`For each trivia question, name the 4 English Wikipedia articles most likely to state the fact asked about. Exact article titles, most specific first. Don't judge whether the question is right. Return one result per question, with its number as "n".\n\n${b.map((q, n) => `${n + 1}. ${q.question} [${q.options.join(" / ")}]`).join("\n")}`,
        { schema: listOf({ n: int, titles: { type: "array", items: str } }), effort: "low", onUsage: meter.add }); }
      catch (e) { if (e.kind === "quota" || ++failed >= 3) throw e; console.log(`asking again: ${e.message.slice(0, 120)}`); chunks.push(b); continue; }
      for (const x of got) if (b[x.n - 1]) titles.set(b[x.n - 1].id, x.titles.slice(0, 4).map((t) => t.replace(/[|[\]{}#<>]/g, " ").trim()).filter(Boolean));
      console.log(`articles chosen for ${titles.size} of these ${qs.length}`);
    } };
    await Promise.all(Array.from({ length: +(flag("jobs") || 1) }, work));
    console.log("getting the pages from Wikipedia");
    const { pages, at } = await fetchPages([...new Set([...titles.values()].flat())]), search = searcher(pages);
    writeJson(path.join(BLOCKS, `${String(next++).padStart(4, "0")}.json`), qs.map((q) => {
      const own = [...new Set((titles.get(q.id) || []).map((t) => at[t]).filter(Boolean))];
      return { id: q.id, hash: hash(q), question: q.question, options: q.options, answer: q.answer, passages: pick(search, own, q) };
    }));
    done += qs.length; console.log(`${done}/${todo.length} ready, ${Object.keys(pages).length} pages in this block`);
    logEvent("batch", { done, todo: todo.length, size: qs.length, secs: (Date.now() - t0) / 1000, tokens: meter.take(), model, totalFlagged: 0, perMin: done / (Math.max(1, Date.now() - start) / 60000) });
  }
  if (todo.length) logEvent("run_end", { done, flagged: 0, left: waiting.length - done, mins: +((Date.now() - start) / 60000).toFixed(1) });
  console.log(`${waiting.length - done} questions still without passages`);
}

// ---- reading ----
const READ = listOf({ n: int, quote: str, answer: str, option: str, also: str, problem: str });
const prompt = (b) => `Check trivia questions against EXCERPTS from Wikipedia. Use each question's own excerpts only, never your memory, and don't guess or work by elimination: some questions are wrong. For each question, in this order:
1. "quote": copy word for word the sentence or phrase that answers it. Empty if no excerpt does.
2. "answer": the answer the quote gives, in a few words; "not shown" if the excerpts don't give it.
3. "option": the listed option that matches that answer, copied exactly; "none" if no option matches or nothing is shown.
4. "also": another listed option that the excerpts show is a correct answer too, as the question is worded; otherwise "none". A lesser or partly related option doesn't count.
5. "problem": a detail that the question states as fact but an excerpt contradicts (another person, date, place, number, or a claim that is false or disputed), with the excerpt's version. Missing information is not a problem. Otherwise "none".
Return one result for every question, with its number as "n".

${b.map((q, i) => `QUESTION ${i + 1}: ${q.question}\nOPTIONS: ${[...q.options].sort((x, y) => (S.sha(q.id + x) < S.sha(q.id + y) ? -1 : 1)).join(" | ")}\nEXCERPTS:\n${q.passages.map((x) => `[${x.title}] ${x.text}`).join("\n")}`).join("\n\n")}`;
// An answer that matches ours but whose quote was shortened is fine: all 53 of those in the trial were.
function verdictOf(q, x) {
  const like = (s) => q.options.find((o) => flat(o) === flat(s || "")), option = like(x.option), also = like(x.also);
  if (option && option !== q.answer) return "contradicted";
  if (!option) return none(x.problem) ? (none(x.answer) ? "not found" : "other answer") : "detail differs";
  return also && also !== option ? "also right" : none(x.problem) ? "supported" : "detail differs";
}
const readsFile = (model) => path.join(READS, `${model.replace(/[^\w.-]+/g, "-")}.json`);
async function run() {
  S.useProvider(flag("provider"), flag("model"));
  const { name, model } = S.currentProvider(), file = readsFile(model);
  claim([file]); warnSameModel({ name, model });
  const st = readJson(file, {}), size = +(flag("batch") || 10), bank = new Map(S.onlyPublic(S.loadQuestions()).map((q) => [q.id, q]));
  let todo = blockFiles().flatMap((f) => readJson(path.join(BLOCKS, f))).filter((q) => st[q.id]?.hash !== q.hash && bank.has(q.id) && hash(bank.get(q.id)) === q.hash);
  // Two other models are enough for a question.
  const others = allReads().filter(([m]) => `${m}.json` !== path.basename(file));
  todo = todo.filter((q) => others.filter(([, r]) => r[q.id]?.hash === q.hash).length < 2);
  // A question without any passage has nothing to read; it counts as not found.
  for (const q of todo.filter((x) => !x.passages.length)) st[q.id] = { hash: q.hash, verdict: "not found" };
  todo = todo.filter((q) => q.passages.length).slice(+(flag("skip") || 0)).slice(0, +(flag("limit") || Infinity));
  const batches = [], start = Date.now(), total = todo.length;
  for (let i = 0; i < total; i += size) batches.push(todo.slice(i, i + size));
  let done = 0, flagged = 0, failed = 0, stop = "";
  const meter = S.usageMeter();
  logEvent("run_start", { tool: "wiki-check", ...S.currentProvider(), todo: total });
  const work = async () => {
    for (let b; !stop && (b = batches.shift());) {
      const t0 = Date.now();
      try {
        const by = new Map((await S.askModel(prompt(b), { schema: READ, effort: "low", onUsage: meter.add })).map((x) => [x.n, x]));
        if (b.some((q, i) => !by.has(i + 1))) throw Object.assign(new Error("an answer is missing"), { kind: "bad_answer" });
        b.forEach((q, i) => {
          const x = by.get(i + 1), verdict = verdictOf(q, x);
          st[q.id] = { hash: q.hash, verdict, ...(verdict === "supported" ? {} : { found: x.answer.slice(0, 200), also: none(x.also) ? "" : x.also, problem: none(x.problem) ? "" : x.problem.slice(0, 300), quote: x.quote.slice(0, 400) }) };
          if (verdict !== "supported" && verdict !== "not found") flagged++;
        });
        writeJson(file, st); done += b.length; failed = 0;
        logEvent("batch", { done, todo: total, size: b.length, secs: (Date.now() - t0) / 1000, tokens: meter.take(), model, totalFlagged: flagged, perMin: done / (Math.max(1, Date.now() - start) / 60000) });
        console.log(`${done}/${total}, ${flagged} flagged`);
      } catch (e) {
        console.log(`batch failed: ${e.message.slice(0, 160)}`);
        if (S.tooBig(e) && b.length > 4) { const m = b.length >> 1; batches.push(b.slice(0, m), b.slice(m)); }
        else if (++failed >= 4 || e.kind === "quota") { stop = e.message.slice(0, 600); logEvent("stop", { reason: stop, kind: e.kind }); }
        else { batches.push(b); await sleep(20000); }
      }
    }
  };
  await Promise.all(Array.from({ length: +(flag("jobs") || 2) }, work));
  writeJson(file, st);
  if (!stop) logEvent("run_end", { done, flagged, left: total - done, mins: +((Date.now() - start) / 60000).toFixed(1) });
  console.log(`${done} of ${total} read, ${flagged} flagged${stop ? ". STOPPED early: run the same command again later" : ""}`);
}

// ---- results ----
const RESOLVED = path.join(DIR, "resolved.json");
const allReads = () => (fs.existsSync(READS) ? fs.readdirSync(READS).filter((f) => f.endsWith(".json")).map((f) => [f.slice(0, -5), readJson(path.join(READS, f))]) : []);
// Haiku fills in "problem" to say that nothing is wrong or that the excerpts are silent. Only a plain case is
// dropped: anything that also gives the excerpts' own version ("but", "say", a number) stays a flag.
function emptyProblem(p) {
  const t = String(p || "").trim();
  if (/\b(no contradiction|not a contradiction|consistent)\b(?![^.]*\bnot\b)/i.test(t) && !/\b(inconsistent|not consistent|but|however|only)\b/i.test(t)) return true;
  return /^(the )?(excerpts?|text|passages?) (do|does)(n't| not) (say|state|show|name|mention|describe|give|specify|explain|confirm|identify)\b/i.test(t)
    && !/\b(but|however|instead|rather|while|whereas|only|they (say|state|give|show)|(excerpts?|it) (says|states|gives|shows))\b|\d/i.test(t);
}
const isFlag = (x) => x.verdict !== "supported" && x.verdict !== "not found" && !(x.verdict === "detail differs" && emptyProblem(x.problem));
// Set aside, such a reading counts as "not found" when it gave no answer.
const sawNothing = (x) => x.verdict === "not found" || (x.verdict === "detail differs" && !isFlag(x) && none(x.found));
// A flag from any reader counts; "not found" only when nobody found it.
function openLeads(reads, bank, resolved, readers) {
  const out = [];
  for (const q of bank) {
    const h = hash(q), seen = reads.map(([m, st]) => [m, st[q.id]]).filter(([, x]) => x?.hash === h);
    if (seen.length < readers || resolved[q.id]?.hash === h) continue;
    const flags = seen.filter(([, x]) => isFlag(x));
    if (flags.length) out.push({ q, kind: flags.length > 1 ? "flagged by more than one" : "flagged by one", flags });
    else if (seen.every(([, x]) => sawNothing(x))) out.push({ q, kind: "not found", flags: [] });
  }
  return out;
}
// ---- a stronger model weighs the flags ----
const JUDGED = path.join(DIR, "judged.json");
const JUDGE = listOf({ n: int, why: str, real: { type: "boolean" } });
const judgePrompt = (b) => `Weaker models checked trivia questions against Wikipedia EXCERPTS and raised the flags below. Many flags are false alarms. For each question, decide whether it needs changing.
"real" is true when the stored answer is wrong, when another listed option is also right as the question is worded, or when the question states something as fact that the excerpts show to be false or seriously disputed.
"real" is false when the excerpts are merely silent, when it is the same thing in other words or rounded, or when the flag misreads the question or the excerpts.
First "why": one short sentence with the excerpt's version. Return one result for every question, with its number as "n".

${b.map(({ q, flags, passages }, i) => `QUESTION ${i + 1}: ${q.question}\nSTORED ANSWER: ${q.answer}\nOTHER OPTIONS: ${q.options.filter((o) => o !== q.answer).join(" | ")}\n${flags.map(([, x]) => `FLAG: [${x.verdict}] answer "${x.found}"${x.also ? `; also right: ${x.also}` : ""}${x.problem ? `; ${x.problem}` : ""}`).join("\n")}\nEXCERPTS:\n${passages.map((x) => `[${x.title}] ${x.text}`).join("\n")}`).join("\n\n")}`;
async function judge() {
  S.useProvider(flag("provider"), flag("model")); claim([JUDGED]); warnSameModel(S.currentProvider());
  const judged = readJson(JUDGED, {}), passages = new Map(), cap = +(flag("max-usd") || 3);
  for (const f of blockFiles()) for (const q of readJson(path.join(BLOCKS, f))) passages.set(`${q.id} ${q.hash}`, q.passages);
  const todo = openLeads(allReads(), S.onlyPublic(S.loadQuestions()), readJson(RESOLVED, {}), +(flag("readers") || 2))
    .filter(({ q, flags }) => flags.length && judged[q.id]?.hash !== hash(q)).map((l) => ({ ...l, passages: passages.get(`${l.q.id} ${hash(l.q)}`) || [] })).slice(0, +(flag("limit") || Infinity));
  const size = +(flag("batch") || 10), meter = S.usageMeter(); let real = 0, done = 0;
  logEvent("judge_start", { ...S.currentProvider(), check: "wiki", todo: todo.length });
  for (let i = 0; i < todo.length && (meter.total.usd || 0) < cap; i += size) {
    const b = todo.slice(i, i + size), by = new Map((await S.askModel(judgePrompt(b), { schema: JUDGE, effort: "low", onUsage: meter.add })).map((x) => [x.n, x]));
    b.forEach(({ q }, k) => { const x = by.get(k + 1); if (!x) return; judged[q.id] = { hash: hash(q), real: x.real, why: x.why.slice(0, 300), model: S.currentProvider().model }; done++; if (x.real) real++; });
    writeJson(JUDGED, judged);
    console.log(`${done}/${todo.length} judged, ${real} real, $${(meter.total.usd || 0).toFixed(3)}`);
  }
  logEvent("judge_end", { ...S.currentProvider(), check: "wiki", judged: done, real, doubted: done - real, usd: meter.total.usd || 0 });
  if (done < todo.length) console.log(`${todo.length - done} left: ${(meter.total.usd || 0) >= cap ? `stopped at $${cap}` : "an answer was missing"}; run it again`);
}
function leads() {
  const judged = readJson(JUDGED, {}), verdict = (q) => (judged[q.id]?.hash === hash(q) ? judged[q.id] : null), rank = ({ q }) => { const v = verdict(q); return !v ? 1 : v.real ? 0 : 2; };
  const found = openLeads(allReads(), S.loadQuestions(), readJson(RESOLVED, {}), +(flag("readers") || 2)).sort((a, b) => rank(a) - rank(b));
  for (const kind of ["flagged by more than one", "flagged by one", "not found"]) {
    const l = found.filter((x) => x.kind === kind);
    if (l.length) console.log(`\n== ${kind}: ${l.length}`);
    for (const { q, flags } of l) console.log(`${verdict(q) ? (verdict(q).real ? "REAL " : "doubt ") : ""}${q.id} ${q.question} => ${q.answer} | ${q.options.filter((o) => o !== q.answer).join(" / ")}${flags.map(([m, x]) => `\n   ${m} [${x.verdict}] ${x.found}${x.also ? ` | ALSO ${x.also}` : ""}${x.problem ? ` | PROBLEM ${x.problem}` : ""} | "${x.quote.slice(0, 260)}"`).join("")}${verdict(q) ? `\n   judge: ${verdict(q).why}` : ""}`);
  }
  console.log(`\n${found.length} to judge`);
}
function resolve(verdict, ids) {
  if (!["real", "false"].includes(verdict) || !ids.length) throw new Error("resolve <real|false> <id> ...");
  const bank = new Map(S.loadQuestions().map((q) => [q.id, q])), resolved = readJson(RESOLVED, {}), gone = ids.filter((id) => !bank.has(id));
  if (gone.length) throw new Error(`not in the bank, nothing saved: ${gone.join(" ")}`);
  for (const id of ids) resolved[id] = { hash: hash(bank.get(id)), verdict, date: S.today() };
  writeJson(RESOLVED, resolved); console.log(`${ids.length} marked ${verdict}`);
}
// The whole check for the dashboard: ready = has passages, read = two models have read it as it stands today.
// Finished block files never change, so each is parsed once.
const seenBlocks = new Map();
function progress(questions) {
  const bank = new Map(questions.map((q) => [q.id, { q, h: hash(q) }])), idsFile = path.join(DIR, "ids.txt");
  if (!fs.existsSync(idsFile)) return null;
  for (const f of blockFiles()) if (!seenBlocks.has(f)) seenBlocks.set(f, readJson(path.join(BLOCKS, f)).map((q) => [q.id, q.hash]));
  const ids = [...new Set(fs.readFileSync(idsFile, "utf8").split(/\s+/))].filter((id) => bank.has(id)), current = (r, id) => r?.[id]?.hash === bank.get(id).h;
  const ready = new Set(); for (const list of seenBlocks.values()) for (const [id, h] of list) if (bank.get(id)?.h === h) ready.add(id);
  const reads = allReads(), resolved = readJson(RESOLVED, {}), settled = Object.values(resolved);
  return { of: ids.length, ready: ids.filter((id) => ready.has(id)).length, read: ids.filter((id) => reads.filter(([, r]) => current(r, id)).length >= 2).length,
    open: openLeads(reads, ids.map((id) => bank.get(id).q), resolved, 2).length, settled: settled.length, real: settled.filter((x) => x.verdict === "real").length };
}
// What the check still needs: questions without passages, and for each model those it may still read
// (as `run` picks them: not read by it, and by fewer than two others).
function waiting(questions, models) {
  const p = progress(questions); if (!p) return null;
  const bank = new Map(questions.map((q) => [q.id, hash(q)])), reads = allReads(), ready = new Map();
  for (const list of seenBlocks.values()) for (const [id, h] of list) if (bank.get(id) === h) ready.set(id, h);
  const left = (model) => { const own = path.basename(readsFile(model), ".json");
    return [...ready].filter(([id, h]) => { const by = reads.filter(([, r]) => r[id]?.hash === h).map(([m]) => m); return !by.includes(own) && by.length < 2; }).length; };
  return { find: p.of - p.ready, read: Object.fromEntries(models.map((m) => [m, left(m)])) };
}
// What progress() depends on: changes when a block, a reading or a verdict is saved.
const progressStamp = () => [RESOLVED, ...allReadFiles()].map((f) => (fs.existsSync(f) ? fs.statSync(f).mtimeMs : 0)).join() + blockFiles().length;
const allReadFiles = () => (fs.existsSync(READS) ? fs.readdirSync(READS).filter((f) => f.endsWith(".json")).map((f) => path.join(READS, f)) : []);
function status() {
  const ready = blockFiles().reduce((n, f) => n + readJson(path.join(BLOCKS, f)).length, 0), r = Object.values(readJson(RESOLVED, {}));
  console.log(`${ready} questions have passages`);
  for (const [m, st] of allReads()) { const n = {}; for (const x of Object.values(st)) n[x.verdict] = (n[x.verdict] || 0) + 1; console.log(`${m}: ${Object.keys(st).length} read`, n); }
  console.log(`judged: ${r.filter((x) => x.verdict === "real").length} real, ${r.filter((x) => x.verdict === "false").length} false`);
}

module.exports = { emptyProblem, passagesOf, searcher, pick, verdictOf, openLeads, hash, untilTime, progress, progressStamp, waiting };
if (require.main === module) (async () => {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === "status") return status();
  if (cmd === "leads") return leads();
  if (cmd === "resolve") return resolve(rest[0], rest.slice(1));
  if (!["find", "run", "judge"].includes(cmd)) { console.log("find, run, judge, status, leads or resolve: see the top of scripts/wiki-check.js"); process.exitCode = 1; return; }
  teeConsole();
  return { find, run, judge }[cmd]();
})().catch((e) => { console.error(e.message); logEvent("stop", { reason: e.message.slice(0, 600), kind: e.kind }); process.exitCode = 1; });
