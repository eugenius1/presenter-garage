# Writing to a ProPresenter 22 workspace

The MCP server writes slide text, and structural changes (*A group
renamed, a macro swapped* and *Slides moved, copied and removed* below), into a
ProPresenter 22 workspace, local or Cloud (*A Cloud workspace*, below), while
**ProPresenter is closed**. This is what was found out about doing that
and how it is done ([#52](https://github.com/eugenius1/presenter-garage/issues/52)).
The format itself is in [propresenter-22-workspaces.md](propresenter-22-workspaces.md),
and the four write guards every writing surface keeps are in
[AGENTS.md](../AGENTS.md).

Everything below was found on ProPresenter 22.0.1 on macOS, on a local
workspace of 474 presentations (518 documents), first on copies of its
database and then, once ProPresenter had to be driven, on the workspace
itself with a copy to restore from. A Cloud workspace was tried later, on
one computer (*A Cloud workspace*, below), and the structural changes later
still, on a test Cloud workspace; nothing on Windows. The code that does the
writing was then run on the real workspace itself, with a backup to restore
from: ProPresenter showed its edits with their ranges moved, found them by
search, kept them through an edit of its own and a restart, and the write was
refused while ProPresenter ran. See *What has been verified* below.

## What the experiments showed

### Our Loro is ProPresenter's Loro

The binary of 22.0.1 (`ProCore.framework`) embeds `loro-internal` 1.17.1, the
version `loro-crdt` is pinned to here. ProPresenter 20 embedded 1.5.8, which
is what raised the question.

Every one of the 518 snapshots imports, exports as a snapshot and imports
again to the same JSON, the same version vector and the same frontiers. The
exported bytes are **not** the stored bytes for 510 of them, so a document can
only be compared by what it decodes to, never byte for byte.

### What a row's bookkeeping is

| Column | What it is | If we get it wrong |
| --- | --- | --- |
| `sha256` | SHA-256 of `snapshot`, nothing more. True of all 518 rows | ProPresenter checks it when it opens the store ("snapshot SHA-256 does not match"). Not tried |
| `byte_count` | `length(snapshot)` | A `CHECK` constraint: SQLite refuses the row |
| `version_vector` | The document's Loro version vector: a count, then for each peer in ascending order of id the id as a varint and its counter as a zigzag varint. This is not the order `VersionVector.encode()` gives. Reproduced for all 518 rows | ProPresenter rewrote a deliberately stale one to the right value on opening, and carried on |
| `updated_at_ms` | When the row was last written | Left at its old value on one edited row: ProPresenter did not mind |
| `last_shared_version_vector`, `last_shared_version_vector_absence_reason` | What the Cloud server is known to hold. `NULL` and `2` on every row of a local workspace | Left alone |

`workspace_operation_receipts` is not a ledger of writes. 474 presentations
had three receipts between them. ProPresenter adds one, of kind `patch`, for
each change it makes itself, keyed by an operation id; it added none for rows
changed from outside and did not look for any.

`media-projection-cache-v1.json` is ProPresenter's to keep. Its
`snapshot_sha256` is not the row's `sha256`: no entry matched any row even in
the untouched workspace. ProPresenter rewrote the file on its own after
opening the edited store.

`presentation_search` is made the first time somebody searches, not when the
workspace is. Each row carries the version of the document it was indexed
from, and ProPresenter brings the index up to date when it starts: text
written from outside while it was closed was found by search on the next
launch, both when the index did not exist yet and when it did.

### An edit made while ProPresenter is closed

Made as one Loro change under a new random peer id, setting `rtf_data` on the
text element's map, then replacing `snapshot`, `sha256`, `byte_count`,
`version_vector` and `updated_at_ms` in one transaction:

- ProPresenter opened the workspace with no dialog and no warning, and showed
  the new text on the slide.
- Editing another slide of the same presentation in ProPresenter, and then the
  same text box, kept the outside edit. ProPresenter's change went on top of
  ours as an ordinary later change by its own peer.
- Both survived quitting and starting ProPresenter again.
- A second outside edit, on top of ProPresenter's own, was shown too.

### An edit made while ProPresenter is open is lost

ProPresenter reads the store when it starts and does not look again. A row
replaced under it was not shown, and the next time ProPresenter saved that
presentation it wrote its own copy over the row: the outside change was not
merged, it was gone, peer and all. Merely opening a presentation in
ProPresenter is a save, because it records `selected_arrangement`.

So a read-back straight after such a write would pass, and the edit would
vanish minutes later. Guard 4 cannot be kept with ProPresenter running.

**Whether it is running can be asked of the database.** A connection that
sets `PRAGMA locking_mode = EXCLUSIVE` and then begins a transaction is
refused with `database is locked` whenever another connection has read from
the store, and ProPresenter's has: refused every time while it ran, granted
once it had quit. That does not depend on process names, and while we hold
it ProPresenter cannot open the store either. The two helper processes that
outlive ProPresenter hold only `MediaStore/`, so they do not get in the way.

Opening the store for writing has one side effect of its own: closing the
last connection folds the `-wal` into the database and removes it, which is
what ProPresenter on Windows does when it quits.

### Text is not only `rtf_data`

A text element carries `attributes.custom_attributes`, a list of attributes
each with a `range` of character offsets into the box's plain text, end not
included, a line break counting as one. In this workspace 6,713 of 8,079 text
boxes have some, nearly all of them `capitalization` (All Caps), one range to
a line.

Changing the length of a line and leaving the ranges alone shifts the text
out from under them: after four characters were added to the middle line of a
three-line box, the last four characters of the box were no longer in
capitals. ProPresenter rewrites the ranges when it edits text itself.

So an edit to a database moves these ranges with the text. The same field
exists in a `.pro` file, and ProPresenter 20.0.1 does not work the ranges
out again there either: opening a file with a line added, it showed the
next line without its capitals and only part of the new one in them, and
its own next edit to the box left that as it was. So `applyFixes()` moves
a `.pro` file's ranges too, by the same rule, `rangesAfter()` in
`packages/core/src/lib/ranges.ts` (*Moving the attribute ranges* below),
refuses what it refuses, shows the person the same styling for each line,
and reads every range back where it was planned (`verifyRanges()`). That
covers a line lengthened or shortened by any fix, not only an added one
([#56](https://github.com/eugenius1/presenter-garage/issues/56)). Over the real folder of `.pro` files behind
this workspace, 6,713 boxes with ranges: of 36,017 lines lengthened or
given a line on either side, 786 were refused (2 lengthenings, the rest
added lines) and every other left each line in capitals exactly where it
was.

### Two computers and one text box

Not tried against Cloud; this is what Loro does with the two changes, run
here on a real document. `rtf_data` is one value in a map, so:

- changes to **different** text boxes both survive;
- changes to the **same** box do not merge. One whole box wins: the change
  with the higher Lamport clock, which in practice is whoever had made more
  changes to that document, and on a tie the higher peer id. The loser's text
  is gone from the document as shown, on both computers.

ProPresenter uses one peer id per computer: the `peer_id` in
`media-manager.toml` where that carries one, and on macOS
`CRDTPeerIdentifier` in its preferences, the toml's `[generator]` table
having been seen empty there (*A
presentation's history* in
[propresenter-22-workspaces.md](propresenter-22-workspaces.md)).

## How it is written

One sentence: with the store locked, change the document as a single Loro
change by a new peer, and replace its row in a transaction that is rolled
back unless the row reads back as promised.

The pure half is `packages/core/src/lib/database-edit.ts`, which needs
neither SQLite nor Loro; the half that does is
`packages/node/src/database-write.ts`. `planning.ts` and `apply.ts` beside
it are its only callers, used by the MCP server's `plan_edits` and
`apply_edits` and by the desktop app.

### Planning

A plan is made as for a `.pro` file, from the document converted to the old
message (`readForPlanning()`), so the person sees the same slides, boxes and
lines `read_presentation` shows. It records the row's `sha256`, not a hash
of the conversion. Everything applying would refuse for the document as it
stands is refused here too, before anybody reads a line: an unverified
database, a Cloud document with changes Cloud has not confirmed, a
document that fails the gate, and a box whose ranges
cannot be moved without a guess.

### Applying

`stageDatabaseEdits()` takes steps 1 to 5 and `commit()` the rest, for
every presentation of the run:

1. **Lock.** The store is opened for writing with `busy_timeout = 0` and
   `locking_mode = EXCLUSIVE`, then `BEGIN IMMEDIATE`. Refused means
   something has the workspace open: nothing is written and the person is
   told to quit ProPresenter (`PROPRESENTER_OPEN`). The lock is held to the
   end of the run, so ProPresenter cannot open the store meanwhile either.
2. **Compare and swap.** The row's `sha256` must still be the plan's. One
   that is not is left alone as `stale`, and the rest go ahead.
3. **Gate** (guard 1, below), on the row as read now.
4. **Plan in the document's terms** (`planDatabaseEdit()`): the edited
   boxes' new RTF, from the same `spliceBoxes()` the `.pro` path uses; the
   map in the Loro document that holds each box, found by the same walk that
   numbers the boxes (`textBoxAddresses()`) and proved by holding exactly the
   RTF the plan read; and where each attribute range moves.
5. **Back up** (guard 2, below), every row about to change, before any does.
   A call that spans several roots -- two databases, or a database and a
   folder of `.pro` files -- keeps each database's lock while `applyPlan()`
   backs up the rest, and commits none until every backup is made: one that
   cannot be made lets every lock go with nothing written in any root.
6. **Edit** the Loro document, never the conversion: a new random 63-bit
   peer id that the document has never seen, `rtf_data` set on the text
   element's map, each moved or widened range set as a new value on its
   attribute's map, and one commit with a timestamp, as ProPresenter's own carry. Values
   are set in containers that are already there, and tree nodes, map
   entries and list items taken out or moved. The one change that creates
   containers is a copy -- a slide copied, a macro added -- and it puts each
   under a key that holds nothing, or at the end of a list (*Slides moved,
   copied and removed*, below).
   That rule was found by running `strings` on ProPresenter 22.0.1's
   ProCore library (`ProCore.framework`), where a log message says an
   imported patch "created a container under a key that already held one"
   and that a writer at schema 22.4 or above must never do this. The same
   message says that container's edits have left the document, and the
   messages around it are ProPresenter repairing such an orphan: grafting
   its elements back into the surviving container, or else keeping its
   edits out of the document it serves. A container under a key that holds
   none, as a new slide or a new action needs, is not what the message
   forbids, but has not yet been shown to ProPresenter. A range is set
   from JavaScript integers, which Loro stores as its 64-bit integer type,
   as ProPresenter stores its own (*What a copy holds*, below).
7. **Check** the new snapshot (guard 4, below).
8. **Write** `snapshot`, `sha256`, `byte_count`, `version_vector` (as
   `encodeVersionVector()` writes it) and `updated_at_ms`,
   `WHERE sha256 =` the plan's. Nothing else: no receipt, not the search
   index, not the media cache, not `last_shared_*`.
9. **Read the row back** on the same connection and check it again.

All the presentations of a run are in the one transaction. A presentation
refused before the backup is left out and the others written, as a `.pro`
file refused would be; past the backup, one that fails rolls the whole run
back, the others reported as `rolledBack`. After `COMMIT` the connection is
closed, which folds the `-wal` into the database, and the store is opened
again read-only to check each row once more.

### Moving the attribute ranges

`moveRanges()` in `packages/core/src/lib/ranges.ts`, which a `.pro` file's
ranges move by too. A text element's `custom_attributes` each carry a range in
the box's characters, a line break counting as one: nearly always All Caps,
one per line, and now and then a gradient fill or an original font size.
Characters are counted as JavaScript counts them, in UTF-16 code units. For
the accented French and English of the workspace tried that is the count
ProPresenter's ranges use; a character outside the Basic Multilingual Plane,
an emoji say, counts two here and has not been tried there.

Every edit is an exact splice of the box's text: a changed line is the one
splice `replaceLineText()` makes its RTF edit from (`lineSplice()`, the
characters the old and new line share at either end left out), and a removed
line is the line and the break after it, or the break before it where it is
the last. Each end of each range is mapped through those splices:

1. **An end in text no splice touches** moves by the change in length
   before it, wherever it sits in its line. This is the common case: a line
   led by a tab that the All Caps range leaves out.
2. **An end inside removed text** goes to where that text was. A removed
   line's range becomes empty, where the line was.
3. **A range running past the end of the text** is first cut back to the
   end. It covers nothing visible, so nothing on screen changes.
4. **New text exactly at a range's start or end** -- typed there, or
   replacing text just past it -- or replacing text the range starts or
   ends inside, joins the range when the range covers that
   whole line -- all of it but spaces and tabs at either end, since a
   capital space looks like any other. Ranges of the same styling (the same
   attribute apart from its range) count together, since ProPresenter often
   splits one line's All Caps at a tab or a trailing space; the new text then
   joins the first of them with characters on that line, and the rest move
   past it, so they still meet and never overlap. New text stays out of a
   range that only meets the line -- ending where the line starts, or
   starting where it ends -- and out of an empty range, except over an empty
   line, which no range has characters on: there the first range that
   reaches it takes the new text.
5. **Anything else** is a guess: text typed at the edge of formatting on
   part of a line, or replacing where such formatting starts or ends. The
   box is refused (`attributeRanges`), with the line and which of the two it
   was, so it can be fixed by hand.

Every range the rule this replaced could move -- both ends on a line's start
or end -- is moved the same way: such an end is in text no splice touches,
or is a case of 2 or 4.

Against a copy of the Mac workspace, read-only
(`packages/node/src/__tests__/database-ranges-survey.test.ts`, which skips
without `PP_WORKSPACE_DIR`): of its 6,713 boxes with ranges, 12,335 ranges in
all, the old rule refused 55. Trying five edits on every line of every one
of them -- lengthened, shortened, text put in front, rewritten, removed --
6,708 boxes now plan for every edit, and each was written in memory and
checked as guard 4 checks it. The 5 left are formatting on one word,
refused when the edit types at its edge. None that the old rule planned is
refused now. Rewriting All Caps ranges to cover exactly each line, which the
issue suggested as an option, was not needed for that and is not done.

The person sees, for each line, every range whose text on that line
changes, as the text it covers before and after, and whether a range past
the end of the box is cut back. Each line's own splice is all that moves the
ranges on it, so what they see holds whichever other lines they leave
chosen. The read-back compares the whole document with the planned one, so
it checks every range against its mapped place, the ones no edit moved
included.

Copying a gradient or font-size range over an added line, which would
create a new container in the `custom_attributes` list, is not done here;
see [#65](https://github.com/eugenius1/presenter-garage/issues/65).

### A line added to a box

A plan can add a line after or before an existing one (`insert` on
`plan_edits`). In the RTF the new line is the old line's formatting
with new text: after a line it goes right after that line's last character,
as a break of the kind the line ends in and the text, so it reads in the
state that character is in -- even where the line's formatting is switched
off before its break -- and the next line starts as it did; before a line it goes after that line's own
formatting -- but in a ProPresenter 22 workspace, before any line but the
first, at the break above it instead, as after the line above. Not a
character already in the box is touched. Details and the edge cases are in
`insertLineEdit()` in `packages/core/src/lib/rtf-edit.ts`.

Where it goes follows what ProPresenter itself does when a person adds the
line with Return and types it (#84, checked in 20.0.1 and 22.0.1 with real
key presses). Both type a line added after another in the formatting of
that line's last character. ProPresenter 20.0.1 types a line added before
another in the formatting of that line's first character; ProPresenter 22
in the formatting of the break above it, so a line added under a plain line
is plain whatever the line below, and only before a box's first line does it
take the line's own. The RTF's font, size, colour, bold, italic, underline
and highlight, and the ranges' All Caps, title case and gradient, all went
alike, and no range was ever split.

The ranges follow the same rule (`moveRanges()` in
`packages/core/src/lib/ranges.ts`), so a new line never comes out with the
RTF's formatting and not a range's. The run of added lines is one more
splice, put in whole with its breaks at the start of the line it goes
before or the end of the line it goes after, and mapped through the rules
above -- a range over the whole box still covers the whole box -- where a
range that covers the character the new lines take their formatting from
is **widened** over them, and every other range at their edge stays out:

- "Que ton nom" in capitals with "x2" added after it becomes one range over
  both lines, and so does a range over only "nom". A range that stops among
  the spaces and tabs at that edge, as one after a leading tab does, reaches
  over them to the new lines, unless a range of the same styling is right
  at the edge already, which then takes them, so none overlap.
- Only All Caps, title case and a gradient fill are taken. A new line that
  would take any other styling refuses the box (`attributeRanges`,
  `addedLine`), at plan time as everything else is: ProPresenter never
  stretches an `original_font` range over typed text but puts its own
  there, which a write that creates no container cannot, drops an
  `original_font_size` range from the box altogether, and the rest were
  never watched. So does a range the new lines would land inside without
  its covering the line they go beside.
- New lines beside a **blank** line, which ProPresenter was not watched at,
  are taken in by a range that reaches the line, and fall inside one that
  runs from text on their far side up to it.

What each line shows has to hold whichever of the others the person leaves
ticked, and an added line's styling can hang on the change to the line it
goes beside (All Caps over part of a line that the change makes the whole
line), or on a change to the next one (a last line removed, whose range
then sits where the new line goes). So every choice among the changes near
each line is tried at plan time -- its own, the run added before it, the
run added after it, and those of the lines within two of it, a removed line
not counted -- and a line that would come out otherwise in one of them, or
a choice that would itself be refused, refuses the plan (`dependsOnChoice`),
to be planned in parts. More than twelve such changes near one line are
refused the same way rather than tried. A test checks this against every
choice on thousands of small random boxes: trying the changes at the same
line alone fails it, trying those within one line passes, and two is the
margin.

No range is ever created. A range is an attribute, a map in the box's
`custom_attributes` list, and giving the new line one of its own would mean
inserting a container into the document, which nothing here does; widening
one is setting a value, as moving one is. So a box written this way can
hold a range over two lines where ProPresenter would have made two. That
ProPresenter shows such a range in capitals over both lines, and keeps it
through its own edits, has not been checked.

Planning a line beside every line of every presentation in a copy of the
workspace above (474 presentations, both sides of each of 14,046 lines):
27,094 tried, 26,310 planned, each written in memory and checked as guard 4
checks it, 23,037 of them in capitals. 784 were refused as `addedLine`,
nearly all in boxes whose ranges include a `text_gradient_fill` or an
`original_font_size`. Under the rule before #67, ranges on line boundaries
only, 26,089 planned and 1,005 were refused for their ranges. 998 more were
not planned at all: mostly a line added before the empty line of a one-line
placeholder box, which would then read as no line at all, so the plan
refuses it -- such a box is filled by writing its line 0, not by adding to
it -- and a few that would read back only beside another line.

### A group renamed, a macro swapped

A presentation's structure -- its groups, the order of its slides, its
arrangements and the macros on each slide -- is changed the same way as its
text: as values set in maps the document already has, by a new peer, in one
commit, under the same lock, backup and checks. `structure.ts` in core plans
each change from the converted message, as a text fix is planned, and
its kind's `toLoro()` (`packages/core/src/lib/edit-kinds/`) says it again in the document's own
terms, refusing (`documentShape`) where the document does not hold exactly what the
plan read.

- **A group renamed.** The group is a node of `cue_group_placements`, a
  `LoroTree`, reached by its node id; its name is `meta.Kind.group.name`. A
  name kept on the node itself, `meta.name`, as a playlist's node keeps one,
  is set too where there is one; whether ProPresenter keeps one on a group
  has not been looked for, and one that disagrees with the group's name is
  refused. When the new name is a configured group's, its
  colour is copied from the configured list. `Kind.group.color` is not a
  map but one plain value holding the four channels, as ProPresenter keeps
  every colour it was seen to (and an attribute's `range`), so it is
  replaced whole, as a range is: only where it holds exactly the colour the
  plan read and nothing beside its channels, never over a map, and checked
  after the write to be a plain value still, which the JSON compared cannot
  tell from a map. A group that stores no colour (`null`) is given one the
  same way. Where the
  group is tied to a configured group (`application_group_identifier` and
  `application_group_name`, a bare uuid and a name), it is tied to the new
  one, or the tie is cut (`null` and `""`) for a name no configured group
  has. The group's uuid never changes, and arrangements name groups by
  uuid, so nothing else moves. `.pro` files are renamed the same way, a
  colour there simply set on the message.
- **A macro swapped.** The action's `ActionTypeData.macro.identification`
  gets the configured macro's uuid and name, and the action its name, as
  ProPresenter names a macro's action after the macro (one renamed by hand
  keeps its own). Where the slide records the macro's collection
  (`parent_collection`), it records one the new macro is in. A uuid is
  written in the case of the one it replaces, upper-case in a database.

That the groups are a `LoroTree`, and each message a map of its own but a
colour and a range, is inferred from the JSON a snapshot gives and was
checked against a real workspace's documents, and the test database
(`packages/node/src/__tests__/database-writable.ts`) is built the same
way. The JSON shows a map and a plain value alike: a test database that
made the colour a map hid that every rename to a new colour was refused in
ProPresenter 22's own documents. So a plan with structural changes is
rehearsed on the stored snapshot itself at plan time
(`rehearseDatabaseEdit()`): made in memory as applying will make it and
checked as applying will check it, so a document shaped otherwise is
refused (`documentShape`) before anybody is asked. Renaming needs
ProPresenter's configured groups to be readable, or whether the new name brings a colour or a tie
cannot be told, and is refused without them.

What is compared afterwards is the whole document, as for text: the new
snapshot must be the old one with exactly these values and nothing else,
and the structure read through the conversion must be the planned one,
every group, slide, arrangement and macro included.

**Seen in ProPresenter 22.0.1** on macOS, on a test Cloud workspace on one
computer, 2026-12-01
([#100](https://github.com/eugenius1/presenter-garage/issues/100)), written
through `plan_edits` and `apply_edits`:

- A renamed group showed its new name. A swapped macro showed under its new
  collection and ran, and the slides around it kept theirs. These stayed
  through ProPresenter's own reordering and text edits in the same groups and
  slides, and a restart.
- A rename that changed the colour showed the new colour on every slide of
  the group, and so did one that gave a colour to a group storing none. Both
  stayed through a Cloud sync and a restart; no edit in ProPresenter was
  tried on top of them. They were first refused at plan time, until
  [#111](https://github.com/eugenius1/presenter-garage/pull/111).
- **A colour channel written as an integer is read.** A channel that is a
  whole number, `1` or `0`, is written as Loro's integer, not the double
  ProPresenter keeps it as: JavaScript numbers reach Loro as an integer when
  they are whole, and `loro-crdt` offers no way to ask for a double. The JSON
  a read-back compares shows both the same, so only ProPresenter could say.
  White, and an orange with red `1` and blue `0`, showed as written. This
  says nothing about other `double` fields.

**The colour a group shows is not always the one it stores.** ProPresenter
22.0.1 showed a song's group in the colour of the configured group of the
same name, tied or not. Two untied groups changed colour when only the
configured groups of their names were recoloured, with the colours the song
stored left as they were; with those configured groups renamed, the stored
colours showed again. So to check a stored colour, first rename any
configured group of the same name, or the check proves nothing.

The tie has not been shown to play any part in that colour. In one test, the
configured group that a song's group was tied to was renamed, keeping its
uuid, to a name the song did not use, and recoloured; the song's group kept
its stored colour. ProPresenter was not restarted during that test, and the
tie stored the same name as its group, so a tie storing another name was not
tried. A group seen to follow a configured group's colour, or to stop
following it after a rename, is explained by the names alone. Ties changed
and cut were among these writes, and their groups showed as planned; whether
ProPresenter uses a tie for anything is not known.

### Slides moved, copied and removed, a group dropped, a macro added or taken off

A slide moved, copied, added or removed, a macro added or taken off and a group
dropped change the tree of groups and slides or the slide's actions, so they
are more than values. Each is planned as the others are,
from the converted message (`structure-plan.ts`), and said in the
document's own terms by its kind's `toLoro()` (`edit-kinds/`, with the
helpers in `database-structure.ts`), which
finds every node and map it reaches where the conversion read it, or
refuses (`documentShape`).

- **A slide moved.** Its node in `cue_group_placements` moves into the
  group's node, before the node of the slide named (`moveBefore()`), or
  after the group's last child. Loro gives the moved node a new
  `fractional_index` between its neighbours'; nothing else in the tree
  changes. The cue itself, in `cues`, is not touched.
- **A slide removed.** Its node is deleted from the tree, and its cue from
  `cues`. Refused if anything else in the document names the cue, the
  conversion's fields or not, such as another slide's
  `completion_target_uuid`: it would be left naming nothing.
- **A group dropped.** Its node is deleted, only once it has no children,
  and the group's uuid taken out of each arrangement's
  `group_identifiers_v2` (or `group_identifiers`) list, by what each item
  holds, so two groups dropped from one list each take out their own. The
  plan drops a group only if its other changes leave it empty, and only if
  nothing but its arrangements names it; one chosen without a change it
  waits on refuses the presentation (`needsChange`).

- **A slide copied.** Its cue, in `cues`, is copied whole under the copy's
  new uuid, and its node into the group's node: right after the slide it
  copies, before the slide named, or after the group's last child. Every
  uuid the cue gives something of its own -- the cue, each action, each
  element, each build, as a `.pro` file's copy renames them -- is a new one
  wherever it appears in the copy, in the case it was written in; a uuid it
  only refers to, a macro's or a media file's, is copied as it is. Which is
  which is told by the message the conversion makes, so a cue holding a
  uuid the conversion does not read, in a field it leaves out, is refused
  (`lossy`): nobody can say whether the copy should own it.
- **A macro added.** An action that triggers a macro is copied from the
  presentation, one triggering the same macro if any slide has one, or else
  the first macro action there is, and put at the end of the slide's
  actions, with new uuids for what it owns, enabled, named after the macro,
  and recording the macro's uuid and name, and its collection where the
  action copied records one. Each of those is set over a plain value or
  nothing, never over a map. Several added to one slide go one after
  another, each after those added before it.
- **A macro taken off.** Its action is deleted from the slide's actions,
  found by its own uuid (`deleteItem`), not by its place, since a macro
  added to the same slide in the same run changes where things are; it
  must still record the macro planned, and nothing else in the document may
  name its uuid (`lossy`). The slide's other actions stay as they are.

- **A slide added with its own words.** A slide copied, as above, from the
  slide it is made from, the first of its text boxes holding words then
  given the new ones: the
  RTF and every attribute range that box would have if those words were
  edited into the original (`boxEdit()` in `database-edit.ts`, the same
  splice and range move as any text edit), each set in the copy as one
  value, the template's own box left as it is. Guard 4 reads the new box
  against those words, and every other box of the slide against its
  template's. A `.pro` file's new slide is made the same way, its words
  written into the copy once it is made (`applyFixes()`).

These are planned by `copySlideOps()` in `database-copy.ts` (and, for a
macro, `add-macro.ts`'s `toLoro()`), which finds the
cue, node or action where the conversion read it and holding what the plan
read, and refuses (`documentShape`) a copy that would go anywhere but under
a key that holds nothing or at the end of the slide's actions.

#### What a copy holds

A copy holds every container its original holds as a new container of the
same kind -- a map, a movable list -- and every plain value as the same
plain value, `range`, `color`, `bounds` and the rest of what ProPresenter
keeps as one value included. Its numbers are what took most finding out.

ProPresenter keeps a number as Loro's 64-bit integer or as its double, as
the message's field is one or the other: a range's ends, an enum or a
`shape`'s type as integers, a colour's channels, a position, a size or an
opacity as doubles, whole ones included. Across the 474 presentations of a
real workspace that was 268,637 single numbers held as integers and 399,594
whole ones as doubles, and every plain object holding whole numbers of one
kind or the other by its key (`range`, `shape`, `chord_chart`, `local_url`
all integers; `color`, `bounds`, `point`, `size`, `font` and the like with
doubles). `loro-crdt`'s JavaScript API reads both as numbers and writes a
whole one as an integer, so a copy made through it would have turned every
whole double into an integer, and the JSON a read-back compares shows both
the same.

So the kinds are read, and written, around that API
(`packages/node/src/loro-kinds.ts`):

- **Read** by what Loro does with two values the same, which compares the
  value itself, its kinds included: setting a key to the value it holds
  makes no change, and the difference between two versions (`diff()`)
  leaves out a key set to what it held. On a fork, each value holding a
  whole number is set as JavaScript writes it: one that makes no change is
  integers throughout. Each that does is set again through Loro's JSON form
  with every whole number a double, and one the difference then leaves out
  is doubles throughout. A value that is neither holds both kinds at once,
  and its copy is refused (`newContainer`), as is a whole number in a list,
  which no real document holds. `toContainerTreeJson()` cannot tell them: it
  writes every number as a double.
- **Written** through Loro's JSON form, which writes `1.0` as a double and
  `1` as an integer, checked byte for byte on what Loro encodes and on 80,000
  random doubles read back exactly. The whole edit is made on a fork of the
  document by the same peer, read back as that JSON, every number a copy
  holds written as the kind it was copied from, and imported into the
  document as that peer's change. The JSON form cannot hold bytes (it gives
  them back as a list), so the bytes the edit sets -- a box's new RTF, each
  `rtf_data` a copy holds -- are set after it, by the same peer, in the same
  commit.

A copy is made from the presentation as the edit's values and boxes leave
it, so a slide copied with a line edited on it in the same plan holds the
edited line, as in a `.pro` file.

Guard 4 then reads each copy back from the new snapshot, decoded afresh:
the same values as its original, renamed and set as planned, in containers
of the same kinds, a plain value wherever the original holds one, and
every number of the same kind (`checkCopies()` in `loro-edit.ts`), beside
the comparison of the whole document's JSON. A copy of a slide whose words
or numbers differ in any of these is not written.

That ProPresenter reads an integer where it keeps a double is shown for a
group's colour channels only (*A group renamed, a macro swapped*, above).
A copy writes none: every number in it is of the kind its original holds.
What ProPresenter does with a copied cue or action, a new map under a key
that held nothing, is still to be seen.

The changes are made in a fixed order, whatever order they were asked in:
first those that name a group or slide by place (renames, swaps, macros
added), then the slides moved, copied and removed and the macros taken off
in the order asked, each naming every slide, group and action by uuid, then
the groups dropped. No change may place a slide beside
one another change moves or removes, or rename a group another drops, so
any of them can be left unticked and the rest still read back as planned;
planning makes the whole plan and each change alone in memory to be sure
of it.

Guard 4 compares the whole new document with the old one plus exactly
these operations, as for text: the JSON `toJSON()` gives, the
`fractional_index` of the children of every node an operation changed left
out of the comparison once they are seen to be in increasing order, since
Loro picks them, and a copied node known by the uuid it holds, since Loro
picks its id too. Every line of every box is read back where its slide now
is, a copied slide's against its original's.

**Seen in ProPresenter 22.0.1**, in the same check as renames and swaps
(above): a slide moved to another group, to the end of one and within its own
showed where planned, a removed slide was gone, and a dropped group was gone
from the song and from its arrangement, which played through the other groups
in order. All of it stayed through slides reordered and text edited in
ProPresenter, and a restart. Copying a slide and adding a macro were refused
at plan time then, saying why: both were written later
([#110](https://github.com/eugenius1/presenter-garage/issues/110)), and have
not been opened in ProPresenter yet.

### A slide given a style's look

[#134](https://github.com/eugenius1/presenter-garage/issues/134). As
ProPresenter's *apply theme slide* does, a slide's elements are replaced by
a style's -- a theme's slide, or another presentation's -- and the slide's
words poured into the style's text boxes; the slide keeps its own uuid and
its own guides, and the style's guides come with it as the theme's
(`template_guidelines`). Each slide is a change of its own, and a
presentation restyled has no other change in the same plan
(`restyleAlone`), since the boxes a line edit names are the ones a style
replaces.

The style is read from the workspace's own document -- the theme's, or the
other presentation's -- as it holds it: every container and every number of
its own kind (`readKinds()`), carried in the plan beside the decoded style.
A style from a `.pro` file is refused for a slide of a database, since
nothing would say which of its numbers are doubles. The write takes two new
operations, both through the JSON form, as a copy is:

- `emptyList`: a list the slide holds, its `elements` or
  `element_build_order`, emptied, refused unless it holds exactly as many
  entries as planned.
- `put`: a typed node -- the style's elements one by one, its build order,
  its guides -- put at the end of a list or under a key holding nothing, or
  a plain value over a plain value, never over a container.

Every uuid the style's elements own is told by the conversion and given a
new one, as a copy's are (`checkOwned()`), but the box taking a slide's
words, which keeps the uuid of the box that held them. That box's RTF is the
style's with the words in place of its sample (`restyleRtf()`), and its
`custom_attributes` are copies of the style box's own, given the words'
ranges. An `original_font` attribute is copied only where the style's box
carries one: none was found in the real workspace, all 474 of its
presentations and 17 themes, so its shape in a document is unknown, and
none is built.

Guard 4 reads every put back from the new snapshot as it reads a copy
(`checkPuts()`), and every restyled slide through the conversion: its words
in the style's boxes, each box with words keeping its uuid, and the style's
look by `compareLook()`, the check the `slide-style` rule runs
(`restyleReadsBack()`).

**Not in ProPresenter yet.** A restyled slide has not been opened in
ProPresenter, nor synced to another computer through Cloud.

### A presentation put back as it read at a revision

[#95](https://github.com/eugenius1/presenter-garage/issues/95). A snapshot
holds the whole history ([propresenter-22-workspaces.md](propresenter-22-workspaces.md)),
so a presentation can be put back as it read at an earlier revision. It is
put back with the edits above and nothing else: a revert is worked out as
the line edits and structural changes that make the presentation read as
the revision, and planned, chosen, written and read back as any plan is.
There is no write path of its own.

- **Which revision.** As the history view groups them
  (`groupRevisions()` in `packages/node/src/database-revisions.ts`): a run
  of one peer's changes, named by its last op, `peer@counter`, the same for
  as long as nothing is added to it. `read_presentation` with `revisions`
  gives them to a model; `plan_revert` takes one as `{ path, revision }`. The state
  put back is the document at the end of that revision: every change up to
  it in causal order, as the history view shows it.
- **Reading then and now.** One read of the stored snapshot
  (`presentationSnapshot()`), imported into a document in memory, gives
  both: the current state converted as every read converts it, and the
  revision's, that copy checked out at the revision's version (`rootAt()`,
  `checkout()`) and converted the same way. Nothing touches the store. The
  plan made afterwards must be of a read with the same hash, or the revert is
  refused: the presentation changed in between.
- **The difference, as edits** (`revertEdits()` in
  `packages/core/src/lib/revert.ts`). Matched by uuid throughout, as the
  history view compares two revisions: a slide by its cue's, a group by its
  own, a text box by its element's.

  | Then and now | Planned as |
  | --- | --- |
  | A box's lines differ | Lines both have in the same order stay; between them the lines now take the words then one for one, the rest are removed, or added after the last line kept or changed (`boxEdits()`). Lines added at the end of a box since are removed with the line kept before them, whose words the last line takes, since a box's last line cannot be removed with the one before it |
  | A group's name, colour or configured group | `renameGroup` with the revision's colour and tie (`look`), set as they were rather than as the name would bring them, none written as `null`, as ProPresenter keeps it; ProPresenter's own rename changes all three |
  | A slide in another group, or out of order in its own | `moveSlide`, before the next slide still in order, or to the group's end |
  | A slide made since (a copy included) | `removeSlide` |
  | A group made since | `dropGroup`, once the plan's other changes empty it |
  | A macro on a slide swapped for another | `swapMacro`, by uuid |
  | One macro more then, after the slide's others | `addMacro`, by uuid |

  Refused, every one said (`gapSentence()` in
  `packages/node/src/database-revert.ts`): a slide or a group deleted since,
  which would be a new one with another uuid (`addSlide` makes one, never
  the slide that was deleted); the groups in another order, which no edit
  changes; a slide's text boxes
  not the same ones, or two of them with one identity; a slide given a macro
  since, its macros reordered or switched on or off, or more than one taken
  off; a slide that was in no group then or is in
  none now; a blank line taken out since, which would be added back with no
  words, and the planner adds no such line (`emptyLine`); anything without a
  uuid to match it by. So is a revision that differs only in what no edit
  changes, an arrangement say: it is not "already as it was". A change the
  planner refuses (a name it will not set, a macro no longer configured)
  refuses the revert as it would any plan. Loro's own `revertTo()` is not used: it makes whatever ops
  it needs, containers created and deleted included, which no check here
  holds to anything.
- **Checked before anybody is asked.** The whole plan is made in memory on
  the document, as applying makes it (`rehearseDatabaseEdit()`), converted,
  and compared with the revision: a revert worked out again from it must
  have nothing left to do, and the whole structure must be the revision's
  (`sameStructure()`), names, colours and ties of groups and the recorded
  names of macros included. A plan that would leave a group coloured or
  tied otherwise than the revision has it is refused here, saying what it
  would leave, naming the configured group rather than its uuid, and telling
  the person to set the colour and tie back by hand in ProPresenter first
  (`compared()`, called by `planRevert()` in
  `packages/node/src/database-revert.ts`; the survey below makes the same
  comparison through `differencesAfter()`).
  Since a revert's rename carries the revision's look, no history in the
  survey below reaches it.
- **The four guards** are those of any plan: the person ticks each change
  and may leave some out, which then reads as neither version, as any partly
  chosen plan does; what they leave ticked is written as a new change on top,
  in our own peer, so the history is kept and other computers receive it as
  an ordinary edit.
- **What is put back** is what the history view compares: the words and the
  structure. Formatting, a box moved, a cue's media and anything else that
  changed since are neither compared nor put back.

`packages/node/src/__tests__/database-revert-survey.test.ts` works out,
plans, makes in memory and checks a revert to every revision but the last
of every presentation of a workspace, read only. On copies of the three
workspaces of this Mac: the local one (474 presentations, 497 earlier
revisions) had no edit in its history, so every revision read as now; the
Cloud one in use for three weeks (1,234 presentations, 834 earlier
revisions) gave 691 reading as now, words and whole structure, 37 planned and checked, and 106 refused for
what no edit can make (a slide deleted since in 45, a macro taken off or
switched in 54, the groups reordered in 36, a group deleted in 25, text
boxes added in 10); and the Cloud test one (10, 61) gave 5 reading as now, 26 planned and checked, 22
refused for what no edit can make (3 of them a blank line to add back), and 8 refused by the planner, renames to
a name it will not set, such as an empty one. Before a revert put back a
group's colour and tie with its name, 6 of the Cloud one's 37 were
refused at the check, renaming a group back without its tie to a
configured group; on 9 December 2026 none was refused there in either.
None planned read
otherwise than its revision.

### A presentation renamed or moved

A presentation's name and library are its row's path, `core_path`
(`<library>/<name>`), not anything in its document, and the library list
and every playlist entry name it by path too: ProPresenter does not follow
a row changed alone (*A presentation's path* in
[propresenter-22-workspaces.md](propresenter-22-workspaces.md)). So a
rename, or a move to another library, in a workspace that is not Cloud's,
is written as ProPresenter writes one, in the same transaction as the rest
of the run (`packages/node/src/database-path.ts`):

- the row's `core_path`, `core_path_key` (`core_path` composed and in lower
  case, as all 491 rows of the copied store hold it) and `updated_at_ms`,
  `WHERE` it is still at its old path with the snapshot planned, and nothing
  else of it (`writePath()`);
- the library list (`LibraryData`), found by its kind: the one item whose
  path is the song's (`libraryEdit()`). For a rename, its `url` -- a plain
  value, not a container -- set whole with only `RelativeFilePath.local.path`
  changed. For a move, the item taken out of its library's `items`
  (`deleteHolding`, found by that path, since an item has no uuid), and a
  new map holding only the `url`, its path under the other library's own as
  that library spells it (as the row's path takes it), put at the end of
  the other library's `items` (`put`), as ProPresenter 22.0.1 moves one: the first
  container a write makes in the list, so made through Loro's JSON form,
  every number of the kind the old item held (`readKinds()`). A library is
  found by its own `url`, `Libraries/<library>` with no extension, exactly
  once, and the item must be in the library its path names and hold its
  `url` alone. A rename or a move onto a path an item of that library
  already holds, however cased or composed, is refused (`nameTaken`): an
  item left by a song whose row has gone is seen by no row's check, and a
  second item at one path lists the song twice. All of it rehearsed on a copy in memory at plan time and
  inside the lock, and read back as the list as read with exactly those
  changes, each value set and each map put of the kinds planned
  (`checkLibrary()`);
- the playlist library, through its own write: every entry the plan found
  playing the song, its `document_path` alone changed (`followSong`).

The three are `bound`: one refused inside the lock refuses all three. The
lock also checks no other row holds the new path however cased or composed,
and that no entry of any playlist library plays the song but those
following it (`checkPathChange()`). Each is backed up first, the library
list as its snapshot, its columns, and its document as JSON, since it has no
`.pro` form. The presentation's document, the name it holds inside
included, is left as it is, as ProPresenter leaves it; the new name keeps
the Unicode form the old one shows, and one whose form cannot be told is
refused (`databaseName()`, `nameForm`). A move goes only into a library the
list holds beside its own, one with nothing in it included
(`librariesForPlanning()`), never its own, and never in a Cloud workspace
(`moveInCloud`). The receipts ProPresenter adds in
`workspace_operation_receipts` are not written: a local workspace's
ProPresenter was seen listing a song renamed without them (#184's check
D2); a moved one has still to be seen.

### The four guards

| Guard | How it is kept |
| --- | --- |
| 1. The fidelity gate passes on that document | `gate()`, at plan time and again inside the lock at apply time: the `sha256` beside the snapshot is its hash; the snapshot imports, exports and imports again to identical JSON, version vector and frontiers; and `encodeVersionVector()` of its version vector is byte for byte the stored `version_vector`, which shows the bookkeeping is understood for this row. `checkWritableDatabase()`: the workspace's one row in the registry beside it has the `schema_version` checked against (`22.9.0`); for a Cloud workspace (a `cloud_uuid` in that row, or an `imprint.cloud` in its folder), `syncedWithCloud()` at plan time and again inside the lock: the row's `last_shared_version_vector` decodes and covers its version vector, and `last_shared_version_vector_absence_reason` is `NULL`; the store's `user_version` is `9`. And every box the person was shown is found in the Loro document holding exactly the RTF the plan read, with every one of its ranges mapped through the edit without a guess; and every structural change a value in a map the document already holds, holding exactly what the plan read (its kind's `toLoro()` in `edit-kinds/`), none set over a container; or a node of the tree moved or deleted, an entry deleted, or a group's uuid taken out of an arrangement, every node and map found where the conversion read it and holding what the plan read (its kind's `toLoro()`); or a cue, its node or a macro action copied, found where the conversion read it, put under a key that holds nothing or at the end of the slide's actions, every uuid it owns told by the conversion and given a new one, every value set in it set over a plain value or nothing (`copySlideOps()` in `database-copy.ts`, and `add-macro.ts`), and every number in it of a kind that can be told (`readKinds()` in `packages/node/src/loro-kinds.ts`). Anything else refuses that document |
| 2. A backup exists before anything changes | Inside the lock, before the first `UPDATE`, each row about to change is written to the backup folder as three files at the path its `.pro` file had: `<name>.pro.loro`, the snapshot as stored; `<name>.pro.row.json`, the other columns, bytes as hex; and `<name>.pro`, the conversion, for a person to read. Each is read back and compared and its folders flushed (`writeBackups()`, shared with the `.pro` path). If one cannot be made, here or in any other root of the call, the run is rolled back and nothing is written in any of them |
| 3. A person saw every change and chose it | `apply_edits` takes a plan id, and the server asks through MCP elicitation, one tick box per line and per structural change, each structural change as it is and as it would be: a group's name, colour and tie, a macro and its collection, where a slide is and where it goes, what a removed slide says, the arrangements a dropped group leaves. Each line also says what it does to the styling on it, every range whose text on that line changes, as the text it covers before and after, and for an added line the styling it takes (`describeStyling()` in `packages/node/src/styling.ts`), and whether a range past the end of the box is cut back. The confirmation says to quit ProPresenter first |
| 4. The result is read back and compared | Three times. The new snapshot, before it is written: decoded afresh, it must be the old document with exactly the planned `rtf_data`, ranges, structural values and copies and nothing else (`checkDatabaseEdit()`), every copy holding its original's values in containers of the same kinds with every number of the same kind, integer or double, which that JSON cannot show (`checkCopies()`), its version vector the old one plus our one peer (`onlyPeerAdded()`), every line of every box, read through the conversion, what was promised (`verifyLines()`, which `applyFixes()` uses too), the whole structure -- every group, the order of the slides, every arrangement, the macros on every slide -- what was promised (`sameStructure()`, which `applyFixes()` uses too), and every range of every edited box the right way round and within its text, which a plan holding a wrong range would otherwise pass. The row, read back on the same connection before `COMMIT`, checked the same way. And the store reopened read-only after it. A mismatch before `COMMIT` rolls the run back |

One place this differs from the design the experiments led to: that design
had a mismatch found after `COMMIT` put the backed-up rows back. It is
reported instead (`readBackFailed`), with the backup's path, and nothing is
put back automatically. Putting a row back is a write of its own, which
wants the lock and a person choosing it as much as the first did, and the
`.pro` path answers the same case the same way. It would take a disk that
loses a committed write to happen at all.

### ProPresenter open, ProPresenter closed

Closed is the only case that writes. Open is refused at the lock, not by
looking for a process, so it works the same on any system and whatever the
process is called. Reading stays as it is, beside a running ProPresenter.

What is left is ProPresenter starting during a run: it waits on the lock or
fails to open the store, for the fraction of a second a run takes.

### A Cloud workspace

Written to as a local workspace is, under the same four guards and the same
lock, with two things more.

**A document Cloud has not caught up with is refused** (`unsynced`, at plan
time and again inside the lock, `syncedWithCloud()`). Its
`last_shared_version_vector` is what ProPresenter last sent and Cloud
confirmed; it has to cover the version vector, every peer at least as far,
and `last_shared_version_vector_absence_reason` has to be `NULL`. Otherwise the document
has a change Cloud has not confirmed -- made in ProPresenter with sync
paused, say -- and ours would go up together with it, so the person is told
that ProPresenter has changes it has not sent to Cloud yet, and to open
ProPresenter, resume Cloud sync if it is paused, let it sync, quit, and
try again. At plan time it also says what the change is where it can
(`unsentChanges()`): an edit, and when, or only the arrangement a song was
opened on, which ProPresenter records on opening a song and so holds back
whenever sync is paused. The warning about another
computer's changes is the confirmation's, below. That is also why a
second write to a document waits: our own change lags until ProPresenter has
sent it. A row with no snapshot (`availability = 1`, listed but not
downloaded) is still refused.

**The person is told it is Cloud before they choose** (guard 3): the MCP
server's confirmation, and the desktop app beside its button that writes
(`FixCard.tsx`), say so on every Cloud write, and say plainly what a change
to the same text box on another computer, not yet synced here, costs: only
one of the two survives the next sync, one side's whole box replacing the
other's with no word from ProPresenter, and not the later one by the clock
(`tools.presentations.cloudIntro` and `cloudWrite` in `packages/core/src/i18n`,
the MCP server's saying only the second after a heading that already says
Cloud; seen on a real Cloud workspace in
[#55](https://github.com/eugenius1/presenter-garage/issues/55)). From the Loro rules above, one whole box replaces
the other, so guard 4 holds only until then. A plan records whether it read
the workspace as Cloud, and applying refuses it as `stale` if the workspace
reads otherwise by then, either way: the person chose with or without the
warning, and that has to be what is written to. The desktop app, which plans
when its button is pressed, holds the plan to what the page was told when the
folder opened, the same way. A document refused as unsynced
is named in the desktop app's outcome with the same reason the MCP server
gives (`UnsyncedDocument` at plan time).

A Cloud workspace is told by its registry row's `cloud_uuid` or by an
`imprint.cloud` in its folder. Its row is found by the folder's name or by
`root_path`, compared resolved and without a trailing separator
(`registryRoot()`): a workspace downloaded from Cloud has a new folder and
`local_uuid`, the same `cloud_uuid`, and a `root_path` ending in `/` where
older rows have none. Two rows for one folder are refused. Each change is
made by one new random peer, as in a local workspace.

**Seen on ProPresenter 22.0.1 on macOS, one computer, 2026-11-27,** on a
throwaway Cloud workspace with one synthetic song, through this write path:

- One line written by a new peer, with ProPresenter closed and Cloud sync
  paused. Opened with sync still paused, ProPresenter showed the edit and
  did not rewrite the row.
- On resuming sync, `last_shared_version_vector` gained the new peer about
  two seconds later, and stayed there through a restart with sync live.
  ProPresenter logged that the server's version vector already covered the
  local state, our peer included. No rejection or conflict was logged. A
  "presentation migration" hold right after launch or resume withheld the
  patch for a moment, then lifted by itself, for ProPresenter's own edits
  too: it is not a sign of the peer being refused.
- The workspace, removed from this computer and downloaded again from
  Cloud, read the edit, with the new peer and its commit message in the
  document's history.
- `last_shared_version_vector` follows what was sent, not what was saved: a
  local edit made with sync paused left it behind the version vector, with
  `last_shared_version_vector_absence_reason` still `NULL`, until sync resumed. This is
  what the rule above reads.

**Not yet seen:** a second computer receiving the change; the same text box
changed on another computer meanwhile; a document with no snapshot; and
Windows.

### What has been verified, and what has not

- **Against ProPresenter 22.0.1 on macOS, by hand:** that it opens a
  snapshot written by our Loro and shows the edit; which bookkeeping it
  checks; that an edit survives a restart and later edits in the app; that
  an edit made while it runs is lost; that the exclusive lock is refused
  while it runs and granted once it has quit; and that unmoved ranges drift.
  The steps were the ones the code takes, run from experiment scripts.
- **Against built and copied databases:** the tests in
  `packages/node/src/__tests__/database-write.test.ts` and
  `packages/core/src/lib/__tests__/database-edit.test.ts`, on databases
  built in the test, and the same write against a copy of the real
  workspace's database. The gate passes on all 474 of its presentations.
- **Against ProPresenter 22.0.1 on macOS, by this code:** three marked
  edits written through `plan_edits`/`apply_edits`'s own
  functions into the real workspace, one of them a right-to-left Hebrew
  line. ProPresenter showed each with its All Caps ranges moved, toolbar
  Search found all three, an edit made in its editor to the same box kept
  ours, both survived a restart, and a write tried while it ran was refused
  at the lock. The store was restored from its backup afterwards.
- **Structural changes, against ProPresenter 22.0.1 on macOS,** on a test
  Cloud workspace on one computer: groups renamed, new colours included, a
  macro swapped, slides moved and removed and a group dropped, and a write
  tried while ProPresenter ran refused at the lock. What was seen, and how far
  each was followed, is under *A group renamed, a macro swapped* and *Slides
  moved, copied and removed*. Whether ProPresenter uses a tie for anything is
  still unknown.
- **Not at all:** Windows; a Cloud workspace on a second computer; a ProPresenter release other
  than 22.0.1. Another `schema_version` or `user_version` is refused until
  it has been checked.
- **Not in ProPresenter yet:** adding a line. It is held by the same tests
  as every other edit, on built databases and on a copy of the real one,
  but ProPresenter has not been shown a box with a line added: that it
  shows the new line with its neighbour's look, that a capitalization range
  widened over two lines puts both in capitals, and that it keeps both
  through its own edits and a restart.
- **Not in ProPresenter yet:** a slide copied and a macro added. Held by the
  same tests, on built databases whose numbers are integers and doubles as
  ProPresenter's are. On a copy of the real workspace, every one of its 7,929
  slides was copied, a song at a time, and checked as a write checks it
  (`database-copy-survey.test.ts`); a macro was added on a test workspace,
  where a song with no macro action to copy is refused (`noTemplate`), as in
  a `.pro` file. ProPresenter has not been shown a copied cue or action yet.

### What it does not do

- Write with ProPresenter open, on any system.
- Write a Cloud document with changes Cloud has not confirmed, or one not
  downloaded.
- Anything but a presentation's text, its groups' names, colours and ties,
  the order of its slides, which slides and groups it has, the macros on
  its slides, and their look: playlists, the media bin.
- Rename a presentation, or move it to another library, in a Cloud
  workspace, whose other computers have still to be seen learning of it
  ([#177](https://github.com/eugenius1/presenter-garage/issues/177)). One
  elsewhere is under *A presentation renamed or moved*.
- Restore from a backup on request. Putting a row back is a write, and wants
  the same lock and the same person choosing it.
- Write from the web app, which cannot read a ProPresenter 22 workspace yet
  ([#54](https://github.com/eugenius1/presenter-garage/issues/54)).
