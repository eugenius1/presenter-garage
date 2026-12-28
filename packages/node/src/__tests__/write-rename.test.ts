import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nameTakenBy, pathAfter } from "../path-change";
import { playedNow, playlistLibraries, showsToRead } from "../renames";
import { openRoots, showFileIn } from "../workspace";
import { openBackupDir, replaceWithBackup, type Replacement } from "../write";
import { sha256 } from "../hash";
import { lockFolder } from "../file-lock";
import { planFiles, type RequestedChange } from "../planning";
import { writeLibrary, writePlaylists } from "./songs";

/** Whether `to` is a file lock's: those are in the app's own folder, never the workspace's disk, and keep their hard links. */
const inLocks = (to: unknown) => String(to).startsWith(lockFolder());
/** The workspace's disk takes no hard links (exFAT, SMB); the lock folder's still does. */
function noHardLinks() {
  const link = fsp.link.bind(fsp);
  vi.spyOn(fsp, "link").mockImplementation(async (from, to) => (inLocks(to) ? link(from, to) : Promise.reject(Object.assign(new Error("no links"), { code: "EPERM" }))));
}

/**
 * A file written at a new path, the disk half of a presentation renamed
 * (docs/adr/0005-path-changes.md): never a moment with no copy of the song,
 * never two left by a failure caught, and nothing written over a file
 * already at the new name.
 */

let tmp: string;
let library: string;
let songs: string;
let backups: string;
let roots: string[];

const bytes = (s: string) => new TextEncoder().encode(s);
const listed = () => fs.readdirSync(songs).sort();

function song(name: string, content: string): string {
  const file = path.join(songs, name);
  fs.writeFileSync(file, content);
  return file;
}

function renamed(file: string, to: string, updated = "renamed"): Replacement {
  return { path: file, original: new Uint8Array(fs.readFileSync(file)), updated: bytes(updated), to: path.join(songs, to) };
}

const run = async (r: Replacement) => (await replaceWithBackup(roots, await openBackupDir(backups, roots), [r])).outcomes[0];

