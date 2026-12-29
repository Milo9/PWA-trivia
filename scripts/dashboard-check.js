#!/usr/bin/env node
// Checks the dashboard page against a made-up run log: npm run dashboard-check [--shots=<folder>]
// Two runs at once (a draft and a judge), one that failed, one stopped by a busy model and one that
// ended with work left must all be visible, and the layout must hold at each screen width. The
// bank's figures are the real ones, so the tables have their real size. No model calls, and the
// real run log isn't touched. --page=<file> checks another copy of the page.

const fs = require("fs");
const os = require("os");
const path = require("path");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dash-"));
process.env.RUN_LOG = path.join(dir, "runs.jsonl"); // before the modules below read it
const { runsNow, coverage, history } = require("./dashboard.js");

const SHOTS = (process.argv.find((a) => a.startsWith("--shots=")) || "").slice(8);
const PAGE = (process.argv.find((a) => a.startsWith("--page=")) || "").slice(7) || path.join(__dirname, "dashboard.html");
// The page area of the screen the dashboard is watched on (3840x2160 at 175 %, Firefox maximized, 12-hour clock).
const USER_SCREEN = [2194, 1073];
const DEAD = 99999999, now = Date.now();
const problems = [];
const check = (ok, what) => { if (!ok) problems.push(what); };

function writeLog() {
  const events = [], add = (min, run, pid, type, more) => events.push({ ts: new Date(now - min * 60000).toISOString(), run, pid, type, ...more });
  const out = (min, run, pid, text) => add(min, run, pid, "out", { stream: "out", text });
  // Older finished runs, so Recent runs is as long as on a real day.
  for (let i = 0; i < 30; i++) {
    const tool = i % 2 && i < 27 ? "dupe-hunt" : "quality-read";
    add(900 - i * 10, `old${i}`, DEAD, "run_start", { tool, name: "gemini", model: "gemini-3.1-flash-lite", todo: 80 });
    add(898 - i * 10, `old${i}`, DEAD, "batch", { done: 80, todo: 80, totalFlagged: 2, secs: 60, tokens: { input: 9000, output: 900 } });
    add(897 - i * 10, `old${i}`, DEAD, "run_end", { name: "gemini", model: "gemini-3.1-flash-lite", done: 80, flagged: 2, left: 0, mins: 3 });
  }
  add(400, "exam", DEAD, "exam_start", { name: "gemini", model: "gemini-3.1-flash-lite", questions: 99 });
  add(390, "exam", DEAD, "exam_end", { name: "gemini", model: "gemini-3.1-flash-lite", caught: 38, of: 50, falseAlarms: 4, good: 49 });
  add(380, "optexam", DEAD, "exam_start", { tool: "option-check", check: "options", name: "gemini", model: "gemini-helium", questions: 45 });
  add(376, "optexam", DEAD, "exam_part", { done: 45, of: 45, secs: 60 });
  add(375, "optexam", DEAD, "exam_end", { check: "options", name: "gemini", model: "gemini-helium", caught: 18, of: 23, falseAlarms: 0, good: 22 });
  add(300, "died", DEAD, "run_start", { tool: "grade-difficulty", name: "gemini", model: "gemma-4-31b-it", todo: 500 });
  add(290, "died", DEAD, "batch", { done: 100, todo: 500, totalFlagged: 0, secs: 80, tokens: {} });
  add(200, "failed", DEAD, "run_start", { tool: "quality-read", name: "nvidia", model: "qwen/qwen4-35b-a3b", todo: 91 });
  add(199, "failed", DEAD, "error", { message: "a script error" });
  add(30, "busy", DEAD, "run_start", { tool: "quality-read", name: "gemini", model: "gemini-3.8-flash", todo: 91 });
  add(20, "busy", DEAD, "stop", { kind: "unavailable", reason: "free-agent unavailable: HTTP 503: This model is currently experiencing high demand." });
  add(60, "daily", DEAD, "run_start", { tool: "quality-read", name: "groq", model: "openai/gpt-oss-120b", todo: 40 });
  add(55, "daily", DEAD, "stop", { kind: "unavailable", reason: "daily limit reached, try again in 3h20m" });
  add(12, "draft", process.pid, "run_start", { tool: "draft-from-article", name: "nvidia", model: "nvidia/nemotron-3.5-super-vl-120b-a12b", timeoutS: 600, todo: 55 });
  for (let i = 1; i <= 9; i++) {
    out(12 - i, "draft", process.pid, `Asking nemotron: subject ${i}, a fairly long title that has to wrap in the narrow column...`);
    out(11.6 - i, "draft", process.pid, "answered in 30 s");
    add(11.5 - i, "draft", process.pid, "batch", { done: i, todo: 55, totalFlagged: 1, secs: 30, tokens: { input: 4000, output: 1500 } });
  }
  add(3, "judge", process.pid, "judge_start", { name: "claude", model: "claude-sonnet-5-6", timeoutS: 180, todo: 34 });
  out(2, "judge", process.pid, "Asking claude-sonnet-5-6: 34 flags...");
  out(1, "judge", process.pid, "runner: HTTP 504, retrying in 5s"); // sent long ago: not waiting any more
  fs.writeFileSync(process.env.RUN_LOG, events.map((e) => JSON.stringify(e)).join("\n") + "\n");
}

