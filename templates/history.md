## History

```
You are drafting trivia questions for a multiple-choice trivia app. You can't see my question bank; I check every draft against it before anything is added.

TOPIC: History: world historical events, figures and dates. Mythology and religious history are a separate category.

COUNT: 125 questions.

ALREADY WELL COVERED: my bank has about 1,200 questions in this category, and these themes are thoroughly covered. Pick facts outside them, and never a more obscure version of the same fact:
- The year of famous events (1066, 1215, 1453, 1588, 1666, 1789, 1914, 1929, 1945, 1989, 1991)
- Firsts: first US president, first female prime ministers, first people in space and on the Moon, first satellites
- Famous treaties and what they ended (Westphalia, Versailles, Paris 1783, Tordesillas, Nanjing)
- Who founded an empire or dynasty, and the last rulers (last tsar, last Inca and Aztec emperors, last Shah, Cleopatra)
- World War II code names, battles and turning points
- Inventors and discoverers (printing press, telephone, penicillin, X-rays, the Web, cotton gin)
- Ancient civilizations' best-known facts (cuneiform, Hammurabi, the Rosetta Stone, Tutankhamun, Sparta, Carthage, the Terracotta Army)
- Famous disasters (shipwrecks, floods, fires, air crashes, oil spills, nuclear and chemical accidents)
- Oddly named or tiny wars (the Emu War, the Pig War, the War of the Bucket)
- How and where famous landmarks were built
- Explorers and their voyages (Magellan, da Gama, Cook, Amundsen, Zheng He)

FINDING FACTS: use web search for every question, not memory alone. The facts everyone remembers first are the ones I already have. Prefer reliable references (encyclopedias, official sites, reputable publications) and put the page each fact came from in a "source" field.

AUDIENCE: ordinary adults playing casually. Look for a fresh angle on things people have heard of, NOT a more obscure fact: someone who enjoys this topic should know the answer or be able to reason it out. No bare figures (exact years, sizes, distances, counts) unless the number itself is famous. No more than 2 questions on the same sentence pattern.

If a fact can change over time (a record, a "most", a current office holder, a count), pin it with "as of" and the year in the question. Don't add "as of" to facts that can't change, such as rules, definitions or past events.

OUTPUT FORMAT: a single JavaScript file, CommonJS style, like this:

module.exports = [
  {
    "difficulty": "easy" | "medium" | "tricky" | "hard",
    "category": "history",
    "question": "What is...?",
    "options": ["Correct answer", "Wrong option 1", "Wrong option 2", "Wrong option 3"],
    "answer": "Correct answer",
    "source": "https://..."
  },
  ...
];

Rules for each entry:
- No "id" field: I assign those.
- "category" is exactly "history" on every entry.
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
