// Looks for the sentence on a show's fan wiki that backs up each Friends / Big Bang question, to find
// scenes that never happened. How well each model does, and why it works this way: docs/auditing.md.
//   node scripts/fan-wiki.js fetch                    # download both wikis and the Wikipedia pages (~26 MB)
//   node scripts/fan-wiki.js run --provider=<p> --model=<m> [--ids-file=f] [--limit=n] [--batch=24]
//                                [--jobs=1] [--passages=8] [--tpm=n] [--out=f] [--bank=f,f] [--quiet]
//   node scripts/fan-wiki.js compare --provider=<p> --model=<m> [--out=f]   # is what was found our answer?
//   node scripts/fan-wiki.js list [--out=f]           # what to read by hand
// Passages are found on this PC; only public question text and wiki text go to a model. A question is
// read again only when its text changed. Two runs at once need their own --out (one file, one writer).
const fs = require("fs"), path = require("path"), os = require("os");
const S = require("./second-opinion.js"), { logEvent, teeConsole } = require("./run-log.js");

const DIR = path.join(os.homedir(), ".offline-trivia", "fan-wiki");
const CATS = { friends: ["friends", "wikipedia"], "big-bang-theory": ["bigbangtheory", "wikipedia"] };
const WIKIPEDIA = ["Friends", "List of Friends characters", "I'll Be There for You (The Rembrandts song)", "Friends: The Reunion", "Joey (TV series)",
  "The Last One (Friends)", "Jennifer Aniston", "Courteney Cox", "Lisa Kudrow", "Matt LeBlanc", "Matthew Perry", "David Schwimmer", "James Michael Tyler",
  "Maggie Wheeler", "Marta Kauffman", "David Crane (producer)", "Rachel Green", "Monica Geller", "Phoebe Buffay", "Joey Tribbiani", "Chandler Bing",
  "Ross Geller", "Hank Azaria", "Paul Rudd", "Tom Selleck", "Christina Applegate", "Reese Witherspoon", "Bruce Willis",
  "List of most-watched television broadcasts in the United States", "The Big Bang Theory", "List of The Big Bang Theory and Young Sheldon characters",
  "Young Sheldon", "Georgie & Mandy's First Marriage", "Stuart Fails to Save the Universe", "The Big Bang Theory theme song", "Jim Parsons",
  "Johnny Galecki", "Kaley Cuoco", "Simon Helberg", "Kunal Nayyar", "Mayim Bialik", "Melissa Rauch", "Kevin Sussman", "Chuck Lorre", "Bill Prady",
  "David Saltzberg", "Sheldon Cooper", "Leonard Hofstadter", "Penny (The Big Bang Theory)", "Howard Wolowitz", "Raj Koothrappali", "Amy Farrah Fowler",
  "Bernadette Rostenkowski-Wolowitz", "Wil Wheaton", "Iain Armitage", "Annie Potts", "Sara Gilbert", "Laurie Metcalf", "Christine Baranski", "Bob Newhart"];
const PASSAGE_CHARS = 600;

const flag = (n) => { const a = process.argv.find((x) => x.startsWith(`--${n}=`)); return a && a.slice(n.length + 3); };
const has = (n) => process.argv.includes(`--${n}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readJson = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
const OUT = flag("out") || path.join(DIR, "support.json");
const load = () => (fs.existsSync(OUT) ? readJson(OUT) : {});
const save = (st) => fs.writeFileSync(OUT, JSON.stringify(st, null, 1));

// ---- download ----
async function api(host, params) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(`https://${host}?${new URLSearchParams({ action: "query", prop: "revisions", rvprop: "content", rvslots: "main", format: "json", formatversion: 2, ...params })}`, { headers: { "user-agent": "trivia-checking/1.0" } });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return await r.json();
    } catch (e) { if (i >= 4) throw e; await sleep(5000 * (i + 1)); }
  }
}
const addPages = (into, j) => { for (const p of j.query?.pages || []) { const t = p.revisions?.[0]?.slots?.main?.content; if (t) into[p.title] = t; } };
async function fetchAll() {
  fs.mkdirSync(DIR, { recursive: true });
  const store = (name, pages) => { fs.writeFileSync(path.join(DIR, `${name}.json`), JSON.stringify(pages)); console.log(`${name}: ${Object.keys(pages).length} pages`); };
  for (const site of ["friends", "bigbangtheory"]) {
    const pages = {};
    for (let cont = {}; cont; await sleep(300)) {
      const j = await api(`${site}.fandom.com/api.php`, { generator: "allpages", gapnamespace: 0, gapfilterredir: "nonredirects", gaplimit: 50, ...cont });
      addPages(pages, j); cont = j.continue;
    }
    store(site, pages);
  }
  const pages = {};
  for (let i = 0; i < WIKIPEDIA.length; i += 20) addPages(pages, await api("en.wikipedia.org/w/api.php", { titles: WIKIPEDIA.slice(i, i + 20).join("|"), redirects: 1 }));
  store("wikipedia", pages);
}

