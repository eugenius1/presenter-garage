import fs from "node:fs/promises";
import path from "node:path";
import { applyPlaylistChanges } from "@presenter-garage/core/lib/playlist-plan";
import type { PlaylistChange } from "@presenter-garage/core/lib/playlist-change";
import type { PlaylistChangeView } from "@presenter-garage/core/lib/playlist-view";
import { appDataDir, PRIVATE_DIR, syncDir } from "./backup-dir";
import { lockFile } from "./file-lock";
import { sha256 } from "./hash";
import { bytesReplacer, bytesReviver } from "./json-bytes";
import { writeNew } from "./new-file";
import { nameTakenBy } from "./path-change";
import { samePath } from "./renames";
import { UserError, findPlaylists, isInside, readFoundFile } from "./workspace";

/**
 * The journal of a run that renames or moves a song in a folder of `.pro`
 * files and makes its playlist entries follow it: two writes, the songs
 * then `Playlists/Library`, with nothing between them to finish or undo the
 * pair if the run stops there (#189, docs/adr/0005-path-changes.md).
 *
 * Written into the run's own backup folder after the backups and before the
 * first write, and read back, as a backup is (guard 2); a run that cannot
 * make it writes nothing. The run holds its lock from before it is written
 * until it is closed or the run ends, so no other server takes a run still
 * under way for one that stopped. Closed by a second file beside it, made
 * once (`journal.done.json`), never by rewriting it: once the playlists are
 * written, once nothing is left half done, or once a person has chosen how
 * to recover it, or seen that it can no longer be.
 *
 * Only a journal this server wrote is taken: each is recorded by its hash
 * in the app's own `Journals` folder (as a plan's is in `Reviews`), and one
 * naming any file but a `.pro` file inside its workspace, or playlists but
 * its workspace's own, is not taken at all. What recovering one writes is
 * `applyRecovery()`'s, under the four guards.
 */

export const JOURNAL = "journal.json";
export const JOURNAL_DONE = "journal.done.json";

/** Where journals are recorded when nobody says: the app's own data folder, beside its backups and reviews. */
export const defaultJournalsDir = () => appDataDir("Journals");

/** A song whose path the run changes, and whose playlist entries follow it. */
export interface JournalSong {
  /** The number of its rename's or move's change, which its entries follow. */
  n: number;
  from: string;
  to: string;
  /** The change as planned: a rename's names, or a move's libraries, as they are and as they would be. */
  edit: { kind: "renamePresentation" | "movePresentation"; before: string; after: string };
  /** SHA-256 of the file as it was, at `from`, and as written, at `to`. */
  original: string;
  written: string;
}

export interface Journal {
  version: 1;
  root: string;
  at: string;
  songs: JournalSong[];
  playlists: {
    path: string;
    /** Of the playlists as they were before the run, which the run backed up at `backup`. */
    sha256: string;
    backup: string;
    seen: Record<string, string>;
    /** The entries following each song, as planned, with how a person is shown each. */
    changes: { n: number; follows: number; change: PlaylistChange; view: PlaylistChangeView }[];
    /** How many of the run's playlist changes follow none of these songs: never written by a recovery, to be planned again. */
    others: number;
  };
  /** By song, the follows of its own file, read back once it is written (`astrayAfter()`). */
  lands: { song: string; to: string; entries: { said: string; lands: string }[] }[];
}

/** What the disk says of a journal now. */
export type JournalState =
  /** The run's songs whose path did change, the playlists as they were: a person may finish it, or put the songs back. */
  | { kind: "open"; moved: JournalSong[] }
  /** The disk no longer matches it: neither is offered, and its backup folder is named. */
  | { kind: "mismatch"; backup: string; why: { path: string; how: "changed" | "gone" | "both" }[] }
  /** Another process holds it: a run still under way, or one recovering it. */
  | { kind: "inProgress" };

export interface FoundJournal {
  file: string;
  hash: string;
  backupFolder: string;
  journal: Journal;
  state: JournalState;
}

/**
 * Whether a file written is surely on the disk before the journal's done
 * file: written with nothing said against it, and its folder flushed, which
 * `syncDir()` cannot do on Windows. Otherwise the journal is left open, and
 * the next `findJournal()` closes it once the disk shows the run finished,
 * at no cost: a done file outliving what it vouches for would hide a run
 * half done.
 */
export const surelyWritten = (file: { written: boolean; reason?: string }) => file.written && !file.reason && process.platform !== "win32";

