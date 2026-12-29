import path from "node:path";
import { hashAt, recordedPaths, unsettledJournals } from "./journal";
import { samePath } from "./renames";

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

/** Whether two paths may name one file: the same file where both resolve, or alike however cased or composed, which a disk may read as one. */
const mayBeSame = async (a: string, b: string) =>
  (await samePath(a, b)) || path.resolve(a).normalize("NFC").toLowerCase() === path.resolve(b).normalize("NFC").toLowerCase();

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
 *   the folder renamed), by what a file about to be written holds: the
 *   playlists as the run read them, or a song as it wrote it.
 */
export async function openRunWritten(journalsDir: string, writes: readonly string[]): Promise<{ kind: OpenRunKind; backupFolder: string; files: string[] } | undefined> {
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
  if (displaced.length > 0) {
    // Each file about to be written read once, only while a run's workspace has moved.
    const held = new Map<string, string>();
    for (const file of writes) held.set(file, await hashAt(file));
    for (const run of displaced) {
      const recorded = new Set([run.journal.playlists.sha256, ...run.journal.songs.map((s) => s.written)]);
      const files = writes.filter((file) => recorded.has(held.get(file)!));
      if (files.length > 0) return { kind: "displaced", backupFolder: run.backupFolder, files };
    }
  }
  return undefined;
}
