# 6. Change presentation playlists through the same guarded write

Date: 2026-12-19

## Context

Issue #90: make and change ProPresenter's presentation playlists through the
MCP server -- a playlist made or renamed, an entry added (a song, with an
arrangement or its own, a header, or a media bin entry copied whole),
removed, moved within or between playlists, its arrangement changed, or a
missing song's entry pointed at a song.

The playlists are one document per workspace, beside the presentations, not
one of them. In ProPresenter 7 it is `Playlists/Library`, an
`rv.data.PlaylistDocument`; in ProPresenter 22 the `PlaylistLibrary` row of
the store, a Loro document whose `playlists` is a tree: a node a folder
(`group`), a playlist or an entry (`item`), its `Kind` the oneof. Every
write so far went through edit kinds on a presentation (ADR 0002), its
footprint (ADR 0003) and `applyPlan()`; none of that names a playlist.

ProPresenter 7 keeps the playlists in memory while it runs and saves them
over the file, at the latest when it quits: a change written under a running
ProPresenter 7 is lost. ProPresenter 22 is written only with the store
locked, and so only while it is closed, as for presentations.

## Decision

- **A registry of playlist kinds beside the edit kinds**, one module a kind
  in `packages/core/src/lib/playlist-kinds/`, the registry in
  `playlist-kinds.ts`: `resolve()` makes a request a change, naming every
  playlist and entry by uuid, against the document as read and as the
  changes before it leave it; `touches()` the playlists the person sees it
  change; `owns()` the nodes it makes, takes away or changes the fields
  of; `toMessage()` the change on a `.pro` document, through
  `operations.ts` where it already had one; `expect()` the change on a
  model of the tree every read-back compares with; `toLoro()` the change in
  a ProPresenter 22 document's own terms. Planning is `planPlaylistChanges()`
  in `playlist-plan.ts`; writing, `applyPlaylistChanges()` there for a
  `.pro` document and `editPlaylists()` in `packages/node/src/playlist-loro.ts`
  for a database.
- **`plan_edits` takes `playlists`** beside `files`, one list a kind, and
  `apply_edits` writes them, in the form or from a review page: no new
  tool. A plan holds them as `Plan.playlists`, numbered after the
  presentations' changes, one tick box each, each said by
  `playlistWords()` with its playlist as it is and as it would be
  (`viewPlaylistChanges()`): the entry changed with the arrangement or song
  it plays where its name stays, and a playlist of more than 8 entries only
  around what changes, with how many are left out on each side and the entry
  one added or moved goes before, by its place as read, or the end: never a
  place counted after the plan's other changes, which is another once one of
  them is left unticked. A plan may hold both; never a playlist change
  asked for beside a presentation renamed or moved, whose own entries
  follow it in the same plan instead (`followSong`, ADR 0005).
- **Named by what the person read.** A playlist by its uuid from
  `read_playlists`, or its ` / ` path, refused where the path is two
  playlists'; an entry by its place and the name it had there, refused when
  they no longer agree; an arrangement by name, checked against the song's.
  The plan keeps uuids alone.
- **Written only through `applyPlan()`**, with the four guards:
  1. The fidelity gate on the `.pro` document as read at apply time, and
     again on what it would write; in a database, `gate()` on the row
     inside the lock, `syncedWithCloud()` for a Cloud workspace's, and the
     changes made first on a copy in memory (`rehearsePlaylists()`).
  2. The document backed up with the run's presentations, before any of
     them changes: a `.pro` folder's by `backUpReplacements()`, a
     database's row by `stageDatabaseEdits()` (snapshot, columns, and the
     converted document). The media bin's `PlaylistMedia` row a media
     entry is taken from is only read, never written, so it is not backed
     up.
  3. One tick box a change. One that needs another (an entry added to a
     playlist the plan makes, or a playlist given a name another rename
     frees: A to C, then B to A) is left out when that one is left
     unticked or is left out itself (`tickedPlaylistChanges()`), the
     outcome naming it; the changes that need nothing left out are still
     written, and only a run with none left is refused, as `needsChange`.
  4. The whole document read back (`checkPlaylistDocument()`): every
     playlist, folder and entry of the tree equal to the model as read
     with exactly the ticked changes, a new uuid only where a change made
     one; in a database also every value set (`checkValues()`) and every
     copy and media entry put in (`checkCopies()`), every container and
     number of the kind it was read as.
