import type { RuleConfiguration, RuleSet } from "./rules";
import type { TextIssueKind } from "./presentation";
import type { RunOutcome } from "./outcomes";
import type { Group, Row } from "./song-view";
import type { StructureDifference } from "./structure-diff";
import type { MacroFixRequest } from "./macro-fixes";
import type { PlannedChange } from "./planned-change";
import type { RevisionAuthor } from "./revision";
import type { RecoveryView } from "./review-data";

/**
 * What the desktop app's shell offers the page, and nothing more.
 *
 * The page runs sandboxed, with no Node and no file system: everything it
 * reads comes through here, and the only thing it can change on disk is the
 * set of lines and macros a person ticked. There is deliberately no call
 * that writes bytes to a path. The shell reads each file again, works the
 * fixes out again from what it read, and writes them through `packages/node`, the same
 * path the MCP server uses, where the four guards in AGENTS.md are kept.
 *
 * Types only, so the page, the shell's preload and its main process agree on
 * one contract without the page importing anything that needs Node.
 */

/** A presentation the shell found under a folder it opened. */
export interface NativeFile {
  /** Real and absolute: what the shell is asked to read, and what it resolves again inside the folder before it does. */
  path: string;
  /** Relative to the folder, with `/` between segments whatever the system. */
  relative: string;
  name: string;
}

export interface NativeFolder {
  /** The folder's real, absolute path, which the browser could never show. */
  root: string;
  name: string;
  /** Set when the folder is a ProPresenter 22 workspace: one database, no files. */
  database?: {
    /** As ProPresenter names it, when its registry lists it. */
    name?: string;
    /** Synced through ProPresenter Cloud: every write to it comes with the Cloud warning. */
    cloud: boolean;
  };
  files: NativeFile[];
  /** The walk stopped at its limit, so some presentations are not listed. */
  truncated: boolean;
}

/** One ProPresenter 22 workspace from ProPresenter's own registry. */
export interface NativeWorkspace {
  root: string;
  name: string;
  /** The one ProPresenter opens. */
  active: boolean;
  cloud: boolean;
}

export interface NativeRead {
  bytes: Uint8Array;
  /**
   * What applying checks the file against: of the file's bytes, or for a
   * database document, of its stored snapshot. Handed back with the lines
   * chosen, so a file that changed since it was read is left alone.
   */
  sha256: string;
}

/** A line as the person saw it, ticked. */
export interface ChosenLine {
  boxIndex: number;
  lineIndex: number;
  before: string;
  /** Null when the line is removed. */
  after: string | null;
}

/**
 * A macro a person ticked to be added to a slide: what was asked, and the
 * change as it was shown and the macro it adds, which planning it again on
 * the file as read now must give exactly.
 */
export interface ChosenChange {
  request: MacroFixRequest;
  shown: PlannedChange;
  /** The macro offered, by uuid, which the words shown do not say: the one planned again must be it. */
  uuid: string | null;
}

/** The lines and macros ticked in one presentation, and what the page knew of it when they were shown. */
export interface ChosenFile {
  path: string;
  sha256: string;
  /** The checks that were switched on and shown, which decide what each fix does. */
  kinds: TextIssueKind[];
  lines: ChosenLine[];
  /** Macros a team's rules found missing, each added to its slide. */
  changes?: ChosenChange[];
}

/** The team's rules as the shell found them, read and never written. */
export interface NativeRules {
  set: RuleSet;
  /** `RULES.md` has changed since `rules.json` was compiled from it. */
  stale: boolean;
  /** No `rules.json` was found, so the default text checks stand in. */
  defaulted: boolean;
  /** Where each was found, when it was. Neither means the team has no rules written down. */
  markdown?: string;
  json?: string;
}

/** ProPresenter's configured groups and macros for the folder open, and why a list is missing. */
export interface NativeConfiguration extends RuleConfiguration {
  problems: string[];
}

/** One revision of a presentation in a ProPresenter 22 workspace: a run of saves by one computer. */
export interface NativeRevision {
  /** What the other history calls name it by. */
  id: string;
  /** ISO 8601, by the clock of the computer that saved it; unset for the upgrade, which records no time. */
  from?: string;
  to?: string;
  by: RevisionAuthor;
  /** The computer's peer id, which is all a database says of another computer. */
  peer: string;
  /** ProPresenter's own, or ours, where it named what it did. */
  message?: string;
  /** How many saves it is made of. */
  changes: number;
  /** ProPresenter only recorded the arrangement the song was opened on. */
  openedOnly: boolean;
}

