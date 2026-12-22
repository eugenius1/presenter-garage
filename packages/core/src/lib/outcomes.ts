import type { FixRefusal } from "./fixes";
import type { RangeRefusal } from "./database-edit";

/**
 * What a run that writes presentations says it did: file by file, what was
 * written and why the rest was left alone, or why nothing was written at
 * all.
 *
 * Every surface that writes answers in these terms -- `applyPlan()` in
 * `packages/node`, the desktop shell, the browser's own write path -- and
 * the page says each in the person's language. They live apart from any
 * one surface's contract so that `packages/node` does not reach into the
 * desktop app's for them.
 */

/** Why a presentation was left alone. Every one has a sentence under `refusals` in the dictionaries. */
export type FileRefusal =
  | FixRefusal
  | "moved"
  | "backupFailed"
  | "writeFailed"
  | "readBackFailed"
  | "attributeRanges"
  | "rolledBack"
  /** In a browser, not in the last backup the page handed over, or changed since it was taken (guard 2). */
  | "notBackedUp"
  /** Renamed or moved to a name the library it would be in has taken since the plan was made. */
  | "nameTaken"
  /** Renamed or moved, and its old file would not go: the new one was taken away again, so nothing changed. */
  | "notRemoved"
  /** To be renamed or moved, and a playlist plays it now, as it did not when the plan was made: `detail` names the playlists. */
  | "inPlaylist"
  /** To be renamed or moved, and the playlists could not be read just before writing, so whether one plays it cannot be told. */
  | "playlistsUnread"
  /** To be renamed or moved, with the playlist entries that play it following it, and the playlists could not be written: `detail` says why. */
  | "playlistsUnwritten"
  /** The playlists, whose entries were to follow songs renamed or moved, when none of those songs was: left as they were. */
  | "noneFollowed"
  /** The playlists, whose entries were to follow songs renamed or moved, when an entry once followed would not have opened its song at its new path, read just after the songs were written: left as they were, `detail` naming the entries. */
  | "followsAstray"
  /** In a ProPresenter 22 workspace, renamed, and the workspace's library list could not take the new name with it: left as it was, `detail` the system's words. */
  | "libraryUnwritten"
  /** In a ProPresenter 22 workspace, to be renamed, and a playlist library is not on this computer, so whether one plays it cannot be told. */
  | "playlistsAway"
  /** A duplicate to be marked whose copy kept has changed, gone or been renamed since its set was shown: `detail` says which. */
  | "keptChanged"
  /** Another Presenter Garage process was replacing the same file at that moment (two reviews applied at once): left as it is, `detail` naming that process. */
  | "locked"
  /**
   * Written, but its folder not flushed (a disk that cannot, or a flush that
   * failed): renamed or moved, a power cut just after could keep both names
   * or neither; the playlists, written in place, could lose the change. The
   * backup holds it either way.
   */
  | "notFlushed"
  /** ProPresenter's presentation playlists, in a folder of `.pro` files, while ProPresenter runs: it keeps them open and saves them when it quits. */
  | "propresenterRunning";

export interface FileOutcome {
  path: string;
  /** Lines of text chosen in it. */
  lines: number;
  /** Structural changes chosen in it besides, when there are any: never counted as lines. */
  structural?: number;
  written: boolean;
  /** Where its copy from before the change is, once it was made. */
  backup?: string;
  /** Where it is now, once a rename or a move to another library put it there. */
  renamedTo?: string;
  /**
   * Renamed or moved, and its playlist entries could not be made to follow
   * it after all: they still name its old path, the playlists' backup with
   * the run's. A state beside `reason`, never in its place, so a reason such
   * as `notFlushed` is still said; its sentence is `entriesBroken` beside
   * `refusals` in the dictionaries.
   */
  entriesBroken?: true;
  /**
   * In a ProPresenter 22 workspace, written and read back as promised: under
   * the store's exclusive lock, taken before anything was read and held
   * until the commit, its row read back inside the transaction and again
   * from a connection of its own after it. Never set beside a `reason`.
   */
  verified?: "lockedAndReadBack";
  reason?: FileRefusal;
  /** For `attributeRanges`, why the formatting could not be moved. */
  rangeReason?: RangeRefusal;
}

/**
 * Why a file's outcome is as it is, in a dictionary's words: its reason's
 * sentence with the system's own words after it, then, for a song whose
 * playlist entries could not follow it, that as well, so neither hides the
 * other.
 */
export function outcomeWhy(
  words: { refusals: Record<FileRefusal, string>; entriesBroken: string },
  file: Pick<FileOutcome, "reason" | "entriesBroken"> & { detail?: string }
): string {
  const reason = [file.reason && words.refusals[file.reason], file.detail].filter(Boolean).join(": ");
  return [reason, file.entriesBroken && words.entriesBroken].filter(Boolean).join("; ");
}

/**
 * Why a ProPresenter 22 workspace cannot be written at all, which refuses a
 * whole run before anything is written. `packages/node` throws these as
 * `DatabaseRefused`, so a refusal added there has a sentence here or does
 * not compile.
 */
export type DatabaseRefusalCode = "propresenterOpen" | "unverifiedWorkspace";

/**
 * Why nothing at all was written. Each has a sentence under
 * `runRefusals` in the dictionaries; `failed` shows `detail`.
 */
export type RunRefusal = DatabaseRefusalCode | "failed";

export interface RunOutcome {
  /** The folder this run's backups went into. */
  backupFolder?: string;
  files: FileOutcome[];
  /** Set when the run refused before anything was written. */
  refused?: { code: RunRefusal; detail: string };
}
