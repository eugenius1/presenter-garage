import { randomBytes } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { isInside, isUnmoved, UserError, readFoundFile } from "./workspace";
import { isInDatabase, DATABASE_READ_ONLY } from "./database";
import { PRIVATE_DIR, syncDir } from "./backup-dir";
import { nameTakenBy } from "./path-change";
import { sha256 } from "./hash";

// Kept here for the write path's callers; an operation imports them from their own modules, never this one.
export { sha256 } from "./hash";
export { appDataDir, defaultBackupDir, openBackupDir } from "./backup-dir";

/**
 * Writing presentations back over the files ProPresenter owns.
 *
 * This is the disk half of the write path; deciding *what* to write -- the
 * fidelity gate and the read-back of every line -- is `applyFixes()` in core,
 * and it has already run on every byte handed in here. What this adds is
 * what a browser could not do for itself:
 *
 * - **A backup, made and checked first.** Every file about to change is
 *   copied out of the workspace, flushed, read back and compared before any of
 *   them is touched. One that fails stops the whole run: AGENTS.md's second
 *   guard is a backup of *exactly* the files about to change, and a run that
 *   wrote some without one would break it for those.
 * - **The file is still the one that was planned against.** Re-read and
 *   compared by hash right before it is replaced, because ProPresenter may
 *   have saved over it while a person was reading the confirmation.
 * - **An atomic replace.** The new bytes go to a hidden file beside the
 *   original, flushed, then renamed over it -- which is also how ProPresenter
 *   saves -- so a crash or a full disk leaves the old file or the new one,
 *   never half of either.
 * - **Read back from disk** once replaced, and compared with what was meant.
 * - **A file whose path changes** (a presentation renamed) is made anew at
 *   its new path, never over anything there, read back, and only then is
 *   the old one taken away; any step that fails takes the new one away
 *   again (`relocateOne()`). There is never a moment with no copy, and
 *   every failure caught takes the new one away; only a crash between the
 *   new file's link and the old one's unlink can leave both.
 */

/** One file to replace: the bytes it was planned against, and the bytes to write. */
export interface Replacement {
  /** A real path inside the roots, as `resolveInRoots` gave it. */
  path: string;
  /** The file as the change was planned against it, just read and checked by the caller. This is what is backed up. */
  original: Uint8Array;
  updated: Uint8Array;
  /** Where the file goes instead, when its path changes (`pathAfter()`): inside the roots, a name its folder does not hold. */
  to?: string;
  /** For a rename marking a duplicate: the copy kept, as its set was shown, checked again just before the old file goes (`keptChange()`). */
  keep?: { path: string; sha256: string };
}

/**
 * Why a file was left alone.
 *
 * - `stale`: it no longer holds what the change was planned against -- the
 *   same word `applyFixes` uses for the same thing.
 * - `moved`: it is no longer reached without a symlink, or is outside the roots.
 * - `backupFailed`: a backup could not be made and checked, so nothing was written.
 * - `writeFailed`: the folder would not take the new file; the original is untouched.
 * - `readBackFailed`: the file on disk does not hold what was written. The backup has the original.
 * - `nameTaken`: the name a file was to be renamed to is taken in its folder now.
 * - `notRemoved`: the file was made at its new path, and the old one would not go, so the new one went instead.
 * - `keptChanged`: a duplicate was to be marked, and the copy kept of its set is no longer as the set was shown.
 * - `notFlushed`: written, at its new path, but its folder not flushed (a disk that cannot, or a flush that failed after
 *   the old file went), so a power cut just after could keep both names, or neither.
 */
export type WriteRefusal = "stale" | "moved" | "backupFailed" | "writeFailed" | "readBackFailed" | "nameTaken" | "notRemoved" | "keptChanged" | "notFlushed";

export interface WriteOutcome {
  path: string;
  written: boolean;
  /** Where this file's backup is, when one was made. */
  backup?: string;
  /** Where the file is now, when its path changed. */
  renamedTo?: string;
  reason?: WriteRefusal;
  detail?: string;
}

export interface WriteRun {
  /** The dated folder this run's backups are in, if any file got that far. */
  backupFolder?: string;
  /** One per replacement, in the order given. */
  outcomes: WriteOutcome[];
}

/**
 * Write each backup copy, read it back and compare, then flush every folder
 * from each copy up to `backupDir`, so no copy's entry is lost to a crash
 * once its original changes. Throws at the first that fails.
 */
