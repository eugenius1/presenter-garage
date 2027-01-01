// Kept whole: one class, the workspace a server or the desktop app has open,
// and every call that is held to it.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { ChosenFile, NativeFolder } from "@presenter-garage/core/lib/desktop";
import { UserError, openRoots } from "./workspace";
import { databaseAt, defaultWorkspace, folderWorkspaces, realRoots, registeredAt, registeredWorkspaces, staleNotes, workspaceLabel, type RegisteredWorkspace } from "./database";
import { defaultBackupDir, openBackupDir } from "./write";
import { olderActive, type RecordedWorkspace } from "./recorded-workspaces";
import { describeFolder, type OpenFolder } from "./folder-reads";
import { PlanStore, type Plan, type PlannedFile, type PlannedPlaylists, type PlanShown } from "./plans";
import { planChosenFixes } from "./planning";
import { applyPlan, applyRecovery, counted, type AppliedFile } from "./apply";
import { defaultJournalsDir, findJournal, type FoundJournal, type OfferedJournal } from "./journal";
import type { Recovered, RecoveryChoice } from "./recovery";

/**
 * The one workspace a surface has open, and everything that hangs on which
 * one it is: its kind, its Cloud status, its backup folder, what a page is
 * shown of it, and the plans made in it.
 *
 * One per surface -- the MCP server, the desktop app -- because a song is
 * checked against its own workspace's configured groups and macros, and an
 * edit is backed up and refused by the workspace it was planned in: with
 * several open at once, either could quietly go to the wrong one.
 *
 * Opening is two steps, so a surface can do its own work in between (the
 * desktop app remembers the folder) without anyone seeing it half open:
 * `prepare()` reads the workspace, and `commit()` makes it the open one,
 * unless a later open or a close came first. Writing is held to the
 * workspace a plan was made in (`whileOpen()`), and no open is committed
 * while a write is under way. Nothing here writes a presentation itself:
 * every write is `applyPlan()`'s, under AGENTS.md's four guards.
 */

/** Why what was read of a workspace switched from meanwhile is neither kept nor written. */
export const SWITCHED = "The workspace was switched while it was being read, so nothing was kept or written. Ask again.";

/** Where the workspace open now came from. */
export type WorkspaceSource =
  /** None was named: the client's roots name none, so ProPresenter's own. See `defaultWorkspaceDir()`. */
  | "default"
  /** The MCP client's roots. */
  | "client"
  /** Opened through `switch_workspace`, with the person's approval. */
  | "approved"
  /** Chosen by the person in the desktop app. */
  | "chosen"
  /** Named on the command line. */
  | "named";

export interface OpenedWorkspace {
  /** The real path, as `openRoots` resolved it. */
  root: string;
  /** ProPresenter's name for a ProPresenter 22 workspace, the folder's name for anything else. */
  name: string;
  source: WorkspaceSource;
  kind: "database" | "folder";
  /** A ProPresenter Cloud workspace: every write to it comes with the Cloud warning. */
  cloud: boolean;
  /** What to know before trusting what it reads: that the folder is a copy ProPresenter no longer updates, say. */
  notes: string[];
  /** The backup folder, as resolved against this workspace. Absent when nothing may be written here. */
  backupDir?: string;
  /**
   * Its presentations as a page is shown them, walked when it was opened
   * (`listOnOpen`) or last listed again (`relist()`); none, until then.
   */
  folder: NativeFolder;
  /** What a page's read calls check against: the presentations listed, inside the roots. */
  listing: OpenFolder;
  /** Which open this is: a workspace opened again is another, its listing walked again is not. */
  serial: number;
}

/** What `whileOpen()` compares: where a plan was made, and where its backups go. */
export type MadeIn = Pick<OpenedWorkspace, "root" | "backupDir">;

/** Where a plan kept here was made, with the workspace's name, which the person is told a write goes into. */
export type KeptIn = MadeIn & Pick<OpenedWorkspace, "name"> & { backupDir: string };

