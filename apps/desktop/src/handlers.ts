import fs from "node:fs/promises";
import path from "node:path";
import type {
  ChosenFile,
  ChosenLine,
  DesktopBridge,
  NativeApplyResult,
  NativeFolder,
  NativeRules,
  NativeWorkspace,
} from "@presenter-garage/core/lib/desktop";
import { applyPlan, everyLine, planChosenFixes, readWithHash } from "@presenter-garage/node/edits";
import { findPresentations, LibraryError, openRoots, resolveInRoots } from "@presenter-garage/node/library";
import { findRules, loadRules, rulesConfiguration, rulesSearchDirs } from "@presenter-garage/node/rules";
import { WorkspaceRefused } from "@presenter-garage/node/paths";
import { hasCloudImprint, registeredWorkspaces, workspaceAt, workspacesDir } from "@presenter-garage/node/workspace";
import { thisComputerPeer } from "@presenter-garage/node/workspace-peer";
import { compareRevisions, revisionHistory, revisionSlides } from "@presenter-garage/node/workspace-revisions";

/**
 * What the main process does for each call the page makes, apart from
 * Electron so the suite can drive it with a temporary folder.
 *
 * The page names files only by the paths these handed it, and every one is
 * resolved again inside the folder that is open before anything is read:
 * `resolveInRoots` follows symlinks first, so a path that climbs out of the
 * folder, or a link inside it that points out, is refused. Writing is
 * `applyFixes` alone, through `packages/node/src/edits.ts`, which the MCP
 * server uses too -- see AGENTS.md for the four guards.
 */