export interface NativeHistory {
  /** Oldest first. */
  revisions: NativeRevision[];
}

/** What two revisions of a presentation say, side by side, and what changed in its structure between them. */
export interface NativeRevisionComparison {
  rows: Row[];
  structure: StructureDifference[];
}

export interface DesktopBridge {
  /**
   * Set on the bridge the MCP server serves the app with (`served.ts`),
   * which only reads: `applyFixes` and `showBackups` are refused there, and
   * the page says how changes are made instead.
   */
  readOnly?: boolean;
  /** Show the system's folder dialog. Null when it was dismissed. */
  pickFolder(): Promise<NativeFolder | null>;
  /** The folder open last time, read again, or null if there was none or it is gone. */
  reopenLast(): Promise<NativeFolder | null>;
  forgetLast(): Promise<void>;
  /** ProPresenter 22's workspaces on this computer, the active one first. */
  workspaces(): Promise<NativeWorkspace[]>;
  /** Open one of the workspaces `workspaces()` listed. Nothing else can be opened by path. */
  openWorkspace(root: string): Promise<NativeFolder>;
  /** Read one file the open folder listed. */
  read(path: string): Promise<NativeRead>;
  /** Back up, fix and read back the ticked lines. The only call that changes anything. */
  applyFixes(files: ChosenFile[]): Promise<RunOutcome>;
  /** Read the team's `RULES.md` and `rules.json` where the shell looks for them. Changes nothing. */
  loadTeamRules(): Promise<NativeRules>;
  /**
   * ProPresenter's configured groups and macros for the folder open, so the
   * rules match a slide's macro by uuid as everywhere else. Changes nothing.
   */
  readConfiguration(): Promise<NativeConfiguration>;
  /** Open a backup folder this session's runs made in the system's file manager. */
  showBackups(folder: string): Promise<void>;
  /** The run stopped half done in the folder open, if there is one, as the person is to be shown it. Changes nothing. */
  stoppedRun(): Promise<NativeStoppedRun | null>;
  /**
   * Finish or put back, song by song, the run `stoppedRun()` last showed, in
   * the folder still open: backed up, written and read back as a save is.
   */
  recover(journal: string, choices: NativeRecoveryChoices): Promise<NativeRecovered>;
  /** Stop showing a run `stoppedRun()` last showed as no longer recoverable, once the person has seen it. Changes nothing in the folder. */
  closeStoppedRun(journal: string): Promise<void>;
  /** A presentation's revisions, for one the open ProPresenter 22 workspace listed. Changes nothing. */
  history(path: string): Promise<NativeHistory>;
  /** What a presentation's slides said at one of its revisions. Changes nothing. */
  revision(path: string, id: string): Promise<{ groups: Group[] }>;
  /** What changed in a presentation from one of its revisions to another. Changes nothing. */
  compareRevisions(path: string, from: string, to: string): Promise<NativeRevisionComparison>;
}

/**
 * A run stopped between renaming or moving songs and updating the playlist
 * entries following them (#189), in the folder open, as the review page
 * shows it (`RecoveryView`, its `chosen` always empty here: nothing is
 * chosen for the person); or one still under way in another Presenter
 * Garage, with nothing to choose.
 */
export type NativeStoppedRun = RecoveryView | { kind: "inProgress" };

/** What the person chose for each song shown, by the song's own number in the run. */
export type NativeRecoveryChoices = Record<string, "finish" | "putBack">;

/** What a recovery did, file by file, as a save says it, and whether the run is recovered as chosen. */
export interface NativeRecovered extends RunOutcome {
  recovered?: boolean;
  /** How many of the run's playlist changes follow none of its songs: never made, to be planned again. */
  unwritten?: number;
  /** The folder as it is listed now, once anything was written, for the page to read again: a song put back is where it was. */
  folder?: NativeFolder;
}

/** The global the shell's preload puts the bridge on. */
export const BRIDGE_GLOBAL = "presenterGarage";

/** The desktop shell's bridge, when the page is running inside it. */
export function desktopBridge(): DesktopBridge | undefined {
  return (globalThis as Record<string, unknown>)[BRIDGE_GLOBAL] as DesktopBridge | undefined;
}
