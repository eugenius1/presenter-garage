import { randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { Opened } from "@presenter-garage/node/operations/catalogue";
import { CONFIRM_TIMEOUT_MS } from "./answer";

/**
 * Put one of the server's loopback pages in front of the person: through
 * URL elicitation where their client declares it, in the system's browser
 * (`openUrl`) where it does not, or where it says it can and then cannot.
 *
 * A client's `decline` is `notOpened`, never the person's no: a client can
 * decline without showing them anything, and a person who did decline can
 * still be given the URL.
 */
export async function showPage(
  server: McpServer,
  url: string,
  message: string,
  openUrl: (url: string) => Promise<boolean>,
  signal: AbortSignal
): Promise<Opened> {
  if (server.server.getClientCapabilities()?.elicitation?.url) {
    try {
      const reply = await server.server.elicitInput(
        { mode: "url", message, url, elicitationId: randomUUID() },
        { timeout: CONFIRM_TIMEOUT_MS, signal }
      );
      return reply.action === "accept" ? "client" : "notOpened";
    } catch (e) {
      // A client that gave up on the call wants nothing opened behind it.
      if (signal.aborted) throw e;
      // A client that says it can and then cannot: the browser, as for one that never said.
    }
  }
  // Nor for one that gave up while the page was made ready.
  signal.throwIfAborted();
  return (await openUrl(url)) ? "browser" : "notOpened";
}

/** What to do once a page was or was not opened, said for the model. */
export function nextAfter(opened: Opened, done: string): string {
  return opened === "notOpened"
    ? "The page could not be put in front of the person here (their client may not have shown it): give them `url` to open in their browser."
    : done;
}