const reset = new Date(now + 5 * 3600000).toISOString();
const models = (names, limit) => Object.fromEntries(names.map((m, i) => [m, { calls: 10 + i, ok: 9, limit_per_day: limit, left: limit && limit - 10 - i }]));
// A real day's Gemini use: three models well used, two hardly (those fold into one line).
const gemini = models(["gemini-3.1-flash-lite", "gemini-3.5-flash-lite", "gemini-3.8-flash", "gemini-3.6-flash", "gemma-4-31b-it"], 500);
Object.values(gemini).slice(0, 3).forEach((v, i) => { v.calls = v.ok = 300 - 90 * i; v.left = 500 - v.calls; });
const usage = {
  local: { models: [], ramFreeGb: 12, ramTotalGb: 32, gpu: null },
  gemini: { resets_at: reset, models: gemini },
  openrouter: { resets_at: reset, account: { used: 50, limit_per_day: 50, left: 0 } },
  // One model whose last answer said "none left" two days ago (all back by now), one that said so 12 hours ago.
  groq: { models: Object.fromEntries([["openai/gpt-oss-120b", 48], ["openai/gpt-oss-20b", 12]].map(([m, h]) => [m, { calls: 0, ok: 0, limit_per_day: 100, left: 100, groq_said: { requests_per_day: 100, requests_left: 0, full_again_in_s: 86400, at: new Date(now - h * 3600000).toISOString() } }])) },
  nvidia: { models: models(["nvidia/nemotron-3.5-super-vl-120b-a12b", "qwen/qwen4-35b-a3b"], null) },
  claude: { resets_at: reset, spend: { usd_today: 0.12, usd_month: 3.4, cap_per_day: 5, cap_per_month: 50, month_resets_at: reset } },
  codex: { usedPercent: 40, resetsAt: now + 9e8, plan: "plus" },
};

// Runs in the page: what is wrong with the layout, as sentences.
function layoutProblems() {
  const bad = [];
  const boxes = [...document.querySelectorAll("main section, #recsum")].filter((el) => el.offsetHeight).map((el) => ({ el, id: el.id, r: el.getBoundingClientRect() }));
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
  // Empty bands between the boxes left of the output, which is a tall column of its own.
  const left = boxes.filter((b) => b.id !== "outsec" || innerWidth < 1400).sort((a, b) => a.r.top - b.r.top);
  let floor = left[0].r.bottom;
  for (const b of left.slice(1)) { if (b.r.top - floor > 40) bad.push(`${Math.round(b.r.top - floor)} px of nothing above #${b.id}`); floor = Math.max(floor, b.r.bottom); }
  const out = document.getElementById("out"), css = getComputedStyle(out);
  if (css.scrollbarWidth !== "none") bad.push("the output has a scrollbar of its own");
  if (innerWidth >= 1400 && document.getElementById("outsec").getBoundingClientRect().bottom > innerHeight + 1) bad.push("the output column runs off the screen");
  return bad;
}

