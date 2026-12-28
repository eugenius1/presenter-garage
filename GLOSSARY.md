# Glossary

The words this project uses, and what each means here. A glossary only: how
things are built is in [CONTRIBUTING.md](CONTRIBUTING.md), and why a word was
chosen over another in [docs/adr/](docs/adr/). Add a term when its meaning is
settled.

## Workspaces

**Workspace**
Everything one ProPresenter keeps: its libraries, playlists, media bin and
configuration. The tools open one workspace at a time. In ProPresenter 7 it
is a folder; in ProPresenter 22 a database. _Avoid_: library, for this.

**Folder** (a workspace's kind)
A ProPresenter 7 workspace: a folder of files, usually
`Documents/ProPresenter`, holding `Libraries/` and `Playlists/`, each
presentation a `.pro` file.

**Database** (a workspace's kind)
A ProPresenter 22 workspace: one SQLite store of Loro documents, under
`ProPresenter/Workspaces/<uuid>/`, with no files of its own. ProPresenter
must be closed while one is written. Said "ProPresenter 22 workspace" to a
person, "database" in code.

**Session** (of a workspace)
The one workspace a surface -- the MCP server, the desktop app -- has open,
and what hangs on which one it is: its kind, its Cloud status, its backup
folder, and the plans made in it. Opening another replaces it whole; a
plan made in one is never applied in another.

**Library**
ProPresenter's own: one named folder of presentations under `Libraries/`,
such as `Default`. A workspace holds several. A song is in one library, the
folder directly under its workspace's `Libraries` holding it, however deep
and whatever the folders are named, and a rule can be kept to some. A song can be moved into another library already
there (`list_libraries`); none is ever made.

**Media bin**
A workspace's media: its playlists of images, video and audio. Never called
a library.

**Operation**
One thing the tools do, such as `list_presentations` or `plan_edits`,
defined once with what it takes and what it may touch -- it reads, writes
into a folder of results, plans, or applies a plan -- and offered by every
surface as its own: an MCP tool, a command at the terminal
(`presenter-garage ls`). _Avoid_: tool, for the definition.

**Review** (of a plan)
A plan kept in a folder of its own, for a person to choose its changes on a
page, leave notes, and come back to later, rather than in a form in their
chat.

## Rules

**RULES.md**
A team's rules for its slides, in its own words and language, written for a
person or an assistant to read. No tool reads it as rules.

**rules.json**
The rules an assistant compiled from a RULES.md, which the tools run. It lives
beside the RULES.md it came from and records that file's hash, or, compiled
from what a person said with no RULES.md, where the rules.json found is, or
in the rules folder.

**Stale**
Said of a rules.json when its RULES.md has changed since it was compiled.

**Rules folder**
Where a team keeps its RULES.md and rules.json, looked in first:
`Documents/PresenterGarage` unless the person names another.

**Rule**
One entry in rules.json: an id the team chooses (ASCII, any language), a
check, the check's parameters, a tier, and optionally the libraries it is
kept to.

**Check**
One of the generic tests a rule can use, such as `line-marker` or
`slide-macros`. Checks know no team's group or macro names; those come from
the rules.

**Tier**
When a rule is dealt with. Tier 1: fixes safe to make in bulk. Tier 2: each
case reviewed by a person. Tier 3: last. A rule can also be off, kept written
down but not run.

**Finding** (also **rule break**)
One place a song breaks a rule: the rule, its tier, the slide, and the group
and line where there are ones.

**Exception**
A finding a person has said is fine, written in RULES.md with its reason.
It covers a rule for a song, a library, a value (a group name, a marker, a
macro) or any combination. An excepted finding is still listed but not
counted.

**Configured lists**
ProPresenter's own lists of groups and macros. A group in a song matches a
listed one by its exact name; a macro on a slide matches a listed one by its
uuid.

**Style** (a theme's slide style)
One of the slides a ProPresenter theme offers, by its name in the theme.
Applying it replaces a slide's elements with the style's and pours the
slide's words into the style's text boxes; nothing records afterwards which
style a slide came from.

**Look** (of a slide)
Everything about a slide's elements that applying a style sets: how many
text boxes and other elements, each one's frame, fill, shadow and text
settings, and what its text's RTF sets on the text it shows. Not its words,
uuids or names. A slide has a style's look when nothing but those differs.

**Stored group order**
The order of a song's slides as ProPresenter numbers them: its groups as
stored, each group's slides in order. Rules read slides in this order, never
an arrangement's.

**Context** (of a change)
The slides around a change a person is asked to approve, two either side
(fewer at the start or end of a song), each with its group and macros, as
they read now. Changes close together share theirs. Context is only read:
nothing in it can be ticked or written.

**Word diff** (of a changed line)
A line as it is and as it would read, each with the part that changes
marked: what goes struck through, what comes underlined, or `[-…-]` and
`{+…+}` in plain text. Words first, then the letters inside one word
swapped for one word that keeps at least half of them. It marks within
the two whole lines, never replaces them, and never folds a space away.

## Writing

**Structure** (of a song)
Everything about it that is not slide text: its groups (name, colour, the
configured group each is tied to, the slides each holds), the order of its
slides, its arrangements, and the macros on each slide. Every write reads
the whole structure back and compares it with what was promised.

**Structural change**
A change to a song's structure rather than its text, planned and approved
one tick box to a change, as a line of text is: a group renamed or
dropped, a macro on a slide swapped for a configured one or added, a slide
moved, copied or removed. Every slide and group one names is named by uuid,
so any of them can be left unticked and the rest still read back as shown;
the one exception is a group dropped, which waits on the changes that empty
it, and refuses the presentation if one of those is left out.

**Group rename**
A group given a new name. A configured group's name brings that group's
colour; a group tied to a configured group is tied to the new one, or its
tie cut for a name the configured list does not have. Its uuid stays, so
every arrangement keeps it where it was.

**Macro swap**
One macro on a slide replaced by a configured macro: the slide records the
new macro's uuid and name in place of the old one's.

**Macro added**
In a `.pro` file only. A configured macro put on a slide, as a new action after its others,
switched on: a copy of a macro action the same presentation already has,
with its own uuid and the new macro recorded in it. A presentation with no
macro on any slide has nothing to copy, and gets none added.

**Slide moved**
A slide taken out of its group and put into a group, before one of its
slides or at its end, its text and macros with it.

**Slide copied**
In a `.pro` file only. A new slide that is the same as another, as that slide will read once any
other change to it chosen with the copy is made, with uuids of its own for
everything of its own (the cue, its actions, its slide, its elements and
their builds) and the macros, media and layers it refers to kept. Put in a group as a moved slide is, or
right after the slide it copies.

**Slide removed**
A slide taken out of the presentation and out of its group.

**Group dropped**
A group taken out once it holds no slides, and out of every arrangement
that sings it.

**Tie** (to a configured group)
A song's group naming the configured group it came from
(`application_group_identifier` and `application_group_name`).

**Outcome** (of a run that writes)
What a run says it did, presentation by presentation: written, or left
alone and why (a file refusal), with where its backup went; or, before
anything is written, why the run wrote nothing at all (a run refusal).
Every surface that writes answers in these terms
(`packages/core/src/lib/outcomes.ts`), and each refusal has a sentence in
both dictionaries.

## Sync

**Base**
The workspace a merge is made into, kept wherever nothing says the other side
is better: the main workspace, which `compare --prefer` names.

**Difference**
One place two versions of a song differ: a pair of groups lined up side by
side. A version is proposed for each difference on its own, except that a
group only one version has is kept from it and left to a person to decide.

**Word change**
One place two versions' words differ once layout is set aside: where lines
and slides break, spacing, `.,;:` at the end of a word and the team's line
markers. **Small**: up to three words out and three in, a spelling or a word
swapped, read one by one. **Large**: more, or a group only one version has,
a choice for the song. **Case only**: the same words but for case. What the
words-only view of a comparison lists; a difference can hold none.

## Duplicates

**Copy** (of a song)
One of the presentations in a workspace holding the same song, under any
name. Copies are found by their words, never by name or uuid.

**Exact copy**
A copy with the same words in the same order as the others once accents,
case, punctuation, spacing, line and slide breaks and line markers are set
aside. It may still differ in those, or in group names or macros.

**Variant**
A copy whose words differ from the others' but are alike enough to be the
same song: a verse more or less, its groups in another order, a line
reworded. How alike is the share of three-word runs the two have in common.

**Marked copy**
A copy renamed with a prefix or suffix the person chose (`zz delete - `,
say) so they can find and delete it in ProPresenter, every copy of the song
but the one they keep and any a playlist plays. Presenter Garage never
deletes a presentation.

**Reference** (of a set of copies)
The copy the others are described against: the one most like the rest. It
is not a recommendation to keep it.
