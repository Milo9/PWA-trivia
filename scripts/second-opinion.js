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

const ROOT = path.join(__dirname, "..");
const STATE_FILE = path.join(ROOT, "audit", "second-opinion.json");
const MODEL = "gpt-6-luna";
const BATCH = 50, PARALLEL = 1, TIMEOUT_MS = 180_000;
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
  if (name === "codex") provider = { name, model: model || MODEL };
  else if (name === "gemini") provider = { name, model: model || GEMINI_MODEL, loose };
  // Free models only (ids ending in :free); the runner refuses any other before sending.
  else if (name === "openrouter") { if (!model) throw new Error("--model=<id>:free is required for openrouter"); provider = { name, model, loose }; }
  // claude: the Claude API through the free-agent runner, paid from the plan's monthly API credit,
  // capped by the runner ($2 a day, $50 a month). claude-cli: the Claude Code command line, which
  // spends the plan's session allowance instead.
  else if (name === "claude") provider = { name, model: model || "claude-haiku-5-5" };
  else if (name === "claude-cli") provider = { name, model: model || "claude-haiku-5-5" };
  else throw new Error(`unknown provider ${name}: codex, gemini, openrouter, claude or claude-cli`);
}
const currentProvider = () => ({ ...provider });
const askModel = (prompt, opts = {}) =>
  (provider.name === "codex" ? askCodex(prompt, opts) : provider.name === "claude-cli" ? askClaude(prompt, opts) : askFreeAgent(prompt, opts));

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
    "--timeout", String(TIMEOUT_MS / 1000 - 10), ...(provider.model.startsWith("gemma") ? [] : ["--thinking", thinkingFor(effort)])]; // Gemma has no thinking setting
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
      if (!answer.ok) return reject(Object.assign(new Error(`free-agent ${answer.error}: ${answer.message}${answer.resets_at ? `; resets ${answer.resets_at}` : ""}`), { kind: answer.error }));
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

function askCodex(prompt, { schema = SCHEMA, effort = "medium", onUsage = () => {}, onModel = () => {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "second-opinion-"));
  fs.writeFileSync(path.join(dir, "schema.json"), JSON.stringify(schema));
  // shell: codex is a .cmd on Windows. Every argument is a fixed string.
  const command = `codex exec -m ${MODEL} -c model_reasoning_effort=${effort} ${LOCKDOWN} --skip-git-repo-check --json --output-schema schema.json -o out.json -`;
  return new Promise((resolve, reject) => {
    const child = spawn(command, { cwd: dir, shell: true });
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
        onModel(MODEL);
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
  if (flag("ids")) return flag("ids").split(",");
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
  console.log(`${todo.length} question(s) in ${batches.length} call(s)`);
  let failed = null, done = 0;
  async function worker() {
    while (batches.length && !failed) {
      const batch = batches.shift();
      let results;
      try { results = await askModel(buildPrompt(batch)); }
      catch (e) { failed = e; return; } // probably out of allowance: stop, keep progress
      const byNumber = new Map(results.map((r) => [r.n, r]));
      let leads = 0, skipped = 0;
      batch.forEach((q, i) => {
        const lead = compare(q, byNumber.get(i + 1));
        if (lead === undefined) { skipped++; return; }
        state.checked[q.id] = `${contentHash(q)} ${today()} ${MODEL}`;
        delete state.leads[q.id];
        if (lead) { state.leads[q.id] = lead; leads++; }
      });
      saveState(state);
      done += batch.length - skipped;
      console.log(`  ${done} checked; this call: ${leads} lead(s)${skipped ? `, ${skipped} skipped` : ""}`);
    }
  }
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  if (failed) { console.error(`Stopped, progress saved: ${failed.message}`); process.exitCode = 1; }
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

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const flag = (name) => (rest.find((a) => a.startsWith(`--${name}=`)) || "").split("=")[1];
  if (command === "run") {
    const limit = Number(flag("limit") || 500);
    if (!Number.isInteger(limit) || limit < 1) throw new Error("--limit must be a positive whole number");
    await run({ difficulty: flag("difficulty"), category: flag("category"), ids: idsFrom(flag), limit });
  } else if (command === "leads") printLeads(rest.includes("--notes"));
  else if (command === "resolve") resolveLeads(rest[0], rest.slice(1));
  else if (command === "status") { printStatus(); printCoverage(); }
  else if (command === "history") printHistory(rest[0]);
  else throw new Error("usage: second-opinion.js run|leads|resolve|status|history (see the top of this file)");
}

if (require.main === module) main().catch((e) => { console.error(e.message); process.exit(1); });

module.exports = { MODEL, askModel, useProvider, currentProvider, freeAgentScript, loadState, checkedAsIs, loadQuestions, hashesAt, onlyPublic, changedQuestions, idsFrom, sha, today, buildPrompt, compare, shownOptions, contentHash };
