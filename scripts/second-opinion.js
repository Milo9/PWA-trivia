#!/usr/bin/env node
// Asks another model to answer our questions WITHOUT seeing the stored answer,
// and records disagreements as leads. A lead is something to verify, never an
// automatic fix: the other model is often the one that's wrong, whatever
// confidence it claims. It can't see duplicates or answer leaks. Only question
// text and options are sent.
//
//   node scripts/second-opinion.js run [--difficulty=hard] [--category=<id>] [--ids=a,b | --since=<commit>] [--limit=500]
//   node scripts/second-opinion.js leads [--notes]            # list open leads
//   node scripts/second-opinion.js resolve <real|false> <id> [<id> ...]
//   node scripts/second-opinion.js status                     # coverage of the current questions
//   node scripts/second-opinion.js history <id>               # every recorded check of one question
//   node scripts/second-opinion.js exam                       # score a model on past fact errors
//
// A second check by another model, recorded apart in audit/fact-recheck/<model>.json:
//   node scripts/second-opinion.js run --recheck --provider=<p> --model=<m>
//   node scripts/second-opinion.js judge --provider=<p> --model=<m>   # a stronger model weighs the recheck's leads
//   node scripts/second-opinion.js recheck-leads
//   node scripts/second-opinion.js recheck-resolve <real|false> <id> [<id> ...]
//
// On the sitcoms most leads are false alarms that need an episode source to
// settle, so `run` skips them unless named with --category/--ids. Notes are
// the weakest leads, so `leads` hides them unless asked.
//
// Progress is in audit/second-opinion.json. A question is asked again only if
// its text, options or answer changed, so an interrupted run just continues.

const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { DIFFICULTIES } = require("../game-logic.js");
const { spawn, execFileSync } = require("child_process");
const { claim, warnSameModel } = require("./run-log.js");

const ROOT = path.join(__dirname, "..");
let STATE_FILE = path.join(ROOT, "audit", "second-opinion.json");
const RECHECK_DIR = path.join(ROOT, "audit", "fact-recheck");
const FACT_EXAM = path.join(ROOT, "audit", "fact-exam.json");
const FACT_VERDICTS = path.join(ROOT, "audit", "fact-exam-verdicts.jsonl");
const MODEL = "gpt-6-luna";
let BATCH = 50;
let PARALLEL = 1;
let EFFORT = "medium"; // --effort=minimal for models with a small output allowance (Qwen on Groq: 1,000 tokens a minute)
// ASK_TIMEOUT_S raises it for slow local models (Gemma 26B on this PC: about 6.5 tokens a second).
const TIMEOUT_MS = Number(process.env.ASK_TIMEOUT_S || 180) * 1000;
const SKIPPED_CATEGORIES = ["friends", "big-bang-theory"];
const LETTERS = ["A", "B", "C", "D"];

const sha = (text) => crypto.createHash("sha256").update(text).digest("hex");
const contentHash = (q) => sha(JSON.stringify([q.question, [...q.options].sort(), q.answer])).slice(0, 12);

// Stored answers lean toward option A in places, so show the options in an
// order that's fixed per question but unrelated to the stored one.
const shownOptions = (q) => [...q.options].sort((a, b) => (sha(q.id + a) < sha(q.id + b) ? -1 : 1));

function buildPrompt(questions) {
  return [
    "Answer these trivia questions from knowledge. For each, give the best option letter, any OTHER option that is also genuinely correct (usually none), and your confidence.",
    "Note: leave empty unless the question itself is faulty or outdated, then under 15 words. Do not run commands or read files. Return every question.",
    ...questions.map((q, i) => `${i + 1}. ${q.question} ${shownOptions(q).map((o, j) => `${LETTERS[j]}) ${o}`).join(" ")}`),
  ].join("\n");
}

// null = agrees with no reservations; undefined = the model skipped it.
function compare(q, result) {
  if (!result || !LETTERS.includes(result.best)) return undefined;
  const shown = shownOptions(q);
  const picked = shown[LETTERS.indexOf(result.best)];
  const also = [...new Set(result.also_defensible)].map((l) => shown[LETTERS.indexOf(l)]).filter((o) => o && o !== picked && o !== q.answer);
  const kind = picked !== q.answer ? "mismatch" : also.length ? "also-correct" : result.note.trim() ? "note" : null;
  return kind && { id: q.id, kind, picked, also, confidence: result.confidence, note: result.note.trim() };
}

const SCHEMA = {
  type: "object", additionalProperties: false, required: ["results"],
  properties: { results: { type: "array", items: {
    type: "object", additionalProperties: false, required: ["n", "best", "also_defensible", "confidence", "note"],
    properties: {
      n: { type: "integer" }, best: { type: "string", enum: LETTERS },
      also_defensible: { type: "array", items: { type: "string", enum: LETTERS } },
      confidence: { type: "string", enum: ["high", "medium", "low"] }, note: { type: "string" },
    },
  } } },
};

