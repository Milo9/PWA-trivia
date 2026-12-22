## Catchphrases

```
You are drafting trivia questions for a multiple-choice trivia app. You can't see my question bank; I check every draft against it before anything is added.

TOPIC: Catchphrases: famous recurring lines and signature phrases, and who says them or where they come from: TV characters, cartoon characters, movie characters, game show hosts, talk show hosts, sportscasters, pro wrestlers, comedians, radio personalities, reality TV, video game characters and famous real people. Typical shapes: "Which character's catchphrase is 'X'?", "What is [character]'s signature catchphrase?", "Which game show host signs off with 'X'?". Pitch it at a phrase most adults would recognize, even if they need to think about who said it.

COUNT: 125 questions.

DO NOT INCLUDE:
- Advertising slogans or mascot taglines: Business & Brands covers those.
- Anything from Friends or The Big Bang Theory: both have their own categories.
- Song lyrics, book opening lines or poem lines: Music and Arts & Literature cover those.

Verify every attribution: misquotes are common ("Beam me up, Scotty" and "Play it again, Sam" were never said that way on screen). Skip a line that is usually misquoted.
Write "…" (one character) rather than three periods for a trailing-off quote.

ALREADY WELL COVERED: my bank has about 900 questions in this category, and these themes are thoroughly covered. Pick facts outside them, and never a more obscure version of the same fact:
- The best-known catchphrases of the big US sitcoms and cartoons (Seinfeld, The Simpsons, The Office, Happy Days, Arrested Development, Parks and Recreation, SpongeBob, Looney Tunes)
- Game show hosts' calls and sign-offs; Saturday Night Live characters
- Pro wrestlers and sportscasters
- The most quoted movie lines ("I'll be back", "You talkin' to me?", "I'm sorry, Dave", Rosebud, "Hakuna matata")

FINDING FACTS: use web search for every question, not memory alone. The facts everyone remembers first are the ones I already have. Prefer reliable references (encyclopedias, official sites, reputable publications) and put the page each fact came from in a "source" field.

AUDIENCE: ordinary adults playing casually. Look for a fresh angle on things people have heard of, NOT a more obscure fact: someone who enjoys this topic should know the answer or be able to reason it out. No bare figures (exact years, sizes, distances, counts) unless the number itself is famous. No more than 2 questions on the same sentence pattern.

If a fact can change over time (a record, a "most", a current office holder, a count), pin it with "as of" and the year in the question. Don't add "as of" to facts that can't change, such as rules, definitions or past events.

OUTPUT FORMAT: a single JavaScript file, CommonJS style, like this:

module.exports = [
  {
    "difficulty": "easy" | "medium" | "tricky" | "hard",
    "category": "catchphrases",
    "question": "What is...?",
    "options": ["Correct answer", "Wrong option 1", "Wrong option 2", "Wrong option 3"],
    "answer": "Correct answer",
    "source": "https://..."
  },
  ...
];

Rules for each entry:
- No "id" field: I assign those.
- "category" is exactly "catchphrases" on every entry.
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
