## Business & Brands

```
You are drafting trivia questions for a multiple-choice trivia app. You can't see my question bank; I check every draft against it before anything is added.

TOPIC: Business & Brands: logos, slogans, mascots, founders, founding stories, original names and famous product flops. Stick to consumer brands most people use (retail, food, tech, cars, clothing, toys), not business-to-business companies or economic theory.

COUNT: 125 questions.

Questions about a brand will often have to name it; that's fine as long as the fact being asked isn't given away.
Good wrong options here are real competitor brands, real sibling products or models, or other real people from the same industry.

ALREADY WELL COVERED: my bank has about 1,800 questions in this category, and these themes are thoroughly covered. Pick facts outside them, and never a more obscure version of the same fact:
- A company's original name (Brad's Drink, Cadabra, BackRub, Picaboo, Tote'm, Price Club, Blue Ribbon Sports)
- Founders and founding stories of the big household brands
- What a company made before it was famous (Nokia paper, Nintendo playing cards, Lamborghini tractors, Toyota looms, Play-Doh wallpaper cleaner)
- Famous flops: New Coke, the Edsel, Crystal Pepsi, tech gadgets that failed (Newton, Virtual Boy, Fire Phone, Google Glass, Zune, Quibi, Juicero)
- Hidden images and meanings in logos (FedEx arrow, Toblerone bear, Amazon smile, Subaru stars, Audi rings, Baskin-Robbins 31)
- Where a brand name comes from or what its letters stand for (Lego, Volvo, IKEA, Sega, ASICS, CVS, Adobe, Cisco)
- Famous slogans and mascots, and who wrote or created them
- Plain product identity: what a brand makes or is used for

FINDING FACTS: use web search for every question, not memory alone. The facts everyone remembers first are the ones I already have. Prefer reliable references (encyclopedias, official sites, reputable publications) and put the page each fact came from in a "source" field.

AUDIENCE: ordinary adults playing casually. Look for a fresh angle on things people have heard of, NOT a more obscure fact: someone who enjoys this topic should know the answer or be able to reason it out. No bare figures (exact years, sizes, distances, counts) unless the number itself is famous. No more than 2 questions on the same sentence pattern.

If a fact can change over time (a record, a "most", a current office holder, a count), pin it with "as of" and the year in the question. Don't add "as of" to facts that can't change, such as rules, definitions or past events.

OUTPUT FORMAT: a single JavaScript file, CommonJS style, like this:

module.exports = [
  {
    "difficulty": "easy" | "medium" | "tricky" | "hard",
    "category": "business-brands",
    "question": "What is...?",
    "options": ["Correct answer", "Wrong option 1", "Wrong option 2", "Wrong option 3"],
    "answer": "Correct answer",
    "source": "https://..."
  },
  ...
];

Rules for each entry:
- No "id" field: I assign those.
- "category" is exactly "business-brands" on every entry.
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
