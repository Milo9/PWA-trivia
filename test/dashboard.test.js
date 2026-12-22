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
  const live = [{ name: "nvidia", model: "works" }];
  assert.deepEqual(modelsLeft(usage, events, live).map((r) => [r.model, r.left, r.note]), [
    ["open", 9, "free"], ["busy", 8, "stopped 5 min ago: busy"], ["g", 3, "free"], ["works", null, "in use now"], ["?", null, "no count: no counter"]]);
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
