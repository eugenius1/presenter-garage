import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { answer, READ_ONLY } from "./answer";
import { appHost } from "./app-server";
import { UserError } from "@presenter-garage/node/workspace";
import type { WorkspaceSession } from "@presenter-garage/node/session";
import { openInBrowser } from "./loopback";
import type { ServerOptions } from "./server";
import { showPage } from "./show-page";

/**
 * `open_app`: the web app in the person's browser, reading the workspace the
 * server has open, and writing nothing (`app-server.ts`). Offered whether
 * or not the server may write.
 */
export function registerAppTool(server: McpServer, workspace: WorkspaceSession, options: ServerOptions): void {
  const host = appHost(workspace, options);
  const openUrl = options.openUrl ?? openInBrowser;
  const closed = server.server.onclose;
  server.server.onclose = () => {
    closed?.();
    void host.close();
  };

  server.registerTool(
    "open_app",
    {
      title: "Open Presenter Garage for the person",
      description:
        "Open the Presenter Garage app in the person's browser, on the workspace open now, for them to look through it " +
        "themselves: its checks, every presentation's slides, and a ProPresenter 22 workspace's history. It reads " +
        "only, and writes nothing; the page tells the person that changes are made by asking you to plan them for " +
        "review. Another workspace is opened with use_library, and the page then reads that one.",
      inputSchema: {},
      annotations: READ_ONLY,
    },
    (_args, { signal }) =>
      answer(async () => {
        // Refused before anything is served when there is no workspace to read.
        await workspace.get();
        const url = await host.serve();
        const opened = await showPage(server, url, "Open Presenter Garage on your ProPresenter workspace. It only reads.", openUrl, signal);
        // The page opens whichever workspace is open when it loads: one `use_library` opened while the person was asked
        // included. Closed meanwhile, as when the client drops its roots, the page is shown all the same.
        const now = await workspace.get().catch((e: unknown) => {
          if (e instanceof UserError) return undefined;
          throw e;
        });
        return {
          workspace: now?.root ?? null,
          url,
          opened,
          ...(!now && { warning: "No workspace is open now: the page reads nothing until one is." }),
          next:
            opened === "declined"
              ? "The person declined to open the app; it is at `url` whenever they want it."
              : opened === "notOpened"
                ? "The app could not be opened here: give the person `url` to open in their browser."
                : workspace.readOnly
                  ? "The app is open for the person. It reads only, as this server does."
                  : "The app is open for the person. It reads only: to change anything, plan it for review with `out`.",
        };
      })
  );
}
