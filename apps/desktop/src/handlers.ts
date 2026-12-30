import fs from "node:fs/promises";
import path from "node:path";
import type {
  ChosenChange,
  ChosenFile,
  ChosenLine,
  DesktopBridge,
  NativeFolder,
  NativeRecovered,
  NativeRecoveryChoices,
  NativeStoppedRun,
  NativeWorkspace,
} from "@presenter-garage/core/lib/desktop";
import type { RunOutcome } from "@presenter-garage/core/lib/outcomes";
import { folderReads, NOTHING_OPEN } from "@presenter-garage/node/folder-reads";
import { UserError } from "@presenter-garage/node/workspace";
import { Overtaken, WorkspaceSession, type OpenedWorkspace } from "@presenter-garage/node/session";
import { closeSeen, JOURNAL, type OfferedJournal } from "@presenter-garage/node/journal";
import type { AppliedFile } from "@presenter-garage/node/apply";
import type { RecoveryChoice } from "@presenter-garage/node/recovery";
import { recoveryView } from "@presenter-garage/node/recovery-view";
import { DatabaseRefused } from "@presenter-garage/node/paths";
import { registeredWorkspaces, workspacesDir } from "@presenter-garage/node/database";

/**
 * What the main process does for each call the page makes, apart from
 * Electron so the suite can drive it with a temporary folder.
 *
 * The calls that only read are `folderReads()` in `packages/node`, which the
 * MCP server's served app answers with too: the page names files only by
 * the paths it was handed, each resolved again inside the folder that is
 * open before anything is read. Which folder is open, and writing, are the
 * workspace session's (`packages/node/src/session.ts`), which the MCP server
 * holds one of too: writing is `applyPlan()`, the shared write path, or, for
 * a run stopped between renaming songs and updating their playlist entries,
 * `applyRecovery()` beside it -- see AGENTS.md for the four guards.
 */

export interface ShellDeps {
  /** The system's folder dialog. Undefined when it was dismissed. */
  chooseFolder(): Promise<string | undefined>;
  /** Show a folder in Finder or Explorer. */
  showFolder(dir: string): Promise<void>;
  /** Where the folder open last time is remembered. */
  stateFile: string;
  /** Where each run's backups go, as the MCP server's default is: outside every workspace. */
  backupDir: string;
  /** ProPresenter 22's `Workspaces` folder, beside its registry. */
  workspacesDir?: string;
  /** Where the team's rules are looked for, as the MCP server and the command line do by default. */
  rulesDirs?: string[];
  /** Writes the remembered folder's state; `stateFile` by default. A test holds it to hold an open half way. */
  saveState?: (json: string) => Promise<void>;
  /** This computer's ProPresenter peer, which a revision of its own is told apart by; `thisComputerPeer()` by default. */
  thisPeer?: () => Promise<string | undefined>;
  /** Where the journals of runs stopped half done are recorded (#189); `defaultJournalsDir()` by default, as the MCP server's. */
  journalsDir?: string;
}

