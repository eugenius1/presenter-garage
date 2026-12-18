# Presenter Garage

[![CI](https://github.com/eugenius1/presenter-garage/actions/workflows/ci.yml/badge.svg)](https://github.com/eugenius1/presenter-garage/actions/workflows/ci.yml)
[![Deploy](https://github.com/eugenius1/presenter-garage/actions/workflows/deploy.yml/badge.svg)](https://github.com/eugenius1/presenter-garage/actions/workflows/deploy.yml)
[![codecov](https://codecov.io/gh/eugenius1/presenter-garage/graph/badge.svg)](https://codecov.io/gh/eugenius1/presenter-garage)

Tools for ProPresenter's files: check and fix slide text, compare workspaces,
and let an AI assistant read and edit them, with your say on every change.

## MCP server

Lets an assistant such as Claude read a ProPresenter workspace from disk and
edit its slides, asking you to tick every change and backing up each file
first. What it reads goes into your conversation with the assistant.
[More](docs/mcp-server.md).

- **Claude Desktop:** download
  [`presenter-garage.mcpb`](https://github.com/eugenius1/presenter-garage/releases/latest/download/presenter-garage.mcpb)
  and open it with Claude Desktop.
- **Claude Code and any other MCP client** (Node 20 or later; 22.13 for a
  ProPresenter 22 workspace):

  ```bash
  claude mcp add presenter-garage -- npx -y presenter-garage-mcp
  ```

  Other clients: command `npx`, arguments `-y presenter-garage-mcp`. Add
  `--workspace-read-only` so the workspace is never changed.

It opens the client's folder when that is a ProPresenter workspace, else the
one ProPresenter has open; the assistant opens another once you approve.

- **Workspaces:**
  - `read_workspace`: say which workspace is open, whether it can be edited, and what to know before trusting it.
  - `find_workspaces`: find the ProPresenter workspaces on this computer.
  - `switch_workspace`: open another workspace in place of this one, once you approve.
  - `export_workspace`: write every song to a folder, as JSON and text.
  - `compare_workspaces`: compare the workspace with another, once you approve, into a side-by-side report.
- **Presentations:**
  - `list_presentations`: list presentations by name or by when they were last shown, or find a phrase in their text.
  - `list_libraries`: list the libraries, and how many presentations each holds.
  - `read_presentation`: read a presentation's slides line by line, with groups, macros, dates, notes and arrangements, or its revisions.
  - `read_configuration`: read ProPresenter's configured groups and macros, names exactly as stored.
  - `list_themes`: list the themes and the slide styles each offers.
- **Playlists and media bin:**
  - `read_playlists`: read the presentation playlists, or the media bin.
  - `check_media_bin`: find duplicates, empty playlists, hidden items and other media bin problems.
- **Checks and rules:**
  - `check_presentations`: run the team's rules, or the text checks, on a file, a folder or the whole workspace.
  - `find_duplicates`: find songs saved more than once, exact copies and variants apart.
  - `read_rules`: read the team's `RULES.md` and the `rules.json` compiled from it.
  - `save_rules`: check and save the team's rules as `rules.json`.
- **Editing:**
  - `plan_edits`: work out changes to slides, text or structure, or a theme style's look given to them, without writing anything.
  - `plan_revert`: work out the changes that put a ProPresenter 22 presentation back as it read at a revision.
  - `plan_sync`: plan what your decisions on a comparison take from the other workspace.
  - `open_review`: open a review page again, your choices and notes as you left them.
  - `read_review`: read what you chose on a review page, what was written, and your notes.
  - `apply_edits`: write the changes you confirmed, or chose on a review page, backing up every file first.
- **App:**
  - `open_app`: open the web app in your browser on the workspace open.

## Command line

```bash
npm i -g presenter-garage    # or: npx presenter-garage <command>
```

Needs Node 22.13 or later. It reads, and writes only into a folder you give
it; it never writes to a workspace. `pgarage <command> --help` says what each
takes. [More](docs/command-line.md).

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

## Web app

**<https://presenter-garage.eusebius.tech/>**. It runs entirely in your
browser: nothing is uploaded. [More](docs/web-app.md).

It reads a workspace folder in `Documents/ProPresenter`: ProPresenter 19 and
earlier, or a 20 or 21 install that kept that folder. From ProPresenter 20,
new workspaces live under `~/Library/Application Support` or `%APPDATA%`,
which Chrome won't open.

- **Presentations:** find stray spaces, empty lines and trailing punctuation in every song.
- **Fixes:** every change shown before and after with a tick box; written back in Chrome and Edge after a backup zip, or downloaded as a zip elsewhere.
- **Team rules:** load a `rules.json` to see its findings beside the text checks, and add any macro a slide lacks.
- **Media Bin:** audit a media-bin playlist, compare two, bring changes across and export the result.
- **English and French**, light or dark.

## Desktop app

In progress.

## Docs

- [The MCP server](docs/mcp-server.md), and [its package](packages/mcp/README.md)
- [The command line](docs/command-line.md)
- [The web app](docs/web-app.md)
- [Your team's rules](docs/rules/README.md)
- [ProPresenter 22 workspaces](docs/propresenter-22-workspaces.md), and [writing to them](docs/propresenter-22-writing.md)
- [ProPresenter versions checked](docs/propresenter-versions.md)
- [Why, and status](docs/about.md)
- [Contributing](CONTRIBUTING.md), and [notes for coding agents](AGENTS.md)

## Licence

GPL-3.0-or-later: see [LICENSE](LICENSE). The vendored schema in `packages/core/proto/` is
MIT-licensed by its author, under its own notice at
[`packages/core/proto/LICENSE-ProPresenter7-Proto`](packages/core/proto/LICENSE-ProPresenter7-Proto);
MIT is GPL-compatible.

Not affiliated with Renewed Vision. The proto definitions are unofficial and
unsupported; back up your ProPresenter folder before trusting any tool with it.
