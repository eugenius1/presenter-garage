import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decodePlaylistsDocument } from "@presenter-garage/core/lib/playlists";
import { rawItems } from "@presenter-garage/core/lib/model";
import { applyPlan, everyChange, newPlan, type Plan } from "../edits";
import { lockFolder, lockKey, lockText } from "../file-lock";
import { thisMachine } from "../machine";

/** This process's machine, as its locks say it: fixed, so a lock held elsewhere reads the same on any computer, one with no machine id included. */
vi.mock("../machine", () => ({ thisMachine: async () => ({ host: "a".repeat(64), boot: "b".repeat(64), name: "studio mac" }) }));
import { sha256 } from "../hash";
import { planFiles, type RequestedChange } from "../planning";
import { planPlaylists } from "../playlist-planning";
import { openRoots } from "../workspace";
import { writeLibrary, writePlaylists, type SongSpec } from "./songs";

/**
 * A rename or move of a song, and a playlist entry for it, applied by two
 * servers at once: each checks before it writes, so without a lock both
 * could pass, and the entry name a path the song has left. The rename holds
 * the playlists' lock from its check until its path has changed, and the
 * playlist write checks its songs again inside that lock. The second
 * process is played by a lock planted with another live pid, or by the
 * workspace changed just before this one takes a lock. Synthetic files only;
 * the locks are this user's real ones, of files in a folder of the test's own.
 */

const running = vi.hoisted(() => ({ now: false }));
vi.mock("../propresenter-running", () => ({ propresenterRunning: async () => running.now, isProPresenter: () => false }));

/** Something to do just before this process takes a file's lock. */
const locking = vi.hoisted(() => ({ before: undefined as ((file: string) => Promise<void> | void) | undefined }));
vi.mock("../file-lock", async (original) => {
  const actual = await original<typeof import("../file-lock")>();
  return {
    ...actual,
    lockFile: async (file: string) => {
      await locking.before?.(file);
      return actual.lockFile(file);
    },
  };
});

/** Windows refuses to make a symlink without a privilege most accounts lack: a file's, as the linked Library is. */
const canSymlink = (() => {
  const probe = fs.mkdtempSync(path.join(os.tmpdir(), "playlist-locks-probe-"));
  try {
    fs.writeFileSync(path.join(probe, "file"), "");
    fs.symlinkSync(path.join(probe, "file"), path.join(probe, "link"));
    return true;
  } catch {
    return false;
  } finally {
    fs.rmSync(probe, { recursive: true, force: true });
  }
})();

const SONG: SongSpec = { name: "Amazing Grace", groups: [{ name: "Verse 1", slides: [["Amazing grace"]] }] };
const AT = "Libraries/Default/Amazing Grace.pro";

let tmp: string;
let dir: string;
let root: string;
let library: string;
let song: string;
let backups: string;

const lockOf = async (file: string) => path.join(lockFolder(), `${sha256(new TextEncoder().encode(await lockKey(file)))}.lock`);
/** The lock of `file` taken by another process that still runs. */
async function heldElsewhere(file: string) {
  fs.mkdirSync(lockFolder(), { recursive: true });
  fs.writeFileSync(await lockOf(file), lockText(process.ppid, "2026-12-19T09:00:00.000Z", await thisMachine()));
}

beforeEach(async () => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "playlist-locks-")));
  dir = path.join(tmp, "ProPresenter");
  writeLibrary(dir, { [AT]: SONG });
  writePlaylists(dir, { Sunday: [], Later: [] });
  [root] = await openRoots([dir]);
  library = path.join(root, "Playlists", "Library");
  song = path.join(root, AT);
  backups = path.join(tmp, "backups");
  fs.mkdirSync(backups);
  running.now = false;
});

