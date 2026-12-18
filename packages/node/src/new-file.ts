import { randomBytes } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import fs, { type FileHandle } from "node:fs/promises";
import path from "node:path";

/**
 * Making a file on disk that was not there, the way the write path needs
 * it: never over anything at its path, never seen half-written, and taken
 * away again, when a step after fails, only while it is still the file this
 * run made (`Made`, `removeMade()`), never one another writer put there.
 */

export const errorDetail = (e: unknown) => (e as NodeJS.ErrnoException).code ?? (e as Error).message;

/**
 * Write a new file, refusing to follow or replace anything already there, and
 * flush it. The mode is set outright rather than left to `open`, which the
 * umask would narrow: a replacement must keep the original's group-write.
 */
export async function writeNew(file: string, bytes: Uint8Array, mode: number): Promise<void> {
  let made: Made | undefined;
  try {
    await writeNewOpen(file, bytes, mode, (m) => (made = m));
  } finally {
    await made?.handle.close();
  }
}

/**
 * A file this run made and still holds open: which it is, by disk and inode,
 * read from the handle that made it, and that handle, kept open so the inode
 * cannot be given to another file, however the path changes, until it is
 * closed (after any look at the path and unlink that relies on it).
 */
export type Made = { dev: bigint; ino: bigint; handle: FileHandle };

/**
 * `writeNew()`, leaving the file open: `opened` is handed it the moment it
 * exists, before a byte is written, and the caller closes its handle, whether
 * the write then succeeds or fails.
 */
async function writeNewOpen(file: string, bytes: Uint8Array, mode: number, opened: (made: Made) => void): Promise<Made> {
  const flags = fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | (fsConstants.O_NOFOLLOW ?? 0);
  const handle = await fs.open(file, flags, mode);
  let made: Made = { dev: -1n, ino: -1n, handle };
  try {
    const { dev, ino } = await handle.stat({ bigint: true });
    made = { dev, ino, handle };
  } finally {
    opened(made);
  }
  await handle.writeFile(bytes);
  await handle.chmod(mode);
  await handle.sync();
  return made;
}

/** Whether `file` is still the very file `made` is, not another put at its path since. */
export async function stillMade(file: string, made: Made): Promise<boolean> {
  const now = await fs.lstat(file, { bigint: true });
  return now.dev === made.dev && now.ino === made.ino;
}

/** Said of a file at a path this run made, found to be another's now and so left alone. */
export const notMine = (file: string) => `${path.basename(file)} is no longer the file this rename made, so it is left as it is`;

/**
 * A hidden name beside `file` to stage it under, so a listing caught
 * mid-write never shows it as a presentation: short, and not built from its
 * name, so a name as long as a disk takes can still be staged.
 */
export const stagedBeside = (file: string) => path.join(path.dirname(file), `.${randomBytes(6).toString("hex")}.garage-tmp`);

/**
 * A file `createExclusive()` made and could not take away again: the error
 * it failed with, its `detail` naming each file left, by its name, for the
 * person to delete, or, where it could not be checked, to compare with the
 * backup first.
 */
const leftBehind = (cause: unknown, left: readonly string[], others: readonly string[] = [], notChecked: readonly { file: string; why: string }[] = []) =>
  Object.assign(new Error((cause as Error).message), {
    code: (cause as NodeJS.ErrnoException).code,
    detail: [
      errorDetail(cause),
      ...(left.length ? [`${left.map((file) => path.basename(file)).join(" and ")} left beside it and could not be taken away: delete it`] : []),
      ...others.map(notMine),
      ...notChecked.map(({ file, why }) => unchecked(file, why)),
    ].join("; "),
  });

/**
 * Take away `file`, which this run made as `made`, only while it is still
 * that file and, given what was `written`, still holds exactly that:
 * "removed", "others" where another file is at its path now, "changed"
 * where it was written to in place since, "unchecked" where which file it
 * is, or what it holds, could not be read, so it may be somebody's (each
 * left as it is), or "left" where it was checked as this run's and could
 * not be taken away; the last two with why.
 */
