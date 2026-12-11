import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { UserError, openRoots } from "@presenter-garage/node/workspace";
import { findRules, type FoundRules } from "@presenter-garage/node/rules";
import { workspaceLabel, registeredWorkspaces, staleNotes, databaseAt, type RegisteredWorkspace } from "@presenter-garage/node/database";
import { defaultBackupDir, openBackupDir } from "@presenter-garage/node/write";

/**
 * The one workspace the server reads, and edits, at a time.
 *
 * One, because a song is checked against its own workspace's configured
 * groups and macros, and edits are backed up and refused by the folder they
 * were planned in: with several open at once, either could quietly go to the
 * wrong one. Which workspace it is can change, from the command line's folder
 * to the client's roots or to one the person approved through `use_library`,
 * and everything that depends on it is worked out again each time:
 * `openWorkspaceAt()` is that work.
 */

/** Where the workspace open now came from. */
export type WorkspaceSource =
  /** The folder the server was started on. */
  | "configured"
  /** None was configured: ProPresenter's active workspace, or `Documents/ProPresenter`. See `defaultWorkspace`. */
  | "default"
  /** The client's roots. */
  | "client"
  /** `use_library`, with the person's approval. */
  | "approved";

export interface OpenWorkspace {
  /** The real path, as `openRoots` resolved it. */
  root: string;
  source: WorkspaceSource;
  /** Whether it is a ProPresenter 22 database, which has no files of its own. */
  isDatabase: boolean;
  /** What a model must know before trusting what it reads: that the folder is a copy ProPresenter no longer updates, say. */
  notes: string[];
  /** The backup folder, as resolved against this workspace. Absent when nothing may be written here. */
  backupDir?: string;
}

export interface WorkspaceOptions {
  /** Write nothing, so no backup folder is needed. */
  readOnly?: boolean;
  /** Where backups go, before it is checked against a workspace. Defaults to `defaultBackupDir()`. */
  backupDir?: string;
  /**
   * ProPresenter 22's registry, for the notes and for naming workspaces in
   * approval prompts. Defaults to this computer's, keeping only the
   * workspaces still there.
   */
  registered?: () => Promise<RegisteredWorkspace[]>;
}

const isFolder = (dir: string) => fs.stat(dir).then((s) => s.isDirectory(), () => false);

/** The workspaces ProPresenter 22 knows of whose folders are still there: the registry also keeps one whose folder has gone. */
export async function presentWorkspaces(): Promise<RegisteredWorkspace[]> {
  const registered = await registeredWorkspaces();
  const here = await Promise.all(registered.map((w) => isFolder(w.root)));
  return registered.filter((_, i) => here[i]);
}

/**
 * Open a workspace: resolve it, say what to know about it, and check the
 * backup folder against it.
 *
 * The backup folder is checked for every workspace and not once at start-up,
 * since one outside the first can be inside the next. One that cannot be
 * used turns editing off for this workspace rather than refusing it: no
 * backup, no write, but nothing stops a model reading.
 */
export async function openWorkspaceAt(dir: string, source: WorkspaceSource, options: WorkspaceOptions = {}): Promise<OpenWorkspace> {
  const [root] = await openRoots([dir]);
  const notes = staleNotes(root, await (options.registered ?? presentWorkspaces)());
  const isDatabase = (await databaseAt(root)) !== undefined;
  if (options.readOnly) return { root, source, isDatabase, notes };
  try {
    return { root, source, isDatabase, notes, backupDir: await openBackupDir(options.backupDir ?? defaultBackupDir(), [root]) };
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    return { root, source, isDatabase, notes: [...notes, `Editing is off for this workspace: ${e.message}`] };
  }
}

/**
 * Whether a folder is itself a ProPresenter workspace: a ProPresenter 22
 * database, or a ProPresenter 7 folder holding `Libraries` or `Playlists`.
 *
 * Stricter than a folder the server is started on, which may also be the
 * folder above one: the client's roots are opened with nobody's approval,
 * and are usually the folders a person is working in rather than
 * ProPresenter's. A parent such as `~/Documents` would make everything in it
 * the workspace.
 */
export async function isProPresenterWorkspace(dir: string): Promise<boolean> {
  if (!(await isFolder(dir))) return false;
  const real = await fs.realpath(dir).catch(() => undefined);
  if (!real) return false;
  if (await databaseAt(real)) return true;
  for (const name of ["Libraries", "Playlists"]) {
    if (await isFolder(path.join(dir, name))) return true;
  }
  return false;
}

