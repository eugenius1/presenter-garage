---
name: add-edit-kind
description: Add a new kind of change (a structural edit plan_edits can plan and apply_edits can write) to a presentation or to the presentation playlists, in both file formats, under AGENTS.md's four guards. Use when asked to add, support or plan a new kind of edit, change or operation on a presentation's slides, groups, macros or looks, or on playlists and their entries.
---

# Adding a kind of edit

There are two registries of kinds, one seam each, both written through the
same `applyPlan()` (`packages/node/src/apply.ts`) and never a path beside
it. If a kind seems to need one, stop and ask.

- **A presentation's**: slides, groups, macros, looks, its name and
  library. [ADR 0002](../../../docs/adr/0002-edit-kinds.md),
  [ADR 0003](../../../docs/adr/0003-footprint-read-back.md); its section
  below.
- **The presentation playlists'**: playlists and their entries, one
  document per workspace. [ADR 0006](../../../docs/adr/0006-playlist-edits.md);
  its section below.

Read the kind's ADRs, [ADR 0004](../../../docs/adr/0004-mcp-payloads.md) on
what the model is told, and AGENTS.md's four guards. Work through the shared
checklist and the kind's own section. The compiler names most of what is
missing once the kind is in its registry; the steps it cannot name are
marked.

## Every kind

1. **A request in `plan_edits`**
   (`packages/node/src/operations/plan-ops.ts`), and one sentence in its
   description saying what it does and how it names things. Keep the tool
   list inside `BUDGET` in `packages/mcp/src/__tests__/shapes.test.ts`:
   raise it only in the same change, saying why. What the model is told
   back is `n`, `kind`, where it is and a `summary`: never its fields,
   which the form and the review page read from the stored plan (not
   checked by the compiler).
2. **Its words, in English and French**: every sentence in both
   `packages/core/src/i18n/en.ts` and `fr.ts`. The `summary` is what the
   model is told and the first line of the person's form, so it says the
   change whole on its own.
3. **One tick box (guard 3)**: in the confirmation form
   (`confirmationRequest()` in `packages/mcp/src/edits.ts`) and on the
   review page (`packages/ui/src/review/`), the change as it is and as it
   would be, shown, ticked and noted like every other. A change that needs
   another is refused when that one is left unticked.
4. **Read back whole (guard 4)**: the document the write leaves compared
   with what the plan promised, every part a change did not touch
   included; a write that reads anything else writes nothing.
5. **AGENTS.md**: its guards table, every column the kind touches, and the
   paragraph listing what `plan_edits` plans. Every function AGENTS.md
   names keeps its name, or is renamed there in the same change.
6. **The write path stays where it is**:
   `packages/node/src/__tests__/write-path.test.ts` names every writer and
   who calls it; a new one gets its line there.
7. **Tests in both formats**, a `.pro` file and a ProPresenter 22
   database, and through the MCP server, every answer held to ADR 0004 by
   `heldToShape()`; then `npm run check`.
8. **At merge**: what ProPresenter must still confirm -- that it opens a
   document the kind wrote, shows the change, and keeps it through a save,
   in each version and format the kind writes -- is added to an open issue
   labelled `propresenter-check`, or a new one. The PR template's tick box
   says so.

## A presentation's kind

- Its variant in `StructureChange` and `StructureRequest`
  (`packages/core/src/lib/structure.ts`) and in `PlannedChange`
  (`packages/core/src/lib/planned-change.ts`), what its `view()` gives.
- A module in `packages/core/src/lib/edit-kinds/`, one more key in `kinds()`
  (`packages/core/src/lib/edit.ts`): `phase`, `resolve()`, `stale()`,
  `expect()`, `toMessage()`, `view()`, `slides()`.
- **`footprint()`**: every part of a `.pro` message it may change, and no
  more. Too little shows at once: its own writes fail the read-back. Too much
  hides a bug from `sameOutside()`.