- **Stale by the playlists it touches, not by the whole file.** At apply
  time every change is planned again on the document as it is now, and
  refused, as `stale`, if a playlist it touches no longer reads as the
  person saw it (`stillSeen()`), or if it, or a folder above it, has since
  been linked to Planning Center or made a smart folder: a change elsewhere
  in the document since the plan is kept, not refused. In ProPresenter 7
  every change rewrites `Playlists/Library` whole, so two reviews applied
  at once by two servers, even to different playlists, could each read it,
  each pass the last check before either rename, and the later rename lose
  the first's write after it was read back; the file is replaced under a
  lock every Presenter Garage process of the same user on the machine
  shares, from that
  check through the read-back (`lockFile()` in
  `packages/node/src/file-lock.ts`), so the second finds it changed and is
  refused as `stale`, or finds it held and leaves it, as `locked`, to be
  planned again. A playlist made or
  renamed touches its folder too, whose names its own was checked against.
  Every song an entry is to play is read again too, a `.pro` file inside
  the run and a ProPresenter 22 document's row inside the store's lock
  (`songsPlayed()`, `songChange()`), and the run refused as `stale` when
  it is gone, is another presentation than the one planned (its uuid, as
  recorded at plan time: one put at its path with the same arrangements
  is not the song chosen, and a song with no uuid is refused at plan
  time, since two such could not be told apart), or no longer holds
  the arrangement planned. In a folder of `.pro` files that is done twice:
  before the backups, so a stale run fails early, and again inside the
  `Playlists/Library` lock, after the file's last check and just before
  its rename (`Replacement.check`). A rename or move of a song holds that
  same lock from its own check that no playlist plays the song until its
  path has changed (ADR 0005), so two servers, one adding an entry and one
  renaming its song, cannot both pass: whichever writes second is refused,
  the entry as `stale` or the rename as `inPlaylist`, or as `locked` while
  the other holds the lock. The library is always locked before a song. An entry plays a
  song by its path, so in a ProPresenter 22 workspace the path is read
  again inside the lock too, on the write's own connection
  (`documentIdAt()`), and the run refused as `stale` unless it still names
  the document found: a song renamed, or another put at its path, after
  the run found it and before the lock was taken. An entry pointed
  at another song is planned only while its own is missing, and the
  person chose the substitute for that: the song it names is looked for
  again as `read_playlists` looks (`restoredSince()`), on disk inside the
  run or in the store inside its lock, and the run refused as `stale` if
  it is there again.
- **ProPresenter 7 refused if it is running when the run starts**
  (`propresenterRunning()`, a look at the process list), and the person
  told, before they confirm, to quit it and keep it closed until the run
  finishes: a library file has no lock ProPresenter honours, so nothing keeps it out
  once the look is made, and no mechanism is added for that window. Its
  file's bytes are read again just before the write, as for any file.
  ProPresenter 22 only under the store's exclusive lock, never a process
  check.
- **In ProPresenter 22, nothing new from nothing.** A new playlist or entry
  is a copy of a node of its kind the document already holds, every uuid it
  owns renewed, its own fields set, through Loro's JSON form; refused, as
  `noTemplate`, where the document holds none of that kind, the person
  told to add one in ProPresenter first. A move is a tree move, a removal a
  node deleted. The expanded-folders row (`scope = 1`) is left alone.
