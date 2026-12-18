# Offline Trivia

A multiple-choice trivia PWA that installs to your iPhone's home screen and
runs fully offline once installed — built for travel, no data connection
required.

## How it works

- Plain HTML/CSS/JS, no framework, no build step.
- A service worker (`sw.js`) precaches the app shell and all question data
  on install, so the very first offline session already has everything.
- Categories and questions live as flat JSON under `data/`, kept separate
  by design so new shows/topics can be added without touching app code.
  `general` (formerly one large mixed-topic bucket) was split 2026-08-01
  into 12 topic categories (history, geography, science-technology,
  animals-nature, space-astronomy, arts-literature, film-tv, music,
  sports, food-drink, mythology-religion, world-cultures) plus a small
  `general` catch-all for genuine misfits — see `data/categories.json`
  for the full current list and `docs/lessons-learned.md` for how/why.
- The category picker on the home screen is multi-select: tap to toggle
  categories, then "Play Selected" starts a round pulling from all of
  them (per-question repeat-avoidance and stats still track each
  question's own category, so mixing categories in a round doesn't lose
  that).
- **Daily Challenge** (top of the home screen): the same 10 questions for
  everyone each day, with no server. `GameLogic.dailyRound` derives them
  from the date: it ranks categories and then questions by
  `hash(date|id)`, takes the lowest 5 categories × 2 questions, plays
  them easy → hard, and seeds the option order. Picking by rank rather
  than a seeded shuffle means a batch merge changes at most a slot or
  two, so phones on slightly different builds still mostly agree. You get
  one attempt per day and no 50:50. Quitting after the first answer (✕,
  Back, or Discard at the resume prompt) uses up the day, and the
  unanswered questions count as misses. The streak lives in `stats.daily`,
  recorded in the same transaction as the game, and survives Reset
  Stats. Results share as a spoiler-free 🟩🟥 grid. Daily #1 was
  2026-12-09. Settled 2026-12-09: the daily draws from every category,
  the show ones included, and the share text carries no link (the app
  has no public URL).

## Project layout

```
index.html, styles.css, app.js   — the app (DOM, storage, screens)
game-logic.js                    — pure rules shared by app.js and the tests:
                                    round building, resume, stats
feedback-queue.js                — pure outbox rules for thumbs-down question
                                    reports (queue, backoff, wire format)
storage-logic.js                 — validation and recovery for saved data
test/*.test.js                   — node:test unit tests: game rules, feedback
                                    queue, saved-data validation, the dev
                                    server, cache stamping, validate.js
firebase/database.rules.json     — Realtime Database security rules for
                                    question feedback (paste into the console)
sw.js                            — offline caching
manifest.webmanifest, icons/     — home screen install metadata
data/categories.json             — category manifest (id, name, file, plus
                                    question counts stamped at ship time)
data/questions/<category>.json   — one array of questions per category
scripts/validate.js              — schema + duplicate + quality checks
audit/validate-baseline.json     — validate warnings already reviewed (not reprinted)
.github/workflows/check.yml      — CI: unit tests, validate, stamp freshness on push
scripts/check-draft.js           — pre-merge check for a not-yet-added batch
scripts/analyze.js               — difficulty/answer-position/topic coverage report
scripts/find-gaps.js             — topics used only as a wrong answer, never correct
scripts/audit.js                 — chunked accuracy-audit progress tracker
scripts/stamp-version.js         — updates the offline cache version and
                                    the per-category counts in categories.json
scripts/ship.js                  — test, validate, bump, stamp, commit, push;
                                    refuses if files changed mid-check
scripts/serve.js                 — local dev server
scripts/visual-check.js          — Playwright walkthrough with screenshots
scripts/reliability-check.js     — Playwright failure/recovery/multi-tab checks
scripts/feedback-check.js        — Playwright check of the feedback feature
scripts/feedback-report.js       — triage report from a Firebase JSON export
scripts/feedback-pull.js         — pulls reports straight from Firebase
                                    (service-account key) and clears resolved ones
scripts/feedback-smoke.js        — live check of the published Firebase rules
scripts/generate-icons.ps1       — regenerates icons/ (Windows/PowerShell)
questions_inbox/                 — gitignored; drop external-agent draft
                                    files here to be checked and merged
questions_inbox/processed/       — merged draft files get moved here
                                    (not deleted) once shipped, as a record
                                    of what's already been processed
audit/progress.json              — current accuracy-audit pass state
audit/backlog.json               — parked duplicate leads (audit.js note/backlog)
audit/history/                   — archived completed audit passes
audit/app-audit-*.md             — app/tooling audit reports
CLAUDE.md                        — concise rules for Claude sessions (auto-loaded)
docs/lessons-learned.md          — the incidents behind those rules (not auto-loaded)
data/topics.json                 — dev-only subject lists for analyze/find-gaps
                                    (not loaded or cached by the app)
```

