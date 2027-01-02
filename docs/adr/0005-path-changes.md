# 5. Change a presentation's path through the same guarded write

Date: 2026-12-17

## Context

Every write so far changed a presentation's bytes and left its path alone:
`replaceOne()` in `packages/node/src/write.ts` stages the new bytes beside
the file and renames them over it. Renaming a presentation (issue #149), and
moving it to another library (#163), changes the path itself.

The path is what everything else holds on to. A plan keys each file by its
path and hash, a review folder's runs by the plan's paths, a backup is laid
out by the path within its root so a restore is a copy back, and a
ProPresenter playlist finds its songs by their paths, so a playlist entry
naming a renamed song names nothing.

And the disks ProPresenter runs on read names without regard to case, and
macOS's to how accents are composed: `Grace.pro` and `grace.pro` are one
file there, though not on every disk. An exclusive create of `grace.pro`
beside `Grace.pro` succeeds on a disk that tells them apart and makes two
songs of one name; a `rename()` over a name already taken replaces whatever
is there, a song saved under it meanwhile included.

## Decision

- **One mechanism, a kind of edit for each way a path changes.** A rename
  is an edit kind (`renamePresentation`, ADR 0002) that changes nothing in
  the file, the name it holds inside (`rv.data.Presentation.name`) included
  (footprint none, ADR 0003), as ProPresenter's own rename leaves it: a
  rename that rewrote that name, beside the playlist entries following the
  file, made ProPresenter 20 list the song twice in its library, after a
  restart too, while its own rename, the same entries changed, lists it
  once. And a function, `pathAfter()` in
  `packages/node/src/path-change.ts`, says the path a file's edits give it.
  `applyPlan()` gives that path to the write as `Replacement.to`, and
  `replaceOne()` hands such a replacement to `relocateOne()`. A move is one
  more kind and one more case of `pathAfter()`, and the same write
  (`movePresentation`, `packages/core/src/lib/edit-kinds/move-presentation.ts`):
  the file goes under the same name from `Libraries/<before>/` to
  `Libraries/<after>/` beside it, and nothing it holds changes, the name
  inside included, so its footprint is empty and the read-back holds the
  whole message as it was read (`sameOutside()`); once those checks, the
  fidelity gate and the structure have passed on the message re-encoded,
  the bytes are written as they were read (`applyPlan()`), so a file
  ProPresenter encoded in a layout of its own is kept byte for byte, and
  read back against them. `relocateOne()` already
  flushes the folder the new file is in before the old file goes, and the old
  file's folder after, so the same order holds across two folders.
- **Never zero copies, and two only after a crash, wherever folders flush.** `relocateOne()`, after the backup and
  `stillPlanned()` as any write: checks the new name free as a disk ignoring
  case and composition reads it (`nameTakenBy()`), makes the new file
  without ever replacing anything at its path (`createExclusive()`: staged
  under a hidden name and hard-linked into place, which refuses a taken
  name in one step and is never seen half-written; on a disk with no hard
  links, made in place with `O_EXCL` and taken away if it cannot be written
  whole; the staged name is short and its own, so a name as long as the
  disk takes can be staged), reads it back and compares it byte for byte
  with what was written, flushes its folder (a flush that fails is a step
  that fails, unless the disk cannot flush a folder at all), checks the
  copy kept when the rename marks a duplicate (`keptChange()`), then the
  new file again, its identity and its bytes, and last the old file
  (`stillPlanned()`), with nothing awaited between that look and the old
  file's removal; then removes it, flushing the folder again. If any step
  after the new file exists fails, the new file is removed again, but only
  while it is still the file this rename made, by its disk and inode
  (`stillMade()`, the handle that made it held open until the rename is
  settled so its inode cannot pass to another file), and still holds what
  it wrote (`removeMade()`): one another writer put at that path meanwhile,
  or wrote to in place, holds their writing, and is never deleted; it is
  left beside the old file, and the outcome names it. So is one that
  could not be checked (unreadable, say), which the outcome says to
  compare with the backup before deleting either file, never to delete
  outright. The old
  one is left as it was; if the new one, checked as this rename's, will
  not go, or a staged or
  half-written file will not go, the outcome names the file to delete, and
  both names are then left without a crash. Otherwise only a crash (or
  power lost) between the new file's link and the old one's unlink can
  leave both copies, the old name and the new, for the person to delete
  one; and where a folder was not flushed, a power cut just after can keep
  both or neither (`notFlushed`, below).
- **Everything else keeps the old path.** A plan, its review folder and the
  run records are keyed by the path the file had when planned, so a review
  applied again finds the renamed file's change already written; the backup
  is of the old file under its old path; the outcome says where the file is
  now (`renamedTo`).
- **Refused before anybody is asked** (`renaming()` and `checkRenames()` in
  `packages/node/src/renames.ts`, and the kind's own `resolve()`): a name no
  Mac or Windows would give a file (`isFileName()`), a change of case or
  composition alone (ProPresenter itself does that), a name the library
  holds however cased or composed, two renames to one name, a rename beside
  any other change to the same presentation (`writtenAlone()`), a song a
  playlist plays whose entry the plan cannot make follow it (below), naming
  the playlists (those of every folder from the
  song's up to the folder given, and of that folder's `ProPresenter`, each
  looking the song up by its path from its own folder, whether or not it
  looks like ProPresenter's, `playlistUsesByShow()`), a song whose
  playlists cannot be read (`showsToRead()`: a ProPresenter folder above it
  is outside the folder given, as when the folder given is the library
  itself, or any folder above the folder given holds a `Playlists/Library`
  or cannot be looked into for one; or a playlists folder that cannot be
  looked into, which is never taken as empty); and in a ProPresenter 22
  workspace, a rename in a Cloud one (`renameInCloud`), since how its other
  computers learn a new path has not been seen, a new name whose accents
  could be kept composed or decomposed where the old name shows neither
  (`nameForm`), and a song the library list does not hold exactly once
  (`checkLibraryForPlanning()`). In a folder of `.pro` files on a Mac, a new
  file's new name is written decomposed, however it was typed (`fileNameForm`): ProPresenter 20 names a file it renames so,
  and the entries following it are written so, and a file whose form
  differed from its entries' was seen rewritten into ProPresenter's library
  list in the file's form at its next launch.
- **A move is refused alike, and for its library** (`moving()` and
  `checkRenames()` in `renames.ts`, and the kind's `resolve()`): only into a
  library already beside the one it is in, a folder of the same `Libraries`
  folder inside the roots, named as `list_libraries` lists them (asked for in
  another case, the one folder a disk ignoring case reads it as is taken, as
  it is spelled; a library is never made, so the person makes one in
  ProPresenter first); never into the library it is in, however cased; never
  a file not straight inside a library folder; never beside any other change
  to the same presentation, a rename included, nor twice; never to a name
  the library it would go to holds however cased or composed, nor two to one
  name, checked when planned and again by the writer (`nameTakenBy()`); never
  a song a playlist plays whose entry cannot follow it, nor one whose
  playlists cannot be read, as for a rename, since a playlist finds it by
  its path, the library included; and never in a ProPresenter 22 Cloud
  workspace (`moveInCloud`). In a ProPresenter 22 workspace, whose libraries
  are no folders, the libraries beside its own are those its library list
  holds (`librariesForPlanning()`), one with nothing in it included. The team's rules' exceptions name
  a song by its name and, maybe, its library, so beside each move the person
  is told of those naming it in the library it leaves, which stop matching,
  and in the one it goes to, which start; one naming no library follows it.
- **A song's playlist entries follow it** ([#176](https://github.com/eugenius1/presenter-garage/issues/176),
  [#177](https://github.com/eugenius1/presenter-garage/issues/177)), as they
  do when ProPresenter renames or moves it itself. Where the playlists of
  the song's own ProPresenter folder, or its workspace, play it, the plan
  holds a `followSong` change for each entry (`pathsChanged()` and
  `planPlaylists()` in `playlist-planning.ts`), which changes only its
  `document_path`, and of that only the segments that change, in the form
  and escaping the entry already uses (`followedPath()` in
  `packages/core/src/lib/playlist-kinds/follow-song.ts`), in a Mac's
  Unicode form the one the entry shows and on Windows the file's own name as
  given; its own name stays, as ProPresenter 22 leaves it, but for a rename
  in a folder of `.pro` files, where ProPresenter 7 renames an entry named
  as the song's old file name with it, and so do we (`entryNamed()`), a
  name a person gave it kept. An entry is matched
  to a song by its path as spelled first, then however cased or composed;
  either way it follows the song only where the file it names, as this
  computer resolves it, is the song's own or nothing, so an entry naming by
  its absolute path a song of another ProPresenter folder here with the same
  tail, or, by a path cased otherwise, another song a disk keeps apart,
  never follows. In a folder of `.pro` files which entries a change touches
  is one rule, read by planning and by the apply alike
  (`entryRule()` in `entry-rule.ts`, where it is written out case by case,
  and `rename-entry-rule.test.ts`, which checks it on every layout of a
  cross product against an oracle applying it to the layout's
  description): an entry whose path is on this computer follows only
  where it is the song's own file by its own name in its own folder, and
  its new path then names the destination; one reaching the song any
  other way, a symbolic link or a hard link, refuses the change, as does
  one not on this computer whose path names the song, as written or
  however cased or composed, since its new path cannot be checked here,
  and one naming where the song goes, which would come to play it: as
  written, or, where nothing is there yet, by its folder's device and inode
  and its name however cased or composed, so a folder alias to the
  destination's folder is no way round it, wherever the entry is; any
  other is left alone. So nothing follows that is not checked on disk. Each refused entry is named, and nothing is
  written. A song no entry plays plans nothing in the playlists,
  so they never hold its rename back (`followsPlayed()`). A follow has no
  tick box: it is said
  under its rename's or move's, which says the song as it is and as it would
  be, by its playlist and place, its name where it is not the song's old one, and whether
  that name changes too, and it is written only with it (`follows`). Entries of any other playlist
  document still refuse the rename, and so do playlist changes asked for in
  the same plan. In a folder of `.pro` files the presentations are written
  first, under the `Playlists/Library` lock taken for their check, then the
  playlists, from the path changes actually written (`playlistsAfter()` in
  `playlist-follow.ts`), each follow of a song's own file read back first,
  its new path opening the file written, or the playlists left as they were
  (`astrayAfter()`, `followsAstray`); a rename whose entries cannot be
  written, or that a playlist has come to play since the plan
  (`notFollowed()`), is not written (`playlistsUnwritten`, `inPlaylist`),
  and one whose path changed before the playlists then failed is said to
  leave its entries on the old path, with the playlists' backup
  (`brokenEntries()`).
- **In a ProPresenter 22 workspace a rename or a move is three writes in
  one transaction**, the ones ProPresenter makes
  ([propresenter-22-workspaces.md](../propresenter-22-workspaces.md), *A
  presentation's path*): the row's `core_path`, `core_path_key` (the path
  composed and in lower case, as every row of a real store holds it) and
  `updated_at_ms`, its snapshot untouched (`writePath()` in
  `packages/node/src/database-path.ts`); the library list's item for it
  (`libraryEdit()`), for a rename its `url` set whole with only its path
  changed, and for a move ([#186](https://github.com/eugenius1/presenter-garage/issues/186))
  taken out of its library's `items` (`deleteHolding`, found by its path,
  since an item has no uuid) and a new map holding only that `url` put at
  the end of the other library's (`put`), as ProPresenter 22.0.1 moves one;
  and every playlist entry following it. All three are `bound`: inside the store's
  exclusive lock each is checked as the store holds it (the row still at its
  old path, no other row holding the new one however cased or composed, no
  playlist entry but those following it playing it, `checkPathChange()`),
  backed up, and written, or none is. The document's own name is left as it
  is, as ProPresenter leaves it, though its editor's title and name tokens
  then keep the old name: decided, not a gap (2026-12-22). The new name keeps the Unicode form the
  old one shows (`databaseName()`). The map a move puts in is the first
  container a write makes in the library list: it goes through Loro's JSON
  form, as a copy does, every number of the kind the old item held, and is
  read back so (`checkLibrary()`, `checkCopies()`). A Cloud workspace's
  rename or move stays refused until its other computers have been seen
  learning of one (`renameInCloud`, `moveInCloud`), and nothing writes the
  `workspace_operation_receipts` ProPresenter adds, which a local
  workspace's ProPresenter was seen not to need after a rename (#184's
  check D2; a move's is still to be seen).
- **Duplicates are marked, not chosen.** `markDuplicates` takes the copy the
  person keeps of each song; the server finds the sets again as
  `find_duplicates` does and plans a rename, with the prefix or suffix
  given, for every other copy, each its own tick box saying which copy is
  kept. The model names the copy kept; it never picks one. Beside each
  rename the whole set is shown (`MarkedSet`, said by
  `markedSetWords()`): every copy, the kept one first, by library, and how
  it compares with the kept copy as `find_duplicates` compares copies
  (`againstKept()`, which runs its `copyOf()` with the kept copy as the
  reference), so the person sees what they would lose before ticking it;
  the lines only a copy has go behind the "?", never into what the model is
  told. A copy a playlist plays is shown in its set as not renamed, naming
  the playlists, and the set's other copies are still offered; a set left
  with nothing to rename is dropped, and counted (`setsLeft`). A copy
  already marked that a playlist plays is listed with its playlists too, so
  it is not deleted unaware. Each rename carries the copy kept as its set
  was shown, its path and the SHA-256 of the bytes it was compared from
  (`keep`, never said), and is written only while that copy is still there
  unchanged (`keptStill()` before the backups, and `keptChange()` again
  just before the old file goes; refused as `keptChanged`): a stale
  comparison never leaves a set with no unmarked copy, nor do two reviews
  each keeping the other's copy, one after the other. Two servers writing
  them at once can each pass that last check before either removes its old
  file, and leave the set with no unmarked copy, every copy still on disk
  and in the backup (the accepted risk under Consequences). A plan that also renames or edits the copy
  kept is refused, and so is keeping a copy whose name carries the mark
  already, and a copy changed since the bytes it was compared from (`seen`). The lines only a copy has are
  never in what the model reads, `read_review` included. A rename
  asked for by name of a song a playlist plays is refused but where the
  entries of its own folder's or workspace's playlists follow it (above).

### A run stopped between its songs and its playlists (#189)

In a folder of `.pro` files a run renames or moves its songs before it
writes `Playlists/Library` (`playlistsAfter()`), so a run killed, crashed
or cut off between the two leaves the entries naming where each song was,
playing nothing. A run that renames or moves a song that playlist entries
follow keeps a journal of it (`packages/node/src/journal.ts`):

- **Written before anything changes.** `startJournal()` writes
  `journal.json` into the run's backup folder right after the backups,
  reads it back and flushes its folder, and records its SHA-256 in the
  app's own `Journals` folder, with the paths it protects. A journal not recorded there, or whose
  bytes differ, is never read, so neither a review folder nor anything in
  the workspace can plant one (`trusted()` also holds its paths inside its
  root, `.pro` files, its playlists the root's own, and its playlist changes
  only entries following its own songs, all a person is shown of it). It names each
  followed song's old path and new, the bytes written there, and the
  playlists' hash as read, their backup and the changes that follow each
  song. A journal that could not be made fails the run's backups, so
  nothing is written. The run holds the journal's lock until it closes it;
  a journal whose lock is held is a run still under way, and left alone.
  So is one whose lock a run stopped by a restart or a power cut left, or
  another machine did: its process cannot be judged from here, so the lock
  is never taken over (`file-lock.ts`, #198). The run is protected as one
  under way, and every refusal names that lock, to delete once the run is
  surely over, after which the run is offered.
- **Closed** (`journal.done.json` beside it, the record removed) once the
  playlists, and every journalled song moved, are written and flushed, or
  once the run ends with no journalled song moved. Where they cannot be said
  flushed (`notFlushed`, or on Windows), it is left for a later lookup,
  which closes it once it finds them finished and can flush the folders of
  the songs, at both paths, and of the playlists (`flushedAll()`); on a disk
  that cannot flush a folder it stays open, offering nothing while the disk
  reads as settled.
- **Found at the next apply.** `apply_edits` on that workspace, before it
  takes its own plan, and the review page and `read_review`, find an open
  journal and check the disk against it (`journalState()`): each song at
  its new path with the bytes written, nothing at its old, and the
  playlists with the bytes as read. One that shows no song still moved,
  every one back at its old path, or the playlists already as finishing
  writes them, closes itself; a song back while another is still moved
  leaves it open, offering the one still moved.
- **Protected until then.** Every apply looks at every open journal in its
  workspace inside the queue, before any lock or backup, not only the one
  offered first, which may be an older one that no longer matches, and
  refuses a plan that would write one's playlists or a song it moved, at
  either path (`openRunWritten()`): a plan confirmed after the run stopped,
  by another call or the desktop app, would otherwise leave it no longer
  recoverable. So it does for a run another process has under way, whose
  playlist write may yet fail once its locks are let go. A plan touching
  none of their files is still written. A journal is its workspace's
  whichever of the ProPresenter folder or the folder above it either run
  was given as its root (`sameWorkspace()`) to be offered; to refuse, every
  journal recorded counts, whatever root is open, a single library of its
  workspace included, each checked against the workspace it recorded, so a
  forged one can only refuse more. A settled journal whose close fails is
  left for a later look, never stopping it. A plan that writes the
  playlists looks again inside their lock, held from then until the run
  ends, before any backup or write: a run of another process that journals
  them holds that lock while it moves its songs, so one stopped since the
  first look is seen. A `Journals` folder, or a record in it, that cannot
  be read refuses every plan, since it may name a run; none made yet
  refuses nothing. A record whose journal cannot be read now, its backup
  folder on a disk not plugged in, is kept, so the run is offered again once
  it is back, and meanwhile a plan writing a path the record names is
  refused, saying the backups cannot be reached; it goes only once its
  backup folder is surely gone, read without it, or read holding no
  journal. A file a journal recorded that cannot be read now, taken offline
  by a sync tool or held open, is not a file changed: the run is neither
  offered nor closed meanwhile, and its files stay protected. A run whose
  workspace's folder has moved since, a disk mounted under another name or
  the folder renamed, is known by its playlists holding what it read of
  them: it refuses a write of those playlists, or of a song at the place in
  a workspace it moved one to, holding what it wrote there, where that
  workspace's playlists, found from the song's own path whichever folder
  was opened, hold what it read, or cannot be told now to hold anything else
  (`openRunWritten()` in `open-run.ts`); a song of the same bytes elsewhere,
  or another workspace, is written. Where that workspace is gone for good,
  or the root is a copy of it, the refusal names the run's `journal.json`:
  deleting it, its backups left beside it, releases the files, its record
  going at the next look. Journals are recorded in one
  folder for every process of the user, found as the `Locks` folder is from
  the system's user database, never from `HOME`, `APPDATA` or
  `XDG_DATA_HOME`, and only in a folder of the user's own: two processes
  that looked in two folders would never see each other's stopped runs.
- **Closed once seen, only as seen.** A run that no longer matches is
  closed once the person has been told, and only while it still reads as
  they were told, read again under its lock (`closeSeen()`): one that reads
  otherwise by then is left, and nothing is written. A review page records
  which files it showed no longer matching, and how (`shownAs()`), so a run
  is closed from the page only while it reads as that page showed it. A
  page that cannot tell whether a run waits says so, offers nothing, and is
  not taken as shown. What the person chose on the page for that run is
  taken as saved when the apply begins and held while it recovers
  (`claimRecovery()`): a choice for the run sent meanwhile is refused, never
  said saved and not written. Only that choice is held: the page's ticks on
  the plan's changes are saved or refused as for any review
  ([guard3-review-file.md](../design/guard3-review-file.md)).
- **Finish or put back, song by song.** Where every file matches, the
  person chooses for each song: finish, which writes the entries following
  it through `applyPlaylistChanges()`, or put back, which moves it back
  through `relocateOne()`, gated by `applyFixes()` with the plain inverse
  path change. `applyRecovery()` in `packages/node/src/apply.ts` writes it
  under the four guards, a fresh backup first, in turn with `applyPlan()`,
  and refused while ProPresenter runs. Nothing else is written in that
  call. The choice is asked through MCP elicitation, none made to start;
  where the client cannot ask, only what the person chose on a review page
  that showed that very run is taken (`markRecoveryShown()`), the accepted
  risk of [guard3-review-file.md](../design/guard3-review-file.md)
  extended to it. The model never chooses.
- **Neither, once the disk no longer matches.** A song changed or gone,
  or found at both its paths (a crash between the link and the unlink),
  or the playlists changed, offers neither choice: the person is told which
  files, and where the backups are, and the journal closes once they have
  seen it. ProPresenter saving a song or the playlists again since the run
  makes it such a mismatch; the backup is then the recovery.
- **The web app is not refused, an accepted risk.** It writes through the
  browser's access to the folder and cannot read the app's `Journals`
  folder, so nothing stops it writing a song a stopped run moved. A song it
  writes since reads as changed: the next `apply_edits`, `read_review` or
  review page finds the run a mismatch, as above, offering neither choice,
  and the entries following that song keep naming its old path, the backup
  then the recovery. This is accepted: the web app writes only lines the
  person ticked (guard 3), and only once they have downloaded a backup
  covering them (guard 2).

A ProPresenter 22 workspace needs none of this: a rename or move, its row,
its library list and the playlist entries following it, are written in one
transaction inside the store's lock (`stageDatabaseEdits()`, #192), so a run
stopped half way leaves none of it written.

## Consequences

A presentation can be renamed under the same four guards as any other
change, and, where its folder flushes, the disk is never left with the
song missing, nor doubled but by a crash at the one moment both copies
exist or a new file that would not go again, which the outcome names. Moving
one to another library took a kind, a case in `pathAfter()` and its own
refusals, and no other write path; the outcome says where a moved file is
now as it does for a renamed one (`renamedTo`).

On a volume that cannot flush a folder at all (exFAT, SMB and the like,
`NO_FOLDER_SYNC`), the rename is still allowed, since otherwise nothing on
it could be renamed; the order in which the new file's link and the old
one's unlink reach the disk is then the disk's to keep, and a power cut
right after the run could leave neither name live. A flush after the old
file's unlink that fails is not undone either, the rename being made, and
a power cut then could leave both. The backup is the recovery, and that
file's outcome says so (`notFlushed`, written all the same). On Windows,
where Node cannot open a folder to flush it, `syncDir()` does nothing and
no outcome says `notFlushed`: NTFS journals its metadata in order, the new
link logged before the old name's removal, so a crash leaves both names,
or one, never neither, and saying `notFlushed` on every Windows rename
would be noise. A FAT or exFAT disk on Windows has no such journal, and
Node cannot cheaply tell one from NTFS, so there that risk goes unreported.
Nor are the playlists flushed on Windows once their entries follow a song
renamed or moved: a power cut soon after can keep the song at its new path
and lose the playlists replaced after it, their entries back on its old
path, the run already reported as written. So the run journal (below) is
not closed there, nor anywhere the playlists come back `notFlushed`: a done
file could outlive the playlists it vouches for, on any volume. It is left
open, and a later lookup closes it once the playlists read as finished and
their folders flush, or offers the recovery if they were lost. What remains on Windows is a
power cut that loses the journal's own record or the backup folder, whose
names are not flushed there either: then no recovery is offered, and the
entries stay on the old path until put right by hand.
On a disk with no hard links the new file is written in place, so a crash
while it is written can leave an incomplete file under the new name beside
the old one, which is untouched and is the copy to keep: anyone recovering
checks the new file against the backup before discarding the original. Each file
replaced is locked against every other Presenter Garage process of the
same user on the machine, from its last check through its read-back (`lockFile()` in
`packages/node/src/file-lock.ts`, a file per real path in the app's own
`Locks` folder, found from the user's home in the system's user database
and never from an environment variable, so every server of the user finds
the same one; a dead holder's taken over only when its lock names this
machine and this boot, read on both sides, `packages/node/src/machine.ts`,
since a pid means nothing on another computer or in a container sharing
the folder: any other is refused, never taken): two servers never replace one
file at once, and one that finds it held leaves it as it is (`locked`).
A run that could not lock there is refused before anything is backed up
(`checkLockFolder()` in `applyPlan()`). Nothing locks the folder, nor the copy kept, against a second
server, nor any file against ProPresenter: each checks the file, and the
copy kept, at the last moment, and only the instant between the old file's
last check (`stillPlanned()`) and its unlink is unguarded, as it is for
every replacement into such a folder: a save by ProPresenter in that
instant is not in the backup. So is the instant between the new file's last check
(`removeMade()`) and its unlink when a refused rename takes it away again:
POSIX has no compare-and-unlink, so a save into the new file in that
instant is lost, the backup holding the original (on Windows the handle is
closed just before that unlink). Otherwise no song is ever deleted
between two servers, since a mark is a rename and the backup exists, and a copy
already marked cannot be kept, so a later run sees what an earlier one did;
but two such runs at once can each mark the copy the other keeps.

The new file is a new file: it keeps the old one's permissions, but not its
creation date, extended attributes (a Finder tag, say) or other hard links,
which a `rename()` would have kept.

ProPresenter is not told: a running ProPresenter may keep showing the old
name, or the old library, until it rescans its libraries, so the
confirmation keeps asking the person to close it. A move adds no rule that
ProPresenter be closed for a folder of `.pro` files, as a rename adds none:
the old file is checked against the bytes planned from just before it goes
(`stillPlanned()`), so a save ProPresenter made meanwhile refuses the move,
and what a ProPresenter still open does at its next save is for
ProPresenter itself to show.

A playlist that plays a song blocks its rename or move, but where its
entries are those of the song's own folder's or workspace's playlists,
which follow it in the same plan (*A song's playlist entries follow it*,
above): checked when the plan is made and again just before the backups,
since ProPresenter 7 saves its playlists when it quits (`playedNow()`;
refused then as `inPlaylist`, or `playlistsUnread`). That second check runs
holding the lock of every `Playlists/Library` it reads, whether or not the
file is there (`playlistLibraries()`, locked in `applyPlan()`), held until
every rename and move of the run has settled; a playlist write takes the
same lock and reads its songs again inside it, after its last check and
just before its rename. So a second server cannot add an entry for a song
between this check and its rename (the entry is written first and the
rename refused, `inPlaylist`, or the rename first and the entry refused,
`stale`), and a lock another holds refuses the rename as `locked`, nothing
waiting. Locks are always taken library before song, never the reverse
(`packages/node/src/file-lock.ts`).
