# Auditing existing questions for accuracy

(Moved from README.md. The rules that go with it are in `.claude/rules/questions.md`.)


**Start here:** `npm run health` shows what has been checked, what is open and
what is due, in one screen.

## Tried already (read this before changing the process)

Add a row whenever something is tried, above all when it fails. Details are in
`docs/lessons-learned.md`, "Audit experiments".

| Tried | Result | Verdict |
|---|---|---|
| Reading every question in chunks (`audit.js`) | Still missed about 1 wrong question in 54 | Keep, but not enough alone |
| Another model answering blind (`second-opinion.js`) | 442 real flaws in 23,865 questions; 1 lead in 4 was real | Keep; run it on new and edited questions |
| Fixing from a lead without checking it | Most leads are the model's own mistake | Never |
| Another model drafting questions | 40 of 50 were repeats | Not worth it unless the template is current |
| Cutting what looks too obscure to us | The owner kept 37 of 40 we expected to lose | Don't cut for obscurity alone |
| Trusting the easy/medium/hard labels | "Medium" covers all five graded levels | Unreliable; regrade |
| Grading with a "how many would know" number plus a level | Model mixed up the two; whole batches spoiled | Ask for the level only, and reject lopsided batches |
| Calibrating difficulty on one person's answers | Only shows that hard is harder than easy | Sanity check only, never for cut-offs |
| Stricter length and wording rules in `validate` | Would add about 890 warnings | Keep them as leads in `audit.js quality` |
| Another model reading against a checklist (`quality-read.js`) | First pilot: 6 of 18 flags real, mostly "this is easy" complaints | Only with the second look below |
| A second look at every flag | Threw out 10 of 16 real broken questions | Second look at giveaway flags only: then 9 of 13 flags real over 600 questions |
| Asking the model to spot answers that are too long | Caught 7 of 30; the free length rule caught 30 of 30 | Leave length to the rule |
| Ignoring "as of 2026" when comparing questions | Showed 10 repeated questions that the date had hidden | Keep, in `validate.js` |
| Comparing every pair of questions with the same answer (`repeats.js`) | About 1,900 pairs to read; 540 repeats cut, which `validate` had missed because it skips answers shared by more than two questions | Keep; run it after every batch |
| Comparing show questions with fan-wiki episode pages (December 2026: a free model reads each page beside its 40 closest questions and must quote the sentence that contradicts one) | 476 pages, 54 of about 2,000 Big Bang and Friends questions flagged: 28 had a wrong fact and 7 needed clearer wording, after earlier checks had passed them | Keep, for any category with a detailed source; read each flag against the page |
| Looking for the fan-wiki sentence that backs up each show question (`fan-wiki.js`, December 2026) | All 2,292 Friends and Big Bang questions read in one evening, free: 326 to look at, 48 changed and 21 cut, after every earlier check had passed them | Keep; run it on new and changed show questions. How, and which models: "Fan wiki check" below |
| The same against Wikipedia for the other categories (`wiki-check.js`, December 2026) | Trial of 300 older questions, free: 26 to read, 3 wrong facts and 1 with two right answers, after every earlier check had passed them | Keep. Full run on the older questions started 2026-12-24; how: "Wikipedia check" below |
| Judging every option on its own, without saying which is keyed (`option-check.js`, December 2026) | Trial of 190 questions: 6 flags, 3 worth fixing, after every earlier check had passed them. On 67 faults we had fixed before, 10 questions per call found about 60%, 20 per call about 40% | Keep. How: "Every option on its own" below |
| Fixing by hand every question that gives away another's answer | Over 1,200 possible pairs, and new batches add more | Don't; `buildRound` now keeps such pairs out of the same round |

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
the stored answer) against the checklist in `.claude/rules/questions.md`'s "Factual-error
patterns worth verifying" section — same checks used when vetting a new
draft, just applied to content already in `data/`. `next` also prints:
- `^ same answer also used by <id>: "…"` under any question whose answer
  matches another elsewhere in the corpus (no threshold — treat every hit
  as a lead, not an automatic verdict; see `.claude/rules/questions.md` for why it's
  deliberately looser than `validate.js`'s own same-answer check, and for
  what it still can't catch — reversed-direction or same-fact-different-
  wording duplicates need your own judgment regardless).
- `! possible answer-leak: answer is N chars vs. longest distractor M
  chars` when the correct option reads as a full sentence next to much
  shorter distractors — see `.claude/rules/questions.md`'s "Answer-leak via option-
  length/format" for why that alone can give the answer away.
