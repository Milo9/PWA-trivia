#!/usr/bin/env node
// Checks the dashboard page against a made-up run log: npm run dashboard-check [--shots=<folder>]
// Two runs at once (a draft and a judge), one that failed, one stopped by a busy model and one that
// ended with work left must all be visible, and the layout must hold at each screen width. The
// bank's figures are the real ones, so the tables have their real size. No model calls, and the
// real run log isn't touched.

const fs = require("fs");
const os = require("os");
const path = require("path");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dash-"));
process.env.RUN_LOG = path.join(dir, "runs.jsonl"); // before the modules below read it
const { runsNow, coverage, history } = require("./dashboard.js");

const SHOTS = (process.argv.find((a) => a.startsWith("--shots=")) || "").slice(8);
const DEAD = 99999999, now = Date.now();
const problems = [];
const check = (ok, what) => { if (!ok) problems.push(what); };

function writeLog() {
  const events = [], add = (min, run, pid, type, more) => events.push({ ts: new Date(now - min * 60000).toISOString(), run, pid, type, ...more });
  const out = (min, run, pid, text) => add(min, run, pid, "out", { stream: "out", text });
  // Older finished runs, so Recent runs is as long as on a real day.
  for (let i = 0; i < 30; i++) {
    add(900 - i * 10, `old${i}`, DEAD, "run_start", { tool: "quality-read", name: "gemini", model: "gemini-3.1-flash-lite", todo: 80 });
    add(898 - i * 10, `old${i}`, DEAD, "batch", { done: 80, todo: 80, totalFlagged: 2, secs: 60, tokens: { input: 9000, output: 900 } });
    add(897 - i * 10, `old${i}`, DEAD, "run_end", { name: "gemini", model: "gemini-3.1-flash-lite", done: 80, flagged: 2, left: 0, mins: 3 });
  }
  add(400, "exam", DEAD, "exam_start", { name: "gemini", model: "gemini-3.1-flash-lite", questions: 99 });
  add(390, "exam", DEAD, "exam_end", { name: "gemini", model: "gemini-3.1-flash-lite", caught: 38, of: 50, falseAlarms: 4, good: 49 });
  add(300, "died", DEAD, "run_start", { tool: "grade-difficulty", name: "gemini", model: "gemma-4-31b-it", todo: 500 });
  add(290, "died", DEAD, "batch", { done: 100, todo: 500, totalFlagged: 0, secs: 80, tokens: {} });
  add(200, "failed", DEAD, "run_start", { tool: "quality-read", name: "nvidia", model: "qwen/qwen4-35b-a3b", todo: 91 });
  add(199, "failed", DEAD, "error", { message: "a script error" });
  add(30, "busy", DEAD, "run_start", { tool: "quality-read", name: "gemini", model: "gemini-3.8-flash", todo: 91 });
  add(20, "busy", DEAD, "stop", { kind: "unavailable", reason: "free-agent unavailable: HTTP 503: This model is currently experiencing high demand." });
  add(12, "draft", process.pid, "run_start", { tool: "draft-from-article", name: "nvidia", model: "nvidia/nemotron-3.5-super-vl-120b-a12b", timeoutS: 600, todo: 55 });
  for (let i = 1; i <= 9; i++) {
    out(12 - i, "draft", process.pid, `Asking nemotron: subject ${i}, a fairly long title that has to wrap in the narrow column...`);
    out(11.6 - i, "draft", process.pid, "answered in 30 s");
    add(11.5 - i, "draft", process.pid, "batch", { done: i, todo: 55, totalFlagged: 1, secs: 30, tokens: { input: 4000, output: 1500 } });
  }
  add(3, "judge", process.pid, "judge_start", { name: "claude", model: "claude-sonnet-5-6", timeoutS: 180, todo: 34 });
  out(2, "judge", process.pid, "Asking claude-sonnet-5-6: 34 flags...");
  fs.writeFileSync(process.env.RUN_LOG, events.map((e) => JSON.stringify(e)).join("\n") + "\n");
}

const reset = new Date(now + 5 * 3600000).toISOString();
const models = (names, limit) => Object.fromEntries(names.map((m, i) => [m, { calls: 10 + i, ok: 9, limit_per_day: limit, left: limit && limit - 10 - i }]));
const usage = {
  local: { models: [], ramFreeGb: 12, ramTotalGb: 32, gpu: null },
  gemini: { resets_at: reset, models: models(["gemini-3.1-flash-lite", "gemini-3.5-flash-lite", "gemini-3.8-flash", "gemini-3.6-flash", "gemma-4-31b-it"], 500) },
  openrouter: { resets_at: reset, account: { used: 50, limit_per_day: 50, left: 0 } },
  groq: { models: models(["openai/gpt-oss-120b", "openai/gpt-oss-20b"], 100) },
  nvidia: { models: models(["nvidia/nemotron-3.5-super-vl-120b-a12b", "qwen/qwen4-35b-a3b"], null) },
  claude: { resets_at: reset, spend: { usd_today: 0.12, usd_month: 3.4, cap_per_day: 5, cap_per_month: 50, month_resets_at: reset } },
  codex: { usedPercent: 40, resetsAt: now + 9e8, plan: "plus" },
};