/** The ProPresenter workspace directly inside a folder, as `Documents` holds `ProPresenter`, if there is one. */
async function workspaceInside(dir: string): Promise<string | undefined> {
  const inside = path.join(dir, "ProPresenter");
  return (await isProPresenterWorkspace(inside)) ? inside : undefined;
}

/** What `current_library` and `use_library` say about a workspace. */
export interface WorkspaceAnswer {
  path: string;
  source: WorkspaceSource;
  kind: "database" | "folder";
  /** Whether slide text can be edited here. */
  editing: boolean;
  backupDir?: string;
  notes: string[];
  /** The team's rules as found now, for reading with read_rules. */
  rules?: FoundRules;
}

/**
 * The workspace open now, and the changes to it, one at a time.
 *
 * A change -- the client's roots read, or a switch the person approved --
 * waits for the one before, and every tool waits for any under way, so no
 * tool reads one workspace and writes another.
 */
export class WorkspaceHolder {
  private current: OpenWorkspace | undefined;
  /** Why there is no workspace, when there is none. */
  private problem: string;
  /** What the client's roots came to, when that is worth saying. */
  private rootsNote: string | undefined;
  private changing: Promise<unknown> = Promise.resolve();
  private readonly listeners: ((workspace: OpenWorkspace | undefined) => void)[] = [];

  /** The workspace to start on, or why there is none; also what the server falls back to when the client's roots name none. */
  private readonly start: OpenWorkspace | { problem: string };
  private readonly options: WorkspaceOptions & { rulesDirs?: readonly string[] };

  constructor(start: OpenWorkspace | { problem: string }, options: WorkspaceOptions & { rulesDirs?: readonly string[] } = {}) {
    this.start = start;
    this.options = options;
    this.current = "root" in start ? start : undefined;
    this.problem = "problem" in start ? start.problem : "";
  }

  /** The workspace open now, once any change under way has been made. */
  async get(): Promise<OpenWorkspace> {
    await this.changing;
    if (!this.current) throw new UserError(this.problem);
    return this.current;
  }

  /**
   * Run `write` with `expected` open, holding off any change until it is
   * done: refused, writing nothing, if another workspace was opened first.
   *
   * Checked once this run's turn comes, not when it was asked for, so an
   * apply that waited behind another, or behind a switch, is checked against
   * the workspace open as it starts; and nothing can open another workspace while
   * it writes.
   */
  whileOpen<T>(expected: Pick<OpenWorkspace, "root" | "backupDir">, write: () => Promise<T>): Promise<T> {
    return this.queue(async () => {
      refuseUnlessOpen(expected, this.current);
      return write();
    });
  }

  /** The workspace open now, without waiting for a change under way. */
  peek(): OpenWorkspace | undefined {
    return this.current;
  }

  /** Called with the new workspace whenever it changes. */
  onChange(listener: (workspace: OpenWorkspace | undefined) => void): void {
    this.listeners.push(listener);
  }

  /** Run a change once those before it are done. A change that fails leaves the workspace as it was. */
  private queue<T>(change: () => Promise<T>): Promise<T> {
    const run = this.changing.then(change);
    this.changing = run.catch(() => undefined);
    return run;
  }

  private set(workspace: OpenWorkspace | undefined, problem = ""): void {
    const changed = workspace?.root !== this.current?.root || workspace?.backupDir !== this.current?.backupDir;
    this.current = workspace;
    this.problem = problem;
    if (changed) for (const listener of this.listeners) listener(workspace);
  }

  /** Open `dir` in place of the workspace open now: a switch the person has approved. */
  switchTo(dir: string): Promise<OpenWorkspace> {
    return this.queue(async () => {
      const opened = await openWorkspaceAt(dir, "approved", this.options);
      this.rootsNote = undefined;
      this.set(opened);
      return opened;
    });
  }

