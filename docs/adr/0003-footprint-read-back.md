# 3. Read a `.pro` file back whole, outside each edit's footprint

Date: 2026-12-11

## Context

Guard 4 reads a written `.pro` file back and compares it with what was
promised. Until now it compared three views of the message: every line of
every box (`verifyLines()`), every attribute range (`verifyRanges()`) and the
structure, groups, slide order, arrangements and macros (`sameStructure()`).
Anything none of those views reads was never compared: a cue's hot key or
completion time, an element's frame or opacity, the order of `cues` itself,
an action's delay, every field the views were not written for. A bug in a
kind's `toMessage()` that touched one of those would have been written and
reported as a success.

A ProPresenter 22 document already had the stronger check:
`checkDatabaseEdit()` compares the whole document after the edit with the
whole document before it plus exactly the planned operations.

## Decision

- Each edit declares its **footprint** (`EditKind.footprint()` in
  `packages/core/src/lib/edit.ts`): every part of the message it may change,
  as paths into a keyed form of the message (`keyed()` in
  `packages/core/src/lib/footprint.ts`). In that form `cues` and `cue_groups`
  are maps by uuid with their order kept under `#order` (one without a uuid
  of its own keyed by its place among those), and so are each cue's
  `actions`, so one edit's footprint does not shift when another edit adds
  or removes a cue, or an action of the same cue. A key a
  footprint takes out of a map is taken out of its order too.
  - a line: its box's `rtf_data` and the ranges of its custom attributes;
  - a group renamed: the group's name, colour and the configured group it
    links to;
  - a macro swapped: the macro fields of that action, not whether it is
    enabled;
  - a macro added: the new action;
  - a macro taken off: its action;
  - a slide moved: the `cue_identifiers` of the group it leaves and the group
    it joins;
  - a slide copied or added: the new cue, and its group's `cue_identifiers`;
  - a slide removed: its cue, and its group's `cue_identifiers`;
  - a group dropped: its entry, and the `group_identifiers` of each
    arrangement it is taken out of.
- `applyFixes()` keeps the whole message as read, before anything changes
  it, and after the existing checks requires the message read back to be
  exactly that everywhere outside the union of the footprints
  (`readsBackWhole()` in `packages/core/src/lib/read-back.ts`, through
  `sameOutside()`), every field at any depth, known to the views or not,
  every number told apart as it is (NaN, the infinities and -0 included).
- Inside its footprint each kind checks its own promise. The lines, ranges
  and structure checks do that for most; a copy also needs `check()`: a slide
  copied or added must read back as its original as that now reads, every
  uuid it owns renamed as planned (an added slide's words and ranges
  excepted, which the lines and ranges checks read), and a macro added must
  be its template action, renamed, but for the macro it names.
- A message that fails either is refused (`verifyFailed`), and the file is
  not written.

## Consequences

A `.pro` file now meets the same bar as a database document: nothing changes
that no edit said it would. A new kind of edit must say where it writes;
saying too little shows at once, since its own writes then fail the
read-back, and saying too much only widens what is left to its own checks.
The tests in `footprint.test.ts` tamper with the message between the edits
and the encoding, somewhere no view reads, and are refused.

The check costs one more `toObject()` of the message before and after, and a
second decode of the original when a copy is checked: small beside the
fidelity gate the same write already runs twice.