export interface SessionOptions {
  /** Never write into a workspace, so no backup folder is needed. */
  workspaceReadOnly?: boolean;
  /** Where backups go, before it is checked against a workspace. Defaults to `defaultBackupDir()`. */
  backupDir?: string;
  /** Where the journals of runs whose songs' entries follow them are recorded (#189). Defaults to `defaultJournalsDir()`; a test names its own. */
  journalsDir?: string;
  /**
   * ProPresenter 22's registry, for the notes and for naming workspaces in
   * approval prompts. Defaults to this computer's, keeping only the
   * workspaces still there.
   */
  registered?: () => Promise<RegisteredWorkspace[]>;
  /** The workspace opened when none is named. Defaults to `defaultWorkspaceDir()`; a test names its own. */
  findDefault?: () => Promise<string>;
  /**
   * Walk a workspace's presentations as it is opened, for a page that shows
   * them at once (the desktop app's). Otherwise they are walked only when
   * `relist()` is asked, as the MCP server's page is opened: a model may
   * never look, and a walk that cannot be made then -- a ProPresenter 22
   * store this Node cannot read -- fails that page, not the open.
   */
  listOnOpen?: boolean;
  /** How a workspace's presentations are walked. Defaults to `describeFolder()`; a test holds a walk back with its own. */
  describe?: typeof describeFolder;
}

const isFolder = (dir: string) => fs.stat(dir).then((s) => s.isDirectory(), () => false);

const present = async (registered: RegisteredWorkspace[]) => {
  const here = await Promise.all(registered.map((w) => isFolder(w.root)));
  return registered.filter((_, i) => here[i]);
};

/** The workspaces ProPresenter 22 knows of whose folders are still there: the registry also keeps one whose folder has gone. */
export async function presentWorkspaces(): Promise<RegisteredWorkspace[]> {
  return present(await registeredWorkspaces());
}

/**
 * The workspace to open when none was named: ProPresenter 22's open one,
 * then the one ProPresenter 20 or 21 records as open, then
 * `~/Documents/ProPresenter`, then the single workspace ProPresenter 20 or 21
 * made elsewhere. `defaultWorkspace` has the order and why.
 *
 * The older record is not even read once ProPresenter 22 has registered a
 * workspace, one whose folder has gone included: the upgrade leaves it naming
 * the folder it upgraded from. Each is looked for where this computer keeps
 * it, unless `dirs` names another place, as a test does.
 */
export async function defaultWorkspaceDir(
  dirs: { workspaces?: string; folders?: string; documents?: string; recorded?: readonly RecordedWorkspace[] } = {}
): Promise<string> {
  const documents = dirs.documents ?? path.join(os.homedir(), "Documents", "ProPresenter");
  const registered = await registeredWorkspaces(dirs.workspaces);
  return defaultWorkspace({
    registered: await present(registered),
    recorded: await olderActive(registered, dirs.recorded),
    documents,
    documentsExists: await isFolder(documents),
    folders: await folderWorkspaces(dirs.folders),
  });
}

/**
 * Whether a folder is itself a ProPresenter workspace: a ProPresenter 22
 * database, or a ProPresenter 7 folder holding `Libraries` or `Playlists`.
 *
 * Asked of what is opened with nobody's approval, such as an MCP client's
 * roots, which are usually the folders a person is working in rather than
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
export async function workspaceInside(dir: string): Promise<string | undefined> {
  const inside = path.join(dir, "ProPresenter");
  return (await isProPresenterWorkspace(inside)) ? inside : undefined;
}

/** A plan made in `expected` is refused in any other workspace: its paths, and where its backups go, are that workspace's. */
export function refuseUnlessOpen(expected: MadeIn, open: Pick<OpenedWorkspace, "root" | "backupDir"> | undefined): void {
  if (open?.root === expected.root && open.backupDir === expected.backupDir) return;
  throw new UserError(
    `This plan was made in ${expected.root}, and the workspace open now is ${open?.root ?? "none"}, so nothing was written. ` +
      "Plan the edits again in the workspace open now."
  );
}

/** An open that a later open, or a close, came before: it opened nothing, and what came later stands. */
export class Overtaken extends UserError {
  constructor(root: string) {
    super(`${root} was closed or replaced while it was opening.`);
    this.name = "Overtaken";
  }
}

/** A workspace read and ready to be made the open one. */
export interface PendingOpen {
  readonly workspace: Omit<OpenedWorkspace, "serial">;
  /** Make it the open workspace, once no write is under way; refused if a later open or a close came first. */
  commit(): Promise<OpenedWorkspace>;
}

/** What applying a plan answers, from `applyPlan()`. */
export type AppliedRun = { backupFolder?: string; files: AppliedFile[] };

/** How many plans' workspaces are remembered: more than the plan store keeps. */
const MAX_REMEMBERED_PLANS = 50;

