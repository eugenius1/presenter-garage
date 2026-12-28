import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { paragraphs } from "@presenter-garage/core/lib/paragraphs";
import { UserError, openRoots } from "@presenter-garage/node/workspace";
import type { WorkspaceSession } from "@presenter-garage/node/session";
import type { Answer, Approval } from "@presenter-garage/node/operations/catalogue";
import { absolutePath, doubtAbout } from "@presenter-garage/node/operations/out-ops";
import type { WorkspaceAnswer } from "@presenter-garage/node/operations/workspace-ops";
import { CONFIRM_TIMEOUT_MS } from "./answer";
import type { ClientRoots } from "./client-roots";

/**
 * Opening another workspace: `switch_workspace`. A switch is the person's to
 * make, asked through their client, never the model's: the workspace decides
 * what every other tool can read and write.
 */
export function switchWorkspace(
  server: McpServer,
  session: WorkspaceSession,
  roots: ClientRoots,
  describe: () => Promise<WorkspaceAnswer>
) {
  return async ({ path: given }: { path: string }, signal: AbortSignal): Promise<{ answer: Answer; unchanged?: true; workspace?: WorkspaceAnswer }> => {
    const [root] = await openRoots([absolutePath(given, "the workspace")]);
    // Once any change under way is made, so the person is shown the workspace they are really leaving.
    const current = await session.get().catch(() => undefined);
    if (current?.root === root) return { answer: "accept", unchanged: true, workspace: await describe() };

    const reply = await approve(server, signal, {
      message: paragraphs(
        ["Open this workspace?"],
        [await session.label(root), await doubtAbout(root)],
        current ? ["In place of:", await session.label(current.root)] : ["No workspace is open now."],
        ["Presenter Garage would then work in the new one alone."]
      ),
      cannotAsk:
        "This MCP client cannot ask its user to approve opening another workspace, so the workspace was not " +
        `changed${current ? `: it is still ${current.root}` : ""}. Open it in a client that can ask, or as one of this client's folders.`,
      unchanged: "the workspace was not changed",
    });
    // The workspace left as it was, which may be none at all.
    if (reply !== "accept") return { answer: reply, workspace: await describe().catch(() => undefined) };
    if (signal.aborted) throw new UserError("The call was cancelled before the answer came back, so the workspace was not changed.");
    await session.open(root, "approved");
    roots.forget();
    return { answer: "accept", workspace: await describe() };
  };
}

/**
 * Ask the person, through their client, to approve something only they may:
 * never the model's to answer. A client that cannot ask gets `cannotAsk` as
 * a refusal, and one whose answer never comes says that `unchanged`.
 */
export async function approve(server: McpServer, signal: AbortSignal, ask: Approval): Promise<Answer> {
  if (!server.server.getClientCapabilities()?.elicitation?.form) throw new UserError(ask.cannotAsk);
  try {
    const reply = await server.server.elicitInput(
      { message: ask.message, requestedSchema: { type: "object", properties: {} } },
      { timeout: CONFIRM_TIMEOUT_MS, signal }
    );
    return reply.action;
  } catch (e) {
    throw new UserError(`No answer came back (${(e as Error).message}), so ${ask.unchanged}.`);
  }
}