beforeEach(async () => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-rename-")));
  library = path.join(tmp, "ProPresenter");
  songs = path.join(library, "Libraries", "Default");
  fs.mkdirSync(songs, { recursive: true });
  backups = path.join(tmp, "Backups");
  roots = await openRoots([library]);
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("a file written at a new path", () => {
  it("is made, read back, and only then is the old one removed, its backup under the old name", async () => {
    const file = song("Old.pro", "before");
    const outcome = await run(renamed(file, "New.pro"));
    expect(outcome).toEqual({ path: file, written: true, renamedTo: path.join(songs, "New.pro"), backup: expect.any(String) });
    expect(listed()).toEqual(["New.pro"]);
    expect(fs.readFileSync(path.join(songs, "New.pro"), "utf8")).toBe("renamed");
    expect(path.basename(outcome.backup!)).toBe("Old.pro");
    expect(fs.readFileSync(outcome.backup!, "utf8")).toBe("before");
  });

  // POSIX modes and folder flushes: Windows has neither, so it skips these as write.test.ts does.
  it.skipIf(process.platform === "win32")("keeps the old file's mode", async () => {
    const file = song("Old.pro", "before");
    fs.chmodSync(file, 0o664);
    await run(renamed(file, "New.pro"));
    expect(fs.statSync(path.join(songs, "New.pro")).mode & 0o777).toBe(0o664);
  });

  it("writes nothing where the name is taken, however it is cased", async () => {
    const file = song("Old.pro", "before");
    song("new.pro", "somebody else's song");
    expect(await run(renamed(file, "New.pro"))).toMatchObject({ written: false, reason: "nameTaken", detail: "new.pro" });
    expect(listed()).toEqual(["Old.pro", "new.pro"]);
    expect(fs.readFileSync(path.join(songs, "new.pro"), "utf8")).toBe("somebody else's song");
  });

  it("writes nothing where a file appears at the new path as it is made, and leaves nothing staged", async () => {
    const file = song("Old.pro", "before");
    const link = fsp.link.bind(fsp);
    vi.spyOn(fsp, "link").mockImplementation(async (from, to) => {
      if (inLocks(to)) return link(from, to);
      fs.writeFileSync(String(to), "saved just now");
      return link(from, to);
    });
    expect(await run(renamed(file, "New.pro"))).toMatchObject({ written: false, reason: "nameTaken" });
    expect(fs.readFileSync(file, "utf8")).toBe("before");
    expect(fs.readFileSync(path.join(songs, "New.pro"), "utf8")).toBe("saved just now");
    expect(listed()).toEqual(["New.pro", "Old.pro"]);
  });

  it("is made in place on a disk with no hard links, and taken away again if it cannot be written whole", async () => {
    const file = song("Old.pro", "before");
    noHardLinks();
    expect(await run(renamed(file, "New.pro"))).toMatchObject({ written: true });
    expect(listed()).toEqual(["New.pro"]);

    const other = song("Other.pro", "other");
    const open = fsp.open.bind(fsp);
    vi.spyOn(fsp, "open").mockImplementation(async (p, ...rest) => {
      const handle = await open(p, ...rest);
      if (String(p).endsWith("Newer.pro")) handle.writeFile = async () => Promise.reject(Object.assign(new Error("full"), { code: "ENOSPC" }));
      return handle;
    });
    expect(await run(renamed(other, "Newer.pro"))).toMatchObject({ written: false, reason: "writeFailed", detail: "ENOSPC" });
    expect(listed()).toEqual(["New.pro", "Other.pro"]);
  });

  it("takes the new file away again when the old one was saved over while it was made", async () => {
    const file = song("Old.pro", "before");
    const link = fsp.link.bind(fsp);
    vi.spyOn(fsp, "link").mockImplementation(async (from, to) => {
      if (inLocks(to)) return link(from, to);
      fs.writeFileSync(file, "ProPresenter saved this meanwhile");
      return link(from, to);
    });
    expect(await run(renamed(file, "New.pro"))).toMatchObject({ written: false, reason: "stale" });
    expect(listed()).toEqual(["Old.pro"]);
    expect(fs.readFileSync(file, "utf8")).toBe("ProPresenter saved this meanwhile");
  });

  it("takes the new file away again when the old one will not go, so two copies are never left", async () => {
    const file = song("Old.pro", "before");
    const unlink = fsp.unlink.bind(fsp);
    vi.spyOn(fsp, "unlink").mockImplementation(async (p) => {
      if (String(p) === file) throw Object.assign(new Error("busy"), { code: "EBUSY" });
      return unlink(p);
    });
    expect(await run(renamed(file, "New.pro"))).toMatchObject({ written: false, reason: "notRemoved", detail: "EBUSY" });
    expect(listed()).toEqual(["Old.pro"]);
    expect(fs.readFileSync(file, "utf8")).toBe("before");
  });

  it("says so when even the new file will not go, naming it", async () => {
    const file = song("Old.pro", "before");
    vi.spyOn(fsp, "unlink").mockRejectedValue(Object.assign(new Error("busy"), { code: "EBUSY" }));
    const outcome = await run(renamed(file, "New.pro"));
    expect(outcome).toMatchObject({ written: false, reason: "notRemoved" });
    expect(outcome.detail).toContain("New.pro is left beside it and could not be taken away (EBUSY): delete it");
  });

  it("stages a name as long as a disk takes under a short name of its own", async () => {
    const file = song("Old.pro", "before");
    const long = `${"x".repeat(251)}.pro`;
    expect(await run(renamed(file, long))).toMatchObject({ written: true });
    expect(listed()).toEqual([long]);
  });

  it("names a staged file it could not take away, and takes the new one away too", async () => {
    const file = song("Old.pro", "before");
    const rm = fsp.rm.bind(fsp);
    vi.spyOn(fsp, "rm").mockImplementation(async (p, options) => {
      if (path.basename(String(p)).endsWith(".garage-tmp")) throw Object.assign(new Error("denied"), { code: "EACCES" });
      return rm(p, options);
    });
    const outcome = await run(renamed(file, "New.pro"));
    expect(outcome).toMatchObject({ written: false, reason: "writeFailed" });
    expect(outcome.detail).toMatch(/^EACCES; \.[0-9a-f]{12}\.garage-tmp left beside it and could not be taken away: delete it$/);
    expect(listed().filter((name) => !name.startsWith("."))).toEqual(["Old.pro"]);
    expect(fs.readFileSync(file, "utf8")).toBe("before");
  });

  it("names a half-written file it could not take away, on a disk with no hard links", async () => {
    const file = song("Old.pro", "before");
    noHardLinks();
    const open = fsp.open.bind(fsp);
    vi.spyOn(fsp, "open").mockImplementation(async (p, ...rest) => {
      const handle = await open(p, ...rest);
      if (String(p).endsWith("New.pro")) handle.writeFile = async () => Promise.reject(Object.assign(new Error("full"), { code: "ENOSPC" }));
      return handle;
    });
    const unlink = fsp.unlink.bind(fsp);
    vi.spyOn(fsp, "unlink").mockImplementation(async (p) => {
      if (String(p).endsWith("New.pro")) throw Object.assign(new Error("denied"), { code: "EACCES" });
      return unlink(p);
    });
    expect(await run(renamed(file, "New.pro"))).toMatchObject({
      written: false,
      reason: "writeFailed",
      detail: "ENOSPC; New.pro left beside it and could not be taken away: delete it",
    });
    expect(fs.readFileSync(file, "utf8")).toBe("before");
  });

  it("takes neither name of a linked new file away when it was written to in place, and says to compare it with the backup", async () => {
    const file = song("Old.pro", "before");
    const to = path.join(songs, "New.pro");
    const rm = fsp.rm.bind(fsp);
    vi.spyOn(fsp, "rm").mockImplementation(async (p, options) => {
      if (path.basename(String(p)).endsWith(".garage-tmp")) {
        // Somebody's edit, in place: the staged name is the same file, so it holds it too.
        fs.writeFileSync(to, "edited meanwhile");
        throw Object.assign(new Error("denied"), { code: "EACCES" });
      }
      return rm(p, options);
    });
    const outcome = await run(renamed(file, "New.pro"));
    expect(outcome).toMatchObject({ written: false, reason: "writeFailed" });
    expect(outcome.detail).toMatch(
      /^EACCES; New\.pro and \.[0-9a-f]{12}\.garage-tmp are one file, left beside it and changed since this rename wrote it, so it may hold somebody's changes: compare it with the backup before deleting any of them$/
    );
    expect(outcome.detail).not.toContain("delete it");
    expect(fs.readFileSync(to, "utf8")).toBe("edited meanwhile");
    expect(listed().filter((name) => name.endsWith(".garage-tmp"))).toHaveLength(1);
    expect(fs.readFileSync(file, "utf8")).toBe("before");
  });

  it("takes away a half-written new file holding the start of what it wrote, on a disk with no hard links", async () => {
    const file = song("Old.pro", "before");
    const to = path.join(songs, "New.pro");
    noHardLinks();
    const open = fsp.open.bind(fsp);
    vi.spyOn(fsp, "open").mockImplementation(async (p, ...rest) => {
      const handle = await open(p, ...rest);
      if (String(p) === to) {
        handle.writeFile = async () => {
          await handle.write(bytes("ren"));
          throw Object.assign(new Error("full"), { code: "ENOSPC" });
        };
      }
      return handle;
    });
    expect(await run(renamed(file, "New.pro"))).toMatchObject({ written: false, reason: "writeFailed", detail: "ENOSPC" });
    expect(listed()).toEqual(["Old.pro"]);
  });

  it("leaves a half-written new file holding anything but the start of what it wrote, on a disk with no hard links", async () => {
    const file = song("Old.pro", "before");
    const to = path.join(songs, "New.pro");
    noHardLinks();
    const open = fsp.open.bind(fsp);
    vi.spyOn(fsp, "open").mockImplementation(async (p, ...rest) => {
      const handle = await open(p, ...rest);
      if (String(p) === to) {
        handle.writeFile = async () => {
          // Written to in place by somebody as the write fails: the same file, other bytes.
          fs.writeFileSync(to, "somebody's song");
          throw Object.assign(new Error("full"), { code: "ENOSPC" });
        };
      }
      return handle;
    });
    const outcome = await run(renamed(file, "New.pro"));
    expect(outcome).toMatchObject({
      written: false,
      reason: "writeFailed",
      detail:
        "ENOSPC; New.pro is left beside it and has changed since this rename wrote it, so it may hold somebody's changes: compare it with the backup before deleting either file",
    });
    expect(fs.readFileSync(to, "utf8")).toBe("somebody's song");
    expect(fs.readFileSync(file, "utf8")).toBe("before");
  });

  it.skipIf(process.platform === "win32")("keeps the old file when the new one's folder cannot be flushed", async () => {
    const file = song("Old.pro", "before");
    const open = fsp.open.bind(fsp);
    vi.spyOn(fsp, "open").mockImplementation(async (p, ...rest) => {
      const handle = await open(p, ...rest);
      if (String(p) === songs) handle.sync = async () => Promise.reject(Object.assign(new Error("io"), { code: "EIO" }));
      return handle;
    });
    expect(await run(renamed(file, "New.pro"))).toMatchObject({ written: false, reason: "writeFailed", detail: "EIO" });
    expect(listed()).toEqual(["Old.pro"]);
  });

  it.skipIf(process.platform === "win32")("goes ahead where the disk cannot flush a folder at all", async () => {
    const file = song("Old.pro", "before");
    const open = fsp.open.bind(fsp);
    vi.spyOn(fsp, "open").mockImplementation(async (p, ...rest) => {
      const handle = await open(p, ...rest);
      if (String(p) === songs) handle.sync = async () => Promise.reject(Object.assign(new Error("not here"), { code: "EINVAL" }));
      return handle;
    });
    expect(await run(renamed(file, "New.pro"))).toMatchObject({ written: true, reason: "notFlushed" });
    expect(listed()).toEqual(["New.pro"]);
  });

  it.skipIf(process.platform === "win32")("says so where the old file's removal could not be flushed, written all the same", async () => {
    const file = song("Old.pro", "before");
    const open = fsp.open.bind(fsp);
    let flushes = 0;
    vi.spyOn(fsp, "open").mockImplementation(async (p, ...rest) => {
      const handle = await open(p, ...rest);
      if (String(p) === songs && ++flushes === 2) handle.sync = async () => Promise.reject(Object.assign(new Error("io"), { code: "EIO" }));
      return handle;
    });
    expect(await run(renamed(file, "New.pro"))).toMatchObject({ written: true, reason: "notFlushed" });
    expect(flushes).toBe(2);
    expect(listed()).toEqual(["New.pro"]);
  });

  /**
   * Put another file at `to`, made under its own name while the one there still exists and renamed over it, so it is
   * another file by disk and inode whatever the allocator does with a freed inode.
   */
  const replaceAt = (to: string, content: string) => {
    const before = fs.statSync(to, { bigint: true });
    const other = path.join(songs, ".other");
    fs.writeFileSync(other, content);
    fs.renameSync(other, to);
    const after = fs.statSync(to, { bigint: true });
    expect([after.dev, after.ino]).not.toEqual([before.dev, before.ino]);
  };

  it("leaves a file put at the new path by somebody else, never taking it for its own", async () => {
    const file = song("Old.pro", "before");
    const kept = song("Kept.pro", "kept");
    const to = path.join(songs, "New.pro");
    const lstat = fsp.lstat.bind(fsp);
    vi.spyOn(fsp, "lstat").mockImplementation(async (p, ...rest) => {
      if (String(p) === to && fs.existsSync(to) && fs.readFileSync(to, "utf8") === "renamed") replaceAt(to, "somebody else's song");
      return lstat(p, ...(rest as [])) as never;
    });
    const outcome = await run({ ...renamed(file, "New.pro"), keep: { path: kept, sha256: sha256(bytes("other")) } });
    expect(outcome).toMatchObject({ written: false, reason: "keptChanged" });
    expect(outcome.detail).toBe("Kept.pro has changed; New.pro is no longer the file this rename made, so it is left as it is");
    expect(fs.readFileSync(to, "utf8")).toBe("somebody else's song");
    expect(fs.readFileSync(file, "utf8")).toBe("before");
  });

  it("keeps the old file when the new one is replaced after it was read back", async () => {
    const file = song("Old.pro", "before");
    const to = path.join(songs, "New.pro");
    const lstat = fsp.lstat.bind(fsp);
    vi.spyOn(fsp, "lstat").mockImplementation(async (p, ...rest) => {
      if (String(p) === to && fs.existsSync(to) && fs.readFileSync(to, "utf8") === "renamed") replaceAt(to, "somebody else's song");
      return lstat(p, ...(rest as [])) as never;
    });
    expect(await run(renamed(file, "New.pro"))).toMatchObject({
      written: false,
      reason: "writeFailed",
      detail: "New.pro is no longer the file this rename made, so it is left as it is",
    });
    expect(fs.readFileSync(to, "utf8")).toBe("somebody else's song");
    expect(fs.readFileSync(file, "utf8")).toBe("before");
  });

  it("keeps the old file, and leaves the new one, when the new one is changed in place after it was read back", async () => {
    const file = song("Old.pro", "before");
    const to = path.join(songs, "New.pro");
    const lstat = fsp.lstat.bind(fsp);
    vi.spyOn(fsp, "lstat").mockImplementation(async (p, ...rest) => {
      if (String(p) === to && fs.existsSync(to) && fs.readFileSync(to, "utf8") === "renamed") {
        const ino = fs.statSync(to).ino;
        fs.writeFileSync(to, "edited meanwhile");
        expect(fs.statSync(to).ino).toBe(ino);
      }
      return lstat(p, ...(rest as [])) as never;
    });
    expect(await run(renamed(file, "New.pro"))).toMatchObject({
      written: false,
      reason: "writeFailed",
      detail: "New.pro has changed since this rename wrote it, so it is left as it is beside it",
    });
    expect(fs.readFileSync(to, "utf8")).toBe("edited meanwhile");
    expect(fs.readFileSync(file, "utf8")).toBe("before");
  });

  it("never takes away a new file written to in place, whatever refuses the rename", async () => {
    const file = song("Old.pro", "before");
    const kept = song("Kept.pro", "kept");
    const to = path.join(songs, "New.pro");
    const lstat = fsp.lstat.bind(fsp);
    // Edited in place just as the refused rename looks to take it away again: the same inode, other bytes.
    vi.spyOn(fsp, "lstat").mockImplementation(async (p, ...rest) => {
      if (String(p) === to && fs.existsSync(to) && fs.readFileSync(to, "utf8") === "renamed") fs.writeFileSync(to, "edited meanwhile");
      return lstat(p, ...(rest as [])) as never;
    });
    expect(await run({ ...renamed(file, "New.pro"), keep: { path: kept, sha256: sha256(bytes("other")) } })).toMatchObject({
      written: false,
      reason: "keptChanged",
      detail: "Kept.pro has changed; New.pro has changed since this rename wrote it, so it is left as it is beside it",
    });
    expect(fs.readFileSync(to, "utf8")).toBe("edited meanwhile");
    expect(fs.readFileSync(file, "utf8")).toBe("before");
  });

  it("never says to delete a new file it could not check, and names it to compare with the backup instead", async () => {
    const file = song("Old.pro", "before");
    const kept = song("Kept.pro", "kept");
    const to = path.join(songs, "New.pro");
    const lstat = fsp.lstat.bind(fsp);
    const readFile = fsp.readFile.bind(fsp);
    // Its identity read as the refused rename looks to take it away again, but not what it holds: it may be somebody's now.
    let looked = false;
    vi.spyOn(fsp, "lstat").mockImplementation(async (p, ...rest) => {
      if (String(p) === to && fs.existsSync(to)) looked = true;
      return lstat(p, ...(rest as [])) as never;
    });
    vi.spyOn(fsp, "readFile").mockImplementation(async (p, ...rest) => {
      if (looked && String(p) === to) throw Object.assign(new Error("denied"), { code: "EACCES" });
      return readFile(p, ...(rest as [])) as never;
    });
    const outcome = await run({ ...renamed(file, "New.pro"), keep: { path: kept, sha256: sha256(bytes("other")) } });
    expect(outcome).toMatchObject({
      written: false,
      reason: "keptChanged",
      detail:
        "Kept.pro has changed; New.pro is left beside it and could not be checked (EACCES), so it may hold somebody's changes: compare it with the backup before deleting either file",
    });
    expect(outcome.detail).not.toContain("delete it");
    expect(fs.readFileSync(to, "utf8")).toBe("renamed");
    expect(fs.readFileSync(file, "utf8")).toBe("before");
  });

  it("leaves a file put at the new path by somebody else on a disk with no hard links, when its own write fails", async () => {
    const file = song("Old.pro", "before");
    const to = path.join(songs, "New.pro");
    noHardLinks();
    const open = fsp.open.bind(fsp);
    vi.spyOn(fsp, "open").mockImplementation(async (p, ...rest) => {
      const handle = await open(p, ...rest);
      if (String(p) === to) {
        handle.writeFile = async () => {
          replaceAt(to, "somebody else's song");
          throw Object.assign(new Error("full"), { code: "ENOSPC" });
        };
      }
      return handle;
    });
    expect(await run(renamed(file, "New.pro"))).toMatchObject({
      written: false,
      reason: "writeFailed",
      detail: "ENOSPC; New.pro is no longer the file this rename made, so it is left as it is",
    });
    expect(fs.readFileSync(to, "utf8")).toBe("somebody else's song");
    expect(fs.readFileSync(file, "utf8")).toBe("before");
  });

  it("takes the new file away again when the copy kept of its set is gone or changed, at the last moment", async () => {
    const file = song("Old.pro", "before");
    const kept = song("Kept.pro", "kept");
    const keep = { path: kept, sha256: sha256(bytes("kept")) };
    expect(await run({ ...renamed(file, "New.pro"), keep: { ...keep, sha256: sha256(bytes("other")) } })).toMatchObject({
      written: false,
      reason: "keptChanged",
      detail: "Kept.pro has changed",
    });
    expect(listed()).toEqual(["Kept.pro", "Old.pro"]);
    fs.renameSync(kept, path.join(songs, "zz Kept.pro"));
    expect(await run({ ...renamed(file, "New.pro"), keep })).toMatchObject({ reason: "keptChanged", detail: "Kept.pro is no longer there, or cannot be read" });
    expect(listed()).toEqual(["Old.pro", "zz Kept.pro"]);
    fs.renameSync(path.join(songs, "zz Kept.pro"), kept);
    expect(await run({ ...renamed(file, "New.pro"), keep })).toMatchObject({ written: true });
    expect(listed()).toEqual(["Kept.pro", "New.pro"]);
  });

  it.skipIf(process.platform === "win32")("writes nothing where the file's own folder becomes a link after the file was last checked", async () => {
    const file = song("Old.pro", "before");
    const real = path.join(library, "Libraries", "Elsewhere");
    const realpath = fsp.realpath.bind(fsp);
    // The folder looked at on its own only once the file in it passed its last check, just before the new name is made.
    vi.spyOn(fsp, "realpath").mockImplementation(async (p, ...rest) => {
      if (p === songs && !fs.existsSync(real)) {
        fs.renameSync(songs, real);
        fs.symlinkSync(real, songs);
      }
      return realpath(p, ...rest);
    });
    expect(await run(renamed(file, "New.pro"))).toMatchObject({ written: false, reason: "moved" });
    expect(fs.readdirSync(real)).toEqual(["Old.pro"]);
    expect(fs.readFileSync(path.join(real, "Old.pro"), "utf8")).toBe("before");
  });

  it("refuses a new path outside the roots", async () => {
    const file = song("Old.pro", "before");
    const outside = { ...renamed(file, "New.pro"), to: path.join(tmp, "New.pro") };
    expect(await run(outside)).toMatchObject({ written: false, reason: "moved" });
    expect(listed()).toEqual(["Old.pro"]);
  });
});

describe("a path after a rename", () => {
  it("is the same folder with the new name and the old extension, for a rename alone", () => {
    const edit = { kind: "renamePresentation", before: "Old", after: "New" } as const;
    expect(pathAfter(path.join(songs, "Old.pro"), [edit])).toBe(path.join(songs, "New.pro"));
    expect(pathAfter(path.join(songs, "Old.pro"), [])).toBeUndefined();
  });

  it("is the library folder beside its own under the same name, for a move, its library however cased, and never one planned from another library", () => {
    const edit = { kind: "movePresentation", name: "Old", before: "default", after: "Archive" } as const;
    expect(pathAfter(path.join(songs, "Old.pro"), [edit])).toBe(path.join(library, "Libraries", "Archive", "Old.pro"));
    const elsewhere = path.join(library, "Libraries", "Chants", "Old.pro");
    expect(() => pathAfter(elsewhere, [edit])).toThrow(`${elsewhere} is not in the library default it was planned to move from`);
  });

  it("is taken by a name however cased or composed, and by nothing in a folder that holds none", async () => {
    song("Café.pro".normalize("NFD"), "x");
    expect(await nameTakenBy(path.join(songs, "CAFÉ.pro".normalize("NFC")))).toBe(path.join(songs, "Café.pro".normalize("NFD")));
    expect(await nameTakenBy(path.join(songs, "Tea.pro"))).toBeUndefined();
    await expect(nameTakenBy(path.join(songs, "Missing", "Tea.pro"))).rejects.toThrow(/ENOENT/);
  });
});

describe("whether a song's playlists can be read from a root", () => {
  const show = path.join(path.sep, "show", "ProPresenter");
  const song = path.join(show, "Libraries", "Default", "Song.pro");
  const folders = async (root: string, file: string, seen?: Map<string, Promise<boolean>>) => (await showsToRead(root, file, seen)).map(({ folder }) => folder);

  it("reads them from every folder from the song up to the root, each by the song's path from it, and from the root's ProPresenter folder", async () => {
    const libraries = path.join(show, "Libraries");
    expect(await showsToRead(show, song)).toEqual([
      { folder: path.join(libraries, "Default"), relative: "Song.pro" },
      { folder: libraries, relative: path.join("Default", "Song.pro") },
      { folder: show, relative: path.join("Libraries", "Default", "Song.pro") },
      // Not holding the song, so looked up by its path from the root.
      { folder: path.join(show, "ProPresenter"), relative: path.join("Libraries", "Default", "Song.pro") },
    ]);
    // The root's ProPresenter folder is the song's own here, read once.
    expect(await folders(path.dirname(show), song)).toEqual([path.join(libraries, "Default"), libraries, show, path.dirname(show)]);
    const loose = path.join(path.sep, "loose");
    expect(await folders(loose, path.join(loose, "Songs", "Song.pro"))).toEqual([path.join(loose, "Songs"), loose, path.join(loose, "ProPresenter")]);
  });

  it("reads only the folders inside a root inside a Libraries folder no folder above marks as ProPresenter's, since none above holds playlists", async () => {
    const root = path.join(show, "Libraries", "Default");
    expect(await folders(root, song)).toEqual([root, path.join(root, "ProPresenter")]);
  });

  it("finds the show from the workspace, not from a folder named Libraries inside a library", async () => {
    const real = path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-show-"))), "ProPresenter");
    try {
      fs.mkdirSync(path.join(real, "Playlists"), { recursive: true });
      const nested = path.join(real, "Libraries", "Default", "Libraries", "Advent", "Song.pro");
      fs.mkdirSync(path.dirname(nested), { recursive: true });
      fs.writeFileSync(nested, "");
      const libraries = path.join(real, "Libraries");
      expect(await folders(real, nested)).toEqual([
        path.dirname(nested),
        path.join(libraries, "Default", "Libraries"),
        path.join(libraries, "Default"),
        libraries,
        real,
        path.join(real, "ProPresenter"),
      ]);
      // Read from the library, whose own playlists there are none of: never taken as unplayed.
      await expect(showsToRead(path.join(real, "Libraries", "Default"), nested)).rejects.toThrow(/give the ProPresenter folder itself/);
    } finally {
      fs.rmSync(path.dirname(real), { recursive: true, force: true });
    }
  });
  it("refuses a song whose library holds a folder that looks like a ProPresenter folder, hiding the real one above the root", async () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-hidden-")));
    try {
      const show = path.join(dir, "S");
      const library = path.join(show, "Libraries", "L");
      writeLibrary(library, { "Libraries/Song.pro": { name: "Song", groups: [{ name: "Verse 1", slides: [["Amazing grace"]] }] } });
      // An ordinary folder a person made in the library, named as ProPresenter names one of its own.
      fs.mkdirSync(path.join(library, "Themes"));
      writePlaylists(show, { Sunday: [{ path: "Libraries/L/Libraries/Song.pro", recordedAt: show, absoluteOnly: true }] });
      const [root] = await openRoots([library]);
      // Placed in library L of the outermost ProPresenter folder, S, which is not the root.
      await expect(showsToRead(root, path.join(root, "Libraries", "Song.pro"))).rejects.toThrow(
        "Libraries/Song.pro is in a ProPresenter folder, holding its playlists, that is not the folder given (or a folder inside it), so its playlists cannot be read; give the ProPresenter folder itself".replace("/", path.sep)
      );
      await expect(planFiles([root], [], [{ path: "Libraries/Song.pro", kind: "renamePresentation", name: "Grace" } as RequestedChange])).rejects.toThrow(/the playlists could not be read/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads the outermost ProPresenter folder's playlists, and those of a folder its library holds named as one of its own", async () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-outer-")));
    try {
      const show = path.join(dir, "S");
      const library = path.join(show, "Libraries", "L");
      writeLibrary(library, { "Libraries/Song.pro": { name: "Song", groups: [{ name: "Verse 1", slides: [["Amazing grace"]] }] } });
      fs.mkdirSync(path.join(library, "Themes"));
      writePlaylists(show, { Sunday: [] });
      const [root] = await openRoots([show]);
      const song = path.join(root, "Libraries", "L", "Libraries", "Song.pro");
      const inner = path.join(root, "Libraries", "L");
      const read = [path.join(inner, "Libraries"), inner, path.join(root, "Libraries"), root, path.join(root, "ProPresenter")];
      expect(await folders(root, song)).toEqual(read);
      // Only S holds playlists, so only S's are read; every one is locked.
      expect(await playlistLibraries([root], [song])).toEqual(new Map([[song, read.map((folder) => path.join(folder, "Playlists", "Library"))]]));
      await expect(planFiles([root], [], [{ path: "Libraries/L/Libraries/Song.pro", kind: "renamePresentation", name: "Grace" } as RequestedChange])).resolves.toBeDefined();
      writePlaylists(show, { Sunday: [{ path: "Libraries/L/Libraries/Song.pro", recordedAt: show, absoluteOnly: true }] });
      expect(await playedNow([root], [song])).toEqual(new Map([[song, ["Sunday"]]]));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads a show's playlists though it sits inside a folder named Libraries that is no ProPresenter folder", async () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-inside-")));
    try {
      const show = path.join(dir, "Libraries", "R");
      fs.mkdirSync(path.join(show, "Playlists"), { recursive: true });
      const song = path.join(show, "Libraries", "L", "Song.pro");
      fs.mkdirSync(path.dirname(song), { recursive: true });
      fs.writeFileSync(song, "");
      const read = [path.dirname(song), path.join(show, "Libraries"), show, path.join(show, "ProPresenter")];
      expect(await folders(show, song)).toEqual(read);
      expect(await playlistLibraries([show], [song])).toEqual(new Map([[song, read.map((folder) => path.join(folder, "Playlists", "Library"))]]));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads a ProPresenter folder kept inside the outermost one's Libraries folder too, so its playlists are never missed", async () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-both-")));
    try {
      // P is taken for the song's show, its library R; but R is a ProPresenter folder of its own, whose playlists play it.
      const outer = path.join(dir, "P");
      const inner = path.join(outer, "Libraries", "R");
      fs.mkdirSync(path.join(outer, "Themes"), { recursive: true });
      writeLibrary(inner, { "Libraries/L/Song.pro": { name: "Song", groups: [{ name: "Verse 1", slides: [["Amazing grace"]] }] } });
      writePlaylists(inner, { Sunday: [{ path: "Libraries/L/Song.pro", recordedAt: inner, absoluteOnly: true }] });
      const [root] = await openRoots([outer]);
      const song = path.join(root, "Libraries", "R", "Libraries", "L", "Song.pro");
      const r = path.join(root, "Libraries", "R");
      const read = [path.dirname(song), path.join(r, "Libraries"), r, path.join(root, "Libraries"), root, path.join(root, "ProPresenter")];
      expect(await playlistLibraries([root], [song])).toEqual(new Map([[song, read.map((folder) => path.join(folder, "Playlists", "Library"))]]));
      expect(await playedNow([root], [song])).toEqual(new Map([[song, ["Sunday"]]]));
      await expect(planFiles([root], [], [{ path: "Libraries/R/Libraries/L/Song.pro", kind: "renamePresentation", name: "Grace" } as RequestedChange])).rejects.toThrow(
        /a playlist plays it \(“Sunday”\)/
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("playlists above the folder given", () => {
  it("refuse a rename though no Libraries folder leads from theirs to the song, since they are never read", async () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-above-")));
    try {
      writeLibrary(dir, { "X/Song.pro": { name: "Song", groups: [{ name: "Verse 1", slides: [["Amazing grace"]] }] } });
      writePlaylists(dir, { Sunday: [{ path: "X/Song.pro", recordedAt: dir, absoluteOnly: true }] });
      const [root] = await openRoots([path.join(dir, "X")]);
      const file = path.join(root, "Song.pro");
      await expect(showsToRead(root, file)).rejects.toThrow(/Song\.pro is in a ProPresenter folder, holding its playlists, that is not the folder given/);
      expect(await playlistLibraries([root], [file])).toEqual(new Map([[file, []]]));
      await expect(planFiles([root], [], [{ path: "Song.pro", kind: "renamePresentation", name: "Grace" } as RequestedChange])).rejects.toThrow(/the playlists could not be read/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  // No permission is refused to root, and Windows has no mode to take looking in away.
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("refuse a rename where a folder above cannot be looked into for them, rather than taking it as holding none", async () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-above-")));
    const playlists = path.join(dir, "Playlists");
    try {
      writeLibrary(dir, { "X/Song.pro": { name: "Song", groups: [{ name: "Verse 1", slides: [["Amazing grace"]] }] } });
      fs.mkdirSync(playlists);
      fs.chmodSync(playlists, 0o000);
      const [root] = await openRoots([path.join(dir, "X")]);
      await expect(showsToRead(root, path.join(root, "Song.pro"))).rejects.toThrow(/holds playlists that play it could not be looked at \(EACCES\)/);
    } finally {
      fs.chmodSync(playlists, 0o755);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("songs checked together", () => {
  const SONG = { name: "Song", groups: [{ name: "Verse 1", slides: [["Amazing grace"]] }] };
  const elsewhere = (relative: string) => ({ path: relative, recordedAt: path.join(path.sep, "elsewhere", "Renamed"), absoluteOnly: true });

  it("count an entry for each song it could name, not only the one whose path it ends with the longest", async () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-batch-")));
    try {
      writeLibrary(dir, { "Show/Libraries/L/Song.pro": SONG, "ProPresenter/Libraries/L/Song.pro": SONG });
      // Recorded where the ProPresenter folder was named Show: it may be this one's own song as well.
      writePlaylists(path.join(dir, "ProPresenter"), { Sunday: [elsewhere("Show/Libraries/L/Song.pro")] });
      const [root] = await openRoots([dir]);
      const [show, own] = ["Show", "ProPresenter"].map((folder) => path.join(root, folder, "Libraries", "L", "Song.pro"));
      expect(await playedNow([root], [show, own])).toEqual(new Map([[show, ["Sunday"]], [own, ["Sunday"]]]));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("count an entry naming two songs however cased for both, not for neither", async () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-batch-")));
    try {
      writeLibrary(dir, { "Libraries/L/Song.pro": SONG, "ProPresenter/Libraries/L/Song.pro": SONG });
      writePlaylists(path.join(dir, "ProPresenter"), { Sunday: [elsewhere("libraries/l/song.pro")] });
      const [root] = await openRoots([dir]);
      const [loose, own] = [root, path.join(root, "ProPresenter")].map((folder) => path.join(folder, "Libraries", "L", "Song.pro"));
      expect(await playedNow([root], [loose, own])).toEqual(new Map([[loose, ["Sunday"]], [own, ["Sunday"]]]));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the ProPresenter folders a rename's playlists are locked and checked in", () => {
  it("stay the ones locked, though a ProPresenter folder above the root goes in between", async () => {
    const real = path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-show-lock-"))), "ProPresenter");
    try {
      const root = path.join(real, "Libraries", "Songs");
      const nested = path.join(root, "Libraries", "Advent", "Song.pro");
      fs.mkdirSync(path.dirname(nested), { recursive: true });
      fs.writeFileSync(nested, "");
      fs.mkdirSync(path.join(root, "Playlists"));
      // At lock time the folder above the root holds Playlists too: its playlists are never read, so nothing is locked.
      fs.mkdirSync(path.join(real, "Playlists"));
      const seen = new Map<string, Promise<boolean>>();
      expect(await playlistLibraries([root], [nested], seen)).toEqual(new Map([[nested, []]]));
      fs.rmdirSync(path.join(real, "Playlists"));
      // Read afresh, only the root's playlists would be read, unlocked; with the lock's answer it is still refused.
      expect(await playedNow([root], [nested])).toEqual(new Map());
      await expect(playedNow([root], [nested], seen)).rejects.toThrow(/give the ProPresenter folder itself/);
    } finally {
      fs.rmSync(path.dirname(real), { recursive: true, force: true });
    }
  });
});

describe("a song straight inside a Libraries folder, in no library of its own", () => {
  // Read as any song is: from every folder up to its root, and from its root's ProPresenter folder.
  it.each([
    { song: "Libraries/Song.pro", recordedIn: "", playlistsIn: "ProPresenter", other: "ProPresenter folder", read: ["Libraries", "", "ProPresenter"] },
    { song: "ProPresenter/Libraries/Song.pro", recordedIn: "ProPresenter", playlistsIn: "", other: "own folder", read: ["ProPresenter/Libraries", "ProPresenter", ""] },
  ])("$song is played by a playlist in its root's $other too, and never renamed", async ({ song, recordedIn, playlistsIn, read }) => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-loose-")));
    try {
      writeLibrary(dir, { [song]: { name: "Song", groups: [{ name: "Verse 1", slides: [["Amazing grace"]] }] } });
      // Named by its absolute path alone, as an entry for a song outside its own show keeps it.
      writePlaylists(path.join(dir, playlistsIn), { Sunday: [{ path: path.relative(recordedIn, song), recordedAt: path.join(dir, recordedIn), absoluteOnly: true }] });
      const [root] = await openRoots([dir]);
      const file = path.join(root, song);
      const folders = read.map((folder) => path.join(root, folder));
      expect((await showsToRead(root, file)).map(({ folder }) => folder)).toEqual(folders);
      expect(await playlistLibraries([root], [file])).toEqual(new Map([[file, folders.map((folder) => path.join(folder, "Playlists", "Library"))]]));
      expect(await playedNow([root], [file])).toEqual(new Map([[file, ["Sunday"]]]));
      await expect(planFiles([root], [], [{ path: song, kind: "renamePresentation", name: "Grace" } as RequestedChange])).rejects.toThrow(/a playlist plays it \(“Sunday”\)/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  it("is read from the folder holding its Libraries as well as from the root's, where that folder is no ProPresenter folder", async () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-loose-")));
    try {
      writeLibrary(dir, { "sub/Libraries/Song.pro": { name: "Song", groups: [{ name: "Verse 1", slides: [["Amazing grace"]] }] } });
      writePlaylists(dir, { Sunday: [{ path: "sub/Libraries/Song.pro", recordedAt: dir, absoluteOnly: true }] });
      const [root] = await openRoots([dir]);
      const file = path.join(root, "sub", "Libraries", "Song.pro");
      expect((await showsToRead(root, file)).map(({ folder }) => folder)).toEqual([path.dirname(file), path.join(root, "sub"), root, path.join(root, "ProPresenter")]);
      expect(await playedNow([root], [file])).toEqual(new Map([[file, ["Sunday"]]]));
      await expect(planFiles([root], [], [{ path: "sub/Libraries/Song.pro", kind: "renamePresentation", name: "Grace" } as RequestedChange])).rejects.toThrow(/a playlist plays it \(“Sunday”\)/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  it("is looked up in its root's ProPresenter folder by its path from that folder too, where that folder is its own", async () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-loose-")));
    try {
      // The root, a folder named Libraries that is no ProPresenter folder, holds the real one, ProPresenter.
      const top = path.join(dir, "Libraries");
      const show = path.join(top, "ProPresenter");
      writeLibrary(show, { "Libraries/Song.pro": { name: "Song", groups: [{ name: "Verse 1", slides: [["Amazing grace"]] }] } });
      // Recorded on another computer, so only its path from its own ProPresenter folder names it.
      writePlaylists(show, { Sunday: [{ path: "Libraries/Song.pro", recordedAt: path.join(path.sep, "Volumes", "Show"), absoluteOnly: true }] });
      const [root] = await openRoots([top]);
      const file = path.join(root, "ProPresenter", "Libraries", "Song.pro");
      const own = path.join(root, "ProPresenter");
      expect(await showsToRead(root, file)).toEqual([
        { folder: path.join(own, "Libraries"), relative: "Song.pro" },
        { folder: own, relative: path.join("Libraries", "Song.pro") },
        { folder: root, relative: path.join("ProPresenter", "Libraries", "Song.pro") },
      ]);
      expect(await playlistLibraries([root], [file])).toEqual(
        new Map([[file, [path.join(own, "Libraries"), own, root].map((folder) => path.join(folder, "Playlists", "Library"))]])
      );
      expect(await playedNow([root], [file])).toEqual(new Map([[file, ["Sunday"]]]));
      await expect(planFiles([root], [], [{ path: "ProPresenter/Libraries/Song.pro", kind: "renamePresentation", name: "Grace" } as RequestedChange])).rejects.toThrow(
        /a playlist plays it \(“Sunday”\)/
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  it("is refused where the folder holding its Libraries is a ProPresenter folder above the root, whose playlists are never read", async () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-loose-")));
    try {
      // A workspace named Libraries, given by its own Libraries folder: the playlists beside that are the song's.
      const show = path.join(dir, "Libraries");
      writeLibrary(show, { "Libraries/Song.pro": { name: "Song", groups: [{ name: "Verse 1", slides: [["Amazing grace"]] }] } });
      writePlaylists(show, { Sunday: [{ path: "Libraries/Song.pro", recordedAt: show, absoluteOnly: true }] });
      const [root] = await openRoots([path.join(show, "Libraries")]);
      await expect(showsToRead(root, path.join(root, "Song.pro"))).rejects.toThrow(/Song\.pro is in a ProPresenter folder, holding its playlists, that is not the folder given.*give the ProPresenter folder itself/);
      await expect(planFiles([root], [], [{ path: "Song.pro", kind: "renamePresentation", name: "Grace" } as RequestedChange])).rejects.toThrow(/the playlists could not be read/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the playlists file of one ProPresenter folder, for a rename", () => {
  const playlistsIn = (folder: string) => {
    fs.mkdirSync(path.join(folder, "Playlists"), { recursive: true });
    fs.writeFileSync(path.join(folder, "Playlists", "Library"), "x");
    return path.join(folder, "Playlists", "Library");
  };

  it("is the one asked for for a rename, where a root holds a ProPresenter folder of its own too", async () => {
    playlistsIn(tmp);
    const inner = playlistsIn(library);
    expect(await showFileIn(library, "Playlists", "Library")).toBe(inner);
    expect(await showFileIn(songs, "Playlists", "Library")).toBeUndefined();
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "is never taken as absent for a rename where it cannot be looked at",
    async () => {
      const blocked = path.join(tmp, "Playlists");
      fs.mkdirSync(blocked);
      fs.chmodSync(blocked, 0o000);
      try {
        await expect(showFileIn(tmp, "Playlists", "Library")).rejects.toMatchObject({ code: "EACCES" });
      } finally {
        fs.chmodSync(blocked, 0o755);
      }
    }
  );
});
