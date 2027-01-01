# The MCP server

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
slide (copying a slide and adding a macro only in a ProPresenter 7 folder for now), or rename a presentation in a ProPresenter 7 folder, or move it into another of its libraries,
or every copy of a song but the one you keep, with a mark such as `zz delete - ` so you can find
and delete them together in ProPresenter, and before anything is written your app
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

A plan the assistant makes in the conversation is written only where your
client can show you a form mid-task (MCP form *elicitation*; URL elicitation
alone is not enough): it asks you, change by change, which to make. With any client, a plan made for review,
`plan_sync`'s and `plan-sync`'s included, is chosen on the review page the
assistant opens: every change starts ticked there, so untick what you do not
want, and wait until the page says your choices are saved (it saves each a
moment after you make it): *All choices saved*, in the page's language
(*Tous les choix sont enregistrés* in French), or, after you save a
read-only copy, the line naming that copy, which it shows only once every
choice has saved. Then tell the assistant you are done. The
server writes nothing before that page has loaded the review. Where your
client can show a form, it then asks you only to confirm the set left
ticked; where it cannot, that set is written as it stands. To have it never change your workspace, start it with
`--workspace-read-only`. The tools that
write a whole workspace to a folder ([below](#a-whole-workspace)) still make their new folder there,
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
`find_workspaces`, and your team's rules ([rules/](rules/README.md)).

The folder has moved twice since. **ProPresenter 20** introduced workspaces,
and one made there is a folder of the same files somewhere else: under
`Library/Application Support/RenewedVision/ProPresenter/UserWorkspaces` on
macOS and `%appdata%\RenewedVision\ProPresenter\LocalWorkspaces` on Windows.
Give the server that folder and it reads it like any other. Started with no
folder, it reads the one ProPresenter 20 or 21 says it has open, before
`Documents/ProPresenter`.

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
[propresenter-22-workspaces.md](propresenter-22-workspaces.md) and
[propresenter-22-writing.md](propresenter-22-writing.md).

Unlike the app, what it reads does not stay on the machine. The server itself
makes no network connection, but every answer it gives — slide text, notes,
file names, media-bin entries — goes into the conversation with your
assistant, and an assistant that runs on a hosted model, such as Claude, sends
the conversation to that model's provider like anything else you type.

## A whole workspace

So for a whole workspace the server writes to a folder instead of answering:
`export_workspace` writes out every song, `compare_workspaces` sets the workspace
beside another (once you approve reading that one), `find_duplicates`
lists the songs saved more than once, and `check_presentations`
given an `out` folder writes every rule break with its line. Any other
answer that grows with the workspace, such as a list of presentations, comes
100 at a time, or given `out`, is written whole to a file. Each answers with
counts and the paths it wrote, so the lyrics stay on your computer until you
ask the assistant to read one. They are the [command line](command-line.md)'s files,
written by the same code: each call makes a new folder of its own inside the
folder you give, never inside, nor holding, a workspace the call reads, and
nothing already there is touched. They write only outside every workspace,
so they stay when the workspace is never to be changed.

Answers are kept short for the assistant that reads them: what is about a
song is said under its file, a path inside the workspace is said relative to
the workspace's `root`, given once, and anything empty is left out. A list of
presentations gives their names, by folder, and their sizes and dates only
when asked for. A planned change is said in a sentence; the confirmation
form and the review page still show you every change in full. Why, and the
rules each answer is held to, are in
[ADR 0004](adr/0004-mcp-payloads.md).

## Claude Desktop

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

## Claude Code and other MCP clients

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
starts: see [packages/mcp/README.md](../packages/mcp/README.md#registered-with-a-folder-before). Add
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

The plugin also brings skills for cleaning up a workspace, which Claude uses
when a request fits them:

- **proofread-lyrics**: checks the lyrics' spelling and grammar, library by
  library. It uses a dictionary, patterns and proofreader agents, then
  reports the fixes by confidence and severity.
- **write-text-fixes**: writes agreed corrections through a review page.
  You choose each one there, Presenter Garage backs up the files and reads
  the result back, and you check it in ProPresenter.
- **find-misplaced-songs**: reports presentations in the wrong library,
  copies that have drifted apart, and empty presentations.

To run it from a checkout instead, or to build the extension yourself
(`npm run mcp:pack` writes it to `packages/mcp/dist/presenter-garage.mcpb`):

```bash
npm ci && npm run mcp:build
claude mcp add presenter-garage -- node "$PWD/packages/mcp/dist/presenter-garage-mcp.mjs"
```