export async function writeBackups(backupDir: string, files: readonly { path: string; bytes: Uint8Array }[]): Promise<void> {
  for (const { path: copy, bytes } of files) {
    await fs.mkdir(path.dirname(copy), { recursive: true, mode: PRIVATE_DIR });
    await writeNew(copy, bytes, PRIVATE_FILE);
    if (!same(await fs.readFile(copy), bytes)) throw new Error(`${copy} did not read back`);
  }
  // Deepest first.
  const dirs = new Set<string>();
  for (const { path: copy } of files) {
    for (let dir = path.dirname(copy); isInside(backupDir, dir) || dir === backupDir; dir = path.dirname(dir)) {
      dirs.add(dir);
    }
  }
  for (const dir of [...dirs].sort((a, b) => b.length - a.length)) await syncDir(dir);
}

/** A folder name for this run that sorts by time and does not collide with an earlier one. */
export async function runFolder(backupDir: string, now: Date): Promise<string> {
  const stamp = now.toISOString().replace(/:/g, "-").replace(/\..*$/, "");
  for (let n = 1; ; n++) {
    const candidate = path.join(backupDir, n === 1 ? stamp : `${stamp} (${n})`);
    try {
      await fs.mkdir(candidate, { mode: PRIVATE_DIR });
      return candidate;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
  }
}

/** Where in the backup a file goes: its root's name, then its path within that root, so a restore is a copy back. */
export function backupPath(folder: string, roots: readonly string[], file: string): string {
  const index = roots.findIndex((r) => isInside(r, file));
  const root = roots[index];
  // Two roots with one name would otherwise share a folder, and their files collide.
  const name = path.basename(root);
  const shared = roots.filter((r) => path.basename(r) === name).length > 1;
  return path.join(folder, shared ? `${name} (${index + 1})` : name, path.relative(root, file));
}

/**
 * Write a new file, refusing to follow or replace anything already there, and
 * flush it. The mode is set outright rather than left to `open`, which the
 * umask would narrow: a replacement must keep the original's group-write.
 */
async function writeNew(file: string, bytes: Uint8Array, mode: number, created?: () => void): Promise<FileIdentity> {
  const flags = fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | (fsConstants.O_NOFOLLOW ?? 0);
  const handle = await fs.open(file, flags, mode);
  created?.();
  try {
    await handle.writeFile(bytes);
    await handle.chmod(mode);
    await handle.sync();
    const { dev, ino } = await handle.stat({ bigint: true });
    return { dev, ino };
  } finally {
    await handle.close();
  }
}

/** Which file a path names, told from any other that may come to be at it: its disk and inode, read from the handle that made it. */
type FileIdentity = { dev: bigint; ino: bigint };

/** Whether `file` is still the very file `made` was read from, not another put at its path since. */
async function stillMade(file: string, made: FileIdentity): Promise<boolean> {
  const now = await fs.lstat(file, { bigint: true });
  return now.dev === made.dev && now.ino === made.ino;
}

export const same = (a: Uint8Array, b: Uint8Array) => Buffer.compare(a, b) === 0;

/**
 * A hidden name beside `file` to stage it under, so a listing caught
 * mid-write never shows it as a presentation: short, and not built from its
 * name, so a name as long as a disk takes can still be staged.
 */
const stagedBeside = (file: string) => path.join(path.dirname(file), `.${randomBytes(6).toString("hex")}.garage-tmp`);

/**
 * A file `createExclusive()` made and could not take away again: the error
 * it failed with, its `detail` naming each file left, by its name, for the
 * person to delete.
 */
const leftBehind = (cause: unknown, left: readonly string[]) =>
  Object.assign(new Error((cause as Error).message), {
    code: (cause as NodeJS.ErrnoException).code,
    detail: `${errorDetail(cause)}; ${left.map((file) => path.basename(file)).join(" and ")} left beside it and could not be taken away: delete it`,
  });

/** What flushing a folder fails with on a disk that cannot flush one (some network and FUSE disks), rather than one that failed to. */
const NO_FOLDER_SYNC = new Set(["EINVAL", "ENOTSUP", "EOPNOTSUPP", "EPERM", "EISDIR", "EBADF", "ENOSYS"]);

/** What `link()` fails with on a disk that has no hard links (FAT, exFAT) or will not make one here. */
const NO_LINKS = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EXDEV"]);

/**
 * Make `file` holding `bytes`, never over anything already at its path
 * (EEXIST). Staged under a hidden name and linked into place, which is one
 * step that refuses a taken name, so the file is never seen half-written,
 * even after a crash. On a disk with no hard links it is made in place
 * instead, exclusively, and taken away again if it cannot be written whole.
 */
async function createExclusive(file: string, bytes: Uint8Array, mode: number): Promise<FileIdentity> {
  const staged = stagedBeside(file);
  let linked = false;
  let made: FileIdentity | undefined;
  let failure: unknown;
  try {
    made = await writeNew(staged, bytes, mode);
    try {
      await fs.link(staged, file);
      linked = true;
    } catch (e) {
      if (!NO_LINKS.has((e as NodeJS.ErrnoException).code ?? "")) throw e;
    }
  } catch (e) {
    failure = e;
  }
  try {
    await fs.rm(staged, { force: true });
  } catch (e) {
    // Never a file left unsaid: the new one goes too, so the rename is not made, and what stays is named.
    // Only while it is still the file linked: one put at its path since is somebody's, and not named for deleting.
    const left = [staged];
    if (linked && made) {
      const mine = await stillMade(file, made).catch(() => undefined);
      if (mine === undefined) left.push(file);
      else if (mine) await fs.unlink(file).catch(() => left.push(file));
    }
    throw leftBehind(failure ?? e, left);
  }
  if (failure !== undefined) throw failure;
  // A hard link is the staged file under a second name: the same inode.
  if (linked && made) return made;
  // Only a file this call made is taken away: never one whose name refused it (EEXIST).
  let opened = false;
  try {
    return await writeNew(file, bytes, mode, () => (opened = true));
  } catch (e) {
    if (opened) {
      try {
        await fs.rm(file, { force: true });
      } catch {
        throw leftBehind(e, [file]);
      }
    }
    throw e;
  }
}


/** Backups hold somebody's songs: readable by them alone, whatever the folder above allows. */
const PRIVATE_FILE = 0o600;

export const errorDetail = (e: unknown) => (e as NodeJS.ErrnoException).code ?? (e as Error).message;

/** Why the file can no longer be replaced as planned, or nothing if it still can. */
async function stillPlanned(roots: readonly string[], r: Replacement): Promise<Pick<WriteOutcome, "reason" | "detail"> | undefined> {
  if (!roots.some((root) => isInside(root, r.path)) || !(await isUnmoved(r.path))) return { reason: "moved" };
  try {
    return same((await readFoundFile(r.path)).bytes, r.original) ? undefined : { reason: "stale" };
  } catch (e) {
    return { reason: "stale", detail: errorDetail(e) };
  }
}

/** The backups of a run's files, made and checked; or why they could not be. */
export interface BackedUp {
  /** The dated folder this run's backups are in, if it got that far. */
  backupFolder?: string;
  /** Each replacement's copy, in the order given, when every one was made and checked. */
  backups?: string[];
  /** Why a backup could not be made, when one could not. */
  detail?: string;
}

/**
 * Back up every file about to change, and check each copy, changing nothing.
 *
 * Made apart from `replaceBackedUp` so a call that writes into more than one
 * root can make every backup before any root is written: AGENTS.md's second
 * guard is for the whole run, not for each root by itself.
 */
export async function backUpReplacements(
  roots: readonly string[],
  backupDir: string,
  replacements: readonly Replacement[],
  { now = new Date() }: { now?: Date } = {}
): Promise<BackedUp> {
  for (const r of replacements) {
    if (await isInDatabase(r.path)) throw new UserError(DATABASE_READ_ONLY);
  }
  let backupFolder: string | undefined;
  try {
    const folder = (backupFolder = await runFolder(backupDir, now));
    const backups = replacements.map((r) => backupPath(folder, roots, r.path));
    await writeBackups(backupDir, replacements.map((r, i) => ({ path: backups[i], bytes: r.original })));
    return { backupFolder, backups };
  } catch (e) {
    return { backupFolder, detail: errorDetail(e) };
  }
}

/** Every replacement refused for want of a backup. */
export const backupFailed = (replacements: readonly Replacement[], detail?: string): WriteOutcome[] =>
  replacements.map((r) => ({ path: r.path, written: false, reason: "backupFailed", detail }));

/**
 * Replace each file whose backup `backUpReplacements` made, in the order
 * given. Past the backups it finishes, since stopping between files would
 * leave some songs changed and others not, which is harder to reason about
 * than either outcome.
 */
export async function replaceBackedUp(
  roots: readonly string[],
  replacements: readonly Replacement[],
  backups: readonly string[]
): Promise<WriteOutcome[]> {
  const outcomes: WriteOutcome[] = [];
  for (const [i, r] of replacements.entries()) {
    outcomes.push({ path: r.path, backup: backups[i], ...(await replaceOne(roots, r)) });
  }
  return outcomes;
}

/**
 * Back up, then replace, each file: the whole run, for files in one root.
 * `applyPlan()` takes the two steps apart, to back up every root first.
 *
 * Every file is backed up before any is written, so a run that cannot back
 * up one file writes none: a person told "a backup is made first" should
 * never find a changed song that is not in it. The caller has just read and
 * checked each `original`; each is checked again right before it is replaced.
 *
 * `signal` is checked once, at the last moment nothing has changed: after
 * every backup is made and flushed, before the first original is replaced.
 * A cancelled run throws there and writes nothing.
 */
export async function replaceWithBackup(
  roots: readonly string[],
  backupDir: string,
  replacements: readonly Replacement[],
  { now = new Date(), signal }: { now?: Date; signal?: AbortSignal } = {}
): Promise<WriteRun> {
  if (replacements.length === 0) return { outcomes: [] };
  const { backupFolder, backups, detail } = await backUpReplacements(roots, backupDir, replacements, { now });
  if (!backups) return { backupFolder, outcomes: backupFailed(replacements, detail) };
  if (signal?.aborted) {
    throw new UserError(
      `The call was cancelled before any file changed, so nothing was written. Its backups are in ${backupFolder}.`
    );
  }
  return { backupFolder, outcomes: await replaceBackedUp(roots, replacements, backups) };
}

async function replaceOne(roots: readonly string[], r: Replacement): Promise<Pick<WriteOutcome, "written" | "renamedTo" | "reason" | "detail">> {
  // Again, right before the rename: the backup took time, and ProPresenter
  // saves whenever it likes.
  const refused = await stillPlanned(roots, r);
  if (refused) return { written: false, ...refused };
  if (r.to !== undefined) return relocateOne(roots, r, r.to);

  const dir = path.dirname(r.path);
  const temp = stagedBeside(r.path);
  try {
    const { mode } = await fs.stat(r.path);
    await writeNew(temp, r.updated, mode & 0o777);
    // Once more after staging, which took time too: a save made meanwhile
    // is in neither the backup nor the replacement, so it must not be replaced.
    const late = await stillPlanned(roots, r);
    if (late) {
      await fs.rm(temp, { force: true }).catch(() => undefined);
      return { written: false, ...late };
    }
    await fs.rename(temp, r.path);
  } catch (e) {
    // Best effort: a throw here would abandon the run, and with it the record
    // of the files already written.
    await fs.rm(temp, { force: true }).catch(() => undefined);
    return { written: false, reason: "writeFailed", detail: errorDetail(e) };
  }

  // Best effort: the file is already replaced, and a folder that will not
  // flush does not make it any less so.
  await syncDir(dir).catch(() => undefined);

  try {
    if (same((await readFoundFile(r.path)).bytes, r.updated)) return { written: true };
    return { written: true, reason: "readBackFailed" };
  } catch (e) {
    return { written: true, reason: "readBackFailed", detail: errorDetail(e) };
  }
}

/**
 * Write a file at a new path and take the old one away: a presentation
 * renamed. The old file has just been checked (`stillPlanned`).
 *
 * In this order, so that no step leaves the presentation with no copy, and
 * no failure caught leaves it with two (a crash between the link and the
 * unlink can, the one moment both exist): the new file is made exclusively, refusing anything already at
 * its path (`createExclusive()`; and its name is checked free first, as a
 * disk ignoring case and how accents are composed reads it, since an
 * exclusive create on a disk that does not would make a second song of the
 * same name beside it); it is read back, and its folder flushed, so a crash
 * cannot keep the old file's removal and lose the new one's entry; the old
 * file is checked once more, since ProPresenter may have saved over it while
 * the new one was made; and only then does the old file go. A failure at any step after the new file exists takes the new file
 * away again, the old one untouched. Not written over the old one and then
 * renamed, which is a single step, because `rename()` replaces whatever is
 * at its target: a song saved under the new name meanwhile would be lost.
 */
async function relocateOne(roots: readonly string[], r: Replacement, to: string): Promise<Pick<WriteOutcome, "written" | "renamedTo" | "reason" | "detail">> {
  const dir = path.dirname(to);
  if (!roots.some((root) => isInside(root, to)) || !(await isUnmoved(dir))) return { written: false, reason: "moved" };
  // Details name files by their name alone: each is in the old file's folder, and the answer says paths inside the workspace relative to it.
  try {
    const taken = await nameTakenBy(to);
    if (taken !== undefined) return { written: false, reason: "nameTaken", detail: path.basename(taken) };
  } catch (e) {
    return { written: false, reason: "writeFailed", detail: errorDetail(e) };
  }
  let made: FileIdentity;
  try {
    const { mode } = await fs.stat(r.path);
    made = await createExclusive(to, r.updated, mode & 0o777);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    // An exclusive create that fails leaves what was there, and takes away what it made, or names it (`leftBehind()`).
    return { written: false, reason: code === "EEXIST" ? "nameTaken" : "writeFailed", detail: (e as { detail?: string }).detail ?? errorDetail(e) };
  }

  /**
   * The new file taken away again, the old one left as it was; said if even that fails, so two copies are never left unsaid.
   * Only while the file at the new path is still the one this rename made: one put there since, by another writer, is
   * somebody's and stays. (Between that look and the unlink is an instant nothing on such a disk can close.)
   */
  const undo = async (outcome: Pick<WriteOutcome, "reason" | "detail">): Promise<Pick<WriteOutcome, "written" | "reason" | "detail">> => {
    const said = (left: string) => ({ written: false, ...outcome, detail: [outcome.detail, left].filter(Boolean).join("; ") });
    try {
      if (!(await stillMade(to, made))) return said(`${path.basename(to)} is no longer the file this rename made, so it is left as it is`);
      await fs.unlink(to);
      await syncDir(dir).catch(() => undefined);
      return { written: false, ...outcome };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return { written: false, ...outcome };
      return said(`${path.basename(to)} is left beside it and could not be taken away (${errorDetail(e)}): delete it`);
    }
  };

  try {
    if (!same((await readFoundFile(to)).bytes, r.updated)) return await undo({ reason: "writeFailed", detail: `${path.basename(to)} did not read back` });
  } catch (e) {
    return await undo({ reason: "writeFailed", detail: errorDetail(e) });
  }
  // Before the old file goes, so its removal is never kept without the new entry: skipped only where the disk cannot flush a
  // folder at all (exFAT, SMB), which the outcome says. (Windows, where `syncDir()` does nothing, journals the link before
  // the unlink: docs/adr/0005-path-changes.md.)
  let unflushed = false;
  try {
    await syncDir(dir);
  } catch (e) {
    if (!NO_FOLDER_SYNC.has((e as NodeJS.ErrnoException).code ?? "")) return await undo({ reason: "writeFailed", detail: errorDetail(e) });
    unflushed = true;
  }
  const late = await stillPlanned(roots, r);
  if (late) return await undo(late);
  // And the copy kept, at the last moment too: removed or marked meanwhile, this rename would leave its set no unmarked copy.
  const kept = r.keep && (await keptChange(r.keep));
  if (kept) return await undo({ reason: "keptChanged", detail: kept });
  try {
    await fs.unlink(r.path);
  } catch (e) {
    return await undo({ reason: "notRemoved", detail: errorDetail(e) });
  }
  // Both entries are already as they should be, so nothing is undone here; but a removal whose flush failed may not outlast
  // a power cut, leaving both names, which the outcome says (a disk that cannot flush a folder already said so above).
  try {
    await syncDir(path.dirname(r.path));
  } catch {
    unflushed = true;
  }
  return { written: true, renamedTo: to, ...(unflushed && { reason: "notFlushed" as const }) };
}

/**
 * Why the copy kept of a duplicate set is no longer as the set was shown, or
 * undefined while it is: gone from its path (renamed, say, or marked by
 * another review keeping this one), unreadable, or holding other bytes.
 * Named by its file name alone, which is in the marked copy's library.
 */
export async function keptChange(keep: { path: string; sha256: string }): Promise<string | undefined> {
  const name = path.basename(keep.path);
  let now: string;
  try {
    now = sha256((await readFoundFile(keep.path)).bytes);
  } catch {
    return `${name} is no longer there, or cannot be read`;
  }
  return now === keep.sha256 ? undefined : `${name} has changed`;
}
