# Drafting prompts for outside AI agents

Pick the file for the category you want more questions in, copy the whole code
block, and paste it as-is to an AI agent with web search (a fresh chat in any
assistant; it needs no access to this repo). Save its answer as a `.js` file in
`questions_inbox/` (git ignores that folder) and tell Claude in this repo. Every entry carries its own `category` and a
`source` link, so there is nothing else to say about it.

Claude then vets the draft before anything is merged: `npm run vet-draft --
<draft.js>` runs the wording check, a blind fact check, the quality read and a
repeat hunt against the bank on the paid Claude API (a draft isn't public yet,
so it never goes to a free model), and Claude reads every flag. The steps are
in `docs/adding-questions.md`.

Claude maintains these files. When a batch loses questions to repeats, Claude
adds the theme to that category's "ALREADY WELL COVERED" list, as a theme, not
as the wording of one question. You never need to edit them.

- [history.md](history.md): History
- [geography.md](geography.md): Geography
- [science-technology.md](science-technology.md): Science & Technology
- [animals-nature.md](animals-nature.md): Animals & Nature
- [space-astronomy.md](space-astronomy.md): Space & Astronomy
- [arts-literature.md](arts-literature.md): Arts & Literature
- [film-tv.md](film-tv.md): Film & TV
- [music.md](music.md): Music
- [sports.md](sports.md): Sports
- [food-drink.md](food-drink.md): Food & Drink
- [mythology-religion.md](mythology-religion.md): Mythology & Religion
- [world-cultures.md](world-cultures.md): World Cultures & Languages
- [games-toys.md](games-toys.md): Games & Toys (planned; not in the app yet)
- [general.md](general.md): General Knowledge (catch-all)
- [business-brands.md](business-brands.md): Business & Brands
- [civics-law-economics.md](civics-law-economics.md): Civics, Law & Economics
- [friends.md](friends.md): Friends (TV show)
- [big-bang-theory.md](big-bang-theory.md): The Big Bang Theory (TV show)
- [catchphrases.md](catchphrases.md): Catchphrases
- [tv-catchphrases.md](tv-catchphrases.md): TV Show Catchphrases
