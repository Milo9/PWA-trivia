const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const SCRIPTS = path.join(__dirname, "..", "scripts");
const event = (min, run, pid, type, more = {}) => ({ ts: new Date(Date.now() - min * 60000).toISOString(), run, pid, type, ...more });

test("the dashboard knows every kind of live run, and a dead one", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "runs-")), log = path.join(dir, "runs.jsonl"), dead = 99999999;
  const parent = process.pid; // alive while the child below looks
  const starts = { run_start: "a", exam_start: "b", judge_start: "c" };
  for (const type of Object.keys(starts)) {
    fs.writeFileSync(log, [event(2, "x", parent, type), event(1, "y", dead, type)].map((e) => JSON.stringify(e)).join("\n") + "\n");
    const out = execFileSync(process.execPath, ["-e", `console.log(JSON.stringify(require(${JSON.stringify(path.join(SCRIPTS, "dashboard.js"))}).runsNow()))`], { env: { ...process.env, RUN_LOG: log } });
    const { alive, events } = JSON.parse(out);
    assert.equal(events.length, 2);
    assert.equal(alive[parent], true, `${type}: a live run must show as running`);
    assert.equal(alive[dead], false, `${type}: a dead one must not`);
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test("every script that calls a model logs its start and its output, so it shows on the dashboard", () => {
  const callers = fs.readdirSync(SCRIPTS).filter((f) => f.endsWith(".js")).map((f) => [f, fs.readFileSync(path.join(SCRIPTS, f), "utf8")]).filter(([, s]) => /\baskModel\b/.test(s));
  assert.ok(callers.length >= 6);
  for (const [f, s] of callers) {
    assert.match(s, /"(run|exam|judge)_start"/, `${f} logs no start`);
    assert.match(s, /teeConsole\(\)/, `${f} doesn't copy its output to the log`);
  }
});

test("can-run lists models that can still be called, and says which are busy or in use", () => {
  const { modelsLeft } = require("../scripts/can-run.js");
  const usage = {
    gemini: { models: { out: { left: 0, ok: 5 }, open: { left: 9, ok: 1 }, busy: { left: 8, ok: 1 } } },
    openrouter: { account: { left: 0 }, models: { "m:free": { left: null, ok: 4 } } },
    groq: { models: { g: { left: 100, ok: 1, groq_said: { requests_left: 3 } } } },
    nvidia: { models: { works: { left: null, ok: 2 }, never: { left: null, ok: 0 } } },
    other: { error: "no counter" },
  };
  const events = [event(9, "r", 1, "run_start", { name: "gemini", model: "busy" }), event(5, "r", 1, "stop", { reason: "HTTP 503" })];
  const live = [{ name: "nvidia", model: "works" }], usedUp = [];
  assert.deepEqual(modelsLeft(usage, events, live, Date.now(), usedUp).map((r) => [r.model, r.left, r.note]), [
    ["open", 9, "free"], ["busy", 8, "stopped 5 min ago: busy"], ["g", 3, "free"], ["works", null, "in use now"], ["?", null, "no count: no counter"]]);
  assert.ok(usedUp.includes("gemini out") && usedUp.includes("openrouter m:free") && !usedUp.includes("gemini open"));
});

test("the console's earlier lines: only the runs asked for, the newest up to a time, and whether there are more", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "runs-")), log = path.join(dir, "runs.jsonl");
  const lines = [5, 4, 3, 2, 1].map((min) => event(min, min === 3 ? "other" : "a", 1, "out", { text: `line ${min}` }));
  fs.writeFileSync(log, lines.map((e) => JSON.stringify(e)).join("\n") + "\n");
  const ask = (before, max) => JSON.parse(execFileSync(process.execPath, ["-e", `const r=require(${JSON.stringify(path.join(SCRIPTS, "dashboard.js"))}).olderOutput(["a"],${JSON.stringify(before)},${max});console.log(JSON.stringify([r.lines.map((l)=>l.text),r.more]))`], { env: { ...process.env, RUN_LOG: log } }));
  assert.deepEqual(ask(null, 2), [["line 2", "line 1"], true]);
  assert.deepEqual(ask(lines[3].ts, 9), [["line 5", "line 4", "line 2"], false]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("can-run counts Groq calls that have come back since its last answer", () => {
  const { modelsLeft } = require("../scripts/can-run.js");
  const said = (hoursAgo) => ({ requests_per_day: 100, requests_left: 0, full_again_in_s: 86400, at: new Date(Date.now() - hoursAgo * 3600000).toISOString() });
  const left = (h) => modelsLeft({ groq: { models: { g: { left: 100, ok: 0, groq_said: said(h) } } } }, [], []).map((r) => r.left);
  assert.deepEqual([left(0), left(12), left(48)], [[], [50], [100]]);
});

test("can-run lists the tested OpenRouter models before their first call of the day", () => {
  const { modelsLeft } = require("../scripts/can-run.js");
  const rows = modelsLeft({ openrouter: { account: { left: 50 }, models: {} } }, [], []);
  assert.ok(rows.length >= 2 && rows.every((r) => r.left === 50 && r.note === "free"));
});

test("can-run says what to start: free models only, that suit the work, with calls to spare", () => {
  const { startNow } = require("../scripts/can-run.js");
  const row = (model, left, note = "free") => ({ name: "p", model, left, note });
  const work = [["facts, first", 7, "facts"], ["Wikipedia, read", 9, "read", { "gemini-3.5-flash-lite": 9, "gemini-3.8-flash": 0, "gemini-3.6-flash": 4 }]];
  const got = (rows, not) => startNow(rows, work, not).map((l) => l.replace("START NOW: ", "").split(":")[0]);
  assert.deepEqual(got([row("gemini-3.1-flash-lite", 100), row("gemini-3.6-flash", 9), row("gemini-3.8-flash", 9)]), ["facts, first, 7 questions, on p gemini-3.1-flash-lite", "Wikipedia, read, 4 questions, on p gemini-3.6-flash"]);
  assert.deepEqual(got([row("gemini-3.1-flash-lite", 20), row("gemini-3.6-flash", 9, "in use now"), row("gemma-4-31b-it", 9000)]), []);
  assert.deepEqual(got([row("gemini-3.5-flash-lite", null)], ["facts, first"]), ["Wikipedia, read, 9 questions, on p gemini-3.5-flash-lite"]);
});

test("can-run finds drafts with subjects left", () => {
  const { openDrafts } = require("../scripts/can-run.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "drafts-"));
  fs.writeFileSync(path.join(dir, "a.topics.txt"), "# note\nOne | hint\nTwo\n");
  fs.writeFileSync(path.join(dir, "a.progress.json"), JSON.stringify({ One: [] }));
  fs.writeFileSync(path.join(dir, "b.topics.txt"), "One\n");
  fs.writeFileSync(path.join(dir, "b.progress.json"), JSON.stringify({ One: [] }));
  assert.deepEqual(openDrafts(dir), [{ name: "a", total: 2, left: 1 }]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("a planned run shows until it is due, the latest plan counts, and a dead timer is told apart", () => {
  const { plansNow } = require("../scripts/run-log.js"), at = (min) => new Date(Date.now() + min * 60000).toISOString();
  const plan = (what, min, waiting) => ({ type: "plan", what, at: at(min), waiting });
  const list = plansNow([plan("night", 5, 99999999), plan("night", 60, process.pid), plan("past", -1, process.pid), plan("lost", 60, 99999999), plan("wake-up", 70, null), { type: "out" }]);
  assert.deepEqual(list.map((p) => [p.what, p.waiting]), [["night", true], ["lost", false], ["wake-up", true]]);
});
