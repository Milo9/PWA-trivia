---
paths:
  - "data/questions/**"
  - "data/categories.json"
  - "data/topics.json"
  - "questions_inbox/**"
  - "templates/**"
  - "audit/**"
  - "docs/adding-questions.md"
  - "docs/auditing.md"
  - "scripts/check-draft.js"
  - "scripts/audit.js"
  - "scripts/analyze.js"
  - "scripts/validate.js"
  - "scripts/find-gaps.js"
---

# Offline Trivia: question data

For drafting, merging, auditing and fixing questions. The procedures are in
`docs/adding-questions.md` and `docs/auditing.md`; these are the rules.

## Adding question batches

- Follow the schema (README.md) and the process (`docs/adding-questions.md`). IDs are unique **across the dataset**: use
  a number above any that prefix has ever had, cut ones included
  (check: `git log --oneline -S'<id>' -- data/questions` prints nothing). A cut
  id still has audit records, and players' history, behind it.
- **`general`-derived categories mix `general-NNNN` ids with their own prefix.**
  New questions use `<category>-NNN`. Ignore `analyze.js`'s `nextId()` suggestion
  (it ignores prefixes).
- `dupeGroup` (in `categories.json`) widens the same-answer duplicate check. Every
  category except `friends`, `big-bang-theory`, `business-brands` and
  `tv-catchphrases` shares `"general"`. Check the file rather than trusting
  memory.
- **Before merging, run all of these:**
  1. Confirm the draft loads (`require()` it). An unparseable inbox file looks
     identical to "no file".
  2. For a self-drafted batch, shuffle each question's options (a seeded shuffle
     is fine). Drafts naturally put the answer first, and nothing else checks
     answer position.
  3. `npm run check-draft -- <draft>`, then the same with `--full-answer-audit`.
     **Read the full-audit output in full**; the default pass alone misses many
     real duplicates.
     Then `npm run vet-draft -- <draft>` (models: facts, quality, repeats in
     meaning) and read every flag, the doubted ones too.
  4. **Short-answer pass:** answers under 6 characters bypass every
     answer-matching check. Filter the draft to them, grep the *whole* corpus for
     each normalized answer, and read the stems.
  5. Grep the corpus for each draft's distinctive terms (names, titles, units,
     game terms). Generic "how many X in a Y" questions are invisible to the
     answer checks.
  6. Read the whole draft as `index | answer | question`. Judge the category
     from the question alone: a subject list drifts (sports got limbo and Houdini).
     `node -e "require('<draft>').forEach((q,i)=>console.log(i,'|',q.answer,'|',q.question))"`.
- **After merging, and after any rewording fix, rerun `npm run validate`.** It
  prints only warnings missing from `audit/validate-baseline.json`. Read every
  new one, fix the real ones, then run `validate -- --update-baseline` so the
  judgment calls stop printing. Never refresh the baseline unread. "0 errors"
  says nothing about duplicate warnings.
- **Several files for the same category → one union draft** (tag each entry
  with its source file and index), checked once, then fully read; cross-file
  merges are where reversed-direction duplicates concentrate. Files or waves
  for *different* categories, or successive waves of one category: merge and
  validate each before checking the next, so the live corpus catches
  cross-duplicates.
- **One merge gate for parallel drafting:** each fork writes to its own scratch
  file with placeholder IDs, and `check-draft` runs once on the union before
  real IDs are assigned.
- Over-draft by about 15% (20–25% for accessible-only requests). After
  multi-wave top-ups, reshuffle the whole merged set.
- `validate` near-duplicate warnings are judgment calls; fix only genuine
  rewordings.

### Category notes

- **sports:** the casual-audience rule lives in `templates/sports.md` (single
  copy). When terminology runs dry, use adjacent casual angles: the sport in a
  famous film, idioms from a sport (phrase as "comes from the sport of X"),
  host cities and one-off outcomes, pop-culture moments.
