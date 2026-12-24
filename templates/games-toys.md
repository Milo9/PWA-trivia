## Games & Toys

```
You are drafting trivia questions for a multiple-choice trivia app. You can't see my question bank; I check every draft against it before anything is added.

TOPIC: Games & Toys: video games and their characters, consoles and arcades, board, card and dice games, chess, puzzles, playground and party games, toys, and the people and companies behind them. Sports, TV game shows and films based on a game or toy belong elsewhere.

COUNT: 125 questions.

CASUAL-AUDIENCE RULE (a hard requirement that overrides anything below that conflicts with it): this category is for people who grew up with games and toys, not for gamers or collectors. Assume the player has seen the famous ones and perhaps played a few.
- NO release dates, sales figures, review scores, model numbers, hardware specs or version differences.
- NO plot details, levels, items, moves or minor characters that only someone who finished the game would know.
- NO counts of pieces, cards, tiles or squares, beyond a few everyone knows: my bank is full of them.
- NO names of designers, programmers or executives, unless the person is famous outside games.
- DO favor: how a famous game or toy came about, what it was first called or made for, odd bans, crazes and accidents, what a character is or does, basic rules everyone has met, and which game or toy a well-known thing belongs to.
- The test: would someone who hasn't touched a console in ten years have a fair shot, or say "huh, I didn't know that"? If only a fan could answer or care, leave it out.

ALREADY WELL COVERED: my bank has about 500 questions in this category, and these themes are thoroughly covered. Pick facts outside them, and never a more obscure version of the same fact:
- Rules, values, counts and board layouts of Monopoly, Scrabble, chess, checkers, backgammon, Clue, Risk, Battleship, Catan, Trivial Pursuit, Yahtzee, Uno, Connect Four and dominoes
- Poker hands, blackjack, craps, roulette, and the terms of bridge, cribbage, euchre, spades, hearts and rummy
- Rubik's Cube, crossword and Sudoku basics
- The best-known origin stories: Monopoly and The Landlord's Game, Play-Doh as wallpaper cleaner, the Slinky, Silly Putty, the Super Soaker, the Frisbee's pie tins, the teddy bear, Barbie's inventor and full name, Lego's name, Nintendo's playing cards, Pac-Man and the pizza, the buried E.T. cartridges
- What company names and logos mean (Sega, Atari, Nintendo, Konami, Capcom, PlayStation, Xbox)
- Failed consoles
- Playground game basics (tag, hopscotch, Simon Says, musical chairs, jacks, marbles, jump rope)
- Famous lines from video games: those belong in Catchphrases

FINDING FACTS: use web search for every question, not memory alone. The facts everyone remembers first are the ones I already have. Prefer reliable references (encyclopedias, official sites, reputable publications) and put the page each fact came from in a "source" field.

AUDIENCE: ordinary adults playing casually. Look for a fresh angle on things people have heard of, NOT a more obscure fact: someone who enjoys this topic should know the answer or be able to reason it out. No bare figures (exact years, sizes, distances, counts) unless the number itself is famous. No more than 2 questions on the same sentence pattern.

If a fact can change over time (a record, a "most", a current office holder, a count), pin it with "as of" and the year in the question. Don't add "as of" to facts that can't change, such as rules, definitions or past events.

OUTPUT FORMAT: a single JavaScript file, CommonJS style, like this:

module.exports = [
  {
    "difficulty": "easy" | "medium" | "tricky" | "hard",
    "category": "games-toys",
    "question": "What is...?",
    "options": ["Correct answer", "Wrong option 1", "Wrong option 2", "Wrong option 3"],
    "answer": "Correct answer",
    "source": "https://..."
  },
  ...
];

Rules for each entry:
- No "id" field: I assign those.
- "category" is exactly "games-toys" on every entry.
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
