import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { RootsListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { version } from "../package.json";
import type { OpenedWorkspace, WorkspaceSession } from "@presenter-garage/node/session";
import { defaultRulesDir } from "@presenter-garage/node/rules";
import type { OperationContext, SourcesDirs } from "@presenter-garage/node/operations/catalogue";
import { readWorkspace } from "@presenter-garage/node/operations/workspace-ops";
import { ClientRoots } from "./client-roots";
import { applyEdits } from "./edits";
import { reviewSurface, type ReviewOptions } from "./review-tools";
import { openApp } from "./app-tool";
import { PAGING, registerOperations } from "./tools";
import { approve, switchWorkspace } from "./workspace-tools";
export { toJson } from "./answer";

/**
 * An MCP server that reads, and edits the slide text of, one ProPresenter
 * workspace on disk at a time. Started by `main.ts`; built separately so tests
 * can drive it over an in-memory pipe.
 *
 * ProPresenter's own network API can show and trigger slides but cannot edit
 * them; this works on the files instead, through the same decoding, checks
 * and write path the browser app uses. Its tools are the catalogue's
 * operations (`packages/node/src/operations/`, registered by `tools.ts`).
 * Started with `workspaceReadOnly`, nothing that may write into a workspace
 * -- planning or applying edits -- is offered at all, so a model never sees
 * it; nor are the editing tools while the workspace open has no usable
 * backup folder. What writes only outside every workspace (`out`, the rules
 * folder) is offered either way.
 *
 * Which workspace is open is the session's (`packages/node/src/session.ts`):
 * the client's roots when one of them is a workspace, ProPresenter's own
 * otherwise, or one the person approved through `switch_workspace`.
 */

/** How long the client has to say what its roots are; every tool waits for the answer. */
const ROOTS_TIMEOUT_MS = 10 * 1000;

export interface ServerOptions extends ReviewOptions {
  /** Where the team's `RULES.md` and `rules.json` are looked for, the rules folder first. Defaults to nowhere: a test names its own. */
  rulesDirs?: readonly string[];
  /** The rules folder, where save_rules writes when no `RULES.md` is found. Defaults to the first of `rulesDirs`, else `~/Documents/PresenterGarage`. */
  rulesDir?: string;
  /** The team's rules as found at start-up, for the instructions to point a model at. */
  rules?: { markdown?: string; json?: string };
  /** Where find_workspaces looks. Defaults to where ProPresenter keeps them on this computer. */
  sources?: SourcesDirs;
}

/**
 * What a model is told about the team's rules before it does anything: where
 * they are, and that they are to be read before checking or proposing edits.
 * A team writes them for a person or a model to read, not for the tools, so
 * the model is the one that compiles them for the tools to run.
 */
function rulesInstruction(rules: ServerOptions["rules"]): string {
  if (!rules?.markdown && !rules?.json) return "";
  if (!rules.markdown) return ` The team's compiled rules are in ${rules.json}; check_presentations runs them.`;
  const compile = rules.json ? " If it has changed since rules.json was compiled, compile it again with save_rules." : " It has not been compiled yet: compile it with save_rules so the checks can run it.";
  return ` The team's rules are in ${rules.markdown}: read them with read_rules before checking songs or proposing edits.${compile}`;
}

/** Which workspace the server starts on, and that it can change. */
function workspaceInstruction(start: OpenedWorkspace | undefined, problem: string | undefined): string {
  return (
    "Reads one ProPresenter workspace at a time: a ProPresenter 7 folder or a ProPresenter 22 workspace. " +
    (start ? `It starts on ${start.root}` : `No workspace is open yet (${problem})`) +
    "; the client's roots, or switch_workspace once the person approves, can open another (compare_workspaces reads a " +
    "second beside it, once the person approves, without opening it), and read_workspace says " +
    "which is open and what to know before trusting it. Paths may be absolute or relative to the workspace folder. "
  );
}

/**
 * The server, on the session's workspace: the one open by default when it
 * starts, or why none could be. The client's roots, and `switch_workspace`, can
 * open another.
 */
export function createServer(session: WorkspaceSession, options: ServerOptions = {}): McpServer {
  const start = session.peek();
  const roots = new ClientRoots(session);
  // The session's: it makes no backup folder, so nothing that may write into a workspace is offered either.
  const workspaceReadOnly = session.workspaceReadOnly;
  // The editing tools are offered only while the workspace open can be backed up, so the instructions say so too.
  const canEdit = !workspaceReadOnly && start?.backupDir !== undefined;
  const server = new McpServer(
    { name: "presenter-garage", version },
    {
      instructions:
        workspaceInstruction(start, session.whyNone()) +
        "For a whole workspace, prefer the tools that write to a folder (export_workspace, compare_workspaces, find_duplicates, " +
        "and any list with `out`): they answer with counts and paths, and leave the lyrics on disk " +
        "until the person asks for one to be read. Nothing is ever written inside a workspace that way. " +
        PAGING +
        " A path inside the workspace is said relative to it, beside its `root`, and anything that holds nothing is left out. " +
        (workspaceReadOnly
          ? "No workspace is ever written: nothing that edits slides is offered."
          : canEdit
            ? "Slide text can be edited, and the slides arranged -- a group renamed or dropped, a macro swapped or added, a slide moved, copied or removed -- with plan_edits then " +
              "apply_edits; the person is asked to confirm every change before anything is written, and each " +
              "file is backed up first. For a bigger cleanup, or a client that cannot ask its user, plan with `review`: the " +
              "person chooses on a review page and can come back to it later. The decisions a person saved from " +
              "compare_workspaces' report become such a review with plan_sync. Their choices and notes are theirs: never " +
              "tick, untick or note anything for them, and never edit a review folder's files."
            : "Slide text cannot be edited in this workspace, since it cannot be backed up; the notes say why.") +
        rulesInstruction(options.rules) +
        (start?.notes.length ? ` Important: ${start.notes.join(" ")}` : ""),
    }
  );
  // The client's roots, when it has them, name the workspace; read again whenever they change.
  const readClientRoots = () => {
    if (!server.server.getClientCapabilities()?.roots) return;
    roots
      .use(async () => (await server.server.listRoots(undefined, { timeout: ROOTS_TIMEOUT_MS })).roots)
      .catch((e) => console.error(`The client's roots could not be used: ${e instanceof Error ? e.message : e}`));
  };
  server.server.oninitialized = readClientRoots;
  server.server.setNotificationHandler(RootsListChangedNotificationSchema, readClientRoots);

  const rulesDirs = options.rulesDirs ?? [];
  const reviews = reviewSurface(server, session, options);
  /** What every operation runs with: what this server can do for it, given the call's signal. */
  const context = (signal: AbortSignal): OperationContext => ({
    session,
    rulesDirs,
    rulesDir: options.rulesDir ?? rulesDirs[0] ?? defaultRulesDir(),
    reviewsDir: reviews.reviewsDir,
    sources: options.sources,
    signal,
    approve: (ask) => approve(server, signal, ask),
    present: (review) => reviews.present(review, signal),
    workspaceNotes: () => (roots.rootsNote ? [roots.rootsNote] : []),
  });
  const describe = () => readWorkspace.run!({}, context(new AbortController().signal));
  const editing = registerOperations(server, session, context, {
    switch_workspace: switchWorkspace(server, session, roots, describe),
    apply_edits: applyEdits(server, session, reviews),
    open_app: openApp(server, session, options),
  });
  // Offered only while the workspace open can be backed up: no backup, no write.
  const offer = (open: OpenedWorkspace | undefined) => {
    for (const tool of editing) {
      if (open?.backupDir) tool.enable();
      else tool.disable();
    }
  };
  offer(session.peek());
  session.onChange(offer);

  return server;
}
