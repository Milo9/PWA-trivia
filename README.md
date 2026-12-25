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
  everyone each day, with no server. `data/daily.json` lists them per date,
  so phones on different builds play the same ones (a date it lacks is
  picked on the phone). `stamp` keeps the list (`scripts/daily-schedule.js`): from
  `hash(date|id)` ranks it takes 5 categories × 2 questions, always 3 easy,
  3 medium, 2 tricky and 2 hard, with no question twice in the listed days
  and none that gives away another. Played easy → hard, with a seeded
  option order. You get
  one attempt per day and no 50:50. Quitting after the first answer (✕,
  Back, or Discard at the resume prompt) uses up the day, and the
  unanswered questions count as misses. The streak lives in `stats.daily`,
  recorded in the same transaction as the game, and survives Reset
  Stats. Results share as a spoiler-free 🟦🟧 grid. Daily #1 was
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
data/daily.json                  — the Daily Challenge's questions per date (made by stamp)
scripts/validate.js              — schema + duplicate + quality checks
audit/validate-baseline.json     — validate warnings already reviewed (not reprinted)
.github/workflows/check.yml      — CI: unit tests, validate, stamp freshness on push
scripts/check-draft.js           — pre-merge check for a not-yet-added batch
scripts/analyze.js               — difficulty/answer-position/topic coverage report
scripts/find-gaps.js             — topics used only as a wrong answer, never correct
scripts/audit.js                 — chunked accuracy-audit progress tracker
scripts/quality-leads.js         — free word rules for badly made questions
scripts/second-opinion.js        — another model answers blind (fact check)
scripts/grade-difficulty.js      — another model grades difficulty, 1 to 5
scripts/quality-read.js          — another model reads against a checklist
scripts/fan-wiki.js              — looks for the fan-wiki sentence behind each show question
scripts/wiki-check.js            — the same for the other categories, from Wikipedia passages
scripts/health.js                — one report on all checks (npm run health)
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
audit/exam.json                  — past flaws, for testing a check
audit/history/                   — archived completed audit passes
audit/app-audit-*.md             — app/tooling audit reports
run-menu.toml                    — the scripts a person starts by hand; a new one is listed there in the same commit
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
- `difficulty`: `easy` | `medium` | `tricky` | `hard` | `expert`. A new question
  starts with the author's guess; `stamp` replaces it once the question is graded.
- Exactly 4 options, all non-empty and unique.

## Adding a new batch of questions

The procedure (draft format, checks, merge, finding what to draft next,
sourcing facts) is in [`docs/adding-questions.md`](docs/adding-questions.md).

## Auditing existing questions for accuracy

The audit tracker and how a pass works are in
[`docs/auditing.md`](docs/auditing.md).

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

The in-app report button, its offline outbox, the one-time Firebase setup and
reviewing reports are in [`docs/feedback.md`](docs/feedback.md).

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
