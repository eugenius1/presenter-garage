import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { appDataUnder } from "../backup-dir";
import { applyPlan, applyRecovery } from "../edits";
import { lockFile } from "../file-lock";
import { sha256 } from "../hash";
import { findJournal, JOURNAL, JOURNAL_DONE, type FoundJournal } from "../journal";
import { backups, dir, journals, playlistsFile, renamed, renamePlan, root, show, song, stoppedRun } from "./journal-fixture";

/**
 * What stops a recovery (#189) before it writes anything, and the journals
 * a look leaves alone or closes without offering them: each guard refusing
 * where it should, the songs and playlists left exactly as the stopped run
 * left them.
 */

/** ProPresenter running, or a process list that cannot be had: undefined asks the system. */
const running = vi.hoisted(() => ({ now: undefined as boolean | Error | undefined }));
vi.mock("../propresenter-running", async (original) => {
  const actual = await original<typeof import("../propresenter-running")>();
  return {
    ...actual,
    propresenterRunning: async () => (running.now instanceof Error ? Promise.reject(running.now) : (running.now ?? actual.propresenterRunning())),
  };
});

afterEach(() => {
  running.now = undefined;
});

/** The stopped run's disk, to check nothing of it changed: each song's bytes at both its paths, and the playlists'. */
const bytesAt = (file: string) => (fs.existsSync(file) ? sha256(fs.readFileSync(file)) : undefined);
const disk = () => ({ song: bytesAt(song()), renamed: bytesAt(renamed()), playlists: bytesAt(playlistsFile()) });

async function stoppedAndFound(): Promise<FoundJournal> {
  await stoppedRun();
  return (await findJournal(journals, root))!;
}

describe("a recovery refused before anything is written", () => {
  it("while ProPresenter runs, or while whether it runs cannot be told", async () => {
    const found = await stoppedAndFound();
    const before = disk();
    running.now = true;
    const refused = await applyRecovery([root], found, new Map([[song(), "finish"]]), backups, journals);
    expect(refused).toMatchObject({ recovered: false, closed: false, files: [{ path: playlistsFile(), written: false, reason: "propresenterRunning" }] });
    running.now = new Error("no ps");
    const unknown = await applyRecovery([root], found, new Map([[song(), "putBack"]]), backups, journals);
    expect(unknown.files).toMatchObject([{ path: renamed(), written: false, reason: "propresenterRunning", detail: expect.stringContaining("no ps") }]);
    expect(disk()).toEqual(before);
    expect(await findJournal(journals, root)).toMatchObject({ state: { kind: "open" } });
  });

  it("while another holds the playlists' lock, or the journal's", async () => {
    const found = await stoppedAndFound();
    const before = disk();
    for (const [file, said] of [
      [playlistsFile(), /being written by another Presenter Garage/],
      [found.file, /Another Presenter Garage is recovering this run/],
    ] as const) {
      const lock = await lockFile(file);
      try {
        await expect(applyRecovery([root], found, new Map([[song(), "finish"]]), backups, journals)).rejects.toThrow(said);
      } finally {
        if ("release" in lock) await lock.release();
      }
    }
    expect(disk()).toEqual(before);
  });

  it("once the songs moved are not the ones the person was asked about", async () => {
    const found = await stoppedAndFound();
    const before = disk();
    const askedOfNone: FoundJournal = { ...found, state: { kind: "open", moved: [] } };
    await expect(applyRecovery([root], askedOfNone, new Map(), backups, journals)).rejects.toThrow(/have changed since/);
    expect(disk()).toEqual(before);
  });

  it("once its files no longer match the record, a song gone from both its paths", async () => {
    const found = await stoppedAndFound();
    fs.rmSync(renamed());
    await expect(applyRecovery([root], found, new Map([[song(), "finish"]]), backups, journals)).rejects.toThrow(/no longer match its record/);
    expect(await findJournal(journals, root)).toMatchObject({ state: { kind: "mismatch", why: [{ path: song(), how: "gone" }] } });
  });

  it("once the playlists are gone since the person was asked", async () => {
    const found = await stoppedAndFound();
    fs.rmSync(playlistsFile());
    await expect(applyRecovery([root], found, new Map([[song(), "finish"]]), backups, journals)).rejects.toThrow(/no longer match its record/);
    expect(fs.existsSync(renamed())).toBe(true);
    expect(fs.existsSync(playlistsFile())).toBe(false);
  });

  it("says the playlists gone, with the run's backups, where they were deleted after the run stopped", async () => {
    const run = await stoppedRun();
    fs.rmSync(playlistsFile());
    const found = await findJournal(journals, root);
    expect(found?.state).toEqual({ kind: "mismatch", backup: run.backupFolder, why: [{ path: playlistsFile(), how: "gone" }] });
    expect(found?.backupFolder).toBe(run.backupFolder);
  });

  it("when its backups cannot be made", async () => {
    const found = await stoppedAndFound();
    const before = disk();
    const mkdir = fsp.mkdir.bind(fsp);
    vi.spyOn(fsp, "mkdir").mockImplementation(async (folder, ...rest) => {
      if (String(folder).startsWith(backups) && String(folder) !== backups) throw Object.assign(new Error("full"), { code: "ENOSPC" });
      return mkdir(folder, ...(rest as [never]));
    });
    const run = await applyRecovery([root], found, new Map([[song(), "putBack"]]), backups, journals);
    vi.restoreAllMocks();
    expect(run).toMatchObject({ recovered: false, closed: false, files: [{ path: renamed(), written: false, reason: "backupFailed" }] });
    expect(disk()).toEqual(before);
  });
});