// Runs the page's own healthOf() on made-up runs: minutes since the last batch, tries that failed since, minutes since the last line.
function healthProblems(page) {
  const src = ["const dur = ", "function healthOf"].map((s) => { const i = page.indexOf(s); return page.slice(i, s.startsWith("const") ? page.indexOf("\n", i) : page.indexOf("\n}\n", i) + 2); }).join("\n");
  const healthOf = new Function(src + "; return healthOf;")(), nowMs = 1e12, ev = (min, type, more) => ({ ts: new Date(nowMs - min * 60000).toISOString(), type, ...more });
  const level = (batchAgo, tries, lineAgo) => { const start = ev(60, "run_start", { timeoutS: 600 });
    return healthOf({ start, events: [start, ev(batchAgo + 4, "batch", { secs: 200 }), ev(batchAgo, "batch", { secs: 200 }), ...Array(tries).fill(ev(lineAgo, "out", { text: "runner: HTTP 504, retrying in 5s" })), ev(lineAgo, "out", { text: "x" })] }, { now: new Date(nowMs).toISOString() }).level; };
  return [["a normal wait", 0, [3, 1, 1]], ["a run with 3 tries that recovers", 0, [9, 3, 1]], ["a late batch", 1, [13, 2, 1]], ["4 failed tries in a row", 2, [9, 4, 1]], ["no batch for 20 min", 2, [20, 1, 1]], ["silence past the time limit", 2, [12, 0, 12]]]
    .filter(([, want, a]) => level(...a) !== want).map(([what, want, a]) => `the header calls ${what} level ${level(...a)}, not ${want}`);
}

