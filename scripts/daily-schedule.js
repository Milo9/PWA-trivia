#!/usr/bin/env node
// Keeps data/daily.json: the Daily Challenge's questions per date, so phones on
// different builds play the same ones. Picking them on the phone from its own
// question bank made a week-old build share only 6 to 10 of the 10 (2026-12-23).
//
// A day in the file never changes, with one exception: a question that left the
// bank, or became Expert, is replaced in that day by the next one in line, of the
// level that day's mix (DAILY_MIX in game-logic.js) is short of.
// New days are added only when fewer than MIN_LEFT are left, not at every ship,
// because a changed file is an app update for every phone. A date past the end
// (no ship for months) is picked by the phone, as before.
//
// `npm run stamp` (so also `ship`) runs this. `node scripts/daily-schedule.js [days]` prints
// the coming days.

const fs = require("fs");
const path = require("path");
const L = require("../game-logic.js");

const ROOT = path.join(__dirname, "..");
const FILE = path.join(ROOT, "data", "daily.json");
const DAYS = 60, MIN_LEFT = 20, KEEP_PAST = 7;

function loadSchedule() {
  return fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, "utf8")) : {};
}

// One day per line, so a diff shows which days changed.
function formatSchedule(schedule) {
  const dates = Object.keys(schedule).sort();
  return `{\n${dates.map((d) => `${JSON.stringify(d)}:${JSON.stringify(schedule[d])}`).join(",\n")}\n}\n`;
}

const localDate = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

// `categories` carry their questions, each with its category. Returns the new schedule
// and what was done to it.
function refreshSchedule(schedule, categories, today) {
  const home = new Map(categories.flatMap((c) => L.filterByDifficulty(c.questions, "any").map((q) => [q.id, c.id])));
  const byId = new Map(categories.flatMap((c) => c.questions.map((q) => [q.id, q])));
  const used = new Set(Object.values(schedule).flat().map((e) => e[1])); // no question twice in the days listed
  const next = {}, replaced = [];
  // A phone east of here is already in tomorrow, one west of here still in yesterday.
  const from = L.shiftDate(today, -1);
  for (const date of Object.keys(schedule).sort()) {
    const entries = schedule[date];
    if (date < from || entries.every(([cat, id]) => home.get(id) === cat)) { next[date] = entries; continue; }
    const day = [];
    for (const [cat, id] of entries) {
      if (home.has(id)) { day.push([home.get(id), id]); continue; } // it may have moved to another category
      const category = categories.find((c) => c.id === cat);
      const kept = [...entries.filter((e) => home.has(e[1])), ...day.filter((e) => !entries.some((x) => x[1] === e[1]))].map((e) => byId.get(e[1]));
      const short = (level) => L.DAILY_MIX[level] - kept.filter((q) => q.difficulty === level).length;
      const want = Object.keys(L.DAILY_MIX).sort((a, b) => short(b) - short(a))[0];
      const free = category ? L.dailyRanked(category.questions, date).filter((q) => ![...entries, ...day].some((e) => e[1] === q.id)) : [];
      const unused = free.filter((q) => !used.has(q.id));
      const other = unused.find((q) => q.difficulty === want && !L.clashesWithAny(q, kept)) || unused[0] || free[0];
      if (other) { day.push([cat, other.id]); used.add(other.id); }
      replaced.push({ date, id, by: other && other.id });
    }
    next[date] = day;
  }
  const dates = Object.keys(next).sort(), last = dates[dates.length - 1] || L.shiftDate(from, -1);
  let added = 0;
  if (last < L.shiftDate(today, MIN_LEFT)) {
    for (const date of dates) if (date < L.shiftDate(today, -KEEP_PAST)) delete next[date];
    const end = L.shiftDate(today, DAYS), playable = categories.filter((c) => L.filterByDifficulty(c.questions, "any").length);
    for (let date = last < from ? from : L.shiftDate(last, 1); date <= end; date = L.shiftDate(date, 1), added++) {
      next[date] = L.dailyRound(L.dailyCategories(playable, date), date, used).map((q) => [q.category, q.id]);
      for (const [, id] of next[date]) used.add(id);
    }
  }
  return { schedule: next, replaced, added };
}

// What is wrong with the days still to be played, as text for `validate`.
function scheduleProblems(schedule, categories, today) {
  const home = new Map(categories.flatMap((c) => L.filterByDifficulty(c.questions, "any").map((q) => [q.id, c.id])));
  const size = L.DAILY_CATEGORY_COUNT * L.DAILY_PER_CATEGORY, out = [];
  for (const [date, entries] of Object.entries(schedule)) {
    if (date < L.shiftDate(today, -1)) continue;
    if (entries.length !== size || new Set(entries.map((e) => e[1])).size !== size) out.push(`${date} doesn't have ${size} different questions`);
    for (const [cat, id] of entries) if (home.get(id) !== cat) out.push(`${date}: ${id} is no longer a playable ${cat} question`);
  }
  return out;
}

function loadBank() {
  return JSON.parse(fs.readFileSync(path.join(ROOT, "data", "categories.json"), "utf8")).map((c) =>
    ({ ...c, questions: JSON.parse(fs.readFileSync(path.join(ROOT, "data", c.file), "utf8")).map((q) => ({ ...q, category: c.id })) }));
}

// Returns true if the file changed.
function updateScheduleFile(today = localDate()) {
  const before = fs.existsSync(FILE) ? fs.readFileSync(FILE, "utf8") : "";
  const { schedule, replaced, added } = refreshSchedule(loadSchedule(), loadBank(), today);
  for (const r of replaced) console.log(`Daily ${r.date}: ${r.id} is gone or Expert now, ${r.by || "nothing"} takes its place`);
  if (added) console.log(`Daily Challenge: ${added} day(s) added, up to ${Object.keys(schedule).sort().pop()}`);
  const after = formatSchedule(schedule);
  if (after === before.replace(/\r\n/g, "\n")) return false;
  fs.writeFileSync(FILE, after);
  return true;
}

function main() {
  const days = Number(process.argv[2]) || 7, byId = new Map(loadBank().flatMap((c) => c.questions.map((q) => [q.id, q]))), schedule = loadSchedule();
  for (let i = 0; i < days; i++) {
    const date = L.shiftDate(localDate(), i);
    console.log(`${date}  #${L.dailyNumber(date)}${schedule[date] ? "" : "  not scheduled"}`);
    for (const [cat, id] of schedule[date] || []) { const q = byId.get(id); console.log(`  ${(q ? q.difficulty : "gone").padEnd(7)} ${id} (${cat}): ${q ? `${q.question} => ${q.answer}` : ""}`); }
  }
}

if (require.main === module) main();
module.exports = { FILE, refreshSchedule, scheduleProblems, formatSchedule, updateScheduleFile, loadSchedule, localDate };
