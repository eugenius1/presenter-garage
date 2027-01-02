# Developing Presenter Garage

Everything a contributor needs. The [README](README.md) is for people using the
app; this is for people changing it; [AGENTS.md](AGENTS.md) holds the handful
of rules that bind coding agents specifically. [GLOSSARY.md](GLOSSARY.md) is the
glossary: what a rule, a finding, a tier or a difference means here. Add to it
when a term is settled.

## Running it

```bash
npm install
npm run dev
```

Run everything from the repository root: it is an npm workspace, and the root
scripts reach into the packages. `npm run build` produces the static site in
`apps/web/dist/`. `npm test` runs every package's suite in one pass, and
`npm run check` is the same gate CI uses: codegen, lint, the typechecks, tests,
the MCP server's bundle and extension, and the command line's bundle.

Pushing to `main` deploys to GitHub Pages. The site needs a real HTTP server
even though it is entirely static — ES modules are blocked on `file://`.

The desktop app is the same web app in Electron:

```bash
npm run desktop        # build the web app and the shell, then open it
npm run desktop:dev    # against `npm run dev`, started first in another terminal
```

`npm run smoke -w @presenter-garage/desktop` launches the build, checks the
page came up with its bridge to the main process, and quits; CI runs it on
macOS and Windows. ProPresenter 22 is found through its own registry under
the user's application data, and backups go there too, so to try the app on a
copy of a workspace rather than the one ProPresenter uses, run it with that
folder pointing somewhere holding the copy and a registry whose `root_path`
names it. On macOS that is `HOME`, the registry going under
`Library/Application Support/RenewedVision/ProPresenter/Workspaces` in it. On
Windows it is `APPDATA`, not `HOME`, the registry going under
`RenewedVision\ProPresenter\Workspaces` in it. Neither moves where Electron
keeps the app's own state, which remembers the last folder opened and reopens
it on launch, so set `PRESENTER_GARAGE_PROFILE` to an empty scratch folder
too: otherwise a run against the copy can open the real workspace a real run
left behind.

The repository's `.mcp.json` gives Claude Code the MCP server as
`presenter-garage-dev`, run from `packages/mcp/dist/` by a path relative to
the session's folder, which is where Claude Code starts it. A session
started in a worktree therefore runs that worktree's build. That is how a
branch is tried out, or checked in ProPresenter, without adding a server
for it. Build it first with `npm run mcp:build`: the server starts with the
session, and a session left without a build has no server. Claude Code
holds a server from a repository's `.mcp.json` until it is approved, and
each new worktree asks again. To approve it once for every worktree, put
`"enabledMcpjsonServers": ["presenter-garage-dev"]` in your own
`~/.claude/settings.json`. A server you added yourself under the same name
(`claude mcp add --scope local`) takes its place in that folder, so remove
it.

`npm run check` is the gate, and it is the one CI runs. Run it before every
commit — it includes the codegen step, so it also catches the case where a
clean checkout would not build.