- the quality leads below, and how many questions share this one's template.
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
reviewing it (see `.claude/rules/questions.md`'s "If a duplicate's sibling hasn't been
reviewed yet" rule). `node scripts/audit.js note <id> "…"` parks a note
for that id in `audit/backlog.json`; the next time `next` hands out a
chunk containing that id, the note prints inline as `! BACKLOG: …` so
there's no need to remember it or re-check `.claude/rules/questions.md` prose. Because a
chunk already marked `done` will never be handed out by `next` again,
`node scripts/audit.js backlog` lists every parked note regardless of
chunk status — the only way to see notes attached to already-`done` or
orphaned ids, which need acting on directly rather than waiting for a
future `next` call that will never come.

## Quality sweep (badly made, not wrong)

`scripts/quality-leads.js` finds questions that can be answered without knowing
anything, or that read badly. It's free, and its hits are leads to read.

```
node scripts/audit.js quality                               # counts of open leads
node scripts/audit.js quality --type=stem --limit=50        # list one type
node scripts/audit.js quality --type=runs                   # templates used 8+ times in a category
node scripts/audit.js quality-ok <id> ...                   # read and fine: stop flagging it
```

Types: `length` (the answer is much longer than the other options), `stem` (a
word only the answer has is in the question), `asof` ("as of 2026" on
something that never changes), `wording` (cut short or missing an article).
`quality-ok --type=stem` marks only that kind of lead as fine; a new kind found
later still shows. `stem` ignores grammar words (where, after, their).
All 1,061 open `stem` leads were read on 2026-12-20. Most were worth a rewrite:
about 980 questions, by dropping the answer's word from the question (an inventor's name, a title,
a place). Fine ones are mostly capitals ("Mexico City"). Rewriting exposes old
repeats the wordy version hid, so afterwards compare each edited question with
every other question that has the same answer; `validate` finds only a few.
All 805 open `length` leads were read on 2026-12-20 too: about 650 rewritten, 136
marked fine (long names and titles). Trim the answer to its core first; only
lengthen the other options when the long form is the point. Trimming also exposed
answers that contradicted another question, so check the source, not just the twin.
Prefer fixing the options or the stem over cutting. A run isn't bad in itself
(capitals are fine); it's bad when nobody would know the answers, like the
orbital periods of minor moons. Show the user a new kind of run before cutting it.

## Repeats (the same fact asked twice)

```
node scripts/repeats.js list            # same answer, however it's written
node scripts/repeats.js clash           # alike, but the answers differ
node scripts/repeats.js ok <id> <id>    # read, and different enough to keep both
```

Free and local. Read every pair: about half are fine (two facts about Venus,
an Olympics or Morse code series). `ok` verdicts are in `audit/repeats-ok.json`
and lapse when either question is edited.

- First sweep, 2026-12-20: every pair at the default cut-offs was read. Below
  0.45 about 1 pair in 4 was a repeat, against about 1 in 2 above it, so
  going under 0.4 isn't worth the reading.
- Keep the version with the cleaner wording and the correct fact. `clash` also
  finds contradictions: two crocodile-tongue questions disagreed, for example.
- Catchphrase pairs ("which character says X", "which show is X from") overlap
  on purpose. Leave them.
