# Notes for coding agents

Deliberately short: this file is loaded into context on every session, so it
carries only attribution, and the rules whose cost is unrecoverable if missed.
Anything a test already enforces is left to [CONTRIBUTING.md](CONTRIBUTING.md)
— a failing suite catches those, nothing catches a destroyed workspace. Read
CONTRIBUTING.md before changing code: conventions, architecture, and the traps
that have cost real debugging time are all there.

A browser app, and its desktop app, for ProPresenter 7 files. Vite, React, TypeScript,
vitest. No server, no backend, nothing uploaded.

## Before every commit

```bash
npm run check
```

The gate CI runs; what it covers is in [CONTRIBUTING.md](CONTRIBUTING.md).

## Before every push

Unless the change is trivial, strongly recommended: run `/code-review --fix`
(or an equivalent review-and-fix pass) over the branch's changes, using Claude
Sonnet or a model of similar strength, then commit its fixes and re-run the
pre-commit check above. It catches bugs, duplication, dead code and needless
complexity that the checks don't.

## Attribution

End every commit message with:

```
Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>
```

Use the model that actually did the work. Commit messages themselves are prose
explaining the reasoning and what went wrong — not a changelog line.

## Agent skills

### Issue tracker

GitHub Issues on this repository, through `gh`. See `docs/agents/issue-tracker.md`.

### Domain docs

Single-context: `GLOSSARY.md` and `docs/adr/` at the root. See `docs/agents/domain.md`.

## Never commit somebody's ProPresenter workspace

Real `.pro` files, media-bin playlists and media folders are personal data and
stay out of the repository. Where development copies go instead, and how
tests reach real files, is under *Conventions* and *Testing against real
files* in [CONTRIBUTING.md](CONTRIBUTING.md).

## Never write over an original ProPresenter file unguarded

Writing back over the file ProPresenter owns is how a workspace gets destroyed.
The Media Bin tool never does it at all: its exports are a differently named
copy the user moves into place themselves — see `exportFilename()` in
`packages/core/src/lib/operations.ts`.

Presentations are written in place -- their text, and their structure (a
group renamed or dropped, a macro swapped, added or taken off, a slide moved, copied,
added with its own words or removed: `packages/core/src/lib/structure.ts`) --
or renamed or moved to another library, a new file made at its new path before the old one goes
(`relocateOne()` in `packages/node/src/write.ts`, docs/adr/0005-path-changes.md), and
only through `applyFixes()` in
`packages/core/src/lib/fixes.ts` -- or, in a ProPresenter 22 workspace, which
has no files, only through `stageDatabaseEdits()` and its `commit()` in
`packages/node/src/database-write.ts`, which edits the Loro document itself
and never writes from the converted message. Under Node both are reached only
through `applyPlan()` in `packages/node/src/apply.ts`, which the MCP server
and the desktop app share. Every surface that writes must
keep all four of these guards. Each is defined by what it protects, so a new surface keeps
it in its own form; do not add a write path that keeps fewer, and do not
quietly drop one from a path that has them:

1. **The fidelity gate passes on that file**, checked as the file is written
   rather than inferred from the corpus. The schema is reverse-engineered and
   protobuf.js silently drops fields it does not declare. See *The export
   safety gate* in CONTRIBUTING.md.
2. **A backup of exactly the files about to change exists before any of them
   changes**, and the run stops if it cannot be made.
3. **A person saw every change and chose it.** They see each line as it is
   and as it would read, and each structural change as it is and as it would
   be, one tick box to a change, before anything happens, and the run touches
   only what they left chosen. Where their client can ask, the server asks
   them itself before anything is written, and the model cannot answer
   that. The model is told never to choose or confirm for them; where the
   client cannot ask, only choices saved to a review folder whose page a
   person was shown are taken as theirs -- an accepted risk, weighed in
   [docs/design/guard3-review-file.md](docs/design/guard3-review-file.md)
   -- and a write path with no such page writes nothing.
