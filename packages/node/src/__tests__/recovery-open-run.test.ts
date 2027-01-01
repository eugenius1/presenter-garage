import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { applyPlan, everyChange, newPlan, type Plan } from "../edits";
import { sha256 } from "../hash";
import { findJournal, JOURNAL, JOURNAL_DONE } from "../journal";
import { lockFile } from "../file-lock";
import { planFiles, type RequestedChange } from "../planning";
import { followsPlayed, pathsChanged, planPlaylists } from "../playlist-planning";
import { nextNumber } from "../plans";
import { readPresentationPlaylists } from "../playlists";
import { backups, dir, journals, leftBeforeRestart, playlistsFile, renamed, root, show, stoppedRun } from "./journal-fixture";
import { writeLibrary, writePlaylists } from "./songs";

/**
 * A run stopped between its songs and its playlists (#189) protected from
 * any other apply until it is finished or put back: a plan confirmed after
 * the run stopped, by another call or the desktop app, would write over the
 * files its journal records, and the person could no longer recover it. Only
 * what touches those files is refused; anything else in the workspace is
 * still written.
 */

const lonely = () => path.join(show, "Libraries", "Default", "Lonely.pro");
const apply = (plan: Plan, roots = [root], kept = { backups, journals }) =>
  applyPlan(roots, plan, new Set(everyChange(plan).map(({ n }) => n)), kept.backups, undefined, kept.journals);
const lineEdit = async (file: string) => newPlan(await planFiles([root], [{ path: path.relative(root, file), boxIndex: 0, lineIndex: 0, text: "A tidier line" }], []));
/** Rename `from` to `name` through the root `at`, the run stopped between its songs and its playlists, as `stoppedRun()` stops one. */
async function stopRename(at: string, from: string, name: string, kept = { backups, journals }) {
  const read = (await readPresentationPlaylists(at))!;
  const files = await planFiles([at], [], [{ path: path.relative(at, from), kind: "renamePresentation", name }] as RequestedChange[], undefined, undefined, read.path);
  const plan = newPlan(files, undefined, Date.now(), await planPlaylists([at], at, {}, nextNumber(files), await followsPlayed(at, read, pathsChanged(files))));
  const rename = fsp.rename.bind(fsp);
  const spy = vi.spyOn(fsp, "rename").mockImplementation(async (source, to) => {
    if (String(to) === playlistsFile()) throw Object.assign(new Error("killed"), { code: "EIO" });
    return rename(source, to);
  });
  try {
    await apply(plan, [at], kept);
  } finally {
    spy.mockRestore();
  }
}

const bytes = () => [playlistsFile(), renamed(), lonely()].map((file) => sha256(fs.readFileSync(file)));

