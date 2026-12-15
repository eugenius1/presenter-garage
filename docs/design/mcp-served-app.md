# The app, served by the MCP server

A design for bringing the desktop app's features into the MCP server by
serving pages, every page drawn with the same React components. Agreed on
2026-12-09, and built in two steps:

1. **This note, and the review page as a shared React view.** Built.
2. **The MCP server serving the app, read-only.** Built, as set out
   under *The served app*.

The four guards, and where each surface keeps them, are in
[AGENTS.md](../../AGENTS.md). The review page and its threat model are in
[guard3-review-file.md](guard3-review-file.md).

## Why

- **Two ways to draw one thing.** The web app draws a finding among the
  slides around it in React (`FindingsCard.tsx`). The MCP server's review
  page drew a planned change the same way in hand-built DOM
  (`review-page.ts`). Every change to how a change looks had to be made
  twice, and the two had already drifted: the page had its own colours,
  its own dark mode and no French.
- **The desktop app has to be installed.** Someone who uses Presenter
  Garage through Claude already runs the MCP server, which already has a
  loopback server and reads the workspace through `packages/node`, the code
  the desktop app's shell uses. A browser pointed at that server is the
  desktop app without Electron, ProPresenter 22 workspaces included,
  which the browser alone cannot read.
- **The model cannot see what the person sees.** A person who wants to look
  at the findings, a song's history or a comparison side by side should not
  have to ask the model to describe them, line by line, through its
  provider.

## Where the shared code lives

In a new private package, `packages/ui` (`@presenter-garage/ui`): React,
the stylesheet, and the components more than one surface draws.

