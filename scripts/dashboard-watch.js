#!/usr/bin/env node
// Watches the dashboard and the run log, and prints ONE line for each thing
// worth acting on: a page error or broken value on the dashboard, a run that
// failed, stopped, split or skipped a batch, a live run gone quiet, and each
// run's start and end. Made for Claude Code's Monitor tool (every printed line
// is a notification), so it stays quiet while all is well and reports each
// problem once.
//
//   node scripts/dashboard-watch.js [port=8795] [--every=20] [--shots=<folder>]
//
// --shots saves a screenshot when the page shows a problem, for a closer look.

const path = require("path");
const { readEvents } = require("./run-log.js");

const args = process.argv.slice(2);
const PORT = Number(args.find((a) => /^\d+$/.test(a)) || 8795);
const opt = (k, d) => (args.find((a) => a.startsWith(`--${k}=`)) || "").split("=").slice(1).join("=") || d;
const EVERY_MS = Number(opt("every", 20)) * 1000, SHOTS = opt("shots", ""), QUIET_MS = 4 * 60 * 1000;
const URL = `http://localhost:${PORT}/`;

const said = new Set();
let stopping = false; // a page load cut short by Ctrl+C is not a dashboard problem
const say = (key, text) => { if (stopping || said.has(key)) return; said.add(key); console.log(`${new Date().toLocaleTimeString()} ${text}`); };
const short = (s, n = 160) => String(s || "").replace(/\s+/g, " ").slice(0, n);

// Text on the page that only a bug would put there.
const BROKEN = [/\bNaN\b/, /\bundefined\b/, /\[object Object\]/, /\bInfinity\b/, /not reachable/];

async function checkPage(page) {
  const errors = [];
  const onError = (e) => errors.push(e.message || String(e));
  const onConsole = (m) => { if (m.type() === "error") errors.push(m.text()); };
  page.on("pageerror", onError); page.on("console", onConsole);
  try {
    await page.goto(URL, { timeout: 15000 });
    await page.waitForTimeout(2500); // first data fetch and render
    // Question text (open flags) and printed output can contain such words honestly: leave them out.
    const text = await page.evaluate(() => { const c = document.body.cloneNode(true); c.querySelectorAll("#flags, #out, script, style").forEach((el) => el.remove()); return c.innerText; });
    for (const e of errors) say(`pageerr:${e}`, `PAGE ERROR: ${short(e)}`);
    for (const re of BROKEN) {
      const m = text.match(new RegExp(`.{0,60}${re.source}.{0,60}`));
      if (m) {
        let shot = "";
        if (SHOTS) { shot = path.join(SHOTS, `dashboard-problem-${Date.now()}.png`); await page.screenshot({ path: shot, fullPage: true }); }
        say(`text:${re.source}:${m[0]}`, `PAGE SHOWS "${re.source.replace(/\\b/g, "")}": ...${short(m[0], 120)}...${shot ? ` (screenshot ${shot})` : ""}`);
      }
    }
  } catch (e) {
    say(`load:${short(e.message, 60)}`, `DASHBOARD DIDN'T LOAD: ${short(e.message)}`);
  } finally { page.off("pageerror", onError); page.off("console", onConsole); }
}

