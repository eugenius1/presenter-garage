# ProPresenter versions checked

What each ProPresenter version was checked for, and what turned up. The
procedure is the
[`validate-propresenter-version`](../.agents/skills/validate-propresenter-version/SKILL.md)
skill. Each run adds its own entry here, under the version it checked, newest
version first.

## 22.0.1

**2026-12-18, macOS.** Presentations renamed and moved with ProPresenter's
own Rename and Move to, in a test Cloud workspace, the store compared before
and after each; then one presentation's path changed in the store alone
(#171).

- ProPresenter changes the row's `core_path` and `core_path_key`, the
  library list (`LibraryData`) and every playlist entry's path; it leaves the
  presentation's document alone, the name inside included. A playlist
  follows the song, shows its new name, and opens it, after a restart too.
  Search finds it by its new name. Written up under *A presentation's path*
  in [propresenter-22-workspaces.md](propresenter-22-workspaces.md).
- With only the row's path changed, the song is listed under its old name
  and never opens: "Presentation is being downloaded from Cloud". So a
  rename from outside must change the library list and the playlists too;
  `imprint.cloud` and the search index ProPresenter rebuilds from the rows
  at launch.

**2026-11-15, macOS.** A workspace upgraded from 20.0.1, compared before and
after; nothing opened in the app beyond the upgrade itself (#51).

- The workspace is no longer a folder of files but a SQLite database of [Loro](https://loro.dev)
  snapshots, in a new place. Written up in
  [propresenter-22-workspaces.md](propresenter-22-workspaces.md).
- All 474 presentations read the same from the new workspace as from the old
  folder: every slide, group and line. So did the media bin and the playlists.
- The MCP server read the old folder by default, which the upgrade leaves in
  place and never updates. It now reads the active workspace, and says so
  when pointed at a folder a workspace was made from.
- A presentation no longer records when it was last shown. Filtering by use
  is refused for a ProPresenter 22 workspace rather than answered wrongly.
- Read-only: the edit tools are not offered for a ProPresenter 22 workspace.
- With ProPresenter quit, the server read the live workspace and the
  database and its write-ahead log were byte for byte as before. Only the
  `-shm` index was rebuilt, as it is by whatever opens the database next.
- Not checked: the web app.

**2026-11-15, Windows.** A Cloud workspace that had been in use for a week,
with the folder it was upgraded from; files only, not opened in the app (#51).

- The same store as a local workspace on macOS, under `%APPDATA%`. The
  registry marks it Cloud; nothing about its documents differs.
- All but the 41 presentations edited since the upgrade read the same from
  the workspace as from the old folder, of 1,227. Every playlist entry
  opened the presentation it names.
- Opening the copy read-only, on a Mac, left `-shm` and `-wal` files in it:
  ProPresenter on Windows had quit leaving neither, and SQLite makes both.
  Fixed: it is opened immutable when there is no write-ahead log.
- A playlist written on Windows records its entries with backslashes. Fixed:
  a document is found by either separator.

## 21.4.2

**2026-09-11, Windows.** Export safety gate over a real workspace; not opened
in the app. The date is when the result was recorded; the run itself was
not dated.

- Every file `identical`.

## 20.0.1

**2026-12-18, macOS.** Presentations renamed and moved, with ProPresenter
closed and while it ran, test songs in a test folder; the renames written by
`applyPlan()` as `apply_edits` writes them, the moves by hand (#171).

- **A playlist finds its songs by path, and nothing else.** An entry is the
  song's absolute path. Renamed or moved with ProPresenter closed, the entry
  still shows the old name, in the old library, with no mark that anything
  is wrong, and opens onto an empty slide area. ProPresenter does not find
  the song by its uuid, its name or its new library, and never rewrites the
  entry: the playlists file came back byte for byte the same after two more
  launches. So the refusal of a rename or move a playlist plays stays until
  the entries are rewritten with it
  ([#90](https://github.com/eugenius1/presenter-garage/issues/90)).
- **A renamed song** is listed under its new name and the old one is gone,
  opens, takes an edit and keeps it through a restart, and the old file
  never comes back. ProPresenter shows the new name in the library and the
  editor; a file holding no name inside is shown by its file name. The
  `zz delete - ` copies sort together, and the library's Delete removes
  one, warning that it cannot be undone.
- **A renamed file's creation date** is the time of the rename. ProPresenter
  shows no creation date anywhere, in the library or its inspector. The only
  extended attribute the test file had, `com.apple.provenance`, is the
  system's and was on the new file too; none of 474 real songs carries one
  of ProPresenter's own.
- **Renamed while ProPresenter runs**, the library follows within seconds
  and a song open under the old name is dropped from the editor. Then
  ProPresenter saves the renamed file again itself, within a second, under
  a **new document uuid**, twice out of two: it seems to take the new file
  for a copy of a song it already knows. Nothing is lost, and the old name
  never comes back, but the song's identity changes. Moved while it runs,
  the library follows and the uuid is kept; the view left open can no
  longer be edited, and an edit from the new library is saved there. So
  quit ProPresenter before a rename: the warning shown before a `.pro`
  write asks only to close a song it has open, which is not enough here.

**2026-10-27, macOS.** `applyStyle` compared with ProPresenter's own Themes menu,
field by field, on one song (#36).

- The box holding the words keeps the slide's element uuid. `applyStyle`
  had given it a fresh one.
- A theme's alignment guides go to `template_guidelines`, not to the slide's
  own guides.
- The words carry an `original_font` range for the theme box's font.
- All three now match.

**2026-10-24, macOS.** The full procedure: the suite against an installation, then
slide numbering and text, media-bin kinds, a fixer run, three restyles, a
Media Bin export and a built playlist, each opened in the app (#23).

- Slides were numbered in storage order, not the group order ProPresenter
  shows. Fixed.
- Every media-bin action was typed as audio, while the media elements said
  video or image. Fixed: the element now decides.
- Every file `identical`.