// The console's keys, on the made-up runs with 120 lines more, on the screen it is used on.
async function consoleProblems(browser, page, state) {
  const bad = [], ok = (what, yes) => { if (!yes) bad.push(`console: ${what}`); };
  const context = await browser.newContext({ viewport: { width: USER_SCREEN[0], height: USER_SCREEN[1] }, locale: "en-CA", permissions: ["clipboard-read", "clipboard-write"] }), tab = await context.newPage(); context.setDefaultTimeout(5000);
  tab.on("pageerror", (e) => ok(`page error: ${e.message}`, false));
  try {
  const s = JSON.parse(state), line = (secsAgo, text, stream = "out", run = "draft") => ({ ts: new Date(now - secsAgo * 1000).toISOString(), run, pid: process.pid, type: "out", stream, text });
  const LONG = "free-agent unavailable: no answer within --timeout (590 s); the model may still have been working (probably counted by the provider): use a smaller batch, less thinking or a longer --timeout: splitting 100 in half";
  for (let i = 0; i < 120; i++) s.events.push(line(140 - i, `plain line ${i}`));
  s.events.push(line(19, LONG, "err"), line(18, '<img src=x onerror="document.title=1"> tag', "err"));
  let asked = "";
  await tab.route("**/*", (r) => { const u = r.request().url(); if (u.includes("/api/output")) { asked = u; return r.fulfill({ contentType: "application/json", body: JSON.stringify({ lines: [line(9000, "an old line", "out", "old7")], more: false }) }); }
    return r.fulfill(u.endsWith("/api/state") ? { contentType: "application/json", body: JSON.stringify(s) } : { contentType: "text/html", body: page }); });
  await tab.goto("http://dashboard.localhost/"); await tab.waitForFunction(() => document.querySelectorAll(".ln").length > 100);
  const foot = () => tab.locator("#outmode").innerText(), count = () => tab.locator(".ln:not([hidden])").count(), key = (k) => tab.keyboard.press(k), all = await count();
  const add = async (text) => { s.events.push(line(10 - (add.n = (add.n || 0) + 1) / 100, text)); await tab.evaluate(() => tick()); };
  const atEnd = () => tab.evaluate(() => { const b = document.getElementById("out"); return b.scrollHeight - b.scrollTop - b.clientHeight < 30; });
  ok("doesn't start at the newest line, following", (await atEnd()) && (await foot()).startsWith("FOLLOW"));
  ok("log text became a tag", (await tab.locator("#lines img").count()) === 0);
  // Lines are added, not redrawn: a text selection survives a new line.
  await tab.evaluate(() => { const el = [...document.querySelectorAll(".ln .x")].at(-3); getSelection().selectAllChildren(el); window.kept = el; });
  const chosen = await tab.evaluate(() => String(getSelection())); await add("new one");
  ok("a new line loses the text selection", chosen.length > 5 && (await tab.evaluate(() => String(getSelection()) && window.kept.isConnected && String(getSelection()))) === chosen);
  await tab.evaluate(() => getSelection().removeAllRanges());
  // Follow
  await key("f"); await add("while paused 1"); await add("while paused 2");
  ok("f doesn't pause", (await foot()).startsWith("PAUSED") && !(await atEnd())); ok("the pill doesn't count new lines", (await tab.locator("#tolast").innerText()).includes("2 new lines"));
  await key("G"); ok("G doesn't go to the newest and follow", (await atEnd()) && (await foot()).startsWith("FOLLOW") && !(await tab.locator("#tolast").isVisible()));
  await tab.locator("#out").hover(); await tab.mouse.wheel(0, -400); await tab.waitForTimeout(150); ok("scrolling up doesn't pause", (await foot()).startsWith("PAUSED"));
  await tab.mouse.wheel(0, 2000); await tab.waitForTimeout(150); ok("scrolling back down doesn't follow again", (await foot()).startsWith("FOLLOW"));
  await key("g"); ok("g doesn't go to the top", await tab.evaluate(() => document.getElementById("out").scrollTop === 0)); await key("G");
  // Search
  const type = async (text, char = "/") => { await key(char); await tab.keyboard.type(text); await key("Enter"); };
  await key("/"); await tab.keyboard.type("LINE 1"); await key("Escape"); ok("Esc in the prompt keeps the search", (await tab.locator("#lines mark").count()) === 0);
  await type("plain line 11\\d"); ok(`a pattern search shows "${await foot()}"`, (await foot()).includes("10 of 10") && (await tab.locator("#lines mark").count()) === 10);
  await key("n"); ok("n doesn't go to the older match", (await tab.locator(".ln.sel").innerText()).includes("plain line 118")); await key("N"); ok("N doesn't go back", (await tab.locator(".ln.sel").innerText()).includes("plain line 119"));
  await key("Escape"); ok("Esc doesn't clear the search", (await tab.locator("#lines mark").count()) === 0); await type("line ("); ok("a broken pattern isn't taken as text", (await foot()).includes("as plain text")); await key("Escape"); await key("Escape");
  await type("onerror="); ok("a match inside log text became a tag", (await tab.locator("#lines img").count()) === 0 && (await tab.locator("#lines mark").count()) === 1);
  await type("--timeout"); ok("search misses the full message behind a short line", (await foot()).includes("1 of 1"));
  // The line as printed
  await key("Enter"); ok("Enter doesn't show the printed line", (await tab.locator(".ln .raw").innerText()).includes("use a smaller batch")); await key("Enter"); ok("Enter doesn't close it again", (await tab.locator(".ln .raw").count()) === 0);
  await key("y"); ok("y doesn't copy the selected line", (await tab.evaluate(() => navigator.clipboard.readText())).includes("use a smaller batch")); await key("Escape"); await key("Escape");
  // Filters
  await key("1"); const one = await count(); await key("2"); const two = await count(); await key("0"); ok(`1, 2 and 0 show ${one}, ${two} and ${await count()} lines`, one > two && two > 0 && one + two === (await count()));
  await key("e"); const few = await count(); ok(`e shows ${few} lines`, few === 2 && (await foot()).includes("problems")); await key("Escape");
  await type("grep plain line 5", ":"); ok(":grep doesn't filter", (await count()) === 11); await type("last 4", ":"); ok(":last doesn't cut", (await count()) === 4); await type("reset", ":"); ok(":reset doesn't bring all lines back", (await count()) === all + 3);
  await type("12", "/"); ok("a digit typed in the prompt changed the filter", (await count()) === all + 3); await key("Escape"); await key("Escape");
  // Time column, runs, help, full window
  const lastTime = () => tab.locator(".ln .t").last().innerText(); await key("t"); ok("t doesn't show gaps", (await lastTime()).startsWith("+")); await key("t"); ok("t doesn't show time into the run", /^\d:\d\d:\d\d$/.test(await lastTime())); await key("t");
  await key("?"); ok("? doesn't show the keys", (await tab.locator("#outpop").innerText()).includes("older match")); if (SHOTS) await tab.screenshot({ path: path.join(SHOTS, "console-keys.png") }); await key("Escape"); ok("Esc doesn't close the keys", !(await tab.locator("#outpop").isVisible()));
  await type("runs", ":"); ok(":runs lists no runs", (await tab.locator("#outpop .pick").count()) > 5); await tab.locator("#outpop .pick[data-run=old7]").click(); await tab.waitForTimeout(200);
  ok("an older run's output isn't fetched", asked.includes("runs=old7") && (await count()) === 1); await key("Escape"); ok("Esc doesn't leave the older run", (await count()) === all + 3);
  await key("z"); const size = await tab.locator("#outsec").boundingBox(); ok("z doesn't fill the window", size.width === USER_SCREEN[0] && size.height === USER_SCREEN[1] && (await atEnd())); await key("Escape"); ok("Esc doesn't leave the full window", (await tab.locator("#outsec").boundingBox()).width < 700);
  ok("a command that doesn't exist says nothing", (await type("rm x", ":"), (await foot()).includes('no command "rm"')));
  // A run that printed more than the page is sent: o loads the rest above, once.
  const long = { ...s, events: [...s.events.filter((e) => e.type !== "out"), ...Array.from({ length: 400 }, (_, i) => line(100 - i / 10, `long line ${i}`))] }, more = await context.newPage(); let before = "";
  await more.route("**/*", (r) => { const u = r.request().url(); if (u.includes("/api/output")) before = new URL(u).searchParams.get("before");
    return r.fulfill(u.includes("/api/output") ? { json: { lines: [line(110, "earlier 1"), line(105, "earlier 2"), long.events.find((e) => e.text === "long line 0")], more: false } } : u.endsWith("/api/state") ? { json: long } : { contentType: "text/html", body: page }); });
  await more.goto("http://dashboard.localhost/"); await more.waitForFunction(() => document.querySelectorAll(".ln").length >= 400);
  ok("no link to earlier output", await more.locator("#older").isVisible()); await more.keyboard.press("o"); await more.waitForTimeout(300);
  ok("o doesn't load the earlier lines, once, at the top", !!before && (await more.locator(".ln").count()) === 402 && (await more.locator(".ln").first().innerText()).includes("earlier 1") && !(await more.locator("#older").isVisible()));
  } catch (e) { ok(`stopped early: ${e.message.split("\n")[0]} (${(e.stack.match(/dashboard-check\.js:(\d+)/) || [])[0]})`, false); }
  await context.close();
  return bad;
}