function checkLog(startedAt) {
  const events = readEvents(20000).filter((e) => e.type !== "out" || e.stream === "err");
  const runs = new Map();
  for (const e of events) { if (!runs.has(e.run)) runs.set(e.run, []); runs.get(e.run).push(e); }
  const all = readEvents(20000);
  for (const [id, evs] of runs) {
    const start = evs.find((e) => ["run_start", "exam_start", "judge_start"].includes(e.type));
    if (!start) continue;
    const what = `${{ exam_start: "exam", judge_start: "judging" }[start.type] || { "dupe-hunt": "duplicate hunt", "grade-difficulty": "grading", "vet-draft": "draft vetting", "draft-from-article": "question drafting" }[start.tool] || (start.check === "fact" ? "fact recheck" : "read")} on ${start.model}`;
    const recent = (e) => new Date(e.ts) >= startedAt;
    if (recent(start)) say(`start:${id}`, `STARTED ${what}${start.todo ? `: ${start.todo} questions` : ""}`);
    for (const e of evs.filter(recent)) {
      if (e.type === "stop") say(`stop:${id}:${e.ts}`, `STOPPED ${what}: ${short(e.reason)}`);
      if (e.type === "error") say(`err:${id}:${e.ts}`, `FAILED ${what}: ${short(e.message)}`);
      if (e.type === "skip") say(`skip:${id}:${e.ts}`, `SKIPPED ${e.size} questions in ${what}: ${short(e.reason)}`);
      if (e.type === "split") say(`split:${id}:${e.ts}`, `SPLIT a batch of ${e.size} in ${what}: ${short(e.reason, 100)}`);
      if (e.type === "run_end") say(`end:${id}`, `FINISHED ${what}: ${e.done} read, ${e.flagged} flagged, ${e.left} still unread, ${e.mins} min${e.tokens?.usd ? `, $${e.tokens.usd.toFixed(3)}` : ""}`);
      if (e.type === "exam_end") say(`end:${id}`, `FINISHED ${what}: caught ${e.caught} of ${e.of}, ${e.falseAlarms} false alarms${e.usd ? `, $${e.usd.toFixed(3)}` : ""}`);
      if (e.type === "judge_end") say(`end:${id}`, `FINISHED judging with ${e.model}: ${e.judged} flags, ${e.real} real, ${e.doubted} doubted${e.usd ? `, $${e.usd.toFixed(3)}` : ""}`);
      if (e.type === "confirm") say(`confirm:${id}`, `SECOND LOOK in ${what}: ${e.kept} kept, ${e.dropped} dropped`);
    }
    // A live run that has printed nothing for a while.
    const ended = evs.some((e) => ["run_end", "exam_end", "judge_end", "stop", "error"].includes(e.type));
    let alive = false; try { process.kill(start.pid, 0); alive = true; } catch (e) { alive = e.code === "EPERM"; }
    const last = all.filter((e) => e.run === id).pop();
    // Windows reuses process ids: a run silent for over 45 min (longer than any call's time limit) is gone.
    if (last && Date.now() - new Date(last.ts) > 45 * 60 * 1000) alive = false;
    if (!ended && alive && last && Date.now() - new Date(last.ts) > Math.max(QUIET_MS, (start.timeoutS || 0) * 1000 + 60000)) { // a call may use its whole time limit
      say(`quiet:${id}:${last.ts}`, `QUIET: ${what} has logged nothing for ${Math.round((Date.now() - new Date(last.ts)) / 60000)} min (last: ${short(last.text || last.type, 80)})`);
    }
    if (!ended && !alive && recent(start)) say(`vanished:${id}`, `ENDED WITHOUT A SUMMARY: ${what} (its process is gone)`);
  }
}

async function main() {
  const { chromium } = require("playwright");
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
  const startedAt = new Date(Date.now() - 60 * 1000); // report what happened just before, too
  console.log(`${new Date().toLocaleTimeString()} Watching ${URL} and the run log every ${EVERY_MS / 1000} s`);
  const stop = async () => { stopping = true; await browser.close().catch(() => {}); process.exit(0); };
  process.on("SIGINT", stop); process.on("SIGTERM", stop);
  for (;;) {
    try { checkLog(startedAt); } catch (e) { say(`watcherr:${short(e.message, 60)}`, `WATCHER PROBLEM reading the log: ${short(e.message)}`); }
    await checkPage(page);
    await new Promise((r) => setTimeout(r, EVERY_MS));
  }
}

main().catch((e) => { console.log(`WATCHER STOPPED: ${e.message}`); process.exit(1); });