4. **The result is read back and compared** to what was promised, for every
   line of every box including the ones no change touched, each read where
   its slide now is (a copied slide's against its original's), and for the whole
   structure -- every group, the order of the slides, every arrangement and
   the macros on every slide -- whether or not a change was meant to touch
   it; and in a `.pro` file, every field of the message outside the parts
   each change declares it may touch. A file that comes back saying
   anything else is not written.

| Guard | Web app (`browserSource()` in `apps/web/src/tools/presentations/browser-source.ts`, behind `FolderSource` in `source.ts`, run by `useFixRun.ts`) | MCP server (`packages/node/src/edits.ts`; `apply_edits` in `packages/mcp/src/edits.ts`) | MCP server, ProPresenter 22 database (`packages/node/src/database-write.ts`) | Desktop app (`apps/desktop/src/handlers.ts`, its session's `applyChosen()` in `packages/node/src/session.ts`) | MCP server, review page (`packages/mcp/src/review-tools.ts`, `packages/node/src/review.ts`) | MCP server, a presentation renamed or moved to another library (`packages/node/src/renames.ts`, `packages/node/src/path-change.ts`, `relocateOne()` in `packages/node/src/write.ts`) | MCP server, presentation playlists (`packages/node/src/playlist-planning.ts`, `packages/node/src/playlist-write.ts`, `packages/node/src/playlist-loro.ts`; docs/adr/0006-playlist-edits.md) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `applyFixes()` | `applyFixes()`, run again on the file as read at apply time, structural changes included, each still describing the file as the changes before it leave it (`expectStructure()`), a group dropped refused when a change it waits on was left out (`needsChange`); a plan with structural changes is also made in memory at plan time, whole and each change alone | `gate()` on the row as read inside the exclusive lock (snapshot hash, Loro round trip, version vector encoding), the workspace's registry `schema_version` and the store's `user_version` among those verified, a Cloud workspace's document only when its `last_shared_version_vector` covers its version vector (`syncedWithCloud()`), and every edited box found in the document with exactly the RTF planned, and every one of its ranges mapped through the edit without a guess (`moveRanges()`); every structural change a value set in a map the document already holds, holding exactly what was planned, none over a container, one holding a whole number written through Loro's JSON form as the kind of the value it replaces (`kindsLike()`, `withKindsKept()`), or as doubles where its field holds them and the document held nothing to take the kind from, a colour given to a group with none (`ValueEdit.doubles`), any other whole number where the document held nothing refused (`kindUnknown()`), a `doubles` field written over whatever kinds its old value held, its shape alone compared, and none set in a map the same edit copies, or a tree node moved or deleted, an entry deleted, a group's uuid taken out of an arrangement, or an action taken out of a slide's actions, found by its uuid (`deleteItem`), each node and map found where the conversion read it (each kind's `toLoro()` in `packages/core/src/lib/edit-kinds/`); or, for a slide copied or a macro added, a cue, its node or a macro action copied, each found where the conversion read it, the macro action holding every field the copy takes from it as planned (`shapeOf()`), put under a key that holds nothing or at the end of the slide's actions, every uuid it owns told by the conversion and given a new one (`lossy` for a uuid in a field the conversion drops), every value set in it over a plain value or nothing, keeping the kind of the value it replaces (`keepsKind()`) (`copySlideOps()` in `packages/core/src/lib/database-copy.ts`, and `add-macro.ts`'s `toLoro()`), and every number in it of a kind that can be told, integer or double (`readKinds()` in `packages/node/src/loro-kinds.ts`; `newContainer` otherwise), the only containers a write creates; or, for a slide given a style's look, the slide found where the conversion read it holding the elements it was planned on, its elements and build order emptied and the style's, read from the style's own document of the same workspace, put in their place through Loro's JSON form (`put`), every uuid they own told by the conversion and given a new one but the box taking the slide's words, which keeps that box's (`apply-style.ts`'s `toLoro()`, `checkOwned()`) | `planChosenFixes()` and `applyPlan()`, as the MCP server's two columns | As the MCP server's two columns, through the same `applyPlan()`: `applyFixes()` on each file as read at apply time, or `gate()` inside the database's lock | `applyFixes()` on the file as read at apply time, as for any change: the `renamePresentation` kind (`packages/core/src/lib/edit-kinds/rename-presentation.ts`) changes nothing in the file, the name it holds inside included, as ProPresenter's own rename leaves it (rewritten beside the entries following it, ProPresenter 20 listed the song twice), a rename alone in its presentation (`writtenAlone()`); in a ProPresenter 22 workspace, never a Cloud one (`renameInCloud`), nothing in the document (its `toLoro()` says nothing) but, in the run's transaction inside the store's lock and only all together (`bound`), its row's `core_path`, `core_path_key` and `updated_at_ms` while it is still at its old path, no other row at the new one however cased or composed (`checkPathChange()`, `writePath()` in `packages/node/src/database-path.ts`), and its item's `url` in the library list (`LibraryData`), set whole over a plain value with only its path changed, the item found exactly once by its path (`libraryEdit()`), the new name in the form the old one shows, or where it shows none the one the workspace's paths show, or on a Mac decomposed, as ProPresenter 22 keeps them there (`databaseName()`, `pathFormOf()`, `nameForm`), never a rename found without its path change (`renameAlone`); in a folder of `.pro` files, on a Mac, the new name decomposed, as ProPresenter names a file it renames, so the file and the entries following it share one form (`fileNameForm`); a name no Mac or Windows refuses (`isFileName()`), not a change of case alone, not one its library holds however cased or composed (`nameTakenBy()`), nor a song a playlist plays, but by entries of its own folder's or workspace's playlists that follow it in the same plan (`followSong`, `pathsChanged()`) (`checkRenames()`), in a folder of `.pro` files which entries a change touches said by one rule read at plan and at apply alike, each entry's path looked up once a read (`entryRule()` in `packages/node/src/entry-rule.ts`: the song's own file by its own name in its own folder followed, where its new path names the destination; reached any other way, a link to it, or named from a path not on this computer, whose new path cannot be checked, refusing it, as does an entry naming where it goes, through any folder alias (its folder's device and inode); another file left alone; so only an entry whose new path is checked on disk follows), refused at plan time, the playlists read again just before the backups, one come to play it since refusing it, and one following it the rule no longer follows, or any it refuses, refusing it and its follows as `stale` (`playedNow()`, `notFollowed()` in `applyPlan()`; in a workspace, every playlist library inside the lock, `checkPathChange()`, an entry already naming its new path however cased or composed refusing it there and at plan time), under the lock of every `Playlists/Library` it reads, held until every path change of the run has settled (`playlistLibraries()`); a duplicate marked only while the copy kept is at its path with the bytes its set was compared from (`keptStill()`, and `keptChange()` again just before the old file goes), the copy kept never changed in the same plan; the `movePresentation` kind (`packages/core/src/lib/edit-kinds/move-presentation.ts`) changes nothing in the file, a move alone in its presentation (`moveAlone`), only into a library already beside its own inside the roots, never made (`moving()`), in a ProPresenter 22 workspace one its library list holds (`librariesForPlanning()`), never the one it is in, and refused alike for a name that library holds and a song a playlist plays whose entries do not follow it (`checkRenames()`, `playedNow()`); in a ProPresenter 22 workspace, never a Cloud one (`moveInCloud`), nothing in the document (its `toLoro()` says nothing) but, bound with its row's path as a rename is, its item taken out of its library's `items`, the one item holding its path exactly (`deleteHolding`), and a new map holding only its `url`, its path under the other library's own path as that library spells it, put at the end of the other library's, through Loro's JSON form, every number of the kind the old item held (`readKinds()`), the item a map holding its `url` alone, in the library its path names, the library it goes to found exactly once by its own path, whether or not it keeps items, keeping them (`documentShape`), and still spelled as the plan read it, or refused as `stale` naming it, and neither it nor a rename going where an item of that library already is, however cased or composed, an item left by a song with no row included (`nameTaken`) (`libraryEdit()` in `packages/node/src/database-path.ts`) | In a folder of `.pro` files, `applyPlaylistChanges()` in `packages/core/src/lib/playlist-plan.ts` on `Playlists/Library` as read at apply time: the fidelity gate on it and again on what it would write, every change planned again by its kind (`packages/core/src/lib/playlist-kinds/`), through `operations.ts`; in a ProPresenter 22 workspace, the `PlaylistLibrary` row through the same `stageDatabaseEdits()`, `gate()` inside the lock, `syncedWithCloud()`, the changes made first on a copy in memory and read back (`rehearsePlaylists()`), a new playlist or entry only a copy of a node of its kind the document holds, every uuid it owns renewed, through Loro's JSON form (`toLoro()` of each kind, `copiedFrom()` in `packages/core/src/lib/playlist-database.ts`), a move a tree move, a removal a node deleted, refused where none of its kind is there (`noTemplate`); a header a copy of the first the document holds that no earlier change of the plan touches, its whole colour and its actions, put in whole as a media entry is, under new uuids at every depth, and still the node the plan read, by the hash of its whole map (`templateHash`, `withTemplateHashes()` in `packages/node/src/playlist-loro.ts`) (`headerLike()`, `fromTemplate()` in `packages/core/src/lib/playlist-kinds/add-entry.ts`); a media entry only the media bin's own node, none of its new uuids one the media bin holds anywhere (`uuidsIn()`), from the same workspace's `PlaylistMedia` document read as it holds it, never from a `.pro` file, its row gated inside the lock and the entry still the one planned, by the hash of the whole entry as the plan read it, its file's url included (`media.hash`, `mediaBinOf()` in `packages/node/src/database-write.ts`, `fromMediaBin()` in `packages/core/src/lib/playlist-kinds/add-entry.ts`), put in whole through Loro's JSON form (`putNode`), every uuid it owns renewed, at any depth, two that shared one sharing its new one (`entryOwners()` in `packages/core/src/lib/playlists.ts`), one neither owned nor naming something else (`ENTRY_REFERENCES`) refused as `lossy`, as is one under such a key that the entry also owns, every value set keeping the kind of the one it replaces, an object every key it held (`keepsKind()` in `packages/core/src/lib/database-structure.ts`); never a playlist linked to Planning Center or a smart folder; a `.pro` folder's refused if a ProPresenter is running when the run starts (`propresenterRunning()`), the person told to keep it closed until the run finishes; an entry following a song renamed or moved (`followSong`, `packages/core/src/lib/playlist-kinds/follow-song.ts`) changes only its `document_path`, and of that only the segments that change, in the form and escaping the entry uses (`followedPath()`); an arrangement taken off an entry (`setArrangement`) set to null over its uuid, its key kept and nothing else set, as ProPresenter 22 takes one off (`clears`), a name Presenter Garage wrote beside it set to `""` and one held as null or `""` left as it is, the uuid the plan read found in any case (`sameAt()` in `packages/core/src/lib/playlist-kinds/replace-entry.ts`); an arrangement given, to an entry or with one added, its uuid alone, in upper case, as ProPresenter 22 writes one (`arrangedAs()`), a name Presenter Garage wrote beside it set to `""` and one held as null or `""` left as it is, and, for a rename in a folder of `.pro` files, its name where it reads as the song's old file name (`entryNamed()`), said under the rename's tick box |
| 2 | The write button stays disabled until the user downloads a backup zip covering the selection (`backedUp`), and `browserSource()` refuses, as `notBackedUp`, every file its last `backUp()` did not put in the zip or whose bytes, by SHA-256, changed since | `backUpReplacements()` in `packages/node/src/write.ts` copies every file out of the workspace and reads each copy back; `applyPlan()` makes every root's backups before it writes into any, and writes nothing in any root, a database included, if one fails | The rows about to change (snapshot, other columns, converted `.pro`) written out inside the lock and read back before the first `UPDATE` (`stageDatabaseEdits()`), the lock held until every other root of the call is backed up too; none written in any root if one fails | As the MCP server's two columns, into the same backup folder; no IPC call writes bytes, so there is no other way to disk | As the MCP server's two columns: `applyPlan()` makes every root's backups before it writes into any | `applyPlan()` and `backUpReplacements()`, as the MCP server's two columns: the file copied under its old path before the new one is made: in a ProPresenter 22 workspace, the row, the library list (its snapshot, its columns and its document as JSON) and the playlist library backed up inside the lock before the first `UPDATE` (`stageDatabaseEdits()`) | As the MCP server's two columns: the playlist document one more file of the run's `backUpReplacements()`, or one more row of `stageDatabaseEdits()` (snapshot, columns and the converted document), before anything in any root is written |
| 3 | Every line shown with a tick box (`FindingsCard.tsx`), every file open to start and folded only by the person, its count and how many are ticked still in sight, and a run writes only the lines left ticked; the one structural change offered, a macro a team's rule finds a slide lacks added to it (`missingMacroFixes()` in `packages/core/src/lib/macro-fixes.ts`), shown the same way, as `describeChange()` says it, and written only if left ticked, in the same `applyFixes()` as the file's lines | `apply_edits` takes only a plan id, and the server asks the person through MCP elicitation, one tick box per line and per structural change, each as it is and as it would be (`describeChange()` and `lineSaid()` in `packages/core/src/lib/change-words.ts`), a restyled slide one tick box, every property of its look restyling changes as it is and as it would be (`lookChanges()` in `packages/core/src/lib/style-look.ts`), among the slides around it (`showChanges()` in `packages/core/src/lib/change-view.ts`); the plan's `lang` and `contextSlides` change only how each reads, never which are offered; a client that cannot ask gets nothing written, and is told to plan with `review` | The same | Every line shown with a tick box in the web app's interface, and for a Cloud workspace the Cloud warning beside the button that writes (`FixCard.tsx`); the page sends the ticked lines as shown, and each ticked macro as asked and as shown, and `planChosenFixes()` writes a line only if the file as read now gives exactly that change, a macro only if planning it again on the file as read now, from ProPresenter's lists as they are now, says it exactly as shown (`sameAsShown()`), the same macro by uuid, and `applyChosen()` none in a workspace whose Cloud status changed since the page showed it (`stale`); a macro a team's rule finds a slide lacks is the one structural change offered | Every change shown, as it is and as it would be, with a tick box (all ticked to start, select and deselect all, globally and per presentation) and a one-line note (`packages/ui/src/review/ReviewView.tsx`), every presentation open to start and folded only by the person, its count and how many are ticked still in sight (`packages/ui/src/collapse.tsx`), each said as the form says it, any details a change has (a restyle's) behind a "?" beside its line, in the browser's language, on a page served on `127.0.0.1` behind a token and a `Host` check (`review-server.ts`), under what it writes into, a workspace by its name (`destinations()` in `packages/mcp/src/wording.ts`), and how many changes in how many presentations, with the Cloud warning and to close ProPresenter, from a review folder `writeOut()` makes inside the folder a plan is given as `review`; the choices saved to its `choices.json` as made, each save read, merged and written under the folder's lock against any other server (`lockFile()`), refused in words the page shows once it cannot have it, or once an apply is pending. `apply_edits` takes only the folder, refuses a review whose page never loaded it (`markShown()`), a `plan.json` whose hash the server did not record when it wrote it into that folder (`readReview()`), and a `choices.json` naming another plan, and writes only ticked changes in presentations no earlier run wrote (`chosenNow()`), read again as it saves the run as pending just before the write (`startRun()`), one apply of a review at a time, by a lock file in its folder (`claimApply()`), and none from a review holding a run whose outcome was not saved (`unsettled()`), which its page says. Where the client can ask, the server asks the person to confirm the chosen set (`summaryRequest()`); where it cannot, the saved choices are taken as theirs, and the model is told never to change them | One tick box a rename or a move, in the form and on the review page as the MCP server's other columns, the person told to quit ProPresenter first rather than only close the song, since a running one can save a renamed song again as a new one (`beforeWriting()` in `packages/core/src/lib/change-words.ts`), said by `describeChange()`: a move's library as it is and as it would be, and any rule whose exception names the song in either; a rename's name as it is and as it would be, which copy is kept when `markDuplicates` planned it (no tick box of its own), and behind the "?" every copy of its set by library, how each compares with the kept one (`againstKept()`) and which a playlist plays, left unrenamed, and any rule whose exception names the song; the model names the copy kept, the server finds the others again (`duplicatesMarked()`); the playlist entries following a rename or move said under its tick box, which says the song as it is and as it would be, each by its playlist and place, its name where it is not the song's old one, and whether that name changes too (`followedIn()`), with no tick box of their own, and written only with it (`follows`); on the review page a rename's name and a move's library also shown as it is over as it would be, and each following entry by its song's library and name, and its own name where it changes, side by side, the part that changes marked as a line's words are and in words too (`LineChange`, `FollowChange` in `packages/ui/src/review/PlaylistsView.tsx`), built from the plan's own change | One tick box a change (`playlist{n}` in the form, `PlaylistsView.tsx` on the review page), said by `playlistWords()` in `packages/core/src/lib/playlist-words.ts` with its playlist as it is and as it would be (`viewPlaylistChanges()`), the entry changed said with what changes where its name stays (the arrangement or song it plays), a playlist of more than 8 entries only around what changes, with how many are left out on each side and the entry one added or moved goes before, by its place as read, or the end (`goesBefore`), true whichever of the other changes are left ticked, one renamed by its two names alone, a song added or pointed at by its library, name and the arrangement it plays, a header added by the header it copies, its colour and its actions, and the person told to quit ProPresenter first; a change that needs another the plan makes (the playlist it goes into, or a rename freeing the name it gives) left out, alone, when that one is left unticked or left out, the rest written, and the run refused as `needsChange` when none is left (`tickedPlaylistChanges()`); refused, as `stale`, when a playlist it touches no longer reads as the person saw it, or it or a folder above it has since been linked (`stillSeen()`), or a song an entry is to play is gone, is another presentation than the one planned, by its uuid, or no longer holds the arrangement planned (`songChange()`, inside the lock in a database, and again inside the playlists' lock in a folder of `.pro` files), or, in a database, is no longer the document its path names inside the lock (`documentIdAt()`), or the missing song an entry is pointed away from is there again (`restoredSince()`, inside the lock in a database), a change elsewhere in the document kept; an entry following a song renamed or moved (`followSong`) gets no tick box of its own, shown under that rename's or move's and written only when it is ticked and written (`tickedPlaylistChanges()`, `follows`) |
| 4 | `applyFixes()`: every line, every attribute range where it was planned (`verifyRanges()`), the whole structure as promised (`readStructure()` against `expectStructure()`), and the whole message, every field at any depth, exactly as read outside the footprints the edits declare (`sameOutside()` in `packages/core/src/lib/footprint.ts`), a copied slide or added macro holding what its original does, and a slide given a style's look exactly the style as restyling it says, its words in the style's text boxes, each box with words keeping its uuid, and the style's look by `compareLook()` (each kind's `check()`; every line of a file holding a restyle read box by box against `restyledBoxes()`) | `applyFixes()`, as for guard 1 | `checkDatabaseEdit()`: the new snapshot, decoded afresh, is the old document plus exactly the planned `rtf_data`, ranges, structural values and operations (the fractional indexes Loro picks checked for order), its version vector the old one plus one new peer, every line of every box reads as promised (`verifyLines()`, as `applyFixes()` uses), the whole structure reads as promised through the conversion (`sameStructure()`), every structural value set reads back as a plain value, not a container, of the kind of the value it replaced in the document as it was before the edit (`keepsKind()`), null only where the edit `clears` it, and there read back as null with its key kept, every number a double where it says `doubles`, and no whole number where nothing was that it declares no kind for (`checkValues()`), every copy holds its original's values as planned, in containers of the same kinds, every number of the same kind, integer or double, which the JSON cannot show (`checkCopies()` in `packages/node/src/loro-edit.ts`, a style put in read back by `checkPuts()` the same way), every restyled slide read through the conversion as its words in the style's boxes and the style's look (`restyleReadsBack()`), and every range of every edited box runs forwards within its text; again on the row read back before `COMMIT`, a mismatch rolling the run back, and once more from a fresh connection after | As the MCP server's two columns | As the MCP server's two columns: `applyFixes()` and `checkDatabaseEdit()` through `applyPlan()` | `applyFixes()`: every field as read, the name inside included (`sameOutside()`, a rename's and a move's footprint none, and a rename's `check()` the name inside as before), every line and the whole structure; then `relocateOne()` makes the new file exclusively (`createExclusive()`), never over a name taken however cased or composed, reads it back and compares it byte for byte with what was written, flushes its folder, checks the copy kept, the new file and, last, the old file once more, and only then removes the old one, removing the new one again if any step after it fails, and only while it is still the file it made (`stillMade()`, by disk and inode, its handle held open meanwhile) holding what it wrote, a new file another writer replaced or changed in place, or one that could not be checked, never deleted but kept beside the original and reported (one not checked, to be compared with the backup first), nor removing the old one once the new one is not, or no longer holds what was read back; so a song is left with no copy only by a power cut on a disk that cannot flush a folder (exFAT, SMB), the backup its recovery and its outcome `notFlushed` (except on Windows, where no outcome says `notFlushed`, NTFS journaling the link before the removal: [ADR 0005](docs/adr/0005-path-changes.md)), and with two only after a crash between the link and the unlink, a power cut after the old file's removal failed to flush (`notFlushed` too), or a new file that could not be taken away again, its outcome's detail naming the file to delete; and on a disk with no hard links a crash mid-write can leave a partial new file beside the original, which recovery checks against the backup before discarding the original (ADR 0005); in a ProPresenter 22 workspace, the row read back on the same connection holding the new path and its key and its snapshot's hash as before (`pathReadsBack()`), the library list decoded afresh as the list as read with exactly the planned `url`s and each item moved gone from its library and at the end of the other's, each value set of the kinds it replaced and each map put of the kinds planned (`checkLibrary()`, `checkCopies()`), again before `COMMIT` and from a fresh connection after; in a folder of `.pro` files, the playlists written after the presentations from the path changes actually made (`playlistsAfter()`), entries left on an old path once the playlists could not be said beside the song (`brokenEntries()`) | The whole playlist tree read back (`checkPlaylistDocument()` in `packages/core/src/lib/playlist-database.ts`, `modelDifference()`): every playlist, folder and entry equal to the document as read with exactly the ticked changes, a new uuid only where a change made one; in a folder of `.pro` files, the file read back while still locked against every other Presenter Garage process of the same user on the machine, from its last check on (`lockFile()` in `packages/node/src/file-lock.ts`, in the app's own folder found from the user database, never an environment variable, a dead holder's taken over only when the lock names this machine and this boot, read on both sides (`packages/node/src/machine.ts`), any other refused, never taken), so no other's rename replaces it once read back, one held by another left as it is (`locked`), a run that could not lock refused before any backup (`checkLockFolder()`), its songs read again inside that lock just before its rename (`Replacement.check`), a rename or move of a song holding the same lock from its check that no playlist plays it until its path has changed (`playlistLibraries()`), library always before song; in a database, besides `checkValues()` and `checkCopies()` on every change (`checkPlaylistWrite()`), a media entry or header put in sharing no uuid with the node it was copied from but those naming something else (`ownedInMap()`, in `checkCopies()`), and none of its own anywhere else in the document (`uuidsIn()`), every value it sets of the kind its original's was (`setsKeepKinds()`) and the version vector the old one plus one peer |

Every MCP tool is an operation of `packages/node/src/operations/catalogue.ts`,
defined once for every surface. An operation never writes a presentation: one
that would only plans it, and applying a plan is the surface's own
(`apply_edits`), since it asks the person. Do not give an operation a `run`
that writes one.

Structural changes are planned by the MCP server's `plan_edits`
(`renameGroups`, or `renameGroupsNamed` for every group of one name,
`swapMacros`, `addMacros`, `removeMacros`, `moveSlides`, `duplicateSlides`,
`addSlides`, `removeSlides`, `dropGroups`, and `applyStyles`, a slide given a
theme style's or another slide's look, a change a slide, alone in its
presentation; each named as `plan_edits` takes it, its edit kind the
singular, as `applyStyle`, but `renameGroupsNamed`, which plans
`renameGroup`s; every list but that one given under its file in `files`,
`renamePresentations` too, kind `renamePresentation`, a presentation
renamed in its library, alone in its presentation, and `movePresentations`,
kind `movePresentation`, a presentation moved into another library beside
its own, alone in its presentation, the libraries listed by `list_libraries`;
and `markDuplicates`,
beside `files`, which plans a `renamePresentation` for every copy of a song
but the one the person keeps, the copies found again by the server
(`duplicatesMarked()` in `packages/node/src/operations/mark-duplicates.ts`);
made requests by `inFiles()` in
`packages/node/src/operations/plan-requests.ts`) and go through the same
`applyPlan()`, `applyFixes()` and `stageDatabaseEdits()` as text, never a
path beside them.
So do changes to the presentation playlists, `plan_edits`' `playlists`
(`create`, `rename`, `add`, `remove`, `move`, `arrange`, `point`), one
registry of kinds of their own (`packages/core/src/lib/playlist-kinds.ts`),
planned by `planPlaylists()` in `packages/node/src/playlist-planning.ts`
and written by `applyPlan()` beside the presentations, never asked for in
a plan that renames or moves a presentation, whose own entries follow it
in that plan instead (`followSong`, planned by `pathsChanged()`).
The web and desktop apps plan one kind themselves, a macro a team's rule
finds a slide lacks (`missingMacroFixes()` in
`packages/core/src/lib/macro-fixes.ts`), and write it the same way: never
offer them a change taken off or swapped from a rule.
In a database, a copy, and a style put into a slide, is written through
Loro's JSON form, the one way `loro-crdt` writes a whole double
(`editDocument()` in `packages/node/src/loro-edit.ts`): never write a copied
number through the JavaScript API, which turns every whole double into an
integer. A ProPresenter 22 playlist's media entry is taken only from that
workspace's `PlaylistMedia` document, read as it holds it, never from a
`.pro` file or the converted message, which drop where its file is.
A slide of a ProPresenter 22 workspace is given a style only from a
document of that workspace, read as it holds it, never from a `.pro` file.
So does a plan made with `review`, which the person chooses on a review page
rather than in a form: only the way guard 3 is asked differs. A plan made
from a comparison's `decisions.json` (`plan_sync`, the command line's
`plan-sync`, both through `planSync()` in
`packages/node/src/commands/sync.ts`) is such a review and nothing more:
the decisions file is a proposal, never guard 3. A revert of a ProPresenter 22
presentation to an earlier revision (`plan_revert`,
`planRevert()` in `packages/node/src/database-revert.ts`) is likewise only
these same edits, worked out from the revision, planned through
`planFiles()` and written through `applyPlan()`; never write one with
Loro's `revertTo()`.

A ProPresenter 22 database is written only while ProPresenter is closed:
the store is taken with an exclusive lock, refused while ProPresenter has it
open, because a change made under a running ProPresenter is silently lost at
its next save.
Do not weaken that to a process check or a warning.

The command line (`packages/cli`) writes no presentation: it reads, writes
into `out` and makes review folders, which only `apply_edits` writes from.
A command that applied a plan would use `packages/node` for 2 and must get 3
from a person at a terminal, or from a plan file a person reviewed — never
from a flag a script can pass on its own.

The web app the MCP server serves (`open_app`,
`packages/mcp/src/app-server.ts`) writes nothing, so it is no column above.
Its page is reached with a URL the model holds too, so nothing sent from it
can be told from the model's. Do not give it a route that writes, nor its
bridge (`packages/core/src/lib/served.ts`) a call that does, until
everything under *Writing* in
[docs/design/mcp-served-app.md](docs/design/mcp-served-app.md) holds.
