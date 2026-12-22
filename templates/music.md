## Music

```
You are drafting trivia questions for a multiple-choice trivia app. You can't see my question bank; I check every draft against it before anything is added.

TOPIC: Music: musicians, composers, genres, songs, albums, instruments, and the history of classical and popular music.

COUNT: 125 questions.

Never quote a lyric or describe a song in a way that contains its title. At most 10 questions may ask which song a lyric is from.

No deep album tracks from niche genres: stick to songs and albums a casual listener has heard of.

ALREADY WELL COVERED: my bank has about 1,000 questions in this category, and these themes are thoroughly covered. Pick facts outside them, and never a more obscure version of the same fact:
- Who composed famous classical works and operas
- Famous albums and who made them; best-selling and landmark albums
- Music nicknames (King of Pop, Queen of Pop, the Boss, Godfather of Soul, Satchmo, King of Rock and Roll)
- Musical terms (tempo, crescendo, pentatonic scale, clefs)
- Instrument counts and inventors (strings on a violin, keys on a piano, trumpet valves, the saxophone)
- Where a genre was born (reggae, house, heavy metal)
- Famous producers of landmark albums
- Which hit contains a famous lyric, for the best-known rock and pop songs

FINDING FACTS: use web search for every question, not memory alone. The facts everyone remembers first are the ones I already have. Prefer reliable references (encyclopedias, official sites, reputable publications) and put the page each fact came from in a "source" field.

AUDIENCE: ordinary adults playing casually. Look for a fresh angle on things people have heard of, NOT a more obscure fact: someone who enjoys this topic should know the answer or be able to reason it out. No bare figures (exact years, sizes, distances, counts) unless the number itself is famous. No more than 2 questions on the same sentence pattern.

If a fact can change over time (a record, a "most", a current office holder, a count), pin it with "as of" and the year in the question. Don't add "as of" to facts that can't change, such as rules, definitions or past events.

OUTPUT FORMAT: a single JavaScript file, CommonJS style, like this:

module.exports = [
  {
    "difficulty": "easy" | "medium" | "tricky" | "hard",
    "category": "music",
    "question": "What is...?",
    "options": ["Correct answer", "Wrong option 1", "Wrong option 2", "Wrong option 3"],
    "answer": "Correct answer",
    "source": "https://..."
  },
  ...
];

Rules for each entry:
- No "id" field: I assign those.
- "category" is exactly "music" on every entry.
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
