import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { applyPlan, everyChange, newPlan, type Plan } from "../edits";
import { sha256 } from "../hash";
import { closeSeen, findJournal } from "../journal";
import { planPlaylists } from "../playlist-planning";
import { openRoots } from "../workspace";
import { backups, dir, journals, playlistsFile, renamed, root, show, stoppedRun } from "./journal-fixture";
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
      await expect(apply(plan)).rejects.toThrow(/recorded these files.*Playlists\/Library.*cannot be read right now.*nothing was written/s);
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
});
