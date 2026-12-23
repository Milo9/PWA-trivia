## Space & Astronomy

```
You are drafting trivia questions for a multiple-choice trivia app. You can't see my question bank; I check every draft against it before anything is added.

TOPIC: Space & Astronomy: planets, moons, stars, galaxies, space missions and exploration, and cosmology.

COUNT: 125 questions.

No figures about minor objects (small moons, asteroids, distant stars): nobody knows them.

ALREADY WELL COVERED: my bank has about 1,200 questions in this category, and these themes are thoroughly covered. Pick facts outside them, and never a more obscure version of the same fact:
- Planet superlatives (largest, smallest, hottest, most moons, fastest spin, longest year, strongest winds)
- Famous moons and their features (Europa's ocean, Io's volcanoes, Titan's lakes, Enceladus's geysers, Triton's backward orbit)
- "First" missions: first to orbit or land on each planet, the Moon or a comet; the rovers and their landing sites
- Astronaut firsts (Gagarin, Tereshkova, Leonov, Armstrong, Aldrin, Glenn, Shepard, Ride, Cernan)
- Famous stars (Sirius, Polaris, Betelgeuse, Proxima Centauri) and the stellar life cycle
- Cosmology basics (age of the universe, the cosmic microwave background, dark energy and dark matter, the name "Big Bang")
- Telescopes (Hubble, James Webb, Kepler) and space stations
- Definitions of basic terms (light-year, event horizon, habitable zone, quasar, solar wind, sunspots, eclipses), in either direction
- What each planet is made of and looks like (atmospheres, rings, storms, ice, color, tilt), and Mars's two moons
- What each well-known mission did or visited (Voyager, Cassini, Galileo, Juno, New Horizons, the asteroid sample returns)
- Meteor showers' parent comets; Halley's Comet; Pluto's reclassification
- The people and stories of spaceflight: astronaut anecdotes, space food, animals in space, things carried on missions

FINDING FACTS: use web search for every question, not memory alone. The facts everyone remembers first are the ones I already have. Prefer reliable references (encyclopedias, official sites, reputable publications) and put the page each fact came from in a "source" field.

AUDIENCE: ordinary adults playing casually. Look for a fresh angle on things people have heard of, NOT a more obscure fact: someone who enjoys this topic should know the answer or be able to reason it out. No bare figures (exact years, sizes, distances, counts) unless the number itself is famous. No more than 2 questions on the same sentence pattern.

If a fact can change over time (a record, a "most", a current office holder, a count), pin it with "as of" and the year in the question. Don't add "as of" to facts that can't change, such as rules, definitions or past events.

OUTPUT FORMAT: a single JavaScript file, CommonJS style, like this:

module.exports = [
  {
    "difficulty": "easy" | "medium" | "tricky" | "hard",
    "category": "space-astronomy",
    "question": "What is...?",
    "options": ["Correct answer", "Wrong option 1", "Wrong option 2", "Wrong option 3"],
    "answer": "Correct answer",
    "source": "https://..."
  },
  ...
];

Rules for each entry:
- No "id" field: I assign those.
- "category" is exactly "space-astronomy" on every entry.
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
