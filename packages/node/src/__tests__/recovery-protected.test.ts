import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { applyPlan, applyRecovery, everyChange, newPlan, type Plan } from "../edits";
import { sha256 } from "../hash";
import { closeSeen, findJournal, JOURNAL } from "../journal";
import { planFiles } from "../planning";
import { planPlaylists } from "../playlist-planning";
import { openRoots } from "../workspace";
import { backups, dir, journals, playlistsFile, renamed, root, show, song, stoppedRun } from "./journal-fixture";
import { writePlaylists } from "./songs";

/**
 * A run stopped half done (#189) kept protected, and never closed, while
 * what the disk says of it cannot be told: a file it recorded that cannot be
 * read now, a state that changed between the person being told and the
 * close, or a workspace whose folder has moved since.
 */

const apply = (plan: Plan, roots = [root]) => applyPlan(roots, plan, new Set(everyChange(plan).map(({ n }) => n)), backups, undefined, journals);
const addLonely = async (at = root) => newPlan([], undefined, Date.now(), await planPlaylists([at], at, { add: [{ playlist: "Sunday", song: "Libraries/Default/Lonely.pro" }] }, 1));

/** Every read of `file` failing as a disk error would, until the returned function is called. */
function unreadable(file: string): () => void {
  const open = fsp.open.bind(fsp);
  const spy = vi.spyOn(fsp, "open").mockImplementation(async (at, ...rest) => {
    if (String(at) === file) throw Object.assign(new Error("disk error"), { code: "EIO" });
    return open(at, ...(rest as [string]));
  });
  return () => spy.mockRestore();
}

describe("a run stopped half done, a song it moved unreadable for now", () => {
  it("refuses a plan writing its playlists, offers no mismatch, and is open again once the song reads", async () => {
    await stoppedRun();
    const plan = await addLonely();
    const restore = unreadable(renamed());
    const before = sha256(fs.readFileSync(playlistsFile()));
    try {
      await expect(apply(plan)).rejects.toThrow(/recorded these files.*Playlists\/Library.*cannot be read right now.*nothing was written.*Open the whole workspace/s);
      expect((await findJournal(journals, root))?.state.kind).not.toBe("mismatch");
    } finally {
      restore();
    }
    expect(sha256(fs.readFileSync(playlistsFile()))).toBe(before);
    expect((await findJournal(journals, root))?.state.kind).toBe("open");
  });
});

describe("a run that no longer matched when the person was told", () => {
  it("is not closed when it matches again by the time it would be", async () => {
    await stoppedRun();
    const bytes = fs.readFileSync(playlistsFile());
    writePlaylists(show, { Sunday: [{ path: "Libraries/Default/Other.pro", recordedAt: show }], Evening: [{ path: "Libraries/Default/Grace.pro", recordedAt: show }] });
    const found = (await findJournal(journals, root))!;
    expect(found.state.kind).toBe("mismatch");
    // Put back as it was while the person read what they were told.
    fs.writeFileSync(playlistsFile(), bytes);
    expect(await closeSeen(journals, found)).toBe(false);
    expect((await findJournal(journals, root))?.state.kind).toBe("open");
  });

  it("never closes one that can still be recovered", async () => {
    await stoppedRun();
    const found = (await findJournal(journals, root))!;
    expect(found.state.kind).toBe("open");
    expect(await closeSeen(journals, found)).toBe(false);
    expect((await findJournal(journals, root))?.state.kind).toBe("open");
  });

  it("is closed while it still reads as the person was told", async () => {
    await stoppedRun();
    writePlaylists(show, { Sunday: [{ path: "Libraries/Default/Other.pro", recordedAt: show }], Evening: [{ path: "Libraries/Default/Grace.pro", recordedAt: show }] });
    const found = (await findJournal(journals, root))!;
    expect(await closeSeen(journals, found)).toBe(true);
    expect(await findJournal(journals, root)).toBeUndefined();
  });
});

describe("a run stopped half done in a workspace whose folder has moved since", () => {
  it("refuses a plan writing its playlists at their new path, found by what they hold", async () => {
    await stoppedRun();
    const moved = path.join(dir, "Moved");
    fs.renameSync(show, moved);
    const [at] = (await openRoots([moved])) as [string];
    const playlists = path.join(moved, "Playlists", "Library");
    const before = sha256(fs.readFileSync(playlists));
    await expect(apply(await addLonely(at), [at])).rejects.toThrow(/A run stopped half done.*no longer there.*Playlists\/Library.*nothing was written/s);
    expect(sha256(fs.readFileSync(playlists))).toBe(before);
  });

  it("refuses a line edit to a song it moved, with only that song's library open", async () => {
    await stoppedRun();
    const moved = path.join(dir, "Moved");
    fs.renameSync(show, moved);
    const [library] = (await openRoots([path.join(moved, "Libraries", "Default")])) as [string];
    const grace = path.join(library, "Grace.pro");
    const before = sha256(fs.readFileSync(grace));
    const plan = newPlan(await planFiles([library], [{ path: "Grace.pro", boxIndex: 0, lineIndex: 0, text: "A tidier line" }], []));
    await expect(apply(plan, [library])).rejects.toThrow(/no longer there.*Grace\.pro.*nothing was written.*Open the whole workspace/s);
    expect(sha256(fs.readFileSync(grace))).toBe(before);
  });
});

