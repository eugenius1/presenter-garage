import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { appDataUnder } from "./backup-dir";
import { sha256 } from "./hash";
import { thisMachine, type Machine } from "./machine";
import { UserError } from "./workspace";

/**
 * One file replaced by one Presenter Garage process at a time, of this
 * user, on this machine.
 *
 * Two servers applying two reviews can each replace the same file -- every
 * playlist change rewrites `Playlists/Library` whole -- and each checks the
 * file is still as planned just before its rename. Both pass, and the later
 * rename replaces the first after the first has read its write back and
 * said it was written: an approved change lost without a word. A lock every
 * process takes, from that last check through the read-back, closes it.
 *
 * Kept outside the workspace, never in ProPresenter's folders: one file per
 * real path in the app's own `Locks` folder, named by the path's SHA-256,
 * holding the pid and time of the process that took it, and the machine
 * and boot it runs in (`machine.ts`). That folder is
 * found from the user's home as the system's user database records it
 * (`os.userInfo()`), never from `TMPDIR`, `HOME`, `APPDATA` or
 * `XDG_DATA_HOME`: a lock keeps two processes apart only if both find the
 * same folder, and two servers started from two shells, an editor and a
 * terminal say, can each have their own environment. So no environment
 * variable may move it. A folder that is not this user's own is refused
 * rather than used, and a run checks it can lock there before it backs
 * anything up (`checkLockFolder()`).
 *
 * - **Taken atomically.** The holder's pid and time are written to a file of
 *   its own first, which is then hard-linked to the lock's name: a link fails
 *   if the name is taken, so a lock is taken by one process at most, and is
 *   never seen half written.
 * - **A dead holder's lock is taken over.** A holder is judged only when its
 *   lock names the same machine and the same boot as this process's, both
 *   read on each side (`judged()`): a pid means nothing on another computer
 *   sharing the folder, in a container sharing it, or after a reboot. So a
 *   lock from another machine, another boot, an older Presenter Garage that
 *   named none, or a process that could not read its own, is never taken
 *   over, nor any while this process cannot read its own: it is refused,
 *   naming its holder and the file to delete once a person knows it is
 *   stale. A holder judged is dead when no process has its pid
 *   (`process.kill(pid, 0)` fails with `ESRCH`), or it is this
 *   process and holds, takes or releases no such lock now (one a failed
 *   release left: a lock is its holder's until its release ends); one that cannot
 *   be told dead -- alive, another user's, or a pid reused since -- is taken
 *   as alive, and the file is left as it is. A dead lock is removed only
 *   while holding a second lock, the lock's `.breaking` file taken the same
 *   way, and only once the lock, read again under it, is still the same
 *   file (by inode) holding the same pid and time: nothing else ever removes
 *   a lock but its holder, so two processes can never both take one. A
 *   process that dies holding `.breaking`, for the instant it holds it,
 *   leaves the file locked for good rather than risk that, said with the
 *   file to delete; one this process left, its removal failing, it takes
 *   away itself at its next takeover. Within one process a lock is taken
 *   by one caller at a time (`oneAtATime()`), so two takeovers in it never
 *   both find one of its own guards left behind and each remove the other's
 *   new one; the turn covers only the taking, never the holding, and a
 *   taking never waits on a holder, so no caller waits on another for long.
 * - **One key a file.** A lock is named by the file's real path, or, for a
 *   file not there yet, its folder's and its name (`lockKey()`): so a file
 *   not there yet is locked all the same, and a file or folder reached
 *   through a link is one key with the file it leads to.
 * - **Never waited for.** A lock another holds refuses the file (`locked`).
 * - **Always taken in one order: a library's playlists before a song.** A
 *   rename or move holds the playlists of the song's library
 *   (`Playlists/Library`) from its check that no playlist plays the song
 *   until every path change of the run has settled, and takes each song's
 *   own lock inside that; a playlist write takes only the playlists' lock,
 *   and checks its songs again inside it. So a song cannot change its path
 *   between a playlist write's check and its rename, nor a playlist come to
 *   play a song between a rename's check and its writing. Never the
 *   reverse: no lock is taken while a song's is held.
 */