  /**
   * Take the workspace from the client's roots: the first that is a
   * ProPresenter workspace. With none of them one, the workspace the server
   * started on stays or comes back, and the notes say why.
   */
  useClientRoots(list: () => Promise<{ uri: string; name?: string }[]>): Promise<void> {
    return this.queue(async () => {
      let roots: { uri: string }[];
      try {
        roots = await list();
      } catch (e) {
        this.rootsNote = `The client's folders could not be read (${(e as Error).message}), so they are not used.`;
        return;
      }
      const folders = roots.filter((r) => r.uri.startsWith("file:")).map((r) => fileFolder(r.uri)).filter((f) => f !== undefined);
      let chosen: string | undefined;
      for (const folder of folders) {
        if (await isProPresenterWorkspace(folder)) {
          chosen = folder;
          break;
        }
      }
      if (chosen === undefined) {
        const fallback = await this.reopenStart();
        // A folder holding a workspace is not opened as one, but the workspace inside it can be, once the person approves.
        const parents: string[] = [];
        for (const folder of folders) {
          const inside = await workspaceInside(folder);
          if (inside) {
            parents.push(
              `${folder} holds the ProPresenter workspace ${inside} but is not one itself, so it is not read: ` +
                `use_library with ${inside} opens it once the person approves.`
            );
          }
        }
        this.rootsNote =
          roots.length === 0
            ? undefined
            : [
                `None of the client's folders (${folders.join(", ") || roots.map((r) => r.uri).join(", ")}) is a ProPresenter workspace, so ` +
                  (fallback ? `${fallback.root} is read instead.` : "no workspace is open."),
                ...parents,
              ].join(" ");
        return;
      }
      let opened: OpenWorkspace;
      try {
        opened = await openWorkspaceAt(chosen, "client", this.options);
      } catch (e) {
        this.rootsNote = `The client's folder ${chosen} could not be opened (${(e as Error).message}), so it is not read.`;
        return;
      }
      this.rootsNote =
        folders.length > 1
          ? `The client offered ${folders.length} folders; ${opened.root} is the first that is a ProPresenter workspace, and the only one read.`
          : undefined;
      this.set(opened);
    });
  }

  /**
   * The workspace the server started on, opened again: left as it is if it is
   * the one open, so a person's approved switch is not undone by roots that
   * name no workspace.
   */
  private async reopenStart(): Promise<OpenWorkspace | undefined> {
    if (this.current && this.current.source !== "client") return this.current;
    if (!("root" in this.start)) {
      this.set(undefined, this.start.problem);
      return undefined;
    }
    try {
      const opened = await openWorkspaceAt(this.start.root, this.start.source, this.options);
      this.set(opened);
      return opened;
    } catch (e) {
      this.set(undefined, (e as Error).message);
      return undefined;
    }
  }

  /**
   * A workspace as the person is asked about it: a ProPresenter 22 workspace by
   * its name as well as its path, which ends in a UUID. See `workspaceLabel`.
   */
  async label(root: string): Promise<string> {
    const registered = await (this.options.registered ?? presentWorkspaces)();
    // Real paths, as `openRoots` gives every root: the registry keeps the path ProPresenter was given.
    const real = await Promise.all(registered.map(async (w) => ({ ...w, root: await fs.realpath(w.root).catch(() => w.root) })));
    return workspaceLabel(root, real);
  }

  /** What to say about the workspace open now. */
  async describe(): Promise<WorkspaceAnswer> {
    const workspace = await this.get();
    // Taken with the workspace, before anything else is awaited: a change in between would pair one workspace with another's note.
    const rootsNote = this.rootsNote;
    let rules: FoundRules | undefined;
    try {
      rules = await findRules(undefined, this.options.rulesDirs ?? []);
    } catch {
      rules = undefined;
    }
    return describeWorkspace(workspace, [...workspace.notes, ...(rootsNote ? [rootsNote] : [])], rules);
  }
}

/** A plan made in `expected` is refused in any other workspace: its paths, and where its backups go, are that workspace's. */
export function refuseUnlessOpen(expected: Pick<OpenWorkspace, "root" | "backupDir">, open: OpenWorkspace | undefined): void {
  if (open?.root === expected.root && open.backupDir === expected.backupDir) return;
  throw new UserError(
    `This plan was made in ${expected.root}, and the workspace open now is ${open?.root ?? "none"}, so nothing was written. ` +
      "Plan the edits again in the workspace open now."
  );
}

export function describeWorkspace(workspace: OpenWorkspace, notes: string[], rules?: FoundRules): WorkspaceAnswer {
  return {
    path: workspace.root,
    source: workspace.source,
    kind: workspace.isDatabase ? "database" : "folder",
    editing: workspace.backupDir !== undefined,
    ...(workspace.backupDir ? { backupDir: workspace.backupDir } : {}),
    notes,
    ...(rules ? { rules } : {}),
  };
}

/** The folder a `file:` URI names, or nothing for one that does not parse. */
function fileFolder(uri: string): string | undefined {
  try {
    return fileURLToPath(uri);
  } catch {
    return undefined;
  }
}
