#!/usr/bin/env node
// Scores combinations of saved exam runs (audit/exam-verdicts.jsonl), with no
// new model calls: could several cheap passes stand in for one good one?
//
//   node scripts/exam-combos.js [--top=20] [--max-false=6]
//
// For each run it uses the first-read verdicts (before the model's own second
// look), since in a combination a stronger model would do the second look.
// Ways to combine:
//   any   a question is flagged if any run in the group flagged it
//   2+    flagged by at least two runs in the group
//   A + B:broken   any, but B's flags count only when it called the question
//         broken (unclear/options/ages/offensive), not a giveaway
// Scored like the exam: flaws caught (of 50, length flaws left out, they are
// the word rules' job) and false alarms on the repaired versions (of 49).

const fs = require("fs");
const path = require("path");

const AUDIT = path.join(__dirname, "..", "audit");
const BROKEN = new Set(["unclear", "options", "ages", "offensive"]);

function load() {
  const items = JSON.parse(fs.readFileSync(path.join(AUDIT, "exam.json"), "utf8")).filter((x) => x.flaw !== "giveaway-length");
  const file = path.join(AUDIT, "exam-verdicts.jsonl");
  // A run's first read and its final verdicts can be separate lines (the final one only if the second look finished).
  const runs = (fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []).filter((r) => r.firstRead);
  const seen = {};
  for (const r of runs) { seen[r.model] = (seen[r.model] || 0) + 1; r.label = `${r.model.replace(/^.*\//, "").replace(/:free$/, "")} #${seen[r.model]}`; }
  return { items, runs };
}

// flagged(key) -> boolean, for "<id>@<commit>-<bad|good>" keys.
function score(items, flagged) {
  let caught = 0, falseAlarms = 0, good = 0;
  for (const x of items) {
    if (flagged(`${x.id}@${x.commit}-bad`)) caught++;
    if (x.good) { good++; if (flagged(`${x.id}@${x.commit}-good`)) falseAlarms++; }
  }
  return { caught, of: items.length, falseAlarms, good };
}

const flags = (run, key, onlyBroken) => { const f = run.firstRead[key]; return !!f && f !== "none" && (!onlyBroken || BROKEN.has(f)); };

function combos(runs) {
  const out = runs.map((r) => ({ name: r.label, flagged: (k) => flags(r, k) }));
  const n = runs.length;
  for (let mask = 1; mask < 1 << n; mask++) {
    const group = runs.filter((_, i) => mask & (1 << i));
    if (group.length < 2 || group.length > 4) continue;
    const names = group.map((r) => r.label).join(" + ");
    out.push({ name: `any of ${names}`, flagged: (k) => group.some((r) => flags(r, k)) });
    if (group.length >= 3) out.push({ name: `2+ of ${names}`, flagged: (k) => group.filter((r) => flags(r, k)).length >= 2 });
  }
  for (const a of runs) for (const b of runs) {
    if (a === b || a.model === b.model) continue;
    out.push({ name: `${a.label} + ${b.label}:broken`, flagged: (k) => flags(a, k) || flags(b, k, true) });
  }
  return out;
}

function main() {
  const args = process.argv.slice(2), flag = (k, d) => Number((args.find((a) => a.startsWith(`--${k}=`)) || "").split("=")[1] || d);
  const { items, runs } = load();
  if (!runs.length) return console.log("No saved exam runs yet: run `quality-read.js exam` first.");
  console.log(`${runs.length} saved runs: ${runs.map((r) => `${r.label} (${r.date})`).join(", ")}\n`);
  console.log("Single runs, first read (before any second look):");
  for (const r of runs) { const s = score(items, (k) => flags(r, k)); console.log(`  ${r.label.padEnd(34)} caught ${s.caught} of ${s.of} · false alarms ${s.falseAlarms} of ${s.good}`); }
  const maxFalse = flag("max-false", 6), top = flag("top", 20);
  const scored = combos(runs).map((c) => ({ ...c, ...score(items, c.flagged) })).filter((c) => c.falseAlarms <= maxFalse)
    .sort((a, b) => b.caught - a.caught || a.falseAlarms - b.falseAlarms);
  console.log(`\nBest ${top} with at most ${maxFalse} false alarms (single runs and combinations):`);
  for (const c of scored.slice(0, top)) console.log(`  caught ${String(c.caught).padStart(2)} · false ${String(c.falseAlarms).padStart(2)}  ${c.name}`);
}

if (require.main === module) main();
module.exports = { load, score, combos };
