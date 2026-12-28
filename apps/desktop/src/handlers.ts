import fs from "node:fs/promises";
import path from "node:path";
import type {
  ChosenChange,
  ChosenFile,
  ChosenLine,
  DesktopBridge,
  NativeFolder,
  NativeWorkspace,
} from "@presenter-garage/core/lib/desktop";
import type { RunOutcome } from "@presenter-garage/core/lib/outcomes";
import { folderReads, NOTHING_OPEN } from "@presenter-garage/node/folder-reads";
import { UserError } from "@presenter-garage/node/workspace";
import { Overtaken, WorkspaceSession } from "@presenter-garage/node/session";
import { DatabaseRefused } from "@presenter-garage/node/paths";
import { workspacesDir } from "@presenter-garage/node/database";
import { readRegistry } from "@presenter-garage/node/registry";

/**
 * What the main process does for each call the page makes, apart from
 * Electron so the suite can drive it with a temporary folder.
 *
 * The calls that only read are `folderReads()` in `packages/node`, which the
 * MCP server's served app answers with too: the page names files only by
 * the paths it was handed, each resolved again inside the folder that is
 * open before anything is read. Which folder is open, and writing, are the
 * workspace session's (`packages/node/src/session.ts`), which the MCP server
 * holds one of too: writing is `applyPlan()` alone, the shared write path --
 * see AGENTS.md for the four guards.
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
    registered: () => readRegistry(registryDir),
    // The page lists the presentations as soon as a folder opens.
    listOnOpen: true,
  });
  /**
   * Bumped by every open as it is asked for, before any wait: a folder dialog
   * answered after a later open began was overtaken by it. A forget does not
   * bump it, since a folder chosen after one is a new choice.
   */
  let asked = 0;
  /** Writes of the remembered folder, in the order they were asked for, so a later forget stays final. */
  let saving: Promise<unknown> = Promise.resolve();
  /** Backup folders this session's runs made, which are the only folders `showBackups` opens. */
  const backupFolders = new Set<string>();
  /** Read against the folder open now, as the page was told of it; one opened meanwhile is not the one it asked about. */
  const reads = folderReads(() => session.peek()?.listing ?? NOTHING_OPEN, deps);

  /** `mine` is taken by the caller before its own first wait, so a forget during that wait overtakes it too. */
  async function openFolder(dir: string, mine = session.begin()): Promise<NativeFolder> {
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
      session.close("No folder is open.");
      await remember(undefined);
    },

    async workspaces(): Promise<NativeWorkspace[]> {
      return (await readRegistry(registryDir)).workspaces
        .map(({ root, name, active, cloud }) => ({ root, name, active, cloud }))
        .sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name));
    },

    async openWorkspace(root: string) {
      // Only one the registry lists: the page cannot open any folder by
      // naming it, only through the dialog a person answers.
      asked++;
      const mine = session.begin();
      const { workspaces: listed, problem } = await readRegistry(registryDir);
      if (problem !== undefined) throw new UserError(problem);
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
        if (run.backupFolder) backupFolders.add(run.backupFolder);
        // The page words each refusal itself, so the English the MCP server gives a model stays here.
        return {
          backupFolder: run.backupFolder,
          files: run.files.map(({ path: p, lines, structural, written, backup, reason, rangeReason }) => ({
            path: p,
            lines,
            ...(structural && { structural }),
            written,
            ...(backup && { backup }),
            ...(reason && { reason }),
            ...(rangeReason && { rangeReason }),
          })),
        };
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
      await deps.showFolder(folder);
    },

    history: reads.history,
    revision: reads.revision,
    compareRevisions: reads.compareRevisions,
  };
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
