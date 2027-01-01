import type { DesktopBridge, NativeFolder, NativeRecovered, NativeRecoveryChoices } from "@presenter-garage/core/lib/desktop";
import type { FolderAccess, FolderFile } from "@presenter-garage/core/lib/folder";
import type { LineFix } from "@presenter-garage/core/lib/fixes";
import type { RunOutcome } from "@presenter-garage/core/lib/outcomes";
import type { TextIssueKind } from "@presenter-garage/core/lib/presentation";
import type { MacroRow } from "./rows";

/**
 * Where the folder on screen comes from, and how the changes chosen in it
 * are written: the one seam between the Presentations tool and what is
 * underneath it.
 *
 * Two adapters stand behind it. `bridgeSource()` (`bridge-source.ts`) is
 * the desktop app's shell, or the MCP server serving the page, which only
 * reads; `browserSource()` (`browser-source.ts`) is a folder the browser
 * opened itself. The tool asks a source what it can do rather than which
 * of them it is, so a surface added later is one more adapter, not another
 * branch in every component. `DesktopBridge` stays what it was: the
 * transport the desktop shell and the served page answer, which
 * `bridgeSource()` speaks.
 *
 * Reading a file is each listed file's own `read()`, which the source that
 * listed it makes.
 */

/**
 * How the changes chosen in a folder are written: by the desktop shell,
 * which backs up, writes and reads back itself (`shell`); by this page into
 * the folder, after it has taken a backup (`page`); as corrected copies the
 * person downloads, the folder left alone (`download`); or not at all, on
 * the page the MCP server serves (`none`).
 */
export type Writes = "shell" | "page" | "download" | "none";

/** What is ticked in one file. */
export interface Chosen {
  path: string;
  fixes: LineFix[];
  macros: MacroRow[];
}

/** Said before each file of a long job, so a bar can follow it. */
export type Step = (path: string, done: number, total: number) => Promise<void>;

/** A folder just opened, and the source that writes what is chosen in it. */
export interface Opened {
  name: string;
  files: FolderFile[];
  /** The folder as the shell opened it: its real path, whether it is a ProPresenter 22 workspace, whether the walk stopped short. */
  native?: NativeFolder;
  /** A browser folder brings a source of its own, which holds its handle and its last backup. */
  source: FolderSource;
  /**
   * Remember the folder for the next visit. Called only once it is the one
   * on screen: an open a later one overtook must not come back next time
   * in place of the folder the person last saw.
   */
  remember?: () => void;
}

/**
 * The folder open last time: read again, or, where reading it needs the
 * person's leave again, its name and what to call once they give it, from
 * a click.
 */
export type Reopened = Opened | Pending;

/** A folder remembered whose permission has lapsed, and needs one click back. */
export interface Pending {
  pending: true;
  name: string;
  /** Ask for the permission again, from the person's click, and read the folder. Null when they refuse. */
  resume: () => Promise<Opened | null>;
}

/** What `backUp()` put in the archive it handed over. */
export interface Backup {
  name: string;
  paths: ReadonlySet<string>;
}

/** Everything a save needs from the folder on screen, taken when the person pressed the button. */
export interface SaveRequest {
  chosen: readonly Chosen[];
  /** The folder's files, by the path each is listed under. */
  files: ReadonlyMap<string, FolderFile>;
  /** The checks on screen, which decided what every fix shown does. */
  kinds: TextIssueKind[];
  onFile: Step;
  /** Whether the folder is still the one on screen, asked after any wait on the person and before anything is written. */
  current: () => boolean;
}

/** What a save did, with the archive of corrected copies when it handed over copies rather than writing. */
export interface Saved extends RunOutcome {
  copies?: string;
}

/** The calls only a shell answers beside the folder: the team's rules, ProPresenter's own lists and workspaces, the backup folder. */
export interface Shell extends Pick<DesktopBridge, "loadTeamRules" | "readConfiguration" | "workspaces" | "showBackups"> {
  openWorkspace(root: string): Promise<Opened>;
}

/** What a recovery did, with the folder as it is listed now, as the files a scan reads, once anything was written. */
export interface Recovered extends Omit<NativeRecovered, "folder"> {
  listed?: { native: NativeFolder; files: FolderFile[] };
}

/** A run stopped half done in the folder open (#189), which only the desktop shell finds, and finishes or puts back as the person chooses. */
export interface StoppedRuns extends Pick<DesktopBridge, "stoppedRun" | "closeStoppedRun"> {
  recover(journal: string, choices: NativeRecoveryChoices): Promise<Recovered>;
}

/** A ProPresenter 22 presentation's revisions, which only a shell reads. */
export type HistoryReads = Pick<DesktopBridge, "history" | "revision" | "compareRevisions">;

export interface FolderSource {
  /** How a folder is opened here, which the controls that open one are worded by and choose between. */
  readonly access: FolderAccess;
  readonly writes: Writes;
  /** Null in a browser, which has no shell to ask. */
  readonly shell: Shell | null;
  /** Null where no folder opened can be a ProPresenter 22 workspace. */
  readonly history: HistoryReads | null;
  /** Null where nothing is written by the shell: a browser, and the page the MCP server serves, which offers none. */
  readonly stopped: StoppedRuns | null;
  /** Ask the person for a folder. Null when they dismissed the dialog. */
  open(): Promise<Opened | null>;
  /** The folder open last time, or null if there was none or it is gone. */
  reopen(): Promise<Reopened | null>;
  /** Let go of the folder open last time, so the next visit starts on none. */
  forget(): Promise<void>;
  /** Hand over an archive of every chosen file as it stands. Only a source that writes `page` takes one. */
  backUp(chosen: readonly Chosen[], files: ReadonlyMap<string, FolderFile>, onFile: Step): Promise<Backup>;
  /** Write the ticked lines and macros, or hand over corrected copies. Null when the folder stopped being the one on screen before anything was written. */
  save(request: SaveRequest): Promise<Saved | null>;
}

/** The person did not let the page write to the folder. */
export class PermissionNeeded extends Error {
  constructor() {
    super("permissionNeeded");
    this.name = "PermissionNeeded";
  }
}

/** The browser's folder picker could not be used; the directory input stands in. */
export class PickerUnavailable extends Error {
  constructor() {
    super("pickerUnavailable");
    this.name = "PickerUnavailable";
  }
}

/** The ticked lines and macros of each file as the edits `fixFiles` takes, together: each line one edit, each macro one change. */
export const asEdits = (chosen: readonly Chosen[]) =>
  chosen.map(({ path, fixes, macros }) => ({ path, edits: [...fixes, ...macros.map((row) => row.change!)] }));