| What | Was | Now |
| --- | --- | --- |
| The translation provider and `useI18n()` | `apps/web/src/i18n/provider.tsx` | `packages/ui/src/i18n.tsx` (re-exported by the web app's `i18n/index.ts`), with a `lang` to fix the language |
| Light and dark | `apps/web/src/theme.ts` | `packages/ui/src/theme.ts` |
| The stylesheet | `apps/web/src/styles.css` | `packages/ui/src/styles.css` |
| A slide among those around a change, a line as it reads and what it becomes | Inline in `FindingsCard.tsx`, and again in `review-page.ts` | `packages/ui/src/slides.tsx`, used by both |
| The review page | `packages/mcp/src/review-page.ts`, DOM built by hand | `packages/ui/src/review/` |
| The review's data, as the page reads it | `packages/mcp/src/review-view.ts` | Its shape in `packages/core/src/lib/review-data.ts`; `review-view.ts` still builds it |

**Why a package, not exports from the web app.** The MCP server may import
only what `packages/` holds, and `packages/mcp/src/__tests__/workspace.test.ts`
fails if it reaches into `apps/`. A package is also where the next surface
(the served app, or the desktop app opening a review folder) finds the
pieces without importing a whole app. The rule that each of `core`, `node`,
`ui` and `mcp` imports only what its `package.json` declares now covers
`ui` too.

**Why not `core`.** `core` has no UI and is typechecked without the DOM's
React types; the command line and the MCP server import it whole.

**Why the data's shape is in `core`.** As with `desktop.ts`: the server
that builds it and the page that draws it agree on one contract, and the
page imports nothing that needs Node. `MAX_NOTE` moved there with it.

## The review page as a shared view

- **Built into one file.** `packages/ui/vite.page.ts` builds
  `src/review/index.html` with Vite and inlines its script and stylesheet,
  so the page is one HTML file. Anything else the build would emit -- a
  split chunk, an asset -- fails it. The snapshot, `review.html`, is that
  file with the review's data inside it, and opens from the disk.
- **Carried in the server as a string.** `reviewPage()` in the same file is
  a Vite plugin that `packages/mcp/vite.config.ts` uses. It builds the page
  and puts it in place of `packages/ui/src/review/built.ts`, a stand-in
  that throws if imported any other way. So the server's bundle stays the
  one file the npm package and the extension ship, and the suite, which
  runs through the same config, serves the page as shipped.
- **The nonce.** Every `<script>` and `<style>` of the built page carries a
  placeholder nonce (`PAGE_NONCE`), and the server puts its own in for each
  response, so the Content-Security-Policy is unchanged:
  `script-src 'nonce-…'; style-src 'nonce-…'`. The placeholder goes on
  the page's own tags before the code is inlined, so a `<script>` inside
  React's code is never touched.
- **Size.** The page is 324 KB, 100 KB gzipped: React, the stylesheet and
  both dictionaries. That is 4.5% of the server's bundle (7.2 MB, most of
  it Loro's WebAssembly, 2.3 MB gzipped) and of the extension. Preact would
  have saved most of React's share, at the cost of a second renderer under
  components the web app renders with React, and was not worth it.
- **The reader's language.** The page speaks the browser's language
  (`detectLanguage()`, as the web app starts in), with nothing to switch
  and nothing stored. The server sends each change as data, never words
  (`PlannedChange` and a line's structured `LineChange`), and the page says
  it from core's dictionaries through `change-words.ts`, the code the
  confirmation form says it with; the form speaks the language the model
  names in `plan_edits`' `lang`, or else this computer's. Only how
  each change reads differs: which are offered, and which are written, do
  not. What the model reads stays English.
- **Behaviour kept.** Each of these is held by a test, in
  `packages/ui/src/review/__tests__/` or
  `packages/mcp/src/__tests__/review.test.ts`:
  - Every text is set as text. React never sets markup from a string here,
    and a test fails on `innerHTML` or `dangerouslySetInnerHTML` in the
    page's source.
  - One tick box per change, all ticked to start, with select and deselect
    all, on the page and per presentation.
  - A one-line note per change, up to `MAX_NOTE`.
  - The Cloud warning and the reminder to close ProPresenter.
  - A save half a second after the last change, or at once when the page
    loses focus or is hidden. One save at a time. A failed save stops the
    page and says so (`saving.ts`).
  - The page fetches `review.json` on load, which is when the server
    records that it was shown (`markShown()`).
  - The server's token and `Host` check, unchanged (`review-server.ts`).

## The served app

### What the server serves

A loopback server (`app-server.ts`) serves the web app, behind a random
token in the path and the same `Host` check as a review, at
`http://127.0.0.1:<port>/a/<token>/`. The two servers share `loopback.ts`,
which keeps the check, the headers, the JSON-only rule for what a page
sends and the error handling in one place; each has its own port and its
own tokens, so neither page's URL opens the other. Like the review page, it is the web
app's build made into one file by `singleFile()` and carried in the
server's bundle as a string, so the npm package stays one file. The build
runs from `packages/mcp/vite.config.ts`, as the review page's does; a
config file is not one of the sources the import rule checks, and nothing
in `packages/mcp/src` imports `apps/`.

The web app's service worker is not registered there: a worker on a port
that changes every run would only pile up. Its favicon is left out, since
it would be a second file.

The page's Content-Security-Policy is the review page's, with one
addition: `'unsafe-eval'`. protobuf.js builds its decoders with
`Function`, and without it every presentation fails to read (checked in a
browser: "Evaluating a string as JavaScript violates the following
Content Security Policy directive"). Nothing else on the page evaluates a
string, and the nonce still keeps out any script the page did not ship
with. The review page does not decode, and keeps the stricter policy.

### How the page talks to the server

Through `DesktopBridge` (`packages/core/src/lib/desktop.ts`), the contract
the Electron shell answers over IPC (`apps/desktop/src/channels.ts`,
`handlers.ts`). An HTTP version of it, `httpBridge(base)`, lives in `core`
beside it (`served.ts`) and uses only `fetch`. The server marks the page it
serves with a JSON element naming the base path, and the web app's entry
calls `installServedBridge()` before its first render, which puts the
bridge where `desktopBridge()` finds it, and only for a base of the form
`/a/<token>/`. Each call is a `POST` of JSON to
`/a/<token>/call/<name>`, answered with JSON, except `read`, whose bytes
come back as they are with the hash in a header. A call not on the list is
answered 404 (Not Found). The bridge is made from that list
(`SERVED_CALLS`), `read` the one call written out by hand; every other call
`DesktopBridge` has is refused without sending anything, and a call added to
it does not compile until it is either served or refused. The list itself is
kept by hand, never worked out from the shell's channels less the ones that
write, so a new call is refused until someone decides it only reads.

The server answers each call with the same `packages/node` code the shell
uses. The read-only half of `createHandlers()` moved from
`apps/desktop/src/handlers.ts` into `packages/node/src/folder-reads.ts`
(`describeFolder()` and `folderReads()`), and both the shell and the
server call it. The rest -- the folder dialog, Finder, remembering the
last folder, writing -- stays in the shell.

| Call | Served | How |
| --- | --- | --- |
| `pickFolder` | Stand-in | No dialog: there is no person at the server's end to answer one, and a page that could name any folder would read whatever the model asked it to. It answers the workspace the MCP server's session has open, its presentations walked again: a client root, ProPresenter's own, or one the person approved through `switch_workspace`. Opening another is `switch_workspace`'s, asked by elicitation. |
| `reopenLast` | Stand-in | The same workspace, so the page opens on it. |
| `forgetLast` | Stand-in | Forgets nothing on the server; the page closes the folder. |
| `workspaces` | Stand-in | None: the page opens the server's workspace itself, and a list would offer what only `switch_workspace` can open. |
| `openWorkspace` | Refused | Opening another workspace is `switch_workspace`'s. |
| `read` | Yes | Only files the open workspace listed, resolved again inside it, and refused once the server has opened another workspace since the page read this one. |
| `loadTeamRules` | Yes | Read only. |
| `readConfiguration` | Yes | Read only. |
| `history`, `revision`, `compareRevisions` | Yes | Read only, a ProPresenter 22 workspace's. |
| `showBackups` | No | It opens a folder in the file manager of the server's computer, and this page makes no backups. |
| `applyFixes` | **No** | See *Writing*. |

The bridge says it is served (`readOnly: true` on it), and
`folderAccess()` answers `served` for it. The button that changes folder
reads the server's workspace again instead. Where the desktop app offers
the write button, the served app says how changes are made instead: ask
Claude to plan them, with `review`, and choose them on the review page it
opens.

### Opening it

A new tool, `open_app` (`app-tool.ts`), read-only, serves the app and
opens it as `open_review` opens a review (`showPage()` in `show-page.ts`,
shared by both): through URL elicitation where the client declares
`elicitation.url`, in the system's browser where it does not
(`openInBrowser()`, which refuses any URL but the server's own `/r/` and
`/a/` pages), and with the URL in the answer in case nothing opened. It is offered with
`--workspace-read-only` too, and added to `manifest.json`'s tool list.

## Writing

This is the part that decides the design.

**What holds today:**

- The review page's URL, token included, is returned to the model (`url`
  in `packages/mcp/src/review-tools.ts`), so that a person whose client
  opened nothing can still be given it.
- Anything on the machine can reach `127.0.0.1`. The token and the `Host`
  check keep out other websites in the person's browser, nothing more.
- The agent has a shell. It can read files and processes, and so the
  server's state, and call the port with any header it likes.

So an `applyFixes` route over HTTP would be a route the model can call. It
could choose the lines and write them by itself, with no person in the
loop. That breaks guard 3: *a person saw every change and chose it*. The
review page's saves already accept that a model posting to the page is
taken as the person, but only for choices. A write from those choices
still goes through `apply_edits`, which asks the person through
their client where it can, and which the person sees the model call.

**Decision: no route over HTTP writes a ProPresenter file.** The served
app reads. Writes keep the path they have:

1. The model plans the changes with `plan_edits` and `review`.
2. The person chooses on the review page, which saves to the review
   folder.
3. `apply_edits` writes what they chose, asking them to confirm the
   set through elicitation where the client can ask.

The review page's own routes write only into the review folder: the
choices, and the read-only snapshot. Neither is a ProPresenter file, and
both are as they were.

**What would have to hold before a write route could ever be added.** All
of these, together:

1. **The route only proposes.** It never writes on its own word. What it
   sends becomes a plan, as `plan_edits` makes one, and the write is
   `apply_edits`'s, through `applyPlan()`: one write path, with
   guards 1, 2 and 4 exactly as they are.
2. **A person confirms it outside the model's reach.** The server asks
   through the client's form elicitation, which the model cannot answer,
   naming what would be written as `summaryRequest()` does. Where the
   client cannot ask, the route writes nothing. The saved-choices exception
   that reviews have does not extend to it.
3. **The confirmation shows what the person chose.** Every change, as it
   is and as it would be, or a count per presentation that the page itself
   showed them, so a model that swapped the lines cannot pass.
4. **The model hears of it.** A write the person started from the page
   reaches the model in the conversation, as a tool result or a
   notification, so it does not plan against a workspace it believes
   unchanged.
5. **AGENTS.md gets a column for it** before it is merged, with how it
   keeps each guard, and the threat model in
   [guard3-review-file.md](guard3-review-file.md) is extended to it.

Even then the route would add only a button that saves the person a
sentence to the model. That is why it is not built.

## Rejected options

- **Exporting the components from the web app.** The MCP server cannot
  import from `apps/` (see *Where the shared code lives*).
- **Keeping the hand-built page.** Two copies of how a change is drawn, as
  in *Why*.
- **Shipping the page as files beside the server.** The npm package is one
  file with no dependencies, which is what lets `npx` start it with nothing
  to install. A string in that file keeps it so.
- **Preact for the page.** See *Size*.
- **A write route behind a second secret** -- a cookie the model never
  sees, a key it cannot read. Each falls to an agent with a shell, as
  [guard3-review-file.md](guard3-review-file.md) found for the choices.
- **Serving the app through the desktop app.** It has to be installed and
  running; the MCP server is already running when the person talks to
  Claude.

## Open questions

- **Size of the served app.** Measured: the web app's one file is 680 KB,
  and the server's bundle goes from 7.25 MB to 7.97 MB. Kept as a string,
  so the package stays one file; a second file is the way out if it grows.
- **The desktop app opening a review folder,** as the old note asked. The
  view is now in `packages/ui`, so it is a page of the desktop app away.
- **A link from the app to a review.** The two are served on separate
  ports with separate tokens, so the app cannot link to a review without
  carrying that review's token in the link.