export function createHandlers(deps: ShellDeps): DesktopBridge {
  const registryDir = deps.workspacesDir ?? workspacesDir();
  /**
   * The folder open now, made the open one only once an open has finished
   * every wait, as the page is told of it; an open overtaken by a later one,
   * or by a forget, leaves it alone.
   */
  const session = new WorkspaceSession({
    backupDir: deps.backupDir,
    registered: () => registeredWorkspaces(registryDir),
    // The page lists the presentations as soon as a folder opens.
    listOnOpen: true,
    ...(deps.journalsDir && { journalsDir: deps.journalsDir }),
  });
  /**
   * Bumped by every open as it is asked for, before any wait: a folder dialog
   * answered after a later open began was overtaken by it. A forget does not
   * bump it, since a folder chosen after one is a new choice.
   */
  let asked = 0;
  /** Writes of the remembered folder, in the order they were asked for, so a later forget stays final. */
  let saving: Promise<unknown> = Promise.resolve();
  /**
   * Backup folders this session's runs made, or a stopped run's record named,
   * which are the only folders `showBackups` opens: each to the file it must
   * still hold when opened (a stopped run's journal), or undefined for one
   * this session made itself.
   */
  const backupFolders = new Map<string, string | undefined>();
  /**
   * The stopped run `stoppedRun()` last showed the page, as it was then, and
   * the open of the folder it was found in: the only run a choice is taken
   * for, and only while that open is still the folder open (AGENTS.md's
   * guard 3). Every open lets it go, the same folder opened again included,
   * so a choice is never taken for a run the page has not been shown since.
   */
  let shownRun: { found: OfferedJournal; at: OpenedWorkspace } | undefined;
  /** Read against the folder open now, as the page was told of it; one opened meanwhile is not the one it asked about. */
  const reads = folderReads(() => session.peek()?.listing ?? NOTHING_OPEN, deps);

  /** The run the page was last shown, as `kind`, by its journal's hash, found in the folder still open; refused otherwise. */
  function lastShown(kind: "open" | "mismatch", journal: unknown): { found: OfferedJournal; at: OpenedWorkspace & { backupDir: string } } {
    const shown = shownRun;
    if (!shown || typeof journal !== "string" || shown.found.hash !== journal || shown.found.state.kind !== kind) throw new UserError(NOT_SHOWN);
    // The very open it was found in: a folder closed, or opened again since, is not the one the person chose in.
    if (session.peek()?.serial !== shown.at.serial || !shown.at.backupDir) throw new UserError(NOT_SHOWN);
    return { found: shown.found, at: shown.at as OpenedWorkspace & { backupDir: string } };
  }

  /**
   * Let `showBackups` open `dir` from now on: a folder, never a file, which
   * would be launched, and where it came from a run's record, a folder
   * holding `holding` (its journal).
   */
  async function allowBackups(dir: string, holding?: string): Promise<void> {
    if (!(await isFolder(dir))) return;
    if (holding !== undefined && !(await holds(dir, holding))) return;
    // One this session made needs no journal, whatever a record says of it since.
    if (holding === undefined || !backupFolders.has(dir)) backupFolders.set(dir, holding);
  }

  /** `mine` is taken by the caller before its own first wait, so a forget during that wait overtakes it too. */
  async function openFolder(dir: string, mine = session.begin()): Promise<NativeFolder> {
    shownRun = undefined;
    const pending = await session.prepare(dir, "chosen", mine);
    // Not remembered once overtaken: a forget meanwhile is final.
    if (!session.isCurrent(mine)) throw new Overtaken(pending.workspace.root);
    // Remembering is a convenience: a folder that opened is open, whether or not it could be noted.
    await remember(pending.workspace.root).catch(() => undefined);
    // Made the open folder only now, after the last wait, and only if nothing
    // overtook it during that wait either: until this returns, the page shows
    // the folder before, and a save meanwhile is a save of that one.
    return (await pending.commit()).folder;
  }

  function remember(root: string | undefined): Promise<void> {
    const json = JSON.stringify(root ? { lastFolder: root } : {});
    const write = saving.then(async () => {
      if (deps.saveState) return deps.saveState(json);
      await fs.mkdir(path.dirname(deps.stateFile), { recursive: true });
      await fs.writeFile(deps.stateFile, json);
    });
    saving = write.catch(() => undefined);
    return write;
  }

  async function lastFolder(): Promise<string | undefined> {
    try {
      const saved = JSON.parse(await fs.readFile(deps.stateFile, "utf8")) as { lastFolder?: unknown };
      return typeof saved.lastFolder === "string" ? saved.lastFolder : undefined;
    } catch {
      return undefined;
    }
  }

  return {
    async pickFolder() {
      // Taken before the dialog, as the page takes its own: a workspace
      // opened while the dialog is still up is the later choice, and the page
      // keeps showing it, so the folder the dialog returns must not replace it.
      const mine = ++asked;
      // And an open already under way is over: the page has moved on to the
      // dialog, and keeps what it shows if the dialog is dismissed.
      session.begin();
      const dir = await deps.chooseFolder();
      if (dir === undefined) return null;
      if (mine !== asked) throw new UserError(`${dir} was not opened: another folder was opened while the dialog was up.`);
      return openFolder(dir);
    },

    async reopenLast() {
      asked++;
      const mine = session.begin();
      const dir = await lastFolder();
      if (dir === undefined) return null;
      // Moved, renamed or on a drive not plugged in: nothing to reopen, and
      // nothing to warn about, since the person can choose it again.
      return openFolder(dir, mine).catch(() => null);
    },

    async forgetLast() {
      shownRun = undefined;
      session.close("No folder is open.");
      await remember(undefined);
    },

    async workspaces(): Promise<NativeWorkspace[]> {
      const listed = await registeredWorkspaces(registryDir);
      return listed
        .map(({ root, name, active, cloud }) => ({ root, name, active, cloud }))
        .sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name));
    },

    async openWorkspace(root: string) {
      // Only one the registry lists: the page cannot open any folder by
      // naming it, only through the dialog a person answers.
      asked++;
      const mine = session.begin();
      const listed = await registeredWorkspaces(registryDir);
      if (typeof root !== "string" || !listed.some((w) => w.root === root)) {
        throw new UserError(`ProPresenter does not list a workspace at ${String(root)}.`);
      }
      return openFolder(root, mine);
    },

    read: reads.read,

    async applyFixes(files: ChosenFile[]): Promise<RunOutcome> {
      if (!isChosenFiles(files)) throw new UserError("The lines and macros to fix were not sent in a shape this understands.");
      try {
        // Of the folder the save was asked of, as the page was told of it: a
        // workspace whose Cloud status changed since is refused as stale.
        const run = await session.applyChosen(files);
        if (run.backupFolder) await allowBackups(run.backupFolder);
        // The page words each refusal itself, so the English the MCP server gives a model stays here.
        return { backupFolder: run.backupFolder, files: run.files.map(fileOutcome) };
      } catch (e) {
        // A refusal of the whole run comes before anything is written: say
        // which, so the page can word it, rather than fail the call.
        const code = e instanceof DatabaseRefused ? e.code : "failed";
        return { files: [], refused: { code, detail: (e as Error).message } };
      }
    },

    loadTeamRules: reads.loadTeamRules,
    readConfiguration: reads.readConfiguration,

    async showBackups(folder: string) {
      if (!backupFolders.has(folder)) throw new UserError("Not a backup folder made by this app.");
      // Opened only as a folder: a path that has become a file since would be launched, not shown.
      if (!(await isFolder(folder))) throw new UserError(`${folder} is no longer a folder.`);
      // A stopped run's, only while it still holds that run's journal: otherwise it is no longer the folder its record named.
      const holding = backupFolders.get(folder);
      if (holding !== undefined && !(await holds(folder, holding))) throw new UserError(`${folder} no longer holds its run's journal.`);
      await deps.showFolder(folder);
    },

    async stoppedRun(): Promise<NativeStoppedRun | null> {
      const at = session.peek();
      shownRun = undefined;
      if (!at) return null;
      const found = await session.unfinished(at);
      // Found for a folder no longer open: the page asks again for the one it now shows.
      if (!found || session.peek()?.serial !== at.serial) return null;
      if (found.state.kind === "inProgress") return { kind: "inProgress" };
      const view = recoveryView(found, at.root);
      if (!view) return null;
      // Where to recover it by hand from, which the page offers to show: only the run's own folder, holding its journal.
      if (view.kind === "mismatch") await allowBackups(found.backupFolder, JOURNAL);
      // Looked at again after that wait: a folder opened meanwhile has its own look, which this one must not replace.
      if (session.peek()?.serial !== at.serial) return null;
      shownRun = { found, at };
      return view;
    },

    async recover(journal: string, choices: NativeRecoveryChoices): Promise<NativeRecovered> {
      const { found, at } = lastShown("open", journal);
      if (found.state.kind !== "open") throw new UserError(NOT_SHOWN);
      const chosen = choicesFor(found.state.moved, choices);
      // Shown once: whatever this run does, the page asks again before anything more is chosen for it.
      shownRun = undefined;
      try {
        // With the run as it was shown: `recoverNow()` reads the disk again under its locks and writes nothing unless the same songs are moved.
        const run = await session.recover({ root: at.root, backupDir: at.backupDir, serial: at.serial }, found, chosen);
        if (run.backupFolder) await allowBackups(run.backupFolder);
        // Listed again where a song may have moved, and only while the same open of the folder is the open one.
        const listed = run.files.some((file) => file.written) ? await session.relist().catch(() => undefined) : undefined;
        return {
          ...(run.backupFolder && { backupFolder: run.backupFolder }),
          files: run.files.map(fileOutcome),
          recovered: run.recovered,
          ...(run.unwritten > 0 && { unwritten: run.unwritten }),
          ...(listed?.serial === at.serial && { folder: listed.folder }),
        };
      } catch (e) {
        // Refused before anything was written: said, so the page can word it, rather than failing the call.
        return { files: [], refused: { code: "failed", detail: (e as Error).message } };
      }
    },

    async closeStoppedRun(journal: string) {
      const { found } = lastShown("mismatch", journal);
      shownRun = undefined;
      // Only while it still reads as the person was shown it, under its lock.
      if (!(await closeSeen(session.journalsDir, found))) {
        throw new UserError("The stopped run reads differently now than when it was shown, so it was left as it is. Look at it again.");
      }
    },

    history: reads.history,
    revision: reads.revision,
    compareRevisions: reads.compareRevisions,
  };
}

