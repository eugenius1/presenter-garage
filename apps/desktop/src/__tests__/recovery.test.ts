import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { NativeStoppedRun } from "@presenter-garage/core/lib/desktop";
import { findJournal } from "@presenter-garage/node/journal";
import { lockFile } from "@presenter-garage/node/file-lock";
import { sha256 } from "@presenter-garage/node/hash";
import { backups, closesAtOnce, dir, entryPath, journals, playlistsFile, renamed, root, show, song, stoppedRun } from "@presenter-garage/node/__tests__/journal-fixture";
import { createHandlers } from "../handlers";

/**
 * A run stopped between renaming a song and writing the playlist entries
 * following it (#189), as the desktop app offers it: found in the folder
 * open, shown song by song, and recovered as the person chose, only for the
 * run the page was shown, in the folder still open, with exactly its songs,
 * and only while the disk reads as it did then (AGENTS.md's guard 3).
 * Writing is `applyRecovery()`'s, whose own guards `packages/node` tests.
 */

// Whether ProPresenter runs on the computer the suite runs on is no part of these tests.
vi.mock("@presenter-garage/node/propresenter-running", async (original) => ({
  ...(await original<typeof import("@presenter-garage/node/propresenter-running")>()),
  propresenterRunning: async () => false,
}));

const shownFolders: string[] = [];
let showFolder: ReturnType<typeof vi.fn<(dir: string) => Promise<void>>>;

function make() {
  showFolder = vi.fn(async (_dir: string) => undefined);
  return createHandlers({
    chooseFolder: async () => shownFolders.shift(),
    showFolder,
    stateFile: path.join(dir, "state.json"),
    backupDir: backups,
    journalsDir: journals,
    workspacesDir: path.join(dir, "Workspaces"),
    rulesDirs: [path.join(dir, "Rules")],
  });
}

/** The stopped run's disk, to check nothing of it changed: each song's bytes at both its paths, and the playlists'. */
const bytesAt = (file: string) => (fs.existsSync(file) ? sha256(fs.readFileSync(file)) : undefined);
const disk = () => ({ song: bytesAt(song()), renamed: bytesAt(renamed()), playlists: bytesAt(playlistsFile()) });

/** A run stopped half done, the folder holding it opened in the app, and what the app shows of it. */
async function opened() {
  await stoppedRun();
  const bridge = make();
  shownFolders.push(show);
  await bridge.pickFolder();
  const run = (await bridge.stoppedRun())!;
  return { bridge, run };
}

const journalOf = (run: NativeStoppedRun | null) => (run && "journal" in run ? run.journal : "");

describe("a stopped run, as the app shows it", () => {
  it("is none with no folder open, and none in a folder with no run stopped", async () => {
    const bridge = make();
    expect(await bridge.stoppedRun()).toBeNull();
    shownFolders.push(show);
    await bridge.pickFolder();
    expect(await bridge.stoppedRun()).toBeNull();
  });

  it("names each song moved by its paths in the folder, the entries finishing writes, and nothing chosen", async () => {
    const { run } = await opened();
    expect(run).toMatchObject({
      kind: "open",
      songs: [{ from: "Libraries/Default/Other.pro", to: "Libraries/Default/Grace.pro", entries: [{ view: expect.anything() }] }],
      chosen: {},
    });
    // The journal's own number, which a choice is sent back under.
    const found = (await findJournal(journals, root))!;
    expect(run.kind === "open" && run.songs.map((s) => s.n)).toEqual(found.state.kind === "open" && found.state.moved.map((s) => s.n));
  });

  it("is said to be under way, with nothing to choose, while another process holds its journal", async () => {
    await stoppedRun();
    const found = (await findJournal(journals, root))!;
    const lock = await lockFile(found.file);
    try {
      const bridge = make();
      shownFolders.push(show);
      await bridge.pickFolder();
      expect(await bridge.stoppedRun()).toEqual({ kind: "inProgress" });
    } finally {
      if ("release" in lock) await lock.release();
    }
  });
});

