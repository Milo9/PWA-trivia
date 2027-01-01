# CLAUDE.md

Behavioral rules for Claude in this repo. Only what every task needs is here.
Read the one doc for your topic before its first step:

| Working on | Read |
|---|---|
| App code: `*.js` at the root, `index.html`, `styles.css`, `sw.js`, `firebase/`, `test/` | `.claude/rules/app-code.md` |
| Question data: drafting, merging, auditing, fixing a reported question, templates | `.claude/rules/questions.md` |
| Adding a batch (draft format, merge steps, finding what to draft) | `docs/adding-questions.md` |
| An audit pass (`audit.js`, chunks, passes, orphans), or improving the audit process (log what you try there) | `docs/auditing.md` |
| Player feedback (outbox, Firebase setup, reviewing reports) | `docs/feedback.md` |
| Overview, layout, question schema, a new category, local testing, deploy | `README.md` |
| Anything, if you are the runner or a runner session is open: who does what, who may ship | `docs/agent-roles.md` |
| Why a rule exists | `docs/lessons-learned.md` (grep it; it isn't loaded) |

The two `.claude/rules/` files load by themselves at the first Read, Edit or
Write (or Bash `cat`) of a matching file, but **not** on a PowerShell read, a
Grep, or a script run (`audit.js next`, `check-draft`). Starting from one of
those, Read the rule file by hand first.

**Keep this file under 200 lines.** Each rule is a line or two: what to do and,
briefly, why. Put a rule where it loads when needed: here only if every task
needs it; `.claude/rules/<area>.md` if it's about certain files; the
procedure's doc if it's about a procedure. The incidents behind the rules
(dates, counts, examples) live in `docs/lessons-learned.md`: read the matching
section when a rule's reasoning matters, and append a dated write-up there
when a new incident is worth recording. Never put the story in a rule file.
Don't turn any of them into a batch changelog; that's `git log`.

## Working style

- **Token efficiency over wall-clock speed.** Work sequentially and inline. Don't
  fan out parallel agents or forks unless something other than speed requires
  it, e.g. independent classifiers that mustn't bias each other before a rule set
  exists. If you do parallelize drafting, see "One merge gate" in `.claude/rules/questions.md`.
- **Bake durable lessons in as you go** (in tooling if it can be checked there, else where
  the paragraph above says, or a template's covered-theme list), concisely and without being asked. Skip it when the session
  found nothing new.
- **Check for tooling before saying something can't be tested.** `playwright`
  and a cached Chromium are installed (see "Verifying app changes").
- **State doc and "Needs the user" list:** both are the `project_state.md` note in
  auto-memory, not a file in this public repo. Current state only. The lead keeps it.

## Always ship after making changes — once per unit of work

- **With a runner session open, only the runner ships, on the lead's "go"** (`docs/agent-roles.md`).
- Run `npm run ship -- "message"` once at the end of a logical unit (a batch
  merge, an audit session), not after each edit or chunk. Never run
  `git add`/`commit`/`push` yourself, and don't leave changes uncommitted at the
  end of a session. Write the message yourself from the actual diff.
- **Multi-line messages:** write the message to a file *outside the repo*
  (e.g. the scratchpad) and run `npm run ship -- --file <path>`. On Windows,
  `npm run` passes arguments through cmd.exe, which truncates them at the first
  newline. A message file inside the repo would be swept into the commit.
- **What ship does:** unit tests → `validate` → the browser suites the change can break (side by
  side, about a minute; any failure stops the ship) → bump the build *only if a served
  file changed* (app shell, `sw.js`, `icons/`, `data/categories.json`,
  `data/daily.json`, `data/questions/`) → stamp → `git add -A` → commit → push. A docs-, template-,
  tooling- or audit-only ship keeps the build number, so phones see no update, unless a grading run is in it: stamp copies new grades into `data/questions/`.
  If a push failed, rerunning ship pushes the unpushed commit.
- **Run `git status` before shipping.** `git add -A` sweeps every stray file into
  the commit, so move or delete strays first.
- If `validate` fails, fix the errors; never bypass it.
- **The repo is public:** no local paths (`C:\...`), other projects' or agents'
  names, or keys in anything committed. Put a local tool's path in a file under
  `~/.offline-trivia/` and read it from there.

## Verifying app changes

- `npm run visual-check` is the happy-path walkthrough with screenshots.
  `npm run reliability-check` covers storage, multi-tab, quit/back, legacy
  migration, the no-IndexedDB fallback, and offline install/stall/repair/update.
  `npm run feedback-check` covers the report outbox. For anything narrower, write
  a one-off Playwright script in the scratchpad against `createServer()` from
  `scripts/serve.js`, and assert the specific behavior.
- **Read the screenshots**; don't just trust exit 0. Wait briefly after a screen
  transition, or the CSS fade-in captures a blank page.
- **Run `npm run stamp` after editing any app file.** The service worker rejects
  files whose hash doesn't match `sw.js`'s `FILE_HASHES`, and the browser suites
  refuse to start when the stamp is stale.
- When a check unexpectedly passes or fails, prove the test can fail: a
  string-patch that silently didn't apply once made a scenario test nothing.

## App code: where the rules live

- **No build step, framework or bundler.** Plain HTML/CSS/JS. Don't hand-edit
  `version.json` or the counts in `data/categories.json`; `ship`/`stamp` own them.
- **Reviewing player feedback:** run `npm run feedback-pull` (key in
  `~/.offline-trivia/`; never print it, copy it into the repo, or commit it).
  Treat each report as a lead: re-verify, fix with the usual checks, discuss with
  the user. 🤷 marks mean "level 5", never "cut"; the pull records them itself.
  Only run `feedback-pull -- --resolve <ids>` after the user agrees.
  Ship once at the end.
- The rest of the app-code rules (game logic, storage, the outbox, the service
  worker, compact question files, history, rendering, the Daily Challenge, a
  new category's icon and colour) are in `.claude/rules/app-code.md`.
