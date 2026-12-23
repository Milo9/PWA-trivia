const test = require("node:test");
const assert = require("node:assert/strict");
const { shouldBumpBuild, changedPaths } = require("../scripts/ship.js");

test("ship bumps the build only when a file phones download changed", () => {
  const status = (...lines) => lines.join("\n");
  // Docs, templates, tooling and audit bookkeeping: no app update.
  assert.equal(shouldBumpBuild(status(" M CLAUDE.md", " M templates/sports.md", " M scripts/ship.js", " M audit/progress.json", "?? test/new.test.js", " M data/topics.json")), false);
  // Anything served does bump, including sw.js and icons (not in FILE_HASHES).
  for (const p of ["app.js", "styles.css", "index.html", "sw.js", "manifest.webmanifest", "data/categories.json", "data/daily.json", "data/questions/friends.json", "icons/icon-192.png"]) {
    assert.equal(shouldBumpBuild(status(" M CLAUDE.md", ` M ${p}`)), true, p);
  }
  assert.equal(shouldBumpBuild("?? data/questions/new-category.json"), true);
  assert.equal(shouldBumpBuild("R  old.md -> data/questions/x.json"), true);
  // Already bumped by a ship whose commit failed: don't bump twice.
  assert.equal(shouldBumpBuild(status(" M version.json", " M app.js")), false);
  assert.deepEqual(changedPaths('R  a.js -> "b c.js"\n M d.js'), ["a.js", "b c.js", "d.js"]);
});

test("ship runs the browser suites a change can break, and names the ones that fail", async () => {
  const { browserSuites, runSuites } = require("../scripts/ship.js"), app = ["visual-check", "reliability-check", "feedback-check"];
  assert.deepEqual(browserSuites(" M docs/auditing.md\n M audit/quality-read.json\n M scripts/quality-read.js"), []);
  for (const p of ["app.js", "data/questions/friends.json", "data/daily.json", "sw.js", "version.json", "scripts/feedback-check.js"]) assert.deepEqual(browserSuites(` M ${p}`), app, p);
  assert.deepEqual(browserSuites(" M scripts/dashboard.html"), ["dashboard-check"]);
  assert.deepEqual(browserSuites(" M scripts/dashboard.js\n M app.js"), [...app, "dashboard-check"]);
  const log = console.log; console.log = () => {};
  try { const failed = await runSuites(["no-such-suite"]); assert.deepEqual(failed.map((f) => f.name), ["no-such-suite"]); assert.match(failed[0].output, /Cannot find module/); } finally { console.log = log; }
});

test("ship's tree fingerprint changes on any edit git add -A would commit, and leaves the real index alone", () => {
  const fs = require("fs");
  const os = require("os");
  const path = require("path");
  const { execFileSync } = require("child_process");
  const { treeFingerprint } = require("../scripts/ship.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ship-fp-"));
  try {
    const git = (...a) => execFileSync("git", a, { cwd: dir }).toString().trimEnd();
    git("init", "-q");
    git("config", "core.autocrlf", "false");
    fs.writeFileSync(path.join(dir, ".gitignore"), "ignored.txt\n");
    fs.writeFileSync(path.join(dir, "a.txt"), "one\n");
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "init");
    const clean = treeFingerprint(dir);
    assert.equal(treeFingerprint(dir), clean);
    fs.writeFileSync(path.join(dir, "ignored.txt"), "x");
    assert.equal(treeFingerprint(dir), clean, "ignored files don't count");
    fs.writeFileSync(path.join(dir, "a.txt"), "two\n");
    const edited = treeFingerprint(dir);
    assert.notEqual(edited, clean);
    // An edit of the same length in the same instant as the commit: git only notices by
    // comparing the file's time with the index's, so the copied index must keep its time.
    git("config", "core.trustctime", "false");
    const at = Math.floor(Date.now() / 1000) - 60, stampAll = () => { for (const f of ["a.txt", ".git/index"]) fs.utimesSync(path.join(dir, f), at, at); };
    fs.utimesSync(path.join(dir, "a.txt"), at, at); git("add", "a.txt"); stampAll();
    const staged = treeFingerprint(dir);
    fs.writeFileSync(path.join(dir, "a.txt"), "six\n"); stampAll();
    assert.notEqual(treeFingerprint(dir), staged, "a same-length edit in the same instant counts");
    git("reset", "-q"); fs.writeFileSync(path.join(dir, "a.txt"), "two\n");
    fs.writeFileSync(path.join(dir, "new.txt"), "untracked\n");
    assert.notEqual(treeFingerprint(dir), edited, "untracked files count");
    assert.equal(git("status", "--porcelain"), " M a.txt\n?? new.txt", "real index untouched");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