/** The lock folder, made if need be; throws unless it is a folder of this user's own, not a link. */
async function ownFolder(): Promise<string> {
  const folder = lockFolder();
  await fs.mkdir(folder, { recursive: true, mode: 0o700 });
  // Another user's folder could hold a lock planted to keep every file locked: refused, as a lock that cannot be taken.
  await ownedFolder(folder);
  return folder;
}

/**
 * Whether `folder` is there, refusing one that is not a folder of this
 * user's own (another user's, or a link): what the app keeps for itself,
 * its locks or its journals, is never read from or written to one.
 */
export async function ownedFolder(folder: string): Promise<boolean> {
  const stat = await fs.lstat(folder).catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT") return undefined;
    throw e;
  });
  if (stat === undefined) return false;
  if (!stat.isDirectory() || (process.getuid && stat.uid !== process.getuid())) throw new Error(`${folder} is not a folder of this user's`);
  return true;
}

/**
 * Whether a run can lock the files it replaces, checked once before
 * anything is backed up: the lock folder made, this user's own folder, and
 * a hard link made in it and taken away again. A run that could not lock
 * would back everything up and then write nothing; this refuses it first,
 * naming the folder. Never a way round the lock.
 */
export async function checkLockFolder(): Promise<void> {
  const folder = lockFolder();
  const probe = path.join(folder, `probe.${process.pid}.${randomBytes(6).toString("hex")}`);
  try {
    await ownFolder();
    await fs.writeFile(probe, "", { mode: 0o600, flag: "wx" });
    await fs.link(probe, `${probe}.link`);
  } catch (e) {
    throw new UserError(
      `Nothing was written, and no backup made: every file a run replaces is locked against any other Presenter Garage write, ` +
        `and no lock can be made in ${folder} (${(e as NodeJS.ErrnoException).code ?? (e as Error).message}). ${lockFolderNeeds()}`
    );
  } finally {
    await fs.rm(`${probe}.link`, { force: true }).catch(() => undefined);
    await fs.rm(probe, { force: true }).catch(() => undefined);
  }
}

/**
 * What the lock folder must be, and how to put it right: said by every
 * refusal for want of it, a run's (`checkLockFolder()`) and a review's save,
 * in the same words.
 */
export const lockFolderNeeds = () =>
  "That folder must be one this user owns and can write in, on a disk that can make hard links. " +
  `To put it right, free space on that disk, or, while no other Presenter Garage is running, delete ${lockFolder()} so it is made again; then try again.`;

/** Who holds a file's lock, as the lock says: its machine and boot as hashes (`Machine`), each only where the lock gives it. */
export interface LockHolder extends Partial<Machine> {
  pid: number;
  at: string;
}

export type FileLock = { release: () => Promise<void> } | { heldBy: LockHolder | undefined; detail: string };

/** Where every Presenter Garage process of this user keeps its file locks, whatever its environment. */
export const lockFolder = () => appDataUnder(os.userInfo().homedir, "Locks");

/**
 * The path a file is locked by: its own real path, so a file reached
 * through a link is locked as the file it leads to, whichever way it is
 * named. A file not there yet is its folder's real path and its name, a
 * folder not there yet taken from the nearest one above that is, so a
 * missing `Playlists/Library` is locked as it will be once made.
 */
export async function lockKey(file: string): Promise<string> {
  try {
    return await fs.realpath(file);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code !== "ENOENT" && code !== "ENOTDIR") throw e;
  }
  const rest = [path.basename(file)];
  let folder = path.dirname(path.resolve(file));
  for (;;) {
    try {
      return path.join(await fs.realpath(folder), ...rest);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") throw e;
      const up = path.dirname(folder);
      if (up === folder) return path.resolve(file);
      rest.unshift(path.basename(folder));
      folder = up;
    }
  }
}

const lockPath = async (file: string) => path.join(lockFolder(), `${sha256(new TextEncoder().encode(await lockKey(file)))}.lock`);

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

/**
 * The locks this process holds, or is taking, or is releasing, by name,
 * each with how many times: a lock is counted until its release has removed
 * its file or failed to, so no takeover in this process takes it for left
 * behind while that removal is under way and has its own lock removed by it.
 * A lock under this process's own pid that is none of them was left behind
 * by a release that failed: its holder is as gone as a dead one, or a
 * long-running server would keep that file locked against itself until it
 * ended.
 */