describe("a workspace like one whose folder has moved since a run stopped there", () => {
  /** The stopped run's workspace moved away for good, and a workspace `other` holding a copy of its renamed song at `at`, and of its playlists unless told not to. */
  async function copyOfGrace(at: string, playlists = true) {
    const run = await stoppedRun();
    const grace = fs.readFileSync(renamed());
    const library = fs.readFileSync(playlistsFile());
    fs.renameSync(show, path.join(dir, "Gone"));
    const other = path.join(dir, "Other");
    fs.mkdirSync(path.dirname(path.join(other, at)), { recursive: true });
    fs.writeFileSync(path.join(other, at), grace);
    if (playlists) {
      fs.mkdirSync(path.join(other, "Playlists"), { recursive: true });
      fs.writeFileSync(path.join(other, "Playlists", "Library"), library);
    }
    const [root] = (await openRoots([other])) as [string];
    return { run, root, file: path.join(root, at) };
  }
  const tidy = async (root: string, at: string) => newPlan(await planFiles([root], [{ path: at, boxIndex: 0, lineIndex: 0, text: "A tidier line" }], []));

  it("writes a song holding what the run wrote, at its place, in a workspace whose playlists are not the run's", async () => {
    const { root, file } = await copyOfGrace("Libraries/Default/Grace.pro", false);
    const run = await apply(await tidy(root, "Libraries/Default/Grace.pro"), [root]);
    expect(run.files).toMatchObject([{ path: file, written: true }]);
  });

  it("refuses a song holding what the run wrote, at its place, while the workspace's playlists cannot be read", async () => {
    const { root, file } = await copyOfGrace("Libraries/Default/Grace.pro");
    const plan = await tidy(root, "Libraries/Default/Grace.pro");
    const restore = unreadable(path.join(root, "Playlists", "Library"));
    try {
      await expect(apply(plan, [root])).rejects.toThrow(/no longer there.*Grace\.pro.*nothing was written/s);
    } finally {
      restore();
    }
    expect(fs.readFileSync(file)).toEqual(fs.readFileSync(path.join(dir, "Gone", "Libraries", "Default", "Grace.pro")));
  });

  it("writes a song holding what the run wrote, at another place in the workspace", async () => {
    const { root, file } = await copyOfGrace("Libraries/Elsewhere/Grace.pro");
    const run = await apply(await tidy(root, "Libraries/Elsewhere/Grace.pro"), [root]);
    expect(run.files).toMatchObject([{ path: file, written: true }]);
  });

  it("refuses it at the same place, naming the journal to delete if that workspace is gone for good, and writes it once deleted", async () => {
    const { run, root, file } = await copyOfGrace("Libraries/Default/Grace.pro");
    const journal = path.join(run.backupFolder!, JOURNAL);
    const before = sha256(fs.readFileSync(file));
    const refused = apply(await tidy(root, "Libraries/Default/Grace.pro"), [root]);
    await expect(refused).rejects.toThrow(/no longer there.*Libraries\/Default\/Grace\.pro.*nothing was written/s);
    await expect(refused).rejects.toThrow(journal);
    expect(sha256(fs.readFileSync(file))).toBe(before);
    fs.rmSync(journal);
    const written = await apply(await tidy(root, "Libraries/Default/Grace.pro"), [root]);
    expect(written.files).toMatchObject([{ path: file, written: true }]);
    expect(fs.readdirSync(journals)).toEqual([]);
  });
});

describe("recovering a run a file of which cannot be read now", () => {
  it("writes nothing, saying the file cannot be read right now", async () => {
    await stoppedRun();
    const found = (await findJournal(journals, root))!;
    const restore = unreadable(renamed());
    try {
      await expect(applyRecovery([root], found, new Map([[song(), "finish"]]), backups, journals)).rejects.toThrow(/cannot be read right now/);
    } finally {
      restore();
    }
    expect((await findJournal(journals, root))?.state.kind).toBe("open");
  });
});
