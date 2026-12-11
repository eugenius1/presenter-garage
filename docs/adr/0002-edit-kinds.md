# 2. One list of edits, each kind in its own module

Date: 2026-12-11

## Context

A plan kept a file's changes in two lists: `PlannedFile.lines[]`, the lines
of text, and `PlannedFile.changes[]`, the structural changes. Each had its own
numbering pass, its own way through `applyFixes()`, `stageDatabaseEdits()`,
the confirmation form and the review page, and each new structural kind was a
`case` added to half a dozen `switch`es: staleness and what it expects in
`structure-apply.ts`, its planning in `structure-plan.ts`, its Loro form in
`database-structure.ts` or `database-copy.ts`, what a plan reports of it in
`planning.ts`, the slides it touches in `structure.ts`. Missing one compiled,
since each `switch` had a default, and was found, if at all, by a test.

The next kinds to come are field sets: one value somewhere in a slide's
message, which the person sees and ticks like any other change. They would
have been a third list, or another round of `case`s.

## Decision

- A file's edits are one list, `PlannedFile.edits[]`, of `Edit = LineFix |
  StructureChange` (`packages/core/src/lib/edit.ts`), each with its own tick
  number. A line of text stays addressed by box and line: it is one kind of
  edit among the others, not rewritten as a path.
- Each kind is a module in `packages/core/src/lib/edit-kinds/`, behind an
  internal seam, `EditKind` and `StructureKind`:
  - `resolve(request, at)`: the change, planned from the message as read
    (or, for a group dropped, a function of the structure the other changes
    leave);
  - `stale(structure, change)` and `expect(structure, change)`: whether the
    file as read now still holds what the change was planned on, and the
    structure it leaves;
  - `toMessage(raw, change)`: the change made on a `.pro` file's message;
  - `toLoro(change, at)`: the change in a ProPresenter 22 document's own
    terms, the values and operations `stageDatabaseEdits()` carries out;
  - `view(n, change)`: what a plan reports of it, the data the confirmation
    form and the review page render;
  - `slides(change)`, the slides it touches, and `footprint(change, at)`,
    where in the message it may write ([ADR 0003](0003-footprint-read-back.md)).
- The registry (`kinds()` in `edit.ts`) is typed by every `StructureChange`
  kind, so a kind without a module, or a module missing one of these, does
  not compile.
- `applyFixes()`, `planDatabaseEdit()`, `rehearseDatabaseEdit()` and
  `checkDatabaseEdit()` take one `Edit[]`. They split it where text and
  structure are still handled apart (text through `fixes.ts`'s line
  machinery, before the structure is made) and otherwise ask each change's
  kind. `applyPlan()` takes the whole `Plan` and the numbers the person
  ticked, and hands each file's ticked edits, in that one list, to them.
- What each surface shows, and where, is unchanged. Only the data feeding it
  moved: `planView()` still reports `lines` and `changes` apart.

### How a field set would land

No field-set kind is added now, to keep a kind nobody can use out of the
write paths. When one is wanted, it is one more module, with these
constraints:

- **Addressed by uuid, never by position.** A path is anchored on uuids the
  message holds: a cue, then an action in it, then an element in its slide
  (`cue → action → element → field`), never `cues[3]`. A position moves when
  another change in the same plan moves a slide; a uuid does not.
- **A value before and a value after.** `stale()` refuses when the field no
  longer holds the value before; the read-back checks it holds the value
  after. Its `footprint()` is exactly that one field.
- **A protobuf path resolved to a Loro path, refusing anything ambiguous.**
  The resolver walks the conversion's map from the document to the message
  (`presentationFromDatabase()`), and refuses (`documentShape`) a field the
  conversion builds from more than one place, renames, or does not read.
- **Scalars first.** Only fields that already hold a scalar in the snapshot:
  no field set creates a container, so none needs `newContainer`'s cases.
- **Integer or double from the schema.** A number's kind comes from the
  `.proto` field's type, not from the JavaScript value, and a double is
  written through Loro's JSON form, the one route that keeps a whole double a
  double (`editDocument()` in `packages/node/src/loro-edit.ts`).
- **Guard 3 as for any change.** The person sees the field as it is and as it
  would be, one tick box, before anything is written.

## Consequences

A new kind is one file, its variant in `StructureChange` and in
`StructureRequest` (`packages/core/src/lib/structure.ts`) and in
`PlannedChange` (`planned-change.ts`, what its `view()` gives), and one line
in the registry, whose keys come from `StructureChange`; the compiler names
every method it still lacks, and every switch over the kinds that has no
case for it (`changeWhere()` and `describeChange()` in
`packages/core/src/lib/change-words.ts`, with their sentences in both
dictionaries, the marks on a slide in `marksOn()` in
`packages/core/src/lib/change-view.ts`, `requestSite()` in
`packages/node/src/planning.ts`). For the model to ask for it,
`plan_slide_edits` also needs a field for it in its input schema, mapped to
its request (`packages/mcp/src/edits.ts`): nothing makes that one fail to
compile. The four guards are untouched: every kind goes
through the same `applyFixes()`, `stageDatabaseEdits()` and `applyPlan()`.

The seam is internal. The MCP tools and the review page still speak of
lines and changes (a plan written to disk, `plan.json`, now holds `edits`); drawing those together is later work,
each after its own design round.