// By default Codex can read any file on the PC (read-only only stops writing),
// and adds local paths, skills and previously approved commands to the prompt.
// These switches turn that off. After a Codex update, check them again with
// `codex debug prompt-input <the --disable and -c flags> HELLO`.
const LOCKDOWN = [
  "--ignore-user-config --ignore-rules --ephemeral -s read-only -c approval_policy=never",
  ...["shell_tool", "unified_exec", "view_image", "apps", "plugins", "multi_agent"].map((f) => `--disable ${f}`),
  ...["include_permissions_instructions", "include_environment_context", "include_apps_instructions", "skills.include_instructions", "skills.bundled.enabled"].map((k) => `-c ${k}=false`),
].join(" ");

// The only provider-specific part: prompt in, array of results out. Also used
// by grade-difficulty.js, which passes its own schema and reasoning effort.
// onModel gets the model that actually answered, to record with the results.
// A thrown error's .kind is the free-agent runner's ("quota", "bad_answer"...).
let provider = { name: "codex", model: MODEL };
function useProvider(name, model, { loose = false } = {}) {
  if (name === "codex") {
    if (model && !/^[\w.-]+$/.test(model)) throw new Error(`not a Codex model name: ${model}`); // it goes into a shell command
    provider = { name, model: model || MODEL };
  }
  else if (name === "gemini") provider = { name, model: model || GEMINI_MODEL, loose };
  // Free models only (ids ending in :free); the runner refuses any other before sending.
  else if (name === "openrouter") { if (!model) throw new Error("--model=<id>:free is required for openrouter"); provider = { name, model, loose }; }
  // Groq's free plan (no payment method on the account): 100 calls a day per model and only
  // 8,000 tokens a minute, so keep batches small (--batch=20 or so).
  else if (name === "groq") { if (!model) throw new Error("--model=<id> is required for groq"); provider = { name, model, loose }; }
  // nvidia: NVIDIA's free API catalogue (build.nvidia.com), about 40 calls a minute, no published day limit.
  // It rejects fields it doesn't know, so no thinking setting is sent.
  else if (name === "nvidia") { if (!model) throw new Error("--model=<id> is required for nvidia"); provider = { name, model, loose }; }
  // lmstudio: a model running on this PC. Nothing leaves it, so it may see unpushed text too (vet-draft.js).
  // One local model at a time, so run lmstudio jobs one after another.
  else if (name === "lmstudio") { if (!model) throw new Error("--model=<id> is required for lmstudio"); provider = { name, model, loose }; }
  // claude: the Claude API through the free-agent runner, paid from the plan's monthly
  // API credit. claude-cli: the Claude Code command line, which
  // spends the plan's session allowance instead.
  else if (name === "claude") provider = { name, model: model || "claude-haiku-5-5" };
  else if (name === "claude-cli") provider = { name, model: model || "claude-haiku-5-5" };
  else throw new Error(`unknown provider ${name}: codex, gemini, openrouter, groq, nvidia, lmstudio, claude or claude-cli`);
}
const currentProvider = () => ({ ...provider, timeoutS: TIMEOUT_MS / 1000 }); // timeoutS: the dashboard shows the time left on a call
const askOnce = (prompt, opts = {}) =>
  (provider.name === "codex" ? askCodex(prompt, opts) : provider.name === "claude-cli" ? askClaude(prompt, opts) : askFreeAgent(prompt, opts));
