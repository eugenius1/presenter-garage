# presenter-garage-mcp

An [MCP](https://modelcontextprotocol.io) server that lets an AI assistant
read a ProPresenter workspace from disk, and edit its slide text. Part of
[Presenter Garage](https://github.com/eugenius1/presenter-garage).

- List and search presentations, and read their slides line by line, with
  each slide's group and the macros it triggers
- Read ProPresenter's configured groups and macros, names exactly as stored:
  a non-breaking space shows as `\u00a0`, so `Couplet 1` and `Couplet\u00a01`
  can be told apart
- See what each file records about itself: when ProPresenter last edited and
  last showed it, category, notes, CCLI details, key and arrangements
- Run the Presentations text checks on a file or a whole workspace
- Read or check the media bin
- Read the presentation playlists: each service and the songs, headers and
  media in it
- List the themes, and give a presentation's slides the look of a theme
  slide or of another presentation's slide: planned slide by slide, saying
  which it leaves alone and why, and written only as you confirm each slide
- Edit slide text line by line -- change a line, remove one, or add one
  beside another, which takes that line's formatting: you confirm every line
  in your app before anything is written, and each file is backed up outside
  your workspace first
- Write a whole workspace, a comparison with another workspace, or every rule
  break to a folder you name, answering only with counts and paths, so the
  lyrics stay on your computer

### What it reads

It works in one workspace at a time, the one open. Another becomes the one open
in two ways: you approve the switch in your app when the assistant asks for it
(`switch_workspace`), or, in a client that declares roots, the first of them that
is itself a ProPresenter workspace is opened. Outside the workspace
open it reads only:

- a second workspace, once you approve reading it in your app, for
  `compare_workspaces` to set beside the one open, which stays open
- the places ProPresenter keeps its workspaces on this computer, for
  `find_workspaces` to list them
- your team's `RULES.md` and `rules.json`, looked for in the rules folder
  (`~/Documents/PresenterGarage`, or `--rules-dir=<folder>`) and then in the
  folder the server starts in

### What it writes

Besides the slide text you confirm, it writes only:

- a backup of each file before it changes, outside your workspace
  (`--backup-dir=<folder>` chooses where)
- `rules.json` beside your team's `RULES.md`, or with none, over the
  `rules.json` found or in the rules folder (`save_rules`), once it has been
  checked
- the results of the tools that write to a folder you name, `out`:
  `export_workspace`, `compare_workspaces`, `find_duplicates`, and any tool
  whose answer can grow with the workspace, given `out` (otherwise it answers
  100 at a time). Each call makes a new folder of its own inside `out`, never
  inside, nor holding, a workspace the call reads, and never writes over a
  file.
- a review of slide edits, in a new folder inside the one a plan is given as
  `review`, for you to choose on a page

Editing slide text is offered only while the workspace open can be backed
up.

### Asking you, and never changing the workspace

Whatever needs your approval is asked through MCP elicitation. In a client
that does not support it, no slide text is changed, `switch_workspace` opens no
other workspace, and `compare_workspaces` reads no second one. The other tools
that write to a folder ask nothing, so they work as in any client.

`--workspace-read-only` never writes into a workspace: nothing that edits
slides is offered, neither planning, reviews nor applying. What writes only
outside every workspace stays: `export_workspace`, `compare_workspaces`,
`find_duplicates`, `out` on any long answer, and `save_rules` into the rules
folder, each refused inside a workspace.

## Use

```bash
claude mcp add presenter-garage -- npx -y presenter-garage-mcp
```

Any MCP client that starts a local server over stdio takes the same command:
`npx`, then `-y presenter-garage-mcp`, with no folder. It reads the client's
folder that is a ProPresenter workspace; with none, the workspace
ProPresenter 22 has open; where there is none, `~/Documents/ProPresenter`, or,
where that is missing, the one workspace ProPresenter 20 or 21 made
elsewhere. Any other is opened with `switch_workspace`, once you approve. Needs Node 20 or later, and
Node 22.13 or later to read a ProPresenter 22 workspace. When ProPresenter 22's
list of workspaces is there but cannot be read, as on an older Node, none is
opened until one is named, and the server says why. Slide text in a
ProPresenter 22 workspace is edited only while ProPresenter is closed, and in
a Cloud workspace only a presentation whose changes Cloud has all confirmed. The package is one file with no
dependencies.

### Registered with a folder before

Earlier versions took the workspace's folder after the command
(`npx -y presenter-garage-mcp ~/Documents/ProPresenter`). This one is started
on none and refuses a folder, so a registration made that way no longer
starts. Remove it and add it again without the folder:

```bash
claude mcp remove presenter-garage
claude mcp add presenter-garage -- npx -y presenter-garage-mcp
```

In another client, take the folder out of the server's arguments. To read a
workspace other than the one it finds, start the client in that workspace's
folder, so it is the client's folder, or ask the assistant to open it with
`switch_workspace`, which you approve.

For Claude Desktop there is also a one-click extension (`.mcpb`): see the
[MCP server docs](https://github.com/eugenius1/presenter-garage/blob/main/docs/mcp-server.md#claude-desktop).

## Licence

GPL-3.0-or-later.
