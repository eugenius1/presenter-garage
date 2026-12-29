import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyPlan, applyRecovery, everyChange, newPlan } from "../edits";
import { planFiles, type RequestedChange } from "../planning";
import { followsPlayed, pathsChanged, planPlaylists } from "../playlist-planning";
import { nextNumber } from "../plans";
import { readPresentationPlaylists } from "../playlists";
import { openRoots } from "../workspace";
import { sha256 } from "../hash";
import { lockFile } from "../file-lock";
import { findJournal, journalState, JOURNAL, JOURNAL_DONE } from "../journal";
import { writeLibrary, writePlaylists } from "./songs";

/**
 * A rename whose playlist entries follow it, stopped between the song and
 * the playlists (#189): the journal the run leaves in its backup folder, read
 * back and found again, and the two ways back a person can choose, each
 * written under the four guards, or neither where the disk no longer
 * matches it.
 */

/** Whether a journal closes as soon as its run is written: never on Windows, where `syncDir()` cannot flush, so the next look closes it. */
const closesAtOnce = process.platform !== "win32";

let dir: string;
let show: string;
let backups: string;
let journals: string;
let root: string;
const song = () => path.join(show, "Libraries", "Default", "Other.pro");
const renamed = () => path.join(show, "Libraries", "Default", "Grace.pro");
const playlistsFile = () => path.join(show, "Playlists", "Library");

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
async function renamePlan() {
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
async function stoppedRun() {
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

const entryPath = () => {
  const text = fs.readFileSync(playlistsFile()).toString("latin1");
  return { old: text.includes("Other.pro"), renamed: text.includes("Grace.pro") };
};

describe("the journal of a rename whose entries follow it", () => {
  it("is written into the run's backup folder, recorded, read back, and found again when the playlists were not written", async () => {
    const run = await stoppedRun();
    expect(run.files.find((f) => f.path === song())).toMatchObject({ written: true, renamedTo: renamed(), entriesBroken: true });
    const file = path.join(run.backupFolder!, JOURNAL);
    const bytes = fs.readFileSync(file);
    // Recorded by its hash where the server keeps them, so a journal it did not write is never taken.
    expect(fs.readdirSync(journals)).toEqual([sha256(bytes)]);
    const journal = JSON.parse(bytes.toString("utf8"));
    // Only the song whose entries follow it: Alone, renamed with no entry following it, is not half done.
    expect(journal.songs.map((s: { from: string; to: string }) => [s.from, s.to])).toEqual([[song(), renamed()]]);
    expect(journal.playlists.sha256).toBe(sha256(fs.readFileSync(playlistsFile())));
    const found = await findJournal(journals, root);
    expect(found).toMatchObject({ state: { kind: "open", moved: [{ from: song(), to: renamed() }] } });
  });

  it("is closed when the run writes the playlists, and nothing is found", async () => {
    const { plan, ticked } = await renamePlan();
    const run = await applyPlan([root], plan, ticked, backups, undefined, journals);
    expect(run.files.find((f) => f.path === playlistsFile())).toMatchObject({ written: true });
    expect(fs.existsSync(path.join(run.backupFolder!, JOURNAL_DONE))).toBe(closesAtOnce);
    expect(await findJournal(journals, root)).toBeUndefined();
    expect(fs.existsSync(path.join(run.backupFolder!, JOURNAL_DONE))).toBe(true);
    expect(fs.readdirSync(journals)).toEqual([]);
  });

  // POSIX only: on Windows `syncDir()` opens nothing, so there is no flush to fail, and the journal is left open anyway.
  it.skipIf(process.platform === "win32")("is left open where the playlists could not be said flushed, and closed by the next look once they read as finished", async () => {
    const { plan, ticked } = await renamePlan();
    // The playlists' folder that cannot be flushed: the playlists come back written, but notFlushed.
    const open = fsp.open.bind(fsp);
    vi.spyOn(fsp, "open").mockImplementation(async (file, ...rest) => {
      if (String(file) === path.dirname(playlistsFile()) && rest[0] === "r") throw Object.assign(new Error("cannot flush"), { code: "EIO" });
      return open(file, ...(rest as [never]));
    });
    const run = await applyPlan([root], plan, ticked, backups, undefined, journals);
    vi.restoreAllMocks();
    expect(run.files.find((f) => f.path === playlistsFile())).toMatchObject({ written: true, reason: "notFlushed" });
    expect(entryPath()).toEqual({ old: false, renamed: true });
    expect(fs.existsSync(path.join(run.backupFolder!, JOURNAL_DONE))).toBe(false);
    expect(await findJournal(journals, root)).toBeUndefined();
    expect(fs.existsSync(path.join(run.backupFolder!, JOURNAL_DONE))).toBe(true);
  });

  it.skipIf(process.platform === "win32")("is closed by a later look only once the folders of its songs and playlists can be flushed", async () => {
    const { plan, ticked } = await renamePlan();
    // The playlists' folder that cannot be flushed, through the run and its next look.
    const open = fsp.open.bind(fsp);
    const unflushable = vi.spyOn(fsp, "open").mockImplementation(async (file, ...rest) => {
      if (String(file) === path.dirname(playlistsFile()) && rest[0] === "r") throw Object.assign(new Error("cannot flush"), { code: "EIO" });
      return open(file, ...(rest as [never]));
    });
    const run = await applyPlan([root], plan, ticked, backups, undefined, journals);
    expect(run.files.find((f) => f.path === playlistsFile())).toMatchObject({ written: true, reason: "notFlushed" });
    // Read as finished, but not yet surely on the disk: nothing offered, and the journal kept for a later look.
    expect(await findJournal(journals, root)).toBeUndefined();
    expect(fs.existsSync(path.join(run.backupFolder!, JOURNAL_DONE))).toBe(false);
    unflushable.mockRestore();
    expect(await findJournal(journals, root)).toBeUndefined();
    expect(fs.existsSync(path.join(run.backupFolder!, JOURNAL_DONE))).toBe(true);
  });

  it.skipIf(process.platform === "win32")("is closed by a later look though a folder it wrote into is gone since, which holds nothing to lose", async () => {
    const { plan, ticked } = await renamePlan();
    const open = fsp.open.bind(fsp);
    let gone = false;
    vi.spyOn(fsp, "open").mockImplementation(async (file, ...rest) => {
      if (String(file) === path.dirname(playlistsFile()) && rest[0] === "r") throw Object.assign(new Error(gone ? "gone" : "cannot flush"), { code: gone ? "ENOENT" : "EIO" });
      return open(file, ...(rest as [never]));
    });
    const run = await applyPlan([root], plan, ticked, backups, undefined, journals);
    expect(fs.existsSync(path.join(run.backupFolder!, JOURNAL_DONE))).toBe(false);
    gone = true;
    expect(await findJournal(journals, root)).toBeUndefined();
    vi.restoreAllMocks();
    expect(fs.existsSync(path.join(run.backupFolder!, JOURNAL_DONE))).toBe(true);
  });

  it.skipIf(process.platform === "win32")("is left open where a song's old name may outlast a power cut, and closed by the next look", async () => {
    const { plan, ticked } = await renamePlan();
    // The song's folder flushed after its new name is linked, but not after its old one is taken away: renamed, notFlushed.
    const open = fsp.open.bind(fsp);
    let flushes = 0;
    vi.spyOn(fsp, "open").mockImplementation(async (file, ...rest) => {
      if (String(file) === path.dirname(song()) && rest[0] === "r" && ++flushes === 2) throw Object.assign(new Error("cannot flush"), { code: "EIO" });
      return open(file, ...(rest as [never]));
    });
    const run = await applyPlan([root], plan, ticked, backups, undefined, journals);
    vi.restoreAllMocks();
    expect(run.files.find((f) => f.path === song())).toMatchObject({ written: true, renamedTo: renamed(), reason: "notFlushed" });
    expect(run.files.find((f) => f.path === playlistsFile())).toMatchObject({ written: true });
    expect(fs.existsSync(path.join(run.backupFolder!, JOURNAL_DONE))).toBe(false);
    expect(await findJournal(journals, root)).toBeUndefined();
    expect(fs.existsSync(path.join(run.backupFolder!, JOURNAL_DONE))).toBe(true);
  });

  it("refuses the whole run, writing nothing, when the journal cannot be written", async () => {
    const { plan, ticked } = await renamePlan();
    fs.writeFileSync(journals, "not a folder");
    const before = fs.readFileSync(song());
    const run = await applyPlan([root], plan, ticked, backups, undefined, journals);
    expect(run.files.every((f) => !f.written && f.reason === "backupFailed")).toBe(true);
    expect(fs.readFileSync(song())).toEqual(before);
  });

  it("is not taken when the server did not record it, or when it names a file outside the workspace", async () => {
    const run = await stoppedRun();
    const [record] = fs.readdirSync(journals);
    fs.renameSync(path.join(journals, record), path.join(dir, "aside"));
    expect(await findJournal(journals, root)).toBeUndefined();
    // Recorded, but changed: its hash is no longer the one recorded.
    fs.renameSync(path.join(dir, "aside"), path.join(journals, record));
    const file = path.join(run.backupFolder!, JOURNAL);
    const journal = JSON.parse(fs.readFileSync(file, "utf8"));
    journal.songs[0].to = path.join(dir, "Elsewhere.pro");
    fs.writeFileSync(file, JSON.stringify(journal));
    expect(await findJournal(journals, root)).toBeUndefined();
    // Recorded under its own hash, and still naming a file outside the workspace.
    const forged = fs.readFileSync(file);
    fs.rmSync(path.join(journals, record));
    fs.writeFileSync(path.join(journals, sha256(forged)), JSON.stringify({ file }));
    expect(await findJournal(journals, root)).toBeUndefined();
  });

  it("is said to be in progress while another holds its lock", async () => {
    const run = await stoppedRun();
    const lock = await lockFile(path.join(run.backupFolder!, JOURNAL));
    try {
      expect(await findJournal(journals, root)).toMatchObject({ state: { kind: "inProgress" } });
    } finally {
      if ("release" in lock) await lock.release();
    }
  });
});

describe("a run stopped between its songs and its playlists", () => {
  it("is finished: the playlists written as journalled, backed up first, read back, and the journal closed", async () => {
    await stoppedRun();
    expect(entryPath()).toEqual({ old: true, renamed: false });
    const found = (await findJournal(journals, root))!;
    const recovered = await applyRecovery([root], found, new Map([[song(), "finish"]]), backups, journals);
    const playlists = recovered.files.find((f) => f.path === playlistsFile())!;
    expect(playlists).toMatchObject({ written: true });
    expect(fs.existsSync(playlists.backup!)).toBe(true);
    expect(entryPath()).toEqual({ old: false, renamed: true });
    expect(recovered.closed).toBe(closesAtOnce);
    expect(await findJournal(journals, root)).toBeUndefined();
  });

  it("is put back: the song at its old path with the bytes it has now, the playlists left as they are", async () => {
    await stoppedRun();
    const now = fs.readFileSync(renamed());
    const playlistsBefore = fs.readFileSync(playlistsFile());
    const found = (await findJournal(journals, root))!;
    const recovered = await applyRecovery([root], found, new Map([[song(), "putBack"]]), backups, journals);
    expect(recovered.files.find((f) => f.path === renamed())).toMatchObject({ written: true, renamedTo: song() });
    expect(fs.readFileSync(song())).toEqual(now);
    expect(fs.existsSync(renamed())).toBe(false);
    expect(fs.readFileSync(playlistsFile())).toEqual(playlistsBefore);
    expect(recovered.closed).toBe(closesAtOnce);
    expect(await findJournal(journals, root)).toBeUndefined();
  });

  it("leaves the playlists as they are where a song could not be put back, so the run can still be recovered", async () => {
    const alone = path.join(show, "Libraries", "Default", "Alone.pro");
    const lonely = path.join(show, "Libraries", "Default", "Lonely.pro");
    writePlaylists(show, { Sunday: [{ path: "Libraries/Default/Other.pro", recordedAt: show }, { path: "Libraries/Default/Alone.pro", recordedAt: show }] });
    await stoppedRun();
    const playlistsBefore = fs.readFileSync(playlistsFile());
    const found = (await findJournal(journals, root))!;
    expect(found.state).toMatchObject({ kind: "open", moved: [{ from: song() }, { from: alone }] });
    // Alone's old name taken as it is put back, after every check: its relocate fails.
    const link = fsp.link.bind(fsp);
    vi.spyOn(fsp, "link").mockImplementation(async (from, to) => {
      if (String(to) === alone) throw Object.assign(new Error("taken"), { code: "EEXIST" });
      return link(from, to);
    });
    const recovered = await applyRecovery([root], found, new Map([[song(), "finish"], [alone, "putBack"]]), backups, journals);
    vi.restoreAllMocks();
    expect(recovered.files.find((f) => f.path === lonely)).toMatchObject({ written: false });
    expect(recovered.files.find((f) => f.path === playlistsFile())).toMatchObject({ written: false, reason: "stale", detail: expect.stringContaining("Lonely.pro") });
    expect(recovered.closed).toBe(false);
    expect(fs.readFileSync(playlistsFile())).toEqual(playlistsBefore);
    expect((await findJournal(journals, root))?.state).toMatchObject({ kind: "open", moved: [{ from: song() }, { from: alone }] });
  });

  it("takes a song put back with the bytes written, which a rename can re-encode, as back where it was", async () => {
    const alone = path.join(show, "Libraries", "Default", "Alone.pro");
    const lonely = path.join(show, "Libraries", "Default", "Lonely.pro");
    writePlaylists(show, { Sunday: [{ path: "Libraries/Default/Other.pro", recordedAt: show }, { path: "Libraries/Default/Alone.pro", recordedAt: show }] });
    await stoppedRun();
    const found = (await findJournal(journals, root))!;
    // Alone put back as recovery puts it: the bytes now at its new path, at its old one; recorded as differing from the original.
    fs.renameSync(lonely, alone);
    const journal = { ...found.journal, songs: found.journal.songs.map((s) => (s.from === alone ? { ...s, original: "0".repeat(64) } : s)) };
    expect(await journalState(journal, found.backupFolder)).toMatchObject({ kind: "open", moved: [{ from: song() }] });
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)("says a song's folder that cannot be read changed, never that the song is gone or back", async () => {
    await stoppedRun();
    const found = (await findJournal(journals, root))!;
    const library = path.dirname(song());
    fs.chmodSync(library, 0o000);
    try {
      expect(await journalState(found.journal, found.backupFolder)).toMatchObject({ kind: "mismatch", why: [{ how: "changed" }] });
    } finally {
      fs.chmodSync(library, 0o755);
    }
  });

  it("writes nothing for a call cancelled while it waited", async () => {
    await stoppedRun();
    const playlistsBefore = fs.readFileSync(playlistsFile());
    const found = (await findJournal(journals, root))!;
    const controller = new AbortController();
    controller.abort();
    await expect(applyRecovery([root], found, new Map([[song(), "finish"]]), backups, journals, controller.signal)).rejects.toThrow(/cancelled/);
    expect(fs.readFileSync(playlistsFile())).toEqual(playlistsBefore);
    expect((await findJournal(journals, root))?.state.kind).toBe("open");
  });

  it("is neither recovered nor closed when a file it writes does not read back as written", async () => {
    await stoppedRun();
    const found = (await findJournal(journals, root))!;
    // The playlists put in place, then changed under the writer before it reads them back.
    const rename = fsp.rename.bind(fsp);
    vi.spyOn(fsp, "rename").mockImplementation(async (from, to) => {
      await rename(from, to);
      if (String(to) === playlistsFile()) fs.appendFileSync(playlistsFile(), "x");
    });
    const run = await applyRecovery([root], found, new Map([[song(), "finish"]]), backups, journals);
    vi.restoreAllMocks();
    expect(run.files.find((f) => f.path === playlistsFile())).toMatchObject({ written: true, reason: "readBackFailed" });
    expect(run).toMatchObject({ recovered: false, closed: false });
    expect(fs.existsSync(path.join(found.backupFolder, JOURNAL_DONE))).toBe(false);
    expect(await findJournal(journals, root)).toBeDefined();
  });

  it("writes nothing for a call cancelled while its backups were made, and says where they are", async () => {
    await stoppedRun();
    const found = (await findJournal(journals, root))!;
    const controller = new AbortController();
    // Cancelled once its backup folder is made: the backups go on, the writes must not.
    const mkdir = fsp.mkdir.bind(fsp);
    vi.spyOn(fsp, "mkdir").mockImplementation(async (dir, ...rest) => {
      const made = await mkdir(dir, ...(rest as [never]));
      if (String(dir).startsWith(backups) && String(dir) !== backups) controller.abort();
      return made;
    });
    const run = applyRecovery([root], found, new Map([[song(), "putBack"]]), backups, journals, controller.signal);
    await expect(run).rejects.toThrow(/cancelled.*backed up in/);
    vi.restoreAllMocks();
    expect(fs.existsSync(song())).toBe(false);
    expect(fs.existsSync(renamed())).toBe(true);
    expect(entryPath()).toEqual({ old: true, renamed: false });
    expect(await findJournal(journals, root)).toMatchObject({ state: { kind: "open" } });
  });

  it("writes nothing for a call cancelled while it waited in the queue behind another", async () => {
    await stoppedRun();
    const found = (await findJournal(journals, root))!;
    const controller = new AbortController();
    const first = applyRecovery([root], found, new Map([[song(), "putBack"]]), backups, journals);
    const second = applyRecovery([root], found, new Map([[song(), "finish"]]), backups, journals, controller.signal);
    // Cancelled while the first still runs: the second never reaches the disk.
    controller.abort();
    expect(await first).toMatchObject({ closed: closesAtOnce });
    await expect(second).rejects.toThrow(/cancelled/);
    expect(fs.existsSync(song())).toBe(true);
    expect(entryPath()).toEqual({ old: true, renamed: false });
  });

  it("offers neither once the playlists have changed since, naming the backup", async () => {
    const run = await stoppedRun();
    // ProPresenter saving its playlists again, as it does when it quits.
    fs.appendFileSync(playlistsFile(), Buffer.from([0]));
    const found = (await findJournal(journals, root))!;
    expect(found.state).toEqual({ kind: "mismatch", backup: run.backupFolder, why: [{ path: playlistsFile(), how: "changed" }] });
    await expect(applyRecovery([root], found, new Map([[song(), "finish"]]), backups, journals)).rejects.toThrow(/no longer/);
  });

  it("names the state where both the song's old and new files are there", async () => {
    await stoppedRun();
    const found = (await findJournal(journals, root))!;
    const original = fs.readFileSync(path.join(found.backupFolder, path.basename(show), "Libraries", "Default", "Other.pro"));
    fs.writeFileSync(song(), original);
    expect((await findJournal(journals, root))!.state).toMatchObject({ kind: "mismatch", why: [{ path: song(), how: "both" }] });
  });

  it("is refused, writing nothing, where a song moved is given no choice", async () => {
    await stoppedRun();
    const found = (await findJournal(journals, root))!;
    await expect(applyRecovery([root], found, new Map(), backups, journals)).rejects.toThrow(/choice/);
    expect(fs.existsSync(renamed())).toBe(true);
  });

  it("closes itself where no song's path changed after all", async () => {
    const run = await stoppedRun();
    fs.renameSync(renamed(), song());
    fs.writeFileSync(song(), fs.readFileSync(path.join(run.backupFolder!, path.basename(show), "Libraries", "Default", "Other.pro")));
    expect(await findJournal(journals, root)).toBeUndefined();
    expect(fs.existsSync(path.join(run.backupFolder!, JOURNAL_DONE))).toBe(true);
  });
});
