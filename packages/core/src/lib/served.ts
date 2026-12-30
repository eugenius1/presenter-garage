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

/** Every call a `DesktopBridge` makes, `readOnly` being a flag rather than a call. */
export type BridgeCall = Exclude<keyof DesktopBridge, "readOnly">;

/**
 * The calls the server answers, by name, each a `POST` to `<base>call/<name>`.
 *
 * Kept by hand, never worked out from the desktop's channels less the ones
 * that write: a call added to the bridge is then refused here until someone
 * decides it only reads, rather than served because nobody listed it as a
 * write.
 */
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
] as const satisfies readonly BridgeCall[];

export type ServedCall = (typeof SERVED_CALLS)[number];

/** Every call the bridge has that is not served, each answered with `NOT_SERVED` and never sent. */
export type RefusedCall = Exclude<BridgeCall, ServedCall>;

/** The header `read`'s bytes come back with their hash in. */
export const HASH_HEADER = "X-Sha256";

/** Why a call that is not served is refused; the page never offers one. */
export const NOT_SERVED = "Nothing is written from this page: ask Claude to plan the changes, and choose them on the review page it opens.";

/** The refusals, one to a call the bridge has and the server does not answer: a call added to the bridge fails to compile until it is listed here or served. */
const REFUSED: Record<RefusedCall, () => Promise<never>> = {
  applyFixes: () => Promise.reject(new Error(NOT_SERVED)),
  showBackups: () => Promise.reject(new Error(NOT_SERVED)),
  // A stopped run is the desktop app's and the review page's to offer: this page reads none, and finishes none.
  stoppedRun: () => Promise.reject(new Error(NOT_SERVED)),
  recover: () => Promise.reject(new Error(NOT_SERVED)),
  closeStoppedRun: () => Promise.reject(new Error(NOT_SERVED)),
};

/** The calls this bridge refuses without sending anything. */
export const REFUSED_CALLS = Object.keys(REFUSED) as RefusedCall[];

/**
 * A bridge answering each call with a request to the server that served the
 * page: every served call but `read` sends its arguments and answers the
 * JSON that comes back, `read` answers bytes and the hash beside them, and
 * every other call is refused.
 */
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
  // Each sends its arguments as it is given them: every caller calls one with exactly its parameters.
  const served = Object.fromEntries(
    SERVED_CALLS.filter((name) => name !== "read").map((name) => [name, async (...args: unknown[]) => (await call(name, args)).json()]),
  ) as unknown as Omit<Pick<DesktopBridge, ServedCall>, "read">;
  return {
    readOnly: true,
    ...served,
    async read(path) {
      const response = await call("read", [path]);
      const sha256 = response.headers.get(HASH_HEADER);
      // Empty is a hash too: a database document whose snapshot was stored without one (`readWithHash()`).
      if (sha256 === null) throw new Error(`${path} came back without its hash.`);
      return { bytes: new Uint8Array(await response.arrayBuffer()), sha256 };
    },
    ...REFUSED,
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
