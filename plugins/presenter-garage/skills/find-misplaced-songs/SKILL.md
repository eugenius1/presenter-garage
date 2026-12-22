---
name: find-misplaced-songs
description: Find presentations in the wrong ProPresenter library — songs outside the song libraries, non-songs inside them, songs in the wrong language's library, copies that have drifted apart, empty presentations — and report them. Use when asked to tidy, sort or audit libraries, or where songs belong.
---

# Find misplaced songs

This produces a report, and moves nothing: the person moves presentations
in ProPresenter.

## 1. Read the workspace

Check with `read_workspace` that the open workspace is the one the person
means. Call `export_workspace` and `find_duplicates`, each with `out` set to a
folder outside the workspace. The export's `index.json` lists every
presentation with its source path and its JSON file: take each one's library
from that path, not from where its file sits. If the export's answer gives a
`notRead` count above 0, those presentations cannot be checked: name them in
the report and say it is incomplete. If its `truncated` is true, the export
stopped before the end of the workspace: say the report is incomplete even
when `notRead` is 0. For each presentation, work out:

- its library;
- its number of lines;
- its group names;
- the language of its words.

Ask the person which libraries hold songs, which hold other things
(announcements, Bible readings, set-up slides, videos), and which language
each song library is for. Guess first from the names and contents, and let the
person correct the guess.

## 2. Look for each kind

Check every presentation against each of these, in turn:

- **A song outside the song libraries.** It has song groups (verse, chorus,
  bridge, or the language's names for them) or eight or more lines, and its
  name does not mark it as something else. Say whether a song library holds a
  copy of it.
- **A copy that has drifted apart.** `find_duplicates` reports it as a
  variant or a reordered copy. A fix made in one copy does not reach the
  other. Give how alike they are and the groups that differ. It sets accents
  aside, so also compare the copies it calls the same words: a copy that
  differs only by an accent has drifted too. It misses copies that differ more
  than its similarity threshold: compare presentations with the same or a
  close name in different libraries yourself, or say that the report can miss
  them.
- **Something that is not a song, inside a song library.** For example
  announcements, set-up and intro loops, a welcome slide, Communion slides, or
  Bible readings. A library that is a service's running order may hold these
  on purpose: ask.
- **A song in the wrong language's library.** Measure the language by the
  share of words a spell checker accepts in each language, as
  `proofread-lyrics` step 3 checks words. Say whether the
  right library already holds a copy.
- **An empty presentation**, with no words. It is often a video or an
  unfinished song. List every one, and mark those where a presentation of the
  same name elsewhere has words.

Done when every presentation the export read has been checked against every
kind.

## 3. Report

Write the report as a file beside the export. Give one section for each kind
above, each entry with its library, its name, and its copy if it has one.
Group long lists by library. Say what is probably on purpose, so the person
can skip it.
