# The command line

```bash
npm i -g presenter-garage   # or run it without installing: npx presenter-garage <command>
pgarage sources
pgarage compare /path/to/ProPresenter/Libraries active --out compare
```

It installs two names for the same command, `presenter-garage` and the
shorter `pgarage`, and needs Node 22.13 or later. From a checkout,
`npm ci && npm run protos`, then `npm run cli -- <command>`.

## Comparing two workspaces

`compare` reads two ProPresenter workspaces, matches their songs and
sorts each pair by how far apart the two versions are: identical, spacing or
end punctuation only, group names only, real differences, renamed, or only
on one side. For each pair it gives both dates, which side was edited
later, and, for each place the two differ, the version it would take there,
with the reason: fewer breaks of your rules (tier 1, then tier 2, then
tier 3), then the later edit in a ProPresenter 22 workspace's own history
since the upgrade, then the workspace you call the main one (`--prefer`, the first named
unless you say), which is the base everything else is merged into. A `.pro` file's date
never decides: ProPresenter 20 and 21 moved it whenever a song was shown, so
it is shown as "edited or shown" and nothing more. Spelling and grammar are
yours, or your assistant's, to judge. A group only
one version has is never proposed for dropping: it is kept, and the song is
left for you to decide. It never writes to a workspace.

