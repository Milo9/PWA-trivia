// Before the scripts load: the tests must not write to the real run log.
process.env.RUN_LOG = require("node:path").join(require("node:os").tmpdir(), `trivia-test-runs-${process.pid}.jsonl`);
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const R = require("../scripts/quality-read.js");
const H = require("../scripts/health.js");
const G = require("../scripts/grade-difficulty.js");
const { openLeads } = require("../scripts/quality-leads.js");
const { contentHash, onlyPublic, changedQuestions } = require("../scripts/second-opinion.js");

const make = (n) => ({ id: `general-${String(n).padStart(3, "0")}`, category: "general", question: `Question ${n}?`, options: ["Paris", "Lyon", "Nice", "Lille"], answer: "Paris" });

test("a batch that misses the planted question, or flags nearly everything, is rejected", () => {
  const results = (flaws) => flaws.map((flaw, i) => ({ n: i + 1, flaw, note: "" }));
  assert.equal(R.batchProblem(results(["none", "unclear", "none"]), 3, 2), null);
  assert.match(R.batchProblem(results(["unclear", "none", "none"]), 3, 2), /planted/);
  assert.match(R.batchProblem(results(["none", "unclear"]), 3, 2), /answers/);
  assert.match(R.batchProblem(results(Array(30).fill("options")), 30, 2), /flagged/);
});