// A per-minute limit (Groq reports "try again in 2s" as a quota error) or one malformed
// answer shouldn't end a run: wait and ask again, twice at most. A daily limit still stops it.
async function askModel(prompt, opts = {}) {
  for (let attempt = 0; ; attempt++) {
    try { return await askOnce(prompt, opts); }
    catch (e) {
      const perMinute = e.per === "minute" || /per minute|\b[TR]PM\b|try again in [\d.]+m?s/i.test(e.message), malformed = e.kind === "bad_answer";
      if (attempt >= 2 || !(perMinute || (malformed && attempt < 1))) throw e;
      const wait = perMinute ? 20000 : 3000;
      console.log(`  ${perMinute ? "per-minute limit" : "malformed answer"}: asking again in ${wait / 1000} s`);
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}

// Cut off, blocked, or too slow to answer in time: a smaller batch may go through. Not after a
// timeout on paid Claude: it is probably billed, and the runner counts it toward the daily cap at the most it
// could have cost, so asking again in halves could use up the day for nothing. The run stops instead.
const tooBig = (e) => e.kind === "bad_answer" || (e.kind === "unavailable" && /no answer within/.test(e.message) && currentProvider().name !== "claude");

// Adds up token use: `total` for the whole run, take() for what came in since the last
// take(). A "batch" event must log take(), since the dashboard adds the batches up.
function usageMeter() {
  const total = {};
  let seen = {};
  return {
    total,
    add: (u) => { for (const k in u) if (typeof u[k] === "number") total[k] = (total[k] || 0) + u[k]; },
    take: () => { const since = {}; for (const k in total) since[k] = total[k] - (seen[k] || 0); seen = { ...total }; return since; },
  };
}

// `claude -p` with no tools, from an empty folder so no project's files or
// instructions come along, and nothing saved as a session.
function askClaude(prompt, { schema = SCHEMA, effort = "medium", onUsage = () => {}, onModel = () => {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "claude-ask-"));
  const args = ["-p", "--model", provider.model, "--effort", effort, "--output-format", "json", "--tools", "", "--no-session-persistence",
    "--json-schema", JSON.stringify(schema)];
  return new Promise((resolve, reject) => {
    const child = spawn("claude", args, { cwd: dir });
    let out = "", err = "";
    child.stdout.on("data", (d) => { out += d; });
    child.stderr.on("data", (d) => { err += d; });
    const timer = setTimeout(() => child.kill(), TIMEOUT_MS);
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timer);
      fs.rmSync(dir, { recursive: true, force: true });
      let answer;
      try { answer = JSON.parse(out); } catch (e) { return reject(Object.assign(new Error(`claude exited ${code} with no answer: ${(err || out).slice(-300)}`), { kind: "unavailable" })); }
      const u = answer.usage || {};
      onUsage({ input: (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0), output: u.output_tokens || 0, thinking: (u.output_tokens_details || {}).thinking_tokens || 0 });
      if (answer.is_error) return reject(Object.assign(new Error(`claude: ${answer.subtype} ${answer.api_error_status || ""} ${String(answer.result).slice(0, 200)}`), { kind: answer.api_error_status === 429 ? "quota" : "unavailable" }));
      onModel(Object.keys(answer.modelUsage || {})[0] || provider.model);
      const results = answer.structured_output && answer.structured_output.results;
      if (!Array.isArray(results)) return reject(Object.assign(new Error("claude answer has no results list"), { kind: "bad_answer" }));
      resolve(results);
    });
    child.stdin.on("error", () => {});
    child.stdin.end(prompt, "utf8");
  });
}

// The free-agent runner, a local tool kept outside this repo (its CONTRACT.md
// sits beside it). Its path is in FREE_AGENT_SCRIPT or ~/.offline-trivia/free-agent.txt.
// It sends the prompt alone, with no tools or files. Free tiers may train on
// it, so only public questions go out, as everywhere here.
function freeAgentScript() {
  if (process.env.FREE_AGENT_SCRIPT) return process.env.FREE_AGENT_SCRIPT;
  const file = path.join(os.homedir(), ".offline-trivia", "free-agent.txt");
  if (!fs.existsSync(file)) throw new Error(`no free-agent runner: put its path in ${file}`);
  return fs.readFileSync(file, "utf8").trim();
}
const GEMINI_MODEL = "gemini-4-hydrogen";
// Some OpenRouter models (GLM, Intellect) take only low, high or max.
const thinkingFor = (effort) => (provider.name === "openrouter" && effort === "medium" ? "high" : effort);
function askFreeAgent(prompt, { schema = SCHEMA, effort = "medium", onUsage = () => {}, onModel = () => {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "free-agent-"));
  fs.writeFileSync(path.join(dir, "schema.json"), JSON.stringify(schema));
  // Loose mode, for models that can't be held to a schema: the prompt asks for the JSON and we
  // pull it out of the text. The callers' own checks (every n answered, the canary caught) still apply.
  if (provider.loose) prompt += `\n\nAnswer with only one JSON object that matches this JSON Schema, and no other text:\n${JSON.stringify(schema)}`;
  const args = [freeAgentScript(), "ask", "--provider", provider.name, "--model", provider.model, ...(provider.loose ? [] : ["--schema", path.join(dir, "schema.json")]),
    "--timeout", String(TIMEOUT_MS / 1000 - 10), ...((provider.name === "gemini" && provider.model.startsWith("gemma")) || provider.name === "nvidia" ? [] : ["--thinking", thinkingFor(effort)]), // hosted Gemma and NVIDIA take no thinking setting; on lmstudio --effort=none turns reasoning off
    // Groq counts the requested maximum output against Qwen's 1,000 output tokens a minute.
    ...(provider.name === "groq" && provider.model.startsWith("qwen/") ? ["--max-output", "950"] : [])];
  return new Promise((resolve, reject) => {
    const child = spawn(process.env.FREE_AGENT_PYTHON || "python", args, { env: { ...process.env, PYTHONIOENCODING: "utf-8" } });
    let out = "", err = "";
    child.stdout.on("data", (d) => { out += d; });
    // The runner's waits and retries ("per-minute limit, waiting 30s") are worth seeing live.
    child.stderr.on("data", (d) => { err += d; for (const l of String(d).split(/\r?\n/).filter(Boolean)) console.error(`  runner: ${l}`); });
    const timer = setTimeout(() => child.kill(), TIMEOUT_MS);
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timer);
      fs.rmSync(dir, { recursive: true, force: true });
      let answer;
      try { answer = JSON.parse(out.trim().split("\n").pop()); }
      catch (e) { return reject(new Error(`free-agent exited ${code} with no answer: ${err.slice(-300)}`)); }
      if (!answer.ok) return reject(Object.assign(new Error(`free-agent ${answer.error}: ${answer.message}${answer.resets_at ? `; resets ${answer.resets_at}` : ""}`), { kind: answer.error, per: answer.per }));
      if (answer.usage) onUsage(answer.usage);
      onModel(String(answer.model || provider.model).replace(/\s+/g, "-"));
      let json = answer.json;
      if (provider.loose) { const t = String(answer.text || ""); try { json = JSON.parse(t.slice(t.indexOf("{"), t.lastIndexOf("}") + 1)); } catch (e) { json = null; } }
      const results = json && json.results;
      if (!Array.isArray(results)) return reject(Object.assign(new Error("free-agent answer has no results list"), { kind: "bad_answer" }));
      resolve(results);
    });
    child.stdin.on("error", () => {});
    child.stdin.end(prompt, "utf8");
  });
}