## Question schema

Each entry in a `data/questions/*.json` file looks like:

```json
{
  "id": "friends-041",
  "difficulty": "medium",
  "question": "What is the name of...?",
  "options": ["Correct answer", "Wrong 1", "Wrong 2", "Wrong 3"],
  "answer": "Correct answer"
}
```

- `id`: `<category>-<3+ digit number>`, unique across the *entire* dataset,
  not just within the file.
- `category` is implied by the containing file and **not stored** per
  question — `npm run stamp` (and so `ship`) strips it and rewrites each
  file into the canonical compact format (one question per line, no
  indentation). Merge a batch in whatever format is convenient, `category`
  field included (a draft's `category` must match the file it lands in;
  `validate` checks that). Every reader — `app.js`, `validate.js`,
  `check-draft.js`, `audit.js`, `analyze.js`, `find-gaps.js` — re-attaches
  `category` from the file when loading, so `q.category` is always
  available in code. Don't reformat the files by hand; stamping owns the
  layout, and one-question-per-line is what keeps `git diff` readable.
- `answer` must be an exact string match to one (and only one) of `options`.
- `difficulty`: `easy` | `medium` | `hard`.
- Exactly 4 options, all non-empty and unique.

## Adding a new batch of questions

This is meant to be cheap to repeat, since generating question batches costs
tokens and re-auditing shouldn't:

1. Ask Claude to draft a batch for a category (existing or new). Point it at
   this README/schema for context if starting a fresh session. Draft into a
   scratch JS file (CommonJS, `module.exports = [...]`) of objects shaped
   like the schema below but **without** `id` — that gets assigned when the
   batch is merged into `data/`. See "Sourcing facts for a heavily-populated
   category" below before drafting `friends` or `big-bang-theory` —
   memory-only drafting is exhausted for both. Alternatively, draft with an
   AI agent that has no context of this repo (e.g. one with web search but
   no filesystem access) using one of the per-category prompts in
   [templates/](templates/README.md) — each prompt is already
   category-specific and has the agent stamp a `category` field on every
   entry, so you don't need to state which category the file is for when
   handing its output back to Claude — just hand it over.
2. Check the draft *before* merging it into `data/`:
   ```
   npm run check-draft -- <path-to-draft.js>
   ```
   This scores every drafted question against the entire existing corpus
   (not just a keyword grep) using the same fuzzy-match function
   `validate.js` uses, and rejects known hedge/meta-answer patterns (e.g.
   an option that says "this isn't a real plot point" instead of giving a
   real answer). It also reports, as advisory notes (not blocking — see
   below): the answer text leaking verbatim into the question, options that
   read as a full sentence rather than a short answer, and a drafted
   question sharing its correct answer with an existing (or another
   drafted) question at low text overlap — the same fact tested with
   different wording (e.g. "What weapon is Robin Hood skilled with?" →
   "Bow and arrow" vs. "What is Robin Hood's signature skill?" → "Archery")
   often has *low* text overlap, so it slips past the word-overlap
   duplicate check above; matching on the answer instead catches it (only
   when that answer isn't already common across several existing
   questions, since a widely-reused answer like a country or a person's
   name is a coincidence, not a duplicate signal). Fix anything it flags as
   a schema problem or a likely duplicate (score ≥ 0.85) before moving on;
   near-duplicate warnings (0.70–0.85) and the advisory notes are judgment
   calls like the ones from `validate`.

   The answer-match advisory above deliberately suppresses two kinds of
   noise (an answer already common across 3+ existing questions, or a
   reworded match scoring below 0.55 text overlap) — which means it can
   also silently miss a real duplicate once either condition is hit. For
   a batch that leans on well-known/iconic subjects (where many different
   questions converge on the same famous answer), run
   `npm run check-draft -- <path-to-draft.js> --full-answer-audit` too —
   it prints every draft answer's *complete* corpus match list with no
   threshold, for you to eyeball directly. See CLAUDE.md's "Duplicate
   detection: what the tools catch and what they miss" for why this
   exists: a batch of generic "who directed/played/composed X for a
   famous film" questions once scored almost entirely below the default
   check's threshold despite ~41% being real duplicates.