- **catchphrases:** for each quote, grep a distinctive 2–3-word fragment across
  all files; that finds more duplicates than the tools do. Write `…`, not `...`
  (a hedge error in check-draft). "not a"/"actually" hedge hits on quoted lines
  are false positives.
- **tv-catchphrases** asks for the show and overlaps `catchphrases` on purpose
  (no dupeGroup). Only same-format pairs are duplicates, including
  `catchphrases` stems that ask for a character whose name is the show title.
  The commoner miss is a premise reveal: the `catchphrases` answer appears
  inside a tv-catchphrases quote ("…they killed Kenny!", "Seacrest out!").
  Grep each catchphrases answer across tv-catchphrases question text. The same reveal hits friends/big-bang-theory/film-tv answers ("Pivot!", "Bazinga!", "Smelly Cat", "Threat Level Midnight"). Keep stems bare: `Which TV show is "X" from?` (wordier stems flood validate).
  Cut very short generic quotes. Prefer fewer recognizable quotes over padding.
- **friends / big-bang-theory:** an actor-"known for" stem must not name the
  role, because that answers the existing "who plays X" question in its premise.
- **business-brands / food-drink:** before drafting, grep **bare brand names**
  (never padded tokens) against a full-corpus `answer ||| question` dump, and
  read every hit; common words like Target, Hertz or Casio cause false hits.
  Research the fact only once the name is clean. Plain product-identity facts
  are less mined than origin stories. For accessible batches, keep only
  household-name brands, not hobbyist/trade ones (fishing tackle, climbing gear,
  pro audio).
- **civics-law-economics:** "where is [org] headquartered" and legal-term
  definitions get redrafted 3–6 times, invisibly to `validate`. Regroup the file
  by exact answer (`node -e` map of answer → ids), cut true repeats, and keep the
  most distinctive survivor. A shared city is a duplicate only for the same
  organization.
- **general:** before merging a vocabulary/etymology batch, flag stems
  containing a 4+-letter prefix of an
  answer word or matching `named after|takes its name|comes from`, and read each
  hit.
- **Deep categories** (friends, big-bang-theory, general,
  science-technology, animals-nature, …): memory-only drafting of familiar angles
  is exhausted. Dump the category's answers and read them for thin sub-domains.
  A term that appears only in `options`, never as an `answer`, is a cheap green
  light. Try the abstract-vocabulary axis (concepts, not instances). Concept
  definitions often already exist in another dupeGroup category, which only
  `--full-answer-audit` finds.
- **Accessibility-constrained drafting** ("accessible, not niche") hits the most
  mined layer and loses about a third of drafts. Pick categories by grepping
  concrete candidate facts against the full corpus; the templates' covered-theme lists are incomplete
  in both directions, so read them to the end anyway. Avoid bare
  "who/what is [major entity]" stems. Research-driven drafting of untouched
  entities beats memory.

## External-agent drafting (templates)

- `templates/<slug>.md` is a copy-paste-only prompt per category
  (`templates/README.md` is the index). Claude maintains them; the user copies
  them as-is. Drafts self-declare `category`, carry no `id`, and give a
  `source` link per entry; remove `source` when merging.