// Every argument is a fixed string, except the model, which useProvider has checked.
const codexCommand = (model, effort) => `codex exec -m ${model} -c model_reasoning_effort=${effort} ${LOCKDOWN} --skip-git-repo-check --json --output-schema schema.json -o out.json -`;
function askCodex(prompt, { schema = SCHEMA, effort = "medium", onUsage = () => {}, onModel = () => {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "second-opinion-"));
  fs.writeFileSync(path.join(dir, "schema.json"), JSON.stringify(schema));
  const model = provider.model;
  return new Promise((resolve, reject) => {
    const child = spawn(codexCommand(model, effort), { cwd: dir, shell: true }); // shell: codex is a .cmd on Windows
    let log = "";
    child.stdout.on("data", (d) => { log += d; });
    child.stderr.on("data", (d) => { log += d; });
    const timer = setTimeout(() => {
      if (process.platform === "win32") spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"]);
      else child.kill();
    }, TIMEOUT_MS);
    child.on("error", reject);
    child.on("close", (code) => {
      clearTimeout(timer);
      try {
        const usage = [...log.matchAll(/"usage":(\{[^{}]*\})/g)].pop();
        if (usage) onUsage(JSON.parse(usage[1]));
        if (code !== 0) throw new Error(`codex exited ${code}: ${log.slice(-600)}`);
        onModel(model);
        resolve(JSON.parse(fs.readFileSync(path.join(dir, "out.json"), "utf8")).results);
      } catch (e) { reject(e); }
      finally { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* temp folder */ } }
    });
    child.stdin.on("error", () => {});
    child.stdin.end(prompt);
  });
}

function loadQuestions() {
  return JSON.parse(fs.readFileSync(path.join(ROOT, "data", "categories.json"), "utf8")).flatMap((c) =>
    JSON.parse(fs.readFileSync(path.join(ROOT, "data", c.file), "utf8")).map((q) => ({ ...q, category: c.id })));
}

const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
// checked[id] is "<content hash> <date> <model>". A hash that no longer
// matches means the question was edited after that check.
const parseCheck = (entry) => { const [hash, date, model] = entry.split(" "); return { hash, date, model }; };
const checkedAsIs = (state, q) => !!state.checked[q.id] && parseCheck(state.checked[q.id]).hash === contentHash(q);

const loadState = () => (fs.existsSync(STATE_FILE) ? JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) : { checked: {}, leads: {}, resolved: [] });
const saveState = (state) => fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 1) + "\n");

// Map of id -> content hash, as of a git ref.
function hashesAt(ref) {
  const show = (file) => JSON.parse(execFileSync("git", ["show", `${ref}:${file}`], { cwd: ROOT, maxBuffer: 1 << 28 }).toString());
  return new Map(show("data/categories.json").flatMap((c) => show(`data/${c.file}`).map((q) => [q.id, contentHash(q)])));
}

// Questions that are new or worded differently from `before` (id -> hash).
const changedQuestions = (questions, before) => questions.filter((q) => before.get(q.id) !== contentHash(q));

// The ids a runner was asked for: --ids=a,b, or --since=<commit> for whatever
// changed since then. Undefined means no particular ones.
function idsFrom(flag) {
  // --ids=@<file> reads a comma- or line-separated list, for lists too long for a command line.
  if (flag("ids")) return (flag("ids").startsWith("@") ? fs.readFileSync(flag("ids").slice(1), "utf8") : flag("ids")).split(/[,\s]+/).filter(Boolean);
  if (flag("since")) return changedQuestions(loadQuestions(), hashesAt(flag("since"))).map((q) => q.id);
}

