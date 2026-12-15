# 4. Lean answers from the MCP server and the command line

Date: 2026-12-15

## Context

Every MCP answer, and the tool list a client is handed before its first
call, is read by a model inside a context window it pays for. Measured over
a workspace of a few hundred songs (#153), most of an answer was not news to
it: the absolute workspace folder repeated on every entry, a song's group
said on every one of its slides beside the `groups` list that already holds
it, a structural change's raw planned fields next to the sentence the person
is shown, `[]`, `""` and `null` for everything that holds nothing, the
call's own arguments said back, and the paging paragraph copied into every
tool that pages. The command line's `--json` printed the same shapes, and
`check --out` wrote a `check.json` of a third shape, its own.

## Decision

- **Grouped by file.** Whatever is about a file is said under it, once:
  a check's findings under each file's `path`, a text search's matching lines
  under each, the presentations listed under the folder they are in, a
  plan's lines and changes under each file. Why: the path is the longest
  string in most entries, and a model reads a list grouped by file the way a
  person does.
- **Relative paths, the workspace's `root` once.** A path inside the
  workspace is said relative to it, beside one `root`; read_presentation and
  every tool that takes a `path` take it back as it is. Backups, review
  folders, `out` folders and a second workspace's root stay absolute: they
  are outside the workspace, and the model passes them on as they are. Why:
  the same absolute prefix on every entry is noise, and a relative path is
  what a person names a song by.
- **Named fields, not rows; nothing that holds nothing.** Each value has its
  name, and a property that would be `null` or `[]` is left out (`lean()`
  in `packages/node/src/operations/lean.ts`); one that would be `""` is
  left out by the code that builds it, since `lean()` keeps an empty string
  (an empty line of a slide is a line). So is anything
  another field already says: a slide's group (`groups` lists its slides), a
  finding's tier where it is its rule's (`totals` gives each rule's once).
  A slide's macro keeps its uuid: the name a slide records is the one the
  macro had when the slide was given it, so only the uuid matches it to the
  configured list. Why: positional rows need a legend
  the model can lose; an absent field costs nothing, and the descriptions
  say what absence means.
- **An answer does not repeat the call.** What the model sent is not said
  back: plan_edits does not echo the text a changed line was asked to read
  (`after` is said where the server worked it out, as in a revert, and for
  an added line, whose words are what tell two added beside one line apart),
  plan_revert not the revision asked for, a rename by name not the names
  given. Why: the model has its request; saying it back doubles the answer
  and invites it to compare the two.
- **Big answers to an `out` folder; the rest inline, paged.** A tool that
  takes `out` writes its whole answer there and answers with counts and
  where; without `out`, a long list is answered a page at a time, the paging
  said once in the server's instructions rather than in every tool. Nothing
  is written to a folder unasked. Why: the lyrics stay on disk until the
  person asks for one song, and paging keeps a single answer bounded.
- **One shape on every surface.** The MCP answer, the command line's
  `--json` and what `out` writes (`check.json` among them) are the same
  shape, built by the same function (`checkResult()` for a check). Why: one
  shape is one thing to document and to test, and a script and a model read
  the same thing.
- **Shapes are replaced outright before 1.0.** A new shape replaces the old
  one in the same change; no old field is kept beside a new one. Why: no one
  depends on 0.x shapes yet, and two shapes for one answer are worse than
  one change.

None of this changes what a person sees. The confirmation form and the
review page are drawn from the stored plan, which keeps every field; only
what the model is told is trimmed. AGENTS.md's four guards are untouched.

## Consequences

`heldToShape()` in `packages/mcp/src/__tests__/connect.ts` holds every
answer of the MCP suite to these rules on every call: no `null`, `""` or
`[]`, no absolute path inside the workspace, no string the call sent said
back but a `root`, a `path`, an added line's `insert` or its words. `shapes.test.ts`
beside it holds the tool list and the server's instructions to a budget,
plan_edits to its own, the sentences that keep the
person's choices theirs word for word, and plan_edits' schema to changes
listed under their file. A change that needs a bigger budget raises it in
the same change, saying why.

A model that needs a field now left out asks for it: `details: true` on
list_presentations gives each file's size and file system date, and
filtering or sorting by use (`notUsedSince`, `usedSince`, `sort:
"lastUsed"`) gives ProPresenter's own `lastUsed` and `lastModified`. `out`
writes the same answer whole, unpaged, with nothing added: the same
options decide what it holds.
Structural changes in plan_edits' answer are their kind, the slide they are
on where there is one, and a sentence; a model that needs more reads the
presentation again, as the person's form shows them every change in full.

Every tool description is held to the same rule: it says what the tool does
and what its answer holds, once, and leaves to the schema what a field
takes. Trimming them took the tool list and the instructions from 46,901
characters to about 40,500 (#153).
