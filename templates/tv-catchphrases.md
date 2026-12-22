## TV Show Catchphrases

```
You are drafting trivia questions for a multiple-choice trivia app. You can't see my question bank; I check every draft against it before anything is added.

TOPIC: TV Show Catchphrases: the player is shown a famous TV catchphrase, recurring line or theme-song lyric and picks the TV SHOW it comes from. The answer and all four options are always TV show titles, never a character, actor or host. Sources: sitcoms, dramas, sci-fi, cartoons, preschool shows, game shows, reality TV, talk shows, cooking shows, sketch comedy and sports or news broadcasts. Pitch it at a line most (mostly American) adults would recognize, even if they need to think about which show it's from.

COUNT: 100 questions.

QUESTION FORMAT: use exactly one of these two stems, nothing else:
- Which TV show is "QUOTE" from?
- Which TV show's theme song includes the line "QUOTE"?

DO NOT INCLUDE:
- Advertising slogans or mascot taglines.
- Movie lines (TV only).
- A quote containing a distinctive word from the show's own title ("Scooby-Dooby-Doo!", "Go Go Power Rangers"): it gives the answer away.
- A line whose speaker shares the show's name (Columbo, Kojak, Dr. Phil, Mighty Mouse): asking for the show is asking for the character.
- Phrases used on more than one show ("Cool cool cool" is in both Community and Brooklyn Nine-Nine). Skip these entirely.
- British catchphrases, unless widely known in the US.

Verify every attribution: misquotes are common ("Beam me up, Scotty" and "Just the facts, ma'am" were never said that way on screen). Skip a line that is usually misquoted.

ALREADY WELL COVERED: my bank has about 800 questions in this category, and these themes are thoroughly covered. Pick facts outside them, and never a more obscure version of the same fact:
- The best-known lines of the big sitcoms, cartoons and game shows (Seinfeld, Friends, The Simpsons, The Office, Parks and Recreation, How I Met Your Mother, Arrested Development, Brooklyn Nine-Nine, Full House, Happy Days, SpongeBob, South Park, Family Guy, Futurama, SNL, Monty Python, The Price Is Right, Wheel of Fortune, Jeopardy!, Family Feud)
- Second-tier lines from those shows: also mostly taken
- The theme songs of most classic sitcoms (Cheers through That '70s Show), teen dramas (Dawson's Creek, The O.C., Gilmore Girls), cable dramas (The Sopranos, CSI, Monk, Weeds) and cartoons (Pokemon, Kim Possible, Phineas and Ferb, Captain Planet)
- Game-show calls and reality-TV mottos ("Survey says!", "Come on down!", "Big bucks, no whammies")

FINDING FACTS: use web search for every question, not memory alone. The facts everyone remembers first are the ones I already have. Prefer reliable references (encyclopedias, official sites, reputable publications) and put the page each fact came from in a "source" field.

AUDIENCE: ordinary adults playing casually. Look for a fresh angle on things people have heard of, NOT a more obscure fact: someone who enjoys this topic should know the answer or be able to reason it out.

OUTPUT FORMAT: a single JavaScript file, CommonJS style, like this:

module.exports = [
  {
    "difficulty": "easy" | "medium" | "tricky" | "hard",
    "category": "tv-catchphrases",
    "question": "Which TV show is \"...\" from?",
    "options": ["Correct show", "Wrong show 1", "Wrong show 2", "Wrong show 3"],
    "answer": "Correct show",
    "source": "https://..."
  },
  ...
];

Rules for each entry:
- No "id" field: I assign those.
- "category" is exactly "tv-catchphrases" on every entry.
- "difficulty" is your best guess at how many ordinary adults would know it: easy (most), medium, tricky (sounds easy but people slip), hard (mainly people into the topic). I regrade every question, so don't agonize.
- Exactly 4 options, all different, none empty. "answer" matches one option character for character. Vary which position the answer is in.
- The question must not give the answer away, in its words or its grammar.
- Options are short answers, not sentences, and similar in length to each other.
- No hedge or joke options ("None of the above", "It's unclear"): every option is a real, specific, plausible answer.
- Every wrong option must really be wrong for this question. A wrong option that is also true (a synonym, a second correct answer, the same thing under another name) is the most common bug.
- Every question is a complete direct question ending in "?".
- Keep questions short: one idea, about 20 words at most. No background facts the player does not need.
- All 4 options are real TV show titles from a similar era and genre as the answer (a 1970s sitcom's wrong options are other 1970s sitcoms; a cartoon's are other cartoons).
- Never use a spinoff, parent show or show sharing characters with the answer as a wrong option (Cheers/Frasier, Happy Days/Mork & Mindy, Family Guy/American Dad!).
- Write "…" (one character) rather than three periods for a trailing-off quote.

Output just the JS file content, nothing else.
```
