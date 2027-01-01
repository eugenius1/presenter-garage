import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyPlan, everyChange, newPlan } from "../edits";
import { planFiles, type RequestedChange } from "../planning";
import { followsPlayed, pathsChanged, planPlaylists } from "../playlist-planning";
import { nextNumber } from "../plans";
import { readPresentationPlaylists } from "../playlists";
import { openRoots } from "../workspace";
import { findJournal } from "../journal";
import { writeLibrary, writePlaylists } from "./songs";

/**
 * The read-back made just after a song is written and before its playlists
 * are: a follow of the song's own file whose new path does not open the
 * file written leaves the playlists as they were. Only a change on disk
 * between the check made before the backups and the write could cause it,
 * so the read-back is made to say so here.
 */

vi.mock("../entry-rule", async (original) => ({
  ...(await original<typeof import("../entry-rule")>()),
  astrayAfter: vi.fn(async () => ["Sunday: Other (1)"]),
}));

let dir: string;
let show: string;

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-follows-astray-")));
  show = path.join(dir, "ProPresenter");
  writeLibrary(show, { "Libraries/Default/Other.pro": { name: "Other", groups: [{ name: "Verse", slides: [["Nothing like the others"]] }] } });
  writePlaylists(show, { Sunday: [{ path: "Libraries/Default/Other.pro", recordedAt: show }] });
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("a song's follows read back after it is written", () => {
  it("leave the playlists as they were where one does not open the song, said beside the rename", async () => {
    const [root] = await openRoots([show]);
    const read = (await readPresentationPlaylists(root!))!;
    const change = { path: "Libraries/Default/Other.pro", kind: "renamePresentation", name: "Grace" } as RequestedChange;
    const files = await planFiles([root!], [], [change], undefined, undefined, read.path);
    const follows = await followsPlayed(root!, read, pathsChanged(files));
    const playlists = await planPlaylists([root!], root!, {}, nextNumber(files), follows);
    const plan = newPlan(files, undefined, Date.now(), playlists);
    const before = fs.readFileSync(read.path);
    const journals = path.join(dir, "Journals");
    const run = await applyPlan([root!], plan, new Set(everyChange(plan).map(({ n }) => n)), path.join(dir, "Backups"), undefined, journals);
    expect(run.files).toEqual([
      expect.objectContaining({ path: expect.stringMatching(/Other\.pro$/), written: true, entriesBroken: true }),
      expect.objectContaining({ path: read.path, written: false, reason: "followsAstray", detail: "“Sunday: Other (1)”" }),
    ]);
    expect(fs.readFileSync(read.path)).toEqual(before);
    // Half done, as a run stopped between the two writes: left for a person to finish or put back (#189).
    expect((await findJournal(journals, root!))?.state).toMatchObject({ kind: "open" });
  });
});