export class WorkspaceSession {
  private current: OpenedWorkspace | undefined;
  /** Why no workspace is open, when none is. */
  private problem = "No workspace is open.";
  /** Bumped by every open as it begins and by every close: an open that finds it moved on was overtaken. */
  private generation = 0;
  private serials = 0;
  /** Bumped by every `relist()` as it begins, and the latest whose walk was kept: an older walk never replaces a newer. */
  private relistsAsked = 0;
  private relistKept = 0;
  /** Opens begun and not yet settled, which `get()` waits for. */
  private readonly changing = new Set<Promise<unknown>>();
  /** Writes, and commits, one at a time. */
  private locked: Promise<unknown> = Promise.resolve();
  private readonly listeners: ((workspace: OpenedWorkspace | undefined) => void)[] = [];
  private readonly plans = new PlanStore();
  /** The workspace each plan was made in: applied anywhere else, its paths and backups would be another workspace's. */
  private readonly madeIn = new Map<string, KeptIn>();

  private readonly options: SessionOptions;

  constructor(options: SessionOptions = {}) {
    this.options = options;
  }

  /** The workspace open now, without waiting for an open under way: what a page shows. */
  peek(): OpenedWorkspace | undefined {
    return this.current;
  }

  /** The workspace open now, once every open under way has settled. */
  async get(): Promise<OpenedWorkspace> {
    await this.settled();
    if (!this.current) throw new UserError(this.problem);
    return this.current;
  }

  /** Once every open under way has settled, whether it opened anything or not. */
  private async settled(): Promise<void> {
    while (this.changing.size > 0) await Promise.allSettled([...this.changing]);
  }

  /** Called with the workspace whenever another is opened, or none is. */
  onChange(listener: (workspace: OpenedWorkspace | undefined) => void): void {
    this.listeners.push(listener);
  }

  /**
   * Begin an open: every open already under way is overtaken by it. Taken
   * before a surface's own first wait -- a folder dialog, the registry -- so
   * that a close during that wait overtakes this open too.
   */
  begin(): number {
    return ++this.generation;
  }

  /** Whether an open begun with `ticket` is still the latest: no later open, and no close, has come since. */
  isCurrent(ticket: number): boolean {
    return ticket === this.generation;
  }

  /**
   * The latest open or close so far, without beginning one: `isCurrent()` of
   * it says whether another has begun since. For a surface that may open
   * something once it has asked around, and must not overtake an open begun
   * meanwhile, nor one under way, if it ends up opening nothing.
   */
  latest(): number {
    return this.generation;
  }

  /** Once every change under way now has settled: not those begun later, which may be waiting on the caller. */
  async underWay(): Promise<void> {
    await Promise.allSettled([...this.changing]);
  }

  /** Close the workspace: nothing is open, and every open under way is overtaken. */
  close(problem = "No workspace is open."): void {
    this.generation++;
    this.set(undefined, problem);
  }

  /**
   * Track a change made outside `open()`, such as asking a client for its
   * roots first, so `get()` waits for it as for an open.
   */
  changeUnderWay<T>(change: Promise<T>): Promise<T> {
    this.changing.add(change);
    void change.finally(() => this.changing.delete(change)).catch(() => undefined);
    return change;
  }

  /** Whether no workspace is ever written: no backup folder is made, and no workspace is editable. */
  get workspaceReadOnly(): boolean {
    return this.options.workspaceReadOnly === true;
  }