3. Merge the draft into `data/questions/<category>.json`, assigning each
   entry a sequential `id` starting one past the current highest number in
   that category, and setting `category` to match. For a category that was
   split out of `general` on 2026-08-01 (see CLAUDE.md), the file may
   contain older entries still numbered `general-NNNN` from before the
   split — start new ids at `<category>-001` (or one past the highest
   existing `<category>-NNNN`), not the old `general-` numbering.
4. Run the full audit script — no API calls, so re-running it is free:
   ```
   npm run validate
   ```
   This checks schema correctness, flags exact duplicates as **errors**, and
   flags near-duplicate question text (fuzzy word-overlap match, within *and*
   across categories) as **warnings** for a human/AI judgment call. It also
   flags pairs of questions in the same category that share a correct
   answer used by only one other question (not a widely-reused one) but
   have low question-text overlap — the whole-corpus version of the
   same-fact-different-wording check `check-draft.js` runs on a single
   batch.
   Only warnings missing from `audit/validate-baseline.json` are printed
   (`--all` prints every one). Once each new warning has been read and the
   real problems fixed, `node scripts/validate.js --update-baseline` records
   the rest as reviewed.
5. Fix anything flagged. Warnings aren't automatically wrong — e.g. two
   genuinely different questions can share enough wording to get flagged;
   use judgment (or ask Claude to look at the specific pair) rather than
   re-running a full AI review over the whole set.
6. Before deploying, refresh the offline cache version so phones actually
   pick up the new content next time they're online (this also re-stamps
   the per-category question counts the home screen renders from — the
   app doesn't download any question file until a round needs it, so a
   stale count here shows a stale number on the card):
   ```
   npm run stamp
   ```
7. Commit and push. `npm run ship -- "commit message"` bundles steps 4, 6,
   and the git add/commit/push into one command — it still won't write the
   commit message for you, since that requires actually knowing what
   changed, but it guarantees validate-then-stamp always runs first and
   collapses the rest into one call. For a multi-line message, write it to
   a file outside the repo and pass `npm run ship -- --file <path>` instead
   of the inline form — see CLAUDE.md's "Always ship after making changes"
   for why (a Windows `npm run` / cmd.exe quirk truncates inline multi-line
   arguments at the first newline). The build number only goes up when a
   file phones download changed (app shell, `sw.js`, icons, question data),
   so a docs- or tooling-only ship doesn't show an "update ready" banner.
   If any file changes while the tests and validate run (another session,
   an editor save), ship stops before committing; rerun it once that work
   is done.

### Finding what to draft next

`npm run analyze` reports difficulty balance, correct-answer position bias,
and (for categories with a `data/topics.json` entry) which tracked subjects
are thinnest. `npm run find-gaps` complements it: it reports tracked
subjects that show up as a *wrong* answer somewhere but have never been the
correct answer to any question — a subject already in the corpus's orbit
that hasn't had its own question yet, which tends to be a cheaper source of
genuinely fresh angles than guessing.

Both are keyword/alias-based against `data/topics.json`, so treat "thin" or
"zero-coverage" labels as a lead to spot-check, not a verdict — a topic can
look under-covered purely because its aliases don't match how existing
questions happen to phrase it. Grep the actual corpus for the topic before
assuming it's open. `find-gaps.js` in particular can only surface subjects
someone already curated into `topics.json` — for `friends`/`big-bang-theory`
that list is just the main cast, who obviously already have plenty of
correct-answer questions, so it will usually report nothing there.

