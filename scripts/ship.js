#!/usr/bin/env node
// Bundles the mechanical parts of shipping a change: run the unit tests,
// validate the data, run the browser suites the change can break (see
// browserSuites: about a minute, all at once), bump the visible build number (only when a file the
// phone downloads changed — see shouldBumpBuild), stamp the offline cache
// version (and the per-category question counts), stage everything, commit,
// push. Refuses to stamp or commit if the tree changed while the tests and
// validate ran (see treeFingerprint). Does NOT write the commit message for you —
// that still requires actually understanding the diff, which isn't worth
// scripting away.
//
// Usage: node scripts/ship.js "commit message"
//    or: npm run ship -- "commit message"
//
// For a multi-line commit message, don't pass it as an inline argument:
// on Windows, `npm run` relaunches the script through cmd.exe, whose
// command-line parsing truncates at the first raw newline inside a
// quoted argument, silently dropping everything after the first line.
// Write the message to a file *outside this repo* (`ship` runs
// `git add -A`, so a file left inside the repo gets swept into the
// commit) and pass it instead:
//   node scripts/ship.js --file /path/to/message.txt
//   npm run ship -- --file /path/to/message.txt

const { execFileSync, spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { HASHED_FILES } = require("./stamp-version.js");

const ROOT = path.join(__dirname, "..");
const VERSION_FILE = path.join(ROOT, "version.json");

// Files a phone actually downloads. A ship that touches none of them (docs,
// templates, tooling, audit progress) doesn't bump the build, so phones don't
// get an "update ready" toast for a change they can't see. sw.js and icons/
// aren't in HASHED_FILES but still change what the phone runs.
function isServedPath(p) {
  return (HASHED_FILES.includes(p) && p !== "version.json")
    || p === "sw.js"
    || p === "data/categories.json"
    || p === "data/daily.json"
    || p.startsWith("data/questions/")
    || p.startsWith("icons/");
}

// `porcelain` is `git status --porcelain --untracked-files=all` output, i.e.
// every path that differs from HEAD (staged, unstaged or untracked).
function changedPaths(porcelain) {
  return porcelain.split("\n").filter(Boolean).flatMap((line) =>
    line.slice(3).split(" -> ").map((p) => p.replace(/^"|"$/g, "")));
}

// Bump only for a served change, and only once: version.json already
// differing from HEAD means an earlier ship attempt bumped it and then failed.
function shouldBumpBuild(porcelain) {
  const paths = changedPaths(porcelain);
  return !paths.includes("version.json") && paths.some(isServedPath);
}

// The browser suites that must pass before this change goes out: the app's when a
// phone downloads something new or a suite itself changed, the dashboard's when
// the dashboard did. GitHub Pages publishes main as soon as it is pushed, so this
// is the last stop. They stay local: they need Playwright (`npm install`).
const APP_SUITES = ["visual-check", "reliability-check", "feedback-check"];
function browserSuites(porcelain) {
  const paths = changedPaths(porcelain), out = [];
  if (paths.some((p) => isServedPath(p) || p === "version.json" || p === "scripts/serve.js" || APP_SUITES.some((s) => p === `scripts/${s}.js`))) out.push(...APP_SUITES);
  if (paths.some((p) => /^scripts\/(dashboard.*|check-history\.js|can-run\.js|run-log\.js)$/.test(p))) out.push("dashboard-check");
  return out;
}

// Runs them side by side; resolves to the ones that failed, each with its output.
function runSuites(names) {
  return Promise.all(names.map((name) => new Promise((resolve) => {
    const started = Date.now(), child = spawn(process.execPath, [`scripts/${name}.js`], { cwd: ROOT });
    let output = "";
    for (const s of [child.stdout, child.stderr]) s.on("data", (d) => { output += d; });
    child.on("error", (e) => { output += e.message; });
    child.on("close", (code) => {
      console.log(`${name}: ${code === 0 ? "passed" : "FAILED"} in ${Math.round((Date.now() - started) / 1000)} s`);
      resolve({ name, ok: code === 0, output });
    });
  }))).then((results) => results.filter((r) => !r.ok));
}

function run(cmd, args) {
  console.log(`$ ${cmd} ${args.join(" ")}`);
  execFileSync(cmd, args, { cwd: ROOT, stdio: "inherit" });
}

function git(args) {
  return execFileSync("git", args, { cwd: ROOT }).toString().trimEnd();
}

// The exact tree `git add -A` would commit, built in a throwaway copy of the
// index so the real one is untouched. Taken before the tests and again after
// validate: a file saved in between (another session, the user's editor) was
// never tested and must not ride along. Ship's own writes (bumpVersion, stamp)
// come after the second fingerprint, so they don't trip it.
function treeFingerprint(cwd = ROOT) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ship-index-"));
  const tmpIndex = path.join(tmpDir, "index");
  const realIndex = path.resolve(cwd, execFileSync("git", ["rev-parse", "--git-path", "index"], { cwd }).toString().trim());
  if (fs.existsSync(realIndex)) {
    fs.copyFileSync(realIndex, tmpIndex);
    // Git re-reads a file only if its size or time changed, or if it is no older than the
    // index. A copy with a newer time (Linux; Windows keeps it) hides an edit made right
    // after the last commit: the GitHub check failed on that now and then.
    const at = Math.floor(fs.statSync(realIndex).mtimeMs / 1000);
    fs.utimesSync(tmpIndex, at, at);
  }
  const env = { ...process.env, GIT_INDEX_FILE: tmpIndex };
  try {
    execFileSync("git", ["add", "-A"], { cwd, env, stdio: "ignore" });
    return execFileSync("git", ["write-tree"], { cwd, env }).toString().trim();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function bumpVersion() {
  const data = JSON.parse(fs.readFileSync(VERSION_FILE, "utf8"));
  data.build += 1;
  fs.writeFileSync(VERSION_FILE, JSON.stringify(data, null, 2) + "\n");
  console.log(`Bumped version.json to build ${data.build}`);
}

function push() {
  try {
    run("git", ["push"]);
  } catch (e) {
    console.error("\nCommitted locally, but the push failed. Fix the cause (network/auth) and rerun ship — it pushes unpushed commits even when there's nothing new to commit.");
    process.exit(1);
  }
}

const USAGE =
  'Usage: node scripts/ship.js "commit message"\n' +
  "   or: node scripts/ship.js --file <path-to-message-file>  (for multi-line messages)";

async function main() {
  const args = process.argv.slice(2);
  let message;
  const fileFlagIndex = args.indexOf("--file");
  if (fileFlagIndex !== -1) {
    const filePath = args[fileFlagIndex + 1];
    if (!filePath) {
      console.error(USAGE);
      process.exit(1);
    }
    message = fs.readFileSync(path.resolve(filePath), "utf8").trim();
  } else {
    message = args.join(" ").trim();
  }
  if (!message) {
    console.error(USAGE);
    process.exit(1);
  }

  // First, so new grades and 🤷 marks reach the question files before ship looks
  // at what changed.
  run("node", ["scripts/stamp-version.js"]);
  const pendingChanges = git(["status", "--porcelain", "--untracked-files=all"]);
  if (!pendingChanges.trim()) {
    // A previous ship may have committed and then failed to push.
    let unpushed = 0;
    try {
      unpushed = Number(git(["rev-list", "--count", "@{u}..HEAD"]));
    } catch (e) {
      // no upstream configured — nothing we can push to
    }
    if (unpushed > 0) {
      console.log(`Working tree is clean, but ${unpushed} commit(s) haven't been pushed yet.`);
      push();
      console.log("\nShipped.");
      process.exit(0);
    }
    console.log("Nothing to ship — working tree is already clean.");
    process.exit(0);
  }

  const treeAtStart = treeFingerprint();

  try {
    run("node", ["--test"]);
  } catch (e) {
    console.error("\nUnit tests failed — fix them before shipping.");
    process.exit(1);
  }

  try {
    run("node", ["scripts/validate.js"]);
  } catch (e) {
    console.error("\nValidation failed — fix the errors above before shipping.");
    process.exit(1);
  }

  const suites = browserSuites(pendingChanges);
  if (suites.length) {
    console.log(`Browser suites, side by side: ${suites.join(", ")}`);
    const failed = await runSuites(suites);
    for (const f of failed) console.error(`\n--- ${f.name} ---\n${f.output.trimEnd().split("\n").slice(-40).join("\n")}`);
    if (failed.length) {
      console.error(`\nNot shipped: ${failed.map((f) => f.name).join(", ")} failed. Nothing was staged or committed. Run a failed one on its own with "npm run <name>".`);
      process.exit(1);
    }
  }

  // A quality read saves audit/*.json after every batch; shipping mid-save would
  // commit half a file, which nothing else parses until the next run breaks.
  for (const f of fs.readdirSync(path.join(ROOT, "audit")).filter((x) => x.endsWith(".json"))) {
    try { JSON.parse(fs.readFileSync(path.join(ROOT, "audit", f), "utf8")); } catch (e) {
      console.error(`\naudit/${f} doesn't parse (${e.message}): a run may be saving it. Rerun ship in a moment.`);
      process.exit(1);
    }
  }

  if (treeFingerprint() !== treeAtStart) {
    console.error("\nFiles changed while the tests and validation ran, so the tree isn't the one that was checked. Nothing was staged or committed; rerun ship once the other work is finished.");
    process.exit(1);
  }

  // Compared with HEAD, so it has to run before the commit; printed at the end.
  // Only a reminder: a problem here must never stop a ship.
  let missingChecks = "";
  try {
    missingChecks = execFileSync("node", ["scripts/health.js", "changed"], { cwd: ROOT }).toString().trimEnd();
  } catch (e) {
    missingChecks = `\n(Couldn't list questions that need checks: ${e.message.split("\n")[0]})`;
  }

  if (shouldBumpBuild(pendingChanges)) bumpVersion();
  else console.log("No app/data files changed (or the build was already bumped) — keeping the current build number.");
  run("node", ["scripts/stamp-version.js"]);
  run("git", ["add", "-A"]);

  try {
    run("git", ["commit", "-m", message]);
  } catch (e) {
    // There's always something staged here (the tree wasn't clean), so a
    // failed commit is a real failure (hook, signing, identity), not "clean".
    console.error("\ngit commit failed — see the output above. Everything is still staged; fix the cause and rerun ship (it won't bump the build a second time).");
    process.exit(1);
  }

  push();
  console.log("\nShipped.");
  if (missingChecks) console.log(missingChecks);
}

if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
module.exports = { browserSuites, runSuites, isServedPath, changedPaths, shouldBumpBuild, treeFingerprint };
