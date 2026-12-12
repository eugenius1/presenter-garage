import path from "node:path";
import { fileURLToPath } from "node:url";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { UserError, openRoots } from "@presenter-garage/node/workspace";
import { findRules, type FoundRules } from "@presenter-garage/node/rules";
import { isProPresenterWorkspace, type OpenedWorkspace, type WorkspaceSession, type WorkspaceSource } from "@presenter-garage/node/session";
import { answer, CONFIRM_TIMEOUT_MS, READ_ONLY } from "./answer";
import type { ClientRoots } from "./client-roots";

/** What `current_library` and `use_library` say about a workspace. */
export interface WorkspaceAnswer {
  path: string;
  /** ProPresenter's name for a ProPresenter 22 workspace, the folder's name for anything else. */
  name: string;
  source: WorkspaceSource;
  kind: "database" | "folder";
  /** A ProPresenter Cloud workspace: every write to it comes with the Cloud warning. */
  cloud: boolean;
  /** Whether slide text can be edited here. */
  editing: boolean;
  backupDir?: string;
  notes: string[];
  /** The team's rules as found now, for reading with read_rules. */
  rules?: FoundRules;
}

export function describeWorkspace(workspace: OpenedWorkspace, notes: string[], rules?: FoundRules): WorkspaceAnswer {
  return {
    path: workspace.root,
    name: workspace.name,
    source: workspace.source,
    kind: workspace.kind,
    cloud: workspace.cloud,
    editing: workspace.backupDir !== undefined,
    ...(workspace.backupDir ? { backupDir: workspace.backupDir } : {}),
    notes,
    ...(rules ? { rules } : {}),
  };
}

/** What to say about the workspace open now: its own notes, and what the client's roots came to. */
export async function describeOpen(session: WorkspaceSession, roots: ClientRoots, rulesDirs: readonly string[]): Promise<WorkspaceAnswer> {
  const workspace = await session.get();
  // Taken with the workspace, before anything else is awaited: a change in between would pair one workspace with another's note.
  const rootsNote = roots.rootsNote;
  const rules = await findRules(undefined, rulesDirs).catch(() => undefined);
  return describeWorkspace(workspace, [...workspace.notes, ...(rootsNote ? [rootsNote] : [])], rules);
}

/**
 * Which workspace is open, and opening another: `current_library` and
 * `use_library`. A switch is the person's to make, asked through their
 * client, never the model's: the workspace decides what every other tool can
 * read and write.
 */
export function registerWorkspaceTools(server: McpServer, session: WorkspaceSession, roots: ClientRoots, rulesDirs: readonly string[]): void {
  const describe = () => describeOpen(session, roots, rulesDirs);
  server.registerTool(
    "current_library",
    {
      title: "Which workspace is open",
      description:
        "Say which ProPresenter workspace the server reads now: its path and `name`, its `kind` (`folder` for ProPresenter 7, " +
        "`database` for a ProPresenter 22 workspace), whether it is a `cloud` workspace, where it came from (`default`, " +
        "`client` roots, or `approved` through use_library), whether its slide text can be edited and where backups go, the team's rules as " +
        "found, and `notes`: what to know before trusting what it reads.",
      inputSchema: {},
      annotations: READ_ONLY,
    },
    () => answer(describe)
  );

  server.registerTool(
    "use_library",
    {
      title: "Open another workspace",
      description:
        "Open another ProPresenter workspace in place of the one open now: a ProPresenter 7 folder or a " +
        "ProPresenter 22 workspace, by its absolute path. The person is asked, by their app, to approve the switch, " +
        "shown both paths, and a ProPresenter 22 workspace's name beside its path; nothing changes unless they do, and " +
        "a client that cannot ask them gets a refusal. Every tool then reads that workspace alone, and a plan made " +
        "before the switch can no longer be applied. The answer names the workspace now open.",
      inputSchema: { path: z.string().describe("The workspace's absolute path, or a file: URI.") },
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    },
    ({ path: given }, { signal }) =>
      answer(async (): Promise<{ answer: "accept" | "decline" | "cancel"; unchanged?: true; workspace?: WorkspaceAnswer }> => {
        const dir = given.startsWith("file:") ? fileURLToPath(given) : given;
        if (!path.isAbsolute(dir)) throw new UserError(`Give the workspace's absolute path, not ${given}.`);
        const [root] = await openRoots([dir]);
        // Once any change under way is made, so the person is shown the workspace they are really leaving.
        const current = await session.get().catch(() => undefined);
        if (current?.root === root) return { answer: "accept", unchanged: true, workspace: await describe() };

        const reply = await approve(server, signal, {
          message:
            `Open ${await session.label(root)} in place of ${current ? await session.label(current.root) : "no workspace"}? ` +
            `Presenter Garage would then work in that workspace alone.${await doubtAbout(root)}`,
          cannotAsk:
            "This MCP client cannot ask its user to approve opening another workspace, so the workspace was not " +
            `changed${current ? `: it is still ${current.root}` : ""}. Open it in a client that can ask, or as one of this client's folders.`,
          unchanged: "the workspace was not changed",
        });
        // The workspace left as it was, which may be none at all.
        if (reply.action !== "accept") return { answer: reply.action, workspace: await describe().catch(() => undefined) };
        if (signal.aborted) throw new UserError("The call was cancelled before the answer came back, so the workspace was not changed.");
        await session.open(root, "approved");
        roots.forget();
        return { answer: "accept", workspace: await describe() };
      })
  );
}

/**
 * Ask the person, through their client, to approve something only they may:
 * never the model's to answer. A client that cannot ask gets `cannotAsk` as
 * a refusal, and one whose answer never comes says that `unchanged`.
 */
export async function approve(
  server: McpServer,
  signal: AbortSignal,
  ask: { message: string; cannotAsk: string; unchanged: string }
): Promise<{ action: "accept" | "decline" | "cancel" }> {
  if (!server.server.getClientCapabilities()?.elicitation?.form) throw new UserError(ask.cannotAsk);
  try {
    return await server.server.elicitInput(
      { message: ask.message, requestedSchema: { type: "object", properties: {} } },
      { timeout: CONFIRM_TIMEOUT_MS, signal }
    );
  } catch (e) {
    throw new UserError(`No answer came back (${(e as Error).message}), so ${ask.unchanged}.`);
  }
}

/** What to tell the person about a folder that does not look like a workspace, or nothing. */
export async function doubtAbout(root: string): Promise<string> {
  return (await isProPresenterWorkspace(root))
    ? ""
    : " It does not look like a ProPresenter workspace: it is no ProPresenter 22 workspace and holds no Libraries or Playlists folder.";
}
