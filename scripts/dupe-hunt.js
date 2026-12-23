// Has a model look for repeats that repeats.js can't see because the wording
// differs. Questions that share an answer are sent together (a repeat nearly
// always shares its answer), and the model names the pairs that test the same
// fact. Every pair is a lead to read, never a verdict.
//
//   node scripts/dupe-hunt.js run --provider=gemini --model=<m> [--batch=100] [--limit=<questions>]
//   node scripts/dupe-hunt.js exam --provider=<p> --model=<m>   # score a model on 20 known repeats before trusting it
//   node scripts/dupe-hunt.js leads           # open pairs, with both questions
//   node scripts/dupe-hunt.js done <id> <id>  # settled: cut one, or `repeats.js ok` them
//
// Pairs already marked with `repeats.js ok` are skipped. Progress is in
// audit/dupe-hunt.json; a group is sent again only when one of its questions changes.
// Only pushed questions are sent. A call that is too slow or cut off is split in two.

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const { loadQuestions, onlyPublic, contentHash, sha, today, useProvider, currentProvider, askModel, tooBig, usageMeter } = require("./second-opinion.js");
const { logEvent, teeConsole, claim, warnSameModel } = require("./run-log.js");

const STATE_FILE = path.join(__dirname, "..", "audit", "dupe-hunt.json");
const OK_FILE = path.join(__dirname, "..", "audit", "repeats-ok.json");
const DIGITS = { zero: "0", one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9", ten: "10", eleven: "11", twelve: "12" };
const answerKey = (s) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\(.*?\)/g, "")
  .replace(/^(the|a|an) /, "").replace(/[^a-z0-9 ]/g, "").replace(/\b[a-z]+\b/g, (w) => DIGITS[w] || w).replace(/\s+/g, " ").trim().replace(/s$/, "");

const PROMPT = `Below are trivia questions in groups; every question in a group has the same answer. Find REPEATS: two questions that test the same fact, so a player who has seen one already knows the other, even when worded differently.
Not a repeat: two different facts that happen to share an answer. Sharing the answer is never enough; the clue itself must be the same. Examples that are NOT repeats: "Who directed Aliens?" and "Who directed The Terminator?" (different films); "What is the capital of Peru?" and "Which capital sits in a coastal desert?" (different clues); "Which show is catchphrase X from?" and "Which show is catchphrase Y from?" (different lines).
Examples that ARE repeats: "Which 2019 film was the first non-English Best Picture winner?" and "Which film won Best Picture at the 2020 ceremony?"; "Who led India's non-violent independence movement?" and "Which Indian leader advocated nonviolent civil disobedience?".
Return each repeat pair as a and b (the question numbers) with why, under 12 words. Most groups have none; return an empty list if so. Do not run commands or read files.`;
const SCHEMA = {
  type: "object", additionalProperties: false, required: ["results"],
  properties: { results: { type: "array", items: {
    type: "object", additionalProperties: false, required: ["a", "b", "why"],
    properties: { a: { type: "integer" }, b: { type: "integer" }, why: { type: "string" } },
  } } },
};

const loadState = () => (fs.existsSync(STATE_FILE) ? JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) : { checked: {}, leads: {}, done: [] });
const saveState = (s) => fs.writeFileSync(STATE_FILE, JSON.stringify(s, null, 1) + "\n");
const groupHash = (qs) => sha(qs.map((q) => q.id + contentHash(q)).sort().join(" ")).slice(0, 12);
const pairKey = (a, b) => [a, b].sort().join(" ");

function groups(questions) {
  const by = new Map();
  for (const q of questions) { const k = answerKey(q.answer); if (!by.has(k)) by.set(k, []); by.get(k).push(q); }
  return [...by.entries()].filter(([, qs]) => qs.length > 1).map(([key, qs]) => ({ key, qs, hash: groupHash(qs) }));
}

const sizeOf = (call) => call.reduce((n, g) => n + g.qs.length, 0);