  /**
   * Read a workspace: resolve it, say what to know about it, check the
   * backup folder against it, and walk its presentations if `listOnOpen`.
   *
   * The backup folder is checked for every workspace, since one outside the
   * first can be inside the next. One that cannot be used, for whatever
   * reason, turns editing off for this workspace rather than refusing it: no
   * backup, no write, but nothing stops reading.
   */
  async prepare(dir: string, source: WorkspaceSource, ticket = this.begin()): Promise<PendingOpen> {
    const [root] = await openRoots([dir]);
    const registered = await (this.options.registered ?? presentWorkspaces)();
    const notes = staleNotes(root, registered);
    const { folder, open: listing } = await (this.options.describe ?? describeFolder)(root, this.options.listOnOpen === true);
    // Named as the approval prompts name it (`label()`), which the review page and the confirmations say a write goes into.
    const named = folder.database ? registeredAt(root, await realRoots(registered)) : undefined;
    let backupDir: string | undefined;
    if (!this.options.workspaceReadOnly) {
      try {
        backupDir = await openBackupDir(this.options.backupDir ?? defaultBackupDir(), [root]);
      } catch (e) {
        notes.push(`Editing is off for this workspace: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    const workspace = {
      root,
      name: named?.name ?? folder.name,
      source,
      kind: folder.database ? ("database" as const) : ("folder" as const),
      cloud: listing.cloud,
      notes,
      ...(backupDir !== undefined && { backupDir }),
      folder,
      listing,
    };
    return {
      workspace,
      commit: () =>
        this.locking(async () => {
          if (!this.isCurrent(ticket)) throw new Overtaken(root);
          const opened = { ...workspace, serial: ++this.serials };
          this.set(opened);
          return opened;
        }),
    };
  }

  /** Open `dir` in place of the workspace open now, unless a later open or a close comes first. */
  open(dir: string, source: WorkspaceSource): Promise<OpenedWorkspace> {
    const ticket = this.begin();
    return this.changeUnderWay(this.prepare(dir, source, ticket).then((pending) => pending.commit()));
  }

  /**
   * Open the workspace for when none is named; where there is none, say why,
   * and leave the one open as it is. `Overtaken`, thrown, is not a reason
   * there is none: something later came first.
   */
  async openDefault(ticket = this.begin()): Promise<OpenedWorkspace | { problem: string }> {
    const opening = async () => (await this.prepare(await (this.options.findDefault ?? defaultWorkspaceDir)(), "default", ticket)).commit();
    try {
      return await this.changeUnderWay(opening());
    } catch (e) {
      if (!(e instanceof UserError) || e instanceof Overtaken) throw e;
      if (!this.current && this.isCurrent(ticket)) this.problem = e.message;
      return { problem: e.message };
    }
  }

  /** Why no workspace is open, when none is. */
  whyNone(): string | undefined {
    return this.current ? undefined : this.problem;
  }

  /**
   * Walk the open workspace's presentations again, for a page opened on it
   * later, without opening it again: the same workspace, and so the same
   * plans, with what it holds now. Nothing, if another is opened meanwhile.
   */
  async relist(): Promise<OpenedWorkspace | undefined> {
    const asked = ++this.relistsAsked;
    const before = await this.get();
    const { folder, open: listing } = await (this.options.describe ?? describeFolder)(before.root);
    // Closed or replaced while it was walked: what was walked is of a workspace no longer open.
    if (this.current?.serial !== before.serial) return undefined;
    // A walk asked later has finished first: what it found is newer than this one, so it stands.
    if (asked < this.relistKept) return this.current;
    this.relistKept = asked;
    this.current = { ...this.current, folder, listing, cloud: listing.cloud };
    return this.current;
  }

  /**
   * Run `write` with `expected` open, holding off every open's commit until
   * it is done: refused, writing nothing, if another workspace was opened
   * first. Checked once this run's turn comes, not when it was asked for.
   */
  whileOpen<T>(expected: MadeIn, write: () => Promise<T>): Promise<T> {
    return this.locking(async () => {
      refuseUnlessOpen(expected, this.current);
      return write();
    });
  }

  /**
   * Run `work` with `at` (or nothing) still the workspace open, holding off
   * every open's commit until it is done: refused with `SWITCHED`, doing
   * nothing, if another was opened first. For what is written outside the
   * workspace from a reading of it, which a switch would make another's.
   */
  whileStill<T>(at: OpenedWorkspace | undefined, work: () => Promise<T>): Promise<T> {
    return this.locking(async () => {
      if (this.current?.serial !== at?.serial) throw new UserError(SWITCHED);
      return work();
    });
  }

  /**
   * Apply what the person left ticked of a plan made in `made`, held to that
   * workspace: once every open under way has settled, so a switch asked
   * before this write -- while the person read the changes, say -- is made
   * first, and refuses it.
   */
  async apply(made: MadeIn & { backupDir: string }, plan: Plan, ticked: ReadonlySet<number>, signal?: AbortSignal): Promise<AppliedRun> {
    await this.settled();
    return this.whileOpen(made, () => applyPlan([made.root], plan, ticked, made.backupDir, signal, this.journalsDir));
  }

  /** Where journals are recorded. */
  get journalsDir(): string {
    return this.options.journalsDir ?? defaultJournalsDir();
  }

  /** The first run stopped half done in the workspace `made` names, if any (`findJournal()`). */
  unfinished(made: Pick<MadeIn, "root">): Promise<OfferedJournal | undefined> {
    return findJournal(this.journalsDir, made.root);
  }

  /**
   * Recover a run stopped half done, as the person chose song by song,
   * held to the workspace it was found in, as `apply()` is; and, given its
   * `serial`, to that very open of it: the same folder opened again since is
   * refused too, as the desktop app showed the run to an open that is gone.
   */
  async recover(
    made: MadeIn & { backupDir: string; serial?: number },
    found: FoundJournal,
    choices: ReadonlyMap<string, RecoveryChoice>,
    signal?: AbortSignal
  ): Promise<Recovered> {
    await this.settled();
    return this.whileOpen(made, async () => {
      // Inside the hold on opens: none can commit between this look and the write.
      if (made.serial !== undefined && this.current?.serial !== made.serial) throw new UserError(SWITCHED);
      return applyRecovery([made.root], found, choices, made.backupDir, this.journalsDir, signal);
    });
  }

  /**
   * Plan and apply, at once, the lines a person ticked on a page showing the
   * workspace open now (the desktop app's): planned from the files as they
   * read now, each line written only if it still reads as they were shown.
   *
   * The person chose with the Cloud warning the page showed when the
   * workspace was opened, or without it. A file whose workspace has turned
   * Cloud since, or stopped being, would be written by nobody's choice, so it
   * is refused as stale, writing nothing.
   */
  async applyChosen(files: readonly ChosenFile[]): Promise<{ backupFolder?: string; files: Omit<AppliedFile, "name">[] }> {
    // The workspace the save was asked of, as the page was told of it.
    const shown = this.current;
    if (!shown) throw new UserError("No folder is open.");
    if (!shown.backupDir) throw new UserError(`Slide text cannot be edited in ${shown.root}: ${shown.notes.join(" ")}`);
    const backupDir = shown.backupDir;
    return this.whileOpen(shown, async () => {
      const planned = await planChosenFixes([shown.root], files);
      const changed = planned.plan.files.filter((file) => file.database && (file.database.cloud === true) !== shown.cloud);
      const plan = { ...planned.plan, files: planned.plan.files.filter((file) => !changed.includes(file)) };
      const refused = [
        ...planned.refused,
        ...changed.map((file) => ({ path: file.path, ...counted(file.edits.map(({ edit }) => edit)), written: false, reason: "stale" as const })),
      ];
      const run =
        plan.files.length > 0
          ? await applyPlan([shown.root], plan, new Set(plan.files.flatMap((f) => f.edits.map(({ n }) => n))), backupDir, undefined, this.journalsDir)
          : { files: [] };
      return { backupFolder: run.backupFolder, files: [...refused, ...run.files] };
    });
  }

  /** Keep a plan made in `made`, for `take()` to hand back once. */
  keep(made: KeptIn, files: PlannedFile[], shown?: PlanShown, playlists?: PlannedPlaylists): Plan {
    const plan = this.plans.add(files, shown, Date.now(), playlists);
    this.madeIn.set(plan.id, { root: made.root, name: made.name, backupDir: made.backupDir });
    while (this.madeIn.size > MAX_REMEMBERED_PLANS) this.madeIn.delete(this.madeIn.keys().next().value!);
    return plan;
  }

  /** A plan kept here, and the workspace it was made in: once, whatever is done with it. */
  take(id: string): { plan: Plan; made: KeptIn } {
    const plan = this.plans.take(id);
    const made = this.madeIn.get(id);
    this.madeIn.delete(id);
    if (!plan || !made) throw new UserError("No such plan, or it was already used or has expired. Plan the edits again.");
    return { plan, made };
  }

  /**
   * A workspace as the person is asked about it: a ProPresenter 22 workspace
   * by its name as well as its path, which ends in a UUID. See `workspaceLabel`.
   */
  async label(root: string): Promise<string> {
    return workspaceLabel(root, await realRoots(await (this.options.registered ?? presentWorkspaces)()));
  }

  /** Run `work` once every write and commit before it is done. A run that fails leaves the next to go on. */
  private locking<T>(work: () => Promise<T>): Promise<T> {
    const run = this.locked.then(work);
    this.locked = run.catch(() => undefined);
    return run;
  }

  private set(workspace: OpenedWorkspace | undefined, problem = this.problem): void {
    const changed = workspace?.root !== this.current?.root || workspace?.backupDir !== this.current?.backupDir;
    this.current = workspace;
    if (!workspace) this.problem = problem;
    if (changed) for (const listener of this.listeners) listener(workspace);
  }
}
