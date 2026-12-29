import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { appHost } from "./app-server";
import { UserError } from "@presenter-garage/node/workspace";
import type { WorkspaceSession } from "@presenter-garage/node/session";
import { openInBrowser } from "./loopback";
import { nextAfter, showPage } from "./show-page";

/**
 * `open_app`: the web app in the person's browser, reading the workspace the
 * server has open, and writing nothing (`app-server.ts`). Offered whether
 * or not the server may write.
 */
export function openApp(
  server: McpServer,
  workspace: WorkspaceSession,
  options: { rulesDirs?: readonly string[]; openUrl?: (url: string) => Promise<boolean> }
) {
  const host = appHost(workspace, options);
  const openUrl = options.openUrl ?? openInBrowser;
  const closed = server.server.onclose;
  server.server.onclose = () => {
    closed?.();
    void host.close();
  };

  return async (_args: unknown, signal: AbortSignal) => {
    // Refused before anything is served when there is no workspace to read.
    await workspace.get();
    const url = await host.serve();
    const opened = await showPage(server, url, "Open Presenter Garage on your ProPresenter workspace.\nIt only reads.", openUrl, signal);
    // The page opens whichever workspace is open when it loads: one `switch_workspace` opened while the person was asked
    // included. Closed meanwhile, as when the client drops its roots, the page is shown all the same.
    const now = await workspace.get().catch((e: unknown) => {
      if (e instanceof UserError) return undefined;
      throw e;
    });
    return {
      ...(now && { workspace: now.root }),
      url,
      opened,
      ...(!now && { warning: "No workspace is open now: the page reads nothing until one is." }),
      next: nextAfter(
        opened,
        workspace.workspaceReadOnly
          ? "The app is open for the person. It reads only, and this server never changes the workspace."
          : "The app is open for the person. It reads only: to change anything, plan it for review with `review`."
      ),
    };
  };
}