const heldHere = new Map<string, number>();
const enter = (name: string) => heldHere.set(name, (heldHere.get(name) ?? 0) + 1);
function leave(name: string): void {
  const n = (heldHere.get(name) ?? 0) - 1;
  if (n > 0) heldHere.set(name, n);
  else heldHere.delete(name);
}

/** A lock's words: the holder's pid and time, as an older Presenter Garage reads them, then its machine, its boot and its machine's name, `-` for one not read. */
export const lockText = (pid: number, at: string, machine: Machine) =>
  `${pid} ${at} ${machine.host ?? "-"} ${machine.boot ?? "-"} ${encodeURIComponent(machine.name) || "-"}\n`;

/** Whether `holder`'s pid can be judged here: its lock names this machine and this boot, both read here too. */
const judged = (holder: LockHolder, here: Machine) =>
  holder.host !== undefined && holder.boot !== undefined && holder.host === here.host && holder.boot === here.boot;

/**
 * Whether a lock's holder is gone: on this machine and boot, and no process
 * has its pid, or it is this process, holding no such lock now.
 */
async function gone(holder: LockHolder, name: string): Promise<boolean> {
  if (!judged(holder, await thisMachine())) return false;
  return holder.pid === process.pid ? !heldHere.has(name) : !alive(holder.pid);
}

/**
 * Link a new file holding this process's pid and time to `name`, or say it
 * is taken. Held, it is this process's until `leave()`: counted once here,
 * and that count undone here on every way the link is not made, so only the
 * holder's `leave()` ever undoes one.
 */
async function linkOwn(name: string): Promise<{ ino: bigint } | "taken"> {
  const own = `${name}.${process.pid}.${randomBytes(6).toString("hex")}`;
  try {
    await fs.writeFile(own, lockText(process.pid, new Date().toISOString(), await thisMachine()), { mode: 0o600, flag: "wx" });
    // Read before the link, the lock's own inode once linked: nothing after the link can fail.
    const { ino } = await fs.stat(own, { bigint: true });
    // Counted before the link, so this process never takes the lock it is taking for one left behind.
    enter(name);
    try {
      await fs.link(own, name);
    } catch (e) {
      leave(name);
      if ((e as NodeJS.ErrnoException).code === "EEXIST") return "taken";
      throw e;
    }
    return { ino };
  } finally {
    // Best effort: a stray file of its own locks nothing, and a lock taken must come back, or nothing would release it.
    await fs.rm(own, { force: true }).catch(() => undefined);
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
    // One field at least, so a pid: an empty lock's is "", which parses as none.
    const [pid, at, host, boot, name] = text.trim().split(/\s+/);
    const given = (field: string | undefined) => (field && field !== "-" ? field : undefined);
    const holder: LockHolder = { pid: Number.parseInt(pid!, 10), at: at ?? "" };
    if (given(host)) holder.host = host;
    if (given(boot)) holder.boot = boot;
    if (given(name)) holder.name = decoded(name!);
    return { holder, text, ino };
  } finally {
    await handle.close();
  }
}

/** Unlink `name` only while it is still the file `ino`: what the holder does on release. */
async function unlinkIf(name: string, ino: bigint): Promise<void> {
  const now = await fs.stat(name, { bigint: true }).catch(() => undefined);
  if (now?.ino === ino) await fs.rm(name, { force: true });
}

const decoded = (name: string) => {
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
};

/**
 * Why `lock` is refused, held by `holder`: who holds it, and, where its pid
 * cannot be judged here, that it may be stale and which file to delete then.
 */
async function said(holder: LockHolder, lock: string): Promise<{ heldBy: LockHolder; detail: string }> {
  if (judged(holder, await thisMachine())) return { heldBy: holder, detail: `another Presenter Garage write holds it, ${who(holder, false)}` };
  return { heldBy: holder, detail: `another Presenter Garage write holds it, ${who(holder, true)}, ${untold(lock)}` };
}

/** A lock's holder in words: its pid, its machine where `elsewhere` and the lock names one, and since when. */
const who = (holder: LockHolder, elsewhere: boolean) =>
  `process ${Number.isInteger(holder.pid) && holder.pid > 0 ? holder.pid : "unknown"}${elsewhere && holder.name ? ` on ${holder.name}` : ""} since ${holder.at || "an unknown time"}`;