/**
 * Whether a file came back written as planned, read back included: with
 * nothing said against it, or only that its folder's flush could not be said
 * (`notFlushed`), which leaves the journal for the next look to close but is
 * no failure. A file that did not read back as written (`readBackFailed`) is
 * guard 4 failing, never recovered.
 */
export const writtenAsPlanned = (file: { written: boolean; reason?: string }) => file.written && (!file.reason || file.reason === "notFlushed");

/**
 * Whether every folder a journal's run wrote into -- each song's, at its old
 * path and its new, and the playlists' -- could be flushed. A run that could
 * not say so leaves its journal open, and a later look that finds the disk
 * settled closes it only through this: a done file kept over a rename a power
 * cut then lost would hide the run half done for good. On a disk that cannot
 * flush a folder the journal stays open, offering nothing while the disk
 * reads as settled. A folder no longer there counts as flushed. On Windows
 * `syncDir()` does nothing (ADR 0005).
 */
async function flushedAll(journal: Journal): Promise<boolean> {
  const dirs = new Set([...journal.songs.flatMap((s) => [path.dirname(s.from), path.dirname(s.to)]), path.dirname(journal.playlists.path)]);
  for (const dir of dirs) {
    try {
      await syncDir(dir);
    } catch (e) {
      // A folder gone since (a move's old library deleted, say) holds nothing to lose.
      if (!GONE.has((e as NodeJS.ErrnoException).code ?? "")) return false;
    }
  }
  return true;
}

const GONE = new Set(["ENOENT", "ENOTDIR"]);

/** How a journal was closed. */
export type ClosedAs = "written" | "nothingHalfDone" | "recovered" | "mismatched";

/** A journal a live run holds: closed once nothing is half done, and let go when the run ends. */
export interface OpenJournal {
  file: string;
  close(how: ClosedAs): Promise<void>;
  release(): Promise<void>;
}

/** The folder journals are recorded in, made if need be, refused inside a workspace: there it would be a write to it. */
async function openJournalsDir(dir: string, roots: readonly string[]): Promise<string> {
  await fs.mkdir(dir, { recursive: true, mode: PRIVATE_DIR });
  const real = await fs.realpath(dir);
  if (roots.some((root) => root === real || isInside(root, real))) throw new Error(`the folder journals are recorded in, ${real}, is inside a workspace`);
  // Made just now, perhaps: its own name flushed too, or a power cut could take the folder and every record in it.
  await syncDir(path.dirname(real));
  return real;
}

/**
 * Write `journal` into `backupFolder` and record it, holding its lock from
 * before the first byte: written once, read back, its folder flushed, then
 * its hash recorded in `journalsDir` and that folder flushed. Throws, with
 * its lock let go, where any step fails: the run then writes nothing.
 */
export async function startJournal(backupFolder: string, journal: Journal, journalsDir: string, roots: readonly string[]): Promise<OpenJournal> {
  const file = path.join(backupFolder, JOURNAL);
  const lock = await lockFile(file);
  if (!("release" in lock)) throw new Error(`its journal is locked: ${lock.detail}`);
  try {
    const bytes = new TextEncoder().encode(JSON.stringify(journal, bytesReplacer, 1));
    await writeNew(file, bytes, 0o600);
    if (Buffer.compare(await fs.readFile(file), bytes) !== 0) throw new Error(`${file} did not read back`);
    await syncDir(backupFolder);
    const recorded = await openJournalsDir(journalsDir, roots);
    const hash = sha256(bytes);
    // Its bytes flushed as well as its name: a record lost to a power cut leaves the run with nothing to find it by.
    // With the paths it protects, so a plan is still refused over them while the journal cannot be read (`openRunWritten()`).
    const paths = [journal.playlists.path, ...journal.songs.flatMap((s) => [s.from, s.to])];
    await writeNew(path.join(recorded, hash), new TextEncoder().encode(JSON.stringify({ file, paths })), 0o600);
    await syncDir(recorded);
    return { file, close: (how) => closeJournal(file, hash, recorded, how), release: lock.release };
  } catch (e) {
    await lock.release().catch(() => undefined);
    throw e;
  }
}

/**
 * Close a journal: its done file made once, beside it, and flushed; then
 * its record taken away, best effort, since the done file is what says it
 * is closed. Called holding its lock.
 */