- **`toLoro()`**: the change in a ProPresenter 22 document's own terms. A
  value set only over a plain value or nothing; a new container only as a
  copy of one the document holds, every uuid it owns told and renewed,
  refused as `newContainer` otherwise (`copySlideOps()` in
  `packages/core/src/lib/database-copy.ts`); a copied number only through Loro's JSON form
  (`editDocument()` in `packages/node/src/loro-edit.ts`), never the
  JavaScript API, which turns a whole double into an integer.
- **`check()`**, where the structure cannot show its promise (a copy holds
  what its original does): the `.pro` read-back. Its database side goes in
  `checkDatabaseEdit()`'s checks (`checkCopies()`, `checkValues()`).
- Its words: `changeWhere()` and `describeChange()` in
  `packages/core/src/lib/change-words.ts`; its marks among the slides,
  `marksOn()` in `packages/core/src/lib/change-view.ts`; `requestSite()` in
  `packages/node/src/planning.ts`, for its refusals.
- Its request: a per-file entry in plan_edits' input (`ENTRY`), listed
  under its file in `files`, with no `path` of its own, made requests by
  `inFiles()` in `packages/node/src/operations/plan-requests.ts`. Several
  slides are `slides`, ranges included, through the same helper as the
  macro changes.
- Its tick box among the slides around it (`showChanges()`), checked to
  render in `packages/mcp/src/__tests__/review-view.test.ts`. The web and
  desktop apps offer only a macro a team's rule finds missing: never offer
  them the new kind unless asked.
- Tests: a `.pro` file planned, applied, read back, and its footprint held
  (`packages/core/src/lib/__tests__/slide-structure.test.ts`,
  `footprint.test.ts`, tampering where it does not write); a database
  through `stageDatabaseEdits()`
  (`packages/node/src/__tests__/database-structure.test.ts`), every number
  of its kind, every uuid it owns renamed; the MCP server planned, asked,
  written, refused when stale
  (`packages/mcp/src/__tests__/slide-structure.test.ts`).

## A playlist kind

- Its request and change types in
  `packages/core/src/lib/playlist-change.ts`: the request names a playlist
  by uuid or path and an entry by its place and name; the change holds
  uuids alone.
- A module in `packages/core/src/lib/playlist-kinds/`, one more key in
  `KINDS` (`packages/core/src/lib/playlist-kinds.ts`): `resolve()` against
  the document as the changes before it leave it, refusing with a
  `PlaylistError`; `touches()` every playlist the person sees it change,
  which staleness is judged by (`stillSeen()`); `owns()` every node it
  makes, takes away or changes the fields of, which the read-back lets
  differ; `toMessage()` on a `.pro` document, through
  `packages/core/src/lib/operations.ts` where it has one; `expect()` on the
  model (`playlist-model.ts`) every read-back compares with; `toLoro()`, a
  new node only as a copy of one of its kind the document holds
  (`copiedFrom()` in `playlist-database.ts`), a move a tree move, a removal
  a node deleted.
- A change that needs another (made by it) says so through
  `playlistNeeds()` in `playlist-plan.ts`, so `tickedPlaylistChanges()`
  refuses it when that one is unticked.
- Its words: `said()` and `where()` in
  `packages/core/src/lib/playlist-words.ts`, the playlist as it is and as
  it would be from `viewPlaylistChanges()` (`playlist-view.ts`), sentences
  under `playlistChange` in both languages.
- Its request: a list under `playlists` in plan_edits' input (`PLAYLISTS`),
  turned into requests by `planPlaylists()` in
  `packages/node/src/playlist-planning.ts`, which finds songs, arrangements
  and media where the workspace keeps them.
- Its tick box: `playlist{n}` in the form, `PlaylistsView.tsx` on the
  review page.
- Tests: planned and refused on a document
  (`packages/core/src/lib/__tests__/playlist-plan.test.ts`), made and read
  back in a database document
  (`packages/node/src/__tests__/playlist-loro.test.ts`), and written
  through `applyPlan()` in both formats
  (`packages/node/src/__tests__/playlist-apply.test.ts`).