describe("a stopped run, recovered as the person chose", () => {
  it("is finished: the entries follow the song, backed up first, and nothing is left to offer", async () => {
    const { bridge, run } = await opened();
    const [one] = run.kind === "open" ? run.songs : [];
    const recovered = await bridge.recover(journalOf(run), { [one.n]: "finish" });
    expect(recovered).toMatchObject({ recovered: true, files: [{ path: playlistsFile(), written: true }] });
    expect(fs.existsSync(recovered.files[0].backup!)).toBe(true);
    expect(entryPath()).toEqual({ old: false, renamed: true });
    if (closesAtOnce) expect(await bridge.stoppedRun()).toBeNull();
    // Its backups are a folder this app made, which it may show.
    await bridge.showBackups(recovered.backupFolder!);
    expect(showFolder).toHaveBeenCalledWith(recovered.backupFolder);
  });

  it("is put back: the song at its old path, the playlists as they were", async () => {
    const { bridge, run } = await opened();
    const playlists = fs.readFileSync(playlistsFile());
    const [one] = run.kind === "open" ? run.songs : [];
    const recovered = await bridge.recover(journalOf(run), { [one.n]: "putBack" });
    expect(recovered).toMatchObject({ recovered: true, files: [{ path: renamed(), written: true, renamedTo: song() }] });
    // The folder as it is listed now, for the page to read again: the song under its old name, not its new.
    expect(recovered.folder?.files.map((f) => f.relative)).toContain("Libraries/Default/Other.pro");
    expect(recovered.folder?.files.map((f) => f.relative)).not.toContain("Libraries/Default/Grace.pro");
    expect(fs.existsSync(song())).toBe(true);
    expect(fs.existsSync(renamed())).toBe(false);
    expect(fs.readFileSync(playlistsFile())).toEqual(playlists);
  });

  it("writes nothing for a run the page was not shown, or not shown last", async () => {
    await stoppedRun();
    const bridge = make();
    shownFolders.push(show);
    await bridge.pickFolder();
    const found = (await findJournal(journals, root))!;
    const before = disk();
    const n = found.state.kind === "open" ? found.state.moved[0].n : -1;
    await expect(bridge.recover(found.hash, { [n]: "finish" })).rejects.toThrow(/not the one shown/);
    const run = await bridge.stoppedRun();
    await expect(bridge.recover("0".repeat(64), { [n]: "finish" })).rejects.toThrow(/not the one shown/);
    expect(journalOf(run)).toBe(found.hash);
    expect(disk()).toEqual(before);
  });

  it("writes nothing unless every song shown, and only those, is given finish or put back", async () => {
    const { bridge, run } = await opened();
    const [one] = run.kind === "open" ? run.songs : [];
    const before = disk();
    for (const choices of [{}, { [one.n]: "finish", [one.n + 100]: "finish" }, { [one.n]: "both" }, { [one.n]: null }, ["finish"], null, "finish"]) {
      await expect(bridge.recover(journalOf(run), choices as never)).rejects.toThrow(/finish or put back|choice/);
    }
    await expect(bridge.recover(42 as never, { [one.n]: "finish" })).rejects.toThrow();
    expect(disk()).toEqual(before);
    // Still offered as it was: nothing refused here used it up.
    expect(await bridge.stoppedRun()).toEqual(run);
  });

  it("writes nothing once the folder shown was closed, until the run is shown again, even in the same folder opened again", async () => {
    const { bridge, run } = await opened();
    const [one] = run.kind === "open" ? run.songs : [];
    const elsewhere = path.join(dir, "Elsewhere");
    fs.mkdirSync(elsewhere);
    shownFolders.push(elsewhere, show);
    await bridge.pickFolder();
    await bridge.pickFolder();
    const before = disk();
    await expect(bridge.recover(journalOf(run), { [one.n]: "finish" })).rejects.toThrow(/not the one shown/);
    expect(disk()).toEqual(before);
    const again = await bridge.stoppedRun();
    expect(journalOf(again)).toBe(journalOf(run));
    await expect(bridge.recover(journalOf(again), { [one.n]: "finish" })).resolves.toMatchObject({ recovered: true });
  });

  it("writes nothing once the disk no longer reads as it was shown", async () => {
    const { bridge, run } = await opened();
    const [one] = run.kind === "open" ? run.songs : [];
    // Put back by hand since the page showed it.
    fs.renameSync(renamed(), song());
    const before = disk();
    const outcome = await bridge.recover(journalOf(run), { [one.n]: "finish" });
    expect(outcome).toMatchObject({ files: [], refused: { code: "failed", detail: expect.stringMatching(/no longer match/) } });
    expect(disk()).toEqual(before);
  });
});

describe("a stopped run whose files no longer match it", () => {
  it("says which files and where its backups are, offers nothing, and is closed once the person has seen it", async () => {
    await stoppedRun();
    fs.appendFileSync(renamed(), "saved again");
    const bridge = make();
    shownFolders.push(show);
    await bridge.pickFolder();
    const run = (await bridge.stoppedRun())!;
    expect(run).toMatchObject({ kind: "mismatch", why: [{ path: "Libraries/Default/Grace.pro", how: "changed" }] });
    const backup = run.kind === "mismatch" ? run.backup : "";
    await bridge.showBackups(backup);
    expect(showFolder).toHaveBeenCalledWith(backup);
    const before = disk();
    await expect(bridge.recover(journalOf(run), { 0: "finish" })).rejects.toThrow(/not the one shown/);
    expect(disk()).toEqual(before);
    await bridge.closeStoppedRun(journalOf(run));
    expect(await bridge.stoppedRun()).toBeNull();
    expect(disk()).toEqual(before);
  });

  it("is not closed once it reads otherwise than it was shown, nor a run shown as open", async () => {
    const { bridge, run } = await opened();
    await expect(bridge.closeStoppedRun(journalOf(run))).rejects.toThrow(/not the one shown/);
    fs.appendFileSync(renamed(), "saved again");
    const mismatch = await bridge.stoppedRun();
    fs.rmSync(renamed());
    await expect(bridge.closeStoppedRun(journalOf(mismatch))).rejects.toThrow(/reads differently now/);
    expect(await bridge.stoppedRun()).toMatchObject({ kind: "mismatch", why: [{ how: "gone" }] });
  });

  it("opens its backup folder only while it is a folder holding the run's journal", async () => {
    await stoppedRun();
    fs.appendFileSync(renamed(), "saved again");
    const bridge = make();
    shownFolders.push(show);
    await bridge.pickFolder();
    const run = await bridge.stoppedRun();
    const backup = run?.kind === "mismatch" ? run.backup : "";
    fs.rmSync(backup, { recursive: true });
    fs.writeFileSync(backup, "not a folder");
    await expect(bridge.showBackups(backup)).rejects.toThrow();
    expect(showFolder).not.toHaveBeenCalled();
  });

  it("does not open its backup folder once the run's journal has left it", async () => {
    await stoppedRun();
    fs.appendFileSync(renamed(), "saved again");
    const bridge = make();
    shownFolders.push(show);
    await bridge.pickFolder();
    const run = await bridge.stoppedRun();
    const backup = run?.kind === "mismatch" ? run.backup : "";
    fs.rmSync(path.join(backup, "journal.json"));
    await expect(bridge.showBackups(backup)).rejects.toThrow(/journal/);
    expect(showFolder).not.toHaveBeenCalled();
  });
});