// Another company's model may only see what is already public, so the runners
// leave out every question that isn't pushed exactly as it stands.
function onlyPublic(questions, pushed = hashesAt("origin/main")) {
  const ok = questions.filter((q) => pushed.get(q.id) === contentHash(q));
  if (ok.length < questions.length) console.log(`Left out ${questions.length - ok.length} question(s) not pushed yet`);
  return ok;
}

async function run(opts) {
  claim([STATE_FILE]);
  warnSameModel(provider);
  const state = loadState();
  // Hash order is a stable random sample, so a partial run isn't skewed to one category.
  const matching = onlyPublic(loadQuestions())
    .filter((q) => (opts.ids ? opts.ids.includes(q.id) : opts.category || !SKIPPED_CATEGORIES.includes(q.category)))
    .filter((q) => (!opts.difficulty || q.difficulty === opts.difficulty) && (!opts.category || q.category === opts.category))
    .filter((q) => !checkedAsIs(state, q))
    .sort((a, b) => (sha(a.id) < sha(b.id) ? -1 : 1));
  const todo = matching.slice(0, opts.limit);
  const batches = [];
  for (let i = 0; i < todo.length; i += BATCH) batches.push(todo.slice(i, i + BATCH));
  console.log(`Asking ${provider.model}: ${todo.length} question(s) in ${batches.length} call(s)`);
  const { logEvent } = require("./run-log.js");
  logEvent("run_start", { ...currentProvider(), check: "fact", todo: todo.length });
  let failed = null, done = 0, flaggedTotal = 0;
  const started = Date.now();
  async function worker() {
    while (batches.length && !failed) {
      const batch = batches.shift();
      let results;
      const t0 = Date.now(), used = {};
      try { results = await askModel(buildPrompt(batch), { effort: EFFORT, onUsage: (u) => { for (const k in u) used[k] = (used[k] || 0) + u[k]; } }); }
      catch (e) { failed = e; return; } // probably out of allowance: stop, keep progress
      const byNumber = new Map(results.map((r) => [r.n, r]));
      let leads = 0, skipped = 0;
      batch.forEach((q, i) => {
        const lead = compare(q, byNumber.get(i + 1));
        if (lead === undefined) { skipped++; return; }
        state.checked[q.id] = `${contentHash(q)} ${today()} ${provider.model}`;
        delete state.leads[q.id];
        if (lead) { state.leads[q.id] = lead; leads++; }
      });
      saveState(state);
      done += batch.length - skipped; flaggedTotal += leads;
      const secs = (Date.now() - t0) / 1000, perMin = done / ((Date.now() - started) / 60000);
      logEvent("batch", { done, todo: todo.length, size: batch.length, secs, tokens: used, model: provider.model, totalFlagged: flaggedTotal, perMin });
      console.log(`  ${done}/${todo.length} | this call: ${leads} lead(s)${skipped ? `, ${skipped} skipped` : ""} in ${secs.toFixed(0)}s | ${flaggedTotal} so far | ~${Math.ceil((todo.length - done) / perMin)} min left`);
    }
  }
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  if (failed) { console.error(`Stopped, progress saved: ${failed.message}`); logEvent("stop", { reason: failed.message, kind: failed.kind }); process.exitCode = 1; }
  else logEvent("run_end", { done, flagged: flaggedTotal, left: matching.length - done, mins: +((Date.now() - started) / 60000).toFixed(1), tokens: {} });
  if (done < matching.length) console.log(`${matching.length - done} matching question(s) still unchecked: run again to continue`);
}

function printLeads(showNotes) {
  const state = loadState(), byId = new Map(loadQuestions().map((q) => [q.id, q]));
  for (const lead of Object.values(state.leads).filter((l) => showNotes || l.kind !== "note").sort((a, b) => (a.kind + a.id < b.kind + b.id ? -1 : 1))) {
    const q = byId.get(lead.id);
    if (!q) { console.log(`${lead.kind} ${lead.id}: question no longer exists`); continue; }
    console.log(`${lead.kind} ${lead.id} [${q.category}] ${q.question}\n   ${q.options.map((o) => (o === q.answer ? `*${o}` : o)).join(" | ")}\n   model: ${lead.picked}${lead.also.length ? ` (also: ${lead.also.join("; ")})` : ""} [${lead.confidence}] ${lead.note}`);
  }
}

function resolveLeads(verdict, ids) {
  if (!["real", "false"].includes(verdict) || !ids.length) throw new Error("usage: resolve <real|false> <id> [<id> ...]");
  claim([STATE_FILE]);
  const state = loadState();
  for (const id of ids) {
    if (!state.leads[id]) throw new Error(`no lead for ${id}`);
    state.resolved.push({ ...state.leads[id], verdict, date: today() });
    delete state.leads[id];
  }
  saveState(state);
}

