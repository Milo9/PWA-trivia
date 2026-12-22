## Sports

```
You are drafting trivia questions for a multiple-choice trivia app. You can't see my question bank; I check every draft against it before anything is added.

TOPIC: Sports: athletes, teams, rules, terminology and major competitions across all sports, for people who don't follow sports (see the hard rule below).

COUNT: 125 questions.

CASUAL-AUDIENCE RULE (a hard requirement that overrides anything below that conflicts with it): this category is for people who do NOT follow sports. Assume no fan knowledge at all, just what an average adult has picked up from school, the news and watching some Olympics. Every question must be a fair guess for that person, not just for a fan.
- NO record-holder or stat questions: no "who holds the record for...", no "how many career X does player Y have", no "as of 20XX, who leads...", no title counts ("which country has won the most X"). This applies even to records that feel famous to a fan.
- NO draft-pick, roster, trade, jersey-number or player-nickname trivia.
- NO exact rule measurements (equipment sizes and weights, field and court distances, technical thresholds, penalty details) beyond a few everyone knows (18 holes in golf, 9 innings, 4 quarters).
- NO obscure "first to do X" or "only player to do X" facts.
- DO favor: basic rules and scoring, equipment and terminology, which sport a term belongs to, memorable event outcomes (a recent World Cup winner, an Olympic host city), and the handful of athletes famous beyond sport (Muhammad Ali, Michael Jordan, Serena Williams, Usain Bolt, Pele), asked about what made them famous rather than a statistic.
- The test: would someone who has never watched this sport, but reads the news and caught some Olympics as a kid, have a real shot? If the honest answer is "only if you follow this sport", leave it out, however well verified.

ALREADY WELL COVERED: my bank has about 500 questions in this category, and these themes are thoroughly covered. Pick facts outside them, and never a more obscure version of the same fact:
- Basic terminology and scoring in the major sports: assume every everyday term is taken (golf's birdie, eagle, albatross and bogey; tennis's love, deuce and ace; basketball's traveling and double dribble; soccer's offside, red card and own goal; touchdown and field goal values; strike, walk-off, hat trick)
- Olympic host cities: nearly every Summer and Winter Games from 1960 on
- FIFA World Cup winners and hosts, the first World Cup, and other recent world-cup hosts
- Which sport a famous film is about
- Olympic ceremonies, traditions, and odd or new events
- Idioms that come from sports (sticky wicket, below the belt, saved by the bell, throw in the towel, par for the course, out of left field)
- Famous pop-culture athlete moments (Ali, Jordan's baseball detour, the Tyson ear bite, Kerri Strug, Billie Jean King vs. Bobby Riggs, Jackie Robinson)
- Famous events and trophies (Boston Marathon, Daytona 500, Le Mans, the Iditarod, the America's Cup, the Masters at Augusta, Wimbledon's white dress code)
- Players per side and periods per game in the team sports

FINDING FACTS: use web search for every question, not memory alone. The facts everyone remembers first are the ones I already have. Prefer reliable references (encyclopedias, official sites, reputable publications) and put the page each fact came from in a "source" field.

AUDIENCE: ordinary adults playing casually. Look for a fresh angle on things people have heard of, NOT a more obscure fact: someone who enjoys this topic should know the answer or be able to reason it out. No bare figures (exact years, sizes, distances, counts) unless the number itself is famous. No more than 2 questions on the same sentence pattern.

If a fact can change over time (a record, a "most", a current office holder, a count), pin it with "as of" and the year in the question. Don't add "as of" to facts that can't change, such as rules, definitions or past events.

OUTPUT FORMAT: a single JavaScript file, CommonJS style, like this:

module.exports = [
  {
    "difficulty": "easy" | "medium" | "tricky" | "hard",
    "category": "sports",
    "question": "What is...?",
    "options": ["Correct answer", "Wrong option 1", "Wrong option 2", "Wrong option 3"],
    "answer": "Correct answer",
    "source": "https://..."
  },
  ...
];

Rules for each entry:
- No "id" field: I assign those.
- "category" is exactly "sports" on every entry.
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