export async function closeJournal(file: string, hash: string, journalsDir: string, how: ClosedAs): Promise<void> {
  const done = path.join(path.dirname(file), JOURNAL_DONE);
  try {
    await writeNew(done, new TextEncoder().encode(JSON.stringify({ at: new Date().toISOString(), how })), 0o600);
  } catch (e) {
    // Closed already, by another process between its look and this one's: closed all the same.
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
  await syncDir(path.dirname(file));
  await fs.rm(path.join(journalsDir, hash), { force: true }).catch(() => undefined);
  await syncDir(journalsDir).catch(() => undefined);
}

/**
 * Close a journal whose files no longer match it once a person has been
 * told so (on a review's page, or in a question put to them): never on an
 * answer only the model reads. Left as it is while another process holds it.
 */
export async function closeSeen(journalsDir: string, found: Pick<FoundJournal, "file" | "hash">): Promise<void> {
  const lock = await lockFile(found.file);
  if (!("release" in lock)) return;
  try {
    await closeJournal(found.file, found.hash, journalsDir, "mismatched");
  } finally {
    await lock.release();
  }
}

const exists = (file: string) => fs.stat(file).then(() => true, () => false);

/**
 * Whether a journal names only what a run in `root` could have written:
 * songs inside it, its own playlists, its backups beside it, and as its
 * playlist changes only entries following one of its own songs -- all that
 * finishing writes (`followsOf()`) and all the person is shown of it.
 */
async function trusted(journal: Journal, file: string, root: string): Promise<boolean> {
  const own = (p: unknown, extension?: string) =>
    typeof p === "string" && path.isAbsolute(p) && isInside(root, p) && (extension === undefined || path.extname(p).toLowerCase() === extension);
  if (!Array.isArray(journal.songs) || journal.songs.length === 0 || !journal.playlists) return false;
  if (!journal.songs.every((s) => own(s.from, ".pro") && own(s.to, ".pro") && (s.edit?.kind === "renamePresentation" || s.edit?.kind === "movePresentation"))) return false;
  if (typeof journal.playlists.backup !== "string" || !isInside(path.dirname(file), journal.playlists.backup)) return false;
  const songs = new Set(journal.songs.map((s) => s.n));
  const changes: unknown = journal.playlists.changes;
  if (!Array.isArray(changes) || !changes.every((c) => c?.change?.kind === "followSong" && typeof c.follows === "number" && songs.has(c.follows))) return false;
  const playlists = await findPlaylists([root]);
  if (playlists !== undefined) return (await fs.realpath(playlists).catch(() => undefined)) === journal.playlists.path;
  // Gone since: taken where they would be, in one of the root's ProPresenter folders as `findPlaylists()` looks, so the look
  // says them gone, with the run's backups, rather than passing the run over.
  for (const folder of [root, path.join(root, "ProPresenter")]) {
    const real = await fs.realpath(folder).catch(() => undefined);
    if (real !== undefined && path.join(real, "Playlists", "Library") === journal.playlists.path) return true;
  }
  return false;
}

/** Whether a run given `recorded` as its root ran in `root`'s workspace: the same folder, or its ProPresenter folder and the folder above it, which open as the same workspace (`findPlaylists()` looks in both). */
const sameWorkspace = (recorded: unknown, root: string) =>
  typeof recorded === "string" && (recorded === root || recorded === path.join(root, "ProPresenter") || path.join(recorded, "ProPresenter") === root);

/**
 * The first journal recorded in `journalsDir` for `root` that is not
 * closed, with what the disk says of it now; undefined where there is none.
 * One the disk shows nothing half done in, or the playlists already as
 * finishing it would leave them, is closed here, writing nothing in the
 * workspace. A journal another process holds is said to be in progress,
 * after any it does not hold.
 */
export async function findJournal(journalsDir: string, root: string): Promise<FoundJournal | undefined> {
  const { unsettled } = await unsettledJournals(journalsDir, (recorded) => (sameWorkspace(recorded, root) ? root : undefined));
  return unsettled.find((one) => one.state.kind !== "inProgress") ?? unsettled[0];
}

/**
 * Every journal recorded in `journalsDir` that is not closed, oldest first,
 * with what the disk says of each now; settled ones closed as
 * `findJournal()` closes them, or, where that fails, left for a later look.
 * `rootOf` takes the root a journal recorded and says which root to check it
 * against (`trusted()`: its playlists that root's, its songs inside it), or
 * that it is not one of these.
 */
async function unsettledJournals(journalsDir: string, rootOf: (recorded: unknown) => string | undefined): Promise<{ unsettled: FoundJournal[]; unreachable: Unreachable[] }> {
  // None made yet is none to find; a folder that cannot be read may hold one, so nothing that relies on this look goes on.
  const names = await fs.readdir(journalsDir).catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT") return [] as string[];
    throw new UserError(
      `The records of runs that may have stopped half done, in ${journalsDir}, cannot be read (${e.message}), so nothing is written until they can be.`
    );
  });
  const found: Omit<FoundJournal, "state">[] = [];
  const unreachable: Unreachable[] = [];
  for (const hash of names.filter((n) => /^[0-9a-f]{64}$/.test(n))) {
    const record = path.join(journalsDir, hash);
    // A record there that cannot be read may name a run: nothing that relies on this look goes on. One gone since is none.
    const text = await fs.readFile(record, "utf8").catch((e: NodeJS.ErrnoException) => {
      if (e.code === "ENOENT") return undefined;
      throw new UserError(`A record of a run that may have stopped half done, ${record}, cannot be read (${e.message}), so nothing is written until it can be.`);
    });
    if (text === undefined) continue;
    let said: { file?: unknown; paths?: unknown };
    try {
      said = JSON.parse(text) as typeof said;
    } catch {
      continue;
    }
    const file = said?.file;
    if (typeof file !== "string" || !path.isAbsolute(file)) continue;
    try {
      let bytes: Buffer;
      try {
        bytes = await fs.readFile(file);
      } catch {
        // Surely gone, its backup folder read and holding no journal, or not in a backup folder read: its record goes. Out of
        // reach otherwise, its backups on a disk not plugged in, say: its record stays, so the run is offered again once they
        // are back, and the paths it names are still protected meanwhile.
        if (await surelyGone(file)) await fs.rm(record, { force: true }).catch(() => undefined);
        else unreachable.push({ backupFolder: path.dirname(file), paths: Array.isArray(said.paths) ? said.paths.filter((p): p is string => typeof p === "string" && path.isAbsolute(p)) : [] });
        continue;
      }
      if (sha256(bytes) !== hash) continue;
      const journal = JSON.parse(bytes.toString("utf8"), bytesReviver) as Journal;
      const root = journal?.version === 1 ? rootOf(journal.root) : undefined;
      if (root === undefined) continue;
      if (await exists(path.join(path.dirname(file), JOURNAL_DONE))) {
        await fs.rm(record, { force: true }).catch(() => undefined);
        continue;
      }
      if (!(await trusted(journal, file, root))) continue;
      found.push({ file, hash, backupFolder: path.dirname(file), journal });
    } catch {
      // A record or journal that cannot be read names nothing a person could be offered.
    }
  }
  found.sort((a, b) => a.journal.at.localeCompare(b.journal.at));
  const unsettled: FoundJournal[] = [];
  for (const one of found) {
    const lock = await lockFile(one.file);
    if (!("release" in lock)) {
      unsettled.push({ ...one, state: { kind: "inProgress" } });
      continue;
    }
    try {
      const state = await journalState(one.journal, one.backupFolder);
      if (state === "nothingHalfDone" || state === "written") {
        // Read as settled, nothing to offer; closed only once what it reads is surely on the disk, else kept for a later look.
        // A close that fails (its backup folder read-only now, say) leaves its record for a later look, and the look goes on:
        // settled, it has nothing to protect, and stopping here would hide any later run.
        if (await flushedAll(one.journal)) await closeJournal(one.file, one.hash, journalsDir, state).catch(() => undefined);
        continue;
      }
      unsettled.push({ ...one, state });
    } finally {
      await lock.release();
    }
  }
  return { unsettled, unreachable };
}

