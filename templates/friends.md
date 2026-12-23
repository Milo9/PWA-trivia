## Friends (TV show)

```
You are drafting trivia questions for a multiple-choice trivia app. You can't see my question bank; I check every draft against it before anything is added.

TOPIC: Friends (the TV show, 1994-2004): characters, episodes, plot points and cast.

COUNT: 125 questions.

The well-known plot points and character facts are all taken, so facts from memory will almost all be repeats. Use web search on a fan wiki (for example the Friends Wiki on Fandom), in this order of usefulness:
1. Character pages' "Trivia" and "Appearances" sections: specific facts that aren't the headline plot beats.
2. Minor-character list pages and per-episode guest-cast lists.
3. Episode summaries last, skimmed rather than mined: these are the pages most likely to be covered already.
Keep it to things a fan of the show would remember.

ALREADY WELL COVERED: my bank has about 1,100 questions in this category, and these themes are thoroughly covered. Pick facts outside them, and never a more obscure version of the same fact:
- The main six's jobs, families, partners and catchphrases
- Who plays each main and recurring character
- The most famous plot lines (the break, the holiday armadillo, Pivot!, Smelly Cat, Ross's divorces)
- Central Perk, the apartments and the famous guest stars
- Guest actors in one-off roles: many episodes' guest casts are already used
- Small gags and props from single episodes, one or two for most of the well-known ones

FINDING FACTS: use web search for every question, not memory alone. The facts everyone remembers first are the ones I already have. Prefer reliable references (encyclopedias, official sites, reputable publications) and put the page each fact came from in a "source" field.

AUDIENCE: ordinary adults playing casually. Look for a fresh angle on things people have heard of, NOT a more obscure fact: someone who enjoys this topic should know the answer or be able to reason it out. No bare figures (exact years, sizes, distances, counts) unless the number itself is famous. No more than 2 questions on the same sentence pattern. Never make the answer the title of an episode.

If a fact can change over time (a record, a "most", a current office holder, a count), pin it with "as of" and the year in the question. Don't add "as of" to facts that can't change, such as rules, definitions or past events.

OUTPUT FORMAT: a single JavaScript file, CommonJS style, like this:

module.exports = [
  {
    "difficulty": "easy" | "medium" | "tricky" | "hard",
    "category": "friends",
    "question": "What is...?",
    "options": ["Correct answer", "Wrong option 1", "Wrong option 2", "Wrong option 3"],
    "answer": "Correct answer",
    "source": "https://..."
  },
  ...
];

Rules for each entry:
- No "id" field: I assign those.
- "category" is exactly "friends" on every entry.
- "difficulty" is your best guess at how many ordinary adults would know it: easy (most), medium, tricky (sounds easy but people slip), hard (mainly people into the topic). I regrade every question, so don't agonize.
- Exactly 4 options, all different, none empty. "answer" matches one option character for character. Vary which position the answer is in.
- The question must not give the answer away, in its words or its grammar.
- Options are short answers, not sentences, and similar in length to each other.
- No hedge or joke options ("None of the above", "It's unclear"): every option is a real, specific, plausible answer.
- Every wrong option must really be wrong for this question. A wrong option that is also true (a synonym, a second correct answer, the same thing under another name) is the most common bug.
- Every question is a complete direct question ending in "?".
- Keep questions short: one idea, about 20 words at most. No background facts the player does not need.

Output just the JS file content, nothing else.
```