// Runs in the page: what is wrong with the layout, as sentences.
function layoutProblems() {
  const bad = [], main = document.querySelector("main");
  const boxes = [...main.children].filter((el) => el.offsetHeight).map((el) => ({ el, id: el.id, r: el.getBoundingClientRect() }));
  if (document.documentElement.scrollWidth > innerWidth) bad.push(`the page is ${document.documentElement.scrollWidth - innerWidth} px too wide`);
  boxes.forEach((a, i) => boxes.slice(i + 1).forEach((b) => {
    if (Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left) > 1 && Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top) > 1) bad.push(`#${a.id} and #${b.id} overlap`);
  }));
  for (const { el, id, r } of boxes) {
    const inside = [...el.children].filter((c) => c.offsetHeight).map((c) => c.getBoundingClientRect().bottom);
    const empty = r.bottom - Math.max(r.top, ...inside);
    if (empty > 80) bad.push(`#${id} has ${Math.round(empty)} px of empty space at its bottom`);
    if (el.scrollWidth > el.clientWidth + 1 && (innerWidth >= 1900 || getComputedStyle(el).overflowX !== "auto")) bad.push(`#${id}'s content is wider than its box`);
  }
  // Empty bands between the boxes of the left columns (the output column is a tall one of its own).
  const left = boxes.filter((b) => b.id !== "outsec" || innerWidth < 1400).sort((a, b) => a.r.top - b.r.top);
  let floor = left[0].r.bottom;
  for (const b of left.slice(1)) { if (b.r.top - floor > 40) bad.push(`${Math.round(b.r.top - floor)} px of nothing above #${b.id}`); floor = Math.max(floor, b.r.bottom); }
  const out = document.getElementById("out"), css = getComputedStyle(out);
  if (css.scrollbarWidth !== "none") bad.push("the output has a scrollbar of its own");
  if (innerWidth >= 1400 && document.getElementById("outsec").getBoundingClientRect().bottom > innerHeight + 1) bad.push("the output column runs off the screen");
  return bad;
}

async function main() {
  writeLog();
  const state = JSON.stringify({ now: new Date().toISOString(), ...runsNow(), usage, coverage: coverage(), history: history() });
  const page = fs.readFileSync(path.join(__dirname, "dashboard.html"), "utf8");
  const browser = await require("playwright").chromium.launch();
  try {
    await Promise.all([[2560, 1440], [1920, 1080], [1400, 900], [430, 932]].map(async ([width, height]) => {
      const tab = await browser.newPage({ viewport: { width, height } }), at = `${width} px: `;
      tab.on("pageerror", (e) => check(false, `${at}page error: ${e.message}`));
      await tab.route("**/*", (r) => (r.request().url().endsWith("/api/state") ? r.fulfill({ contentType: "application/json", body: state }) : r.fulfill({ contentType: "text/html", body: page })));
      await tab.goto("http://dashboard.test/");
      await tab.waitForFunction(() => document.querySelector("#timeline svg"), null, { timeout: 15000 });
      const text = async (id) => (await tab.locator(id).innerText()).toLowerCase();
      const running = await text("#run"), recent = await text("#history"), waiting = await text("#timers"), output = await text("#outsec");
      check((await text("#status")).includes("2 runs"), `${at}the header doesn't say that 2 runs are live`);
      check(await tab.locator("#run .run").count() === 2, `${at}both live runs should have a panel`);
      check(running.includes("drafting questions"), `${at}the drafting run isn't under Running now`);
      check(running.includes("judging quality flags"), `${at}the judge run isn't under Running now`);
      check(output.includes("2 runs"), `${at}the output doesn't cover both runs`);
      check(await tab.locator("#run .run:has(.now .state)").count() === 2, `${at}each live run should show its call in flight`);
      check(recent.includes("failed"), `${at}the failed run isn't in Recent runs`);
      check(recent.includes("no summary"), `${at}the run that died isn't in Recent runs`);
      check(waiting.includes("gemini-3.8-flash"), `${at}the busy model isn't under Waiting to retry`);
      check(waiting.includes("unfinished") && waiting.includes("400 left"), `${at}the run that died with work left isn't under Waiting to retry`);
      check(!/\bnan\b|undefined|\[object|infinity/.test(running + recent + waiting + await text("#usage")), `${at}a broken value is on the page`);
      for (const p of await tab.evaluate(layoutProblems)) check(false, at + p);
      if (SHOTS) await tab.screenshot({ path: path.join(SHOTS, `dashboard-${width}.png`) });
    }));
  } finally { await browser.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  for (const p of problems) console.log(`PROBLEM ${p}`);
  console.log(problems.length ? `${problems.length} problem(s)` : "Dashboard OK at 4 widths");
  process.exitCode = problems.length ? 1 : 0;
}

main().catch((e) => { console.error(e.message); process.exit(1); });
