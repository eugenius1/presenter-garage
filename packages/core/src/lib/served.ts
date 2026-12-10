import { BRIDGE_GLOBAL, type DesktopBridge } from "./desktop";

/**
 * The web app served by the MCP server on 127.0.0.1, read-only: the same
 * `DesktopBridge` the desktop app's shell answers over IPC, answered over
 * HTTP instead (`packages/mcp/src/app-server.ts`).
 *
 * Only the calls that read are served. There is no route that writes, and
 * this bridge has nothing to send one with: the page is reached with a URL
 * the model holds too, so a write from it could not tell a person's choice
 * from the model's. See docs/design/mcp-served-app.md.
 */

/** The element the server marks a served page with, holding `ServedPage` as JSON. */
export const SERVED_ELEMENT = "presenter-garage-served";

/** What the server tells a page it serves. */
export interface ServedPage {
  /** The path the app is served under, `/a/<token>/`, which every call is made below. */
  base: string;
}

/** The calls the server answers, by name, each a `POST` to `<base>call/<name>`. */
export const SERVED_CALLS = [
  "pickFolder",
  "reopenLast",
  "forgetLast",
  "workspaces",
  "openWorkspace",
  "read",
  "loadTeamRules",
  "readConfiguration",
  "history",
  "revision",
  "compareRevisions",
] as const satisfies readonly (keyof DesktopBridge)[];

export type ServedCall = (typeof SERVED_CALLS)[number];

/** The header `read`'s bytes come back with their hash in. */
export const HASH_HEADER = "X-Sha256";

/** Why `applyFixes` and `showBackups` are refused here; the page never offers either. */
const NOT_SERVED = "Nothing is written from this page: ask Claude to plan the changes, and choose them on the review page it opens.";

/** A bridge answering each call with a request to the server that served the page. */
export function httpBridge(base: string, send: typeof fetch = (...args) => fetch(...args)): DesktopBridge {
  const call = async (name: ServedCall, args: unknown[]) => {
    const response = await send(`${base}call/${name}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(args),
    });
    if (!response.ok) throw new Error((await response.text()) || `${name} failed (${response.status})`);
    return response;
  };
  const json = async <T>(name: ServedCall, ...args: unknown[]) => (await (await call(name, args)).json()) as T;
  type Bridge = DesktopBridge;
  return {
    readOnly: true,
    pickFolder: () => json<Awaited<ReturnType<Bridge["pickFolder"]>>>("pickFolder"),
    reopenLast: () => json<Awaited<ReturnType<Bridge["reopenLast"]>>>("reopenLast"),
    forgetLast: async () => void (await call("forgetLast", [])),
    workspaces: () => json<Awaited<ReturnType<Bridge["workspaces"]>>>("workspaces"),
    openWorkspace: (root) => json<Awaited<ReturnType<Bridge["openWorkspace"]>>>("openWorkspace", root),
    async read(path) {
      const response = await call("read", [path]);
      const sha256 = response.headers.get(HASH_HEADER);
      // Empty is a hash too: a workspace document whose snapshot was stored without one (`readWithHash()`).
      if (sha256 === null) throw new Error(`${path} came back without its hash.`);
      return { bytes: new Uint8Array(await response.arrayBuffer()), sha256 };
    },
    loadTeamRules: () => json<Awaited<ReturnType<Bridge["loadTeamRules"]>>>("loadTeamRules"),
    readConfiguration: () => json<Awaited<ReturnType<Bridge["readConfiguration"]>>>("readConfiguration"),
    history: (path) => json<Awaited<ReturnType<Bridge["history"]>>>("history", path),
    revision: (path, id) => json<Awaited<ReturnType<Bridge["revision"]>>>("revision", path, id),
    compareRevisions: (path, from, to) => json<Awaited<ReturnType<Bridge["compareRevisions"]>>>("compareRevisions", path, from, to),
    applyFixes: () => Promise.reject(new Error(NOT_SERVED)),
    showBackups: () => Promise.reject(new Error(NOT_SERVED)),
  };
}

/**
 * Put the HTTP bridge where `desktopBridge()` finds it, when the server
 * marked this page as one it serves. Run before the app first renders.
 */
export function installServedBridge(doc: Pick<Document, "getElementById"> = document): boolean {
  const marked = doc.getElementById(SERVED_ELEMENT)?.textContent;
  if (!marked) return false;
  const { base } = JSON.parse(marked) as ServedPage;
  // A path on this server and nothing else: never another host, `//host/` included.
  if (typeof base !== "string" || !/^\/a\/[\w-]+\/$/.test(base)) return false;
  (globalThis as Record<string, unknown>)[BRIDGE_GLOBAL] = httpBridge(base);
  return true;
}