function printStatus() {
  const state = loadState(), leads = [...Object.values(state.leads), ...state.resolved];
  const count = (f) => leads.filter(f).length;
  console.log(`${Object.keys(state.checked).length} checked, ${leads.length} lead(s): ${count((l) => l.verdict === "real")} real, ${count((l) => l.verdict === "false")} false, ${count((l) => !l.verdict)} open`);
  for (const kind of ["mismatch", "also-correct", "note"]) console.log(`  ${kind}: ${count((l) => l.kind === kind)} (${count((l) => l.kind === kind && l.verdict === "real")} real)`);
}

function printCoverage() {
  const state = loadState(), questions = loadQuestions();
  console.log("Current questions, by difficulty:");
  for (const difficulty of DIFFICULTIES) {
    const qs = questions.filter((q) => q.difficulty === difficulty);
    const now = qs.filter((q) => checkedAsIs(state, q)).length, seen = qs.filter((q) => state.checked[q.id]).length;
    console.log(`  ${difficulty}: ${now} of ${qs.length} checked as they stand, ${seen - now} edited since, ${qs.length - seen} never`);
  }
}

function printHistory(id) {
  if (!id) throw new Error("usage: history <id>");
  const state = loadState(), q = loadQuestions().find((x) => x.id === id);
  console.log(q ? `${id}: ${q.question} -> ${q.answer}` : `${id}: not in the current questions`);
  const history = path.join(ROOT, "audit", "history");
  for (const file of [...fs.readdirSync(history).sort().map((f) => path.join(history, f)), path.join(ROOT, "audit", "progress.json")]) {
    const pass = JSON.parse(fs.readFileSync(file, "utf8"));
    for (const c of Object.values(pass.chunks)) if (c.status === "done" && c.ids.includes(id)) console.log(`  audit pass ${pass.pass}, ${String(c.completedAt || "").slice(0, 10)}: reviewed in chunk ${c.chunkId}`);
  }
  if (state.checked[id]) {
    const c = parseCheck(state.checked[id]);
    console.log(`  blind check, ${c.date}, ${c.model}${q && !checkedAsIs(state, q) ? " (question edited since)" : ""}`);
  } else console.log("  blind check: never");
  for (const l of [...state.resolved, ...Object.values(state.leads)].filter((x) => x.id === id)) {
    console.log(`    flagged (${l.kind}): model picked "${l.picked}"${l.also.length ? `, also accepted "${l.also.join('", "')}"` : ""}; ${l.verdict ? `judged ${l.verdict === "real" ? "a real problem" : "a false alarm"} ${l.date}` : "open"}`);
  }
}

// audit/fact-exam.json: questions as they were when a blind check found a wrong
// answer ("mismatch") or a second correct option ("also-correct"), with the
// fixed versions. A checker should flag the first and leave the second alone.
// Twins never share a call, so the model can't compare them.
async function factExam() {
  const { logEvent } = require("./run-log.js");
  const items = JSON.parse(fs.readFileSync(FACT_EXAM, "utf8"));
  const all = ["bad", "good"].flatMap((side) => items.filter((x) => x[side]).map((x) => ({ ...x[side], id: `${x.id}@${x.commit}-${side}`, side, x })));
  const order = (q) => sha(q.x.id + q.x.commit), half = (q) => (parseInt(order(q)[0], 16) % 2) ^ (q.side === "bad" ? 1 : 0);
  const verdicts = new Map(), usage = {};
  console.log(`Fact exam: ${items.length} past fact errors with their fixes. Caught = faulty version flagged; false alarm = fixed version flagged.`);
  logEvent("exam_start", { ...currentProvider(), check: "fact", questions: all.length });
  for (const h of [0, 1]) {
    const qs = all.filter((q) => half(q) === h).sort((a, b) => (order(a) < order(b) ? -1 : 1));
    for (let i = 0; i < qs.length; i += BATCH) {
      const batch = qs.slice(i, i + BATCH);
      console.log(`  Asking ${provider.model}: part ${h + 1} of 2, ${batch.length} questions...`);
      const t0 = Date.now();
      let results;
      try { results = await askModel(buildPrompt(batch), { effort: EFFORT, onUsage: (u) => { for (const k in u) usage[k] = (usage[k] || 0) + u[k]; } }); }
      catch (e) { logEvent("stop", { reason: e.message, kind: e.kind }); throw e; }
      const byN = new Map(results.map((r) => [r.n, r]));
      batch.forEach((q, j) => verdicts.set(q.id, compare(q, byN.get(j + 1))));
      console.log(`    answered in ${((Date.now() - t0) / 1000).toFixed(0)} s`);
      logEvent("exam_part", { done: verdicts.size, of: all.length, secs: (Date.now() - t0) / 1000 });
    }
  }
  const flagged = (v) => !!v && (v.kind === "mismatch" || v.kind === "also-correct");
  const rows = {};
  for (const x of items) {
    const row = (rows[x.kind] ??= { caught: 0, bad: 0, falseAlarms: 0, good: 0 });
    row.bad++; if (flagged(verdicts.get(`${x.id}@${x.commit}-bad`))) row.caught++;
    if (x.good) { row.good++; if (flagged(verdicts.get(`${x.id}@${x.commit}-good`))) row.falseAlarms++; }
  }
  const skipped = [...verdicts.values()].filter((v) => v === undefined).length;
  console.log(`${provider.model}, fact exam:`);
  for (const [k, x] of Object.entries(rows)) console.log(`  ${k.padEnd(13)} caught ${x.caught} of ${x.bad} · false alarms ${x.falseAlarms} of ${x.good}`);
  if (skipped) console.log(`  ${skipped} answers missing or unreadable (counted as not flagged)`);
  const sum = (k) => Object.values(rows).reduce((n, r) => n + r[k], 0);
  fs.appendFileSync(FACT_VERDICTS, JSON.stringify({ date: today(), ...currentProvider(), batch: BATCH, verdicts: Object.fromEntries([...verdicts].map(([k, v]) => [k, v ? v.kind : v === null ? "none" : "missing"])) }) + "\n");
  logEvent("exam_end", { ...currentProvider(), check: "fact", usd: usage.usd || 0, rows, caught: sum("caught"), of: sum("bad"), falseAlarms: sum("falseAlarms"), good: sum("good"), skipped });
  console.log("tokens", JSON.stringify(usage));
}

