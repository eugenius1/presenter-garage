import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createI18n } from "@presenter-garage/core/i18n/core";
import { outcomeWhy } from "@presenter-garage/core/lib/outcomes";
import { applyPlan, everyChange, newPlan } from "../edits";
import { planFiles, type RequestedChange } from "../planning";
import { followsPlayed, pathsChanged, planPlaylists } from "../playlist-planning";
import { nextNumber } from "../plans";
import { readPresentationPlaylists } from "../playlists";
import { openRoots } from "../workspace";
import { writeLibrary, writePlaylists } from "./songs";

/**
 * The playlists written with a song's rename, their folder's flush failing:
 * written all the same, and said so (`notFlushed`), never passed over, since
 * a power cut could leave the entries on the song's old path.
 */

let dir: string;
let show: string;

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-playlists-flush-")));
  show = path.join(dir, "ProPresenter");
  writeLibrary(show, { "Libraries/Default/Other.pro": { name: "Other", groups: [{ name: "Verse", slides: [["Nothing like the others"]] }] } });
  writePlaylists(show, { Sunday: [{ path: "Libraries/Default/Other.pro", recordedAt: show }] });
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe.skipIf(process.platform === "win32")("the playlists written beside a renamed song", () => {
  it("are said not flushed where their folder's flush fails, written all the same, in either language", async () => {
    const [root] = await openRoots([show]);
    const read = (await readPresentationPlaylists(root!))!;
    const change = { path: "Libraries/Default/Other.pro", kind: "renamePresentation", name: "Grace" } as RequestedChange;
    const files = await planFiles([root!], [], [change], undefined, undefined, read.path);
    const follows = await followsPlayed(root!, read, pathsChanged(files));
    const playlists = await planPlaylists([root!], root!, {}, nextNumber(files), follows);
    const plan = newPlan(files, undefined, Date.now(), playlists);
    const open = fsp.open.bind(fsp);
    const folder = path.dirname(read.path);
    vi.spyOn(fsp, "open").mockImplementation(async (p, ...rest) => {
      const handle = await open(p, ...rest);
      if (String(p) === folder) handle.sync = async () => Promise.reject(Object.assign(new Error("io"), { code: "EIO" }));
      return handle;
    });
    const run = await applyPlan([root!], plan, new Set(everyChange(plan).map(({ n }) => n)), path.join(dir, "Backups"));
    const said = run.files.find((file) => file.path === read.path)!;
    expect(said).toMatchObject({ written: true, reason: "notFlushed" });
    expect(run.files.find((file) => file.path !== read.path)).toMatchObject({ written: true, renamedTo: expect.stringMatching(/Grace\.pro$/) });
    for (const lang of ["en", "fr"] as const) {
      const words = createI18n(lang).t.tools.presentations;
      expect(outcomeWhy({ refusals: words.refusals, entriesBroken: words.entriesBroken }, said)).toBe(words.refusals.notFlushed);
    }
  });
});
