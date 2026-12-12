# Presenter Garage

[![CI](https://github.com/eugenius1/presenter-garage/actions/workflows/ci.yml/badge.svg)](https://github.com/eugenius1/presenter-garage/actions/workflows/ci.yml)
[![Deploy](https://github.com/eugenius1/presenter-garage/actions/workflows/deploy.yml/badge.svg)](https://github.com/eugenius1/presenter-garage/actions/workflows/deploy.yml)
[![codecov](https://codecov.io/gh/eugenius1/presenter-garage/graph/badge.svg)](https://codecov.io/gh/eugenius1/presenter-garage)

A web app holding a suite of utilities for ProPresenter 7 files.

**<https://presenter-garage.eusebius.tech/>**

The app runs entirely in the browser. No server, no upload: your workspace
never leaves the machine. The [MCP server](#for-ai-assistants-mcp) is different, because it hands
what it reads to an AI assistant.

## Tools

### Presentations

Checks the text of every presentation in a workspace — a whole folder of `.pro`
files at once. It finds the things nobody spots by opening thirty songs one at
a time: a space at the start of a line that shifts it right on screen, a space
at the end that spoils centring, a doubled space, and lines that show nothing
while still taking up room.

Trailing punctuation is checked too — commas, semicolons and full stops — each
switched on separately, since whether they belong on a slide is a matter of
house style and not one decision: a workspace of 24,000 lines ends nearly a
thousand of them with a full stop and 43 with a semicolon, so a house that
strips commas may well keep the full stop that closes a verse. A line ending
in an ellipsis is left alone either way: that is a line running on into the
next slide, which is the opposite of the problem.

It can also put them right. Every fix is shown first as the line is now and
as it would read, one row per line and a tick beside each, so nothing is
changed that you have not looked at. In Chrome and Edge the corrected files go
back into the folder — but only after you have downloaded a zip of those files
exactly as they stand, which the button insists on. Everywhere else, the
corrected presentations come as a zip for you to move into place yourself, and
your workspace is not touched at all.

Behind that: each file is checked against the schema before it is written, and
read back afterwards to confirm it says what was promised. Anything that fails
either check is left exactly as it was and named in the results.

### Media Bin

Compares and audits **media-bin playlists** — the file named `Media` inside
your ProPresenter folder's `Playlists` directory. (`Media` at the top level of
that folder is the media *assets*; the playlist document is the one under
`Playlists`.) Load one file to audit it; load two to see exactly what changed
between them, bring changes from one side into the other, and export the
result as a new file.

### For AI assistants (MCP)

A [Model Context Protocol](https://modelcontextprotocol.io) server that lets an
assistant such as Claude read your workspace from disk: list and search
presentations, read their slides line by line with each slide's group and
macros, read ProPresenter's configured groups and macros, run the
Presentations checks or your team's own rules, read or audit the media bin, read the presentation
playlists, and preview giving a presentation a theme's look. Names come back
exactly as stored, with a non-breaking space shown as `\u00a0`, so a group
named `Couplet 1` with one can be told from the one without. It can also **edit slides**: ask
it to fix a typo, reword a line, or add one, rename a group (taking the configured group's colour)
or drop one left empty, swap a macro on a slide for another or add one, or move, copy or remove a
slide (copying a slide and adding a macro only in a ProPresenter 7 folder for now), and before anything is written your app
shows you every change as it is and as it would be, with a tick box for each.
Every file is backed up outside your workspace first, and the result is read
back before it is kept. Started with `--workspace-read-only` (or the
extension's *Never change my ProPresenter workspace* setting), it never
writes into the workspace and does not even offer the tools that would;
exports, comparisons and saved rules are still written, only outside it.

Ask it to open the app, and it opens Presenter Garage in your browser on the
workspace it has open, served from your own computer: the Presentations checks,
every song's slides and a ProPresenter 22 workspace's history, to look
through yourself. That page only reads. To change what you find there, turn
editing on if it is off, ask the assistant to plan the changes for review,
and choose them on the review page it opens.

Editing needs a client that can ask you a question mid-task (MCP
*elicitation*); with one that cannot, no slide is changed. The tools that
write a whole workspace to a folder (below) still make their new folder there,
never inside, nor holding, a workspace they read, and never over a file. Close a song in
ProPresenter before editing it: ProPresenter may save its own copy over the
change. Backups go to `~/Library/Application Support/Presenter
Garage/Backups` on macOS and `%APPDATA%\Presenter Garage\Backups` on
Windows, one dated folder per change; `--backup-dir=<folder>` puts them
elsewhere, and restoring is copying a file back.

It also reads what each presentation records about itself: when ProPresenter
last edited it and last showed it, its category, notes, CCLI details, key and
arrangements. So it can answer "which songs haven't we used this year?" —
though that question opens every file, so it takes about a second per 500
songs rather than being instant. It gives no creation date: presentations
don't record one, and the file system's is reset by every copy, sync or
restore.

ProPresenter's own network API can show and trigger slides, and there are MCP
servers for that, but it cannot read a presentation's file or edit its text.
This works on the files instead, through the same code as the app.

It works in one workspace at a time. The usual one is
`Documents/ProPresenter`, which holds `Libraries` and `Playlists` on both macOS
and Windows. The assistant can ask to open another with `switch_workspace`, but
only you can say yes: your app shows you the workspace open now and the one
asked for, and nothing changes unless you approve. A client that cannot ask
you, such as one without MCP elicitation, cannot switch at all. In a client
that tells its servers which folders you are working in (its *roots*), the
first of them that is itself a ProPresenter workspace (a ProPresenter 7 folder
or a ProPresenter 22 workspace) is the one read; the others are ignored, and so is
a folder that only holds one, such as `Documents`. Outside the workspace open it
reads only what a tool needs: a second workspace that `compare_workspaces` sets
beside it once you approve, the places ProPresenter keeps its workspaces for
`find_workspaces`, and your team's rules (below).

The folder has moved twice since. **ProPresenter 20** introduced workspaces,
and one made there is a folder of the same files somewhere else: under
`Library/Application Support/RenewedVision/ProPresenter/UserWorkspaces` on
macOS and `%appdata%\RenewedVision\ProPresenter\LocalWorkspaces` on Windows.
Give the server that folder and it reads it like any other.

**ProPresenter 22** changed the format as well. A workspace is now a database
under `Library/Application Support/RenewedVision/ProPresenter/Workspaces`, and
the folder it was upgraded from is left behind as it was that day. The server
reads these too, and edits slide text in one kept on this computer, as
long as **ProPresenter is closed**: it refuses to write while ProPresenter
has the workspace open, because ProPresenter would save over the change. In
a ProPresenter Cloud workspace it edits only a presentation whose changes
Cloud has all confirmed, and says before you choose that a change made to
the same text box on another computer can replace yours at the next sync.
The desktop app does the same. Started with
no folder it reads the workspace ProPresenter has open; pointed at the old
folder it reads that, and tells the assistant it is out of date and where the
current one is. In a ProPresenter 22 workspace the desktop app also shows a presentation's
revision history: when it changed and on which computer (this one or
another) or by which application (ProPresenter itself or this one), what it
said at any revision, and what changed between two, all read only. Through
the MCP server a presentation can be **put back** as it read at one of its
revisions (`read_presentation` with `revisions`, then `plan_revert`): what
differs is planned as the same edits as any other, one tick box each, and
written as a new change on top, so the history is kept. A revert that needs
something no edit can make, such as a slide or a group deleted since, is
refused, saying what. Only the words and the structure are put back, not
formatting. Details are in
[docs/propresenter-22-workspaces.md](docs/propresenter-22-workspaces.md) and
[docs/propresenter-22-writing.md](docs/propresenter-22-writing.md).

Unlike the app, what it reads does not stay on the machine. The server itself
makes no network connection, but every answer it gives — slide text, notes,
file names, media-bin entries — goes into the conversation with your
assistant, and an assistant that runs on a hosted model, such as Claude, sends
the conversation to that model's provider like anything else you type.

So for a whole workspace the server writes to a folder instead of answering:
`export_workspace` writes out every song, `compare_workspaces` sets the workspace
beside another (once you approve reading that one), `find_duplicates`
lists the songs saved more than once (below), and `check_presentations`
given an `out` folder writes every rule break with its line. Any other
answer that grows with the workspace, such as a list of presentations, comes
100 at a time, or given `out`, is written whole to a file. Each answers with
counts and the paths it wrote, so the lyrics stay on your computer until you
ask the assistant to read one. They are the command line's files (below),
written by the same code: each call makes a new folder of its own inside the
folder you give, never inside, nor holding, a workspace the call reads, and
nothing already there is touched. They write only outside every workspace,
so they stay when the workspace is never to be changed.

#### Claude Desktop

The server is packaged as a desktop extension, so Claude Desktop installs it in
one click and brings its own Node; there is nothing else to install.

1. Download
   [`presenter-garage.mcpb`](https://github.com/eugenius1/presenter-garage/releases/latest/download/presenter-garage.mcpb)
   from the latest release (the app links it too, under *For AI assistants*),
   and open it with Claude Desktop: double-click it, drag it onto the window,
   or install it from **Settings → Extensions**.
2. Click **Install**. It reads the workspace ProPresenter 22 has open, or
   else `Documents/ProPresenter`; the assistant opens another once you
   approve it.
3. Start a new chat and ask, for example, *"Which songs in my library have
   lines ending in a full stop?"* or *"Find the presentation with the lyric
   'how great thou art'."*

To keep it from ever changing your workspace, or to say where your team keeps its rules, find
Presenter Garage under **Settings → Extensions**. The extension is unsigned, so Claude Desktop says so when
installing it.

#### Claude Code and other MCP clients

Any client that starts a local server over stdio — Claude Code, VS Code,
Cursor, Cline, LM Studio — can run it with `npx` and Node 20 or later. The
package is a single file with no dependencies, so there is nothing else to
install:

```bash
claude mcp add presenter-garage -- npx -y presenter-garage-mcp
```

Other clients take the same command and arguments in their MCP settings:
command `npx`, arguments `-y presenter-garage-mcp`. No folder is passed: it
reads the folder you work in when that is a ProPresenter workspace, else the
workspace ProPresenter 22 has open, else `~/Documents/ProPresenter`, else the
one workspace ProPresenter 20 or 21 made elsewhere, and opens any other once
you approve the switch. A registration that still passes a folder no longer
starts: see [packages/mcp/README.md](packages/mcp/README.md#registered-with-a-folder-before). Add
`--workspace-read-only` to turn off everything that would write into the
workspace. Reading a ProPresenter 22 workspace needs
Node 22.13 or later.

Claude Code can also install it as a plugin from this repository's marketplace,
which starts the same `npx` server and offers a **Never change my
ProPresenter workspace** option:

```
/plugin marketplace add eugenius1/presenter-garage
/plugin install presenter-garage@presenter-garage
```

The plugin finds the workspace as above. To point it at another, start
Claude Code there, or approve the switch when the assistant asks.

To run it from a checkout instead, or to build the extension yourself
(`npm run mcp:pack` writes it to `packages/mcp/dist/presenter-garage.mcpb`):

```bash
npm ci && npm run mcp:build
claude mcp add presenter-garage -- node "$PWD/packages/mcp/dist/presenter-garage-mcp.mjs"
```

### Comparing two workspaces (command line)

`presenter-garage` reads two ProPresenter workspaces, matches their songs and
sorts each pair by how far apart the two versions are: identical, spacing or
end punctuation only, group names only, real differences, renamed, or only
on one side. For each pair it gives both dates, which side was edited
later, and, for each place the two differ, the version it would take there,
with the reason: fewer breaks of your rules (tier 1, then tier 2, then
tier 3), then the later edit in a ProPresenter 22 workspace's own history
since the upgrade, then the workspace you call the main one (`--prefer`),
which is the base everything else is merged into. A `.pro` file's date
never decides: ProPresenter 20 and 21 moved it whenever a song was shown, so
it is shown as "edited or shown" and nothing more. Spelling and grammar are
yours, or your assistant's, to judge. A group only
one version has is never proposed for dropping: it is kept, and the song is
left for you to decide. It never writes to a workspace.

```bash
npm ci && npm run protos
npm run cli -- sources
npm run cli -- compare bas=/path/to/ProPresenter/Libraries haut=active --out private/compare
```

A source is a folder of `.pro` files, a ProPresenter 22 workspace folder, or
`active` (the workspace ProPresenter has open), with a label in front. Songs
are matched by their internal ID, then by name, with `_` read as `'`, curly
apostrophes as straight ones and accents however they were composed, then
by their words, as `duplicates` reads them (below): a song saved under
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
`git diff --no-index --word-diff text/bas text/haut` works in a terminal,
and `offers.txt`, the songs the workspace you are bringing in has something
to offer in, each difference with what decided it; `--offers` prints that
list too, and `report.html` starts with its Offers filter on.
`plan-sync <compare> <decisions> --review <dir>` turns those picks into a plan
for the base workspace, writing nothing to either: every difference you took
from the other workspace becomes a change, a line replaced, removed or added,
a group renamed or dropped, a slide removed or added with the other's words
(made from a slide beside it with the same macros), a macro swapped or added. The
plan is a review folder; ask the MCP server, with the base workspace open, to
`open_review` it, tick there what to write, and `apply_edits` writes
it, under the same four guards as any edit. Your picks are a proposal, not
the approval: nothing is written until you tick it on that page. What cannot
be planned, a group only the other workspace has, a slide with no slide of the
same macros beside it to be made from, or a change the file refuses, is
listed with why in `sync.txt`. Through the MCP server,
`plan_sync` does the same in one step.
`dump <source> --out <dir>` writes every song of one workspace as JSON and text.
`ls <source>` lists its presentations, or with `--text`, the lines that hold
a phrase, and `show <source> <presentation>` prints one presentation's slides
or, with `--revisions`, a ProPresenter 22 one's history. Each command is one
of the MCP server's tools at a terminal, the same code taking the same
options, and `presenter-garage <command> --help` says what each takes. `ls`
and `check` take `--out` too: `ls` then writes its whole list there instead
of printing it, and `check` every break with the slides around it. Each run
makes a new folder of its own inside `--out`,
named for the command and the time (`compare-2026-11-26T10-12-02Z`), and
prints where; never inside, nor holding, a workspace the run reads. Nothing already in `--out` is replaced
or removed, so earlier runs, and any a failure stopped part way, stay
beside the new one until you delete them.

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

ProPresenter 22 records no edit dates from before the upgrade, so a song
nobody has edited since shows the date of the `.pro` file it was made
from, found through ProPresenter's registry or given with
`--legacy haut=/path/to/the/old/folder`, as "edited or shown"; where no
such file is found, it shows only that it was not edited since the
upgrade. Edits after the upgrade are dated from the workspace's own change
history, leaving out
what ProPresenter saves just from opening a song. Every command takes `--json`, and
lyrics reach the terminal only from `show`, the lines `ls --text` finds and,
with `--json`, the line each of `check`'s rule breaks is on.
It reads, writes into `--out`, and makes review folders; it never writes to
a workspace, and has no command that applies a plan. It needs Node 22.13 or
later.

### Your own rules

Write your team's rules for slides in a `RULES.md`, in your own words and
your own language: no repeat markers, which macros go on the first slide, a
blank group at the end, whatever your team keeps to. An assistant reads it and
compiles it into `rules.json` beside it, which the checks run; it shows you
the rules it compiled before saving them, and the tools say when `RULES.md`
has changed since. [docs/rules/](docs/rules/) has a sample to start from.

Keep the two files in `Documents/PresenterGarage`, the rules folder (the
Claude Desktop extension's "Rules folder" setting, or the MCP server's and
the command line's `--rules-dir`, names another), or in the folder you run
the assistant or the command from, never inside a ProPresenter workspace
folder. Through the MCP
server, the assistant finds them there (`read_rules`, `save_rules`,
`check_presentations`), and says where it looked when it finds none. On the
command line:

```bash
npm run cli -- rules --rules-dir path/to/rules-folder
npm run cli -- check haut=active --rules-dir path/to/rules-folder
```

`rules` lists the rules and says whether `RULES.md` has changed since they
were compiled. `check` lists every rule break, in English or French
(`--lang fr`), and with `--out` writes each with two slides either side;
`--rules file.json` tries rules before they are saved. `compare` and
`duplicates` take `--rules-dir` too. In the app, load a
`rules.json` in the Presentations tool to see its findings beside the text
checks. Rules a person has made an exception for are listed but not counted.

## Why

ProPresenter gives you no way to answer "what changed in the media bin since
last week?", or "is this file in here twice?". Nothing existing fills that gap
either — the community projects around ProPresenter are either live remote
controls (ProWebRemote, ProPresenter-API) or parsers for the pre-7 XML format
(ProPresenter-Parser). This reads the actual Pro7 files.

The name is deliberate: a garage is where the tools live, so new ones can be
added without the name fighting them.

## What your browser can do

Reading works everywhere. Writing back does not: Chrome and Edge can be given
access to a folder and save fixes into it, while Safari and Firefox can only
read copies — they offer no way back to the original files, so there the fixes
arrive as a zip instead. Both routes are offered automatically; you do not
choose between them.

Permission to read a folder can lapse when you close the last tab, unless you
allowed it on every visit. Where it has lapsed, a folder chosen on an earlier
visit is offered as a button to grant it again.

## Languages

English and French. The default comes from the device — `navigator.languages`
in preference order, ignoring region subtags, so a machine configured as
`[de, fr, en]` gets French rather than falling through to English. A switcher
top right overrides it and the choice is remembered, for the case the device
cannot express: a French operator on an English-configured booth machine.

## Status

Working: the **Presentations** checker and its fixes, and the **Media Bin**
tool — diff, audit, browse, reorganise and export — with the fidelity gate
behind everything written, English and French, and light, dark or system
appearance. Also the **MCP server**, which reads everything the app does and
edits slide text line by line under the same four write guards in
[AGENTS.md](AGENTS.md), and the **command line**, which compares two workspaces
and writes a report to review them in, and turns the choices made there into
a plan to tick and apply.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) — how the files are read, the
invariants the diff depends on, the safety gate, and the traps worth knowing
before changing anything. Coding agents should start at
[AGENTS.md](AGENTS.md).

## Licence

This program is free software: you can redistribute it and/or modify it under
the terms of the GNU General Public License as published by the Free Software
Foundation, either version 3 of the License, or (at your option) any later
version.

This program is distributed in the hope that it will be useful, but WITHOUT ANY
WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A
PARTICULAR PURPOSE. See the GNU General Public License for more details. You
should have received a copy of the licence along with this program — see
[LICENSE](LICENSE), or <https://www.gnu.org/licenses/>.

The vendored schema in `proto/` is a separate work, MIT-licensed by its author
and kept under its own notice at
[`proto/LICENSE-ProPresenter7-Proto`](proto/LICENSE-ProPresenter7-Proto). MIT is
GPL-compatible, so the combination distributes cleanly under the GPL.

---

Not affiliated with Renewed Vision. The proto definitions are unofficial and
unsupported; back up your ProPresenter folder before trusting any tool with it.