A source is a folder of `.pro` files, a ProPresenter 22 workspace folder, or
`active` (the workspace ProPresenter has open: ProPresenter 22's, or on a
computer with no ProPresenter 22 workspace, the one ProPresenter 20 or 21
says it has open). The two are called `a` and
`b`, in the order given, in the report, in the folders of text it writes
and to `--prefer`; to call one something else, put a label in front, as
`annex=/path/to/ProPresenter/Libraries main=active`. Songs
are matched by their internal ID, then by name, with `_` read as `'`, curly
apostrophes as straight ones and accents however they were composed, then
by their words, as `duplicates` reads them ([below](#duplicates)): a song saved under
another name, or a version that drifted. A match by words is marked with
how alike the two are, for you to confirm they are one song. A song saved
more than once within one workspace is flagged too, with its other copies.

`compare` writes `report.html`, one song to a page with the two versions side
by side, aligned by group and with every differing word marked, each
difference saying what decided the version proposed there: rule breaks of
a tier, the edit date, or the base workspace by default. Filter by bucket, by
who edited later, by whether you have decided, and to the songs where the
workspace you are bringing in has a difference the ranking prefers, and choose
each difference from one side or the other, or skip it: a group's name, a
slide, a run of lines, a slide's macros, with the whole group and the whole
song as shortcuts. Download your picks as `decisions.json`. It also writes
`compare.json` and a text view of every song, so
`git diff --no-index --word-diff text/a text/b` works in a terminal,
and `offers.txt`, the songs the workspace you are bringing in has something
to offer in, each difference with what decided it; `--offers` prints that
list too, and `report.html` starts with its Offers filter on.

`report.html` opens on **Words only**: just the songs and groups whose words
differ, once where lines and slides break, spacing, `.,;:` at the end of a
word and your rules' line markers (`(2x)`, `bis`) are set aside. A verse
split across slides another way is no change there. Each change shows the
words removed and added, as written, with three words either side, and is
**small** (up to three words out and three in: a spelling, a word swapped)
or **large** (more, or a group only one side has); songs with small changes
come first, and a filter keeps either size. Case counts, unless you tick
**Ignore case**. Each change leads to its group in **All differences**,
where the picks are made; `--view all` opens there instead. The same
changes are in `words.json`, by song and group, each marked `caseOnly`
where case is all that differs, for an agent to read without rebuilding
them, a list that would hold nothing left out (a change that only adds has
no `removed`); it is the one file of the comparison's data with lyrics in it.

## Planning a sync

`plan-sync <compare> <decisions> --review <dir>` turns those picks into a plan
for the base workspace (so `--prefer` given to `compare` decides which one
is changed), writing nothing to either: every difference you took
from the other workspace becomes a change, a line replaced, removed or added,
a group renamed or dropped, a slide removed or added with the other's words
(made from a slide beside it with the same macros), a macro swapped or added. The
plan is a review folder; ask the MCP server, with the base workspace open, to
`open_review` it. Every change starts ticked on that page: untick what you
do not want, and wait until the page says your choices are saved (it saves
each a moment after you make it): *All choices saved*, in the page's
language (*Tous les choix sont enregistrés* in French), or, after you save a
read-only copy, the line naming that copy, which it shows only once every
choice has saved. Then tell the assistant you are done,
and only then should it call `apply_edits`, which writes what is left ticked
under the same four guards as any edit. Your picks are a proposal, not the
approval. The server refuses to write before the page has loaded the
review, but it cannot tell whether you have read it: where your client can
show a form (MCP form *elicitation*), it asks you to confirm the set left
ticked; where it cannot, URL elicitation included, what is ticked is written
as it stands. What cannot
be planned, a group only the other workspace has, a slide with no slide of the
same macros beside it to be made from, or a change the file refuses, is
listed with why in `sync.txt`. Through the MCP server,
`plan_sync` does the same in one step.
## The other commands

`dump <source> --out <dir>` writes every song of one workspace as JSON and text.
`ls <source>` lists its presentations, or with `--text`, the lines that hold
a phrase, and `show <source> <presentation>` prints one presentation's slides
or, with `--revisions`, a ProPresenter 22 one's history. Each command is one
of the MCP server's tools at a terminal, the same code taking the same
options, and `pgarage <command> --help` says what each takes. `ls`
and `check` take `--out` too: `ls` then writes its whole list there instead
of printing it, and `check` every break with the slides around it. Each run
makes a new folder of its own inside `--out`,
named for the command and the time (`compare-2026-11-26T10-12-02Z`), and
prints where; never inside, nor holding, a workspace the run reads. Nothing already in `--out` is replaced
or removed, so earlier runs, and any a failure stopped part way, stay
beside the new one until you delete them.

## Duplicates

`duplicates <source> --out <dir>` finds the songs one workspace holds more
than once, under any name, by their words: accents, case, punctuation,
spacing, where lines and slides break and your rules' line markers (`x2`,
`(bis)`) are set aside. Exact copies are told apart from variants, a copy
with a verse more or less, its groups in another order or a line reworded,
each variant with how alike it is (`--min-similarity`, 0.5 by default, is
how alike two songs must be to count as one; a copy alike enough to another
copy joins its set even when it is less alike the first) and which groups
differ. Two songs are compared only if they share a run of three words that
300 songs or fewer hold, so in a workspace where hundreds of songs share one
line, two songs sharing only that line are never put side by side. For
every copy it gives the path (and in a ProPresenter 22 workspace the presentation's ID), the
edit date, how many groups and slides it has and which playlists play it,
so you can see which one to keep. `duplicates.txt` lists them without
lyrics; `duplicates.json` adds, for a variant, the lines that differ, up to
20 on each side, so a variant that differs more lists only the first 20. It
changes nothing: removing a copy is yours to do in ProPresenter.

## Dates in a ProPresenter 22 workspace

ProPresenter 22 records no edit dates from before the upgrade, so a song
nobody has edited since shows the date of the `.pro` file it was made
from, found through ProPresenter's registry or given with
`--legacy b=/path/to/the/old/folder` (the source's label), as "edited or shown"; where no
such file is found, it shows only that it was not edited since the
upgrade. Edits after the upgrade are dated from the workspace's own change
history, leaving out
what ProPresenter saves just from opening a song. Every command takes `--json`,
which prints the MCP server's answer for its tool, in the same shape: paths
relative to the workspace's `root`, grouped by file, nothing empty
([ADR 0004](adr/0004-mcp-payloads.md)). With `--out`, `--json` prints what the
MCP server answers then: counts and the paths written, not the findings;
`check.json` in that folder holds the findings, in the shape `check --json`
prints without `--out`. Before 1.0 a shape can change in any release. Lyrics reach the
terminal only from `show`, the lines `ls --text` finds and, with `--json`,
the line each of `check`'s rule breaks is on.
It reads, writes into `--out`, and makes review folders; it never writes to
a workspace, and has no command that applies a plan. It needs Node 22.13 or
later.
