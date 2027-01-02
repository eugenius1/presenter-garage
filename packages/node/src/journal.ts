import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { applyPlaylistChanges } from "@presenter-garage/core/lib/playlist-plan";
import type { PlaylistChange } from "@presenter-garage/core/lib/playlist-change";
import type { PlaylistChangeView } from "@presenter-garage/core/lib/playlist-view";
import { appDataUnder, syncDir } from "./backup-dir";
import { madeOutside } from "./commands/out-folder";
import { lockFile, ownedFolder } from "./file-lock";
import { sha256 } from "./hash";
import { bytesReplacer, bytesReviver } from "./json-bytes";
import { writeNew } from "./new-file";
import { nameTakenBy } from "./path-change";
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

/**
 * Where journals are recorded when nobody says: the app's own data folder,
 * found, as the `Locks` folder is (file-lock.ts), from the user's home as
 * the system's user database records it, never from `HOME`, `APPDATA` or
 * `XDG_DATA_HOME`: a process that looked in another folder would never see
 * another's stopped run, and would write over it.
 */
export const defaultJournalsDir = () => appDataUnder(os.userInfo().homedir, "Journals");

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
  /** Its lock is held: by another process, a run under way or recovering it, or left where its holder cannot be judged (another machine, a restart since), `held` saying which, and what to delete then. */
  | { kind: "inProgress"; held: string }
  /** A file it recorded cannot be read now (taken offline by a sync tool, say): nothing is offered, nothing closes it, and its files stay protected. */
  | { kind: "unreadable"; paths: string[] };

export interface FoundJournal {
  file: string;
  hash: string;
  backupFolder: string;
  journal: Journal;
  state: JournalState;
}

/** What a person is shown of a journal's state, to tell later whether it still reads as they were shown: a mismatch's files, each with how. */
export const shownAs = (state: JournalState): string | undefined => (state.kind === "mismatch" ? JSON.stringify(state.why) : undefined);

/** A journal as `findJournal()` offers it: never one whose files cannot be read now. */
export type OfferedJournal = FoundJournal & { state: Exclude<JournalState, { kind: "unreadable" }> };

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
  const real = await madeOutside(dir, roots, (at) => new Error(`the folder journals are recorded in, ${at}, is inside a workspace`));
  // Another user's folder, or a link, could hold records planted, or hide this user's: refused, as `Locks` is.
  await ownedFolder(dir);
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
    const paths = recordedPaths(journal);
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
 * answer only the model reads. Only while it still reads as they were told,
 * read again under its lock, since they were told: false, and left as it
 * is, where it reads otherwise now (open again, a file put back, say) or
 * another process holds it.
 */
export async function closeSeen(journalsDir: string, found: FoundJournal): Promise<boolean> {
  if (found.state.kind !== "mismatch") return false;
  const told = shownAs(found.state);
  const lock = await lockFile(found.file);
  if (!("release" in lock)) return false;
  try {
    const now = await journalState(found.journal, found.backupFolder);
    if (typeof now === "string" || shownAs(now) !== told) return false;
    await closeJournal(found.file, found.hash, journalsDir, "mismatched");
    return true;
  } finally {
    await lock.release();
  }
}

/**
 * Whether a journal names only what a run in `root` could have written:
 * songs inside it, playlists, its backups beside it, and as its playlist
 * changes only entries following one of its own songs -- all that finishing
 * writes (`followsOf()`) and all the person is shown of it. Whether its
 * playlists are that root's own now is `placed()`'s.
 */
