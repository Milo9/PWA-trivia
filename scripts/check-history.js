// The cumulative record of every check, for the dashboard: what each check
// looks for, how much of the current bank it covers, what it flagged and how
// much of that was real. Read from the audit files; nothing here is logged
// separately, so it can't drift from them. Also the bank's size by day, from git.

const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const { loadQuestions, contentHash } = require("./second-opinion.js");
const { loadState: loadQualityState, readAsIs } = require("./quality-read.js");

const ROOT = path.join(__dirname, "..");
const AUDIT = path.join(ROOT, "audit");
const readJson = (f, fallback) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch (e) { return fallback; } };
const lastDate = (dates) => dates.filter(Boolean).sort().pop() || null;
const short = (m) => String(m || "?").replace(/^.*\//, "").replace(/:free$/, "");

// Hash-checked records ("<hash> <date> <model>"): how many current questions they cover, by model.
function coverage(checked, questions, parse) {
  const by = {}, dates = [];
  for (const q of questions) {
    const e = checked[q.id];
    if (!e) continue;
    const { hash, date, model } = parse(e);
    if (hash !== contentHash(q)) continue;
    by[model] = (by[model] || 0) + 1; dates.push(date);
  }
  return { by, covered: Object.values(by).reduce((a, b) => a + b, 0), last: lastDate(dates) };
}
const plain = (e) => { const [hash, date, model] = e.split(" "); return { hash, date, model }; };

function summary() {
  const questions = loadQuestions(), total = questions.length, ids = new Set(questions.map((q) => q.id)), rows = [];
  const tally = (list) => ({ flagged: list.length, real: list.filter((l) => l.verdict === "real").length });

  // 1. The audit passes: a model read every question in chunks against the full checklist.
  for (const f of [...fs.readdirSync(path.join(AUDIT, "history")).sort().map((x) => path.join(AUDIT, "history", x)), path.join(AUDIT, "progress.json")]) {
    const p = readJson(f, null);
    if (!p) continue;
    const chunks = Object.values(p.chunks), done = chunks.filter((c) => c.status === "done");
    rows.push({ group: "Audit passes", check: `Pass ${p.pass}`, what: "every rule in the checklist, chunk by chunk", by: "Codex",
      covered: done.reduce((n, c) => n + c.ids.length, 0), of: total,
      flagged: done.reduce((n, c) => n + (Number(c.issuesFound) || 0), 0), real: null, last: (p.completedAt || lastDate(done.map((c) => String(c.completedAt || "").slice(0, 10)))) || p.startedAt,
      note: `read then, before later edits and cuts${p.completedAt ? "" : `; ${done.length} of ${chunks.length} chunks`}` });
  }

  // 2. Blind fact checks: answer without seeing the key; a disagreement is a lead.
  const so = readJson(path.join(AUDIT, "second-opinion.json"), { checked: {}, leads: {}, resolved: [] });
  const soCov = coverage(so.checked, questions, plain), soT = tally(so.resolved.filter((l) => l.kind !== "note"));
  rows.push({ group: "Facts", check: "Blind answer", what: "wrong key, a second true option", by: Object.keys(soCov.by).map(short).join(", "), covered: soCov.covered, of: total, ...soT, last: soCov.last, open: Object.keys(so.leads).length });
  const rdir = path.join(AUDIT, "fact-recheck");
  for (const f of fs.existsSync(rdir) ? fs.readdirSync(rdir).filter((x) => x.endsWith(".json")) : []) {
    const s = readJson(path.join(rdir, f), { checked: {}, leads: {}, resolved: [] }), cov = coverage(s.checked, questions, plain);
    rows.push({ group: "Facts", check: "Blind answer, again", what: "same check, another model; Sonnet judges", by: short(f.replace(/\.json$/, "")), covered: cov.covered, of: total,
      ...tally(s.resolved.filter((l) => l.kind !== "note")), last: cov.last, open: Object.values(s.leads).filter((l) => l.kind !== "note").length });
  }

  // 3. The quality read: badly made, not wrong.
  const qr = loadQualityState(), qrBy = {}, qrDates = [];
  for (const q of questions) if (readAsIs(qr, q)) { const [, , date, model] = qr.checked[q.id].split(" "); qrBy[model] = (qrBy[model] || 0) + 1; qrDates.push(date); }
  const qrReal = qr.resolved.filter((l) => l.verdict === "real").length, qrFalse = qr.resolved.filter((l) => l.verdict === "false").length;
  rows.push({ group: "Quality", check: "Quality read", what: "giveaways, weak options, garbled, dated", by: Object.entries(qrBy).sort((a, b) => b[1] - a[1]).map(([m, c]) => `${short(m)} ${c.toLocaleString()}`).join(" · "),
    covered: Object.values(qrBy).reduce((a, b) => a + b, 0), of: total, flagged: qr.resolved.length, real: qrReal, last: lastDate(qrDates), open: Object.keys(qr.leads).length,
    note: `${qrFalse} false, ${qr.resolved.length - qrReal - qrFalse} dropped on a second look` });

  // 4. Repeats: by shared wording (repeats.js), and by meaning (dupe-hunt.js).
  const ok = readJson(path.join(AUDIT, "repeats-ok.json"), {});
  rows.push({ group: "Repeats", check: "Shared wording", what: "the same fact asked twice", by: "repeats.js (local)", covered: total, of: total, flagged: null, real: null, last: null,
    note: `${Object.keys(ok).length.toLocaleString()} pairs read and kept as different facts` });
  const dh = readJson(path.join(AUDIT, "dupe-hunt.json"), null);
  if (dh) {
    const byModel = {};
    for (const [k, e] of Object.entries(dh.checked)) { const m = k.includes("|") ? k.split("|")[0] : e.split(" ")[2]; byModel[m] = (byModel[m] || 0) + 1; }
    const pairs = [...dh.done, ...Object.keys(dh.leads)], cut = dh.done.filter((p) => p.split(" ").some((id) => !ids.has(id))).length;
    rows.push({ group: "Repeats", check: "Same meaning", what: "repeats worded differently", by: Object.entries(byModel).map(([m, c]) => `${short(m)} ${c} groups`).join(" · "),
      covered: null, of: total, flagged: pairs.length, real: cut, last: lastDate(Object.values(dh.checked).map((e) => e.split(" ")[1])), open: Object.keys(dh.leads).length, note: "real = one of the pair cut" });
  }

  // 5. Difficulty: the grade the app uses, and second graders.
  const grades = readJson(path.join(AUDIT, "difficulty.json"), {}), gBy = {}, gDates = [];
  for (const q of questions) {
    const e = grades[q.id]; if (!e) continue;
    const [hash, , date, model] = e.split(" ");
    if (hash !== contentHash(q)) continue;
    const who = model.startsWith("middle:") ? "middle of 3" : short(model);
    gBy[who] = (gBy[who] || 0) + 1; gDates.push(date);
  }
  const noIdea = Object.values(readJson(path.join(AUDIT, "no-idea.json"), {})).filter((v) => !String(v).startsWith("removed")).length;
  rows.push({ group: "Difficulty", check: "Grade the app uses", what: "how many casual players would know it", by: Object.entries(gBy).sort((a, b) => b[1] - a[1]).map(([m, c]) => `${m} ${c.toLocaleString()}`).join(" · "),
    covered: Object.values(gBy).reduce((a, b) => a + b, 0), of: total, flagged: null, real: null, last: lastDate(gDates), note: `${noIdea} set to Expert by a player's 🤷` });
  const gdir = path.join(AUDIT, "difficulty-recheck");
  for (const f of fs.existsSync(gdir) ? fs.readdirSync(gdir).filter((x) => x.endsWith(".json")) : []) {
    const s = readJson(path.join(gdir, f), {}), cov = coverage(s, questions, (e) => { const [hash, , date, model] = e.split(" "); return { hash, date, model }; });
    rows.push({ group: "Difficulty", check: "Second grader", what: "a grade to compare against", by: short(f.replace(/\.json$/, "")), covered: cov.covered, of: total, flagged: null, real: null, last: cov.last });
  }
  return { total, rows };
}

// The bank's size at the end of each day it changed (categories.json counts),
// and lines changed in the question files. Files hold one question per line
// since 2026-09-18, so from then on added/cut/edited are counts of questions.
function bankHistory() {
  const git = (...a) => execFileSync("git", a, { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 26 });
  const lastOfDay = new Map();
  for (const line of git("log", "--format=%h %ad", "--date=short", "--", "data/categories.json").trim().split("\n")) {
    const [h, d] = line.split(" ");
    if (!lastOfDay.has(d)) lastOfDay.set(d, h); // newest first, so the first seen is the day's last
  }
  const days = new Map();
  for (const [date, h] of lastOfDay) {
    let size = null;
    try { size = JSON.parse(git("show", `${h}:data/categories.json`)).reduce((n, c) => n + (c.questionCount || 0), 0); } catch (e) { /* older layout */ }
    days.set(date, { date, size, added: 0, cut: 0, edited: 0, commits: 0 });
  }
  let day = null;
  for (const line of git("log", "--numstat", "--format=@%ad", "--date=short", "--since=2026-09-19", "--", "data/questions").split("\n")) {
    if (line.startsWith("@")) { day = line.slice(1); if (!days.has(day)) days.set(day, { date: day, size: null, added: 0, cut: 0, edited: 0, commits: 0 }); days.get(day).commits++; continue; }
    const m = line.match(/^(\d+)\t(\d+)\t/);
    if (!m || !day) continue;
    const add = +m[1], del = +m[2], d = days.get(day);
    d.edited += Math.min(add, del); d.added += Math.max(0, add - del); d.cut += Math.max(0, del - add);
  }
  return [...days.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
}

module.exports = { summary, bankHistory };

if (require.main === module) {
  const s = summary();
  for (const r of s.rows) console.log(`${r.group} | ${r.check} | ${r.by} | ${r.covered ?? "–"}/${r.of} | flagged ${r.flagged ?? "–"} real ${r.real ?? "–"} | ${r.last || ""} ${r.note || ""}`);
  for (const d of bankHistory().slice(-8)) console.log(d);
}
