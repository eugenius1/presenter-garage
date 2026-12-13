# presenter-garage

The command line of [Presenter Garage](https://github.com/eugenius1/presenter-garage):
list, read and check ProPresenter presentations, compare two workspaces song
by song, find songs saved more than once, and plan a sync for review. It
reads, and writes only into a folder you give it; it never writes to a
workspace.

```bash
npm i -g presenter-garage    # or: npx presenter-garage <command>
pgarage --help
```

It installs the same command under two names, `presenter-garage` and
`pgarage`. Needs Node 22.13 or later.

- **Workspaces:**
  - `pgarage sources`: find the workspaces on this computer.
  - `pgarage dump <source>`: write out every song as JSON and text.
  - `pgarage compare <a> <b>`: compare two workspaces song by song, into a report to choose from.
- **Presentations:**
  - `pgarage ls <source>`: list or search presentations.
  - `pgarage show <source> <presentation>`: read a presentation, or its revisions.
- **Checks and rules:**
  - `pgarage check <source> [<path>]`: check presentation text against the team's rules.
  - `pgarage duplicates <source>`: find songs saved more than once.
  - `pgarage rules`: read the team's rules, and whether they need compiling again.
- **Editing:**
  - `pgarage plan-sync <compare> <decisions>`: plan what a comparison's decisions take, as a review for the MCP server to apply.

A source is a folder of `.pro` files, a ProPresenter 22 workspace folder, or
`active` (the workspace ProPresenter has open). `compare` calls its two
`a` and `b`, or what you label them: `office=~/Documents/ProPresenter
stage=active`. More in
[docs/command-line.md](https://github.com/eugenius1/presenter-garage/blob/main/docs/command-line.md).

## Licence

GPL-3.0-or-later.
