---
paths:
  - "app.js"
  - "sw.js"
  - "game-logic.js"
  - "storage-logic.js"
  - "feedback-queue.js"
  - "index.html"
  - "styles.css"
  - "manifest.webmanifest"
  - "firebase/**"
  - "test/**"
  - "scripts/stamp-version.js"
  - "scripts/validate.js"
  - "scripts/serve.js"
  - "scripts/*-check.js"
---

# Offline Trivia: app code

"No build step", the version.json/counts line, and reviewing player feedback
are in CLAUDE.md.

## App code: where the rules live

- **Game rules live in `game-logic.js`** (pure, with an `rng` argument for
  anything random, tested by `test/game-logic.test.js`). Change a rule there,
  with a test, not inline in `app.js`.
- **Persisted data is validated by `storage-logic.js`.** Its limits (question
  ≤600 characters, option ≤300, id `^[a-z0-9-]+-\d{3,}$` and ≤64 characters) are
  mirrored as errors in `validate.js` and in `firebase/database.rules.json`;
  keep all three in sync. Prefs/stats saved without `v` must stay readable,
  because they're only rewritten on a toggle or a game.
  `migrateLegacyStorage()` in `app.js` can be deleted once no device can hold
  pre-2026-11 keys.
- **Every shared localStorage write goes through `withStorageLock`.** IndexedDB
  is authoritative, and `restoreStorageMirrors()` rewrites localStorage from it
  at launch, so a direct write or delete is undone on the next launch. If
  IndexedDB can't open, the session runs on localStorage alone and flags itself,
  so the next launch with IndexedDB reseeds from localStorage instead of rolling
  back.
- **Feedback outbox rules live in `feedback-queue.js`** (pure, tested). Delivery
  is an idempotent `PUT /feedback/<id>.json`; never switch to POST. 401/403/404
  retry forever, never drop. The rules file must match the payload's key set (a
  unit test enforces this). 🤷 marks are reports with the comment `#no-idea`,
  deduplicated separately from 👎. `offline-trivia:feedback-*` keys survive Reset Stats.
- **Service worker (`sw.js`):** cache-first, no background revalidation (that
  re-downloaded the whole corpus on every launch). New builds wait for the
  "update ready" toast instead of calling `skipWaiting()`. Precache uses a stall
  timeout (not a total one), at most 4 downloads at once, and reuses
  hash-verified files from the old or partial cache. Any new file the app loads
  goes into `APP_SHELL` (sw.js) *and* `HASHED_FILES` (stamp-version.js).
  `data/topics.json` is dev-only and deliberately unhashed.
- **Question files are stored compact** (one per line, no `category` field), and
  `stamp` normalizes them. Every loader re-attaches `category` from the file; a
  new script that reads question files must do the same.
- **History holds at most two entries.** Route screens through `showScreen()`,
  and don't push history anywhere else.
- **Render question/category text with `textContent` only.** `validate` rejects
  tag-shaped markup.
- **Five difficulty levels** (`DIFFICULTIES` in `game-logic.js`, mirrored in
  `storage-logic.js`). Keep the ids easy, medium and hard: saved settings and
  rounds use them. Expert never appears in "any" rounds or the daily. Labels come
  from `audit/difficulty.json` through `stamp`; never edit them by hand.
- **`buildRound` skips a question that clashes with one already in the round**
  (same answer, or one prints the other's answer). It stays unseen for later and
  is still used when nothing better is near, so no round comes up short.
- **Daily Challenge rules live in `game-logic.js`; `data/daily.json` lists each
  day's questions,** so phones on different builds play the same ones. `stamp` keeps
  it (`scripts/daily-schedule.js`): it adds days only when fewer than 20 are left, and changes
  a listed day only for a question that was cut or became Expert. Every day has the same mix,
  3 easy, 3 medium, 2 tricky, 2 hard (`DAILY_MIX`, the user's decision). Never edit or
  rebuild listed days: older builds keep the old ones. Changing the hash,
  ranking or `DAILY_*` counts affects only days added later; `DAILY_EPOCH` changes
  the numbering. A daily is a standard round carrying `daily: <date>`, never
  a settings mode. Every exit path must record it (quit = forfeit).
- **Right/wrong is blue/orange plus a ✓/✗, never green/red,** so
  colorblind players can tell them apart. Use `--correct`/`--incorrect`, and never
  colour alone.
- A new category also needs entries in `CATEGORY_ICONS` and `CATEGORY_COLORS`
  (top of `app.js`).