- **An arrangement taken off as ProPresenter 22 takes it off** (#185).
  ProPresenter 22.0.1 keeps an entry's arrangement as its uuid alone, a
  bare upper-case string, its `arrangement_name` left `""`; an entry with
  none holds `arrangement: null`, both keys there. Its own "Arrangement →
  Master" writes one op: `arrangement` set to null in the same map, the key
  kept, nothing else touched. So does the plan: one value set,
  `clears` (`ValueEdit.clears`), the one null a value may set over a
  string, and read back as null with its key kept (`checkValues()`). A
  name Presenter Garage wrote beside it is set to `""`, as ProPresenter
  keeps it. The uuid the plan read is compared in any case. An arrangement
  given, by `setArrangement`, by `pointEntry` or with an entry added, is
  written as ProPresenter 22 writes one: its uuid alone, in upper case,
  `arrangement_name` left `""` (`arrangedAs()`), a name Presenter Garage
  wrote before set to `""` with it; a ProPresenter 7 library still gets
  both, as ProPresenter 7 writes them. The entry's
  arrangement is named from its song by that uuid wherever the entry
  holds no name, as `read_playlists` and every plan say it (#188).
- **A ProPresenter 22 media entry from the media bin's own node.** The
  conversion to the old message drops where a ProPresenter 22 media
  element's file is (`TypeProperties.video.source.SourceType.file.url`) and
  its `provider`, so an entry built from the converted media bin would
  point at no file. The entry is taken instead from the workspace's own
  `PlaylistMedia` document, read as it holds it: at plan time, to rehearse
  it, and again inside the store's lock, its row gated, refused as `stale`
  unless the entry is still there with the same uuid and name, and hashes
  as it did when the plan was made: the SHA-256 of the whole entry as its
  document holds it, every value and container of its kind
  (`typedSpelling()`), recorded in the change (`media.hash`). Comparing
  only what the conversion reads would let a file changed since, its url
  or `provider`, be written in without anybody being asked again. It is
  put in whole through Loro's JSON form
  (a `putNode` op), the uuids it owns given new ones as `mediaEntry()`
  gives them, and read back container by container and number by number.
  Never from a `.pro` file, nor from a media bin of another workspace.
- **A media entry owns its uuids at every depth.** A media entry's copy
  first kept the uuids of its media and of their effects, renewing only
  its own, its cue's and its actions'. ProPresenter 22 could not open the
  test workspace that entry was put into. In a real workspace each of those
  uuids is held by one entry alone (the 495 media bin entries, and the media
  of 1227 presentations' slides), even where two hold the same file. So
  every message of the entry that owns its uuid is given a new one (the
  entry, its cue, each action, the media, each effect: `entryOwners()`).
  Two that held the same uuid hold the same new one, as a media entry and
  its cue do in every media bin seen, ProPresenter 7's and 22's. The fields
  that name something else are copied as they are (`ENTRY_REFERENCES`:
  `asset_id`, `render_id` and the like, each held alike by many entries).
  An entry holding a uuid that is neither is refused (`lossy`), as is one
  naming by such a field a uuid it also owns, which the renaming would
  change, and one
  read back sharing a uuid with the media bin's entry, but those, is not
  written (`ownedInMap()`).
- **A header is a copy of one the document holds.** A header copied from
  another was given the colour the plan said, `{ alpha: 1 }`, as one plain
  value over the template's four parts, which dropped red, green and blue,
  and none of its actions, though every header of a real ProPresenter 22
  workspace holds a countdown timer's action. The conversion read that
  colour back as black, so the read-back passed, but ProPresenter 22 did
  not show the header. A header added is now planned as a copy of the
  first header the document holds (`headerLike()`, `EntryAdd.template`):
  its whole colour, never part of it, and its actions, under new uuids at
  every depth, as a media entry's; in ProPresenter 22 that very node is
  put in whole, as a media entry is, and must still hold what the plan
  read, by the hash of its whole map taken when the plan was made
  (`templateHash`), as a media entry's is. The person is told which header
  it copies, and its colour and actions by kind, before ticking it, as a
  song's entry is said by its library, name and arrangement. The template
  is never a header an earlier change of the plan changes, moves or takes
  out; one a later change takes out leaves the
  ProPresenter 22 write refused, failing closed. A new header, opaque
  black, is made only in a ProPresenter 7 library holding none, written
  through protobuf as floats; a ProPresenter 22 library holding none
  refuses a header as `noTemplate`, so no colour is ever put in there
  without a header's to copy.
- **A value keeps its kind.** A value set over another keeps the kind of
  the one it replaces (`keepsKind()`): a number the same kind of number,
  a string a string, never null but a group's colour taken away
  (`clears`); a boolean a boolean; an object every key it held, a
  template refused where the plan leaves one out. A value holding a
  whole number is written through Loro's JSON form, each number of the
  kind of the value it replaces (`kindsLike()`): the JavaScript API
  writes a whole double as an integer, which is how a group colour's 0
  and 1 channels were written. Where the document held nothing to take a
  kind from, the field's own kind is said (`ValueEdit.doubles`, a
  colour's channels), and a whole number with no kind from either is
  refused (`kindUnknown()`); a `doubles` field is written over whatever
  kinds the old value held, so a colour the old write left integers is
  mended, its shape alone compared. No edit sets a number in a map it
  also copies, since a copy reads its original before the numbers are
  set. The read-back compares each value set with the value it replaced,
  in the document as it was before the edit, not with the plan
  (`checkValues()`, `setsKeepKinds()`).
- **A song entry only for a song in the workspace's libraries**, written as
  ProPresenter writes one: its path inside the ProPresenter folder and the
  absolute path, the folder worked out from where its playlists were found;
  refused where it cannot be.

## Consequences

- A new kind of playlist change is a module, a key in the registry, its
  words in `playlist-words.ts` and `playlistChange` in both languages, and
  a list in `plan_edits`; `.agents/skills/add-edit-kind/SKILL.md` says what.
- The web and desktop apps do not offer playlist changes; their surfaces
  would each keep the four guards in their own form.
- Two accounts of one computer writing one workspace at the same moment
  are not kept apart, since each has its own lock folder. Accepted: a
  ProPresenter workspace is one person's, and a lock folder every account
  could write in would let one account delete another's lock, or plant one
  to keep every file locked.
- Every apply that replaces a file -- any `.pro` edit, not only a playlist
  change or a path change -- and every review page -- as it loads, saves a
  choice or is applied, a review of ProPresenter 22 database edits alone
  included -- now needs the lock folder: one this user owns and can write
  in, on a disk that can make hard links. Without one, a run is refused
  before anything is backed up (`checkLockFolder()`), and a review's page
  does not load, saves no choice and applies nothing (`holdFolder()` in
  `packages/node/src/review.ts`), each naming the folder and saying how to
  put it right, in the same words (`lockFolderNeeds()`): free the disk, or
  delete the folder while no other Presenter Garage is running, so it is
  made again. Never a way round the lock.
- Every Presenter Garage that can write -- each MCP server, the desktop
  app -- must be restarted on a version that takes the playlists' lock
  before playlist edits are used in a workspace: that lock binds only the
  processes that know it, so an older one's rename or move beside a
  newer one's playlist write can still leave an entry naming the old
  path. Not checked for: a check for older processes would be a warning,
  never a guard.
- Not yet watched in ProPresenter, and so guessed: a new ProPresenter 7
  playlist written with no `type`; ProPresenter 22 copies of a node of the
  same kind with fields the copy does not set removed, and a media entry
  put in from the media bin's node; uuids lower-cased in ProPresenter 22; the folder
  location from where `Playlists/Library` was found and the platform this
  runs on; ProPresenter 7 picking up the new file at launch. Each is an item
  of the `propresenter-check` issue.