// Everything it touches can be passed in, so the tests need no model, state file or git.
async function hunt({ batch, limit, questions, pushed, state, ok, ask = askModel, save = saveState, log = logEvent }) {
  // Each model keeps its own progress; the first run (Flash-Lite 3.1) used the bare key.
  const model = currentProvider().model, keyOf = (g) => (model === "gemini-3.1-flash-lite" ? g.key : `${model}|${g.key}`);
  const todo = groups(onlyPublic(questions, pushed)).filter((g) => state.checked[keyOf(g)]?.split(" ")[0] !== g.hash).sort((a, b) => (sha(a.key) < sha(b.key) ? -1 : 1));
  const calls = [];
  let cur = [], size = 0, total = 0;
  for (const g of todo) {
    if (total + g.qs.length > limit) break;
    if (size && size + g.qs.length > batch) { calls.push(cur); cur = []; size = 0; }
    cur.push(g); size += g.qs.length; total += g.qs.length;
  }
  if (cur.length) calls.push(cur);
  console.log(`Looking for repeats with ${model}: ${total} questions in ${calls.reduce((n, c) => n + c.length, 0)} shared-answer groups, ${calls.length} call(s)`);
  log("run_start", { tool: "dupe-hunt", ...currentProvider(), todo: total });
  const started = Date.now(), usage = usageMeter();
  let done = 0, found = 0, skipped = 0;
  while (calls.length) {
    const call = calls.shift(), numbered = [];
    const lines = call.map((g, gi) => [`Group ${gi + 1}:`, ...g.qs.map((q) => { numbered.push(q); return `${numbered.length}. ${q.question} (answer: ${q.answer})`; })].join("\n"));
    const t0 = Date.now();
    console.log(`  Asking ${model}: ${numbered.length} questions, ${done} of ${total} done so far...`);
    let res;
    try { res = await ask([PROMPT, ...lines].join("\n"), { schema: SCHEMA, effort: "medium", onUsage: usage.add }); }
    catch (e) {
      if (!tooBig(e)) { console.error(`Stopped, progress saved: ${e.message}`); log("stop", { reason: e.message, kind: e.kind }); process.exitCode = 1; return; }
      if (call.length > 1) {
        const half = Math.ceil(call.length / 2);
        console.error(`  ${e.message}: splitting ${numbered.length} in two`);
        log("split", { size: numbered.length, reason: e.message });
        calls.unshift(call.slice(0, half), call.slice(half));
      } else {
        console.error(`  ${e.message}: ${numbered.length} left for a later run`);
        log("skip", { size: numbered.length, reason: e.message });
        skipped += numbered.length;
      }
      continue;
    }
    let here = 0;
    for (const p of res) {
      const a = numbered[p.a - 1], b = numbered[p.b - 1];
      if (!a || !b || a === b || answerKey(a.answer) !== answerKey(b.answer)) continue; // pairs must come from one group
      const key = pairKey(a.id, b.id);
      const hashes = [a, b].sort((x, y) => (x.id < y.id ? -1 : 1)).map(contentHash).join(" ");
      if (ok[key] === hashes || state.leads[key] || state.done.includes(key)) continue;
      state.leads[key] = { ids: key.split(" "), why: p.why.trim(), model, date: today() };
      here++; found++;
    }
    for (const g of call) state.checked[keyOf(g)] = `${g.hash} ${today()} ${model}`;
    save(state);
    done += sizeOf(call);
    const secs = (Date.now() - t0) / 1000, perMin = done / (Math.max(1, Date.now() - started) / 60000);
    log("batch", { done, todo: total, size: numbered.length, secs, tokens: usage.take(), model, totalFlagged: found, perMin });
    console.log(`  ${done}/${total} | this call: ${here} pair(s) in ${secs.toFixed(0)}s | ${found} so far | ~${Math.ceil((total - done - skipped) / perMin)} min left`);
  }
  log("run_end", { done, flagged: found, skipped, left: total - done, mins: +((Date.now() - started) / 60000).toFixed(1), tokens: usage.total });
}

async function run({ batch, limit }) {
  claim([STATE_FILE]);
  warnSameModel(currentProvider());
  await hunt({ batch, limit, questions: loadQuestions(), state: loadState(), ok: JSON.parse(fs.readFileSync(OK_FILE, "utf8")) });
}