describe("a journal a look offers nothing of", () => {
  it("forgets a record naming no absolute path, or a journal already closed, and keeps one whose journal cannot be read now", async () => {
    const run = await stoppedRun();
    const [record] = fs.readdirSync(journals);
    const recorded = fs.readFileSync(path.join(journals, record));
    // A record whose file is not an absolute path names nothing.
    fs.writeFileSync(path.join(journals, record), JSON.stringify({ file: "journal.json" }));
    expect(await findJournal(journals, root)).toBeUndefined();
    // Its backups out of reach, as on a backup disk not plugged in: nothing is offered, but the record stays, so the run
    // is offered again once they are back.
    fs.writeFileSync(path.join(journals, record), recorded);
    fs.renameSync(backups, `${backups}-unplugged`);
    expect(await findJournal(journals, root)).toBeUndefined();
    expect(fs.readdirSync(journals)).toEqual([record]);
    fs.renameSync(`${backups}-unplugged`, backups);
    expect((await findJournal(journals, root))?.state.kind).toBe("open");
    // Surely gone, its backup folder there and read but holding no journal: the record goes too.
    const journal = fs.readFileSync(path.join(run.backupFolder!, JOURNAL));
    fs.rmSync(path.join(run.backupFolder!, JOURNAL));
    expect(await findJournal(journals, root)).toBeUndefined();
    expect(fs.readdirSync(journals)).toEqual([]);
    // Closed beside it, its record left by a run stopped between the two: the record goes, and nothing is offered.
    fs.writeFileSync(path.join(run.backupFolder!, JOURNAL), journal);
    fs.writeFileSync(path.join(journals, record), recorded);
    fs.writeFileSync(path.join(run.backupFolder!, JOURNAL_DONE), "{}");
    expect(await findJournal(journals, root)).toBeUndefined();
    expect(fs.readdirSync(journals)).toEqual([]);
  });

  it("takes no journal whose songs, backup or playlist changes the run could not have written, recorded under its own hash", async () => {
    const run = await stoppedRun();
    const [record] = fs.readdirSync(journals);
    const file = path.join(run.backupFolder!, JOURNAL);
    const real = JSON.parse(fs.readFileSync(file, "utf8"));
    const [change] = real.playlists.changes;
    expect(change.change.kind).toBe("followSong");
    for (const forged of [
      { ...real, songs: [] },
      { ...real, version: 2 },
      { ...real, root: path.join(dir, "elsewhere") },
      // A time that is not a string, which would stop every look at the journals.
      { ...real, at: 5 },
      // Another workspace inside this one's folder is not this workspace.
      { ...real, root: path.join(show, "Nested") },
      { ...real, songs: [{ ...real.songs[0], edit: { ...real.songs[0].edit, kind: "renameGroup" } }] },
      { ...real, playlists: { ...real.playlists, backup: path.join(dir, "elsewhere") } },
      { ...real, playlists: { ...real.playlists, path: path.join(show, "Playlists", "Other") } },
      // Finishing writes every change following a song: each must be an entry following one of the journal's own songs, which is all the person is shown.
      { ...real, playlists: { ...real.playlists, changes: [{ ...change, change: { ...change.change, kind: "removeEntry" } }] } },
      { ...real, playlists: { ...real.playlists, changes: [{ ...change, follows: 99 }] } },
      { ...real, playlists: { ...real.playlists, changes: [{ ...change, change: { ...change.change, kind: "followSong" }, follows: "1" }] } },
      { ...real, playlists: { ...real.playlists, changes: {} } },
    ]) {
      const bytes = new TextEncoder().encode(JSON.stringify(forged));
      fs.writeFileSync(file, bytes);
      fs.rmSync(journals, { recursive: true, force: true });
      fs.mkdirSync(journals);
      fs.writeFileSync(path.join(journals, sha256(bytes)), JSON.stringify({ file }));
      expect(await findJournal(journals, root)).toBeUndefined();
    }
    expect(record).toBeTruthy();
    // The journal as the run wrote it, recorded the same way, is taken.
    const bytes = new TextEncoder().encode(JSON.stringify(real));
    fs.writeFileSync(file, bytes);
    fs.writeFileSync(path.join(journals, sha256(bytes)), JSON.stringify({ file }));
    expect((await findJournal(journals, root))?.state.kind).toBe("open");
  });

  it("is recorded in one folder for every process of this user, whatever its environment says home is", async () => {
    const real = await vi.importActual<typeof import("../journal")>("../journal");
    const expected = appDataUnder(os.userInfo().homedir, "Journals");
    vi.stubEnv("HOME", path.join(dir, "elsewhere"));
    vi.stubEnv("XDG_DATA_HOME", path.join(dir, "elsewhere-data"));
    vi.stubEnv("APPDATA", path.join(dir, "elsewhere-appdata"));
    try {
      expect(real.defaultJournalsDir()).toBe(expected);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("is never started inside the workspace it journals, so the run writes nothing", async () => {
    const { plan, ticked } = await renamePlan();
    const before = disk();
    const run = await applyPlan([root], plan, ticked, backups, undefined, path.join(show, "Journals"));
    expect(run.files.every((f) => !f.written)).toBe(true);
    expect(disk()).toEqual(before);
    // Refused before the folder is made: not even an empty one is left in the workspace.
    expect(fs.existsSync(path.join(show, "Journals"))).toBe(false);
  });

  it("says a song's old name held now in another spelling as changed, never as back", async () => {
    await stoppedRun();
    fs.writeFileSync(path.join(path.dirname(song()), "OTHER.pro"), "another file");
    expect(await findJournal(journals, root)).toMatchObject({ state: { kind: "mismatch", why: [{ how: "changed" }] } });
  });

  it.skipIf(process.platform === "win32")("cannot say the playlists finished once the run's backup of them is changed or gone", async () => {
    // A run written whole, its journal left open for want of a flush: the playlists read as finished, from that backup alone.
    const { plan, ticked } = await renamePlan();
    const open = fsp.open.bind(fsp);
    const unflushable = vi.spyOn(fsp, "open").mockImplementation(async (file, ...rest) => {
      if (String(file) === path.dirname(playlistsFile()) && rest[0] === "r") throw Object.assign(new Error("cannot flush"), { code: "EIO" });
      return open(file, ...(rest as [never]));
    });
    const run = await applyPlan([root], plan, ticked, backups, undefined, journals);
    const backup = JSON.parse(fs.readFileSync(path.join(run.backupFolder!, JOURNAL), "utf8")).playlists.backup as string;
    const kept = fs.readFileSync(backup);
    const changed = { state: { kind: "mismatch", why: [{ path: playlistsFile(), how: "changed" }] } };
    fs.appendFileSync(backup, Buffer.from([0]));
    expect(await findJournal(journals, root)).toMatchObject(changed);
    fs.rmSync(backup);
    expect(await findJournal(journals, root)).toMatchObject(changed);
    // The same playlists, the backup as it was: finished, so nothing is offered.
    fs.writeFileSync(backup, kept);
    unflushable.mockRestore();
    expect(await findJournal(journals, root)).toBeUndefined();
    expect(fs.existsSync(path.join(run.backupFolder!, JOURNAL_DONE))).toBe(true);
  });

});
