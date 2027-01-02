import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appDataUnder } from "../backup-dir";
import { sha256 } from "../hash";
import { alive, lockFile, lockFolder, lockText } from "../file-lock";
import { openRoots } from "../workspace";
import { openBackupDir, replaceWithBackup, type Replacement } from "../write";

/** This process's machine, as its locks say it: fixed, so the suite reads the same on any computer. */
const HERE = vi.hoisted(() => ({ host: "a".repeat(64), boot: "b".repeat(64), name: "studio mac" }));
vi.mock("../machine", () => ({ thisMachine: async () => HERE }));

/**
 * One file replaced by one Presenter Garage process at a time: two reviews
 * applied by two servers at once must not both pass the last check and lose
 * one's write to the other's rename. The locks are this user's real ones,
 * in the app's own folder: each test's are of files in a folder of its own,
 * and are taken away after it.
 */

let tmp: string;
let library: string;
let roots: string[];

const bytes = (s: string) => new TextEncoder().encode(s);
const lockOf = (file: string) => path.join(lockFolder(), `${sha256(bytes(file))}.lock`);
/** A pid no process has: one that ran and ended. */
const deadPid = () => spawnSync(process.execPath, ["-e", ""]).pid!;

function song(name: string, content: string): string {
  const file = path.join(library, "Libraries", "Default", name);
  fs.writeFileSync(file, content);
  return file;
}
const replacement = (file: string, updated: string): Replacement => ({ path: file, original: new Uint8Array(fs.readFileSync(file)), updated: bytes(updated) });
/** The first removal of `target` held between its check and its removal, until `resume()`; every other removal as it is. */
function pauseRemoval(target: string) {
  const real = fs.promises.rm;
  let reach!: () => void;
  let resume!: () => void;
  const reached = new Promise<void>((r) => (reach = r));
  const resumed = new Promise<void>((r) => (resume = r));
  let paused = false;
  const spy = vi.spyOn(fs.promises, "rm").mockImplementation(async (at, options) => {
    if (!paused && String(at) === target) {
      paused = true;
      reach();
      await resumed;
    }
    return real(at, options);
  });
  return { reached, resume, restore: () => spy.mockRestore() };
}
/** A lock's words: its holder's pid and time, and the machine and boot it ran in, this one's unless said. */
const line = (pid: number, at = "2026-12-19T09:00:00.000Z", ids = `${HERE.host} ${HERE.boot} studio%20mac`) => `${pid} ${at} ${ids}\n`;
const heldBy = (file: string, pid: number, at = "2026-12-19T09:00:00.000Z", ids?: string) => {
  fs.mkdirSync(lockFolder(), { recursive: true });
  fs.writeFileSync(lockOf(file), line(pid, at, ids));
};

beforeEach(async () => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-lock-")));
  library = path.join(tmp, "ProPresenter");
  fs.mkdirSync(path.join(library, "Libraries", "Default"), { recursive: true });
  roots = await openRoots([library]);
});

