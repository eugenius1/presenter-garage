---
name: add-edit-kind
description: Add a new kind of change to slides (a structural edit plan_edits can plan and apply_edits can write), in both file formats, under AGENTS.md's four guards. Use when asked to add, support or plan a new kind of edit, change or operation on a presentation's slides, groups, macros or looks.
---

# Adding a kind of edit

A kind of edit is one module behind the seam [ADR 0002](../../../docs/adr/0002-edit-kinds.md)
describes. Read it, [ADR 0003](../../../docs/adr/0003-footprint-read-back.md) on
footprints and [ADR 0004](../../../docs/adr/0004-mcp-payloads.md) on what the
model is told, then AGENTS.md's four guards. A new kind writes through the
same `applyFixes()`, `stageDatabaseEdits()` and `applyPlan()` as every other:
never a path beside them. If it seems to need one, stop and ask.

Work through every step below. The compiler names most of what is missing
once the kind is in the registry; the steps it cannot name are marked.

## 1. The kind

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

## 2. Its words, in English and French

- `changeWhere()` and `describeChange()` in
  `packages/core/src/lib/change-words.ts`, with their sentences in both
  `packages/core/src/i18n/en.ts` and `fr.ts`. The `summary` is what the
  model is told of it and the first line of the person's form, so it must
  say the change whole on its own.
- Its marks among the slides: `marksOn()` in
  `packages/core/src/lib/change-view.ts`.
- `requestSite()` in `packages/node/src/planning.ts`, for its refusals.

## 3. How the model asks for it (not checked by the compiler)

- A per-file entry in plan_edits' input (`ENTRY` in
  `packages/node/src/operations/plan-ops.ts`), listed under its file in
  `files`, with no `path` of its own, made requests by `inFiles()` in
  `packages/node/src/operations/plan-requests.ts`. Several slides are
  `slides`, ranges included, through the same helper as the macro changes.
- One sentence in plan_edits' description saying what it does and how its
  entry names things. Keep the tool list inside `BUDGET` in
  `packages/mcp/src/__tests__/shapes.test.ts`: raise it only in the same
  change, saying why.
- What the model is told of it is `n`, `kind`, its `slideIndex` if it has
  one, and the `summary` (`planView()` in `packages/node/src/planning.ts`). Do not add its fields to
  the answer: the person's form and the review page read the stored plan.

## 4. The person sees it (guard 3)

- The confirmation form: one tick box, the change as it is and as it would
  be, among the slides around it (`showChanges()` in
  `packages/core/src/lib/change-view.ts`), in both languages.
- The review page, `packages/ui/src/review/ReviewView.tsx`: shown, ticked
  and noted like every other change. Check it renders, in
  `packages/mcp/src/__tests__/review-view.test.ts`.
- The web and desktop apps offer only a macro a team's rule finds missing:
  never offer them the new kind unless asked.

## 5. Tests, in both formats

- A `.pro` file: planned, applied, read back, and its footprint held
  (`packages/core/src/lib/__tests__/slide-structure.test.ts`,
  `footprint.test.ts`, tampering where it does not write).
- A ProPresenter 22 database: the same through `stageDatabaseEdits()`
  (`packages/node/src/__tests__/database-structure.test.ts`), every number
  of its kind, every uuid it owns renamed.
- Through the MCP server: planned, asked, written, refused when stale
  (`packages/mcp/src/__tests__/slide-structure.test.ts`); every answer is
  held to ADR 0004 by `heldToShape()` on the way.
- `npm run check`.

## 6. AGENTS.md

- Its guards table, every column the kind touches: how guard 1 checks it
  on each format, how guard 3 shows it, and how guard 4 reads it back.
- The paragraph listing what `plan_edits` plans: its name as the entry,
  its kind the singular.
- Every function AGENTS.md names keeps its name, or is renamed there in the
  same change.

## 7. At merge

What ProPresenter must still confirm -- that it opens a file the kind
wrote, shows the change, and keeps it through a save, in each version and
format the kind writes -- is added to an open issue labelled
`propresenter-check`, or a new one. The PR template's tick box says so.