async function main() {
  writeLog();
  const state = JSON.stringify({ now: new Date().toISOString(), ...runsNow(), usage, coverage: coverage(), history: history() });
  const page = fs.readFileSync(PAGE, "utf8");
  const browser = await require("playwright").chromium.launch();
  try {
    await Promise.all([USER_SCREEN, [2560, 945], [1920, 1080], [1400, 900], [1100, 900], [430, 932]].map(async ([width, height]) => {
      const tab = await browser.newPage({ viewport: { width, height }, locale: "en-CA" }), at = `${width} px: `;
      tab.on("pageerror", (e) => check(false, `${at}page error: ${e.message}`));
      await tab.route("**/*", (r) => (r.request().url().endsWith("/api/state") ? r.fulfill({ contentType: "application/json", body: state }) : r.fulfill({ contentType: "text/html", body: page })));
      await tab.goto("http://dashboard.test/");
      await tab.waitForFunction(() => document.querySelector("#usage table"), null, { timeout: 15000 });
      const text = async (id) => (await tab.locator(id).innerText()).toLowerCase();
      const running = await text("#run"), recent = await text("#history"), waiting = await text("#timers"), flags = await text("#flags"), output = await text("#outsec");
      check((await text("#status")).includes("2 runs"), `${at}the header doesn't say that 2 runs are live`);
      check(await tab.locator("#run .run").count() === 2, `${at}both live runs should have a panel`);
      check(running.includes("drafting questions"), `${at}the drafting run isn't under Running now`);
      check(running.includes("judging quality flags"), `${at}the judge run isn't under Running now`);
      check(output.includes("2 runs"), `${at}the output doesn't cover both runs`);
      check(await tab.locator("#run .run:has(.now .state)").count() === 2, `${at}each live run should show its call in flight`);
      check(recent.includes("failed"), `${at}the failed run isn't in Recent runs`);
      const health = await text("#health");
      check(health.includes("both on track"), `${at}the header should say both runs are on track, not "${health}"`);
      check(/left · ends about (\w+ \d+, )?\d/.test(running), `${at}no finish time beside the time left`);
      check(!/min left/.test(output), `${at}the output still prints a second estimate of the time left`);
      check((waiting.match(/agent: /g) || []).length === 3 && waiting.includes("quality read, 91 left"), `${at}a waiting row doesn't say who acts and on what`);
      check(/4 × quality read · \S+\s+320 done · 8 flagged\s+12 m 00 s/.test(recent), `${at}like runs in a row aren't one line with their time`);
      check(!recent.includes("running"), `${at}a live run is in Recent runs as well as Running now`);
      check(!waiting.includes("claude-sonnet-5-6"), `${at}a retry already sent is still under Waiting to retry`);
      check(/restart or drop[\s\S]*try again in/.test(waiting), `${at}what needs a start isn't above what only needs time`);
      const spend = await text("#usage");
      check(/gpt-oss-20b\s+50\s+50 of 100/.test(spend) && !/gpt-oss-120b/.test(spend), `${at}Groq's calls don't count what has come back`);
      check(/running out\s+openrouter used up/.test(spend), `${at}the used-up allowance isn't named at the top of Calls and spend`);
      check(/gemini-3.1-flash-lite\s+300\s+200 of 500/.test(spend) && spend.includes("2 more hardly used"), `${at}Gemini's used models aren't listed, or the hardly used ones aren't folded`);
      check(recent.includes("no summary"), `${at}the run that died isn't in Recent runs`);
      check(waiting.includes("gemini-3.8-flash"), `${at}the busy model isn't under Waiting to retry`);
      check(waiting.includes("unfinished") && waiting.includes("400 left"), `${at}the run that died with work left isn't under Waiting to retry`);
      check(!/\bnan\b|undefined|\[object|infinity/.test(running + recent + waiting + flags + await text("header") + await text("#usage")), `${at}a broken value is on the page`);
      check(/quality\s+\d/.test(flags) && flags.includes("turned out real"), `${at}the flags card lacks its figures`);
      const questions = JSON.parse(state).coverage.leads.map((l) => l.question).filter(Boolean);
      check(!questions.some((q) => flags.includes(q.toLowerCase())), `${at}the flags card shows question text`);
      for (const p of await tab.evaluate(layoutProblems)) check(false, at + p);
      check(await tab.evaluate(() => { const el = document.querySelector("#history .scroll"); return el.scrollWidth <= el.clientWidth + 1; }), `${at}Recent runs is cut off on the right`);
      // On the screen it is watched on, everything fits with two runs going and three rows waiting.
      if (width === USER_SCREEN[0]) for (const id of ["run", "timers", "usage", "flags", "history", "recsum"]) check(await tab.evaluate((i) => document.getElementById(i).getBoundingClientRect().bottom <= innerHeight, id), `${at}#${id} needs scrolling`);
      if (SHOTS) await tab.screenshot({ path: path.join(SHOTS, `dashboard-${width}.png`), fullPage: width < 1000 });
      // Records opens, draws its graph at the real width, and stays open through a redraw.
      await tab.locator("#recsum").click();
      await tab.waitForFunction(() => document.querySelector("#timeline svg"), null, { timeout: 5000 }).catch(() => {}); // the next check reports it
      await tab.evaluate(() => tick());
      check(await tab.evaluate(() => document.getElementById("records").open && document.querySelector("#timeline svg")?.clientWidth > 0.8 * (document.getElementById("timeline").clientWidth - 40)), `${at}Records closed on a redraw, or its graph is missing or too narrow`);
      for (const p of await tab.evaluate(layoutProblems)) check(false, `${at}Records open: ${p}`);
      if (SHOTS) await tab.screenshot({ path: path.join(SHOTS, `dashboard-${width}-records.png`), fullPage: true });
    }).concat(consoleProblems(browser, page, state).then((list) => list.forEach((p) => check(false, p)))));
  } finally { await browser.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  // The header's verdict on a run that is well, one slow, and three ways to be stuck.
  for (const p of healthProblems(page)) check(false, p);
  for (const p of problems) console.log(`PROBLEM ${p}`);
  console.log(problems.length ? `${problems.length} problem(s)` : "Dashboard OK at 6 widths");
  process.exitCode = problems.length ? 1 : 0;
}

main().catch((e) => { console.error(e.message); process.exit(1); });
