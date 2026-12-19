import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { sha256 } from "./hash";

/**
 * One file replaced by one Presenter Garage process at a time, on this
 * machine.
 *
 * Two servers applying two reviews can each replace the same file -- every
 * playlist change rewrites `Playlists/Library` whole -- and each checks the
 * file is still as planned just before its rename. Both pass, and the later
 * rename replaces the first after the first has read its write back and
 * said it was written: an approved change lost without a word. A lock every
 * process takes, from that last check through the read-back, closes it.
 *
 * Kept outside the workspace, never in ProPresenter's folders: one file per
 * real path under the system's temporary folder, named by the path's
 * SHA-256, holding the pid and time of the process that took it. That
 * folder is the user's own on a Mac and on Windows; where it is shared, as
 * `/tmp` is, a lock folder another user made is refused rather than used.
 *
 * - **Taken atomically.** The holder's pid and time are written to a file of
 *   its own first, which is then hard-linked to the lock's name: a link fails
 *   if the name is taken, so a lock is taken by one process at most, and is
 *   never seen half written.
 * - **A dead holder's lock is taken over.** A holder is dead when no process
 *   has its pid (`process.kill(pid, 0)` fails with `ESRCH`); one that cannot
 *   be told dead -- alive, another user's, or a pid reused since -- is taken
 *   as alive, and the file is left as it is. A dead lock is removed only
 *   while holding a second lock, the lock's `.breaking` file taken the same
 *   way, and only once the lock, read again under it, is still the same
 *   file (by inode) holding the same pid and time: nothing else ever removes
 *   a lock but its holder, so two processes can never both take one. A
 *   process that dies holding `.breaking`, for the instant it holds it,
 *   leaves the file locked for good rather than risk that, said with the
 *   file to delete.
 */

/** Who holds a file's lock, as the lock says. */
export interface LockHolder {
  pid: number;
  at: string;
}

export type FileLock = { release: () => Promise<void> } | { heldBy: LockHolder | undefined; detail: string };

/** Where every Presenter Garage process on this machine keeps its file locks. */
export const lockFolder = () => path.join(os.tmpdir(), "presenter-garage-locks");

const lockPath = (file: string) => path.join(lockFolder(), `${sha256(new TextEncoder().encode(file))}.lock`);

/** Whether `pid` is a process this machine still runs, or might: only `ESRCH` says it is not. */
export function alive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

/** Link a new file holding this process's pid and time to `name`, or say it is taken. */
async function linkOwn(name: string): Promise<{ ino: bigint } | "taken"> {
  const own = `${name}.${process.pid}.${randomBytes(6).toString("hex")}`;
  await fs.writeFile(own, `${process.pid} ${new Date().toISOString()}\n`, { mode: 0o600, flag: "wx" });
  try {
    await fs.link(own, name);
    return { ino: (await fs.stat(own, { bigint: true })).ino };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") return "taken";
    throw e;
  } finally {
    await fs.rm(own, { force: true });
  }
}

/** A lock's holder and inode, as read now; undefined when it is gone. */
async function readLock(name: string): Promise<{ holder: LockHolder; text: string; ino: bigint } | undefined> {
  let handle;
  try {
    handle = await fs.open(name, "r");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
  try {
    const { ino } = await handle.stat({ bigint: true });
    const text = await handle.readFile("utf8");
    const [pid, at] = text.trim().split(/\s+/);
    return { holder: { pid: Number.parseInt(pid ?? "", 10), at: at ?? "" }, text, ino };
  } finally {
    await handle.close();
  }
}

/** Unlink `name` only while it is still the file `ino`: what the holder does on release. */
async function unlinkIf(name: string, ino: bigint): Promise<void> {
  const now = await fs.stat(name, { bigint: true }).catch(() => undefined);
  if (now?.ino === ino) await fs.rm(name, { force: true });
}

const said = (holder: LockHolder) =>
  `another Presenter Garage write holds it, process ${Number.isInteger(holder.pid) && holder.pid > 0 ? holder.pid : "unknown"} since ${holder.at || "an unknown time"}`;

/**
 * Take `file`'s lock, a real path, or say who holds it. A lock whose holder
 * is dead is taken over, as the module says; any other is left held.
 */
export async function lockFile(file: string): Promise<FileLock> {
  await fs.mkdir(lockFolder(), { recursive: true, mode: 0o700 });
  // Another user's folder could hold a lock planted to keep every file locked: refused, as a lock that cannot be taken.
  const folder = await fs.lstat(lockFolder());
  if (!folder.isDirectory() || (process.getuid && folder.uid !== process.getuid())) {
    throw new Error(`${lockFolder()} is not a folder of this user's`);
  }
  const name = lockPath(file);
  // Twice at most: once as it is, and once more after a dead holder's lock is taken away.
  for (let attempt = 0; attempt < 2; attempt++) {
    const taken = await linkOwn(name);
    if (taken !== "taken") return { release: () => unlinkIf(name, taken.ino) };
    const seen = await readLock(name);
    if (!seen) continue;
    if (alive(seen.holder.pid)) return { heldBy: seen.holder, detail: said(seen.holder) };
    const broken = await breakDead(name, seen);
    if (broken !== true) return broken;
  }
  const seen = await readLock(name);
  return { heldBy: seen?.holder, detail: seen ? said(seen.holder) : "another Presenter Garage write took it at the same moment" };
}

/**
 * Remove `name`, a lock whose holder `seen` is dead, while holding its
 * `.breaking` lock, and only if it is still that same file holding the same
 * words. True once it is gone (by this or another process), else why the
 * file stays locked.
 */
async function breakDead(name: string, seen: { holder: LockHolder; text: string; ino: bigint }): Promise<true | { heldBy: LockHolder; detail: string }> {
  const guard = `${name}.breaking`;
  const held = await linkOwn(guard);
  if (held === "taken") {
    const breaker = await readLock(guard);
    if (breaker && !alive(breaker.holder.pid)) {
      return { heldBy: seen.holder, detail: `${said(seen.holder)}, and a takeover of its lock never finished: if no Presenter Garage is running, delete ${guard}` };
    }
    return { heldBy: seen.holder, detail: said(seen.holder) };
  }
  try {
    const now = await readLock(name);
    if (now && now.ino === seen.ino && now.text === seen.text) await fs.rm(name, { force: true });
    else if (now) return { heldBy: now.holder, detail: said(now.holder) };
    return true;
  } finally {
    await unlinkIf(guard, held.ino);
  }
}