- Vet every draft with `npm run vet-draft -- <draft>` after `check-draft`
  (procedure: `docs/adding-questions.md`). A draft isn't public: it may go to
  the paid Claude API (the user's decision, 2026-12-21) or a model on this PC,
  never a free model (`vet-draft` refuses others). After
  the push, `vet-draft -- record <draft>`.
- Each template's **ALREADY WELL COVERED** list names themes, not single
  questions, and stays short (about 5–12 lines). After a batch, add the *theme*
  behind its repeats, or widen an existing line; don't list individual facts.
  Repeats are caught by the checks, not the list.
- No dated notes, batch history or "still open" angles in a template: they go
  stale and drafters aim straight at an "open" angle. History goes in git.

## Duplicate patterns the automated checks miss

A clean `check-draft` run is not a clean batch; observed duplicate rates range
from 3% to 48%. Look for:

- the same fact reworded past the thresholds (an added epithet, short generic
  phrasing): grep distinctive terms
- the same fact with a different number or unit
- reversed direction (a description asking for the name vs. the name asking for
  the description; author ↔ work)
- **premise reveals the answer:** another question's stem already states the fact
- a shared *artist/author* is not a duplicate; a shared *specific work* is. Two
  different quantities about one entity are not duplicates
- near-identical draft-vs-draft answers ("Acadia"/"Acadians")
- singular/plural answer mismatches ("Public good"/"Public goods"), which hide
  the pair entirely
- an answer shared by 3+ questions, which `validate` skips
  (`MAX_ANSWER_GROUP_SIZE = 2`). On any confirmed duplicate, grep the whole corpus
  for the entity, since triplicates happen
- cross-dupeGroup straddles (film-tv vs friends/big-bang-theory,
  business-brands vs any other category), checked by hand

Budget for a residual ~5% that only a side-by-side read finds.

## Factual-error patterns worth verifying, not just deduping

Use WebSearch for uncertain or hard-difficulty specifics, batched per entity;
use judgment for the obviously fine.

- **Distractor-correctness bugs:** a "wrong" option that is also true (a synonym,
  two both-current things, a shared parent company/publisher, the same person
  holding both achievements). Check every distractor, not just the answer.
- **Incoherent sequence stems:** "what comes between X and Y" when they're
  adjacent. Actually count the sequence.
- **Real-world ambiguity:** more than one option is correct (Luxembourg and
  Switzerland both border France and Germany). Narrow the options or cut.
- **Knowledge-cutoff trap:** compare today's date with the event date. Never guess
  outcomes after the cutoff. Present-tense CEO/parent-company/structure claims
  need an as-of pin or a fresh check.
- **Near-synonym option sets** in vocabulary questions: swap distractors for words
  that don't fit. Pin the stem only with a verified fact, and never assert folk
  etymology.
- **Malformed options carrying leaked drafting reasoning:** an option containing
  " but ", "trick:", "is same" or "?". Replace it with a clean option.
- Named-thing confusion (probe vs. mission), wrongly generalized attributes,
  anachronisms. Verify old merger/founding counts and years with a second,
  narrower search.
- **Stale record-holder / superlative claims:** pin with "as of …" or rephrase as
  "the first". Corpus spot-check: `as of|currently|current|tied with|record|most
  recent|latest|newest`.
- **Self-answering stems:** the answer is named in, or spelled inside, the stem
  (e.g. "Samsonite… which Biblical figure?"). Reword or cut.
- **Fill-in-the-blank fragments:** every question must be a direct question
  ending in `?`.
- **Answer-leak via option-length/format, not text:** a long correct answer next
  to short distractors; trim the answer to match. `answerLengthLeak` in
  `validate.js` (answer ≥30 characters and more than twice the longest
  distractor) is a validate warning, a check-draft advisory and an `audit.js
  next` lead. Answers padded with parentheticals, Latin names or reasons
  ("Monotremes (egg-laying mammals)") are the usual cause.
- **Answer-leak via a discriminating word in the stem** that appears in the answer
  but no distractor. Reword the stem. The same goes for a hint only the answer fits:
  a logo that hides a "C" needs wrong options that start with C.

## Duplicate detection: what the tools catch and what they miss

- `validate.js`/`check-draft.js` group by normalized answer:
  `MAX_ANSWER_GROUP_SIZE = 2`, `SAME_ANSWER_MIN_OVERLAP = 0.55`,
  `MIN_ANSWER_DUPLICATE_LENGTH = 6`, compared within a dupeGroup. These gaps are
  deliberate noise control; don't lower them, cover them with the manual passes
  above.
- `check-draft` also compares the draft against itself (`findInternalDuplicates`,
  with no overlap floor; `GENERIC_ANSWER_KEYS` excluded).
  `--full-answer-audit` lists every corpus match for each draft answer across
  the whole corpus, ignoring dupeGroup, above the 6-character floor.
- `validate` keeps its reviewed warnings in a baseline (`--all` prints
  them). A reworded question's warnings come back as new, which is intended.
- **Shortening an answer can expose a duplicate** that the old long answer hid
  from the same-answer checks. After trimming answers, rerun validate and group
  the new answers across the corpus.

## Auditing existing questions for accuracy

- Always pull work with `node scripts/audit.js next`; it's the single source of
  truth. Review **every** question in the chunk, and explicitly ask of each of the
  three distractors whether it's also defensible. Apply both checklists above.
- `next` prints leads, not verdicts: same-answer matches (whole corpus, trailing
  "s" stripped, short answers matched within the category), answer-leak
  length, leaked reasoning, unpinned superlatives, and backlog notes.
- **If a duplicate's sibling hasn't been reviewed yet,** don't cut it; that would
  mark it reviewed. Park it with `audit.js note <id> "…"`, but only when the pair
  can't resurface by itself: the answer text differs, the answer is short and
  cross-category, or every sibling is done or orphaned. If a sibling was already
  reviewed, cut the new duplicate immediately. Run `audit.js backlog`
  periodically.
- Convergent chestnuts recur *within* a category across chunks (nature, science,
  space especially). Watch for a familiar core fact.
- Fix directly in `data/questions/<category>.json`; run `validate` after each
  chunk; then `audit.js complete <chunkId> --issues=N --notes="…"`. Ship once at
  session end with the chunk ids and issue counts. Stopping mid-chunk is fine
  (it stays in progress). Don't hand-edit chunk membership; use `--chunk-size` on
  the next pass.
- **Structural gaps in the audit passes:** orphans are ids added after a pass
  started. `audit.js status` shows current counts (don't trust numbers written
  down). `new-pass` folds them in automatically; `append-orphans` pulls them in
  early. The 12 categories split from `general` have no `topics.json`
  entries.
- **Badly made questions** (`audit.js quality`, see `docs/auditing.md`): fix the
  options or stem first, cut second, and mark the fine ones `quality-ok`. Add "as of" only to facts that
  can change, never to rivers, rules, headquarters or definitions. Being
  obscure isn't a reason to cut on its own.
- **Rewording to a new angle:** grep the new fact and answer across the whole
  corpus first; the new angle often already exists (a TKO, Gunther's Dutch). A
  new stem or date pin must not state another question's answer ("Africa's most
  populous nation").
- **After any fix pass, run `node scripts/repeats.js list` and `clash` as well as
  `validate`.** Rewording both makes repeats and uncovers ones the old wording hid.
- **A model's "real" verdict on a flag is a lead.** Deliberate trick questions
  (the capital of Singapore or Monaco) stay, and check the keyed answer yourself
  before believing "the answer doesn't fit".
- After a script edits `data/questions/`, run `npm run stamp` before reading the
  diff: it restores the one-question-per-line layout.
- Duplicate pairs needing explicit tracking live only in `audit/backlog.json`.
- **Orphan chunks of generic layers** (music basics, world-cultures dress and
  holidays, mythology-religion easy/medium, food-drink brand identity)
  re-draft older questions at about 50%, and most hits are premise reveals
  that `next` doesn't flag. For each question, regex-grep its key term across
  every category's question *and* answer text before judging it. Watch for
  sibling pairs inside the same batch too (brand-history stem naming what
  the brand-identity sibling asks; Scylla/Charybdis-style mirrors).

## Known backlog / do-not-re-flag

Settled: genuinely different facts despite high similarity.
`general-492`/`general-1857` (largest vs. second-largest country by land
area), `general-1375`/`general-2046` (rugby union vs. rugby league try value),
`friends-184`/`friends-627` (Ross's marriage count vs. divorce count, a running
joke), `general-3660` (biological tautonym, "Gorilla gorilla") vs.
`general-3963` (linguistic tautonym, "bonbon"; verified 2026-08-13).