afterEach(() => {
  for (const name of fs.readdirSync(path.join(library, "Libraries", "Default"))) {
    const lock = lockOf(path.join(library, "Libraries", "Default", name));
    // The lock, its `.breaking`, and any file of a process's own a removal that failed left beside them.
    for (const left of fs.readdirSync(lockFolder()).filter((n) => n.startsWith(path.basename(lock)))) fs.rmSync(path.join(lockFolder(), left), { force: true });
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("the lock folder", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("is found from the user's home in the user database, whatever the environment says", () => {
    const found = lockFolder();
    expect(found).toBe(appDataUnder(os.userInfo().homedir, "Locks"));
    // Two servers started from two shells: no variable of either moves it.
    for (const name of ["TMPDIR", "TEMP", "TMP", "HOME", "USERPROFILE", "APPDATA", "XDG_DATA_HOME"]) vi.stubEnv(name, path.join(tmp, "elsewhere", name));
    expect(os.tmpdir().startsWith(tmp)).toBe(true);
    expect(lockFolder()).toBe(found);
    expect(found.startsWith(tmp)).toBe(false);
  });

  it("is in each platform's own place for an application's data, so every server of one user finds the same", () => {
    const platform = process.platform;
    const on = (value: NodeJS.Platform) => Object.defineProperty(process, "platform", { value });
    const home = path.join(tmp, "home");
    try {
      on("darwin");
      expect(appDataUnder(home, "Locks")).toBe(path.join(home, "Library", "Application Support", "Presenter Garage", "Locks"));
      on("win32");
      expect(appDataUnder(home, "Locks")).toBe(path.join(home, "AppData", "Roaming", "Presenter Garage", "Locks"));
      expect(appDataUnder(home, "Locks", { appData: path.join(tmp, "Roaming") })).toBe(path.join(tmp, "Roaming", "Presenter Garage", "Locks"));
      on("linux");
      expect(appDataUnder(home, "Locks")).toBe(path.join(home, ".local", "share", "presenter-garage", "locks"));
      expect(appDataUnder(home, "Locks", { xdgData: path.join(tmp, "share") })).toBe(path.join(tmp, "share", "presenter-garage", "locks"));
    } finally {
      on(platform);
    }
  });
});

describe("lockFile", () => {
  it("is taken by one holder at a time, and taken again once released", async () => {
    const file = song("Song.pro", "x");
    const first = await lockFile(file);
    expect("release" in first).toBe(true);
    // Its pid and time, as an older Presenter Garage reads them, then the machine and boot it runs in and the machine's name.
    expect(fs.readFileSync(lockOf(file), "utf8")).toMatch(new RegExp(`^${process.pid} \\d{4}-\\S+ ${HERE.host} ${HERE.boot} studio%20mac\\n$`));
    const second = await lockFile(file);
    expect(second).toEqual({ heldBy: { pid: process.pid, at: expect.any(String), host: HERE.host, boot: HERE.boot, name: "studio mac" }, detail: expect.stringMatching(`another Presenter Garage write holds it, process ${process.pid} since`) });
    await (first as { release: () => Promise<void> }).release();
    expect(fs.existsSync(lockOf(file))).toBe(false);
    const third = await lockFile(file);
    expect("release" in third).toBe(true);
    await (third as { release: () => Promise<void> }).release();
  });

  it("tells a dead holder only by no process having its pid, and takes its lock over", async () => {
    const pid = deadPid();
    expect(alive(pid)).toBe(false);
    expect(alive(process.pid)).toBe(true);
    // A pid that cannot be read is never taken for dead.
    expect(alive(Number.NaN)).toBe(true);
    const file = song("Song.pro", "x");
    heldBy(file, pid);
    const lock = await lockFile(file);
    expect("release" in lock).toBe(true);
    expect(fs.readFileSync(lockOf(file), "utf8")).toMatch(new RegExp(`^${process.pid} `));
    expect(fs.existsSync(`${lockOf(file)}.breaking`)).toBe(false);
    await (lock as { release: () => Promise<void> }).release();
  });

  it("takes over a lock of its own a failed release left behind, but never one it holds", async () => {
    const file = song("Song.pro", "x");
    const held = await lockFile(file);
    expect(await lockFile(file)).toMatchObject({ heldBy: { pid: process.pid } });
    // Its release fails to take the file away: the lock is no longer this process's, though its pid is.
    const rm = vi.spyOn(fs.promises, "rm").mockRejectedValueOnce(Object.assign(new Error("EIO"), { code: "EIO" }));
    await expect((held as { release: () => Promise<void> }).release()).rejects.toThrow("EIO");
    rm.mockRestore();
    expect(fs.readFileSync(lockOf(file), "utf8")).toMatch(new RegExp(`^${process.pid} `));
    const again = await lockFile(file);
    expect("release" in again).toBe(true);
    await (again as { release: () => Promise<void> }).release();
    expect(fs.existsSync(lockOf(file))).toBe(false);
  });

  it("comes back with a lock it took though its own file beside it will not go, released as any", async () => {
    const file = song("Song.pro", "x");
    // The first removal is of the file it linked the lock from, once linked.
    const rm = vi.spyOn(fs.promises, "rm").mockRejectedValueOnce(Object.assign(new Error("EIO"), { code: "EIO" }));
    let lock;
    try {
      lock = await lockFile(file);
    } finally {
      rm.mockRestore();
    }
    expect("release" in lock).toBe(true);
    expect(await lockFile(file)).toMatchObject({ heldBy: { pid: process.pid } });
    await (lock as { release: () => Promise<void> }).release();
    expect(fs.existsSync(lockOf(file))).toBe(false);
    const again = await lockFile(file);
    expect("release" in again).toBe(true);
    // The first lock released again changes nothing of the lock now held.
    await (lock as { release: () => Promise<void> }).release();
    expect(await lockFile(file)).toMatchObject({ heldBy: { pid: process.pid } });
    await (again as { release: () => Promise<void> }).release();
    // Its count undone with its release, and no other: a lock of its own left behind now is taken over.
    fs.writeFileSync(lockOf(file), line(process.pid));
    const over = await lockFile(file);
    expect("release" in over).toBe(true);
    await (over as { release: () => Promise<void> }).release();
  });

  it("takes a dead holder's lock though its own takeover lock will not go, and takes that one away at its next takeover", async () => {
    const file = song("Song.pro", "x");
    const guard = `${lockOf(file)}.breaking`;
    heldBy(file, deadPid());
    const real = fs.promises.rm;
    const rm = vi.spyOn(fs.promises, "rm").mockImplementation(async (target, options) => {
      if (String(target) === guard) throw Object.assign(new Error("EIO"), { code: "EIO" });
      return real(target, options);
    });
    let first;
    try {
      first = await lockFile(file);
    } finally {
      rm.mockRestore();
    }
    expect("release" in first).toBe(true);
    await (first as { release: () => Promise<void> }).release();
    // Left behind under this process's pid, and held by none of it.
    expect(fs.readFileSync(guard, "utf8")).toMatch(new RegExp(`^${process.pid} `));

    heldBy(file, deadPid());
    const next = await lockFile(file);
    expect("release" in next).toBe(true);
    expect(fs.existsSync(guard)).toBe(false);
    await (next as { release: () => Promise<void> }).release();
  });

  it("takes a lock in one process one caller at a time, so two takeovers never both take away a guard of its own left behind", async () => {
    const file = song("Song.pro", "x");
    const guard = `${lockOf(file)}.breaking`;
    const dead = deadPid();
    heldBy(file, dead);
    // A guard of this process's own that a failed removal left, counted by none of it.
    fs.writeFileSync(guard, line(process.pid));
    const leftGuard = fs.statSync(guard).ino;
    const deadLock = fs.statSync(lockOf(file)).ino;
    const pause = pauseRemoval(guard);
    let first, second;
    try {
      const firstTaking = lockFile(file);
      await pause.reached;
      let secondDone = false;
      const secondTaking = lockFile(file).finally(() => (secondDone = true));
      await new Promise((r) => setTimeout(r, 30));
      // The second waits its turn: neither the guard nor the dead holder's lock touched while the first is between its check and its removal.
      expect(secondDone).toBe(false);
      expect(fs.statSync(guard).ino).toBe(leftGuard);
      expect(fs.statSync(lockOf(file)).ino).toBe(deadLock);
      pause.resume();
      [first, second] = await Promise.all([firstTaking, secondTaking]);
    } finally {
      pause.restore();
    }
    expect("release" in first).toBe(true);
    expect(second).toMatchObject({ heldBy: { pid: process.pid } });
    expect(fs.existsSync(guard)).toBe(false);
    expect(fs.readFileSync(lockOf(file), "utf8")).toMatch(new RegExp(`^${process.pid} `));
    await (first as { release: () => Promise<void> }).release();
    const next = await lockFile(file);
    expect("release" in next).toBe(true);
    await (next as { release: () => Promise<void> }).release();
  });

  it("is still held while its release removes it, so a lock taken meanwhile in the same process is never removed by that release", async () => {
    const file = song("Song.pro", "x");
    const first = await lockFile(file);
    const pause = pauseRemoval(lockOf(file));
    try {
      const releasing = (first as { release: () => Promise<void> }).release();
      await pause.reached;
      // Between its check and its removal: still this process's, so refused, not taken over as left behind.
      expect(await lockFile(file)).toMatchObject({ heldBy: { pid: process.pid } });
      expect(fs.readFileSync(lockOf(file), "utf8")).toMatch(new RegExp(`^${process.pid} `));
      pause.resume();
      await releasing;
    } finally {
      pause.restore();
    }
    expect(fs.existsSync(lockOf(file))).toBe(false);
    const next = await lockFile(file);
    expect("release" in next).toBe(true);
    expect(await lockFile(file)).toMatchObject({ heldBy: { pid: process.pid } });
    await (next as { release: () => Promise<void> }).release();
  });

  it("leaves a dead holder's lock while another takes it over, and says what to delete when that takeover died", async () => {
    const file = song("Song.pro", "x");
    const pid = deadPid();
    heldBy(file, pid);
    // Another live process taking it over: this test's parent, which is never this one.
    fs.writeFileSync(`${lockOf(file)}.breaking`, line(process.ppid));
    expect(await lockFile(file)).toMatchObject({ heldBy: { pid }, detail: expect.not.stringMatching(/delete/) });
    fs.writeFileSync(`${lockOf(file)}.breaking`, line(pid));
    const stuck = await lockFile(file);
    expect(stuck).toMatchObject({ heldBy: { pid } });
    expect((stuck as { detail: string }).detail).toContain(`delete ${lockOf(file)}.breaking`);
    // Neither lock was taken away: only a takeover holding `.breaking` removes one.
    expect(fs.readFileSync(lockOf(file), "utf8")).toMatch(new RegExp(`^${pid} `));
  });
});

describe("a lock from another machine, another boot, or that does not say", () => {
  const OTHER = "c".repeat(64);
  const notTold = (file: string, pid: number, on = "") =>
    `another Presenter Garage write holds it, process ${pid}${on} since 2026-12-19T09:00:00.000Z, and whether that process is still running cannot be told from this computer: if it is not, delete ${lockOf(file)}, then try again`;

  it.each([
    ["another machine", `${OTHER} ${"b".repeat(64)} studio%20pc`, " on studio pc"],
    ["another boot of this machine, or a container of its kernel", `${HERE.host} ${OTHER} studio%20mac`, " on studio mac"],
    ["a machine whose id its holder could not read", `- ${HERE.boot} studio%20mac`, " on studio mac"],
    ["a boot its holder could not read", `${HERE.host} - studio%20mac`, " on studio mac"],
    ["an older Presenter Garage, which wrote no machine", "", ""],
  ])("is never taken over from %s, though no process here has its pid, and says what to delete", async (_, ids, on) => {
    const file = song("Song.pro", "x");
    const pid = deadPid();
    heldBy(file, pid, undefined, ids);
    const before = fs.readFileSync(lockOf(file), "utf8");
    expect(await lockFile(file)).toEqual({ heldBy: expect.objectContaining({ pid, at: "2026-12-19T09:00:00.000Z" }), detail: notTold(file, pid, on) });
    expect(fs.readFileSync(lockOf(file), "utf8")).toBe(before);
    expect(fs.existsSync(`${lockOf(file)}.breaking`)).toBe(false);
  });

  it.each([
    ["is empty", "", "process unknown since an unknown time"],
    ["names no pid a process can have", `-3 2026-12-19T09:00:00.000Z ${OTHER} ${OTHER} studio%20pc`, "process unknown on studio pc since 2026-12-19T09:00:00.000Z"],
    ["names its machine in words that do not decode", `${deadPid()} 2026-12-19T09:00:00.000Z ${OTHER} ${OTHER} studio%E0%A4%A`, "on studio%E0%A4%A since"],
  ])("is never taken over when it %s, and says what it can", async (_, words, said) => {
    const file = song("Song.pro", "x");
    fs.mkdirSync(lockFolder(), { recursive: true });
    fs.writeFileSync(lockOf(file), words);
    expect(await lockFile(file)).toMatchObject({ detail: expect.stringContaining(said) });
    expect(fs.readFileSync(lockOf(file), "utf8")).toBe(words);
  });

  it("says no name where the machine has none, as it says no id it could not read", async () => {
    expect(lockText(7, "2026-12-19T09:00:00.000Z", { name: "" })).toBe("7 2026-12-19T09:00:00.000Z - - -\n");
    const file = song("Song.pro", "x");
    const pid = deadPid();
    heldBy(file, pid, undefined, "- - -");
    expect(await lockFile(file)).toMatchObject({ heldBy: { pid, at: "2026-12-19T09:00:00.000Z" }, detail: notTold(file, pid) });
  });

  it("leaves a dead holder's lock to whoever replaced it while the takeover took its guard", async () => {
    const file = song("Song.pro", "x");
    heldBy(file, deadPid());
    const guard = `${lockOf(file)}.breaking`;
    const link = fs.promises.link;
    // Another process takes the lock over, and a live one takes it, just as this one takes the guard.
    const spy = vi.spyOn(fs.promises, "link").mockImplementation(async (from, to) => {
      if (String(to) === guard) fs.writeFileSync(lockOf(file), line(process.ppid, "2026-12-19T09:02:00.000Z"));
      return link(from, to);
    });
    try {
      expect(await lockFile(file)).toEqual({
        heldBy: expect.objectContaining({ pid: process.ppid }),
        detail: `another Presenter Garage write holds it, process ${process.ppid} since 2026-12-19T09:02:00.000Z`,
      });
    } finally {
      spy.mockRestore();
    }
    expect(fs.readFileSync(lockOf(file), "utf8")).toBe(line(process.ppid, "2026-12-19T09:02:00.000Z"));
    expect(fs.existsSync(guard)).toBe(false);
  });

  it("is never taken for one of this process's own left behind because it shares this process's pid", async () => {
    const file = song("Song.pro", "x");
    heldBy(file, process.pid, undefined, `${OTHER} ${OTHER} studio%20pc`);
    expect(await lockFile(file)).toMatchObject({ detail: notTold(file, process.pid, " on studio pc") });
    expect(fs.readFileSync(lockOf(file), "utf8")).toMatch(new RegExp(`^${process.pid} .* studio%20pc\\n$`));
  });

  it.each([
    ["on another machine", `${OTHER} ${OTHER} studio%20pc`, " on studio pc"],
    ["of an older Presenter Garage", "", ""],
  ])("leaves a dead holder's lock while a process %s takes it over, even one whose pid is gone here, and names it", async (_, ids, on) => {
    const file = song("Song.pro", "x");
    const pid = deadPid();
    heldBy(file, pid);
    const breaker = deadPid();
    fs.writeFileSync(`${lockOf(file)}.breaking`, line(breaker, "2026-12-19T09:01:00.000Z", ids));
    expect(await lockFile(file)).toEqual({
      heldBy: expect.objectContaining({ pid }),
      detail:
        `another Presenter Garage write holds it, process ${pid} since 2026-12-19T09:00:00.000Z; ` +
        `process ${breaker}${on} since 2026-12-19T09:01:00.000Z is taking its lock over, ` +
        `and whether that process is still running cannot be told from this computer: if it is not, delete ${lockOf(file)}.breaking, then try again`,
    });
    expect(fs.readFileSync(lockOf(file), "utf8")).toMatch(new RegExp(`^${pid} `));
    expect(fs.existsSync(`${lockOf(file)}.breaking`)).toBe(true);
  });

  it("is still the holder's alone while it runs on this machine and boot, in today's words", async () => {
    const file = song("Song.pro", "x");
    heldBy(file, process.ppid);
    expect(await lockFile(file)).toEqual({
      heldBy: { pid: process.ppid, at: "2026-12-19T09:00:00.000Z", host: HERE.host, boot: HERE.boot, name: "studio mac" },
      detail: `another Presenter Garage write holds it, process ${process.ppid} since 2026-12-19T09:00:00.000Z`,
    });
  });
});

describe("replaceWithBackup under another process's lock", () => {
  it("leaves a file a live process holds as it is, and writes the rest of the run", async () => {
    const held = song("Held.pro", "before");
    const free = song("Free.pro", "before");
    // Another live process: this test's parent, which is never this one.
    heldBy(held, process.ppid);
    const run = await replaceWithBackup(roots, await openBackupDir(path.join(tmp, "Backups"), roots), [replacement(held, "after"), replacement(free, "after")]);
    expect(run.outcomes).toEqual([
      { path: held, written: false, backup: expect.any(String), reason: "locked", detail: `another Presenter Garage write holds it, process ${process.ppid} since 2026-12-19T09:00:00.000Z` },
      { path: free, written: true, backup: expect.any(String) },
    ]);
    expect(fs.readFileSync(held, "utf8")).toBe("before");
    expect(fs.readFileSync(lockOf(held), "utf8")).toMatch(new RegExp(`^${process.ppid} `));
    expect(fs.existsSync(lockOf(free))).toBe(false);
  });

  // No permission is refused to root, and Windows has no mode to take reading away.
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("leaves a file whose lock cannot be read as it is, as not written, and writes the rest of the run", async () => {
    const held = song("Held.pro", "before");
    const free = song("Free.pro", "before");
    heldBy(held, process.ppid);
    fs.chmodSync(lockOf(held), 0o000);
    try {
      const run = await replaceWithBackup(roots, await openBackupDir(path.join(tmp, "Backups"), roots), [replacement(held, "after"), replacement(free, "after")]);
      expect(run.outcomes).toEqual([
        { path: held, written: false, backup: expect.any(String), reason: "writeFailed", detail: expect.stringMatching(/^its lock could not be taken: .*EACCES/) },
        { path: free, written: true, backup: expect.any(String) },
      ]);
      expect(fs.readFileSync(held, "utf8")).toBe("before");
      expect(fs.existsSync(lockOf(held))).toBe(true);
    } finally {
      fs.chmodSync(lockOf(held), 0o600);
    }
  });

  it("writes a file a dead process held, and releases its lock after a write and after a refusal", async () => {
    const file = song("Song.pro", "before");
    heldBy(file, deadPid());
    const backups = await openBackupDir(path.join(tmp, "Backups"), roots);
    const run = await replaceWithBackup(roots, backups, [replacement(file, "after")]);
    expect(run.outcomes[0]).toMatchObject({ written: true });
    expect(fs.readFileSync(file, "utf8")).toBe("after");
    expect(fs.existsSync(lockOf(file))).toBe(false);

    // Changed since it was planned: refused as stale, its lock released all the same.
    const planned = replacement(file, "again");
    fs.writeFileSync(file, "saved meanwhile");
    const stale = await replaceWithBackup(roots, backups, [planned]);
    expect(stale.outcomes[0]).toMatchObject({ written: false, reason: "stale" });
    expect(fs.existsSync(lockOf(file))).toBe(false);
  });
});
