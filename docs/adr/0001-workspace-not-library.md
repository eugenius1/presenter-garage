# 1. "Workspace" for what the tools open; "library" only for ProPresenter's own

Date: 2026-12-11

## Context

The code, the tools and the docs called everything one ProPresenter keeps a
"library": a ProPresenter 7 folder such as `Documents/ProPresenter`, and later
a ProPresenter 22 workspace. ProPresenter already uses that word for
something smaller: one named folder of presentations under `Libraries/`, such
as `Default`, which a team's rules can be kept to. The media bin's code called
the media bin a library too. One word meant three things, and the one
ProPresenter's own users know was the one used least.

ProPresenter 22 replaced the ProPresenter 7 folder with a workspace: the same
role, kept in a database rather than files.

## Decision

- **Workspace** is everything one ProPresenter keeps, and what the tools open.
  It is of one of two kinds: a **folder** (ProPresenter 7) or a **database**
  (ProPresenter 22).
- **Library** means only ProPresenter's own Library.
- The **media bin** is called that, never a library.
- Code specific to ProPresenter 22's store says **database**
  (`database-write.ts`, `stageDatabaseEdits()`, `Database`); text for a person
  says "ProPresenter 22 workspace" where the version matters.
- `LibraryError`, whose message is meant for the person, becomes `UserError`,
  since it was never about libraries. That rename lands in the change after
  this one, with the rest of the code for what the tools open.

The MCP tools' and the command line's own names (`use_library`,
`current_library`, ...) are left for the change that redraws those interfaces,
so each is renamed once. That change is the operations catalogue
(`packages/node/src/operations/`), which named them `switch_workspace`,
`read_workspace` and so on.

## Consequences

"Workspace" now means more than ProPresenter 22's own word does: a
ProPresenter 7 folder is a workspace here. Where a sentence is about one kind
only, it says which.