describe("a run stopped half done, while another plan is applied", () => {
  it("refuses a plan that writes the playlists it records, writing nothing, and leaves it to be recovered", async () => {
    await stoppedRun();
    const plan = newPlan([], undefined, Date.now(), await planPlaylists([root], root, { add: [{ playlist: "Sunday", song: "Libraries/Default/Lonely.pro" }] }, 1));
    const before = bytes();
    await expect(apply(plan)).rejects.toThrow(/A run stopped half done in this workspace.*Playlists\/Library.*nothing was written/s);
    expect(bytes()).toEqual(before);
    expect((await findJournal(journals, root))?.state.kind).toBe("open");
  });

  it("refuses a plan that writes a song it renamed, at its new path, writing nothing", async () => {
    await stoppedRun();
    const plan = await lineEdit(renamed());
    const before = bytes();
    await expect(apply(plan)).rejects.toThrow(/A run stopped half done in this workspace.*Libraries\/Default\/Grace\.pro/s);
    expect(bytes()).toEqual(before);
    expect((await findJournal(journals, root))?.state.kind).toBe("open");
  });

  it("refuses it though the workspace is opened through the folder above its ProPresenter folder", async () => {
    await stoppedRun();
    expect((await findJournal(journals, dir))?.state.kind).toBe("open");
    const plan = newPlan([], undefined, Date.now(), await planPlaylists([dir], dir, { add: [{ playlist: "Sunday", song: "ProPresenter/Libraries/Default/Lonely.pro" }] }, 1));
    const before = bytes();
    await expect(apply(plan, [dir])).rejects.toThrow(/A run stopped half done in this workspace.*ProPresenter\/Playlists\/Library/s);
    expect(bytes()).toEqual(before);
  });

  it("refuses it through the ProPresenter folder where the run was given the folder above it", async () => {
    // Given the folder above, the run keeps its backups and journal outside it, as it must.
    const outside = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-outside-")));
    const kept = { backups: path.join(outside, "Backups"), journals: path.join(outside, "Journals") };
    try {
      await stopRename(dir, path.join(show, "Libraries", "Default", "Other.pro"), "Grace", kept);
      expect((await findJournal(kept.journals, root))?.state.kind).toBe("open");
      const plan = newPlan([], undefined, Date.now(), await planPlaylists([root], root, { add: [{ playlist: "Sunday", song: "Libraries/Default/Alone.pro" }] }, 1));
      const before = sha256(fs.readFileSync(playlistsFile()));
      await expect(apply(plan, [root], kept)).rejects.toThrow(/A run stopped half done in this workspace.*Playlists\/Library/s);
      expect(sha256(fs.readFileSync(playlistsFile()))).toBe(before);
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it("refuses a plan writing a later run's song though an earlier run no longer matches", async () => {
    await stoppedRun();
    // The first run no longer matches: its playlists changed since, Grace now also played in the evening.
    writePlaylists(show, { Sunday: [{ path: "Libraries/Default/Other.pro", recordedAt: show }], Evening: [{ path: "Libraries/Default/Grace.pro", recordedAt: show }] });
    expect((await findJournal(journals, root))?.state.kind).toBe("mismatch");
    // A second run, renaming Grace to Mercy, stops the same way.
    await stopRename(root, renamed(), "Mercy");
    const mercy = path.join(show, "Libraries", "Default", "Mercy.pro");
    expect(fs.existsSync(mercy)).toBe(true);
    const before = sha256(fs.readFileSync(mercy));
    await expect(apply(await lineEdit(mercy))).rejects.toThrow(/A run stopped half done in this workspace.*Libraries\/Default\/Mercy\.pro/s);
    expect(sha256(fs.readFileSync(mercy))).toBe(before);
  });

  it("refuses a plan writing its song though the workspace is opened through only the song's library, saying to open the whole workspace", async () => {
    await stoppedRun();
    const library = path.dirname(renamed());
    const plan = newPlan(await planFiles([library], [{ path: "Grace.pro", boxIndex: 0, lineIndex: 0, text: "A tidier line" }], []));
    const before = bytes();
    // Never offered from a library alone (`findJournal()`), so applying again there would only be refused again.
    await expect(apply(plan, [library])).rejects.toThrow(/A run stopped half done in this workspace.*\(Grace\.pro\).*Open the whole workspace/s);
    expect(await findJournal(journals, library)).toBeUndefined();
    expect(bytes()).toEqual(before);
    expect((await findJournal(journals, root))?.state.kind).toBe("open");
  });

  it("refuses a plan writing the files of a run another process has under way", async () => {
    const run = await stoppedRun();
    const lock = await lockFile(path.join(run.backupFolder!, JOURNAL));
    try {
      const before = bytes();
      await expect(apply(await lineEdit(renamed()))).rejects.toThrow(/under way in another Presenter Garage.*Libraries\/Default\/Grace\.pro.*nothing was written.*\(another Presenter Garage write holds it, process \d+/s);
      expect(bytes()).toEqual(before);
    } finally {
      if ("release" in lock) await lock.release();
    }
  });

  it("names the lock to delete where a run's lock was left from before a restart", async () => {
    const run = await stoppedRun();
    const lock = await leftBeforeRestart(path.join(run.backupFolder!, JOURNAL));
    try {
      const before = bytes();
      const refusal = await apply(await lineEdit(renamed())).then(
        () => undefined,
        (e: Error) => e.message
      );
      expect(refusal).toMatch(/nothing was written/);
      expect(refusal).toContain(`if it is not, delete ${lock}, then try again`);
      expect(bytes()).toEqual(before);
    } finally {
      fs.rmSync(lock, { force: true });
    }
  });

  it("still protects a later run where an earlier, settled one cannot be closed", async () => {
    await stoppedRun();
    // The first run put back by hand: settled, to be closed at the next look, which cannot write its done file.
    fs.renameSync(renamed(), path.join(show, "Libraries", "Default", "Other.pro"));
    const open = fsp.open.bind(fsp);
    const spy = vi.spyOn(fsp, "open").mockImplementation(async (file, ...rest) => {
      if (String(file).endsWith(JOURNAL_DONE)) throw Object.assign(new Error("read-only"), { code: "EROFS" });
      return open(file, ...(rest as [string]));
    });
    try {
      await stopRename(root, path.join(show, "Libraries", "Default", "Other.pro"), "Grace");
      expect((await findJournal(journals, root))?.state.kind).toBe("open");
      await expect(apply(await lineEdit(renamed()))).rejects.toThrow(/A run stopped half done in this workspace.*Libraries\/Default\/Grace\.pro/s);
    } finally {
      spy.mockRestore();
    }
  });

  it("refuses a plan that a run stopped after its first look, checked again under the playlists' lock before anything is written", async () => {
    await stoppedRun();
    const plan = newPlan([], undefined, Date.now(), await planPlaylists([root], root, { add: [{ playlist: "Sunday", song: "Libraries/Default/Lonely.pro" }] }, 1));
    // At the plan's first look the run had not yet started: its journal is not there to be read.
    const readdir = fsp.readdir.bind(fsp);
    let looked = false;
    const spy = vi.spyOn(fsp, "readdir").mockImplementation((async (folder: string, ...rest: unknown[]) => {
      if (String(folder) === journals && !looked) {
        looked = true;
        return [];
      }
      return (readdir as (...args: unknown[]) => unknown)(folder, ...rest);
    }) as typeof fsp.readdir);
    const before = bytes();
    try {
      await expect(apply(plan)).rejects.toThrow(/A run stopped half done in this workspace.*Playlists\/Library.*nothing was written/s);
    } finally {
      spy.mockRestore();
    }
    expect(looked).toBe(true);
    expect(bytes()).toEqual(before);
    expect((await findJournal(journals, root))?.state.kind).toBe("open");
  });

  it("refuses every plan while the journals cannot be read, though none is there", async () => {
    fs.mkdirSync(journals, { recursive: true });
    const alone = path.join(show, "Libraries", "Default", "Alone.pro");
    const plan = await lineEdit(alone);
    const before = sha256(fs.readFileSync(alone));
    const readdir = fsp.readdir.bind(fsp);
    const spy = vi.spyOn(fsp, "readdir").mockImplementation((async (folder: string, ...rest: unknown[]) => {
      if (String(folder) === journals) throw Object.assign(new Error("denied"), { code: "EACCES" });
      return (readdir as (...args: unknown[]) => unknown)(folder, ...rest);
    }) as typeof fsp.readdir);
    try {
      await expect(apply(plan)).rejects.toThrow(/denied/);
    } finally {
      spy.mockRestore();
    }
    expect(sha256(fs.readFileSync(alone))).toBe(before);
  });

  it("refuses a plan writing a song it moved while its backups cannot be reached, by the paths its record names", async () => {
    await stoppedRun();
    fs.renameSync(backups, `${backups}-unplugged`);
    const before = bytes();
    await expect(apply(await lineEdit(renamed()), [root], { backups: `${backups}-elsewhere`, journals })).rejects.toThrow(
      /recorded these files.*Libraries\/Default\/Grace\.pro.*backup folder.*cannot be reached.*nothing was written.*Open the whole workspace/s
    );
    expect(bytes()).toEqual(before);
    fs.renameSync(`${backups}-unplugged`, backups);
    expect((await findJournal(journals, root))?.state.kind).toBe("open");
  });

  it("refuses every plan while a record of a run cannot be read", async () => {
    await stoppedRun();
    const alone = path.join(show, "Libraries", "Default", "Lonely.pro");
    const plan = await lineEdit(alone);
    const before = sha256(fs.readFileSync(alone));
    const readFile = fsp.readFile.bind(fsp);
    const spy = vi.spyOn(fsp, "readFile").mockImplementation((async (file: string, ...rest: unknown[]) => {
      if (String(file).startsWith(journals + path.sep)) throw Object.assign(new Error("disk error"), { code: "EIO" });
      return (readFile as (...args: unknown[]) => unknown)(file, ...rest);
    }) as typeof fsp.readFile);
    try {
      await expect(apply(plan)).rejects.toThrow(/disk error/);
    } finally {
      spy.mockRestore();
    }
    expect(sha256(fs.readFileSync(alone))).toBe(before);
  });

  it("still writes a plan in another workspace, which touches none of its files", async () => {
    await stoppedRun();
    const other = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-other-")));
    try {
      writeLibrary(other, { "Libraries/Default/Elsewhere.pro": { name: "Elsewhere", groups: [{ name: "Verse", slides: [["Sung somewhere else"]] }] } });
      const song = path.join(other, "Libraries", "Default", "Elsewhere.pro");
      const plan = newPlan(await planFiles([other], [{ path: "Libraries/Default/Elsewhere.pro", boxIndex: 0, lineIndex: 0, text: "A tidier line" }], []));
      const run = await apply(plan, [other]);
      expect(run.files).toMatchObject([{ path: song, written: true }]);
      expect((await findJournal(journals, root))?.state.kind).toBe("open");
    } finally {
      fs.rmSync(other, { recursive: true, force: true });
    }
  });

  it("still writes a plan that touches none of its files, the run still there to be recovered", async () => {
    await stoppedRun();
    const run = await apply(await lineEdit(lonely()));
    expect(run.files).toMatchObject([{ path: lonely(), written: true }]);
    expect(fs.readFileSync(lonely()).toString("latin1")).toContain("A tidier line");
    expect((await findJournal(journals, root))?.state.kind).toBe("open");
  });
});