In CI the suite also measures coverage and uploads `coverage/lcov.info` to
[Codecov](https://codecov.io/gh/eugenius1/presenter-garage), through OIDC so
there is no token to keep. `npm run coverage` gives the same report locally.
Coverage only counts what CI can run, so the tests that need a real workspace
show up as gaps there.

## How it reads the files

ProPresenter 7 stores its data as Google protocol buffers. The schema is not
published, so this uses the reverse-engineered definitions from
[greyshirtguy/ProPresenter7-Proto](https://github.com/greyshirtguy/ProPresenter7-Proto)
(MIT), vendored in `proto/`.

`npm run protos:update [ref]` re-vendors from upstream and records the exact
commit in [`packages/core/proto/PROVENANCE.json`](packages/core/proto/PROVENANCE.json), which the build
threads into the interface — the footer names the commit, so a reported
problem can be tied to an exact set of definitions. The update prints
an added/removed summary, and the resulting diff is reviewable before you
commit it.

**Why vendored rather than a git submodule.** A submodule pins a commit, which
is the part worth having, and we get that from the provenance file instead. What
a submodule also brings is a clone that needs `--recurse-submodules` and CI that
needs submodule support — forget either and you get an empty `proto/` and a
confusing build failure. And since upstream is an unofficial reverse-engineered
schema, a rewrite or takedown would break a submodule while leaving a vendored
copy untouched. That independence is worth 161 text files.

`npm run protos` collapses the 36 transitively-imported `.proto` files into a
single JSON descriptor (98 KB, 19 KB gzipped) at build time, so the app loads
the schema via `Root.fromJSON()` instead of parsing schema text at runtime.

A media-bin file is one `rv.data.PlaylistDocument` with `type = TYPE_MEDIA`,
holding a recursive `Playlist` tree.

**ProPresenter 22 keeps no such files.** A workspace is one SQLite database
of Loro CRDT snapshots, described in
[docs/propresenter-22-workspaces.md](docs/propresenter-22-workspaces.md). A
snapshot holds the same message under the same field names, reshaped in a few
regular ways, so `packages/core/src/lib/database.ts` turns one back into the
protobuf message and nothing downstream knows the difference.
`packages/node/src/database.ts` reads the database and gives each document
the path its file used to have. The MCP server and the desktop app read a
ProPresenter 22 workspace; the browser cannot.
Slide text is written back into the Loro document itself, never from the
converted message: `packages/core/src/lib/database-edit.ts` says what an
edit is in the document's own terms and checks the result, and
`packages/node/src/database-write.ts` takes the lock, backs up the rows and
replaces them. How, and why each step is there, is in
[docs/propresenter-22-writing.md](docs/propresenter-22-writing.md).

## Three things worth knowing

These each cost a debugging session to find, and each one shapes the code.

**Compare on relative paths, never absolute ones.** Every item stores both an
`absolute_string` and a `ROOT_*`-relative path. Real media bins accumulate
inconsistent absolute paths as they move — one 482-item media bin held five
different roots, spanning three Windows user accounts and a macOS `file://`
URL, while every relative path stayed consistent. Diffing on the absolute path
reports a moved media bin as "everything changed".

**Detect moves by playlist UUID, not playlist path.** An item's path is derived
from its ancestors' names, so renaming one playlist rewrites the path of
everything inside it. Comparing paths turned a single rename into 22 phantom
"moved" rows.

**Same file ≠ duplicate.** ProPresenter stores mirroring, rotation, cropping,
blur and effects *per entry*, in `Media.DrawingProperties`. Two entries can
point at one file and be genuinely different content — the same photo flipped,
or the same map recoloured via a `Color Swap` effect. Duplicate detection
compares the file path *and* a fingerprint of those modifications.

Scale behaviour and alignment are deliberately excluded from that fingerprint.
They look like modifications but are applied on import rather than chosen: in
the same media bin, 331 of 482 items carried `BEHAVIOR_FILL` and the other 144
carried nothing, tracking *when* each item was added. Including them split real
duplicates into false variants.

## Localisation

Adding a locale means one file. `packages/core/src/i18n/en.ts` is the canonical shape and
every other dictionary is typed against it, so a missing or misspelled key is a
build error rather than an English string leaking through. Tests additionally
assert that the locales share every key, that plural lists have matching
arity, that placeholders line up, and that no French string is accidentally
still the English one.

Three things the translation layer does properly rather than approximately:

- **Plurals via `Intl.PluralRules`, not `n === 1`.** French takes the singular
  for zero ("0 élément"), English the plural ("0 items").
- **What stays untranslated.** File paths, effect names (`Adjust Color`), effect
  variable names (`Brightness=0.2`) and schema enum values (`BEHAVIOR_FILL`,
  `STOP`) are ProPresenter's own vocabulary. Translating them would make them
  harder to match against what ProPresenter shows, not easier. A slide's
  look is the exception, as a restyle and the `slide-style` rule say it:
  every property it is compared on has a name a person reads, and every
  code it can hold (`CAPITALIZATION_ALL_CAPS`, a flag of `info`) is said
  in words, since a person chooses a restyle by it and ProPresenter shows
  none of those names. `packages/core/src/lib/look-fields.ts` lists them
  from the schema, and a test fails if either dictionary leaves one out.
- **Analysis is language-independent.** The duplicate fingerprint is built from
  structural descriptors, never from display strings, so what counts as a
  duplicate never shifts with the interface language. An earlier version built
  it out of English prose; a French reader would have seen a different set of
  duplicates. `ModDescriptor` exists for exactly this reason, and the diff
  returns structured `ChangeDetail` values rather than sentences for the same
  one.

## The export safety gate

protobuf.js discards fields absent from the schema. Since the schema is
reverse-engineered, a field ProPresenter writes but the protos omit would
vanish on re-encode and quietly corrupt a workspace.

So every loaded file is decoded, immediately re-encoded, and checked. The
result is one of:

| Verdict | Meaning |
| --- | --- |
| `identical` | Byte-for-byte match. Safest possible result. |
| `equivalent` | Bytes differ, decoded content does not — the original was encoded non-canonically. Nothing would be lost. |
| `lossy` | The original carries a field the schema does not declare, or decoded content differs. Something is uncovered by the schema; writing this file back could corrupt it. |

Comparing two decodes cannot see a field protobuf.js dropped from both, so
when the bytes differ the gate also walks the original's wire format beside
the schema, at every depth, and rates it `lossy` on any field number the
message does not declare (or a field protobuf.js would not read back whole).

Real files from ProPresenter 20.0.1 and 21.4.2 verify as `identical` (see
[docs/propresenter-versions.md](docs/propresenter-versions.md)): the strongest
result the gate gives, and the evidence that a write path is viable at all. Any write path must refuse to touch a file rated
`lossy`, and must check the file in front of it rather than trusting that the
corpus checked out once — `checkTypeFidelity()` takes the message type, so a
presentation goes through the same gate as a playlist.

The Media Bin's exports emit a differently named file rather than overwriting.
Presentation text is written in place — by the web app's fixer, the MCP
server's edit tools and the desktop app, all through `applyFixes()`, and into
a ProPresenter 22 workspace by the MCP server and the desktop app through
`stageDatabaseEdits()` — and so is a presentation's structure, a group
renamed or dropped, a macro swapped, added or taken off, a slide moved, copied, added
with its own words or removed, or the presentation renamed or moved to another library
(`packages/core/src/lib/structure.ts`; each kind
of edit, a line of text included, in its own module in `edit-kinds/` behind
the `EditKind` seam in `edit.ts`, which `structure-plan.ts`,
`structure-apply.ts` and, in a database, `database-edit.ts` call; see
[ADR 0002](docs/adr/0002-edit-kinds.md); a rename or a move written as a new file
at its new path before the old one goes, `relocateOne()` in
`packages/node/src/write.ts`, see [ADR 0005](docs/adr/0005-path-changes.md)),
by the MCP server through the same two, and a macro a team's rule finds a slide lacks by the web and desktop
apps too (`packages/core/src/lib/macro-fixes.ts`; in a browser, which cannot
read ProPresenter's lists, from the macros the presentation's own slides
trigger), under four
guards listed in [AGENTS.md](AGENTS.md), with where each surface keeps each
one. Read those before adding anything that writes.

A document in a database has its own gate, since there are no file bytes to
re-encode: the snapshot must import, export and import again to the same
JSON, version vector and frontiers, and our encoding of its version vector
must be byte for byte the one stored beside it. `gate()` in
`packages/node/src/database-write.ts` is that check.

## Testing against real files

Real ProPresenter files are somebody's actual workspace and are not
committed. Point the suite at one:

```bash
PP_MEDIA_FILE=/path/to/ProPresenter/Playlists/Media \
PP_LIBRARY_DIR=/path/to/ProPresenter/Libraries npm test
```

`PP_MEDIA_FILE` is the media-bin playlist the diff and audit tests work from;
`PP_LIBRARY_DIR` is the folder of `.pro` files the presentation checker works
from. They default to `~/dev/me/ProPresenter/Media` and
`~/dev/me/ProPresenter/Libraries`. `PP_CONFIGURATION_DIR` is the
`Configuration` folder holding ProPresenter's configured `Groups` and
`Macros`, and defaults to the one beside `PP_LIBRARY_DIR`. Every test that needs a real file skips
cleanly when none is present, so CI stays green without them. They work by decoding a real media bin,
mutating a clone (moving an item, renaming a playlist, mirroring an image,
disabling an effect) and asserting the diff reports exactly that change and
nothing else.

A ProPresenter 22 workspace has its own pair, for the one test that proves
its documents read the same as the files they replaced:

```bash
PP_WORKSPACE_DIR=/path/to/Workspaces/<uuid> \
PP_LEGACY_LIBRARY_DIR=/path/to/old/ProPresenter/Libraries npm test
```

`PP_WORKSPACE_DIR` is a ProPresenter 22 workspace folder, or any folder holding a copy of its
`DocumentStore/workspace-v1.sqlite3`; `PP_LEGACY_LIBRARY_DIR` is the
`Libraries` folder it was upgraded from, which the upgrade leaves in place.
The configured groups and macros are compared too, against the
`Configuration` folder beside it.
Copy the database with its `-wal` and `-shm` files while ProPresenter is
closed, or the copy can miss what was saved last.

`PP_WORKSPACE_DIR` alone also runs the write path against that workspace, in
`packages/node/src/__tests__/database-write.test.ts`: it copies the database
into a temporary folder with SQLite's own backup, makes a registry for the
copy, and edits a line in each of the first presentations there. Only the
copy is written. Even so, point it at a copy rather than the workspace
ProPresenter uses, so that the one thing that cannot go wrong is the workspace.
It also runs `packages/node/src/__tests__/database-ranges-survey.test.ts`,
which only reads: it tries five edits on every line of every box with
styling ranges, and prints on stderr how many boxes the ranges can be moved
for and why the rest are refused; and
`packages/node/src/__tests__/database-copy-survey.test.ts`, which copies
every slide and adds a macro to each presentation's last slide, in memory as
the write path would (`rehearseDatabaseEdit()`), and prints how many are
refused and why; and
`packages/node/src/__tests__/database-revert-survey.test.ts`, which puts
every presentation back as it read at each of its revisions, in memory, and
prints how many plan and read as their revision, and why the rest cannot.

The command line's own pair is in `packages/cli/src/__tests__/real.test.ts`:
`PP_LIBRARY_DIR` dumps that folder and checks every song has its files,
and `PP_WORKSPACE_DIR` with `PP_LEGACY_LIBRARY_DIR` compares the two and
expects every song nobody has edited since the upgrade to come back
identical, dated by its old file, with the database's folder left exactly
as it was.

`packages/core/scripts/make-mutated-sample.mjs` generates a plausibly-edited copy of a real
file, which is handy for exercising the diff UI without waiting for two genuine
weekly snapshots.

**The gate the write path rests on** is in
`packages/core/src/lib/__tests__/rtf-splice.test.ts`, and it is the reason any of this is
safe to ship. For every one of the 604,966 visible characters in the 15,930
text boxes of a real workspace, it deletes that character and re-reads the
document, asserting the line lost exactly that character and no other line
changed at all. It found the control-word trap above within a minute of being
written. It takes about eight seconds, which is why the comparison is plain
JavaScript and only a failure reaches `expect` — half a million assertions take
minutes where the work itself takes seconds.

`packages/core/src/lib/__tests__/fixes.test.ts` then runs the real thing: every findable
problem in every file fixed, read back, and checked both for being gone and for
having left every untouched box alone.

`packages/core/src/lib/__tests__/line-edit.test.ts` is the same gate for
writing text rather than cutting it: for every line of every box, text typed
at the start, the middle and the end, accented and astral characters, RTF's
reserved characters and a whole-line rewrite, each read back exactly with
every other line unchanged, and a line added before and after every line. Without a real workspace it runs the same contract
exhaustively — every insertion, deletion and replacement at every position —
over hand-written documents built to hit each trap above.

`packages/core/src/lib/__tests__/ranges.test.ts` holds a `.pro` file's
attribute ranges to the text: the boxes ProPresenter 20 showed capitals
drifting in, built with one All Caps range to a line, and over a real
workspace, every line of every box with ranges lengthened and given a line on
either side, each line left in capitals exactly where it was, and a new
line in capitals exactly where the character it takes its formatting from
is. `added-line-formatting.test.ts` beside it is what ProPresenter 20.0.1
and 22.0.1 were watched doing to a line added beside formatting (#84), case
by case, which `moveRanges()` follows.

## Checked against ProPresenter

The suite proves a file round-trips. It cannot prove that ProPresenter shows
what the parser reports, or accepts what the core writes. That takes opening
real files in the app. The first such check found two bugs the suite had
passed for months.

The procedure is the
[`validate-propresenter-version`](.agents/skills/validate-propresenter-version/SKILL.md)
skill. Coding agents load it when asked to validate a version, and it reads
as well for a person. Skills live in `.agents/skills`, a home not tied to one tool,
and `.claude/skills` is a symlink to it so that Claude Code finds them too.
Add new skills under `.agents/skills`.

What each version was checked for, and what turned up, is in
[docs/propresenter-versions.md](docs/propresenter-versions.md). Each run adds
its own entry there.

## A team's rules

A team writes its rules in `RULES.md`, in its own words and language, and no
tool reads that file as rules: the command line has no model, and putting a
whole workspace through one would cost and send every lyric out. An assistant
reads it instead and compiles it into `rules.json` beside it, which every
surface runs. A rule there names one of the generic checks in
`packages/core/src/lib/rules.ts` and gives it the team's own group and macro
names; nothing in the code knows any team's names. `parseRules()` refuses an
unknown key rather than ignoring it, since a misspelt parameter passed over in
silence turns a rule into a different one.

`packages/node/src/rules.ts` finds the files (the rules folder,
`~/Documents/PresenterGarage` unless the MCP server's `--rules-dir` or the
extension's "Rules folder" names another, then the folder the command or
agent runs in; never a workspace folder, which is ProPresenter's), loads
them, and writes `rules.json`, the only file it writes: beside the
`RULES.md` it came from, stamped with its hash so that a later change shows
as stale, or with no `RULES.md` anywhere, over the `rules.json` found, or
into the rules folder, made if need be. Where none are found, `read_workspace`, `read_rules` and
`check_presentations` say where they looked. It is not a ProPresenter file, so AGENTS.md's write guards are
not what protects it.

To add a check: its name in `CHECKS`, its parameters in `PARAMS` and the
`Rule` type, what it does in `CHECK_GUIDE` (the assistant compiling a
`RULES.md` reads that through `read_rules`), its finding in `FindingDetail`,
and its sentence in `describeFinding()` with both dictionaries. Findings are
structured, never sentences, for the reason in *Localisation*.

`slide-style` compares slides with a theme's style (`compareLook()` in
`packages/core/src/lib/style-look.ts`, which restyling is read back with
too). It needs the style itself, which `rulesConfiguration()` in
`packages/node/src/rules.ts` reads from the workspace by name
(`themeStyle()` in `themes.ts`) and passes in `RuleConfiguration.styles`,
and the decoded song (`RuleTarget.raw`). A style that cannot be found, or
that a name gives two of, refuses a check (`unusableStyles()`), since a
rule with nothing to compare with would read as a clean workspace; a
comparison leaves it out of a workspace lacking the style, and says so
(`unusableStyles: "note"` in `readSource()`). The
browser and the desktop app read no themes, and say which rules that leaves
out.

A rule or an exception kept to a library covers the songs `libraryOf()`
in `packages/node/src/rules.ts` places in it, and a move says the library
it leaves by the same answer (`moving()` in `renames.ts`): both ask
`libraryPlace()` in `library-place.ts`, which finds the song's ProPresenter
folder (a ProPresenter 22 workspace's root, or the outermost folder holding
the `Libraries` it is under beside `Playlists`, `Configuration` or
`Themes`, since ProPresenter never keeps a workspace inside a library) and takes the folder directly under that `Libraries`. Never tell
it from folder names: a library can be named Libraries, a library can hold
a folder named Libraries, and so can the folders above a workspace, and no
rule on names alone tells those apart (#178). A real ProPresenter folder
kept inside another's library, under a folder holding one of those, gets
the outer folder's library: a known limit, which only scopes a rule. The
playlists a rename or a move is checked against do not ask which folder is
ProPresenter's at all: every `Playlists/Library` from the song's folder up
to the folder given, and in that folder's `ProPresenter`, is read, each
looking the song up by its path from its own folder, every song matched on
its own so an entry that could name two counts for both, and any above the
folder given, or any ProPresenter folder above it, refuses the rename
(`showsToRead()` in `renames.ts`), since a playlist matches an entry by any
tail of its path, so reading more folders only ever reads more.

The sample in [`docs/rules/`](docs/rules/) is in English and uses no team's
names; a test holds its `rules.json` compiled from its `RULES.md`, so change
both together. A team's own `RULES.md` and `rules.json` stay out of the
repository.

## Things that will bite you

Each of these has already cost someone a debugging session, and several have
been shipped as bugs and fixed. They are listed so the next person does not
rediscover them.

**Never store a formatted string in state.** Store the error or the value and
format it at render. `FileSlot` once kept the formatted error message, so
switching language left the old language's text on screen with nothing to
re-render. This is the same class of mistake as building the duplicate
fingerprint out of English prose.

**Read fixture files in `beforeAll`, never in a `describe` body.** Vitest
executes a describe body during collection *even for a suite `skipIf` will
skip*, so a `readdirSync` there throws on any machine without a real workspace.
This has been fixed twice; the second time it turned CI red after a push.

**RTF spaces are not all content.** A control word is terminated by a single
space that is syntax: in `\cb2 Que ton nom`, the space after `\cb2` is a
delimiter. Matching spaces with a regular expression reports a leading space on
nearly every line in every file. `packages/core/src/lib/rtf.ts` exists solely for this, and
the text it returns is a *projection* — writing a fix means editing the
original RTF, not the extracted string. Every visible character carries the
source range it came from, so a fix is a splice rather than a rewrite, made
by `packages/core/src/lib/rtf-edit.ts`.

**And deleting text changes how the rest is read.** The same trap running
backwards, caught by the corpus test within a minute of it being written. A box
reading `\cb2\u212 ? ce nom` shows " ce nom" with a leading space — the
escape is what separates `\cb2` from the text. Remove the escape and you have
`\cb2 ce nom`, where that space is now the delimiter and the leading space is
gone. `\qc\u212 ?abc` is worse: it becomes `\qcabc`, a different control word
entirely. So where an edit leaves a control word exposed to something that
would run into it, a delimiter space goes back, and only where the word has
not already got one. That is decided in one place, `applyEdits`, as it joins
what it writes: an edit says only what to remove and what text to add. When
each edit decided for itself, two edits meeting -- a removed line's break
ending `\cf2`, then new text at the start of the next line -- each put a
space back, and the line gained a leading one.

**An escape owns its fallback character.** `\u233 ?` is seven source characters
for one "é": the `?` is there for readers without Unicode and is swallowed on
the way in. A span covering only `\u233 ` would leave a stray "?" on the slide
when the é is deleted.

**Writing new text meets the same traps from the other side.** `replaceLineText`
in `packages/core/src/lib/rtf-edit.ts` splices in only what differs, so formatting
elsewhere on the line survives, and `encodeRtfText` writes the text the way
ProPresenter does. Three things it has to get right: an escape written in
must carry exactly as many fallback characters as the `\ucN` in force there,
which the reader records on every run of text, at every break and where
each line's content ends, or the reader eats the next real character or
shows a "?"; text written straight after a control word needs a delimiter
space, or "x" after `\cb2` becomes `\cb2x`; and an insertion is a zero-width edit that
`applyEdits` must never merge into a neighbouring removal, or a line edited
next to a removed one loses its new text. Emptying the last line of a box is
refused: a last line with neither text nor formatting is no line at all to a
reader, so it would read back as a removal. Removing it instead takes the
break before it and everything on it, its paragraph's formatting included
(`lastLineEdit`): kept, that formatting would end the line above's paragraph
and restyle it, since ProPresenter restates every paragraph's settings
after its break. After a soft break (`\line`) the line is still the paragraph
above's, so its formatting stays and only the break and the text go.
Removing a box's only line, or its last line with the one
before it, is refused (`onlyLine`, `lastLines`). Text written into an empty last
line -- a theme's placeholder -- goes where that line's content ends, inside
the group it is in, not before the document's last brace: a placeholder
written `\cf2{\b }}` would otherwise lose its bold.

**Adding a line is an insertion that touches nothing.** `insertLineEdit`
puts a new line at the old one's break, as a break of the same kind and the
text, rather than copying the old line's instructions: copied, they would
restyle the line after it in a box that does not repeat them per line.
Before a line, the new one goes after that line's formatting, and needs the
delimiter the line's text did not when the line opens on an escape
(`\cb2\u201 ?ternel`), which `applyEdits` puts there. Before an *empty* last line it goes before that line's
formatting instead, since text after it leaves nothing behind the break and
the empty line vanishes -- the real-workspace test caught that on its first run.

**Text is not only `rtf_data`.** A text element's `custom_attributes` are
ranges of character offsets over the box's plain text, All Caps nearly
always, one to a line, and ProPresenter does not work them out again when it
opens a file. A writer that changes a line's length and leaves them puts the
capitals on the wrong characters, in a `.pro` file as in a database. Every
writer moves them by `rangesAfter()` in `packages/core/src/lib/ranges.ts`
and nothing else; a box whose ranges it cannot move without a guess is
refused, not written approximately.

**A line added before another is formatted differently by the two
ProPresenters.** 20.0.1 types it in the formatting of the line below it,
22 in that of the break above it (#84). So a line added before another
goes into the RTF of a ProPresenter 22 workspace at the break above
(`insertLineEdit()`, given the workspace's kind by `planLineEdits()`), and
its ranges move by the same rule (`rangesAfter()`, given the kind by its
writer). The two have to agree, or the new line comes out bold and not in
capitals, which neither ProPresenter does; `spliceBoxes()` refuses as
`stale` a line added before another that was planned for the other kind.
A line added after another goes right after that line's last character in
both, not at its break: ProPresenter often switches a line's formatting off
before the break (`one\b0 \par`), and a line written at the break came out
in capitals and nothing else.

**Loro has two kinds of number, and JavaScript one.** ProPresenter 22 keeps
a number as Loro's integer or its double as the message's field is one or
the other, a whole double included; `loro-crdt` reads both as a number and
writes every whole one as an integer, and `toJSON()`, `toContainerTreeJson()`
and Loro's exported JSON updates all give them alike. A test database built
with the JavaScript API alone has no doubles at all and hides the
difference. `packages/node/src/loro-kinds.ts` tells them apart, and writes
a double through Loro's JSON form; `database-writable.ts` builds its
fixtures the same way, a double field from the schema as a double.

**A pid means nothing on another computer, so a file lock names its machine.**
Each file a run replaces is locked in the app's own `Locks` folder under the
user's home (`packages/node/src/file-lock.ts`), and a lock whose holder is
dead is taken over. "Dead" was once `process.kill(pid, 0)` failing with
`ESRCH`. But a home can be shared with another computer, over NFS or SMB,
or with a container, and there a live holder's pid is simply absent: its
lock would be taken and two processes would replace one file at once. So a
lock also records its machine and boot, hashed (`packages/node/src/machine.ts`):
a Mac's hardware UUID and `kern.bootsessionuuid`; Linux's machine id, and
its `boot_id` with the pid namespace, since a container shares its host's
boot id; Windows's `MachineGuid` and `BootId`. A holder is judged only when
both match this process's, both read on each side. Any other lock is refused,
never taken, naming its holder and the file to delete. That covers another
computer, a container, a lock left from before a reboot, one from an older
Presenter Garage, and every lock while this process cannot read its own ids.
This is a known limit, not protection. Shared between computers, or with a
container, the lock only refuses: a lock from a crash there stays until a
person deletes it. An older Presenter Garage still judges a new lock by its
pid alone, so mixed versions sharing a folder are only as safe as before. A
container whose home is its own shares no `Locks` folder with its host at
all, and so no lock: run one Presenter Garage writer per workspace there.
CI's desktop job runs `machine.test.ts` on macOS and Windows, so a system
that stops giving either id fails a check instead of quietly losing takeovers.

**`instanceof Uint8Array` fails across realms.** The array protobuf.js hands
back is not always built from the same global as the code reading it, and
`instanceof` answers no across that boundary. The symptom is a file that
decodes cleanly and reports no text at all, which looks exactly like a
presentation with none — it went unnoticed until a component test ran the
reader under jsdom. `ArrayBuffer.isView` is the check that works.

**RTF payloads are decoded as latin-1, not UTF-8.** Every byte maps to one
character and back, so a spliced document is byte-identical wherever it was not
edited, whatever the bytes were. ProPresenter escapes everything above ASCII as
`\uNNN` anyway — 15,930 text boxes across 880 real files carry no byte above
0x7F — so nothing is misread by it.

**A zip says its names are UTF-8 with a flag, and old tools ignore it.** macOS
ships Info-ZIP 6.00 from 2009, which predates bit 11 and mangles an accented
name on extraction. Modern extractors honour it and a real workspace is full of
accented names, so the flag stays; `packages/core/src/lib/__tests__/zip.test.ts` asks
Info-ZIP only to verify the container and leaves extraction to Python.

**An ellipsis is not a full stop.** "Gloire..." and "Gloire…" mark a line
running on into the next slide, which is the opposite of the thing the
trailing-full-stop check reports -- 30 of them in a real workspace of 24,181
lines. `TRAILING_PUNCTUATION` in `packages/core/src/lib/presentation.ts` carries the
lookbehind that separates the two, and it is exported as a pattern rather than
a finished expression so the check and the fix cannot disagree about it.

**A real workspace holds files that are not presentations.** One turned up a
51 KB file named `.pro`, and macOS scatters `._Song.pro` resource forks through
any folder that has been near a USB stick. `isPresentationFile` excludes
dotfiles for both. Eight of the 879 real presentations also hold no cues at
all, so "every file has slides" is not true of real data.

**`.pro` is ChordPro's extension too.** A chord chart sitting in a library is
indistinguishable from a presentation until it is opened, and one turned up
among 2,847 real files. Reported as a decode failure it read "invalid end group
tag", which tells its owner nothing; `readProblem` in `packages/core/src/lib/presentation.ts`
separates the cases so the interface can say what the file actually is. The
text test needs both halves -- no control characters *and* valid UTF-8 -- since
`3c ff fe` has no control characters and is not text.

**An empty file decodes perfectly well.** Protobuf reads no bytes as a message
with no fields, so an empty `.pro` becomes a presentation with no slides rather
than an error. Emptiness is checked before decoding, not after it fails.

**The browser never reveals a folder's path.** `showDirectoryPicker` hands back
a handle carrying a name and nothing more, and the `webkitdirectory` fallback
gives paths relative to the chosen folder. Do not build interface text that
implies a full path is available, except where `folderAccess()` says
`native`: the desktop app's shell opens the folder itself and gives the real
path. Chromium's picker also refuses `AppData` outright, as a system folder,
which is where ProPresenter keeps its workspaces on Windows; the shell's
dialog has no such list.

**Folder permission can lapse when the last tab for the origin closes.**
Re-requesting needs a user gesture, so offer a button rather than
re-requesting on load -- `handlePermission` and `requestHandlePermission` in `apps/web/src/lib/persistence.ts`
model this.

**Only Chromium can write to a folder at all.** `folderAccess()` returns
`native` in the desktop app, `readwrite` (File System Access API), `readonly`
(`<input webkitdirectory>`, which hands over copies with no path back to the
originals) or `unavailable`. In the desktop app the page never writes: it
sends the ticked lines to the shell, which works each fix out again from the
file and writes through `packages/node/src/edits.ts` (`packages/core/src/lib/desktop.ts`
is the whole of what the page can ask for).
Every writing feature needs a non-writing fallback, or Safari and Firefox get a
dead button.

**Revoking a blob URL synchronously after `click()` races the download.** It
fails in Safari. The download helpers defer the revoke and append the anchor to
the document; copy them rather than writing a third variant.

**Empty text boxes are counted, not reported.** ProPresenter's themes leave
placeholders on slides as a matter of course — 77 across three real files --
so listing each as a problem buries the findings that matter. In a box that
has text, a blank line *between* two lines of it is a gap (`blankLine`), and
one before the first or after the last is padding (`paddingLine`), reported
apart: a trailing one nudges centred text upwards, but a team that pads on
purpose sets `ignorePadding` on its blank-line rule. Removing a box's last
line takes the break before it (`lastLineEdit`), the same break the line
above's removal would take, so of a trailing run of empty lines one pass
removes all but one, and the next pass the last.

**Specificity beats intent in CSS.** `.btn:hover:not(:disabled)` outranks
`.btn.primary`, so an unscoped hover rule replaced the accent background while
the label stayed white and the button looked empty. Scope hover rules away from
the variants they should not touch.

**Contrast is measured, not judged.** `apps/web/src/lib/__tests__/contrast.test.ts`
reads the Radix scales straight from the package and asserts the pairings the
stylesheet actually makes. White on blue step 9 measures 3.26:1 and fails AA;
that is why the accent is indigo. Add a pairing to that file rather than
eyeballing a new colour.

## Claude review on PRs

`.github/workflows/claude-review.yml` runs Claude's `/security-review`, from
the shared actions in
[eugenius1/actions](https://github.com/eugenius1/actions), on every non-draft
PR from this repo and posts findings as
inline comments. Code review is not run in CI: it is run locally before each
push (see `AGENTS.md`), and CodeRabbit reviews every PR. It runs on the owner's Claude plan through the
`CLAUDE_CODE_OAUTH_TOKEN` secret (made with `claude setup-token`; renew it when
it expires), so fork and Dependabot PRs, which can't read it, are skipped. It
reports but isn't a required check.

A PR that edits the workflow is never reviewed by it: the action exits green
in seconds, doing nothing, when the file differs from the one on `main`. Keep
such PRs free of other code.
A change to the shared actions reaches every repo's next PR as soon as it is
merged there.

## Releasing

`.github/workflows/release.yml` makes a release from `main`: a GitHub
release carrying `presenter-garage.mcpb`, and two npm packages *staged*:
`presenter-garage-mcp`, the MCP server, and `presenter-garage`, the command
line. Nothing about it is committed, so there is no version to bump first.

1. **Actions → Release → Run workflow**, on `main`, choosing patch, minor
   or major. It takes the next version from the latest release, stamps it
   into every package, runs `npm run check` at that version, then creates
   the release, with generated notes and the extension already attached.
2. **Approve the staged versions**, one per package, with `npm stage list
   presenter-garage-mcp`, `npm stage list presenter-garage` and `npm stage
   approve <stage-id>`, or **Approve** under *Staged Packages* on
   npmjs.com. Both ask for two-factor authentication; until then nothing
   reaches `npx` users. This step is manual on purpose.

Publishing a GitHub release by hand still works, for a pre-release say:
tag it `vX.Y.Z` or `vX.Y.Z-beta.1` and the same run builds that commit and
adds the extension. A pre-release, or a version with a `-` in it, is staged
under npm's `next` tag rather than `latest`.

**The tag is the only place a version lives.** Every `package.json` in the
repository says `0.0.0` and stays that way; the release run sets them all
to the tag's version in its own copy before building, and a test holds them
equal, so the server's handshake, the extension's manifest, the npm tarball
and the desktop app all carry the same number. The source at a release's
commit therefore still reads `0.0.0`; the tag, and npm's provenance, which
names the commit and the run, are what tie a published version to it. Any
build that is not a release, from a checkout or from CI, reports `0.0.0`.
CI keeps the extension from every build of `main` as a workflow artifact
for 30 days, to try a change before it is released.

Every release gets the extension, not only the ones that change the server:
the app links to `releases/latest/download/presenter-garage.mcpb`, and
"latest" is the newest release in the whole repository. A test holds the
file name equal in the pack script, the workflow and that link. One stream
of releases also suits the desktop app's updates, which look at the same
"latest" release.

npm accepts the workflow through trusted publishing (OIDC), so there is no
npm token in the repository's secrets. Each package has its own trusted
publisher on npmjs.com: user `eugenius1`, repository `presenter-garage`,
workflow `release.yml`, allowed to stage only. npm checks those names at
publish time, so renaming the workflow or the repository breaks publishing
until the publishers are recreated to match. A trusted publisher can only
be attached to a package that exists (`npm trust`: "Package must exist"),
which is why `presenter-garage-mcp` 0.1.0 was published by hand.

`presenter-garage`, the command line, is new to npm, so its first version
is published by hand too, once:

1. **Run the release** as above. The server is staged as usual; *Stage the
   command line's npm package* then fails, since npm has no trusted
   publisher for a package that does not exist yet. Approve the server's
   stage as usual.
2. **Publish the command line by hand** from that run: download its
   `release` artifact (**Actions → the run → Artifacts**), unzip it, and,
   logged in to npm as `eugenius1` (`npm login`), run
   `npm publish presenter-garage-X.Y.Z.tgz --access public`, adding
   `--tag next` when the version is a prerelease such as `0.1.0-beta.1`, as
   the workflow does: npm refuses a prerelease without a tag, and it should
   not be `latest`. npm asks for two-factor authentication. That tarball is
   the one the run built and checked, at the release's version.
3. **Add its trusted publisher**: on npmjs.com, **presenter-garage →
   Settings → Trusted publishing → GitHub Actions**, with organisation or
   user `eugenius1`, repository `presenter-garage`, workflow filename
   `release.yml` and no environment, allowed to stage only. Or, with npm
   11.15 or later: `npm trust github presenter-garage --file release.yml
   --repo eugenius1/presenter-garage --allow-stage-publish`.
4. **Close the door on tokens**: under **Settings → Publishing access**,
   choose *Require two-factor authentication and disallow tokens*, as
   `presenter-garage-mcp` has.

From the next release on, both packages are staged by the run and approved
as in step 2 above.

## Conventions

- **`npm run check` must pass.** Codegen, `oxlint`, every package's
  TypeScript projects, the full suite, the MCP bundle and extension, and the
  command line's bundle. The
  tests that matter most only run where `PP_LIBRARY_DIR` points at a real
  ProPresenter 7 `Libraries` folder, or `PP_WORKSPACE_DIR` at a ProPresenter
  22 workspace; CI skips them.
- **No licence headers in source files**: no `SPDX-License-Identifier` line
  and no `Copyright (C)` line. `LICENSE` and the `license` field in
  `package.json` cover the whole repository.
- **Comments explain why, not what.** `packages/core/src/lib/rtf.ts` and `packages/core/src/lib/decode.ts`
  are the register to aim for: each one says what went wrong without it.
- **Every user-visible string goes in both dictionaries.** `packages/core/src/i18n/en.ts` is
  canonical and `fr.ts` is typed against it; tests assert matching keys, plural
  arity, placeholders, and that no French string is accidentally the English
  one.
- **Never write over an original ProPresenter file unguarded.** Media Bin
  exports are always a differently named copy the reader moves into place
  themselves, via `exportFilename()` in `packages/core/src/lib/operations.ts`. Presentation
  text and structure are written in place only through `applyFixes()`, by
  the web app's fixer, the MCP server's edit tools and the desktop app, and
  into a ProPresenter 22 workspace only through `stageDatabaseEdits()`,
  under the four guards set out in [AGENTS.md](AGENTS.md).
- **Never commit a real ProPresenter workspace.** Real `.pro` files, media-bin
  playlists and media folders are somebody's personal data. `private/` at
  the root is gitignored for exactly this; development copies go there, in
  any shape. Anything named `__dev-*`, anywhere, is ignored too, as a
  backstop. Fixtures added anywhere else for a manual check are deleted
  before committing.
- **Source files stay under 800 lines.** Over 800, a file is split. Between
  500 and 800, it is split where it does two separate jobs; a cohesive
  module, such as a parser or one state machine, stays whole and says why
  in a `Kept whole:` comment in its first three lines, since cutting at a
  line count alone gives shallow files that call back into each other.
  Tests, fixtures, generated code, `dist/` and the two dictionaries are
  exempt. `packages/mcp/src/__tests__/file-sizes.test.ts` holds every
  tracked file to this. A split keeps every function AGENTS.md names, and
  updates the names there and here in the same change.
- **Commit messages are prose.** Explain the reasoning and what went wrong, not
  a changelog line.
- **MCP answers and the command line's JSON are lean**: grouped by file, paths relative to one `root`, nothing that holds nothing, nothing the call sent said back ([ADR 0004](docs/adr/0004-mcp-payloads.md)).

Coding agents have a few rules of their own — attribution, and what must never
be committed or overwritten. Those live in [AGENTS.md](AGENTS.md), which Claude
Code and other agents load automatically, rather than being buried in a list
they may never read.

## Layout

What other code imports or npm installs lives under `packages/`, and the
deployed site and the desktop app under `apps/`, one version between all
seven:

- **`core`** (`@presenter-garage/core`, private): reading, checking and
  editing ProPresenter files — `src/lib/`, the vendored schema in `proto/`,
  the descriptor generated from it, and the dictionaries in `src/i18n/`. No
  UI and no Node APIs; its source is typechecked without Node's types so
  neither creeps in. It is never built on its own: `web`, `ui`, `node` and `mcp`
  import its TypeScript directly (`@presenter-garage/core/lib/presentation`)
  and bundle what they use.
- **`node`** (`@presenter-garage/node`, private): the workspace on disk, for
  whatever runs under Node — `workspace.ts` to find and read files without
  leaving the configured folders, `write.ts` to back them up and replace them (or, renamed or moved, write them at
their new path, `path-change.ts` saying which, `renames.ts` what is refused, `new-file.ts` making the new file),
  `database.ts` to read a ProPresenter 22 workspace as though it were those
  files, `session.ts` to hold the one workspace a surface has open (its
  kind, Cloud status and backup folder, what a page is shown of it, and the
  plans made in it), `database-revisions.ts` to read a presentation's revisions and
  check a copy of it out at any of them (read only, with `database-history.ts`
  reading the changes and `database-peer.ts` finding this computer's
  ProPresenter peer), `playlists.ts` to read the presentation playlists, `playlist-planning.ts`,
  `playlist-write.ts` and `playlist-loro.ts` to plan and write changes to
  them (docs/adr/0006-playlist-edits.md; their kinds are core's
  `playlist-kinds/`), `propresenter-running.ts` to tell whether a
  ProPresenter runs, `rules.ts` to find, load and save a team's rules, `database-write.ts` to write slide text into one, and `planning.ts`
  and `apply.ts` (with `plans.ts` and `styling.ts`, all re-exported as
  `edits.ts`) to plan and apply an edit through them, `folder-reads.ts`,
  the calls of the desktop bridge that only read, which the desktop app and
  the MCP server's served app both answer with, and `commands/`, the
  read-only commands the command line runs and the MCP server offers as
  tools (see `cli` below). Its one dependency, `loro-crdt`, is imported from its `base64` build,
  which carries the WebAssembly inline so the server stays one file.
  Kept out of `mcp` so the desktop app and the command line share the
  one write path rather than grow a second.
- **`ui`** (`@presenter-garage/ui`, private): the React pieces more than
  one surface draws -- the translation provider (`i18n.tsx`), light and
  dark (`theme.ts`), the stylesheet, a change drawn among the slides around
  it (`slides.tsx`), and the MCP server's review page (`src/review/`).
  Never built on its own: the web app bundles what it imports, and
  `vite.page.ts` builds the review page into one HTML file for the MCP
  server's build, which carries it as a string (`src/review/built.ts`
  stands in for it). Why it is a package rather than the web app's own is
  in [docs/design/mcp-served-app.md](docs/design/mcp-served-app.md).
- **`web`** (`@presenter-garage/web`, private): the browser app — React
  and the two browser-only pieces of `lib/`, persistence and routing.
- **`mcp`** (`presenter-garage-mcp`, published to npm): the MCP server.
- **`cli`** (`presenter-garage`, published to npm): the `presenter-garage`
  command, also installed as `pgarage`, `npm run cli -- <command>` from a
  checkout. Bundled into one file as the server is, so it ships with no
  dependencies. The repository's root package is `presenter-garage-monorepo`,
  so the name is the command line's alone. Each command is an
  operation of the catalogue (`commands.ts`: `sources`, `ls`, `show`,
  `check`, `rules`, `dump`, `compare`, `duplicates` and `plan-sync`), with
  only what a terminal adds: its name, which fields its arguments fill,
  options of its own (`--legacy`, `--prefer`, `--backup-dir`) and its text.
  `cli.ts` makes every other option from the operation's input
  (`fieldsOf()` in `packages/node/src/operations/fields.ts`, a JSON field
  read from a file), checks what it was given as the MCP server does
  (`parseInput()`), and writes a growing answer whole to a file with
  `--out`, never a page of it. It only reads, writes into `out`, and makes
  review folders: no command applies a plan, and none may until it gets
  guard 3 from a person at a terminal. A workspace named on the command
  line is the person's leave to read it, so the approval the MCP server asks
  for is given; one is opened through `WorkspaceSession` and read through
  `node` as the server does, a ProPresenter 22 workspace only through
  `openDatabase()`, with the label the person gave it (`reading()` in
  `OperationContext`). The writing is all in `packages/node/src/commands/`,
  so that the MCP server's tools write the same files. `check` writes each
  rule break with two slides either side to `check.txt`. `compare` matches songs
  (`compare.ts`) by uuid, then name, then words (`wordMatches()` in
  `words.ts`, the duplicate finder's scoring, each song in one pair, the most
  alike first, marked `words` with its `similarity` for a person to
  confirm), flags a song saved more than once within one side
  (`findDuplicates()`, as `copies`), proposes a version for each place two versions differ by
  the rules, tier by tier, then the edit dates from a ProPresenter 22 workspace's history
  since the upgrade (`laterOf()`; a `.pro` file's date, which moves when a
  song is shown, never decides, and neither does opening a song, which
  `isEdit()` in `database-history.ts` leaves out), then the base workspace (a
  group only one side has is kept and left to a person, never dropped), lays
  them side by side with every differing word
  marked (`diff.ts`, through `diffTokens()` in core's `word-diff.ts`, where
  every word diff a person reads lives, the changed line of #162 included),
  compares each pair's words alone, layout aside (`word-changes.ts`, written
  to `words.json` and the report's words-only view, which it opens on), says what decided each difference (`decidedBy`) and
  which songs the workspace that is not the base has something to offer in
  (`offered()`, written to `offers.txt`), breaks each difference into items a person chooses
  one by one -- a group's name, a slide, a run of lines, a slide's macros
  (`items.ts`) -- and writes `report.html` (`report.ts`, its script in `report-client.ts`), one file with
  its data and script inline so it opens from the disk and can be passed on.
  `plan-sync` (`sync.ts`) reads the `decisions.json` the page saves, checking (`sync-input.ts`)
  every pick in it, reads both workspaces again, refuses a song whose words
  changed since (`fingerprint`, and the base's file once more as it is
  planned), and plans each item taken from the other side into the
  base through `planFiles()`, one song at a time, a slide only the other
  side has as a new slide made from the nearest of the base group's slides
  with the same macros (`addedSlide()`); where the song's changes
  together are refused, each is tried alone and those that can be made are
  added one by one while the set still plans, so one refusal or one clash
  costs only its item. The plan becomes a review folder, which only
  `apply_edits` writes from.
  The page builds its elements with `textContent`, never `innerHTML`: its
  data is lyrics. A plan made from decisions rebuilds each pair from the
  files compare.json names rather than matching again, which by words or
  with other rules could set another song against it. `duplicates`
  (`duplicates.ts`, its word reading and scoring in `words.ts`) groups one
  workspace's songs by their words, normalised further than `compare` does (accents and
  punctuation dropped, `_` read as `'`, the rules' line markers removed,
  line and slide breaks ignored), and scores how alike two are by the
  three-word runs they share, so one shared chorus line does not make two
  songs one; which playlists play each copy comes from `playlistUses()` in
  `packages/node/src/playlists.ts`, the reader `read_playlists` answers
  from, matching an entry by the tail of its path. Every file a command writes goes through `writeOut()` in
  `out-folder.ts`, into a new folder the run makes for itself inside the
  `--out` folder, never inside a workspace the run reads, nor holding one.
  Nothing there ever removes or replaces a file: every folder and file is
  made with an exclusive `mkdir` or `wx` open, so two runs at once, as the
  MCP server makes them, each get their own folder, and a run that fails
  part way leaves what it wrote for the person to delete. The writers are
  in `output.ts`, and each returns
  the counts and paths the command prints and the server answers with. When
  it comes to write a workspace, it is bound by AGENTS.md
  like every other surface: guard 2 from `packages/node`, guard 3 from a
  person at a terminal or a plan file a person reviewed.
- **`desktop`** (`@presenter-garage/desktop`, private): the web app in
  Electron. Its main process (`main.ts`, the calls it answers in
  `handlers.ts`) runs `node` unchanged, `node:sqlite` included, which is why
  it is Electron and not Tauri (#29). The page runs sandboxed, with context
  isolation and no Node; `channels.ts` lists every call it can make, and
  none of them writes bytes to a path. In a ProPresenter 22 workspace the
  page also shows a presentation's revision history
  (`apps/web/src/tools/presentations/History.tsx`) through three calls that
  only read (`history`, `revision`, `compareRevisions`): the side-by-side
  view is the comparison's own (`commands/diff.ts`, its shapes in
  `core/src/lib/song-view.ts`), and what changed in the structure is
  `structureChanges()` in `core/src/lib/structure-diff.ts`.

`core`, `node`, `ui`, `mcp`, `cli` and `desktop` may import only what their own `package.json` declares, and
`packages/mcp/src/__tests__/workspace.test.ts` fails if any reaches for
anything else. npm hoists every dependency to the root, so an undeclared
import would otherwise resolve quietly, and for `mcp` it would drag the app
into the server's bundle.

Every workspace carries the root's version, `0.0.0`, and the same test fails
if one drifts. Nobody bumps it: a release stamps its tag's version into all
of them at once (see *Releasing*).

`apps/web/src/App.tsx` is the shell — title, appearance and language
controls, the tool switcher, licence — and renders the active tool. Each tool
under `apps/web/src/tools/` owns everything specific to it, including its
own file state, and its strings live under its own key in the dictionaries.
A tool too big for one file keeps its pieces in a folder of its own name:
`tools/presentations/` holds the Presentations tool's rows, its team's
rules, its cards, and where its folder comes from (`FolderSource` in
`source.ts`): `bridgeSource()` for the desktop shell and the page the MCP
server serves, and `browserSource()`, the web app's one write path, which
`useFixRun.ts` runs. The tool asks a source what it can do (how it writes,
whether it has a shell, whether it reads a ProPresenter 22 history) rather
than which surface it is on.
Shared analysis lives in `packages/core/src/lib/`, interface pieces the
web app's tools share in `apps/web/src/components/`, and those another
surface draws too in `packages/ui/`.

`packages/mcp/` is the MCP server. It calls `core` and nothing in `core` knows
it exists. Its tools are the operations of the catalogue,
`packages/node/src/operations/catalogue.ts`: each defined once there, for
every surface, with its name, what it takes (zod), what it may touch
(`reads`, `writes` into `out` or the rules folder, `plans`, `applies`; the
last two may write into a workspace, `writesWorkspace()`),
whether it is part of editing, and the lists in its answer that grow with the
workspace. `tools.ts` makes a tool of each, with its hints, and pages a
growing list (100 at a time from `offset`, a list grouped by file paged by
the entries inside it, `grows.items`; or with `out` the whole answer
written to a file and answered with counts), how paging works said once in
the server's instructions (`PAGING`); `--workspace-read-only` offers
nothing that may write into a workspace, and everything that writes only
outside every workspace, `out` and `save_rules` included. What only the server can
do is its own: `switch_workspace` (`workspace-tools.ts`), `apply_edits`
(`edits.ts`, `review-tools.ts`) and `open_app` ask the person or show them a
page, and every operation is given what it needs to ask or show
(`OperationContext`). `server.ts` says what the model is told, and follows
the client's roots. `open_app` (`app-tool.ts`) serves the web app itself on
127.0.0.1, read-only (`app-server.ts`, built into one file through
`packages/mcp/vite.config.ts`, `app-built.ts` standing in for it): the
page reads the server's workspace through `httpBridge()` in
`packages/core/src/lib/served.ts`, the desktop bridge over HTTP, answered
with `folderReads()` from `packages/node`, and there is no route that
writes (docs/design/mcp-served-app.md says why, and what would have to
hold before one could be added). Both pages are served by `loopback.ts`,
which keeps the `Host` check, the token in the path and the headers in one
place. A plan made with `review` is a review instead (`review-tools.ts`):
kept in a folder of its own, shown to the person on a page the server
serves on 127.0.0.1 (`review-server.ts`; the page is the React view in
`packages/ui/src/review/`, built into one file and filled in by
`review-page.ts`, drawn from what `review-view.ts` builds, and written
beside the review as a read-only `review.html` too, again whenever the page
shows it, its choices are saved or it is applied), and applied from the
choices they saved there; `plan_sync` makes such a review from a
comparison's decisions. A client that declines to show a page is never
taken for the person declining it: the answer says the page was not opened,
and gives its URL. The form and the page show a change the same
way, through `packages/core`: `change-view.ts` places it among the slides
around it (`showChanges()`), `change-words.ts` says it in the person's
language -- the form in the plan's `lang` or this computer's, the page in
the browser's -- and `change-text.ts` draws it as plain text for the form,
where the page draws it in React; `wording.ts` turns a plan's edits into
what those take. Each keeps its own number of slides either side
(`FORM_CONTEXT_SLIDES`, `PAGE_CONTEXT_SLIDES`), which a plan's
`contextSlides` sets for both. What the model reads stays English. The
operations that write what they find to a folder (`export_workspace`,
`compare_workspaces`, `find_duplicates`, and `check_presentations` given
`out`), the command line's commands as much as tools, write through
`packages/node/src/commands/` and answer with counts and paths: an answer
goes to the model's provider, and a workspace's lyrics have no business
there. They write only outside every workspace, so `--workspace-read-only`
offers them too, and `compare_workspaces` reads its
second workspace only once the person approves, as `switch_workspace` asks. It serves one workspace at a time, held by its
`WorkspaceSession` (`packages/node/src/session.ts`, which the desktop app
holds one of too): it is started on no folder, and reads the first of the
client's roots that is itself a ProPresenter workspace, folder or database (never a
folder above one, which no person chose; `client-roots.ts`), read again on
`roots/list_changed`; with none, the workspace ProPresenter 22 has open,
`~/Documents/ProPresenter` or the single ProPresenter 20 or 21 workspace
(`defaultWorkspaceDir()`); or one the person approved through `switch_workspace`
(`workspace-tools.ts`), asked by elicitation and never on the model's word.
Each change opens the workspace afresh -- its name, kind and Cloud status,
the notes, and the backup folder checked against it -- a later open
overtakes an earlier one still under way, and every tool waits for a change
under way. Roots that name no workspace leave alone an open begun before
they were asked for, or while they were, and roots naming the workspace
already open do not open it again, which would turn away a page showing it.
Its presentations are walked only when a page is opened on it (`relist()`),
so a walk that cannot be made fails that page, not the open; the desktop app
walks them as it opens (`listOnOpen`). A plan is kept in the session with the workspace it was made in,
and an apply refuses it in any other, asked again after the person answers;
no open is made while an apply writes. One workspace, because a
song is checked against its own workspace's groups and macros, and a plan's
paths and backups belong to one. Its `vite.config.ts` bundles it into one self-contained file,
`dist/presenter-garage-mcp.mjs`, and that file is the whole npm package: `bin`
points at it and there are no runtime dependencies, so `npx` starts it with
nothing to install. npm packs only what is inside the package, so
`packages/mcp/LICENSE` is a committed copy of the root licence, which the same
test holds equal. It touches the disk only through `packages/node`.
In `workspace.ts` there, every path a tool is given is resolved with `realpath`
before it is compared with the configured folders, and nothing opens a file
for writing; `write.ts` is the only code that does (the new files it makes through `new-file.ts`), apart from `rules.ts`
writing a team's `rules.json` beside its `RULES.md` or in the rules folder, `commands/out-folder.ts`
writing a command's results into its `out` folder, `review.ts` keeping a
review folder's choices and runs up to date (made by `out-folder.ts`, and
the only files under `out` ever replaced, each renamed over the last), `database-write.ts` the
only code that opens a database for writing, and `apply.ts`
beside them the only caller of either, called in turn by the server and the
desktop app. Node has no
`openat`, so an open cannot be anchored to a folder; every file is checked
again once it is open, and every folder before the walk lists it, so a folder
swapped for a symlink in between is refused rather than followed out.

`packages/mcp/manifest.json` wraps the same bundle as a Claude Desktop
extension; `scripts/pack-mcpb.mjs` stamps in the version from the package's
`package.json` and packs it with the official `mcpb` CLI, which validates the
manifest, and `npm run check` runs it too. The manifest's tool list is what
Claude Desktop shows before the server starts, so a test holds it to the tools
the server registers: add a tool to both or the suite fails. It names no
workspace: a setting can only hold a guess at which one the person uses
(a `Documents/ProPresenter` default once read a ProPresenter 22 user's old
copy), and the server finds the one ProPresenter uses itself.

Routing is a flat list of slugs in `App.tsx`: the first tool owns the root path
and each other tool gets one segment. There is no registry and no extension
point, because two tools share nothing but the chrome around them — one reads
a playlist document, the other a folder of presentations.