function trusted(journal: Journal, file: string, root: string): boolean {
  const own = (p: unknown, extension?: string) =>
    typeof p === "string" && path.isAbsolute(p) && isInside(root, p) && (extension === undefined || path.extname(p).toLowerCase() === extension);
  if (typeof journal.at !== "string" || typeof journal.playlists?.path !== "string" || typeof journal.playlists.sha256 !== "string") return false;
  if (!Array.isArray(journal.songs) || journal.songs.length === 0 || !journal.playlists) return false;
  if (!journal.songs.every((s) => own(s.from, ".pro") && own(s.to, ".pro") && (s.edit?.kind === "renamePresentation" || s.edit?.kind === "movePresentation"))) return false;
  if (typeof journal.playlists.backup !== "string" || !isInside(path.dirname(file), journal.playlists.backup)) return false;
  const songs = new Set(journal.songs.map((s) => s.n));
  const changes: unknown = journal.playlists.changes;
  return Array.isArray(changes) && changes.every((c) => c?.change?.kind === "followSong" && typeof c.follows === "number" && songs.has(c.follows));
}

/** Whether a journal's playlists are `root`'s, where `findPlaylists()` finds them or, gone since, where it would. */
async function placed(journal: Journal, root: string): Promise<boolean> {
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
export async function findJournal(journalsDir: string, root: string): Promise<OfferedJournal | undefined> {
  const { unsettled } = await unsettledJournals(journalsDir, (recorded) => (sameWorkspace(recorded, root) ? root : undefined));
  // One that cannot be read now is never offered, as a mismatch least of all: it may be open, and is protected meanwhile.
  const offered = unsettled.find((one) => one.state.kind === "open" || one.state.kind === "mismatch") ?? unsettled.find((one) => one.state.kind === "inProgress");
  return offered as OfferedJournal | undefined;
}

/**
 * Every journal recorded in `journalsDir` that is not closed, oldest first,
 * with what the disk says of each now; settled ones closed as
 * `findJournal()` closes them, or, where that fails, left for a later look.
 * `rootOf` takes the root a journal recorded and says which root to check it
 * against (`trusted()`: its playlists that root's, its songs inside it), or
 * that it is not one of these.
 */
export async function unsettledJournals(
  journalsDir: string,
  rootOf: (recorded: unknown) => string | undefined
): Promise<{ unsettled: FoundJournal[]; unreachable: Unreachable[]; displaced: Displaced[] }> {
  // None made yet is none to find; a folder that cannot be read, or is not this user's own, may hold one, or hide one, so
  // nothing that relies on this look goes on.
  const cannot = (e: unknown) =>
    new UserError(`The records of runs that may have stopped half done, in ${journalsDir}, cannot be read (${(e as Error).message}), so nothing is written until they can be.`);
  const names = await ownedFolder(journalsDir)
    .then((there) => (there ? fs.readdir(journalsDir) : []))
    .catch((e: unknown) => {
      throw cannot(e);
    });
  const found: Omit<FoundJournal, "state">[] = [];
  const unreachable: Unreachable[] = [];
  const displaced: Displaced[] = [];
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
      // Only what is not one of ours is passed over: a journal not as recorded, not JSON, not of these roots or not shaped as
      // a run writes one. Any failure to read the disk below leaves it protected by the paths it names, as one out of reach.
      if (sha256(bytes) !== hash) continue;
      let journal: Journal;
      try {
        journal = JSON.parse(bytes.toString("utf8"), bytesReviver) as Journal;
      } catch {
        continue;
      }
      const root = journal?.version === 1 ? rootOf(journal.root) : undefined;
      if (root === undefined || !trusted(journal, file, root)) continue;
      const backupFolder = path.dirname(file);
      try {
        const done = await fs.stat(path.join(backupFolder, JOURNAL_DONE)).then(() => true, (e: NodeJS.ErrnoException) => (e.code === "ENOENT" ? false : Promise.reject(e)));
        if (done) {
          await fs.rm(record, { force: true }).catch(() => undefined);
          continue;
        }
        if (await placed(journal, root)) found.push({ file, hash, backupFolder, journal });
        // Its workspace's folder no longer where it was (a disk mounted under another name, or the folder renamed): known
        // only by what its files hold now, wherever they are.
        else if (root === journal.root) displaced.push({ backupFolder, journal });
      } catch {
        unreachable.push({ backupFolder, paths: recordedPaths(journal) });
      }
    } catch (e) {
      if (e instanceof UserError) throw e;
      unreachable.push({ backupFolder: path.dirname(file), paths: Array.isArray(said.paths) ? said.paths.filter((p): p is string => typeof p === "string" && path.isAbsolute(p)) : [] });
    }
  }
  found.sort((a, b) => a.journal.at.localeCompare(b.journal.at));
  const unsettled: FoundJournal[] = [];
  for (const one of found) {
    const lock = await lockFile(one.file);
    if (!("release" in lock)) {
      unsettled.push({ ...one, state: { kind: "inProgress", held: lock.detail } });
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
  return { unsettled, unreachable, displaced };
}

/** A recorded run whose journal, or its workspace, cannot be read now, and the paths it names. */
export type Unreachable = { backupFolder: string; paths: string[] };

/** A recorded run whose workspace is no longer at the root it recorded. */
export type Displaced = { backupFolder: string; journal: Journal };

/** The paths a run protects: its playlists, and each song it moved at its old path and its new. */
export const recordedPaths = (journal: Journal) => [journal.playlists.path, ...journal.songs.flatMap((s) => [s.from, s.to])];

/** Whether a journal is surely gone: its backup folder's parent read and the folder not in it, or the folder read and the journal not in it. */
async function surelyGone(file: string): Promise<boolean> {
  const folder = path.dirname(file);
  const parent = await fs.readdir(path.dirname(folder)).catch(() => undefined);
  if (parent === undefined) return false;
  if (!parent.includes(path.basename(folder))) return true;
  const inside = await fs.readdir(folder).catch(() => undefined);
  return inside !== undefined && !inside.includes(path.basename(file));
}

/**
 * A file's SHA-256, `absent` where its folder holds nothing of its name
 * however cased or composed, or is gone, `other` where it holds another
 * spelling, and `unreadable` where it or its folder cannot be read now: a
 * file a sync tool has taken offline, or one held open, is not a file
 * changed, and a run is never closed for it.
 */
export async function hashAt(file: string): Promise<string> {
  let taken: string | undefined;
  try {
    taken = await nameTakenBy(file);
  } catch (e) {
    // Its folder gone (a move's library taken away, say): nothing is there.
    const code = (e as NodeJS.ErrnoException).code;
    return code === "ENOENT" || code === "ENOTDIR" ? "absent" : "unreadable";
  }
  if (taken === undefined) return "absent";
  if (taken !== file) return "other";
  try {
    return sha256((await readFoundFile(file)).bytes);
  } catch (e) {
    // Gone between the look and the read: nothing is there.
    return (e as NodeJS.ErrnoException).code === "ENOENT" ? "absent" : "unreadable";
  }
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
  const unreadable: string[] = [];
  for (const s of journal.songs) {
    const [at, was] = [await hashAt(s.to), await hashAt(s.from)];
    if (at === "unreadable" || was === "unreadable") {
      unreadable.push(...(at === "unreadable" ? [s.to] : []), ...(was === "unreadable" ? [s.from] : []));
      continue;
    }
    // Back at its old path as it was, or as a put back leaves it: with the bytes written, which a rename can re-encode.
    const back = was === s.original || was === s.written;
    if (at === s.written && was === "absent") moved.push(s);
    else if (back && at === "absent") continue;
    // A crash between the new file's link and the old one's unlink (`relocateOne()`) leaves both.
    else if (at === s.written && back) why.push({ path: s.from, how: "both" });
    else if (at === "absent" && was === "absent") why.push({ path: s.from, how: "gone" });
    else why.push({ path: at === "absent" ? s.from : s.to, how: "changed" });
  }
  if (why.length === 0 && moved.length === 0 && unreadable.length === 0) return "nothingHalfDone";
  const now = await hashAt(journal.playlists.path);
  if (now === "unreadable") unreadable.push(journal.playlists.path);
  if (unreadable.length > 0) return { kind: "unreadable", paths: unreadable };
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