/** What to do about a lock, `lock`, whose holder cannot be judged here. */
const untold = (lock: string) => `and whether that process is still running cannot be told from this computer: if it is not, delete ${lock}, then try again`;

/** Each lock's takings in this process, by name: the last one queued. */
const takings = new Map<string, Promise<unknown>>();

/** Run `work` once every taking of `name` this process queued before it has ended, one at a time. */
function oneAtATime<T>(name: string, work: () => Promise<T>): Promise<T> {
  const run = (takings.get(name) ?? Promise.resolve()).then(work);
  const settled = run.catch(() => undefined);
  takings.set(name, settled);
  void settled.then(() => {
    if (takings.get(name) === settled) takings.delete(name);
  });
  return run;
}

/**
 * Take `file`'s lock (`lockKey()`), or say who holds it. A lock whose holder
 * is dead is taken over, as the module says; any other is left held.
 */
export async function lockFile(file: string): Promise<FileLock> {
  await ownFolder();
  const name = await lockPath(file);
  return oneAtATime(name, () => take(name));
}

/** `lockFile()` for the lock `name`, in its turn. */
async function take(name: string): Promise<FileLock> {
  // Twice at most: once as it is, and once more after a dead holder's lock is taken away.
  for (let attempt = 0; attempt < 2; attempt++) {
    const taken = await linkOwn(name);
    if (taken !== "taken") {
      let released = false;
      return {
        release: async () => {
          // Once: a second call would undo the count of whoever holds the lock next in this process.
          if (released) return;
          released = true;
          // This process's until the removal ends, and no longer after, even if the file will not go: then it is taken over as left behind.
          try {
            await unlinkIf(name, taken.ino);
          } finally {
            leave(name);
          }
        },
      };
    }
    const seen = await readLock(name);
    if (!seen) continue;
    if (!(await gone(seen.holder, name))) return said(seen.holder, name);
    const broken = await breakDead(name, seen);
    if (broken !== true) return broken;
  }
  const seen = await readLock(name);
  return seen ? said(seen.holder, name) : { heldBy: undefined, detail: "another Presenter Garage write took it at the same moment" };
}

/**
 * Remove `name`, a lock whose holder `seen` is dead, while holding its
 * `.breaking` lock, and only if it is still that same file holding the same
 * words. True once it is gone (by this or another process), else why the
 * file stays locked.
 */
async function breakDead(name: string, seen: { holder: LockHolder; text: string; ino: bigint }): Promise<true | { heldBy: LockHolder; detail: string }> {
  const guard = `${name}.breaking`;
  let held = await linkOwn(guard);
  if (held === "taken") {
    // One of this process's own that a failed removal left: no one else holds it or ever removes it, so it goes, and once more.
    const left = await readLock(guard);
    if (left && left.holder.pid === process.pid && (await gone(left.holder, guard))) {
      await unlinkIf(guard, left.ino).catch(() => undefined);
      held = await linkOwn(guard);
    }
  }
  if (held === "taken") {
    const breaker = await readLock(guard);
    const refused = await said(seen.holder, name);
    if (!breaker) return refused;
    if (await gone(breaker.holder, guard)) {
      return { ...refused, detail: `${refused.detail}, and a takeover of its lock never finished: if no Presenter Garage is running, delete ${guard}` };
    }
    // A takeover by a process that cannot be judged here is left to finish, and named, or a stale one would refuse the file with no word of why.
    if (!judged(breaker.holder, await thisMachine())) return { ...refused, detail: `${refused.detail}; ${who(breaker.holder, true)} is taking its lock over, ${untold(guard)}` };
    return refused;
  }
  try {
    const now = await readLock(name);
    if (now && now.ino === seen.ino && now.text === seen.text) await fs.rm(name, { force: true });
    else if (now) return said(now.holder, name);
    return true;
  } finally {
    // Best effort: what the takeover found stands either way, and a guard of its own left here is taken away by its next one.
    // Counted until the removal ends, as a lock is in its release.
    await unlinkIf(guard, held.ino).catch(() => undefined);
    leave(guard);
  }
}