The 12 categories split out of `general` on 2026-08-01 (history, geography,
science-technology, etc.) don't have `topics.json` entries yet, so
`analyze.js`/`find-gaps.js` will just report "no topic list configured" for
each — the category-level question counts (`npm run analyze`'s header line,
or `data/categories.json`) are the current signal for which of the 12 is
thinnest overall. Adding a finer-grained subject list per category, the way
`friends`/`big-bang-theory` track individual characters, would sharpen this
further but hasn't been done.

### Sourcing facts for a heavily-populated category

Once a category has a few hundred questions, drafting purely from a model's
own training-data memory stops working well: most well-known facts are
already asked, so new drafts either duplicate something existing or rest on
facts the model isn't actually sure of. `friends` (690 questions) and
`big-bang-theory` (611 questions) are already past that point — see
`docs/lessons-learned.md` for the specifics of what a memory-only pass yielded there.

For those categories (and any other category that gets similarly deep),
fetch source material with `WebFetch`/`WebSearch` instead of drafting from
memory — e.g. against the Friends and Big Bang Theory wikis on Fandom.
Highest-yield page types, in order:

1. Per-episode guest-cast credit lists and minor-character list pages.
2. Character pages' "Trivia" and "Appearances" sections.
3. Episode summary/plot pages — lowest marginal yield, since these are
   what's already been mined into the existing questions.

This fixes accuracy (facts come from a source instead of a guess), not
duplication — still run `check-draft.js` against the full corpus for every
candidate fact regardless of where it came from.

## Auditing existing questions for accuracy

`validate.js` and `check-draft.js` only catch schema problems and
duplication — nothing checks whether an already-shipped question is
actually *correct* (hallucinated fact, wrong distractor, answer that
leaks from the question stem, a stale superlative). With 14,000+
questions merged from many external-agent drafting sessions, a full
manual re-read in one sitting isn't practical, so this is a resumable,
chunked audit tracked in `audit/`:

```
node scripts/audit.js status                                    # progress so far
node scripts/audit.js next [--category=<id>] [--n=1]             # pull the next chunk(s) to review
node scripts/audit.js complete <chunkId> --issues=N --notes="…"  # record what you found
node scripts/audit.js new-pass [--full]                          # once every chunk is done, start a fresh pass
node scripts/audit.js note <id> "…" [--remove]                   # park a note for an id next can't resolve on its own
node scripts/audit.js backlog                                    # list every parked note, regardless of chunk status
node scripts/audit.js append-orphans [--chunk-size=50]           # fold ids added since this pass started into new chunks
```

Each chunk is ~50 questions (configurable via `--chunk-size` at `init`/
`new-pass` time). Within each category, hard-difficulty questions are
sorted to the front of the pass, since they rest on more specific/obscure
claims than easy ones and are more likely to hide an error — the
tradeoff is that an interrupted pass leaves *all* easy questions across
*every* category unreviewed, not an even slice of the whole corpus, so
"we got through N% of a pass" means the riskiest N%, not a random N%.
Progress is
tracked in `audit/progress.json` (git-committed, so it persists across
sessions/machines) — a chunk marked `done` in the current pass won't be
handed out again by `next` until every other chunk finishes and `new-pass`
starts a fresh cycle. By default, a fresh cycle only covers questions that
have **never** been through a completed audit chunk in any prior pass —
it sweeps in anything added to `data/` since the last pass started, but
skips re-reviewing anything already covered, so `new-pass` doesn't force
a full 14,000+-question re-read just to pick up a batch of new additions.
(This is tracked by scanning `audit/history/pass-*.json` for ids that
belonged to a `done` chunk — a chunk that was only pending/in-progress
when a pass got archived early via `new-pass --force` doesn't count, so
its ids stay eligible.) Pass `new-pass --full` to opt back into a
complete re-audit of the whole corpus instead, including previously
reviewed questions — useful if enough time/edits have passed that a full
re-check is worth the effort again. `audit/` lives outside `data/`
deliberately, so updating it doesn't bump the offline cache version the
way editing anything under `data/` does.

A pass's chunk manifest is frozen at `init`/`new-pass` time, so questions
added to `data/` afterward (a new batch merged mid-pass) belong to no
chunk at all — an "orphan." `status` reports the orphan count per category
whenever there are any; `append-orphans` folds the current corpus's
orphans into new pending chunks (same difficulty-first sort, same chunk
size) so they eventually get reviewed instead of silently sitting outside
every pass forever.

