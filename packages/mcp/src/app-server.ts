import type { DesktopBridge, NativeFolder } from "@presenter-garage/core/lib/desktop";
import { HASH_HEADER, SERVED_CALLS, SERVED_ELEMENT, type ServedCall, type ServedPage } from "@presenter-garage/core/lib/served";
import { describeFolder, folderReads, type OpenFolder } from "@presenter-garage/node/folder-reads";
import { UserError } from "@presenter-garage/node/workspace";
import page, { PAGE_NONCE } from "./app-built";
import type { WorkspaceHolder } from "./workspace-holder";
import { loopback, newToken, readJson, servePage } from "./loopback";

/**
 * The web app, served read-only on the MCP server's own loopback server
 * (`loopback.ts`) at `/a/<token>/`, reading the workspace the server has open
 * through the same `DesktopBridge` the desktop app's shell answers, over
 * HTTP (`packages/core/src/lib/served.ts`).
 *
 * Only the calls that read are answered, through `folderReads()`, which the
 * shell uses too. There is no route that writes: the model is handed this
 * page's URL and has a shell, so anything the page could send, it could
 * send, and no ProPresenter file may be written on a choice that could be
 * the model's. Changes go through a review, whose page asks a person. See
 * docs/design/mcp-served-app.md.
 */

const OTHER_WORKSPACE = "The workspace Claude has open has changed since this page read it. Read it again.";

/** What a call sends: a few strings. */
const MAX_BODY = 64 * 1024;

export interface AppHost {
  /** Serve the app, answering the URL it is at. */
  serve(): Promise<string>;
  close(): Promise<void>;
}

export function appHost(workspace: WorkspaceHolder, options: { rulesDirs?: readonly string[] } = {}): AppHost {
  const token = newToken();
  const base = `/a/${token}/`;
  /** The workspace as the page was last told of it, with the root the server had open then. */
  let shown: { root: string; open: OpenFolder } | undefined;
  /** Bumped by every open: an open overtaken while it walked the workspace leaves `shown` alone. */
  let generation = 0;

  /** Open the workspace the server has open now, whichever it is: the page never names one. */
  async function openServed(): Promise<NativeFolder> {
    const mine = ++generation;
    const { root } = await workspace.get();
    const { folder, open } = await describeFolder(root);
    if (mine !== generation) throw new UserError(`${root} was read again while it was opening.`);
    // `use_library` while the walk ran: its listing is of a workspace no longer open, and every read of it would be refused.
    if ((await workspace.get()).root !== root) throw new UserError(OTHER_WORKSPACE);
    shown = { root, open };
    return folder;
  }

  const reads = folderReads(
    async () => {
      // A workspace opened since, through `use_library` or the client's roots, is not the one the page shows.
      const { root } = await workspace.get();
      if (!shown || shown.root !== root) throw new UserError(OTHER_WORKSPACE);
      return shown.open;
    },
    { rulesDirs: options.rulesDirs ?? [] }
  );

  const bridge: Pick<DesktopBridge, ServedCall> = {
    ...reads,
    pickFolder: openServed,
    reopenLast: openServed,
    // Nothing to forget: the page never names a workspace, and the next open is of the one open then. What
    // was shown stays, as every tab of the page shares it: one tab closing its folder closes none of another's.
    forgetLast: async () => {},
    // Only the workspace open, which the page opens itself; another is `use_library`'s, asked of the person.
    workspaces: async () => [],
    openWorkspace: () => Promise.reject(new UserError("Opening another workspace is Claude's: ask it to, with use_library.")),
  };

  /** The built app, marked as served so it installs the HTTP bridge, its favicon left out: it would be a second file. */
  const app = (nonce: string) => {
    const html = page.replaceAll(PAGE_NONCE, nonce).replace(/<link rel="icon"[^>]*>\s*/, "");
    const served: ServedPage = { base };
    const at = html.indexOf("<body>") + "<body>".length;
    return `${html.slice(0, at)}\n<script type="application/json" id="${SERVED_ELEMENT}">${JSON.stringify(served)}</script>${html.slice(at)}`;
  };

  const server = loopback(async ({ request, send, segments, fromPage }) => {
    const [a, given, ...rest] = segments;
    if (a !== "a" || given !== token) return send(404, "No such page.");

    // The app's own paths, one per tool, each the app itself: it routes by the path.
    if (request.method === "GET" && rest.length === 1 && /^[a-z-]*$/.test(rest[0])) {
      // protobuf.js builds its decoders with `Function`, and reads nothing without: every presentation
      // fails with a CSP error. Nothing else here evaluates a string, and the nonce still keeps out
      // any script the page did not ship with.
      return servePage(send, app, { evalScripts: true });
    }
    const [call, name, ...more] = rest;
    if (request.method !== "POST" || call !== "call" || more.length > 0) return send(405, "Not something this page does.");
    if (!(SERVED_CALLS as readonly string[]).includes(name)) return send(404, "Not a call this page can make.");
    if (!fromPage()) return;
    const sent = await readJson(request, send, MAX_BODY);
    if (!sent) return;
    if (!Array.isArray(sent.value)) return send(400, "A call's arguments are sent as a list.");
    const answer: unknown = await (bridge[name as ServedCall] as (...args: unknown[]) => Promise<unknown>)(...sent.value);
    if (name === "read") {
      const { bytes, sha256 } = answer as Awaited<ReturnType<DesktopBridge["read"]>>;
      return send(200, bytes, "application/octet-stream", { [HASH_HEADER]: sha256 });
    }
    return send(200, JSON.stringify(answer ?? null), "application/json");
  }, "The workspace could not be read.");

  return {
    serve: async () => `${await server.origin()}${base}`,
    close: server.close,
  };
}
