import path from "node:path";
import { hashAt, recordedPaths, unsettledJournals, type Displaced } from "./journal";
import { samePath } from "./renames";
import { findPlaylists } from "./workspace";

/**
 * The guard over a run stopped half done (#189): until the person has
 * finished it or put it back, no other plan may write the files its journal
 * records, or the run could no longer be recovered
 * (docs/adr/0005-path-changes.md). `applyPlan()` asks before any lock or
 * backup, and again inside the playlists' lock.
 *
 * Protecting is kept apart from offering: what is offered is only a run of
 * the open root's own workspace (`findJournal()`), but every journal
 * recorded protects its files, whatever root is open, and whatever can be
 * told of it now. A forged record or journal can only refuse more.
 */

/** Why a run's files are not to be written now. */
export type OpenRunKind =
  /** Stopped half done, waiting to be finished or put back. */
  | "open"
  /** Under way in another process. */
  | "inProgress"
  /** A file it recorded cannot be read now. */
  | "unreadable"
  /** Its journal cannot be read now, its backup folder out of reach. */
  | "unreachable"
  /** Its workspace is no longer at the root it recorded; its files known by what they hold. */
  | "displaced";

/** A path folded as a disk that ignores case and composition may read it. */
const folded = (p: string) => p.normalize("NFC").toLowerCase();

/** Whether two paths may name one file: the same file where both resolve, or alike however cased or composed, which a disk may read as one. */
const mayBeSame = async (a: string, b: string) =>
  (await samePath(a, b)) || folded(path.resolve(a)) === folded(path.resolve(b));

/**
 * A run whose files `writes` would change -- its playlists, or a song it
 * moved, at its old path or its new -- and which of them, with why it is
 * protected; undefined where none. Every journal recorded is looked at, not
 * only the one offered first, which may be an older one that no longer
 * matches and has nothing left to protect:
 *
 * - one stopped half done, under way in another process, or with a file it
 *   recorded unreadable now, by the paths it records;
 * - one whose journal cannot be read now, by the paths its record names;
 * - one whose workspace has moved since (a disk mounted under another name,
 *   the folder renamed), in a root whose playlists still hold what the run
 *   read of them: those playlists, and a song at the place in it the run
 *   moved one to, holding what the run wrote there (`displacedWritten()`).
 */
export async function openRunWritten(journalsDir: string, roots: readonly string[], writes: readonly string[]): Promise<{ kind: OpenRunKind; backupFolder: string; files: string[] } | undefined> {
  if (writes.length === 0) return undefined;
  const recordedRoot = (recorded: unknown) => (typeof recorded === "string" && path.isAbsolute(recorded) ? recorded : undefined);
  const overlap = async (recorded: readonly string[]) => {
    const files: string[] = [];
    for (const file of recorded) {
      for (const written of writes) {
        if (await mayBeSame(file, written)) {
          files.push(file);
          break;
        }
      }
    }
    return files;
  };
  const { unsettled, unreachable, displaced } = await unsettledJournals(journalsDir, recordedRoot);
  for (const found of unsettled) {
    const kind = found.state.kind;
    if (kind !== "open" && kind !== "inProgress" && kind !== "unreadable") continue;
    const files = await overlap(recordedPaths(found.journal));
    if (files.length > 0) return { kind, backupFolder: found.backupFolder, files };
  }
  for (const run of unreachable) {
    const files = await overlap(run.paths);
    if (files.length > 0) return { kind: "unreachable", backupFolder: run.backupFolder, files };
  }
  for (const run of displaced) {
    const files = await displacedWritten(run, roots, writes);
    if (files.length > 0) return { kind: "displaced", backupFolder: run.backupFolder, files };
  }
  return undefined;
}

/**
 * The files of `writes` that are a displaced run's own, its workspace taken
 * to be a root whose playlists hold exactly what the run read of them: those
 * playlists, and any song at the place, under the root's ProPresenter
 * folder, that the run moved one to under its own, holding what it wrote
 * there. Another workspace, or a song of the same bytes elsewhere in this
 * one, is never taken for it.
 */
async function displacedWritten(run: Displaced, roots: readonly string[], writes: readonly string[]): Promise<string[]> {
  const recordedShow = path.dirname(path.dirname(run.journal.playlists.path));
  const files: string[] = [];
  for (const root of roots) {
    const playlists = await findPlaylists([root]);
    if (playlists === undefined || (await hashAt(playlists)) !== run.journal.playlists.sha256) continue;
    const show = path.dirname(path.dirname(playlists));
    for (const file of writes) {
      if (files.includes(file)) continue;
      if (await mayBeSame(file, playlists)) {
        files.push(file);
        continue;
      }
      const place = folded(path.relative(show, file));
      for (const song of run.journal.songs) {
        if (folded(path.relative(recordedShow, song.to)) === place && (await hashAt(file)) === song.written) {
          files.push(file);
          break;
        }
      }
    }
  }
  return files;
}
