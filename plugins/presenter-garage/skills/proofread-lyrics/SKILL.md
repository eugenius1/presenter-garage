---
name: proofread-lyrics
description: Proofread the lyrics of a ProPresenter workspace for spelling and grammar, library by library, and report the fixes by confidence and severity. Use when asked to check, proofread or correct the spelling, accents, typos or grammar of songs or slides.
---

# Proofread lyrics

The result is a report the person reads and review pages where they choose.
Nothing is written to the workspace here: writing is the `write-text-fixes`
skill, after the person has chosen.

## 1. Agree the scope

Ask the person, in one go:

- whether the workspace `read_workspace` names is the right one;
- which libraries, and whether copies of those songs in other libraries
  (a concert or introduction library) get the same fixes;
- the language or languages the lyrics should be in;
- the kinds of mistake: accents and typos; hyphens, apostrophes and
  ligatures (œ); grammar (agreement, verb endings, homophones). Spacing and
  punctuation are best left to a separate pass;
- whether slides are shown in capitals. If so, a missing accent barely shows
  on screen, and the report says so.

## 2. Export the lyrics

Call `export_workspace` with `out` set to a folder outside the workspace. Its
`index.json` lists every presentation with its source path and its JSON file
(groups → slides → lines): take each one's library from that path. A
`notRead` count above 0 in the answer means some presentations were not
checked: name them in the report. A `truncated` of true means the export
stopped before the end of the workspace: tell the person it did not cover
the whole workspace, even when `notRead` is 0. In a ProPresenter 7 folder, a
folder the export cannot open is skipped without being counted in either: give
the number of presentations found in each library, and ask the person to
compare it with what ProPresenter shows before calling the pass complete. The export has no box or line addresses,
so the plan is built later from `read_presentation`.

Leave out what is not lyrics: announcements, set-up slides, Bible readings,
empty presentations, and songs in another language. Count the words of each
song that are valid only in another language. Treat a line as in the target
language when at most a quarter of its words are such words.

## 3. First pass: dictionary and patterns

1. List every distinct word. Check each against a spell checker for the
   language, offline if possible. On a Mac, the system's own dictionaries need
   no download: `NSSpellChecker` through `osascript -l JavaScript`, with
   `checkSpellingOfString…language:` and `guessesForWordRange…`. Turn curly
   apostrophes into straight ones first.
2. Sort the flagged words by how many songs use them, each with a sample
   line. Most flagged words are names in credit lines, other languages, or
   sung syllables. The real mistakes are mostly among guesses that differ only
   by accents, and words valid in no language checked.
3. Add phrase patterns for what a dictionary cannot see. For French, these
   include:
   - Saint-Esprit, Jésus-Christ, and œ in coeur and oeuvre;
   - an imperative with its pronoun ("rends-le", "Remplis-moi");
   - a / à, ou / où, la / là, ma / m'a;
   - "tu fait", "Tu est".

   List each pattern's matches and read them before the pattern becomes a
   rule. Some matches are correct French: "le soleil a lui" is the verb
   luire, and "viens nous saisir" takes no hyphen.
4. Keep the rules as data: label, confidence, pattern, replacement, and
   optionally the songs it is limited to. Apply them line by line in one pass,
   so each line gets one before and one after and the list of rules that
   fired. Order matters: one rule's output can stop another from matching.
5. Confidence is high for a clear mistake with one right fix. It is lower
   for:
   - accents on capital letters;
   - the spelling of names (Yahvé, alléluia);
   - spellings a reform allows (French 1990: chaine, connait);
   - colloquial or sung forms;
   - characters that look right but are wrong (a Cyrillic letter, a prime
     used as an apostrophe);
   - slides that are not lyrics.

Then have one strong reviewer agent read the high-confidence list against the
lyrics. Ask it to reject, amend or lower each change, and to name any mistake
left in the same lines. This finds a second mistake beside the first, such as
"prés" beside "a l'abri".

## 4. Second pass: proofreader agents

A dictionary misses grammar: verb endings, agreement, past participles,
homophones. Have proofreader agents read every song for those.

- These agents use much of the person's usage allowance. Say how many you
  will start, and start them only once the person agrees. Where a tool reports
  the plan's usage limits (the Claude desktop app's `get_usage`), read it
  first: start no agents while the 5-hour limit is above 60%, and above 90%
  stop and wait for it to reset. Read it again before the reviewer agent.
  Where nothing reports usage, say so, and let the person watch it.
- Split the songs into chunks of about 90 songs (about 80 KB) each. Write each
  chunk as one file: every song's `.txt` from the export, each after a line
  `=== <library>/<song>.pro`. Give each chunk to an agent on a small, fast
  model, running in the background.
- Give them all the same brief, from [proofreader-brief.md](proofreader-brief.md).
  Fill in the language, the kinds of mistake, and the fixes the first pass
  already makes, so that they are not found twice.
- Merge their answers:
  - drop any finding whose line is not in the song word for word;
  - drop any finding the first pass already makes identically;
  - keep the first pass's line beside any other finding on the same line.
- Have one strong reviewer agent judge every finding left, using
  [reviewer-brief.md](reviewer-brief.md). Show it the first pass's planned
  line: a finding written against the original can undo a planned fix.
- Search the whole library for each pattern the reviewer names. The
  proofreaders catch about four in five; the search finds the rest.

## 5. Copies in other libraries

For each song in another library the person included, find its copies with
`find_duplicates`, which matches songs by their words across the whole
workspace (half alike or more, by default). It compares whole songs, so a
copy that differs a lot elsewhere can be missed: also look for songs of the
same or a close name in that library, and read their lyrics. Give a copy the
same fix wherever it has the same line, and say in the report that copies
may remain: below the threshold, and above it too, since it skips any
three-word run more than 300 songs share. Name the songs found only in that other library: they are left
alone unless the person adds them.

## 6. Report

Write the report as a file beside the export. It covers:

- what was checked, how, and what the method cannot see;
- totals for each confidence group: lines and songs;
- within each confidence group, the fixes split by severity, judged as the
  words appear on screen:
  - **Severe**: a wrong word or broken grammar (a/à, verb endings, agreement,
    pêcheur/pécheur);
  - **Moderate**: a misspelt word (letters wrong or missing, a missing
    apostrophe);
  - **Minor**: accents, ligatures, hyphens and other typography;
- a fix found in many songs (Saint-Esprit) as one row with its count of songs
  and lines; every other fix song by song, before → after;
- the reviewers' verdicts, and what changed because of them;
- guesses, where the right fix depends on the original lyric, for the person
  to check against the song;
- what was noticed but not proposed.

## 7. Plan review pages

Follow `write-text-fixes`, one review for each confidence group the person
wants to choose from, high confidence first. Its step 2 builds each fix's
address from `read_presentation`, read just before planning. A song with fixes
in two groups is in only one review waiting to be written: a line goes into the
first review with only its high-confidence part, and the song's other fixes
wait for the next review, planned once the first is written.