test("readBatch hides the planted question and lines results up with the questions", async () => {
  const qs = Array.from({ length: 12 }, (_, i) => make(i));
  // A stand-in model: flags the planted question and Question 7.
  const ask = async (prompt) => prompt.split("\n").filter((l) => /^\d+\. \[/.test(l)).map((l) => ({
    n: Number(l.split(".")[0]), flaw: /no wait|Question 7\?/.test(l) ? "unclear" : "none", note: " x ",
  })).reverse();
  const out = await R.readBatch(qs, { ask });
  assert.equal(out.length, 12);
  assert.deepEqual(out.map((r, i) => (r.flaw === "none" ? null : i)).filter((i) => i !== null), [7]);
  await assert.rejects(R.readBatch(qs, { ask: async (p) => (await ask(p)).map((r) => ({ ...r, flaw: "none" })) }), /bad batch twice/);
});

test("the exam counts caught flaws and false alarms separately", () => {
  const exam = [{ flaw: "broken", bad: "b1", good: "g1" }, { flaw: "broken", bad: "b2", good: null }];
  assert.deepEqual(R.scoreExam(exam, (q) => q === "b1" || q === "g1"), { broken: { caught: 1, bad: 2, falseAlarms: 1, good: 1 } });
});

test("a judged lead stays quiet, but a different kind of lead on the same question doesn't", () => {
  const q = { ...make(1), question: "Which Paris is it as of 2026?" };
  assert.deepEqual(openLeads(q, {}, "h").map((l) => l.type), ["stem", "asof"]);
  assert.deepEqual(openLeads(q, { [q.id]: "h stem" }, "h").map((l) => l.type), ["asof"]);
  assert.deepEqual(openLeads(q, { [q.id]: "h stem,asof" }, "edited").map((l) => l.type), ["stem", "asof"]);
});

test("grades from another rubric version don't count; ones without a version are version 1", () => {
  const q = make(1), h = contentHash(q);
  assert.equal(G.gradeOf({ [q.id]: `${h} 3 2026-12-19 m` }, q), 3);
  assert.equal(G.gradeOf({ [q.id]: `${h} 3 2026-12-19 m v1` }, q), 3);
  assert.equal(G.gradeOf({ [q.id]: `${h} 3 2026-12-19 m v99` }, q), null);
});

test("rechecks: due a year after the last look, and again at once if edited", () => {
  const q = { ...make(1), question: "As of 2026, who holds the record?" }, h = contentHash(q);
  assert.ok(H.isTimeSensitive(q));
  assert.ok(!H.isTimeSensitive({ ...q, question: "As of 2026, which letter is a single dot in Morse code?" }));
  assert.ok(!H.isTimeSensitive({ ...q, question: "A transformer only works with which kind of electric current?" }));
  assert.ok(H.isTimeSensitive({ ...q, question: "Who is the current record holder?" }));
  const state = { checked: { [q.id]: `${h} 2026-12-01 m` } };
  assert.equal(H.recheckDue(q, {}, state), "2027-12-01");
  assert.equal(H.recheckDue(q, { [q.id]: `${h} 2027-06-01` }, state), "2028-05-31");
  assert.equal(H.recheckDue({ ...q, question: "As of 2027, who holds the record?" }, {}, state), null);
});

test("changedQuestions finds new and edited ones only", () => {
  const a = make(1), b = make(2), c = make(3);
  const committed = new Map([[a.id, contentHash(a)], [b.id, "old"]]);
  assert.deepEqual(changedQuestions([a, b, c], committed).map((q) => q.id), [b.id, c.id]);
});

test("a new or edited question isn't sent to the model until it's pushed", () => {
  const [same, edited, added] = [make(1), make(2), make(3)];
  const pushed = new Map([[same.id, contentHash(same)], [edited.id, contentHash({ ...edited, question: "Old wording?" })]]);
  assert.deepEqual(onlyPublic([same, edited, added], pushed).map((q) => q.id), [same.id]);
});

test("the second look lines up its verdicts and insists on one per question", async () => {
  const flagged = [1, 2, 3].map((n) => ({ q: make(n), flaw: "unclear", note: "x" }));
  const all = [{ n: 3, keep: true, why: "c" }, { n: 1, keep: false, why: "a" }, { n: 2, keep: true, why: "b" }];
  assert.deepEqual((await R.confirmBatch(flagged, { ask: async () => all })).map((r) => r.keep), [false, true, true]);
  await assert.rejects(R.confirmBatch(flagged, { ask: async () => all.slice(1) }), /second look twice/);
});

test("a grammar word shared by the question and the answer isn't a giveaway", () => {
  const { stemNamesAnswer } = require("../scripts/quality-leads.js");
  const options = ["The hall where he teaches", "A park", "A cafe", "A museum"];
  assert.equal(stemNamesAnswer({ question: "Where does Ross hide?", options, answer: options[0] }), null);
  assert.equal(stemNamesAnswer({ question: "In which hall or place teaches Ross?", options, answer: options[0] }), "teaches");
});

test("repeats are found across wordings, and differing answers are kept apart", () => {
  const { findPairs, groupPairs } = require("../scripts/repeats.js");
  const ask = (n, question, answer) => ({ ...make(n), question, answer });
  const bank = [
    ask(1, "Which Norwegian dish is rehydrated with lye?", "Lutefisk"),
    ask(2, "What Norwegian dish is stockfish rehydrated in lye?", "The lutefisk"),
    ask(3, "How many tiles does a Scrabble rack hold?", "Seven"),
    ask(4, "In Scrabble, how many tiles does a rack hold?", "7 tiles"),
    ask(5, "How many tiles does a full Scrabble rack hold?", "Eight"),
    ask(6, "Which show is 'More power' from?", "Friends"),
    ask(7, "Which show is 'Bazinga' from?", "Friends"),
  ];
  const ids = (kind) => groupPairs(findPairs(bank, kind, 0.4)).map((g) => g.map((q) => bank.indexOf(q) + 1).sort().join(" ")).sort();
  assert.deepEqual(ids("list"), ["1 2", "3 4"]);
  assert.deepEqual(ids("clash"), ["3 4 5"]);
});

test("one fact asked both ways round is found; a date or a new fact about the same thing isn't", () => {
  const { findMirrors } = require("../scripts/repeats.js");
  const ask = (n, question, answer, category = "general") => ({ ...make(n), question, answer, category });
  const bank = [
    ask(1, "Who painted The Massacre at Chios?", "Eugène Delacroix"),
    ask(2, "Which 1824 Eugene Delacroix painting shows suffering civilians on an island?", "The Massacre at Chios"),
    ask(3, "What is the adumu in Maasai culture?", "A jumping dance performed by warriors"),
    ask(4, "What is the Maasai ceremonial jumping dance called?", "Adumu"),
    ask(5, "In which year did Constantinople fall?", "1453"),
    ask(6, "Which city fell to the Ottomans in 1453?", "Constantinople"),
    ask(7, "Who says 'Bazinga' on The Big Bang Theory?", "Sheldon", "catchphrases"),
    ask(8, "Which show is Sheldon's 'Bazinga' from?", "The Big Bang Theory", "tv-catchphrases"),
    ask(9, "Which country borders Peru and Bolivia, and has the driest desert?", "Chile"),
  ];
  const ids = (ok) => findMirrors(bank, 0.3, ok).map(({ a, b }) => [a, b].map((q) => bank.indexOf(q) + 1).sort().join(" ")).sort();
  assert.deepEqual(ids({}), ["1 2", "3 4"]);
  const hash = [bank[0], bank[1]].sort((x, y) => (x.id < y.id ? -1 : 1));
  assert.deepEqual(ids({ [hash.map((q) => q.id).join(" ")]: hash.map(contentHash).join(" ") }), ["3 4"]); // read before
});

test("the reversed-pairs hunt asks about each pair on its own, and can-run counts what is unread", async () => {
  const { hunt, mirrorsWaiting } = require("../scripts/dupe-hunt.js");
  const questions = [
    { ...make(1), question: "Whose painting is The Massacre at Chios?", answer: "Delacroix" },
    { ...make(2), question: "Which Delacroix painting shows a massacre?", answer: "The Massacre at Chios" },
    { ...make(3), question: "Which Chios painting did Delacroix finish in Paris?", answer: "The Massacre at Chios" },
  ];
  const pushed = new Map(questions.map((q) => [q.id, contentHash(q)])), state = { checked: {}, leads: {}, done: [] };
  assert.equal(mirrorsWaiting(questions, state, {}), 2);
  const ask = async (prompt) => { assert.match(prompt, /BOTH WAYS ROUND/); return [{ a: 1, b: 2, why: "artist and work" }, { a: 2, b: 3, why: "across pairs" }]; };
  await hunt({ batch: 100, limit: 1e9, mirror: true, questions, pushed, state, ok: {}, ask, save() {}, log() {} });
  assert.equal(Object.keys(state.leads).length, 1);
  assert.equal(mirrorsWaiting(questions, state, {}), 0);
  assert.equal(mirrorsWaiting([{ ...questions[0], question: "Whose 1824 painting is The Massacre at Chios?" }, ...questions.slice(1)], state, {}), 2); // edited: read again
});

test("two runs can't save the same state file, but a reused process id doesn't block one", () => {
  const { claim } = require("../scripts/run-log.js");
  const file = (name) => path.join(__dirname, "..", "audit", name);
  const now = Date.now(), at = (min) => new Date(now - min * 60000).toISOString();
  const run = (min) => [{ ts: at(min), run: "a", pid: process.ppid, type: "saving", files: ["quality-read.json"] }];
  const tryIt = (name, events) => () => claim([file(name)], { events, now });
  assert.throws(tryIt("quality-read.json", run(5)), /another run/);
  assert.throws(tryIt("quality-read.json", [...run(90), { ts: at(5), run: "a", pid: process.ppid, type: "batch" }]), /another run/);
  assert.doesNotThrow(tryIt("quality-read.json", run(90))); // silent too long: the id is someone else's now
  assert.doesNotThrow(tryIt("quality-read.json", [...run(5), { ts: at(4), run: "a", pid: process.ppid, type: "exit" }])); // closed: the id is someone else's now
  assert.doesNotThrow(tryIt("dupe-hunt.json", run(5))); // another file
  assert.doesNotThrow(tryIt("fact-recheck/quality-read.json", run(5))); // same name, another folder
});

test("commands that share a state file may run together, but not two doing the same reads", () => {
  const { claim } = require("../scripts/run-log.js");
  const file = path.join(__dirname, "..", "audit", "quality-read.json"), now = Date.now();
  const other = (shared) => [{ ts: new Date(now).toISOString(), run: "a", pid: process.ppid, type: "saving", files: ["quality-read.json"], shared }];
  const tryIt = (mine, theirs, clash) => () => claim([file], { shared: mine, clash, events: other(theirs), now });
  assert.doesNotThrow(tryIt("second read after A", "second read after B"));
  assert.doesNotThrow(tryIt("resolve", "judge"));
  assert.doesNotThrow(tryIt("resolve", "resolve"));
  assert.throws(tryIt("second read after A", "second read after A"), /another run/);
  assert.throws(tryIt("second read after A", "second read after any", (o) => o === "second read after any"), /another run/);
  assert.throws(tryIt("resolve", undefined), /another run/); // the other saves its own whole copy
  assert.throws(tryIt(undefined, "judge"), /another run/);
});

test("many processes changing one file at once lose nothing", async () => {
  const dir = fs.mkdtempSync(path.join(require("os").tmpdir(), "lock-")), target = path.join(dir, "n.json");
  fs.writeFileSync(target, "[]");
  const script = `const {changeFile}=require(${JSON.stringify(path.join(__dirname, "..", "scripts", "run-log.js"))}),fs=require("fs"),f=${JSON.stringify(target)};
    for(let i=0;i<25;i++)changeFile(f,()=>{const a=JSON.parse(fs.readFileSync(f,"utf8"));a.push(process.pid+"-"+i);return{text:JSON.stringify(a)}})`;
  await Promise.all(Array.from({ length: 6 }, () => new Promise((resolve, reject) => require("child_process").execFile(process.execPath, ["-e", script],
    { env: { ...process.env, RUN_LOG: path.join(dir, "runs.jsonl") } }, (e) => (e ? reject(e) : resolve())))));
  assert.equal(new Set(JSON.parse(fs.readFileSync(target, "utf8"))).size, 150);
});

test("a run that claimed a file logs its exit, even when it fails", () => {
  const log = path.join(fs.mkdtempSync(path.join(require("os").tmpdir(), "runlog-")), "runs.jsonl");
  const script = `require(${JSON.stringify(path.join(__dirname, "..", "scripts", "run-log.js"))}).claim([${JSON.stringify(path.join(__dirname, "..", "audit", "x.json"))}]); process.exit(1)`;
  require("child_process").spawnSync(process.execPath, ["-e", script], { env: { ...process.env, RUN_LOG: log } });
  assert.deepEqual(fs.readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l).type), ["saving", "exit"]);
});