export interface ShellDeps {
  /** The system's folder dialog. Undefined when it was dismissed. */
  chooseFolder(): Promise<string | undefined>;
  /** Show a folder in Finder or Explorer. */
  showFolder(dir: string): Promise<void>;
  /** Where the folder open last time is remembered. */
  stateFile: string;
  /** Where each run's backups go, as the MCP server's default is: outside every library. */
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

/**
 * The folder open now, as the page was told of it, kept as one value and
 * replaced whole: a handler takes it once, before its first wait, so a folder
 * opened or forgotten meanwhile is never half of what it works with.
 */
interface OpenFolder {
  /** As `openRoots` resolved it. Nothing outside it can be read or written. */
  roots: string[];
  /** The presentations its walk listed: the only paths `read` answers for. */
  listed: Set<string>;
  /** Whether the page was told it is a Cloud workspace, and so shows the Cloud warning beside its button. */
  cloud: boolean;
}

const NOTHING_OPEN: OpenFolder = { roots: [], listed: new Set(), cloud: false };

export function createHandlers(deps: ShellDeps): DesktopBridge {
  const registryDir = deps.workspacesDir ?? workspacesDir();
  /** The folder open now, set only once an open has finished every wait, as the page is told of it. */
  let open: OpenFolder = NOTHING_OPEN;
  /**
   * Bumped by every open and every forget. An open that finds it moved on
   * while it walked the folder was overtaken, and leaves the state alone.
   */
  let generation = 0;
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
  /** This computer's ProPresenter peer, looked up once, when a history is first asked for. */
  let peer: Promise<string | undefined> | undefined;

  /** `mine` is taken by the caller before its own first wait, so a forget during that wait overtakes it too. */
  async function openFolder(dir: string, mine = ++generation): Promise<NativeFolder> {
    const opened = await openRoots([dir]);
    const root = opened[0];
    const workspace = await workspaceAt(root);
    // The registry is the one ProPresenter keeps in the folder above a workspace.
    const registered = workspace
      ? (await registeredWorkspaces(path.dirname(root))).find((w) => w.root === root)
      : undefined;
    // Either says Cloud, as the write path's own check (`checkWritableWorkspace`) takes either.
    const cloud = registered?.cloud === true || (await hasCloudImprint(root));
    const { files, truncated } = await findPresentations(opened);
    const overtaken = () => new LibraryError(`${root} was closed or replaced while it was opening.`);
    if (mine !== generation) throw overtaken();
    // Remembering is a convenience: a folder that opened is open, whether or not it could be noted.
    await remember(root).catch(() => undefined);
    // Made the open folder only now, after the last wait, and only if nothing
    // overtook it during that wait either: until this returns, the page shows
    // the folder before, and a save meanwhile is a save of that one.
    if (mine !== generation) throw overtaken();
    open = { roots: opened, listed: new Set(files), cloud: Boolean(workspace) && cloud };
    return {
      root,
      name: registered?.name ?? path.basename(root),
      ...(workspace && { workspace: { name: registered?.name, cloud } }),
      files: files.map((file) => ({
        path: file,
        relative: path.relative(root, file).split(path.sep).join("/"),
        name: path.basename(file),
      })),
      truncated,
    };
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
      generation++;
      const dir = await deps.chooseFolder();
      if (dir === undefined) return null;
      if (mine !== asked) throw new LibraryError(`${dir} was not opened: another folder was opened while the dialog was up.`);
      return openFolder(dir);
    },

    async reopenLast() {
      asked++;
      const mine = ++generation;
      const dir = await lastFolder();
      if (dir === undefined) return null;
      // Moved, renamed or on a drive not plugged in: nothing to reopen, and
      // nothing to warn about, since the person can choose it again.
      return openFolder(dir, mine).catch(() => null);
    },

    async forgetLast() {
      generation++;
      open = NOTHING_OPEN;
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
      const mine = ++generation;
      const listed = await registeredWorkspaces(registryDir);
      if (typeof root !== "string" || !listed.some((w) => w.root === root)) {
        throw new LibraryError(`ProPresenter does not list a workspace at ${String(root)}.`);
      }
      return openFolder(root, mine);
    },

    async read(p: string) {
      return readWithHash(await listedFile(p));
    },

    async applyFixes(files: ChosenFile[]): Promise<NativeApplyResult> {
      if (!isChosenFiles(files)) throw new LibraryError("The lines to fix were not sent in a shape this understands.");
      // The folder the save was asked of, and what the page was told of it,
      // for planning and applying alike: one opened meanwhile would pair this
      // plan with another folder's roots, or another folder's Cloud warning.
      const { roots: asked, cloud: askedCloud } = open;
      if (asked.length === 0) throw new LibraryError("No folder is open.");
      try {
        // A Cloud workspace is written as the MCP server writes it: the page
        // shows the Cloud warning beside the button, and the shared write
        // path refuses a document Cloud has not caught up with. Planned now,
        // but the person chose with the warning the page showed when the
        // folder opened: a workspace that has turned Cloud since, or stopped
        // being, would be written to by nobody's choice, so it is stale.
        const planned = await planChosenFixes(asked, files);
        const changed = planned.plan.files.filter((file) => file.workspace && (file.workspace.cloud === true) !== askedCloud);
        const plan = { ...planned.plan, files: planned.plan.files.filter((file) => !changed.includes(file)) };
        const refused: typeof planned.refused = [
          ...planned.refused,
          ...changed.map((file) => ({ path: file.path, lines: file.lines.length, written: false, reason: "stale" as const })),
        ];
        const run = plan.files.length > 0 ? await applyPlan(asked, plan, everyLine(plan), deps.backupDir) : { files: [] };
        if (run.backupFolder) backupFolders.add(run.backupFolder);
        // The page words each refusal itself, so the English the MCP server gives a model stays here.
        return {
          backupFolder: run.backupFolder,
          files: [...refused, ...run.files].map(({ path: p, lines, written, backup, reason, rangeReason }) => ({
            path: p,
            lines,
            written,
            ...(backup && { backup }),
            ...(reason && { reason }),
            ...(rangeReason && { rangeReason }),
          })),
        };
      } catch (e) {
        // A refusal of the whole run comes before anything is written: say
        // which, so the page can word it, rather than fail the call.
        const code = e instanceof WorkspaceRefused ? e.code : "failed";
        return { files: [], refused: { code, detail: (e as Error).message } };
      }
    },

    async loadTeamRules(): Promise<NativeRules> {
      // Read only: `loadRules` opens `RULES.md` and `rules.json` and nothing else.
      const { set, stale, defaulted, markdown, json } = await loadRules(await findRules(undefined, deps.rulesDirs ?? rulesSearchDirs()));
      return { set, stale, defaulted, ...(markdown && { markdown }), ...(json && { json }) };
    },

    async readConfiguration() {
      // Read only, and only from the folder open: `rulesConfiguration` reads through the roots, as every read here does.
      const { roots } = open;
      return roots.length ? rulesConfiguration(roots) : { problems: [] };
    },

    async showBackups(folder: string) {
      if (!backupFolders.has(folder)) throw new LibraryError("Not a backup folder made by this app.");
      await deps.showFolder(folder);
    },

    // The history calls read the snapshot as `read` does and work on a copy
    // in memory (`workspace-revisions.ts`); none of them writes anything.
    async history(p: string) {
      const file = await listedFile(p);
      // Shared while it is asked and kept once found; not found is asked again next time.
      peer ??= (deps.thisPeer ?? thisComputerPeer)()
        .catch(() => undefined)
        .then((found) => {
          if (found === undefined) peer = undefined;
          return found;
        });
      const { revisions } = await revisionHistory(file, await peer);
      return {
        revisions: revisions.map(({ id, from, to, by, peer: who, message, changes, openedOnly }) => ({
          id,
          ...(from && { from: from.toISOString() }),
          ...(to && { to: to.toISOString() }),
          by,
          peer: who,
          ...(message !== undefined && { message }),
          changes,
          openedOnly,
        })),
      };
    },

    async revision(p: string, id: string) {
      if (typeof id !== "string") throw new LibraryError("No revision named.");
      const { groups } = await revisionSlides(await listedFile(p), id);
      return { groups };
    },

    async compareRevisions(p: string, from: string, to: string) {
      if (typeof from !== "string" || typeof to !== "string") throw new LibraryError("No revisions named.");
      return compareRevisions(await listedFile(p), from, to);
    },
  };

  /**
   * A presentation the open folder's walk listed, as its real path. Only
   * those: the open folder may hold other files that are none of the page's
   * business. Checked again once links are followed: a listed file since
   * replaced by a link to another file is not that file.
   */
  async function listedFile(p: unknown): Promise<string> {
    if (typeof p !== "string") throw new LibraryError("No file named.");
    const { roots, listed } = open;
    const real = listed.has(p) ? await resolveInRoots(roots, p) : undefined;
    if (real === undefined || !listed.has(real)) throw new LibraryError(`Not a presentation in the open folder: ${p}`);
    return real;
  }
}

const isString = (v: unknown): v is string => typeof v === "string";
const isIndex = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

function isChosenLine(v: unknown): v is ChosenLine {
  return (
    isRecord(v) && isIndex(v.boxIndex) && isIndex(v.lineIndex) && isString(v.before) && (v.after === null || isString(v.after))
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
        file.lines.every(isChosenLine)
    )
  );
}