To actually review a chunk: read every question `next` prints (each line
is `id [difficulty] Q: … OPTIONS: A:… | B:… | C:… | D:…` with `*` marking
the stored answer) against the checklist in CLAUDE.md's "Factual-error
patterns worth verifying" section — same checks used when vetting a new
draft, just applied to content already in `data/`. `next` also prints:
- `^ same answer also used by <id>: "…"` under any question whose answer
  matches another elsewhere in the corpus (no threshold — treat every hit
  as a lead, not an automatic verdict; see CLAUDE.md for why it's
  deliberately looser than `validate.js`'s own same-answer check, and for
  what it still can't catch — reversed-direction or same-fact-different-
  wording duplicates need your own judgment regardless).
- `! possible answer-leak: answer is N chars vs. longest distractor M
  chars` when the correct option reads as a full sentence next to much
  shorter distractors — see CLAUDE.md's "Answer-leak via option-
  length/format" for why that alone can give the answer away.
- `! BACKLOG: …` when the id has a parked note from `audit.js note` — see
  below.

Use judgment/memory first; reach for `WebSearch` only for genuinely
uncertain or hard-difficulty specific claims, not every line. Fix
anything wrong directly in `data/questions/<category>.json`, run `npm run
validate`, then call `audit.js complete` for that chunk and move on to
the next one — **`ship` only once at the end of the session**, after
however many chunks got reviewed, same "ship once per batch of work, not
per edit" rule as everywhere else in this repo (see CLAUDE.md).
`audit.js complete` only edits `audit/progress.json` locally, so nothing
about it requires shipping immediately; one `ship -- "…"` at the end
picks up every fixed question plus every chunk's progress update
together. If a chunk is too large to finish in one sitting, just stop —
it stays `in-progress` and the next `node scripts/audit.js next` call
re-surfaces the same chunk instead of skipping ahead.

