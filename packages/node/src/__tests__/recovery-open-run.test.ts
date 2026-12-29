import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { applyPlan, everyChange, newPlan, type Plan } from "../edits";
import { sha256 } from "../hash";
import { findJournal } from "../journal";
import { planFiles } from "../planning";
import { planPlaylists } from "../playlist-planning";
import { backups, journals, playlistsFile, renamed, root, show, stoppedRun } from "./journal-fixture";

/**
 * A run stopped between its songs and its playlists (#189) protected from
 * any other apply until it is finished or put back: a plan confirmed after
 * the run stopped, by another call or the desktop app, would write over the
 * files its journal records, and the person could no longer recover it. Only
 * what touches those files is refused; anything else in the workspace is
 * still written.
 */

const lonely = () => path.join(show, "Libraries", "Default", "Lonely.pro");
const apply = (plan: Plan) => applyPlan([root], plan, new Set(everyChange(plan).map(({ n }) => n)), backups, undefined, journals);
const lineEdit = async (file: string) => newPlan(await planFiles([root], [{ path: path.relative(root, file), boxIndex: 0, lineIndex: 0, text: "A tidier line" }], []));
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

  it("still writes a plan that touches none of its files, the run still there to be recovered", async () => {
    await stoppedRun();
    const run = await apply(await lineEdit(lonely()));
    expect(run.files).toMatchObject([{ path: lonely(), written: true }]);
    expect(fs.readFileSync(lonely()).toString("latin1")).toContain("A tidier line");
    expect((await findJournal(journals, root))?.state.kind).toBe("open");
  });
});
