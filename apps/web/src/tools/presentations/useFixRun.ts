import { useState, type RefObject } from "react";
import type { FolderFile } from "@presenter-garage/core/lib/folder";
import type { TextIssueKind } from "@presenter-garage/core/lib/presentation";
import type { FileOutcome, RunRefusal } from "@presenter-garage/core/lib/outcomes";
import { PermissionNeeded, type Backup, type Chosen, type FolderSource } from "./source";

/**
 * Running the long jobs that write: a backup, a save, corrected copies.
 *
 * What each does is the folder source's (`source.ts`), which knows how its
 * folder is written; this keeps what the page shows of it -- the bar, what
 * the last run said, the backup on hand -- and asks the source only what it
 * can do. Every run writes only the lines and macros in `chosen`, which are
 * the ones left ticked.
 */

/**
 * Let the browser paint, at most once a frame.
 *
 * Reading, decoding, editing and re-encoding a file are quick enough that a
 * run of several hundred never gives the main thread back on its own: the
 * awaits inside it resolve as microtasks, so React flushes the progress state
 * and nothing is drawn. Measured on a real run of 57 files, the bar painted
 * three times -- it showed 14, then 56, then disappeared.
 *
 * Yielding on every file would cost more than it buys: `setTimeout` is clamped
 * to about four milliseconds, which on a whole workspace is seconds of waiting
 * added to make a bar move. So the main thread goes back only once the frame
 * it would have been drawn in has passed, and through `scheduler.yield` where
 * the browser has it, which returns without the clamp.
 */
function painter() {
  const scheduler = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
  let last = performance.now();

  return async () => {
    const now = performance.now();
    if (now - last < 16) return;
    last = now;
    if (scheduler?.yield) await scheduler.yield();
    else await new Promise((resolve) => setTimeout(resolve, 0));
  };
}

/** How far a run has got, and which phase it is. */
export interface Progress {
  /**
   * Which phase: "Saving {n}…", "Backing up {n}…", "Fixing {n}…". A key into
   * the dictionary rather than its text, so a language switched mid-run is
   * the language the caption is in.
   */
  verb: "applying" | "backingUp" | "fixing";
  path: string;
  /** Files finished, and how many there are altogether. */
  done: number;
  total: number;
}

/** What a run did with one file, as much of it as the page shows. */
export type Outcome = Pick<FileOutcome, "path" | "reason" | "rangeReason">;

interface FixRunInputs {
  /** Where the folder on screen came from, which writes what is chosen in it. */
  source: FolderSource;
  /** The files of the folder on screen, and the same by path. */
  files: FolderFile[];
  fileByPath: ReadonlyMap<string, FolderFile>;
  /** The fixes still ticked, by file: its lines, and the macros a team's rules found missing, each added to its slide. */
  chosen: Chosen[];
  /** The kinds on screen, which decided what every fix shown does. */
  shown: ReadonlySet<TextIssueKind>;
  /** The open whose folder is on screen: a run that finds it moved on leaves the screen alone. */
  displayed: RefObject<number>;
  /** Read these files again, keeping what is unticked: the chosen ones after a shell's save, the whole folder after a page's. */
  rescan: (list: FolderFile[], mine: number) => Promise<void>;
}