Some findings can't be resolved in the chunk where you found them — e.g.
a duplicate whose sibling hasn't been reviewed yet, so cutting it now
would mark an unreviewed question "handled" without ever actually
reviewing it (see CLAUDE.md's "If a duplicate's sibling hasn't been
reviewed yet" rule). `node scripts/audit.js note <id> "…"` parks a note
for that id in `audit/backlog.json`; the next time `next` hands out a
chunk containing that id, the note prints inline as `! BACKLOG: …` so
there's no need to remember it or re-check CLAUDE.md prose. Because a
chunk already marked `done` will never be handed out by `next` again,
`node scripts/audit.js backlog` lists every parked note regardless of
chunk status — the only way to see notes attached to already-`done` or
orphaned ids, which need acting on directly rather than waiting for a
future `next` call that will never come.

## Adding a new category

1. Add a question file at `data/questions/<new-id>.json` (array of question
   objects, same schema).
2. Add an entry to `data/categories.json`:
   ```json
   { "id": "new-id", "name": "Display Name", "file": "questions/new-id.json" }
   ```
3. Run `npm run validate` and `npm run stamp`.

The category list, its question counts (once `npm run stamp` has run), and
the service worker precache list are all derived from `categories.json`.
Two small app-code touches are still needed: give the category an emoji in
`CATEGORY_ICONS` and an accent in `CATEGORY_COLORS` (both near the top of
`app.js`); without them it falls back to a generic 🎯 and the default accent.

## Local testing

```
npm test
npm run serve
```

`npm run serve` serves the app at `http://localhost:8080`. The service
worker needs `http://`; it won't register from `file://`. The server binds
to localhost and serves only public app assets. Repository metadata, drafts,
and tooling aren't reachable over HTTP. To test true offline behavior, load
the page once, go offline in dev tools (or actually disconnect), and reload.

`npm test` runs the unit tests in `test/` (node:test, no dependencies):
round building and balancing, repeat-avoidance resets, resume
reconciliation, stats, the feedback outbox, saved-data validation, the dev
server's file allowlist, cache stamping, and validate.js's duplicate scan.
`npm run ship` runs them too. If you change a rule in `game-logic.js`,
change or add a test with it.

Saved rounds, stats, preferences, and reports are validated before use. Shared
updates use IndexedDB transactions and a localStorage mirror, with Web Locks
where available. Existing localStorage saves migrate automatically. Each active
round has its own identity; tabs can play separate rounds, and a stale tab cannot
overwrite a newer checkpoint of the same round. Completed-round identities prevent
duplicate stats. Save failures appear above the active screen and retain a retry
path for completed results.

`npm run reliability-check` exercises corrupt saves, concurrent tabs (including
the fallback without Web Locks), full/failed report queues, export, storage quota
failures and retries, leaving a finished round via ✕ or Back, migration of
pre-2026-11 saves, playing with IndexedDB unavailable (and not rolling back
when it returns), and interrupted, slow, or stalled offline installs, cache
repairs, and updates. It uses a stubbed feedback backend
and makes no live database writes.

The browser suites (`visual-check`, `feedback-check`, `reliability-check`)
refuse to start if `sw.js`'s stamped file hashes are stale. The service
worker rejects any file whose hash doesn't match, so after editing an app
file run `npm run stamp` first (`ship` does this for you).

### Automated visual check

```
npm run visual-check [-- --headed] [-- --out <dir>]
```

Drives a real headless Chromium (via the `playwright` devDependency, already
installed with a cached browser binary — no extra setup) through the app's
core screens on its own scratch port (8099, so it won't collide with a
manually running `npm run serve`): categories → prefs toggle → settings → a
full 10-question round answered correctly (exercising the streak badge
tiers, milestone flash, auto-advance, and the 50/50 lifeline) → results
(confetti fires on a first-ever "game") → back to categories with stats
showing → the reset-stats confirm sheet, confirmed. Screenshots land in
`dev-screenshots/` (gitignored); any browser console error/warning or
uncaught page exception is printed and makes the script exit non-zero.

Use this (or drive Playwright by hand for something more targeted) for any
UI/CSS/JS change instead of assuming there's no way to check — see
CLAUDE.md.

## Question feedback

Players can tap 👎 on any question — while playing (before or after
answering) or from the results review — and optionally say what's wrong
(wrong answer, two correct options, typo, too obscure). The report:

1. is saved on the device immediately (`localStorage`, so it survives an app
   kill, a reload, an update, and days offline), and
2. uploads by itself to a Firebase Realtime Database whenever a connection
   exists — on launch, when the `online` event fires, when the app returns to
   the foreground, right after submitting, and on a backoff timer while the
   app is open. iOS has no Background Sync, so the page drives delivery.

Reporting never affects score, streak, lives, seen-ids, stats, or resume.
Each device can report a given question once (no undo or edit in v1). The
categories screen footer shows "N reports waiting to upload" while any are
queued. Until `FEEDBACK_DB_URL` is set, reports queue but never upload.

At 200 queued reports, new reports are rejected with an explanation; existing
reports are never evicted to make room. Reports repeatedly rejected as invalid
remain saved and appear as needing attention. **Retry failed reports** retries
recoverable items, and **Export reports** downloads a JSON copy, including legacy
failures and original malformed values for manual recovery. Sending from multiple
tabs uses a delivery reservation so the same queued item is not sent concurrently.

Uploads are idempotent `PUT`s to `/feedback/<reportId>.json` with a
client-generated id, so retries and two tabs flushing at once never create
duplicates. The pure rules (id/payload shape, queue, retry classification,
backoff) live in `feedback-queue.js`; the IO is in `app.js`.
`firebase/database.rules.json` is the only server-side protection (the repo
and the database URL are public) — reads are denied, writes must match the
exact schema, and an existing report can only be rewritten by the device that
wrote it.

### One-time setup (needs a person, not an agent)

The feature works without this; reports just wait on the device.

1. Go to https://console.firebase.google.com → **Add project**. Google
   Analytics can stay off; the free Spark plan is plenty.
2. **Build → Realtime Database → Create Database.** Pick a location and
   choose **Start in locked mode**.
3. **Rules** tab: replace the contents with `firebase/database.rules.json`
   from this repo, then click **Publish**.
4. Copy the database URL from the **Data** tab and run
   `npm run feedback-smoke -- <url>`. All four checks must print PASS. If
   any fail, fix the published rules **before** continuing — phones never
   drop reports on a 401, so nothing is lost, but nothing uploads until the
   rules accept writes. Afterwards, delete the `smoke-000` records from the
   Data tab.
5. Use the same URL (`https://<project>-default-rtdb.firebaseio.com`, or
   `https://<project>-default-rtdb.<region>.firebasedatabase.app` outside
   us-central1): set `FEEDBACK_DB_URL` at the top of `app.js` to it, with no
   trailing slash, then `npm run ship -- "Configure feedback upload URL"`.
   Phones pick it up on their next update and flush any queued reports.

### Reviewing reports

The primary route is `npm run feedback-pull`, which reads the database
directly (the public rules deny all reads, so it authenticates as a Firebase
service account) and prints the triage view: grouped by question,
most-reported first, with the current question/answer, each report's comment,
what the player picked, context, date and app build, plus "(question edited
since report)" and "(question no longer exists)" flags. `-- --json` emits the
same as JSON.

