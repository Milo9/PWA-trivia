## General Knowledge

```
You are drafting trivia questions for a multiple-choice trivia app. You can't see my question bank; I check every draft against it before anything is added.

TOPIC: General Knowledge: solid trivia that doesn't fit a specific topic like history, geography, science, arts, film/TV, music, sports, food, mythology, world cultures or civics/law/economics. Think idioms, everyday phrases, wordplay, units and measures, board and card games, everyday objects and their parts, and similar odds and ends. Economics, law, government and international organizations belong in Civics, Law & Economics; collective nouns for animals belong in Animals & Nature.

COUNT: 125 questions.

For "what's the term for X" questions, check that no wrong option is a near-synonym of the answer (don't pair "Codswallop" with Balderdash, Poppycock and Tommyrot: all four mean nonsense).

ALREADY WELL COVERED: my bank has about 1,800 questions in this category, and these themes are thoroughly covered. Pick facts outside them, and never a more obscure version of the same fact:
- Wordplay terms: palindrome, anagram, oxymoron, pangram, portmanteau, spoonerism, malapropism, contronym, onomatopoeia, lipogram
- Idiom meanings and origins
- Names of punctuation and typographic marks (pilcrow, interrobang, tittle, ampersand, asterisk, em and en dash)
- Traditional units and counts (baker's dozen, gross, fortnight, stone, fathom, furlong, league, firkin, hogshead)
- Board and card game rules and counts (chess, Monopoly, Scrabble, Uno, bridge, poker hands, dominoes, roulette, Catan, Clue)
- The NATO phonetic alphabet and Morse code: fully covered, skip entirely
- Latin abbreviations (e.g., i.e., etc.)

FINDING FACTS: use web search for every question, not memory alone. The facts everyone remembers first are the ones I already have. Prefer reliable references (encyclopedias, official sites, reputable publications) and put the page each fact came from in a "source" field.

AUDIENCE: ordinary adults playing casually. Look for a fresh angle on things people have heard of, NOT a more obscure fact: someone who enjoys this topic should know the answer or be able to reason it out. No bare figures (exact years, sizes, distances, counts) unless the number itself is famous. No more than 2 questions on the same sentence pattern.

If a fact can change over time (a record, a "most", a current office holder, a count), pin it with "as of" and the year in the question. Don't add "as of" to facts that can't change, such as rules, definitions or past events.

OUTPUT FORMAT: a single JavaScript file, CommonJS style, like this:

module.exports = [
  {
    "difficulty": "easy" | "medium" | "tricky" | "hard",
    "category": "general",
    "question": "What is...?",
    "options": ["Correct answer", "Wrong option 1", "Wrong option 2", "Wrong option 3"],
    "answer": "Correct answer",
    "source": "https://..."
  },
  ...
];

Rules for each entry:
- No "id" field: I assign those.
- "category" is exactly "general" on every entry.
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