/** A recorded run whose journal cannot be read now, and the paths its record names. */
interface Unreachable {
  backupFolder: string;
  paths: string[];
}

/** Whether a journal is surely gone: its backup folder's parent read and the folder not in it, or the folder read and the journal not in it. */
async function surelyGone(file: string): Promise<boolean> {
  const folder = path.dirname(file);
  const parent = await fs.readdir(path.dirname(folder)).catch(() => undefined);
  if (parent === undefined) return false;
  if (!parent.includes(path.basename(folder))) return true;
  const inside = await fs.readdir(folder).catch(() => undefined);
  return inside !== undefined && !inside.includes(path.basename(file));
}

/** A file's SHA-256, `absent` where its folder holds nothing of its name however cased or composed, or is gone, `other` where it holds another spelling, or it or its folder cannot be read. */
async function hashAt(file: string): Promise<string> {
  let taken: string | undefined;
  try {
    taken = await nameTakenBy(file);
  } catch (e) {
    // Its folder gone (a move's library taken away, say): nothing is there. A folder that cannot be read says nothing.
    const code = (e as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR" ? "absent" : "other";
  }
  if (taken === undefined) return "absent";
  if (taken !== file) return "other";
  try {
    return sha256((await readFoundFile(file)).bytes);
  } catch {
    return "other";
  }
}

/** Whether two paths may name one file: the same file where both resolve, or alike however cased or composed, which a disk may read as one. */
const mayBeSame = async (a: string, b: string) =>
  (await samePath(a, b)) || path.resolve(a).normalize("NFC").toLowerCase() === path.resolve(b).normalize("NFC").toLowerCase();

/**
 * A run, stopped half done or under way in another process, whose files
 * `writes` would change -- its playlists, or a song it moved, at its old
 * path or its new -- and which of them: a plan writing any would leave it no
 * longer recoverable, so `applyPlan()` refuses it until the person has
 * finished or undone the run. Every journal recorded is looked at, whatever
 * root is open (a single library of its workspace, say), each checked
 * against the workspace it recorded, and not only the one offered first,
 * which may be an older one that no longer matches and has nothing left to
 * protect, and one whose journal cannot be read now by the paths its record
 * names. A forged one can only refuse more. What is offered for recovery
 * is still only a run of the open root's own workspace (`findJournal()`).
 */
export async function openRunWritten(
  journalsDir: string,
  writes: readonly string[]
): Promise<{ kind: "open" | "inProgress" | "unreachable"; backupFolder: string; files: string[] } | undefined> {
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
  const { unsettled, unreachable } = await unsettledJournals(journalsDir, recordedRoot);
  for (const found of unsettled) {
    if (found.state.kind !== "open" && found.state.kind !== "inProgress") continue;
    const files = await overlap([found.journal.playlists.path, ...found.journal.songs.flatMap((s) => [s.from, s.to])]);
    if (files.length > 0) return { kind: found.state.kind, backupFolder: found.backupFolder, files };
  }
  // A journal out of reach is protected by the paths its record names: a forged record can only refuse more.
  for (const run of unreachable) {
    const files = await overlap(run.paths);
    if (files.length > 0) return { kind: "unreachable", backupFolder: run.backupFolder, files };
  }
  return undefined;
}

/** The changes following `songs`, in the order the run planned them. */
export const followsOf = (journal: Journal, songs: readonly JournalSong[]): PlaylistChange[] =>
  journal.playlists.changes.filter((c) => songs.some((s) => s.n === c.follows)).map((c) => c.change);

/**
 * What the disk says of `journal`: every song moved (its new path holding
 * what was written, nothing at its old one) or not (the reverse), and the
 * playlists as they were. `nothingHalfDone` where no song moved, `written`
 * where the playlists hold exactly what finishing it would make, and a
 * mismatch where anything else is found, each file said with how.
 */
export async function journalState(journal: Journal, backupFolder: string): Promise<Exclude<JournalState, { kind: "inProgress" }> | "nothingHalfDone" | "written"> {
  const why: Extract<JournalState, { kind: "mismatch" }>["why"] = [];
  const moved: JournalSong[] = [];
  for (const s of journal.songs) {
    const [at, was] = [await hashAt(s.to), await hashAt(s.from)];
    // Back at its old path as it was, or as a put back leaves it: with the bytes written, which a rename can re-encode.
    const back = was === s.original || was === s.written;
    if (at === s.written && was === "absent") moved.push(s);
    else if (back && at === "absent") continue;
    // A crash between the new file's link and the old one's unlink (`relocateOne()`) leaves both.
    else if (at === s.written && back) why.push({ path: s.from, how: "both" });
    else if (at === "absent" && was === "absent") why.push({ path: s.from, how: "gone" });
    else why.push({ path: at === "absent" ? s.from : s.to, how: "changed" });
  }
  if (why.length === 0 && moved.length === 0) return "nothingHalfDone";
  const now = await hashAt(journal.playlists.path);
  if (now !== journal.playlists.sha256) {
    if (why.length === 0 && now === (await finished(journal, moved))) return "written";
    why.push({ path: journal.playlists.path, how: now === "absent" ? "gone" : "changed" });
  }
  return why.length > 0 ? { kind: "mismatch", backup: backupFolder, why } : { kind: "open", moved };
}

/** The SHA-256 of the playlists as finishing `moved` would leave them, made from the run's backup of them; undefined where it cannot be made. */
async function finished(journal: Journal, moved: readonly JournalSong[]): Promise<string | undefined> {
  try {
    const before = await fs.readFile(journal.playlists.backup);
    if (sha256(before) !== journal.playlists.sha256) return undefined;
    return sha256(applyPlaylistChanges(before, followsOf(journal, moved), journal.playlists.seen, (text) => sha256(new TextEncoder().encode(text))));
  } catch {
    // A backup gone or a change that no longer applies: the playlists cannot be said to be finished.
    return undefined;
  }
}
