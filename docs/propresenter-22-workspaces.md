# ProPresenter 22 workspaces

ProPresenter 22 added Cloud workspaces, and with them a new on-disk format
for **every** workspace, local ones included. Renewed Vision does not document
it. This is what it was found to be, by upgrading a real workspace from 20.0.1
to 22.0.1 on macOS and comparing the disk before and after, and then checked
against a Cloud workspace on Windows
([#51](https://github.com/eugenius1/presenter-garage/issues/51)).

Workspaces themselves are older than this. ProPresenter 20 introduced them,
and from then a new workspace is made outside Documents, under
`UserWorkspaces` on macOS and `%appdata%\RenewedVision\ProPresenter\LocalWorkspaces`
on Windows ([Renewed Vision's note](https://support.renewedvision.com/hc/en-us/articles/360041815133-ProPresenter-Media-Management)).
Those are still folders of `.pro` files in the old layout, wherever they
sit. What version 22 changed is the format, and that is what this describes.

## What the upgrade does

On first launch a one-time dialog offers **Upgrade Workspace**. Choosing it:

- leaves the old folder (`~/Documents/ProPresenter` by default) untouched.
  Not one file changes. ProPresenter never reads it again, so it stays a
  readable copy of the workspace as it was that day;
- makes a new workspace at
  `~/Library/Application Support/RenewedVision/ProPresenter/Workspaces/<uuid>/`
  on macOS, `%APPDATA%\RenewedVision\ProPresenter\Workspaces\<uuid>\` on
  Windows, and copies the media into it;
- converts every document into the new format.

ProPresenter 20 and 21 record which of their workspaces is open, and the
upgrade leaves that record naming the old folder. Only the registry below
says which workspace is in use once there is one; the record is read only
where there is none (`packages/node/src/recorded-workspaces.ts`):

- **macOS**: the `userWorkspaces` preference in
  `com.renewedvision.propresenter`, a data value holding JSON:
  `[{ "isActive": true, "name": "…", "url": "file:///…/" }]`, the open one
  marked `isActive` (20.0.1). `applicationShowDirectory` beside it names the
  same folder as a `~/` path. ProPresenter 22 shares the preferences domain
  and was not seen to change either.
- **Windows**: `PathSettings.proPaths` beside the workspaces, one line,
  `Workspaces=["…"];`. Each entry is a JSON object escaped as a string
  twice over, so a quote reads `\\u0022` and a backslash in a path eight
  backslashes; decoded: `Name`, `Active`, `Path` (with a trailing `\`),
  `CloudId`, `WorkspaceSizeInBytes`, `WorkspaceType`, `LastModified` and
  `MinimumRequiredAppVersion`. ProPresenter 22 reads it as its "legacy
  Windows preferences", for the upgrade. The one copy seen was from a
  computer already on 22; one from 20 or 21 has not been seen.

`WorkspaceType` is still not known for certain. The copy seen had `1` for a
local workspace. ProPresenter 22's analytics define a `WorkspaceType` enum of
their own, `LOCAL = 0`, `CLOUD_UNDOWNLOADED = 1`, `CLOUD_DOWNLOADED = 2`,
which that `1` does not fit, so the file's is another enum; nothing read
here depends on it.

**File → Export → Legacy Workspace** writes the old layout back out, for
anyone who needs `.pro` files again.

## Layout

```
Workspaces/
├── registry-v1.sqlite3          which workspaces exist, and which is active
├── legacy-handoff-v1            uuid of the workspace made from the old folder
└── <workspace uuid>/
    ├── DocumentStore/
    │   ├── workspace-v1.sqlite3     every document in the workspace
    │   ├── workspace-id
    │   ├── workspace-storage-v1     contains "sqlite-v1"
    │   └── media-projection-cache-v1.json
    ├── MediaStore/                  RocksDB: media metadata, for thumbnails
    ├── Media/                       the media files, still plain files
    ├── Thumbnails/
    ├── Libraries/                   folders only
    ├── Playlists/                   empty
    ├── Themes/                      theme assets only
    └── imprint.cloud                Cloud workspaces only
```

There are no `.pro` files, and no `Playlists/Library`, `Playlists/Media` or
`Libraries/LibraryData`.

### The registry

```sql
CREATE TABLE workspaces (
  local_uuid TEXT PRIMARY KEY NOT NULL,
  root_path TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  cloud_uuid TEXT UNIQUE,          -- NULL for a local workspace
  schema_version TEXT NOT NULL,    -- "22.9.0" on ProPresenter 22.0.1
  availability TEXT NOT NULL       -- "local"
);
CREATE TABLE meta (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);
```

`meta` holds `active_local_uuid`, and `copied_from:<uuid>` naming the old
folder a workspace was made from. There are also
`cloud_workspace_organizations` and `trashed_workspaces`.

Both databases are in WAL mode, so there can be a `-wal` and a `-shm` file
beside each. What is left when ProPresenter quits differs: on Windows
neither file was there, while on macOS both stayed, with 5 MB of the
workspace still only in the `-wal`. So the `-wal` must be read whenever it
exists, and copied along with the database.

**Opening one read-only is not enough to leave the folder untouched.** With
no `-wal`, SQLite creates both files; open it `immutable` instead, which
creates nothing. With a `-wal` and nothing else holding the database open,
a read-only connection rebuilds the `-shm`. That one cannot be avoided short
of copying the database elsewhere first: the `-shm` is only an index into the
`-wal`, rebuilt by whichever program opens the database next, and the
database and `-wal` themselves come through byte for byte.

**The rebuild locks every other reader out**, for some milliseconds:
`SQLITE_BUSY_RECOVERY`, "database is locked". Several MCP servers starting at
once with ProPresenter closed hit it on the registry, most of them failing, and
`node:sqlite` does not wait unless told to. So the registry is read with a
busy timeout (`REGISTRY_WAIT` in `packages/node/src/registry.ts`), and one that
still cannot be read is said to be unreadable, never taken for one with no
workspaces.

### The document store

`workspace_streams` has one row per document:

| Column | Meaning |
| --- | --- |
| `document_id` | 16-byte id |
| `kind` | what the document is (below) |
| `scope` | `0` shared with the workspace, `1` this computer only |
| `location_type` | `0` one of its kind, `1` a document with a path |
| `core_path` | for `location_type = 1`: the old relative path without its extension, `<library>/<name>` |
| `availability` | `0` here, `1` listed but with no snapshot (expected for a Cloud document not yet downloaded) |
| `snapshot` | the document, as a [Loro](https://loro.dev) CRDT snapshot |
| `sha256`, `byte_count`, `version_vector`, `updated_at_ms` | bookkeeping: the snapshot's SHA-256 and length, the document's Loro version vector, and when the row was written |
| `last_shared_version_vector` | what the Cloud server is known to hold; `NULL` throughout a local workspace |
| `last_shared_version_vector_absence_reason` | why there is no `last_shared_version_vector`: `2` throughout a local workspace, `NULL` for a Cloud document that has one |
| `core_path_key` | `core_path` in lower case, for looking a path up |

In ProPresenter's order: `document_id`, `scope`, `location_type`, `kind`,
`core_path`, `availability`, `snapshot`, `version_vector`, `sha256`,
`byte_count`, `updated_at_ms`, `last_shared_version_vector`,
`last_shared_version_vector_absence_reason`, `core_path_key` (22.0.1, macOS;
the test fixtures are held to this list).

| `kind` | Replaces |
| --- | --- |
| `Presentation`, one per presentation | `Libraries/<library>/<name>.pro` |
| `Theme` | `Themes/<…>/Theme` |
| `PlaylistLibrary` | `Playlists/Library` |
| `PlaylistMedia` | `Playlists/Media`, the media bin |
| `PlaylistAudio` | `Playlists/Audio` |
| `PlaylistTemplates` | `Playlists/PlaylistTemplates` |
| `LibraryData` | `Libraries/LibraryData` |
| `Workspace`, `Stage`, `Groups`, `Macros`, `Props`, `Timers`, `Messages`, `Labels`, `ClearGroups`, `KeyMappings`, `TestPatterns`, `CommunicationDevices`, `Ccli`, `Calendar` | `Configuration/*` |

Some kinds have a second row with `scope = 1`, kept for this computer alone:
`Workspace` (its screens, looks, recording and audio and video inputs),
`Timers`, `Messages`, `TestPatterns`, `CommunicationDevices`, and for
`PlaylistLibrary`, `PlaylistMedia` and `PlaylistAudio` which playlist
folders are expanded (`node_states`). No presentation has one. None of them
holds a date, or names a presentation.

A workspace that has been searched in also has `presentation_search`, an FTS5
index of each presentation's name, text, notes and CCLI fields. ProPresenter
makes it the first time somebody searches, and brings it up to date with the
documents each time it starts.

### A Cloud workspace

Is the same store. Converting a workspace to Cloud does not move it or
change its documents. What differs:

- its row in the registry has a `cloud_uuid`, and a row in
  `cloud_workspace_organizations`. `availability` stays `local`;
- `imprint.cloud` in the workspace folder, JSON listing each presentation
  and theme by document id with its path and whether it is `uploaded`;
- on a computer that has everything synced, every row has its snapshot.
  A row with `availability = 1` and no snapshot has still not been seen.

### A presentation's path

A presentation's name and library are its path, `<library>/<name>` in
`core_path` (and in lower case in `core_path_key`), not anything inside its
document. Two other documents name it by path as well, in the old form
`Libraries/<library>/<name>.pro` (`root` 10, the show folder):

- **`LibraryData`**, the library list: one item per presentation under its
  library's `libraryItems.items`, each a `url` whose
  `RelativeFilePath.local.path` is that path;
- **`PlaylistLibrary`**: every playlist entry playing it, an `item` node
  whose `ItemType.presentation.document_path` is that path. ProPresenter 22,
  like 20, finds a playlist's songs by path, never by uuid.

What ProPresenter 22.0.1 does when it renames a presentation, or moves it to
another library, itself (its library's Rename and Move to), read from the
store before and after on a Mac in a test Cloud workspace
([#171](https://github.com/eugenius1/presenter-garage/issues/171)):

| What | Changed |
| --- | --- |
| `core_path` and `core_path_key` of the presentation's row, and its `updated_at_ms` | yes; nothing else in the row, its snapshot included |
| The presentation's document, the name it holds inside (`name`) included | no, even where that name is the old one |
| `LibraryData` | the item's path; for a move, the item taken out of the old library's `items` and put in the new one's |
| `PlaylistLibrary` | every entry's `document_path`; the entry's own `name` stays as it was, and ProPresenter shows the path's name |
| `workspace_operation_receipts` | one `patch` each for `LibraryData` and `PlaylistLibrary`; none for the presentation |
| `imprint.cloud` | the path, rewritten whole |
| `presentation_search` | its `path` and `name`, which come from the path (seen after a restart) |

Change only `core_path` and `core_path_key`, with ProPresenter closed, and
it does not follow: the library still lists the song under its old name,
and opening it, from the library or a playlist, shows "Presentation is
being downloaded from Cloud" and nothing else, at every launch. It does
rewrite `imprint.cloud` and `presentation_search` from the row at the next
launch. So a rename or move made from outside must change the row, the
library item and every playlist entry together, and can leave the
document, `imprint.cloud` and the search index to ProPresenter.

A local (not Cloud) workspace's move, seen on 22 December 2026 in 22.0.1 on
a Mac ([#186](https://github.com/eugenius1/presenter-garage/issues/186)),
is the same: the row's two path columns and `updated_at_ms`; in
`LibraryData`, the item deleted at its place in the old library's `items`
and a new map holding only `url`, its `local.path` the new one, inserted at
the end of the other library's; one `document_path` set per playlist entry;
and the two `patch` receipts. A library names itself in the list by its own
`url`, `Libraries/<library>`, with no extension.

Not yet seen: how another computer of a Cloud workspace learns of a rename
or a move, since `core_path` is a column and not part of any synced
document. Presenter Garage renames a presentation of a local workspace, or
moves it to another library, in these three places, and refuses either in
a Cloud workspace ([propresenter-22-writing.md](propresenter-22-writing.md),
*A presentation renamed or moved*).

### The helpers

Two helper processes outlive ProPresenter on both systems: *ProPresenter
Helper (Workspaces)* and its child *(Snapshots)*. They make media thumbnails.
The Workspaces helper holds `MediaStore/` open; neither holds the document
store or the registry, so they do not stand between a reader and the
documents. On macOS launchd keeps them alive, as
`com.renewedvision.propresenter.workspaces-helper`, and one that is killed
comes straight back.

## What a snapshot holds

Each snapshot starts with the bytes `loro` and the open-source
[`loro-crdt`](https://www.npmjs.com/package/loro-crdt) package reads it as it
is:

```js
const doc = new LoroDoc();
doc.import(row.snapshot);
doc.toJSON(); // { root: { … } }
```

`root` is the old protobuf message under the same field names, with these
differences everywhere:

- a `oneof` is an object under the oneof's own name:
  `Fill: { __tag: "color", color: { … } }`, and `{ __tag: null }` when unset;
- a UUID is a bare lower-case string, not `{ string }`;
- an absent message is `null`;
- a few lists are renamed with `_v2`: `group_identifiers_v2`,
  `element_build_order_v2`;
- slide text is still RTF, in `rtf_data`, as bytes.

And these in particular documents:

- **A presentation's slides.** `cues` is a map keyed by uuid, in no order.
  The order, and the groups, are in `cue_group_placements`: a tree of group
  nodes whose children are cue nodes. `cue_groups` is gone. The shape
  `toJSON()` gives it -- each node an `id` like `12@3456`, `parent`,
  `index`, `fractional_index`, `meta` and `children` -- is exactly what Loro
  gives for a `LoroTree`, which is taken to be what it is, `meta` being the
  node's own map (`LoroTreeNode.data`) and a group's name and colour in
  `meta.Kind.group`. That was inferred from the JSON, and writes made that
  way into a test Cloud workspace's documents have since shown as planned in
  ProPresenter 22.0.1.
  A group's `color` there is one plain value, not a map. A write that finds a
  document shaped otherwise is refused at plan time (*A group renamed, a macro
  swapped* in [propresenter-22-writing.md](propresenter-22-writing.md)).
- **A slide's label.** A cue's `name`, read as stored. A Windows Cloud
  workspace held 82 labels such as `"-1"`, `"-3"` and `" 5-1"` across
  1,227 presentations, and the 1,217 `.pro` files it was upgraded from held
  none like them, so ProPresenter 22 writes them itself, it seems when a
  slide is copied; the reader passes them through as it finds them.
- **Playlists.** One tree of nodes whose `meta.Kind` is `group`, `playlist`
  or `item`, with `meta.name` and `meta.uuid`; the one top node is the old
  root. Children are in display order.
- **Media.** An element no longer carries `url`; where the file is stays in
  `video.file.local_url` (or `image`, `audio`). New beside it: `asset_id`,
  `identity_schema_version` and `source`.
- **Dates.** `last_date_used`, `last_modified_date` and `application_info`
  are not in a presentation any more, and nothing else records when a song
  was last shown: see *Dates* below.
- **The configured macros.** `Macros` holds each macro inside its
  collection, under the collection's `macros`, where the old
  `Configuration/Macros` listed every macro at the top and had each
  collection name its own by uuid. Both are fields of the old message, so
  only the reading has to know. `Groups` and `Macros` write their uuids
  upper-case, where a `.pro` file and the old `Configuration` files have
  them lower-case: compare uuids without regard to case.

`packages/core/src/lib/database.ts` undoes these, so a document becomes the
message its old file decoded to.

## A presentation's history

A snapshot holds the document's whole history, not only its current state,
and the desktop app shows it: a presentation's revisions, what its slides
said at any of them, and what changed between two
([#94](https://github.com/eugenius1/presenter-garage/issues/94)). Read only,
as every read is: the snapshot is imported into a document in memory and
that copy is checked out at the revision (`checkout()`), then converted as
the current state is. `packages/node/src/database-revisions.ts` does it,
and `database-history.ts` reads the changes. Putting a presentation back as
it read at a revision is a write, made as ordinary edits: see
[propresenter-22-writing.md](propresenter-22-writing.md#a-presentation-put-back-as-it-read-at-a-revision).

`getAllChanges()` gives each Loro change with the peer that made it, a
time in seconds, its ops, and sometimes a message: ProPresenter's own
(`ProCore media identity migration`, `mark value-array v2 migration
complete`, `ImportAndAttachMedia <uuid>`, `ReplaceMediaAssetId <uuid>`,
`Core legacy workspace import name alignment`) and ours (`Presenter Garage:
slide edits`). What three workspaces on one Mac showed, all read only -- 474
presentations of a local one, 1,234 of a Cloud one in use for three weeks
and three of a Cloud test one:

- **None is shallow** (`isShallow()` is false for every one). The history
  is about a fifth of the stored bytes: 160 MB of snapshots against 124 MB
  for the same documents exported shallow at their current state. A song
  edited a great deal carries ten times its current size. Changes per
  presentation: median 5, 90th percentile 9, at most 112.
- **A change is not an edit.** The upgrade's import is several changes of
  about 1,300 ops each, all by peer `1` with no time, which Loro splits
  rather than one per song. ProPresenter commits as it saves: while a person
  edits, several changes a second (a few ops, or over a thousand when it
  rewrites a slide's elements), dozens in one sitting. Loro merges a peer's
  consecutive changes only within its merge interval, and ProPresenter's
  were never seen merged. So a *revision* is a run of changes by one peer,
  with one message or none, each within ten minutes of the one before
  (`SITTING_GAP_SECONDS`); the longest-edited song has 112 changes and 32
  revisions. A change that only records the arrangement a song was opened on
  (`isEdit()`) makes an "opened only" revision, which the app hides unless
  asked. Checking out every one of the 2,068 revisions of the Cloud workspace
  and converting it took 38 seconds; one revision, tens of milliseconds.
- **The times are each computer's clock.** No change was stamped before a
  change it depends on (none in 527 dependencies across the three), none in
  the future, and every history was a single line: no two computers' changes
  concurrent. Even so, revisions are put in Loro's causal order (Lamport,
  then peer), not by time, and each revision's version is everything up to it
  in that order, so a checkout always holds whatever each change in it was
  made on top of.
- **Nothing names another computer.** The document store's other tables
  (`workspace_metadata`, `workspace_operation_receipts`, whose rows carry a
  version vector and a time but no computer) and the registry
  (`workspaces`, `cloud_workspace_organizations`, `trashed_workspaces`) map
  no peer to a computer. This computer's peer is known: on macOS
  `CRDTPeerIdentifier` in ProPresenter's preferences
  (`com.renewedvision.propresenter`), and `peer_id` in
  `media-manager.toml` beside the workspaces where that carries one, as
  [propresenter-22-writing.md](propresenter-22-writing.md) found; on this
  Mac its `[generator]` table was empty (`database-peer.ts`). So a
  revision is the upgrade (peer `1`, no time), ProPresenter itself (a
  message), Presenter Garage (our message), this computer, or another
  computer, shown by the end of its peer id. Peer `1` was seen only importing
  and running ProPresenter's migrations (`mark value-array v2 migration
  complete`, with a time): a song made in ProPresenter 22 on this Mac began
  with this computer's own peer. ProPresenter's own operations
  (`ImportAndAttachMedia`) each use a fresh peer, as ours do.

## Dates

A `.pro` file says when it was last shown (`last_date_used`) and last
edited (`last_modified_date`). ProPresenter 22 still has both in its
schema, and its interface code still has a `lastDateUsed`, but no
presentation of three workspaces on one Mac carried either -- 474 of a
local one, 1,199 of a Cloud one used for services every week for three
weeks, and 10 of a test one
([#61](https://github.com/eugenius1/presenter-garage/issues/61)). Where else
was looked, all read only and from copies:

- **The rows kept for this computer alone** (`scope = 1`, above): settings
  and which playlist folders are expanded. No dates, no presentations.
- **`updated_at_ms`** is when this computer last wrote the row, for any
  reason. In the Cloud workspace most rows are dated the day it was
  downloaded, weeks after the last change in them; in the others, seconds
  after the last change, whatever made it. So it dates the upgrade, a
  download, or opening a song as readily as an edit, and is not when the
  song was edited.
- **Loro's change times** date edits, and are what a song's last edit is
  read from (`isEdit()`, *A presentation's history* above). Showing a song
  seems to write nothing: the Cloud workspace's three weeks of services
  left six changes that only record the arrangement a song was opened on,
  against 452 edits, and none of its songs more than one such change.
- **`workspace_operation_receipts`**: one row per write ProPresenter made
  to a document (`patch`, or `import-legacy-document-batch`), with
  `created_at_ms`. They follow the same writes as `updated_at_ms`, and not
  every song has one.
- **The other tables** (`workspace_metadata`, the cutover and quarantine
  tables, `presentation_search`), **the registry**, `imprint.cloud`,
  `media-projection-cache-v1.json` and ProPresenter's preferences:
  no dates of use. The preferences keep `recentThemes` and
  `recentTransitions`, and nothing for presentations.

Then ProPresenter 22.0.1 itself, on a Mac, with a throwaway song in a test
Cloud workspace, the store read from a copy with ProPresenter quit before
and after each step. Opening the song, opening it again after another, and
showing one of its slides live changed nothing in it: neither its
`updated_at_ms` nor its history. The only new receipts were the Workspace
document's, one per launch, and the playlist library's. Nor does its
interface show a date of use anywhere looked: the presentation list (it has
no columns), a song's menu in the library and in a playlist, the View and
Presentation menus, the search panel and the editor's Presentation tab.
Settings and the media bin were not searched. A song's first opening does
seem to write one change, setting `selected_arrangement` where none was
selected; that records a choice, not a use.

So when a presentation was last shown is not kept, on disk or, as far as
was seen, in ProPresenter
([#61](https://github.com/eugenius1/presenter-garage/issues/61#issuecomment-7674944440)).
When it was last edited is roughly known, from its history.
`groupRevisions()` puts a presentation's changes in causal order and joins
each to the revision of the change just before it only when the two came
from the same computer, carry the same message (none, for a person's edit or
opening) and so have the same author, and the later is stamped no more than
ten minutes after the earlier; otherwise the change starts a new revision.
So an edit and an opening on one computer, at most ten minutes apart with no
change between them, share a revision. A revision runs from its first
change to its last, so where the opening came after the edit the revision
ends at the opening, and the edit's own time is not shown. Any change
between them keeps them apart, whether from another computer or carrying a
message of its own, as ProPresenter's named steps and Presenter Garage's
edits do. The MCP server refuses to filter or
sort a workspace's presentations by use (`listPresentations()`), rather than
report every song as never shown.

## How it was checked

Two workspaces, each read from its new database and from the folder it was
upgraded from, and compared presentation by presentation: 474 on macOS in a
local workspace, and 1,227 on Windows in a Cloud workspace that had been in
use for a week. Every slide, its group, and every line of every text box
matched, leaving aside the 41 Windows presentations edited since the upgrade,
and so did the macros each slide triggers. So did the media bin's playlists
and items, the presentation playlists, and on Windows the configured groups
and macros, name for name and uuid for uuid. The differences that remain are ProPresenter's own:
names stored in composed rather than decomposed Unicode, media paths moved
into the workspace, and some effect defaults rewritten.

The comparison is a test, skipped without a real workspace to run it on: see
*Testing against real files* in [CONTRIBUTING.md](../CONTRIBUTING.md).

## What is not done

- **A Cloud document that is not downloaded.** Handled as the schema
  suggests, never met.
- **Writing anything but a presentation.** Slide text, a group's name,
  colour and tie to a configured group, a group dropped, a slide moved or
  removed, and which macro a slide triggers are written into a workspace
  while ProPresenter is closed, as
  [propresenter-22-writing.md](propresenter-22-writing.md) describes.
  Nothing else is: playlists, the media bin and restyling stay read-only.
- **Writing to a Cloud document Cloud has not caught up with.** A Cloud
  workspace is written to only where every change in a document has been
  confirmed by Cloud; see *A Cloud workspace* in
  [propresenter-22-writing.md](propresenter-22-writing.md).
- **The web app.** A browser picking a v22 workspace folder finds no `.pro`
  files. Only the MCP server reads one so far.
- **When a song was last shown.** Not kept: see *Dates*.