/** Why a recovery's choice, or a close, is refused: it was not for the run the page was last shown, in the folder still open. */
const NOT_SHOWN = "That stopped run is not the one shown for the folder open now, so nothing was written. Look at it again.";

/** A file's outcome as the page words it, without the English the MCP server gives a model. */
function fileOutcome({ path: p, lines, structural, written, backup, renamedTo, reason, rangeReason }: Omit<AppliedFile, "name">) {
  return {
    path: p,
    lines,
    ...(structural && { structural }),
    written,
    ...(backup && { backup }),
    ...(renamedTo && { renamedTo }),
    ...(reason && { reason }),
    ...(rangeReason && { rangeReason }),
  };
}

const isFolder = (dir: string) => fs.lstat(dir).then((s) => s.isDirectory(), () => false);
const holds = (dir: string, file: string) => fs.lstat(path.join(dir, file)).then((s) => s.isFile(), () => false);

/**
 * Each song the page was shown given finish or put back, and nothing else:
 * by the song's own number in the run, as the page sends it, to its path as
 * `applyRecovery()` takes it.
 */
function choicesFor(moved: readonly { n: number; from: string }[], choices: unknown): Map<string, RecoveryChoice> {
  const sent = isRecord(choices) && !Array.isArray(choices) ? Object.entries(choices) : undefined;
  const valid = sent?.every(([n, choice]) => moved.some((song) => String(song.n) === n) && (choice === "finish" || choice === "putBack"));
  if (!sent || !valid || sent.length !== moved.length) {
    throw new UserError("Every song shown needs a choice, finish or put back, and nothing else, so nothing was written.");
  }
  const by = new Map(sent);
  return new Map(moved.map((song) => [song.from, by.get(String(song.n)) as RecoveryChoice]));
}

