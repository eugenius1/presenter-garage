import { z } from "zod";
import { findRules, type FoundRules } from "../rules";
import { discover } from "../commands/discover";
import type { OpenedWorkspace, WorkspaceSource } from "../session";
import { defineOperation } from "./operation";
import { lean } from "./lean";

/** What `read_workspace` and `switch_workspace` say about a workspace. */
export interface WorkspaceAnswer {
  /** The workspace's folder, which every path inside it is said relative to. */
  root: string;
  /** ProPresenter's name for a ProPresenter 22 workspace, the folder's name for anything else. */
  name: string;
  source: WorkspaceSource;
  kind: "database" | "folder";
  /** A ProPresenter Cloud workspace: every write to it comes with the Cloud warning. */
  cloud: boolean;
  /** Whether slide text can be edited here. */
  editing: boolean;
  backupDir?: string;
  notes?: string[];
  /** The team's rules as found now, or where they were looked for, and why not, when a place could not be read. */
  rules: FoundRules | { searched: readonly string[]; problem?: string };
}

export function describeWorkspace(workspace: OpenedWorkspace, notes: string[], rules: WorkspaceAnswer["rules"]): WorkspaceAnswer {
  return lean({
    root: workspace.root,
    name: workspace.name,
    source: workspace.source,
    kind: workspace.kind,
    cloud: workspace.cloud,
    editing: workspace.backupDir !== undefined,
    ...(workspace.backupDir ? { backupDir: workspace.backupDir } : {}),
    notes,
    rules,
  });
}

export const readWorkspace = defineOperation({
  name: "read_workspace",
  title: "Which workspace is open",
  description:
    "Say which ProPresenter workspace the server reads now: its `root` folder and `name`, its `kind` (`folder` for ProPresenter 7, " +
    "`database` for a ProPresenter 22 workspace), whether it is a `cloud` workspace, where it came from (`default`, " +
    "`client` roots, or `approved` through switch_workspace), whether its slide text can be edited and where backups go, " +
    "the team's `rules` as found (or, with none found, where they were looked for), and `notes`: what to know before " +
    "trusting what it reads.",
  input: {},
  touches: "reads",
  async run(_args, ctx): Promise<WorkspaceAnswer> {
    const workspace = await ctx.session.get();
    // Taken with the workspace, before anything else is awaited: a change in between would pair one workspace with another's note.
    const notes = [...workspace.notes, ...(ctx.workspaceNotes?.() ?? [])];
    // A place that cannot be read is said, never passed off as no rules at all.
    const rules = await findRules(undefined, ctx.rulesDirs).then(
      (found) => found ?? { searched: ctx.rulesDirs },
      (e: unknown) => ({ searched: ctx.rulesDirs, problem: e instanceof Error ? e.message : String(e) })
    );
    return describeWorkspace(workspace, notes, rules);
  },
});

export const switchWorkspace = defineOperation({
  name: "switch_workspace",
  title: "Open another workspace",
  description:
    "Open another ProPresenter workspace in place of the one open now: a ProPresenter 7 folder or a " +
    "ProPresenter 22 workspace, by its absolute path. The person is asked, by their app, to approve the switch, " +
    "shown both paths, and a ProPresenter 22 workspace's name beside its path; nothing changes unless they do, and " +
    "a client that cannot ask them gets a refusal. Every tool then reads that workspace alone, and a plan made " +
    "before the switch can no longer be applied. The answer names the workspace now open.",
  input: { path: z.string().describe("The workspace's absolute path, or a file: URI.") },
  // It changes which workspace is read, and nothing on disk.
  touches: "reads",
});

export const findWorkspaces = defineOperation({
  name: "find_workspaces",
  title: "Find the workspaces on this computer",
  description:
    "Find the ProPresenter workspaces on this computer, where ProPresenter keeps them: the ProPresenter 22 " +
    "workspaces in its registry (each with its name, whether it is Cloud, whether ProPresenter has it open, and " +
    "whether its folder is still there), the folder workspaces ProPresenter 20 and 21 made, the workspaces ProPresenter 20 " +
    "or 21 records with the one it has open (stale once ProPresenter 22 has registered any), and Documents/ProPresenter. " +
    "Hand a path to switch_workspace or compare_workspaces.",
  input: {},
  touches: "reads",
  run: async (_args, ctx) => discover(ctx.sources),
});

export const openApp = defineOperation({
  name: "open_app",
  title: "Open Presenter Garage for the person",
  description:
    "Open the Presenter Garage app in the person's browser, on the workspace open now, for them to look through it " +
    "themselves: its checks, every presentation's slides, and a ProPresenter 22 workspace's history. It reads " +
    "only, and writes nothing; the page tells the person that changes are made by asking you to plan them for " +
    "review. Another workspace is opened with switch_workspace, and the page then reads that one.",
  input: {},
  touches: "reads",
});