export async function removeMade(
  file: string,
  made: Made,
  written?: Uint8Array
): Promise<{ kind: "removed" | "others" | "changed" } | { kind: "unchecked" | "left"; why: string }> {
  const gone = (e: unknown) => (e as NodeJS.ErrnoException).code === "ENOENT";
  // Made, but which file it is could not be read: it cannot be told from another, so it is named, never taken.
  if (made.ino < 0n) return { kind: "unchecked", why: "not identified" };
  try {
    if (!(await stillMade(file, made))) return { kind: "others" };
    // Changed in place since, it holds somebody's writing, and keeps its disk and inode: only its bytes tell.
    if (written && Buffer.compare(await fs.readFile(file), written) !== 0) return { kind: "changed" };
  } catch (e) {
    return gone(e) ? { kind: "removed" } : { kind: "unchecked", why: errorDetail(e) };
  }
  try {
    // Windows: closed before the unlink, which an open handle may hold up there, rather than trusting libuv's share-delete
    // mode; a file ID is not handed straight to the next file made, as a Linux inode is, so the look just made still holds.
    if (process.platform === "win32") await made.handle.close().catch(() => undefined);
    await fs.unlink(file);
    return { kind: "removed" };
  } catch (e) {
    return gone(e) ? { kind: "removed" } : { kind: "left", why: errorDetail(e) };
  }
}

/**
 * Said of a file at a path this run made that could not be checked (`removeMade()`'s "unchecked"): left, and never to be
 * deleted unseen, since it may hold somebody's changes.
 */
export const unchecked = (file: string, why: string) =>
  `${path.basename(file)} is left beside it and could not be checked (${why}), so it may hold somebody's changes: compare it with the backup before deleting either file`;

/** What `link()` fails with on a disk that has no hard links (FAT, exFAT) or will not make one here. */
const NO_LINKS = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EXDEV"]);

/**
 * Make `file` holding `bytes`, never over anything already at its path
 * (EEXIST). Staged under a hidden name and linked into place, which is one
 * step that refuses a taken name, so the file is never seen half-written,
 * even after a crash. On a disk with no hard links it is made in place
 * instead, exclusively, and taken away again if it cannot be written whole.
 */
export async function createExclusive(file: string, bytes: Uint8Array, mode: number): Promise<Made> {
  const staged = stagedBeside(file);
  let linked = false;
  let made: Made | undefined;
  let failure: unknown;
  try {
    await writeNewOpen(staged, bytes, mode, (m) => (made = m));
    try {
      await fs.link(staged, file);
      linked = true;
    } catch (e) {
      if (!NO_LINKS.has((e as NodeJS.ErrnoException).code ?? "")) throw e;
    }
  } catch (e) {
    failure = e;
  }
  const close = async (m: Made | undefined) => m?.handle.close().catch(() => undefined);
  try {
    await fs.rm(staged, { force: true });
  } catch (e) {
    // Never a file left unsaid: the new one goes too, so the rename is not made, and what stays is named; but only while
    // it is still the file linked, one put at its path since being somebody's.
    const left = [staged];
    const others: string[] = [];
    const notChecked: { file: string; why: string }[] = [];
    if (linked && made) {
      const removed = await removeMade(file, made);
      if (removed.kind === "left") left.push(file);
      if (removed.kind === "others") others.push(file);
      if (removed.kind === "unchecked") notChecked.push({ file, why: removed.why });
    }
    await close(made);
    throw leftBehind(failure ?? e, left, others, notChecked);
  }
  if (failure !== undefined) {
    await close(made);
    throw failure;
  }
  // A hard link is the staged file under a second name: the same inode, held by the same handle.
  if (linked && made) return made;
  await close(made);
  // Only a file this call made is taken away: never one whose name refused it (EEXIST), nor one put at its path since.
  let opened: Made | undefined;
  try {
    return await writeNewOpen(file, bytes, mode, (m) => (opened = m));
  } catch (e) {
    if (opened) {
      const removed = await removeMade(file, opened);
      await close(opened);
      if (removed.kind !== "removed")
        throw leftBehind(e, removed.kind === "left" ? [file] : [], removed.kind === "others" ? [file] : [], removed.kind === "unchecked" ? [{ file, why: removed.why }] : []);
    }
    throw e;
  }
}