// A second blind check by other models (`run --recheck`) keeps its own record per
// model in audit/fact-recheck/<model>.json, so the first check's record stays as it was.
// `judge` has a stronger model weigh every open recheck lead against the stored answer.
const FACT_JUDGE = `Cheaper models answered these multiple-choice trivia questions blind and disagreed with the stored answer (marked *). Most such disagreements are the cheap model's mistake. For each, decide from your knowledge:
real = true only if the stored answer is wrong, or another option is also clearly correct, or the question states something false or out of date. real = false if the stored answer is right and the other options are wrong.
why: under 15 words, naming the fact. Do not run commands or read files. Return every question with its number n.`;
const FACT_JUDGE_SCHEMA = {
  type: "object", additionalProperties: false, required: ["results"],
  properties: { results: { type: "array", items: {
    type: "object", additionalProperties: false, required: ["n", "why", "real"],
    properties: { n: { type: "integer" }, why: { type: "string" }, real: { type: "boolean" } },
  } } },
};
const recheckFiles = () => (fs.existsSync(RECHECK_DIR) ? fs.readdirSync(RECHECK_DIR).filter((f) => f.endsWith(".json")).map((f) => path.join(RECHECK_DIR, f)) : []);

async function judgeRecheck() {
  const { logEvent } = require("./run-log.js");
  claim(recheckFiles());
  const byId = new Map(loadQuestions().map((q) => [q.id, q]));
  const files = recheckFiles().map((f) => ({ f, state: JSON.parse(fs.readFileSync(f, "utf8")) }));
  const claims = new Map(); // id -> what each model said
  for (const { f, state } of files) for (const l of Object.values(state.leads)) {
    const q = byId.get(l.id);
    if (l.kind === "note" || l.judge || !q || !checkedAsIs(state, q)) continue;
    if (!claims.has(l.id)) claims.set(l.id, { q, says: [] });
    claims.get(l.id).says.push(l.kind === "mismatch" ? `picked "${l.picked}"` : `also accepted "${l.also.join('", "')}"`);
  }
  const todo = [...claims.values()];
  console.log(`Judging ${todo.length} recheck lead(s) with ${provider.model}`);
  logEvent("judge_start", { ...currentProvider(), check: "fact", todo: todo.length });
  const usage = {}, verdicts = new Map();
  for (let i = 0; i < todo.length; i += 40) {
    const part = todo.slice(i, i + 40);
    const lines = part.map(({ q, says }, j) => `${j + 1}. [${q.category}] ${q.question} (${shownOptions(q).map((o) => (o === q.answer ? `*${o}` : o)).join(" | ")}) CHALLENGE: ${[...new Set(says)].join("; ")}`);
    const res = await askModel([FACT_JUDGE, ...lines].join("\n"), { schema: FACT_JUDGE_SCHEMA, effort: "medium", onUsage: (u) => { for (const k in u) usage[k] = (usage[k] || 0) + u[k]; } });
    const byN = new Map(res.map((x) => [x.n, x]));
    part.forEach(({ q }, j) => { const v = byN.get(j + 1); if (v) verdicts.set(q.id, { model: provider.model, real: v.real, why: v.why.trim(), date: today() }); });
    for (const { f, state } of files) { for (const [id, v] of verdicts) if (state.leads[id] && !state.leads[id].judge) state.leads[id].judge = v; fs.writeFileSync(f, JSON.stringify(state, null, 1) + "\n"); }
    console.log(`  ${Math.min(i + 40, todo.length)}/${todo.length} judged · ${[...verdicts.values()].filter((v) => v.real).length} real so far · $${(usage.usd || 0).toFixed(3)}`);
  }
  const real = [...verdicts.values()].filter((v) => v.real).length;
  logEvent("judge_end", { ...currentProvider(), check: "fact", judged: verdicts.size, real, doubted: verdicts.size - real, usd: usage.usd || 0 });
}