One-time setup: Firebase console → Project settings → **Service accounts** →
**Generate new private key**. Save the JSON **outside this repo** (it grants
full access to the project) at `~/.offline-trivia/firebase-service-account.json`
(on Windows, `.offline-trivia` inside your user folder), or point at it with
`--key <path>` / `$FEEDBACK_SERVICE_ACCOUNT`. The database URL comes from
`FEEDBACK_DB_URL` in `app.js`.

After a question has been fixed (or the report dismissed):

```
npm run feedback-pull -- --resolve <questionId> [<questionId> ...]
```

copies every report for those questions to
`~/.offline-trivia/feedback-archive.jsonl`, then deletes them from the
database. Nothing is deleted unless you name the question.

No key handy? In the console go to **Data → ⋮ → Export JSON**, then
`npm run feedback-report -- <export.json> [--json]` gives the same view from
the file. Both are read-only with respect to `data/questions/`; fixing
questions is a normal edit afterwards.

### Testing it

`npm test` covers the pure logic (including that the wire payload's key set
matches the rules file). `npm run feedback-check` drives Chromium against a
stubbed backend (port 8098): offline enqueue → flush on reconnect, surviving
a reload, gameplay untouched, keyboard isolation, the Back button, the
results review, a rejected item not blocking the queue, dedup, and an
offline launch under the real service worker. Screenshots go to
`dev-screenshots/feedback/`.

### Not built in v1

- Anonymous Firebase Auth (Identity Toolkit REST `signUp` plus token
  refresh), so the rules can require `auth != null` and rate-limit on
  `auth.uid`. Today the rules are the only defense on a public URL.
- A per-device daily write cap in the rules, using a `/limits/$deviceId`
  counter.
- Undo or edit for a report that's still queued.

## Deploying to GitHub Pages

1. Push this project to a GitHub repo.
2. In the repo settings, enable GitHub Pages for the root of the default
   branch (or `/docs` if you prefer — move files there if so).
3. Visit the published `https://<you>.github.io/<repo>/` URL in Safari on
   your iPhone.
4. Tap the Share icon → **Add to Home Screen**.
5. Open the app from the home screen icon (not from Safari) at least once
   while still online, so the service worker finishes precaching everything.

From then on, it works with no connection. Because it's added to the Home
Screen (standalone mode), it's exempt from Safari's normal 7-day inactive-site
data eviction — the cached questions aren't at risk of quietly disappearing
between trips. Whenever you publish new/updated questions, open the app
once with wifi on: the new build downloads in the background (only the
files that actually changed) and an "A new version is ready" banner offers
to switch over. Ignoring the banner is fine — the new version takes over by
itself the next time the app is opened fresh. The app never re-downloads
question data just because it's online; only a new build triggers a fetch.

**Before you travel:** do one real test in Airplane Mode to confirm the
install worked end-to-end.

The status above the app shows the offline download's progress and confirms
**Ready to play offline** only after the complete cache has been checked. Failed
downloads expose **Retry offline download**. A failed update keeps the previous
working offline copy; missing files in the active cache can be downloaded again.
Downloaded app/data files must match the build's content hashes before use. A
download only times out when no data arrives for 30 seconds, so a slow
connection still finishes. Retrying keeps the files that already arrived and
fetches only what's missing.