// ---- passage search (BM25 over about 600-character passages) ----
const plain = (t) => t.replace(/<!--[\s\S]*?-->/g, " ").replace(/<ref[^>]*\/>|<ref[\s\S]*?<\/ref>/g, " ").replace(/<(gallery|table|style)[\s\S]*?<\/\1>/g, " ")
  .replace(/\[\[(?:File|Image|Category):[^\]]*\]\]/gi, " ").replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, "$1").replace(/\[https?:\S+ ?([^\]]*)\]/g, "$1")
  .replace(/<[^>]+>/g, " ").replace(/'{2,}/g, "").replace(/\{\{|\}\}/g, " ").replace(/[ \t\u00a0]+/g, " ");
const STOP = new Set("the a an of to in on at is was are were be been and or for with by from as that this it its his her he she they their them who whom which what when where why how does do did has have had not after before into about during one two first season episode show friends big bang theory name according".split(" "));
const words = (s) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/['’]s\b/g, "").split(/[^a-z0-9]+/)
  .filter((w) => w && !STOP.has(w)).map((w) => (w.length > 4 ? w.replace(/(ing|ed|es|s|ly)$/, "") : w));
function buildIndex(files) {
  const P = [], post = new Map();
  for (const f of files) for (const [title, t] of Object.entries(readJson(path.join(DIR, `${f}.json`)))) {
    let cur = "";
    const push = () => { if (cur.trim().length > 30) P.push({ title, text: cur.trim() }); cur = ""; };
    for (const s of plain(t).split(/\n+|(?<=[.!?]) (?=[A-Z"])/)) { if (cur.length + s.length > PASSAGE_CHARS) push(); cur += s.slice(0, 1500) + " "; }
    push();
  }
  P.forEach((p, i) => {
    const w = [...words(p.title), ...words(p.text)], tf = new Map();
    for (const x of w) tf.set(x, (tf.get(x) || 0) + 1);
    p.len = w.length;
    for (const [x, n] of tf) { if (!post.has(x)) post.set(x, []); post.get(x).push([i, n]); }
  });
  const avg = P.reduce((a, p) => a + p.len, 0) / P.length;
  return (question, answer, k) => {
    const score = new Map();
    const add = (list, weight) => {
      for (const w of new Set(list)) {
        const l = post.get(w); if (!l) continue;
        const idf = Math.log(1 + (P.length - l.length + 0.5) / (l.length + 0.5));
        for (const [i, n] of l) score.set(i, (score.get(i) || 0) + weight * idf * n * 2.2 / (n + 1.2 * (0.25 + 0.75 * P[i].len / avg)));
      }
    };
    add(words(question), 1); add(words(answer), 1.3);
    const seen = new Set(), found = [];
    for (const [i] of [...score].sort((x, y) => y[1] - x[1])) {
      const key = P[i].text.slice(0, 80);
      if (seen.has(key)) continue;
      seen.add(key); found.push(P[i]);
      if (found.length >= k) break;
    }
    return found;
  };
}

// ---- asking ----
const str = { type: "string" };
const listOf = (props) => ({ type: "object", additionalProperties: false, required: ["results"], properties: { results: { type: "array", items: { type: "object", additionalProperties: false, required: Object.keys(props), properties: props } } } });
const READ = listOf({ n: { type: "integer" }, quote: str, answer: str, problem: str });
const SAME = listOf({ n: { type: "integer" }, found: str, verdict: { type: "string", enum: ["same", "different", "not_shown"] } });
const flat = (s) => s.toLowerCase().normalize("NFD").replace(/[^a-z0-9]+/g, " ").trim();
// The model never sees our answer here: shown it, a model finds "support" for scenes that never happened.
const readPrompt = (b) => `Answer each QUESTION about a TV show from its own EXCERPTS only, taken from fan wikis. Never answer from memory, and don't guess: some questions are about things that never happened. For each question, in this order:
1. "quote": copy word for word the sentence or phrase that answers it. Leave it empty if no excerpt does.
2. "answer": the answer that the quote gives, in a few words; "not shown" if the excerpts don't give it.
3. "problem": a detail that the question states as a fact but an excerpt gives differently (another person, object, place, relation or outcome). Otherwise "none".
Return one result for every question, with its number as "n".

${b.map((q, i) => `QUESTION ${i + 1}: ${q.question}\nEXCERPTS:\n${q.passages.map((x) => `[${x.title}] ${x.text.replace(/\s+/g, " ")}`).join("\n")}`).join("\n\n")}`;
const comparePrompt = (b) => `For each numbered QUESTION compare the STORED answer with what was FOUND on a fan wiki. "found": repeat the found answer in a few words. "verdict": "same" if both name the same thing, even in other words or with more detail; "different" if they can't both be right; "not_shown" if nothing was found. Judge only these texts, not your memory.

${b.map(([, x], k) => `${k + 1}. QUESTION: ${x.question}\nSTORED: ${x.answer}\nFOUND: ${x.found} ("${x.quote}")`).join("\n\n")}`;

// The free-agent runner spaces calls, not tokens, and Gemma and Groq are held to input tokens a minute.
const spent = [];
async function pace(tokens, tpm) {
  while (tpm) {
    while (spent.length && Date.now() - spent[0][0] > 61000) spent.shift();
    if (!spent.length || spent.reduce((a, x) => a + x[1], 0) + tokens <= tpm) break;
    await sleep(1000);
  }
  spent.push([Date.now(), tokens]);
}

async function run() {
  const hash = (q) => S.sha(JSON.stringify([q.question, q.answer])).slice(0, 12), st = load();
  const batchSize = +(flag("batch") || 24), jobs = +(flag("jobs") || 1), passages = +(flag("passages") || 8), tpm = +(flag("tpm") || 0);
  let qs = flag("bank") ? flag("bank").split(",").flatMap(readJson) : S.onlyPublic(S.loadQuestions());
  for (const q of qs) q.category = q.category || q.id.replace(/-\d+$/, "");
  qs = qs.filter((q) => CATS[q.category]);
  if (flag("ids-file")) { const want = new Set(fs.readFileSync(flag("ids-file"), "utf8").split(/\s+/).filter(Boolean)); qs = qs.filter((q) => want.has(q.id)); }
  let todo = qs.filter((q) => st[q.id]?.hash !== hash(q));
  if (flag("limit")) todo = todo.slice(0, +flag("limit"));
  const index = {}, withAnswer = Math.ceil(passages * 0.6);
  for (const c of new Set(todo.map((q) => q.category))) index[c] = buildIndex(CATS[c]);
  for (const q of todo) {
    const a = index[q.category](q.question, q.answer, withAnswer);
    q.passages = [...a, ...index[q.category](q.question, "", passages).filter((p) => !a.includes(p)).slice(0, passages - withAnswer)];
  }
  const { name: prov, model } = S.currentProvider(), log = (t, o) => { if (!has("quiet")) logEvent(t, o); };
  const batches = [], start = Date.now(), total = todo.length;
  for (let i = 0; i < total; i += batchSize) batches.push(todo.slice(i, i + batchSize));
  let done = 0, missing = 0, failed = 0, stop = false;
  log("run_start", { tool: "fan-wiki", provider: prov, model, todo: total });
  const work = async () => {
    for (let b; !stop && (b = batches.shift());) {
      const t0 = Date.now(), prompt = readPrompt(b);
      try {
        await pace(Math.ceil(prompt.length / 3.6) + 300, tpm);
        const by = new Map((await S.askModel(prompt, { schema: READ, effort: "low" })).map((x) => [x.n, x]));
        if (b.some((q, i) => !by.has(i + 1))) throw Object.assign(new Error("an answer is missing"), { kind: "bad_answer" });
        b.forEach((q, i) => {
          const x = by.get(i + 1), text = flat(q.passages.map((p) => `${p.title} ${p.text}`).join(" "));
          const shown = !/^(not shown|)$/i.test(x.answer.trim()), none = !x.problem || /^(none|no problem|n\/a)\b/i.test(x.problem.trim());
          st[q.id] = { hash: hash(q), verdict: !shown ? "not_found" : flat(x.answer) === flat(q.answer) ? "supported" : "compare", quoted: !!x.quote && text.includes(flat(x.quote)),
            question: q.question, answer: q.answer, found: x.answer.slice(0, 200), quote: x.quote.slice(0, 400), problem: none ? "" : x.problem.slice(0, 300), model, pages: q.passages.map((p) => p.title) };
          if (!shown) missing++;
        });
        save(st); done += b.length; failed = 0;
        log("batch", { done, todo: total, size: b.length, secs: (Date.now() - t0) / 1000, model, totalFlagged: missing, perMin: done / (Math.max(1, Date.now() - start) / 60000) });
        if (!has("quiet")) console.log(`${done}/${total}, ${missing} without support`);
      } catch (e) {
        console.log(`batch failed: ${e.message.slice(0, 160)}`);
        if (S.tooBig(e) && b.length > 1) { const m = b.length >> 1; batches.push(b.slice(0, m), b.slice(m)); }
        else if (++failed >= 3 || e.kind === "quota") { stop = true; log("stop", { reason: e.message.slice(0, 200), kind: e.kind }); }
        else batches.push(b);
      }
    }
  };
  await Promise.all(Array.from({ length: jobs }, work));
  if (!stop) log("run_end", { done, flagged: missing, left: total - done, mins: +((Date.now() - start) / 60000).toFixed(1) });
  console.log(`${done} of ${total} read, ${missing} without support${stop ? ". STOPPED early: run the same command again later" : ". Next: compare"}`);
}

async function compare() {
  const st = load(), open = Object.entries(st).filter(([, x]) => x.verdict === "compare");
  for (let i = 0; i < open.length; i += 40) {
    const b = open.slice(i, i + 40), by = new Map((await S.askModel(comparePrompt(b), { schema: SAME, effort: "low" })).map((x) => [x.n, x.verdict]));
    b.forEach(([, x], k) => { const v = by.get(k + 1); if (v) x.verdict = v === "same" ? "supported" : v === "different" ? "contradicted" : "not_found"; });
    save(st);
  }
}

// Leaves out questions that were cut or changed since they were read.
function list() {
  const bank = new Map(S.loadQuestions().map((q) => [q.id, q])), kinds = { contradicted: [], not_found: [], "a detail differs": [], "no real quote": [], compare: [] };
  let fine = 0;
  for (const [id, x] of Object.entries(load())) {
    const q = bank.get(id);
    if (!q || q.question !== x.question || q.answer !== x.answer) continue;
    const kind = x.verdict !== "supported" ? x.verdict : x.problem ? "a detail differs" : !x.quoted ? "no real quote" : null;
    if (!kind) { fine++; continue; }
    kinds[kind].push(`${id} ${q.question} => ${q.answer} | ${q.options.filter((o) => o !== q.answer).join(" / ")}\n   found: ${x.found} ("${x.quote.slice(0, 220)}")${x.problem ? `\n   problem: ${x.problem}` : ""}`);
  }
  for (const [k, l] of Object.entries(kinds)) if (l.length) console.log(`\n== ${k}: ${l.length}\n${l.join("\n")}`);
  console.log(`\n${fine} supported`);
}

(async () => {
  const cmd = process.argv[2];
  if (cmd === "fetch") return fetchAll();
  if (cmd === "list") return list();
  if (cmd !== "run" && cmd !== "compare") { console.log("fetch, run, compare or list: see the top of scripts/fan-wiki.js"); process.exitCode = 1; return; }
  if (!has("quiet")) teeConsole();
  S.useProvider(flag("provider"), flag("model"));
  return cmd === "run" ? run() : compare();
})().catch((e) => { console.error(e.message); process.exitCode = 1; });
