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
folder outside the workspace. From the export's `songs/<library>/<song>.json`
files, work out for each presentation:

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
  other. Give how alike they are and the groups that differ.
- **Something that is not a song, inside a song library.** For example
  announcements, set-up and intro loops, a welcome slide, Communion slides, or
  Bible readings. A library that is a service's running order may hold these
  on purpose: ask.
- **A song in the wrong language's library.** Measure the language by the
  share of words a spell checker accepts in each language, as
  `proofread-lyrics` step 3 checks words. Say whether the
  right library already holds a copy.
- **An empty presentation**, with no words. It is often a video or an
  unfinished song. Flag it when a song of the same name elsewhere has words.

Done when every presentation has been checked against every kind.

## 3. Report

Write the report as a file beside the export. Give one section for each kind
above, each entry with its library, its name, and its copy if it has one.
Group long lists by library. Say what is probably on purpose, so the person
can skip it.