- Giveaways (one question printing another's answer) reached up to 39% of
  single-category rounds. `clashes()` in `game-logic.js` handles them when the
  round is drawn, so they need no editing. The Daily doesn't use it, since that
  would change everyone's picks.

### Repeats in different words (`dupe-hunt.js`)

`repeats.js` needs shared wording. `scripts/dupe-hunt.js` sends every group of
questions that share an answer (about 6,100 questions in 1,900 groups) to a
model, which names the pairs that test the same fact. Pairs marked with
`repeats.js ok` are skipped. Progress is in `audit/dupe-hunt.json`, and a
group is sent again only when one of its questions changes.

```
node scripts/dupe-hunt.js run --provider=gemini --model=gemini-3.1-flash-lite
node scripts/dupe-hunt.js exam --provider=<p> --model=<m>   # 20 known repeats; before trusting a new model
node scripts/dupe-hunt.js leads
node scripts/repeats.js ok <a> <b>; node scripts/dupe-hunt.js done <a> <b>   # different facts
```

**Models** (the exam, 2026-12-23): Haiku 5.5 found 19 of 20, Flash-Lite 3.1 17 (it found these pairs in the
first place), Flash-Lite 3.5 only 1, so `run` refuses it. Its "0 pairs" on 2,935 questions meant nothing: a run
that finds none needs an exam before it counts as clean.

First run, 2026-12-20, Flash-Lite 3.1: 60 free calls, 74 pairs, 37 real
repeats cut (Gandhi twice, Venus as hottest twice, Faraday's law twice...).
The prompt needs its "same answer is not enough" examples: without them, 22
pairs from 600 questions held 5 repeats, against 5 of 6 with them. The tighter
prompt missed one real pair (the Tommy rock opera), so it trades some recall
for far less reading. Catchphrase pairs and "capital of X" against "city with
feature Y" are the usual false alarms.

### One fact asked both ways round (`--mirror`)

"Who painted X?" and "What did Y paint?" have different answers, so the two checks above don't see them. `repeats.js mirror` finds
the pairs in which one question prints the other's answer (free and local, 2,074 on 2026-12-27; under half are real), and a model sorts them:

```
node scripts/dupe-hunt.js run --mirror --provider=groq --model=qwen/qwen3.8-27b --batch=40   # then Flash-Lite 3.1
node scripts/dupe-hunt.js leads
```

- **Models**, on 80 pairs the lead judged first (35 real): Qwen 3.8 27b found 31 with none wrong, Flash-Lite 3.1 found 30 with 1 wrong, 3.5 found 26 with none, both together 32.
  gpt-oss-120b found 24 with 5 wrong. Gemma 4 31b was as careful but very slow. Test every free model, also those `can-run` does not
  list for a check: Qwen was found only after a day of waiting had been planned. Nemotron read 20 pairs in 3 minutes, too slow. The two runs share a state file: one after the other.
- A year against a name isn't a repeat (knowing the battle isn't knowing its date), and the search leaves those out. Nor is a second
  question that asks something new: the author of a book, and its narrator.

## Quality read (Codex with a checklist)

`scripts/quality-read.js` has Codex read questions for being guessable, unclear,
badly optioned, out of date or offensive. It doesn't judge facts or difficulty.

```
node scripts/quality-read.js run --limit=500     # resumes where it stopped
node scripts/quality-read.js leads               # read these; fix, don't cut
node scripts/quality-read.js resolve <real|false> <id> ...   # before fixing
node scripts/quality-read.js exam                # score the checklist
```

Every batch hides one broken question, and a batch that misses it is rejected.
Giveaway flags get a second look at the end of a `run`.

Two runs can go side by side if they save different files and use different models. Every command that
saves a shared `audit/` file refuses while another live run is saving it (`claim` in `run-log.js`; a new
script that saves one must call it). `quality-read.json` is the exception: `quality-read.js` makes every
save through `changeFile`, so a first read, second reads with different `--first-reader`s, a judge and
`resolve` may all run at once; two reads of the same questions still refuse. On the same model the runner makes them take turns, so the second
mostly times out; a run warns about that when it starts.

**A judge on the flags** (`node scripts/quality-read.js judge --provider=claude --model=claude-sonnet-5-5`):
a stronger model gives its verdict on every open flag, of every kind, and writes it onto the flag
(`judge: {model, real, why}`). It drops nothing: you still settle each flag. `leads` and the dashboard
show the verdict, judged-real flags first. It can run while a read is still going.
`judge-exam --first=claude:claude-haiku-5-5` tests the whole chain on the exam. 2026-12-20: Haiku's
first read 36/50 with 1 false alarm, after its own second look 34/1, after Sonnet's judgement 34/0
($0.04): the judge dropped no real flaw and every false alarm. On the bank it judged 272 flags for
$0.18: 152 real, 120 doubted. Of the 152, 145 were reworded, 4 were duplicates (two hidden until the
rewording, two created by it) and 5 were fine as they were: the classic trick questions (capital of
Singapore, Monaco, Panama), a correct keyed answer the judge misread (Frozone does say "Where is my super
suit?"), and a dinkus/asterism pair the judge itself called different. So "real" is a strong lead, not a
verdict. Rewording made 9 new repeat pairs: run `repeats.js list` and `clash` after every fix pass.
Of the 120 it doubted, 85 were fine but 35 still had a smaller real problem (a grammar slip, an
option that contradicted the stem, a wrong premise such as friends-766), so read the doubted ones
too; "doubted" isn't "fine". 4 more were cut as repeats once reworded.

A second night, 2026-12-22: 334 flags on about 16,100 questions, from Nemotron and Gemini second reads. Sonnet
judged 231 real and 103 doubted ($0.22); 218 of the 231 and 17 of the 103 were changed. About 20 were cut because
the rewording showed that the bank already had the fact: before writing a new angle, search the bank for its key
words and its answer. Two flags about something else hid a wrong fact (a quote given to the wrong character, a wrong
year), so check the whole question, not just the flagged part. The fact rechecks of the same night: 234 leads, 31
judged real, and only 15 of those needed a change, mostly a wrong option that could also be right; 17 of the 203
doubted ones did too.
The check of what that night shipped (718 new and edited questions, none of it judged by a paid model): 6 quality
flags, 4 changed; 29 fact leads, 2 changed. Reading the related questions turned up two repeats that no check had
flagged: a stem that named another question's answer, and the same term asked twice with the answer worded differently.

**Combining cheap passes** (`node scripts/exam-combos.js`): every `exam` saves each question's
verdict to `audit/exam-verdicts.jsonl` (first read as soon as it's done, final after the second look),
and the script scores single runs, "any of" unions, "2+ of" votes, and "B:broken" (trust B only on broken
flags) with no new calls. First findings, 2026-12-20, from two runs each of Flash-Lite 3.1 and 3.5:
a cheap model's *own* second look is what wrecks its score (Flash-Lite 3.5: 25 and 34 caught on the first
read, 6 and 34 after its second look), so leave the second look to a strong model. The union of all four
first reads caught 39 of 50 with 13 false alarms (Helium alone: 35 and 1); Flash-Lite 3.1 #1 + 3.5 #2:
35 and 6.

The last 3,375 older questions got their second read on 2026-12-23 (Nemotron 3,013 in 169 min, Flash-Lite 3.1 the rest):
28 flags. Sonnet called 19 real, the lead 25: it wrongly doubted "traditionally 5 oceans" (that was 4) and
weak options (general-3664, general-3941). So read the doubted ones too.

**A second read** (`run --reread [--first-reader=<model>]`): a different model reads questions
already read once; the stamp goes to `state.reread`, so the first reader stays on record, and its
flags join the open ones (an open flag from the first read is kept). Free models take Haiku's first
reads (`--first-reader=claude-haiku-5-5`); Haiku takes the rest. The dashboard has a row for it.

**NVIDIA's free tier** (`--provider=nvidia --model=<id>`, no `--thinking` sent): no daily limit
published, about 40 calls a minute. Answers are slow in its queue: Nemotron 3.5 Super VL took 204 s
for 20 questions and timed out on the next at 290 s, so use `ASK_TIMEOUT_S=600`; Qwen 4 35B gave no
answer within 290 s even at 20 (the quality exam's smallest batch). Nemotron's quality exam, first read: 34 of 50, 1 false alarm
(its second look never came back: use `--no-second-look` and `judge`). Its first 400 questions that Haiku had
passed took 39 minutes and gave 8 flags; Sonnet called 5 real, and 7 were worth a fix. Ids: `free_agent.py models --provider nvidia`.

**Watching a run:** `npm run dashboard`, then open http://localhost:8795. It shows each run in progress
(progress, time left, flags, speed, tokens, the call in flight), what waits to be retried, calls and spend per provider,
the flags as figures (read the flags themselves with each tool's `leads`), recent runs, and the output. "Records", closed until
clicked, holds the exam scoreboard, "Checks so far" (every check's coverage of today's bank, flags and real ones, built from
the audit files by `scripts/check-history.js`, so a new check needs a row there) and the bank's size by
day from git. Every runner logs `run_start` with `tool` (or `check: "fact"`) so the page can name it. `npm run dashboard-watch` checks the page and the log every 20 s and prints
one line per problem (page errors, NaN/undefined on the page, failed or stopped runs, a run quiet for longer than its call limit),
for Claude Code's Monitor tool to watch. "Waiting to retry" lists models whose run stopped busy (503, 429) or out of its daily allowance in the last 24 h, with a countdown (busy: a suggested hour; a daily limit: the provider's reset); a row clears when that model next works. A local (LM Studio) run shows the loaded model, tokens and speed of the answer being written, and free RAM and card memory, in its card and the Output. `quality-read.js` logs its events to `~/.offline-trivia/runs.jsonl`
(`scripts/run-log.js`); exam scores before 2026-12-21 were added to it from these notes.

A run that ended with work left and no summary (stopped by hand, crashed) is listed there too, as "unfinished", for a day or until the same kind of run ends properly or is going on the same model.
After changing the page, run `npm run dashboard-check`: it draws a made-up log with two live runs, a failed one and a dead one, and checks that each shows, that the layout holds at six widths, and that Running now, Waiting to retry and Calls and spend need no scrolling at 2194x1073, the page area of the screen it is watched on (`USER_SCREEN` in the script). The header says "on track", or which run is slow (no batch for 3 times its usual) or stuck (4 failed tries in a row, silence past the time limit, or no batch for 1.5 time limits): `healthOf` in the page. `--page=<file>` checks a copy, so the live page stays up while you work on it.
The output on the right is a read-only console (`?` lists its keys: search, follow, filters, the line as printed, `:grep`, `:runs`). It adds lines and never redraws them, so a selection or a search survives the refresh; older lines come from `/api/output` on request. `dashboard-check` presses every key.
`npm run can-run` lists each free model's calls left beside the work that is waiting, and says what to start now (`--wait`: ends as soon as something can). A new check or a newly tested model goes into `SUITS` and `waitingWork` there: until 2026-12-27 the Wikipedia check was missing, so it said "nothing" while 4,000 questions waited.

**Gemini instead of Codex:** add `--provider=gemini` (to `run`, `confirm` or `exam`). It
goes through the local free-agent runner, kept outside this repo (its path is in
`~/.offline-trivia/free-agent.txt`, its CONTRACT.md beside it; `free_agent.py usage` counts today's calls) with 150 questions a call, and records the model
that answered. At the daily limit it stops with progress saved. A cut-off answer splits the
batch in half, and so does one not back within the timeout. Run `exam` with a model before trusting its flags. On 2026-12-20 `gemini-helium`
passed (table below; about 6 calls of its 20 a day). `gemma-4-31b-it` (14,400 a day; the script
leaves out `--thinking` for Gemma) scored 25 and 1: only 11 of 32 giveaways, but 14 of 18
broken (Helium 9). Flash 3.6 was the same kind: 13 giveaways, 15 broken. `gemini-4-hydrogen` returned 503
"high demand" in the morning and passed later, but in a real `run` 150 a call never came back within
170 s: use `--batch=80` (a batch that times out is split in half by itself). Its first 320: 5 flags, all real.
Flash 3.6, first 560 read: 24 flags with no second look (the day ran out first), 18 real, 3 of them
also repeats. Noisier than Helium, as its 5-false-alarm exam row says. `gemini-3.8-flash` never finished: no answer within
170 s twice, then passed (timeouts look like Google's load, not batch size).
**One exam run is noisy:** Flash 3.6 caught 28, then 43, on the same prompts (the exam sends two
halves of about 80, so a `--batch` above 80 changes nothing; a smaller one splits them). Run a model twice before ranking it. Flash-Lite 3.5 swung
from 33 to 11, so the Lite models aren't trusted for the read. `gemma-4-26b-a4b-it` timed out (170 s).
First real Helium run, 2026-12-20: 1,800 read in 15 calls, 20 flagged, 14 left after the second
look, all real (0.8% of those read; Codex found 2%). Half were "as of" pins, the rest giveaways and
one repeated option.
`--provider=claude [--model=claude-haiku-5-5]` calls the Claude API through the free-agent runner, paid
from the plan's monthly API credit (the runner stops at $5 a day since 2026-12-21, with no monthly cap; the dashboard shows the spend). `--provider=claude-cli` calls Claude through the Claude Code command line
(`claude -p`, no tools, from an empty folder, no saved session): it uses the plan's session allowance, about 75 s and 100K tokens (mostly thinking) per exam. `--provider=openrouter --model=<id>:free` uses OpenRouter's free models instead: 50 calls a day across
all of them (UTC day), 80 questions a batch by default; "medium" effort is sent as "high", which
GLM and Intellect need. First exam tries (2026-12-21 UTC): GLM 5.3 and Intellect 4 got "provider busy" (429 upstream), Nemotron 3.5
timed out; OpenRouter counted only 1 of those calls against the 50. Second try: GLM and Intellect busy
again; Nemotron at `--batch=30` finished the first read, 39 of 50 with 1 false alarm, then timed out on
the second look. `--loose` (any free-agent provider) leaves out the schema and asks for the JSON in the prompt, for
models that can't enforce one; tested offline. Nemotron 3.5 Lightning timed out at 80 a batch; Nemotron 3 Ultra
returned HTTP 400 even on "2+2" (its host, 2026-12-20). Tested offline with a fake server: `FREE_AGENT_HOME` and `FREE_AGENT_GEMINI_URL` point the
runner at a scratch folder and a local server.

The first 7,000 of the ~21,000 never-read questions were read on 2026-12-20, in random
order: 228 flags left after the second look, 140 real (2% of those read), for about 1.5% of
the monthly Codex allowance per 1,000. Mostly a distractor that repeats or overlaps the
answer, a question that names its answer, or garbled wording. `ages` flags were nearly all
false. Record verdicts (`resolve`) before applying edits: a verdict belongs to the wording
that was flagged.

**Changing a check? Run `exam` before and after.** `audit/exam.json` holds 80
real past flaws with their repaired versions: catch the first, leave the second
alone. Scores on 2026-12-19, leaving out length flaws:

| Check | Flaws caught (of 50) | Repaired versions flagged (of 49) |
|---|---|---|
| Word rules (free) | 39 | 5 |
| Checklist, first read | 39 | 11 |
| Checklist with second look | 30 | 4 |
| Same, `gemini-helium`, 2026-12-20 | 35 | 1 |
| Same, `gemma-4-31b-it`, 2026-12-20 | 25 | 1 |
| Same, `gemini-3.5-flash-lite` (500 a day), 2026-12-20 | 33 | 5 |
| Same, `gemini-3.6-flash`, 2026-12-20 | 28 | 1 |
| Same, `gemini-4-hydrogen`, 2026-12-20 | 31 | 0 |
| Same, `gemini-3.8-flash`, 2026-12-20 | 40 | 4 |
| Same, `gemini-3.6-flash`, second run, 2026-12-20 | 43 | 2 |
| Same, `gemini-3.1-flash-lite`, 2026-12-20 | 24 | 3 |
| Same, `gemini-3.5-flash-lite`, second run, 2026-12-20 | 11 | 3 |
| Same, `claude-haiku-5-5` (`--provider=claude-cli`), 2026-12-20 | 42 | 6 |
| Same, `claude-haiku-5-5` (`--provider=claude`, the API), 2026-12-20, $0.01 | 35 | 1 |
| Same, `claude-sonnet-5-5` (`--provider=claude`), 2026-12-20, $0.09 | 46 | 8 |

Scores move by 2 or 3 between runs. Don't keep tuning on the exam: judge a change
on a few hundred fresh questions as well. If the checklist changes, raise
`CHECKLIST_VERSION`, which makes every question unread again.

## Fan wiki check (scenes that never happened)

`node scripts/fan-wiki.js` (`fetch`, `run`, `compare`, `list`) asks for the wiki sentence that answers each Friends and
Big Bang question. It finds what a blind second opinion can't: invented scenes, because models "remember" those too.

**How it works, and why:**
- This PC finds the 8 best passages for each question; the model only reads those. So the wiki is no limit on a model.
- The model must copy the sentence before it answers. When it gave a verdict first, it made the evidence fit.
- It never sees our answer. Shown it, the model "supported" scenes that never happened. A second, small call compares
  what it found with our answer.
- Test a model or a changed prompt on known bad and good questions first. The exam here was 14 questions already proved
  wrong or invented and 49 good ones, in their old wording (`--bank=` takes a saved copy).

**Models on that exam, 2026-12-23** (wrong ones caught of 14, false alarms of 49; the compare step by Groq's gpt-oss-120b):

| Model | Caught | False alarms | Batch and speed |
|---|---|---|---|
| Gemini 3.8 Flash | 14 | 0 | 24 to 34 a call; 544 questions in 6 min. The best |
| Gemini 4 Hydrogen | 14 | 0 | 24 to 30 a call, about 1 min each |
| Gemini Helium | 14 | 0 | 16 a call; timed out once at 24, slow |
| Gemini 3.6 Flash | 13 | 0 | 24 to 28 a call |
| Gemini 3.5 Flash-Lite | 13 | 0 | 10 a call, two at once |
| Gemini 3.1 Flash-Lite | 13 | 1 of 14 tried, and that question was badly worded | 18 a call, two at once; 240 in 2 min |
| Nemotron 3.5 Super VL (NVIDIA) | 13 | 0 | 6 a call; 3 to 9 a minute, slower when busy. No daily limit |
| gpt-oss-120b (Groq) | 12 of 13 tried | 1 of 34 tried | 5 a call, 5 passages, `--tpm=7000`; best kept for `compare` (40 a call) |
| Gemma 4 26B | 11 | 0 of 46 tried | 4 a call, `--tpm=15000`. Not good enough |
| Gemma 4 31B, Qwen 4 35B (NVIDIA) | not finished | | "Busy" and timeouts; half done or less in 9 min |

**Count the text a model may read, not just its calls.** Gemma has 14,400 calls a day but 16,000 input tokens a minute, so
big batches stop it. The Flash models have 20 calls a day but 250,000 tokens a minute, so 20 calls at 24 to 34 questions
beat thousands of small ones. A "busy" reply (503) uses up a call too: expect 8 to 19 good calls out of 20.

**Reading what it flags** (1 flag in 5 was worth a change):
- "Not found" is mostly fine: the search missed the passage, or the wiki says it in other words. Look the fact up on the
  episode's page before changing anything. Kept drafts have the page (`source`) and the sentence (`evidence`), which settled
  the late Big Bang ones in a minute. Read the sentence yourself: one draft had taken "she" for the wrong woman.
- Real ones fall in four groups: a scene that never happened (Bamboozled as Ross's Thanksgiving game), the right scene with
  the wrong person (Monica, not Ross, is the sore loser), a true answer with a false detail in the question, and two answers
  that are both right (Joey and Chandler were both best man).
- Don't pass a flag from memory. The lead once passed big-bang-theory-436 as right; this check then showed that it had the
  two boys the wrong way round.

**Titles as answers.** The Big Bang template bans episode titles as answers, but older questions had them (24 cut, 5
reworded). `check-draft.js` now refuses them for that show. Friends titles are fine: they describe the episode.

## Wikipedia check (facts every model "remembers" wrongly)

`node scripts/wiki-check.js` (`find`, `run`, `judge`, `status`, `leads`, `resolve`) is the open-book check for everything but the two shows
that have a fan wiki. A model names the articles, this PC picks the passages, and two models answer from those alone.
They see the options but never which one is ours.

- **Use both Flash-Lites** (3.5 and 3.1, `--batch=20 --jobs=2`): each found a mistake that the other missed. On 80 questions
  from the fact exam each caught 18 of 40 bad ones, with 5 and 6 false alarms on the 40 fixed ones. The bigger free
  models were too busy to finish.
- **Twenty questions a call is as good as ten** (100 known questions, half with real errors): 3.5 flagged 27 against 25,
  3.1 31 of 50 against 26 of 40, with at most one false alarm.
- **Other readers, as an extra pair of eyes beside the Flash-Lites** (2026-12-26):

  | Model | Caught | False alarms | Batch and speed |
  |---|---|---|---|
  | `nvidia/nemotron-3.5-super-vl-120b-a12b` | 20 of 25 known mistakes | 1 of 50 good | `--batch=5 --jobs=2`, about 6 questions a minute, no failed calls, no known daily limit |
  | `particle-ai/particle-1:free` (OpenRouter) | 4 of 5 known mistakes (small test) | 0 of 30 good | `--batch=20 --jobs=1`, about 95 s a call: `ASK_TIMEOUT_S=180` |
  | `prime-intellect/intellect-4:free` (OpenRouter) | 17 of 21 known mistakes | 6 of 39 good | the same, 40 to 90 s a call |

  OpenRouter's 50 calls a day are shared by all its free models; one call at a time, or they answer "busy". GLM 5.3 was busy on every try.

  Gemma 4 31B was busy and Qwen 4 35B gave no answer within 60 s that day.
- **Paid: `claude-haiku-5-5`** (`--provider=claude --batch=20`, 2026-12-26) caught 43 of 50 known mistakes, the most of any
  reader, with 7 false alarms on 50 good ones, for about $0.25 per 1,000 questions. On the bank it flags about 1 in 5, mostly by
  filling in "problem" to say that nothing is wrong. `leads` drops the plain cases; have `judge` weigh the rest before anyone reads them.
- **`judge --provider=claude --model=claude-sonnet-5-6 --max-usd=n`** weighs the open flags against the same passages, about half a cent
  each. 2026-12-26: 1,065 judged for about $5, 148 called real, nearly all worth a fix or a cut. Of the roughly 150 doubted ones the
  lead read, one needed a change, so read only those whose reason sounds unsure.
- **Web search for what Wikipedia does not cover** (`not found` from two readers): Haiku 5.5 with one web search a question, about
  1.1 cents each. 2026-12-26 and 27: all 1,444 questions, 183 flagged, 90 changed or cut, though all had passed earlier checks. Its flags
  are often quibbles and its sources weak: read each one, and check a surprising claim in a second place.
- After rewording a batch, run `node scripts/repeats.js list` on the copy: a clearer question often turns out to repeat another.
- **Naming articles can use Groq `openai/gpt-oss-120b`** (`find`), which spares the readers’ allowance: on 50 questions it
  shared an article with the stored passages every time, in 4 s. Not `gpt-oss-20b`: it invents titles (112 of 204 exist).
- **Read the "not found" ones too.** One of the trial's four mistakes was there: the answer was right, but the question had
  the wrong year, and nobody could confirm it.
- A match with a shortened quote is not a flag: all 53 in the trial were fine.
- **Look the fact up in the article before changing anything.** Usual false alarms: a less exact name for the same thing,
  two articles that give different figures, and a passage about something similar (another treaty, another war).
- Not worth running on questions drafted from an article (they carry their source sentence) or on idioms. TV quotes are
  mostly "not found", so they go last.
- **Limits:** Wikipedia takes about ten requests a minute without an account, so `find` needs about 2.5 minutes for
  150 questions. Reading costs one call for every 20 questions and model, naming articles one for every 50.

## Every option on its own (`option-check.js`)

The other checks ask for the best answer, which hides a second right one. Here a free model gets the question
without the key, judges each option true, false or arguable, and names false claims in the question itself
(a flag question had passed every check with "only two flags have purple" and with Spain, whose arms have a
purple lion, as a wrong option).

```
node scripts/option-check.js run --provider=gemini --model=gemini-3.1-flash-lite   # and 3.5 beside it
node scripts/option-check.js leads
node scripts/option-check.js done <id> ...    # fixed or cut
node scripts/option-check.js fine <id> ...    # nothing wrong
```

- **Models**, on 67 questions from which we once took a second right option: Flash-Lite 3.1 found 43 of 67, 3.5 found 32
  of 59; each flagged 5 to 10% of the others. Particle (OpenRouter, 50 calls a day,
  `ASK_TIMEOUT_S=180`, about a minute a call) found 15 of 23 and flagged 0 of 22. On the same 23 and 22, Gemini Helium
  found 18 and 3.6 Flash 15, both with no false flags (20 calls a day each, same timeout). Test another one with `exam` (`--part=1/3` side by side is quicker).
- **10 questions per call** for the models above. With 20 the same model found 25 instead of about 40.
- **Failed, on the same 23 and 22, with 4 or 5 a call** (2026-12-29): Nemotron found 7 and flagged 3, gpt-oss-120b 8 and 4,
  Qwen 9 and 6. All three answer at that size; at 15 or 20 a call they gave nothing, which had looked like the reason to drop them.
  So test a new model with 5 a call before writing it off. Hydrogen times out. The two Gemmas (14,400 calls a day each)
  mostly answer HTTP 503: test them in small parts (`--batch=5 --part=1/9`).
- Each question is read by one model. Friends, Big Bang and the catchphrases are left out: models invent scenes.
- **First 2,156 questions:** 132 flags. In 46 the model called our answer false: all mix-ups, now left out of `leads`. Of the
  other 86, about one in four led to a fix, nearly always one replaced option.
- **Finished 2026-12-30:** about 20,950 questions, 930 with a flag the lead read, 284 of them changed or cut (31%). The yield
  held to the end: 83 of the last 280. It is free, so run it on every new batch.
- A flag is a lead: an "arguable" option is often fine. Fix the option first, the question second, cut last.

## Health, rechecks and the ship reminder

- `npm run health` is the report. A new kind of check goes in `loadChecks()` in
  `scripts/health.js`; the report and the ship reminder both pick it up.
- `ship` lists new and edited questions that lack a check, with the commands to
  run. It never blocks. Run them after the push: the Codex tools skip anything
  that isn't on `origin/main` exactly as it stands, so only public text is sent.
- Questions with "as of", "current" and the like come due a year after they were
  last looked up: `node scripts/health.js recheck` lists them, and
  `recheck-done <id> ...` records that one is still right.

## Difficulty grading (1 easy to 5 expert)

`scripts/grade-difficulty.js` has Codex judge how many of 100 ordinary casual
players would know each question. `run` resumes where it stopped, `status` shows
the spread, `list --level=5` shows the expert ones. Grades are in
`audit/difficulty.json`; an edited question needs grading again. Don't ship while a
`run` is going: ship refuses when any file changes during its checks. `stamp`
(and `ship`) copies grades into the question files as easy, medium, tricky, hard
or expert, so don't edit labels by hand. Expert questions stay out of "Any" rounds
and the Daily Challenge. A player's 🤷 in the app overrides the grade with level 5
(`audit/no-idea.json`, filled by `npm run feedback-pull`). Two runs agree exactly about 60% of the time and within one level
about 97%, so treat neighbouring levels as a blur and don't argue over one step.

### A second grader (December 2026)

`run --recheck --provider=gemini --model=<m> [--batch=40]` grades into
`audit/difficulty-recheck/<model>.json` without touching the app's grades;
`compare --model=<m>` shows the grid and the questions 2+ levels apart.
Flash-Lite 3.1 graded the whole bank on 2026-12-20 (220 calls, 40 min): 53%
the same as Luna, 95% within one level, no lean either way, 1,040 questions 2+
apart. A third grade (Flash-Lite 3.5) on 600 of those sided with 3.1 in 219,
with Luna in 75, and fell between in 306. Luna's Experts are the biggest group
it pulls down (97 of 600 to level 3). `settle --second=<m> --third=<m>` sets each
such question to the middle of its three grades (532 changed on 2026-12-21; the
other 440 wait for a third grade). Qwen 4 35B (NVIDIA) isn't usable as the second grader: on 80
questions graded by 3.1 (2026-12-23) 30% the same and 85% within one level, and slow. Gemma 31B times out or answers 503;
Flash-Lite 2.5 is retired (HTTP 404).

The 3,156 questions only 3.1 had graded got the same treatment on 2026-12-23: Haiku graded them all
($0.055, 10 min; 39% the same), Qwen only the 383 that were 2+ apart, as the tie-breaker. The middle grade changed
146 (92 harder, 54 easier; 3 into Expert, 21 out). Before `settle`, preview the count without Expert per category.

## Free second opinion (Codex)

`scripts/second-opinion.js` has Codex answer questions without seeing the
stored answer and records disagreements as leads in
`audit/second-opinion.json`. It finds wrong answers and second correct options,
not duplicates or answer leaks, so it adds to an audit pass.

```
node scripts/second-opinion.js run --difficulty=hard --limit=500   # resumes where it stopped
node scripts/second-opinion.js leads                               # --notes shows the weak ones too
node scripts/second-opinion.js resolve <real|false> <id> ...       # after checking; before fixing
node scripts/second-opinion.js run --ids=<fixed ids>               # re-check what was edited
```

`status` shows how many current questions have been checked as they stand, and
`history <id>` shows every audit pass and blind check of one question, with
dates, model and verdicts. A question edited after its check counts as
unchecked again.

Look up every lead you aren't certain of; never fix from the lead alone.
Send only question text, never player feedback. In December 2026
every question was checked:

| Group | Checked | Leads | Real |
|---|---|---|---|
| Hard | 4,318 | 362 | 112 (1 in 39) |
| Medium | 12,180 | 700 | 199 (1 in 61) |
| Easy | 5,530 | 199 | 73 (1 in 76) |
| Friends, Big Bang Theory | 1,837 | 327 | 58 (1 in 32) |

On the sitcoms the model is usually the one that's wrong, but they also had
the most flaws, mainly scenes that never happened: check the premise against
an episode source, not just the answer. A recheck by a second model (2026-12-23)
gave 204 more leads, 20 of them real: most were settled on the shows' fan wikis
(the episode page, or the character's). Elsewhere, leads where the model
picked our answer but named a second correct option were the best, and notes
the worst. `run` stops at 500 questions unless given `--limit`.

After rewording a stem,
grep for the new wording: the rewrite can duplicate an existing question.

### A second fact check with free models (December 2026)

The same script can run another model over the bank, keeping that model's own
record in `audit/fact-recheck/<model>.json` so the first check's record stays.
Sonnet then judges every lead before anyone looks at it.

```
node scripts/second-opinion.js exam --provider=gemini --model=<m> --batch=40   # audit/fact-exam.json
node scripts/second-opinion.js run --recheck --provider=gemini --model=<m> --batch=25 --limit=2000
node scripts/second-opinion.js judge --provider=claude --model=claude-sonnet-5-5
node scripts/second-opinion.js recheck-leads                 # judged real first
node scripts/second-opinion.js recheck-resolve <real|false> <id> ...
```

The fact exam is 120 questions that the first check caught (60 wrong answers,
60 second correct options), each with its fixed version, taken from git
history. Results go to `audit/fact-exam-verdicts.jsonl` and the dashboard.

| Model | Caught of 120 | False alarms of 120 |
|---|---|---|
| Flash-Lite 3.1 | 57 | 5 |
| Flash-Lite 3.5 | 55 | 8 |
| Both (either flags) | 72 | 10 |
| gpt-oss-120b (Groq) | 62 | 13 |
| Qwen 3.8 27B (Groq) | 65 (27 answers missing) | 21 |
| Both Flash-Lites + Qwen | 97 | 27 |
| All four | 103 | 30 |

**Groq (2026-12-21)**, free while the account has no payment method: 100 calls a
day per model on a rolling day, 8,000 tokens a minute, and for Qwen only 1,000
*output* tokens a minute, which Groq counts against the requested maximum.
Settings that work: Qwen `--effort=minimal --batch=10` (the scripts cap its
output at 950); gpt-oss-120b `--loose --batch=10` (at 20 answers ran out of
length). Groq enforces the answer schema strictly and rejects a malformed
answer, and returns per-minute limits as errors; `askModel` retries both. Quality
read: gpt-oss-120b caught 7 of 50 at medium thinking, too few; Qwen can't fit
the 20-question minimum batch in 950 tokens; gpt-oss-20b failed every exam
(malformed or cut-off answers). Use Groq for fact rechecks only, Qwen first.

First real Qwen recheck, 2026-12-21: 557 questions (its 100 calls), 75 flags
(13%, against about 2% for the Flash-Lites). Sonnet called none real ($0.044);
reading them found 2 worth a wording fix (Sweden's island count, pears in
Calvados). Nearly all were Qwen picking a plainly wrong option (Nimoy as Kirk),
so its exam score came from flagging a lot, not from knowing more. Not worth a
full pass; keep it for exams and as a tie-breaker.

**Local models (LM Studio, `--provider=lmstudio`, 2026-12-21)** run on this PC,
so they may see unpushed drafts too (`vet-draft --provider=lmstudio`). Slow
calls need a longer limit: `ASK_TIMEOUT_S=600`. Qwen 3.5 9B (`--effort=low
--batch=10`): fact exam 63 of 120, 18 false alarms, 9 answers missing, about 30
minutes and 200K thinking tokens; quality exam 7 of 50, too few. Gemma 26B
(split between card and RAM) ran the PC out of memory while loading, and the
session's background jobs were stopped: run it only while someone is at the PC,
with nothing else heavy open.
**Parked, 2026-12-21: the free tiers do more, so local models wait.** What a retry
needs: Gemma 4 26B reasons at length by default (3,000 tokens for 10 questions, past
600 s); `--effort=none` turns it off (the runner sends `reasoning_effort: "none"`,
LM Studio only) and a 10-question fact part then takes about 60 s. Loaded with
`lms load ... --gpu 0.35 --context-length 8192`, it takes about 13 GB of Windows'
*commit* (RAM + page file, 38.7 GB here), leaving 1.3 GB: that, not free RAM, is
what crashes programs. Watch commit headroom (`FreeVirtualMemory`), not free RAM,
and enlarge the page file before running it again.

Gemma 31B and 26B returned HTTP 503 (busy) on 2026-12-20; try again another
day. Gemma 31B also ran out of time with 80 questions per call.

Trial on 2,000 questions (same sample for both, sitcoms left out): Flash-Lite
3.5 flagged 41 and 3.1 flagged 15 (plus 13 notes), about 55 distinct
questions. Sonnet called 2 real ($0.035), and reading all 55 by hand found 3
worth a fix (space-astronomy-1146, history-264, arts-literature-1131): about
1 in 700. The exam overstates what they will find, because everything in it was
an error the first check *did* catch. Flash-Lite 3.1 needs 25 per call; at 40 one
call ran out of time.

Full run, 2026-12-20, Flash-Lite 3.5 (it reached its 500-call daily limit after
17,317 questions; 3,928 left): 319 flags, Sonnet called 30 real ($0.19). The
trial undersold it. 20 of the 30 were real errors (Burundi doesn't border
Uganda, Germany borders Switzerland, Nepal also borders only China and India,
Mars's air is CO2 too, Childish Gambino *is* Donald Glover) and 10 were false.
Reading the 289 doubted found 12 more, nearly all a second true option
(Prufrock asks all three questions, Malenkov did succeed Stalin). So 32 fixes
in 17,317: worth it at this price. The usual error is a distractor that's also
true, so look for that first. Removing a wrong option can turn two questions
into a plain repeat: run `repeats.js list` after a fix pass.