function printRecheckLeads() {
  const byId = new Map(loadQuestions().map((q) => [q.id, q])), seen = new Map();
  for (const f of recheckFiles()) for (const l of Object.values(JSON.parse(fs.readFileSync(f, "utf8")).leads)) {
    if (l.kind === "note") continue;
    const e = seen.get(l.id) || { l, models: [] }; e.models.push(path.basename(f, ".json")); seen.set(l.id, e);
  }
  for (const { l, models } of [...seen.values()].sort((a, b) => ((b.l.judge?.real ? 1 : 0) - (a.l.judge?.real ? 1 : 0)) || (a.l.id < b.l.id ? -1 : 1))) {
    const q = byId.get(l.id); if (!q) continue;
    console.log(`${l.judge ? (l.judge.real ? "REAL" : "doubt") : "open"} ${l.id} [${q.difficulty}] ${q.question}\n   ${q.options.map((o) => (o === q.answer ? `*${o}` : o)).join(" | ")}\n   ${models.join(", ")}: ${l.kind === "mismatch" ? l.picked : "also " + l.also.join("; ")}${l.judge ? ` || judge: ${l.judge.why}` : ""}`);
  }
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const flag = (name) => (rest.find((a) => a.startsWith(`--${name}=`)) || "").split("=")[1];
  if (flag("provider")) { useProvider(flag("provider"), flag("model"), { loose: rest.includes("--loose") }); BATCH = 80; }
  if (flag("batch")) BATCH = Number(flag("batch"));
  if (flag("effort")) EFFORT = flag("effort");
  if (flag("parallel")) PARALLEL = Number(flag("parallel")); // the runner allows 2 at once on the Flash-Lites
  if (rest.includes("--recheck")) { fs.mkdirSync(RECHECK_DIR, { recursive: true }); STATE_FILE = path.join(RECHECK_DIR, `${provider.model.replace(/[\/:]/g, "_")}.json`); } // qwen/qwen3.8-27b -> qwen_qwen3.8-27b.json
  if (["run", "exam", "judge"].includes(command)) require("./run-log.js").teeConsole();
  if (command === "exam") await factExam();
  else if (command === "judge") await judgeRecheck();
  else if (command === "recheck-leads") printRecheckLeads();
  else if (command === "recheck-resolve") {
    const [verdict, ...ids] = rest.filter((a) => !a.startsWith("--"));
    if (!["real", "false"].includes(verdict) || !ids.length) throw new Error("usage: recheck-resolve <real|false> <id> ...");
    claim(recheckFiles());
    for (const f of recheckFiles()) {
      const state = JSON.parse(fs.readFileSync(f, "utf8"));
      for (const id of ids) if (state.leads[id]) { state.resolved.push({ ...state.leads[id], verdict, date: today() }); delete state.leads[id]; }
      fs.writeFileSync(f, JSON.stringify(state, null, 1) + "\n");
    }
  }
  else if (command === "run") {
    const limit = Number(flag("limit") || 500);
    if (!Number.isInteger(limit) || limit < 1) throw new Error("--limit must be a positive whole number");
    await run({ difficulty: flag("difficulty"), category: flag("category"), ids: idsFrom(flag), limit });
  } else if (command === "leads") printLeads(rest.includes("--notes"));
  else if (command === "resolve") resolveLeads(rest[0], rest.slice(1));
  else if (command === "status") { printStatus(); printCoverage(); }
  else if (command === "history") printHistory(rest[0]);
  else throw new Error("usage: second-opinion.js run|leads|resolve|status|history|exam|judge|recheck-leads|recheck-resolve (see the top of this file)");
}

if (require.main === module) main().catch((e) => { console.error(e.message); process.exit(1); });

module.exports = { SKIPPED_CATEGORIES, FACT_JUDGE, FACT_JUDGE_SCHEMA, STATE_FILE, MODEL, askModel, tooBig, usageMeter, codexCommand, useProvider, currentProvider, freeAgentScript, loadState, checkedAsIs, loadQuestions, hashesAt, onlyPublic, changedQuestions, idsFrom, sha, today, buildPrompt, compare, shownOptions, contentHash };