test("every command that saves a shared state file claims it first", () => {
  const source = (name) => fs.readFileSync(path.join(__dirname, "..", "scripts", name), "utf8");
  for (const [name, functions] of [["quality-read.js", ["run", "judge", "resolveLeads"]], ["second-opinion.js", ["run", "resolveLeads", "judgeRecheck"]],
    ["grade-difficulty.js", ["run", "settle"]], ["dupe-hunt.js", ["run", "settle"]], ["option-check.js", ["run", "settle"]], ["vet-draft.js", ["record"]]]) {
    for (const f of functions) assert.match(source(name).split(new RegExp(`function ${f}\\(`))[1].split("\n}\n")[0], /\bclaim\(\[?/, `${name} ${f}`);
  }
});

test("the option check hides the key, flags a second right option or a false claim, and leaves what others read", async () => {
  const { check, shown, unread, openLeads } = require("../scripts/option-check.js");
  const questions = [1, 2, 3, 4].map((n) => ({ ...make(n), question: `Which one is number ${n}?` })).concat({ ...make(5), category: "friends" });
  const pushed = new Map(questions.map((q) => [q.id, contentHash(q)])), state = { checked: {}, leads: {} }, asked = [];
  const verdicts = (q, right, claim = "") => ({ ...Object.fromEntries(shown(q).map((o, i) => ["abcd"[i], right.includes(o) ? "true" : "false"])), why: "", false_claim: claim });
  const ask = async (prompt) => {
    assert.match(prompt, /don't tell you which one is keyed/);
    const here = questions.filter((q) => prompt.includes(q.question)); asked.push(...here.map((q) => q.id));
    return here.map((q) => ({ n: +prompt.match(new RegExp(`(\\d+)\\. Which one is number ${q.question.match(/\d+/)[0]}`))[1],
      ...(q === questions[0] ? verdicts(q, [q.answer, q.options.find((o) => o !== q.answer)]) : q === questions[1] ? verdicts(q, [q.answer], "not the only one") : verdicts(q, [q.answer], "none")) }));
  };
  let looks = 0;
  const others = () => { looks++; return new Set([`${questions[3].id} ${contentHash(questions[3])}`]); };
  await check({ batch: 2, limit: 1e9, questions, pushed, state, others, ask, save() {}, log() {} });
  assert.deepEqual(asked.sort(), questions.slice(0, 3).map((q) => q.id).sort()); // not the one another model read, nor a show question
  assert.equal(looks, 3); // once to pick and once a call: a look reads every saved file, and one for each question took minutes
  assert.deepEqual(Object.keys(state.leads).sort(), [questions[0].id, questions[1].id].sort());
  assert.equal(state.leads[questions[0].id].also.length, 1);
  assert.equal(state.leads[questions[1].id].claim, "not the only one");
  const open = (settled = {}, bank = questions) => openLeads(bank, settled, [["m", state]]).map((l) => l.id).sort();
  assert.equal(open().length, 2);
  assert.deepEqual(open({ [questions[0].id]: `${contentHash(questions[0])} 2026-12-28 fine` }), [questions[1].id]);
  state.leads[questions[1].id].key = "false"; // our answer called false: a mix-up of letters
  assert.deepEqual(open(), [questions[0].id]);
  const seen = new Set(Object.entries(state.checked).map(([id, v]) => `${id} ${v.split(" ")[0]}`));
  assert.deepEqual(unread(questions, seen).map((q) => q.id), [questions[3].id]);
  assert.equal(unread([{ ...questions[0], question: "Which one is number one?" }], seen).length, 1); // edited: read again
});

test("settling a flag takes the open one, else the newest, when two models flagged a question", () => {
  const { flagsById } = require("../scripts/option-check.js");
  const now = { leads: { q1: { hash: "new", date: "2026-12-29" } } }, before = { leads: { q1: { hash: "old", date: "2026-12-28" } } };
  assert.equal(flagsById([now, before], []).get("q1").hash, "new");
  assert.equal(flagsById([now, before], [{ id: "q1", hash: "old" }]).get("q1").hash, "old");
});

test("one option-check run can read another's file while it is being saved", async () => {
  const { loadState } = require("../scripts/option-check.js");
  const dir = fs.mkdtempSync(path.join(require("os").tmpdir(), "opt-")), file = path.join(dir, "m.json"), script = path.join(__dirname, "..", "scripts", "option-check.js");
  const child = require("child_process").spawn(process.execPath, ["-e", `const { saveState } = require(process.argv[1]);
    const checked = Object.fromEntries(Array.from({ length: 5000 }, (_, i) => ["general-" + i, "hash date"]));
    for (let n = 0; n < 150; n++) saveState(process.argv[2], { checked, leads: {}, n });`, script, file]);
  let code = null, reads = 0;
  child.on("exit", (c) => { code = c; });
  while (code === null) {
    if (fs.existsSync(file)) { assert.equal(Object.keys(loadState(file).checked).length, 5000); reads++; }
    await new Promise((r) => setImmediate(r));
  }
  assert.equal(code, 0);
  assert.ok(reads > 20, `only ${reads} reads`);
  fs.rmSync(dir, { recursive: true });
});

test("the option check asks a slow call again in halves, then goes back to full calls", async () => {
  const { check } = require("../scripts/option-check.js");
  const questions = Array.from({ length: 12 }, (_, i) => ({ ...make(i + 1), question: `Which one is number ${i + 1}?` })), sizes = [];
  const pushed = new Map(questions.map((q) => [q.id, contentHash(q)])), state = { checked: {}, leads: {} };
  const ask = async (prompt) => {
    const n = (prompt.match(/^\d+\. Which/gm) || []).length; sizes.push(n);
    if (sizes.length === 1) throw Object.assign(new Error("no answer within 170 s"), { kind: "unavailable" });
    return Array.from({ length: n }, (_, i) => ({ n: i + 1, a: "false", b: "false", c: "false", d: "false", why: "", false_claim: "" }));
  };
  await check({ batch: 4, limit: 1e9, questions, pushed, state, ask, save() {}, log() {} });
  assert.deepEqual(sizes, [4, 2, 4, 4, 2]);
  assert.equal(Object.keys(state.checked).length, 12);
});

test("the duplicate hunt sends only pushed questions, logs each call's own tokens, and splits a slow call", async () => {
  const { hunt } = require("../scripts/dupe-hunt.js");
  const questions = [1, 2, 3, 4, 5].map((n) => ({ ...make(n), answer: n < 3 ? "Paris" : "Lyon" }));
  const pushed = new Map(questions.slice(0, 4).map((q) => [q.id, contentHash(q)])); // Question 5 isn't pushed
  const prompts = [], events = [], state = { checked: {}, leads: {}, done: [] };
  const ask = async (prompt, { onUsage }) => {
    prompts.push(prompt);
    if (prompts.length === 1) throw Object.assign(new Error("no answer within --timeout"), { kind: "unavailable" });
    onUsage({ input: 100, output: 10 });
    return [{ a: 1, b: 2, why: "same" }];
  };
  await hunt({ batch: 100, limit: 1e9, questions, pushed, state, ok: {}, ask, save: () => {}, log: (type, f) => events.push({ type, ...f }) });
  assert.equal(prompts.length, 3); // both groups together, then one each
  assert.ok(prompts.every((p) => !p.includes("Question 5?")));
  assert.deepEqual(events.filter((e) => e.type === "batch").map((e) => e.tokens), [{ input: 100, output: 10 }, { input: 100, output: 10 }]);
  assert.deepEqual(events.find((e) => e.type === "run_end").tokens, { input: 200, output: 20 });
  assert.equal(Object.keys(state.leads).length, 2);
});

test("Codex runs the model that was asked for", () => {
  const { codexCommand, useProvider, currentProvider, MODEL } = require("../scripts/second-opinion.js");
  useProvider("codex", "other-model");
  assert.equal(currentProvider().model, "other-model");
  assert.match(codexCommand("other-model", "low"), /exec -m other-model /);
  assert.throws(() => useProvider("codex", "x & del"), /not a Codex model/);
  useProvider("codex");
  assert.equal(currentProvider().model, MODEL);
});

test("a timeout splits the batch on a free model, but stops a paid run", () => {
  const { tooBig, useProvider } = require("../scripts/second-opinion.js");
  const timeout = Object.assign(new Error("free-agent unavailable: no answer within --timeout (110 s)"), { kind: "unavailable" });
  useProvider("claude", "claude-haiku-5-5");
  assert.equal(tooBig(timeout), false);
  assert.equal(tooBig(Object.assign(new Error("cut off"), { kind: "bad_answer" })), true);
  useProvider("gemini", "gemini-3.5-flash-lite");
  assert.equal(tooBig(timeout), true);
});

test("drafting from an article: public questions shown, bad entries dropped, resumes after a stop", async () => {
  const D = require("../scripts/draft-from-article.js");
  const { useProvider } = require("../scripts/second-opinion.js");
  useProvider("gemini", "gemini-3.1-flash-lite");
  const topics = D.readTopics("# comment\nPeafowl | animals-nature | peacock\nKaraoke | music", new Set(["animals-nature", "music"]));
  assert.equal(D.alreadyAsked(["Bogotá"], [{ question: "What is the capital of Colombia?", answer: "Bogota" }, { question: "Which city is Bogotá's rival?", answer: "Medellín" }]).length, 2);
  assert.throws(() => D.readTopics("Peafowl | birds", new Set(["music"])), /category/);
  const bank = [{ question: "Which bird is sacred to Hera?", answer: "The peacock" }, { question: "What is a pea?", answer: "A seed" }];
  const text = "Peafowl roost in trees at night. In 2004 the inventor won an Ig Nobel Prize for it.";
  const good = { question: "Where do peafowl sleep?", options: ["In trees", "In burrows", "On cliffs", "On water"], answer: "In trees", difficulty: "easy", evidence: "Peafowl roost in trees at night." };
  const results = [good, { ...good, evidence: "Peafowl sleep on cliffs at night." }, { ...good, options: ["2004", "2005", "2006", "2007"], answer: "2004" }, { ...good, answer: "In a nest" }, { ...good, question: "According to the article, where do they sleep?" }];
  const out = path.join(require("node:os").tmpdir(), `draft-test-${process.pid}.js`), prompts = [], state = {};
  const common = { topics, out, each: 5, bank, state, pause: 0, log: () => {}, fetchArticle: async (title) => ({ title, text }) };
  let busy = true;
  const ask = async (p) => { prompts.push(p); if (p.includes("TOPIC: Karaoke") && busy) throw Object.assign(new Error("HTTP 503"), { kind: "unavailable" }); return results; };
  try {
    await D.draft({ ...common, ask });
    process.exitCode = 0;
    assert.ok(prompts[0].includes("sacred to Hera") && !prompts[0].includes("What is a pea"));
    assert.ok(prompts[0].includes("AUDIENCE:") && prompts[0].includes("Rules for each entry:"));
    assert.deepEqual(state.Peafowl.dropped, { "quote not in the article": 1, "bare figure": 1, "answer not among the options": 1, "about the article, or a NOT question": 1 });
    assert.equal(state.Karaoke, undefined);
    busy = false;
    await D.draft({ ...common, ask });
    assert.equal(prompts.length, 3); // Peafowl isn't asked again
    delete require.cache[out];
    const saved = require(out);
    assert.deepEqual(saved.map((q) => q.category), ["animals-nature", "music"]);
    assert.equal(saved[0].source, "https://en.wikipedia.org/wiki/Peafowl");
  } finally { for (const f of [out, out.replace(/\.js$/, ".progress.json")]) fs.rmSync(f, { force: true }); }
});

test("drafting from a fan wiki page: prose only, the show's own nearest questions, the page as source", async () => {
  const D = require("../scripts/draft-from-article.js");
  const html = "<aside>Box</aside><p>Ross buys a <b>sofa</b> &amp; can&#39;t turn it.</p><h2>Gallery</h2><p>Caption</p><h2>Quotes</h2><p>Pivot!</p><h2><span>Trivia</span></h2><ul><li>The sofa is cut in half.</li></ul>";
  const text = D.fanText(html);
  assert.equal(text, "Ross buys a sofa & can't turn it.\n== Trivia ==\nThe sofa is cut in half.\n== Quotes ==\nPivot!");
  const bank = [["friends", "What does Ross shout while moving a sofa?", "Pivot"], ["friends", "What does Phoebe sing about?", "A cat"], ["general", "Which country invented the sofa?", "Unknown"]].map(([category, question, answer]) => ({ category, question, answer }));
  assert.deepEqual(D.closest(text, bank.slice(0, 2), 5).map((q) => q.answer), ["Pivot"]);
  const topics = D.readTopics("friends.fandom.com/The One With The Cop | friends", new Set(["friends"])), prompts = [], state = {};
  const out = path.join(require("node:os").tmpdir(), `draft-fan-test-${process.pid}.js`), source = "https://friends.fandom.com/wiki/The_One_With_The_Cop";
  try {
    await D.draft({ topics, out, each: 5, bank, state, pause: 0, log: () => {}, fetchArticle: async () => ({ title: "The One With The Cop", text, source }),
      ask: async (p) => { prompts.push(p); return [{ question: "What happens to Ross's new sofa?", options: ["Cut in half", "Stolen", "Burned", "Sold"], answer: "Cut in half", difficulty: "easy", evidence: "The sofa is cut in half." }]; } });
    assert.ok(prompts[0].includes("(Pivot)") && !prompts[0].includes("invented the sofa"));
    assert.equal(state[topics[0].title].questions[0].source, source);
  } finally { for (const f of [out, out.replace(/\.js$/, ".progress.json")]) fs.rmSync(f, { force: true }); }
});

test("drafting two subjects at once: each is asked once, and a failure keeps the page in hand and starts no more", async () => {
  const D = require("../scripts/draft-from-article.js");
  const topics = D.readTopics(["One", "Two", "Three", "Four", "Five"].map((t) => `${t} | general`).join("\n"), new Set(["general"]));
  const out = path.join(require("node:os").tmpdir(), `draft-parallel-test-${process.pid}.js`), state = {}, asked = [], logged = [];
  let running = 0, most = 0, failOn = "Three", release;
  const failed = new Promise((r) => { release = r; }); // "Two" answers only after "Three" has failed, however busy the PC is
  const ask = async (p) => {
    const title = p.match(/TOPIC: (.*)/)[1];
    asked.push(title); most = Math.max(most, ++running);
    await (title === "Two" ? failed : new Promise((r) => setTimeout(r, 10)));
    running--;
    if (title === failOn) { setTimeout(release, 0); throw new Error("busy"); }
    return [];
  };
  const go = () => D.draft({ topics, out, each: 5, parallel: 2, bank: [], state, ask, pause: 0, log: (e) => logged.push(e), fetchArticle: async (title) => ({ title, text: "x" }) });
  try {
    await go();
    process.exitCode = 0;
    assert.equal(most, 2);
    assert.deepEqual(asked, ["One", "Two", "Three"]);
    assert.deepEqual(Object.keys(state).sort(), ["One", "Two"]);
    assert.ok(logged.includes("stop") && !logged.includes("run_end"));
    failOn = null;
    await go();
    assert.deepEqual(asked.slice(3).sort(), ["Five", "Four", "Three"]);
    assert.ok(logged.includes("run_end"));
  } finally { for (const f of [out, out.replace(/\.js$/, ".progress.json")]) fs.rmSync(f, { force: true }); }
});

test("every category's template has the parts the drafting script borrows", () => {
  const { templateRules } = require("../scripts/draft-from-article.js");
  for (const c of JSON.parse(fs.readFileSync(path.join(__dirname, "..", "data", "categories.json"), "utf8"))) assert.ok(templateRules(c.id).length > 500, c.id);
  assert.match(templateRules("sports"), /NO record-holder or stat questions/);
});

test("vet-draft asks the judge again about flags its first answer left out", async () => {
  const { judgeFlags } = require("../scripts/vet-draft.js");
  const leads = Array.from({ length: 25 }, (_, i) => ({ id: i }));
  const sizes = [];
  await judgeFlags(leads, async (part) => {
    sizes.push(part.length);
    return part.slice(0, sizes.length === 1 ? 3 : 20).map((l, j) => ({ n: j + 1, judge: { about: l.id } }));
  });
  assert.deepEqual(sizes, [20, 5, 17]);
  assert.ok(leads.every((l) => l.judge.about === l.id));
});

test("a second read skips the model's own first reads, also when it answers under another name", () => {
  const { useProvider, contentHash } = require("../scripts/second-opinion.js");
  const q = { id: "a", question: "Q?", options: ["1", "2", "3", "4"], answer: "1" }, asked = "nvidia/nemotron-3.5-super-vl-120b-a12b";
  const readBy = (model) => ({ checked: { a: `${contentHash(q)} v${R.CHECKLIST_VERSION} 2026-12-23 ${model}` }, reread: {} });
  try {
    useProvider("nvidia", asked);
    assert.equal(R.wantsRead(readBy(R.stampName(asked)), q, true), false);
    assert.equal(R.wantsRead(readBy("claude-haiku-5-5"), q, true), true);
    useProvider("gemini", "gemini-3.1-flash-lite");
    assert.equal(R.wantsRead(readBy(R.stampName(asked)), q, true, asked), true);
  } finally { useProvider("codex"); }
});