// Scores a model on 20 repeats that this script once found and that were then cut, among about 180
// questions as they are today. All of it was public before. Saves nothing.
const EXAM_COMMIT = "fda4f61"; // the bank before the first hunt
const BLIND = { "gemini-3.5-flash-lite": "it found 1 of the exam's 20 known repeats" };
async function exam({ batch }) {
  const git = (...a) => execFileSync("git", a, { cwd: path.join(__dirname, ".."), maxBuffer: 3e8, encoding: "utf8" });
  const bank = loadQuestions(), now = new Set(bank.map((q) => q.id)), then = new Map();
  for (const f of git("ls-tree", "--name-only", EXAM_COMMIT, "data/questions/").trim().split("\n")) for (const q of JSON.parse(git("show", `${EXAM_COMMIT}:${f}`))) then.set(q.id, q);
  const pairs = loadState().done.map((k) => k.split(" ")).filter(([a, b]) => now.has(a) !== now.has(b)).map((p) => p.map((id) => then.get(id)))
    .filter(([a, b]) => a && b && answerKey(a.answer) === answerKey(b.answer)).slice(0, 20);
  const planted = new Set(pairs.flat().map((q) => answerKey(q.answer))), want = new Set(pairs.map(([a, b]) => pairKey(a.id, b.id)));
  const fill = groups(bank).filter((g) => !planted.has(g.key) && g.qs.length < 6).sort((a, b) => (sha(a.key) < sha(b.key) ? -1 : 1)).flatMap((g) => g.qs).slice(0, 160);
  const questions = [...new Map([...pairs.flat(), ...fill].map((q) => [q.id, q])).values()], state = { checked: {}, leads: {}, done: [] };
  await hunt({ batch, limit: 1e9, questions, pushed: new Map(questions.map((q) => [q.id, contentHash(q)])), state, ok: {}, save() {}, log() {} });
  const found = Object.keys(state.leads);
  console.log(`Exam: ${found.filter((k) => want.has(k)).length} of ${want.size} known repeats found, ${found.filter((k) => !want.has(k)).length} other pair(s)`);
}

function leads() {
  const byId = new Map(loadQuestions().map((q) => [q.id, q]));
  for (const l of Object.values(loadState().leads)) {
    const [a, b] = l.ids.map((id) => byId.get(id));
    if (!a || !b) { console.log(`${l.ids.join(" ")}: one is gone`); continue; }
    console.log(`${a.id} | ${b.id}  (${l.why})\n   ${a.question}\n   ${b.question}\n   => ${a.answer}${a.answer !== b.answer ? ` / ${b.answer}` : ""}`);
  }
}

function settle(ids) {
  claim([STATE_FILE]);
  const state = loadState();
  for (let i = 0; i < ids.length; i += 2) {
    const key = pairKey(ids[i], ids[i + 1]);
    if (!state.leads[key]) throw new Error(`no open pair ${key}`);
    delete state.leads[key]; state.done.push(key);
  }
  saveState(state);
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const flag = (name) => (rest.find((a) => a.startsWith(`--${name}=`)) || "").split("=")[1];
  if (command === "run") {
    if (!flag("provider")) throw new Error("run needs --provider and --model");
    if (BLIND[flag("model")]) throw new Error(`not with ${flag("model")}: ${BLIND[flag("model")]}`);
    useProvider(flag("provider"), flag("model"), { loose: rest.includes("--loose") });
    teeConsole();
    await run({ batch: Number(flag("batch") || 100), limit: Number(flag("limit") || 1e9) });
  } else if (command === "exam") {
    useProvider(flag("provider"), flag("model"), { loose: rest.includes("--loose") });
    await exam({ batch: Number(flag("batch") || 100) });
  } else if (command === "leads") leads();
  else if (command === "done") settle(rest);
  else throw new Error("usage: dupe-hunt.js run|exam|leads|done (see the top of this file)");
}

module.exports = { answerKey, hunt, PROMPT, SCHEMA };

if (require.main === module) main().catch((e) => { console.error(e.message); process.exit(1); });
