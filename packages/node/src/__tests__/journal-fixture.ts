import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, vi } from "vitest";
import { applyPlan, everyChange, newPlan } from "../edits";
import { lockFolder, lockKey, lockText } from "../file-lock";
import { sha256 } from "../hash";
import { thisMachine } from "../machine";
import { planFiles, type RequestedChange } from "../planning";
import { followsPlayed, pathsChanged, planPlaylists } from "../playlist-planning";
import { nextNumber } from "../plans";
import { readPresentationPlaylists } from "../playlists";
import { openRoots } from "../workspace";
import { writeLibrary, writePlaylists } from "./songs";

/**
 * The workspace of the recovery journal's tests (#189), each test's own: a
 * song played on Sunday and one played by nobody, and the run that renames
 * both, whole or stopped between the songs and the playlists. Imported, it
 * makes a fresh one before every test of the file and removes it after.
 */

/** Whether a journal closes as soon as its run is written: never on Windows, where `syncDir()` cannot flush, so the next look closes it. */
export const closesAtOnce = process.platform !== "win32";

export let dir: string;
export let show: string;
export let backups: string;
export let journals: string;
export let root: string;
export const song = () => path.join(show, "Libraries", "Default", "Other.pro");
export const renamed = () => path.join(show, "Libraries", "Default", "Grace.pro");
export const playlistsFile = () => path.join(show, "Playlists", "Library");

beforeEach(async () => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-journal-")));
  show = path.join(dir, "ProPresenter");
  backups = path.join(dir, "Backups");
  journals = path.join(dir, "Journals");
  writeLibrary(show, {
    "Libraries/Default/Other.pro": { name: "Other", groups: [{ name: "Verse", slides: [["Nothing like the others"]] }] },
    "Libraries/Default/Alone.pro": { name: "Alone", groups: [{ name: "Verse", slides: [["Played by nobody"]] }] },
  });
  writePlaylists(show, { Sunday: [{ path: "Libraries/Default/Other.pro", recordedAt: show }] });
  [root] = (await openRoots([show])) as [string];
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Rename Other (played on Sunday) to Grace, and Alone (played by nobody) to Lonely, every change ticked. */
export async function renamePlan() {
  const read = (await readPresentationPlaylists(root))!;
  const changes = [
    { path: "Libraries/Default/Other.pro", kind: "renamePresentation", name: "Grace" },
    { path: "Libraries/Default/Alone.pro", kind: "renamePresentation", name: "Lonely" },
  ] as RequestedChange[];
  const files = await planFiles([root], [], changes, undefined, undefined, read.path);
  const follows = await followsPlayed(root, read, pathsChanged(files));
  const playlists = await planPlaylists([root], root, {}, nextNumber(files), follows);
  const plan = newPlan(files, undefined, Date.now(), playlists);
  return { plan, ticked: new Set(everyChange(plan).map(({ n }) => n)) };
}

/** A run whose playlists write fails after the songs are renamed: what a process killed between the two writes leaves. */
export async function stoppedRun() {
  const { plan, ticked } = await renamePlan();
  const rename = fsp.rename.bind(fsp);
  const spy = vi.spyOn(fsp, "rename").mockImplementation(async (from, to) => {
    if (String(to) === playlistsFile()) throw Object.assign(new Error("killed"), { code: "EIO" });
    return rename(from, to);
  });
  const run = await applyPlan([root], plan, ticked, backups, undefined, journals);
  spy.mockRestore();
  return run;
}

export const entryPath = () => {
  const text = fs.readFileSync(playlistsFile()).toString("latin1");
  return { old: text.includes("Other.pro"), renamed: text.includes("Grace.pro") };
};

/**
 * A lock on `file` left by a run of this machine before it last restarted
 * (#198): its pid cannot be judged now, so the lock is never taken over.
 * Gives the lock's path, for the test to remove.
 */
export async function leftBeforeRestart(file: string): Promise<string> {
  const lock = path.join(lockFolder(), `${sha256(new TextEncoder().encode(await lockKey(file)))}.lock`);
  await fsp.mkdir(lockFolder(), { recursive: true, mode: 0o700 });
  await fsp.writeFile(lock, lockText(4242, "2026-12-31T23:59:00.000Z", { ...(await thisMachine()), boot: "an-earlier-boot" }), { flag: "wx" });
  return lock;
}
