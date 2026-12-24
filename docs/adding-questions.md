# Adding a new batch of questions

(Moved from README.md. The rules that go with it are in `.claude/rules/questions.md`.)


This is meant to be cheap to repeat, since generating question batches costs
tokens and re-auditing shouldn't:

1. Ask Claude to draft a batch for a category (existing or new). Point it at
   README.md's schema for context if starting a fresh session. Draft into a
   scratch JS file (CommonJS, `module.exports = [...]`) of objects shaped
   like the schema below but **without** `id` — that gets assigned when the
   batch is merged into `data/`. See "Sourcing facts for a heavily-populated
   category" below before drafting `friends` or `big-bang-theory` —
   memory-only drafting is exhausted for both. Alternatively, draft with an
   AI agent that has no context of this repo (e.g. one with web search but
   no filesystem access) using one of the per-category prompts in
   [templates/](../templates/README.md) — each prompt is already
   category-specific and has the agent stamp a `category` field on every
   entry, so you don't need to state which category the file is for when
   handing its output back to Claude — save it in `questions_inbox/` (git
   ignores it) and say so. The prompts ask
   for web search and a `source` link per question; that beats drafting from
   memory in a bank this size, where the remembered facts are the ones
   already in it.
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
   threshold, for you to eyeball directly. See `.claude/rules/questions.md`'s "Duplicate
   detection: what the tools catch and what they miss" for why this
   exists: a batch of generic "who directed/played/composed X for a
   famous film" questions once scored almost entirely below the default
   check's threshold despite ~41% being real duplicates.
   Then vet it with models, the same checks the bank gets:
   ```
   npm run vet-draft -- <path-to-draft.js>
   ```
   It runs `check-draft` again, then on the paid Claude API (Haiku reads,
   Sonnet judges each flag; a 125-question draft costs a few cents): a blind
   fact check, the quality read, and a repeat hunt that sends each draft
   question with every bank and draft question sharing its answer. A draft
   isn't public, so it never goes to a free model. The report is
   `<draft>.vet.json` beside the draft (`vet-draft report <draft>` prints it
   again). Read every flag, both the ones the judge calls real and the ones it
   doubts, and check each against the entry's `source`. Fix or drop each
   entry before merging. In a test with planted faults it caught a wrong
   answer, two broken questions and a reworded repeat, plus a real repeat
   `check-draft` missed.
3. Merge the draft into `data/questions/<category>.json`, removing each
   entry's `source` field and assigning each
   entry a sequential `id` starting one past the current highest number in
   that category, and setting `category` to match. For a category that was
   split out of `general` on 2026-08-01 (see `.claude/rules/questions.md`), the file may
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

   Then run `node scripts/repeats.js list` and `clash`, read the new pairs, and
   mark the fine ones with `ok`. They catch repeats that `validate` skips.

   After the push, run `npm run vet-draft -- record <path-to-draft.js>`. It
   records the vetting's fact check and quality read for every question merged
   word for word as vetted, so the ship reminder only asks for the ones edited
   during the merge. The new questions are public now, so the free models
   (difficulty grading, and a second fact check if wanted) can run on them.
   Then move the draft and its `.vet.json` to `questions_inbox/processed/`.

## Small batches from a free model

`scripts/draft-from-article.js` has a free model draft up to five questions per subject from its
Wikipedia article, and shows it our own questions on that subject. Its header has the commands.

1. The lead picks about ten subjects: `suggest` lists well-known ones the bank barely mentions, most of them dull, so
   choose by eye. Give each its category and the words our own questions would use for it.
2. `run` writes the draft. When the model is busy it stops; the same command carries on.
3. Then steps 2 onwards above, as for any draft: `check-draft`, `vet-draft`, a full read. Remove `source` and `evidence`
   when merging.

In the 2026-12-21 trial (ten subjects) `gemini-3.1-flash-lite` gave about 2 or 3 keepers per article: half of what it
wrote. Showing it our own questions took repeats from up to 7 per set to none. Writing from memory was the worst (a
quarter kept, most wrong facts). The usual reason to reject one is dullness, which no check catches. Two
warnings: an exact quote can still be a wrong fact, because the article is wrong, and the vetting judge
dismissed a flag that was right.

For a TV show, give a fan-wiki page as the title: `friends.fandom.com/The One With The Embryos | friends`. The model
then sees the show's own questions closest to the page's text, since episode titles rarely appear in them. The page's
trivia comes first and its quotes last, because long pages are cut off. Kept: 44% (121 of 276 for Friends, about two
per page). Reword nearly all of them: the drafts name the episode and give long answers. Once the batch is live, run
`node scripts/fan-wiki.js run` and `compare` on it (see "Fan wiki check" in `docs/auditing.md`).

Catchphrases are quicker to write from memory, then look up: search each line on Wikiquote and the show's fan wiki, and
drop what isn't found unless it is famous. The two categories may share a line only as "who says it" and "which show".

**Which model** (600 drafts read, 2026-12-22): `qwen/qwen4-35b-a3b` on NVIDIA kept 45%, with no daily limit seen, about a
minute and a half per subject; add `--parallel=2` for two at once (the user's OK, 2026-12-22). `gemma-4-31b-it` kept about half but is often busy. `nvidia/nemotron-3.5-super-vl:free` on OpenRouter kept 30%
(50 calls a day), and 20% on sports equipment and films, where most drafts were dull. `openai/gpt-oss-120b` kept 15%, mostly too obscure: skip it. Familiar everyday subjects (toys, food,
superstitions, road signs) gave the best questions and almost no repeats. Before a run, check the model's allowance left today.

**Planning a run** (four categories, 2026-12-23): of 1,594 drafts 590 were kept, 31% (Mythology) to 47% (Big Bang Theory), so
draft about three for each one needed. Grading then turns up to 7% Expert, which the app's count leaves out. A run
inserts questions in the middle of the draft file: point at a draft by its question text, never its position. The free
facts and quality checks only read pushed questions, so recheck a rewording after the ship, not before.

## Finding what to draft next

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

## Sourcing facts for a heavily-populated category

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
