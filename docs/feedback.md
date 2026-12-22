# Question feedback

(Moved from README.md. The app-code rules for the outbox are in `.claude/rules/app-code.md`; reviewing reports is in CLAUDE.md.)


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

## 🤷 No idea

Tapping 🤷 (quiz screen, before or after answering) asks "Sure?" on the button
itself, and a second tap within four seconds marks the question as too hard;
otherwise it resets. It says nothing is wrong with it. It's an ordinary report whose comment
is exactly `#no-idea`, so it shares the outbox and needs no rules change, and a
question can have both a 🤷 and a 👎.

`npm run feedback-pull` records new marks in `audit/no-idea.json`, which puts
the question at level 5 (see "Difficulty grading" in `docs/auditing.md`) for
good, even if it's edited or regraded. Anyone can write to the database, so
read the list it prints. The owner wants every mark kept at Expert, even on easy
questions, until they review the list: `node scripts/grade-difficulty.js no-idea`
shows it beside the model's grades, and `no-idea --remove <id>` drops one for
good (deleting it from the file doesn't: the next pull adds it back).
Never cut a question because of a 🤷: cuts are asked for with 👎 and a note.

## One-time setup (needs a person, not an agent)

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

## Reviewing reports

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

## Testing it

`npm test` covers the pure logic (including that the wire payload's key set
matches the rules file). `npm run feedback-check` drives Chromium against a
stubbed backend (port 8098): offline enqueue → flush on reconnect, surviving
a reload, gameplay untouched, keyboard isolation, the Back button, the
results review, a rejected item not blocking the queue, dedup, and an
offline launch under the real service worker. Screenshots go to
`dev-screenshots/feedback/`.

## Outside testers

An outside tester (a person, or another AI) can't see the code, and learns only from what we send back.
Give them this before each run:

> Play the live app and report what you find. For each finding give:
> 1. What you did, step by step, and what you expected.
> 2. The exact words on the screen, copied, never from memory. For a question: its full text, all four options and the marked answer.
> 3. A screenshot for anything about scoring, streaks, layout or colours.
> 4. Your device, browser, window size and time zone, and the build number shown in the app.
> 5. Which parts you saw, and which you are guessing.
>
> For a wrong answer, link a source. List what you tried that worked, too.

Handling a report: save it to a file outside the repo first, so a `/clear` can't lose it. Check every finding against
the code or the question data before fixing. **End with a reply note ready to paste, without being asked:** what was
fixed, what was wrong and why, and how to test that better next time.

## Not built in v1

- Anonymous Firebase Auth (Identity Toolkit REST `signUp` plus token
  refresh), so the rules can require `auth != null` and rate-limit on
  `auth.uid`. Today the rules are the only defense on a public URL.
- A per-device daily write cap in the rules, using a `/limits/$deviceId`
  counter.
- Undo or edit for a report that's still queued.