export function useFixRun({ source, files, fileByPath, chosen, shown, displayed, rescan }: FixRunInputs) {
  /** Whether the system would not open the backup folder when asked. */
  const [backupsUnshown, setBackupsUnshown] = useState(false);
  const [backup, setBackup] = useState<Backup | null>(null);
  const [outcomes, setOutcomes] = useState<Outcome[] | null>(null);
  const [savedZip, setSavedZip] = useState<string | null>(null);
  // The permission refusal is ours to word, so it is kept as a fact and
  // worded at render; anything else is an error's own message.
  const [fixError, setFixError] = useState<"permissionNeeded" | { message: string } | null>(null);
  /**
   * Whether a run is under way, and how far through it is.
   *
   * A workspace is hundreds of files and every one is decoded, edited,
   * re-encoded and read back, so a run lasts long enough that a reader needs
   * to see it moving. Kept as a count rather than a fraction so the caption
   * can say "12 of 57" -- a bar alone shows that something is happening but
   * not how much of it is left.
   */
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  /** What the last run said of itself as a whole: where the shell put its backups, or why it wrote nothing. */
  const [lastRun, setLastRun] = useState<{
    backupFolder?: string;
    refused?: { code: RunRefusal; detail: string };
  } | null>(null);

  function clearRun() {
    setBackup(null);
    setOutcomes(null);
    setSavedZip(null);
    setFixError(null);
    setLastRun(null);
    setBackupsUnshown(false);
  }

  /** Whether the backup on hand covers every file about to be written. The source refuses any it does not, whatever this says. */
  const backedUp = backup !== null && chosen.every((plan) => backup.paths.has(plan.path));

  /**
   * Run one of the long jobs below, reporting each file as it starts.
   *
   * `step` is shaped to be handed straight to `fixFiles` as `onFile`.
   */
  async function run(
    verb: Progress["verb"],
    body: (step: (path: string, done: number, total: number) => Promise<void>) => Promise<void>
  ) {
    setFixError(null);
    setRunning(true);
    const paint = painter();
    try {
      await body(async (path, done, total) => {
        setProgress({ verb, path, done, total });
        await paint();
      });
    } catch (e) {
      setFixError({ message: (e as Error).message });
    } finally {
      setRunning(false);
      setProgress(null);
    }
  }

  /** The files about to change, exactly as they stand, as one archive. */
  const downloadBackup = () => {
    // A backup of a folder no longer on screen covers nothing in the one that is.
    const mine = displayed.current;
    return run("backingUp", async (step) => {
      const taken = await source.backUp(chosen, fileByPath, step);
      if (mine === displayed.current) setBackup(taken);
    });
  };

  /**
   * Write what is ticked as this folder's source writes it: through the
   * desktop shell, which backs up, writes and reads back itself; into the
   * folder from this page, behind the backup; or as corrected copies.
   */
  async function save() {
    // The checks on screen now, which decided what every fix shown does.
    const kinds = [...shown];
    // The folder the save is for: one opened while it runs has files of its own.
    const mine = displayed.current;
    const { writes } = source;
    await run(writes === "download" ? "fixing" : "applying", async (onFile) => {
      let result;
      try {
        result = await source.save({ chosen, files: fileByPath, kinds, onFile, current: () => mine === displayed.current });
      } catch (e) {
        if (!(e instanceof PermissionNeeded)) throw e;
        if (mine === displayed.current) setFixError("permissionNeeded");
        return;
      }
      if (!result || mine !== displayed.current) return;
      setLastRun({ backupFolder: result.backupFolder, refused: result.refused });
      setBackupsUnshown(false);
      // A refused run replaces the last run's outcomes too: an earlier success is not this run's.
      setOutcomes(result.refused ? null : result.files);
      if (result.copies) setSavedZip(result.copies);
      // Read again what the run may have changed, so what is on screen is what
      // is on disk, a line or macro left unticked staying unticked: through a
      // shell, only the files it saved, since nothing else can have changed and
      // reading a whole workspace through it again is seconds of copying for
      // nothing; from this page, which saves file by file, the folder.
      if (writes === "shell") await rescan(chosen.flatMap((plan) => fileByPath.get(plan.path) ?? []), mine);
      if (writes === "page") {
        // The backup describes files that no longer look like that.
        setBackup(null);
        await rescan(files, mine);
      }
    });
  }

  return {
    backup,
    backedUp,
    outcomes,
    setOutcomes,
    savedZip,
    fixError,
    running,
    progress,
    lastRun,
    backupsUnshown,
    setBackupsUnshown,
    clearRun,
    downloadBackup,
    save,
  };
}

export type FixRun = ReturnType<typeof useFixRun>;