const isString = (v: unknown): v is string => typeof v === "string";
const isIndex = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

function isChosenLine(v: unknown): v is ChosenLine {
  return (
    isRecord(v) && isIndex(v.boxIndex) && isIndex(v.lineIndex) && isString(v.before) && (v.after === null || isString(v.after))
  );
}

/** A macro to add, and the change as shown: checked in full against planning it again, so only its shape here. */
function isChosenChange(v: unknown): v is ChosenChange {
  return (
    isRecord(v) &&
    isRecord(v.request) &&
    v.request.kind === "addMacro" &&
    isIndex(v.request.slideIndex) &&
    isString(v.request.macro) &&
    isRecord(v.shown) &&
    v.shown.kind === "addMacro" &&
    (v.uuid === null || isString(v.uuid))
  );
}

/** The page is ours, but what crosses into the main process is checked as though it were not. */
export function isChosenFiles(value: unknown): value is ChosenFile[] {
  return (
    Array.isArray(value) &&
    value.every(
      (file) =>
        isRecord(file) &&
        isString(file.path) &&
        isString(file.sha256) &&
        Array.isArray(file.kinds) &&
        file.kinds.every(isString) &&
        Array.isArray(file.lines) &&
        file.lines.every(isChosenLine) &&
        (file.changes === undefined || (Array.isArray(file.changes) && file.changes.every(isChosenChange)))
    )
  );
}