afterEach(async () => {
  locking.before = undefined;
  for (const file of [library, song, path.join(root, "Libraries", "Default", "Grace.pro")]) {
    const lock = await lockOf(file);
    fs.rmSync(lock, { force: true });
    fs.rmSync(`${lock}.breaking`, { force: true });
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

const planEntry = async () => newPlan([], undefined, Date.now(), await planPlaylists([root], root, { add: [{ playlist: "Later", song: AT }] }, 1));
/** Another entry for the song, in the other playlist. */
const planPlaylistAdd = async () => newPlan([], undefined, Date.now(), await planPlaylists([root], root, { add: [{ playlist: "Sunday", song: AT }] }, 1));
const planRename = async () => newPlan(await planFiles([root], [], [{ path: AT, kind: "renamePresentation", name: "Grace" } as RequestedChange]));
const apply = (plan: Plan) => applyPlan([root], plan, new Set(everyChange(plan).map(({ n }) => n)), backups);
/** The playlists a rename of the song locks, in the order taken: those of every folder from it up to the root, and of the root's ProPresenter folder. */
const lockedForRename = () =>
  [path.join(root, "Libraries", "Default"), path.join(root, "Libraries"), root, path.join(root, "ProPresenter")].map((folder) => path.join(folder, "Playlists", "Library")).sort();
const later = () => rawItems(decodePlaylistsDocument(fs.readFileSync(library)).root_node.playlists.playlists[1]).map((item: any) => item.name);

describe("a rename and a playlist entry for its song, applied at once", () => {
  it("refuses the entry while the rename holds the playlists, and as stale once the song has left its path, checked inside the lock", async () => {
    const entry = await planEntry();
    const before = fs.readFileSync(library);
    await heldElsewhere(library);
    expect((await apply(entry)).files).toEqual([expect.objectContaining({ name: "Playlists", written: false, reason: "locked" })]);
    fs.rmSync(await lockOf(library));

    // The other server's rename finishes after this run's own check of the song, just before it takes the playlists' lock.
    locking.before = (file) => {
      if (file !== library) return;
      locking.before = undefined;
      fs.renameSync(song, path.join(root, "Libraries", "Default", "Grace.pro"));
    };
    const run = await apply(entry);
    expect(run.files).toEqual([expect.objectContaining({ name: "Playlists", written: false, reason: "stale", detail: expect.stringMatching(/no longer there to read/) })]);
    expect(fs.readFileSync(library)).toEqual(before);
  });

  it("refuses the rename while another holds the playlists, and as in a playlist once the entry is written; holding them through its own path change", async () => {
    const rename = await planRename();
    await heldElsewhere(library);
    const held = await apply(rename);
    expect(held.files).toEqual([expect.objectContaining({ written: false, reason: "locked", detail: expect.stringMatching(/playlists that could play it are locked: another Presenter Garage write holds it/) })]);
    expect(held.backupFolder).toBeUndefined();
    expect(fs.existsSync(song)).toBe(true);
    fs.rmSync(await lockOf(library));

    expect((await apply(await planEntry())).files).toEqual([expect.objectContaining({ name: "Playlists", written: true })]);
    expect(later()).toEqual(["Amazing Grace"]);
    const played = await apply(rename);
    expect(played.files).toEqual([expect.objectContaining({ written: false, reason: "inPlaylist" })]);
    expect(fs.existsSync(song)).toBe(true);
  });

  // No permission is refused to root, and Windows has no mode to take reading away.
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("refuses the rename, backing nothing up, while the playlists' lock cannot even be read", async () => {
    const rename = await planRename();
    await heldElsewhere(library);
    const lock = await lockOf(library);
    fs.chmodSync(lock, 0o000);
    try {
      const run = await apply(rename);
      expect(run.files).toEqual([expect.objectContaining({ written: false, reason: "writeFailed", detail: expect.stringMatching(/playlists that could play it could not be locked: .*EACCES/) })]);
      expect(run.backupFolder).toBeUndefined();
      expect(fs.existsSync(song)).toBe(true);
    } finally {
      fs.chmodSync(lock, 0o600);
    }
  });

  it.skipIf(!canSymlink)("locks a Library reached through a link as the file it leads to, whichever side names it", async () => {
    // Beside `Playlists`, so the file it leads to is in the same ProPresenter folder.
    const store = path.join(root, "Store");
    fs.mkdirSync(store);
    fs.renameSync(library, path.join(store, "Library"));
    fs.symlinkSync(path.join("..", "Store", "Library"), library);
    const { lockFile } = await vi.importActual<typeof import("../file-lock")>("../file-lock");
    const named: string[] = [];
    locking.before = (file) => void named.push(file);

    // The file the playlist write locks, held as it would hold it: the rename's lock of the playlists is the same one.
    const rename = await planRename();
    const entry = await planEntry();
    expect((await apply(entry)).files).toEqual([expect.objectContaining({ name: "Playlists", written: true })]);
    const written = named.splice(0);
    expect(written).toHaveLength(1);
    const writing = await lockFile(written[0]!);
    if (!("release" in writing)) throw new Error(writing.detail);
    try {
      expect((await apply(rename)).files).toEqual([expect.objectContaining({ written: false, reason: "locked" })]);
    } finally {
      await writing.release();
    }
    // Every folder from the song up to the root is read, so locked; the root's by the name the rename knows it by, the link.
    const renaming = named.splice(0);
    expect(renaming).toEqual(lockedForRename());
    expect(renaming).not.toContain(written[0]);

    // And the playlists as the rename locks them refuse the playlist write.
    const renameHolds = await lockFile(library);
    if (!("release" in renameHolds)) throw new Error(renameHolds.detail);
    try {
      expect((await apply(await planPlaylistAdd())).files).toEqual([expect.objectContaining({ name: "Playlists", written: false, reason: "locked" })]);
    } finally {
      await renameHolds.release();
    }
    expect(fs.lstatSync(library).isSymbolicLink()).toBe(true);
  });

  it("takes the playlists' lock before the song's and keeps it until the song's path has changed", async () => {
    const rename = await planRename();
    const { lockFile } = await vi.importActual<typeof import("../file-lock")>("../file-lock");
    const order: string[] = [];
    let duringSong: unknown;
    locking.before = async (file) => {
      order.push(file);
      // Another process asking for the playlists while this one takes the song's lock finds them held.
      if (file === song) duringSong = await lockFile(library);
    };
    const run = await apply(rename);
    expect(run.files).toEqual([expect.objectContaining({ written: true, renamedTo: path.join(root, "Libraries", "Default", "Grace.pro") })]);
    expect(order).toEqual([...lockedForRename(), song]);
    expect(duringSong).toMatchObject({ heldBy: { pid: process.pid } });
    // Released once the run is done.
    const after = await lockFile(library);
    expect("release" in after).toBe(true);
    if ("release" in after) await after.release();
  });
});
