import { randomUUID } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { CONFIRM_TIMEOUT_MS } from "./answer";

/** How a page reached the person: through their client, in the browser, or not at all. */
export type Shown = "client" | "browser" | "declined" | "notOpened";

/**
 * Put one of the server's loopback pages in front of the person: through
 * URL elicitation where their client declares it, in the system's browser
 * (`openUrl`) where it does not, or where it says it can and then cannot.
 */
export async function showPage(
  server: McpServer,
  url: string,
  message: string,
  openUrl: (url: string) => Promise<boolean>,
  signal: AbortSignal
): Promise<Shown> {
  if (server.server.getClientCapabilities()?.elicitation?.url) {
    try {
      const reply = await server.server.elicitInput(
        { mode: "url", message, url, elicitationId: randomUUID() },
        { timeout: CONFIRM_TIMEOUT_MS, signal }
      );
      return reply.action === "accept" ? "client" : "declined";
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
