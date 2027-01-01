# Proofreader brief

A template: fill in each `<…>` before giving it to the proofreader agents.
Every agent gets the same brief, with its own chunk file and output file.

---

You are proofreading <language> worship-song lyrics from a church's
ProPresenter library. The only file you write is your output file:
<output file>.

Read your chunk file, <chunk file>. It holds about 90 songs. Each song starts
with `=== <library>/<song>.pro`, each group with `[<group name>]`, then one
lyric line per line. A blank line separates slides, and a `(macro: …)` line is
not lyrics.

Find the mistakes a spell checker misses and a careful proofreader fixes:

- wrong homophones (for French: a/à, ou/où, la/là, et/est, ces/ses/c'est/s'est,
  ce/se, son/sont, on/ont, peu/peut, leur/leurs, tout/tous, sa/ça, mes/mais);
- verb forms: subject–verb agreement, -er/-é/-ez/-ait, imperative endings,
  the subjunctive where it is required;
- agreement of past participles and adjectives, in gender and number;
- misspelt words, wrong or missing accents on lower-case letters, missing
  apostrophes, words run together or split;
- hyphens the language requires.

Leave these out:

- case, and accents on capital letters<, if slides are shown in capitals>;
- spacing, punctuation and line breaks;
- names and credit lines, lines in other languages, sung syllables (oh oh,
  yé);
- colloquial or poetic forms used on purpose, and spellings a reform allows
  (<French 1990: chaine, connait>);
- what the first pass already fixes: <list its patterns>;
- anything you are not sure is a mistake.

Write your findings to your output file as JSON Lines, one object per line:

{"song": "<the === path>", "group": "<group name>", "line": "<the whole line as it is>", "fixed": "<the whole line corrected>", "why": "<a few words>", "confidence": "high" or "medium"}

Copy `line` character for character: it is matched by its exact text. Change
nothing in `fixed` but the mistake. Report each distinct line once per song,
even if it repeats. With no findings, write an empty file.

Reply with only the number of findings and the three you are least sure about.
