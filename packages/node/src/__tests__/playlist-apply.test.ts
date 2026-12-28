import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decodePlaylistsDocument } from "@presenter-garage/core/lib/playlists";
import { encodeDocument } from "@presenter-garage/core/lib/decode";
import { rawItems } from "@presenter-garage/core/lib/model";
import { rawNode } from "@presenter-garage/core/lib/playlist-kinds/shared";
import { playlistDocumentFromDatabase } from "@presenter-garage/core/lib/database";
import { workspacePlaylists, workspacePresentation } from "@presenter-garage/core/lib/__tests__/database-fixtures";
import { document, SUNDAY, LATER } from "@presenter-garage/core/lib/__tests__/playlist-fixtures";
import { applyPlan, newPlan } from "../edits";
import { openRoots } from "../workspace";
import { planPlaylists, type PlaylistAsks } from "../playlist-planning";
import { sqlite, storeOf } from "./database-db";
import { createWritableWorkspace, DAWN, documentOf, mediaBin, putMediaBin, putPlaylistLibrary, putPresentation, replaceMediaBin, replacePresentation } from "./database-writable";
import { decodePresentation, encodePresentation } from "@presenter-garage/core/lib/presentation";
import { proFile, writeLibrary, writePlaylists, type SongSpec } from "./songs";

/**
 * Playlist changes written through `applyPlan()`, the one write path: a
 * folder of `.pro` files' `Playlists/Library`, refused if ProPresenter
 * runs as the run starts, and a ProPresenter 22 workspace's playlist library, inside the
 * store's lock beside its presentations. Synthetic files only.
 */

const running = vi.hoisted(() => ({ now: false as boolean | "unknown" }));
vi.mock("../propresenter-running", () => ({
  propresenterRunning: async () => {
    if (running.now === "unknown") throw new Error("no process list");
    return running.now;
  },
  isProPresenter: () => false,
}));

/** Something to do once `documentAt()` has answered for a path, as the store changes between a read and the lock. */
const found = vi.hoisted(() => ({ then: undefined as ((p: string) => void) | undefined }));
vi.mock("../database", async (original) => {
  const actual = await original<typeof import("../database")>();
  return {
    ...actual,
    documentAt: async (p: string) => {
      const answer = await actual.documentAt(p);
      found.then?.(p);
      return answer;
    },
  };
});

const SONG: SongSpec = { name: "Amazing Grace", groups: [{ name: "Verse 1", slides: [["Amazing grace"]] }] };

let tmp: string;
beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "playlist-apply-")));
  running.now = false;
});
afterEach(() => {
  found.then = undefined;
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** Plan `asks` in `root` and apply every change of it, as a person who left every box ticked. */
async function planAndApply(root: string, asks: PlaylistAsks, ticked?: (n: number[]) => number[]) {
  const [real] = await openRoots([root]);
  const playlists = await planPlaylists([real], real, asks, 1);
  const plan = newPlan([], undefined, Date.now(), playlists);
  const all = playlists.changes.map(({ n }) => n);
  const backups = path.join(tmp, "backups");
  fs.mkdirSync(backups, { recursive: true });
  return { run: await applyPlan([real], plan, new Set(ticked ? ticked(all) : all), backups), playlists };
}

/** Plan `asks` in `root`, let `meanwhile` change the workspace, then apply every change of the plan. */
async function planChangeApply(root: string, asks: PlaylistAsks, meanwhile: () => void) {
  const [real] = await openRoots([root]);
  const playlists = await planPlaylists([real], real, asks, 1);
  meanwhile();
  const backups = path.join(tmp, "backups");
  fs.mkdirSync(backups, { recursive: true });
  return applyPlan([real], newPlan([], undefined, Date.now(), playlists), new Set(playlists.changes.map(({ n }) => n)), backups);
}

const names = (message: any, uuid: string) => rawItems(rawNode(message, uuid)).map((item: any) => item.name);

describe("playlist changes in a folder of .pro files", () => {
  function show() {
    const dir = path.join(tmp, "ProPresenter");
    writeLibrary(dir, { "Libraries/Default/Amazing Grace.pro": SONG });
    writePlaylists(dir, { "Services / Sunday": [{ path: "Libraries/Default/Amazing Grace.pro" }], Later: [] });
    return dir;
  }
  const read = (dir: string) => decodePlaylistsDocument(fs.readFileSync(path.join(dir, "Playlists", "Library")));

  it("writes the changes chosen, after backing the file up", async () => {
    const dir = show();
    const { run } = await planAndApply(dir, {
      add: [{ playlist: "Later", header: "Welcome" }],
      move: [{ playlist: "Services / Sunday", at: 0, name: "Amazing Grace", to: "Later" }],
    });
    expect(run.files).toEqual([expect.objectContaining({ name: "Playlists", written: true })]);
    const message = read(dir);
    const later = message.root_node.playlists.playlists.find((p: any) => p.name === "Later");
    expect(rawItems(later).map((item: any) => item.name)).toEqual(["Welcome", "Amazing Grace"]);
    expect(fs.readdirSync(run.backupFolder!, { recursive: true }).some((f) => String(f).endsWith("Library"))).toBe(true);
  });

  it("writes a playlist made, one renamed, an entry taken out and one rearranged, in one run", async () => {
    const dir = path.join(tmp, "ProPresenter");
    writeLibrary(dir, { "Libraries/Default/Amazing Grace.pro": SONG });
    const song = path.join(dir, "Libraries", "Default", "Amazing Grace.pro");
    const arranged: any = decodePresentation(fs.readFileSync(song));
    arranged.arrangements = [{ uuid: { string: "EEEEEEEE-0000-4000-8000-000000000001" }, name: "Short" }];
    fs.writeFileSync(song, encodePresentation(arranged));
    const entry = { path: "Libraries/Default/Amazing Grace.pro" };
    writePlaylists(dir, { "Services / Sunday": [entry, entry], Later: [], Old: [] });
    const { run } = await planAndApply(dir, {
      create: [{ playlist: "Evening" }],
      rename: [{ playlist: "Old", name: "Earlier" }],
      remove: [{ playlist: "Services / Sunday", at: 0, name: "Amazing Grace" }],
      arrange: [{ playlist: "Services / Sunday", at: 1, name: "Amazing Grace", arrangement: "Short" }],
    });
    expect(run.files).toEqual([expect.objectContaining({ name: "Playlists", written: true })]);
    const top = read(dir).root_node.playlists.playlists;
    expect(top.map((p: any) => p.name)).toEqual(["Services", "Later", "Earlier", "Evening"]);
    expect(rawItems(top[3])).toEqual([]);
    // The first entry gone; the second, the one left, playing the arrangement chosen.
    const sunday = rawItems(top[0].playlists.playlists[0]);
    expect(sunday.map((item: any) => [item.name, item.presentation.arrangement?.string, item.presentation.arrangement_name])).toEqual([
      ["Amazing Grace", "EEEEEEEE-0000-4000-8000-000000000001", "Short"],
    ]);
  });

  it("refuses while ProPresenter runs, writing nothing", async () => {
    const dir = show();
    const before = fs.readFileSync(path.join(dir, "Playlists", "Library"));
    running.now = true;
    const { run } = await planAndApply(dir, { add: [{ playlist: "Later", header: "Welcome" }] });
    expect(run.files).toEqual([expect.objectContaining({ written: false, reason: "propresenterRunning" })]);
    expect(fs.readFileSync(path.join(dir, "Playlists", "Library"))).toEqual(before);
    running.now = "unknown";
    const unknown = await planAndApply(dir, { add: [{ playlist: "Later", header: "Welcome" }] });
    expect(unknown.run.files).toEqual([expect.objectContaining({ written: false, reason: "propresenterRunning", detail: expect.stringMatching(/could not be told: no process list/) })]);
  });

  it("refuses a playlist document gone since the plan", async () => {
    const dir = show();
    const [real] = await openRoots([dir]);
    const playlists = await planPlaylists([real], real, { add: [{ playlist: "Later", header: "Welcome" }] }, 1);
    fs.rmSync(path.join(dir, "Playlists", "Library"));
    const backups = path.join(tmp, "backups");
    fs.mkdirSync(backups);
    const run = await applyPlan([real], newPlan([], undefined, Date.now(), playlists), new Set([1]), backups);
    expect(run.files).toEqual([expect.objectContaining({ written: false, reason: "unreadable" })]);
  });

  it("refuses a change whose playlist the person no longer has as they saw it", async () => {
    const dir = show();
    const [real] = await openRoots([dir]);
    const playlists = await planPlaylists([real], real, { add: [{ playlist: "Later", header: "Welcome" }] }, 1);
    // ProPresenter changes the playlist after the plan.
    writePlaylists(dir, { "Services / Sunday": [], Later: [{ path: "Libraries/Default/Amazing Grace.pro" }] });
    const backups = path.join(tmp, "backups");
    fs.mkdirSync(backups);
    const run = await applyPlan([real], newPlan([], undefined, Date.now(), playlists), new Set([1]), backups);
    expect(run.files).toEqual([expect.objectContaining({ written: false })]);
  });

  it("refuses a change left ticked when one it needs was unticked", async () => {
    const dir = show();
    const { run } = await planAndApply(
      dir,
      { create: [{ playlist: "Evening" }], add: [{ playlist: "Evening", header: "Welcome" }] },
      (all) => all.slice(1)
    );
    expect(run.files).toEqual([expect.objectContaining({ written: false, reason: "needsChange" })]);
  });

  it("leaves out only the change whose playlist's creation was unticked, writing the others", async () => {
    const dir = show();
    const { run } = await planAndApply(
      dir,
      { create: [{ playlist: "Evening" }], add: [{ playlist: "Evening", header: "Welcome" }, { playlist: "Later", header: "Notes" }] },
      (all) => all.slice(1)
    );
    expect(run.files).toEqual([expect.objectContaining({ written: true, structural: 1, detail: "change 2 not written: it needs change 1, left unticked" })]);
    const top = read(dir).root_node.playlists.playlists;
    expect(top.map((p: any) => p.name)).not.toContain("Evening");
    expect(rawItems(top.find((p: any) => p.name === "Later")).map((item: any) => item.name)).toEqual(["Notes"]);
  });

  it("refuses a song gone since the plan, or no longer holding the arrangement planned", async () => {
    const dir = show();
    const song = path.join(dir, "Libraries", "Default", "Amazing Grace.pro");
    const gone = await planChangeApply(dir, { add: [{ playlist: "Later", song: "Libraries/Default/Amazing Grace.pro" }] }, () => fs.rmSync(song));
    expect(gone.files).toEqual([expect.objectContaining({ written: false, reason: "stale", detail: expect.stringMatching(/no longer there/) })]);

    const arranged: any = decodePresentation(proFile(SONG));
    arranged.arrangements = [{ uuid: { string: "EEEEEEEE-0000-4000-8000-000000000001" }, name: "Short" }];
    fs.writeFileSync(song, encodePresentation(arranged));
    const before = fs.readFileSync(path.join(dir, "Playlists", "Library"));
    const unarranged = await planChangeApply(dir, { add: [{ playlist: "Later", song: "Libraries/Default/Amazing Grace.pro", arrangement: "Short" }] }, () =>
      fs.writeFileSync(song, encodePresentation({ ...arranged, arrangements: [] }))
    );
    expect(unarranged.files).toEqual([expect.objectContaining({ written: false, reason: "stale", detail: expect.stringMatching(/arrangement planned/) })]);
    expect(fs.readFileSync(path.join(dir, "Playlists", "Library"))).toEqual(before);
  });

  it("refuses as stale another presentation put at a song's path since the plan, its arrangements the same, but not the song itself", async () => {
    const dir = show();
    const song = path.join(dir, "Libraries", "Default", "Amazing Grace.pro");
    // A uuid with letters, so its case can differ.
    const planned: any = { ...decodePresentation(fs.readFileSync(song)), uuid: { string: "ABCDEF01-0000-4000-8000-000000000003" } };
    fs.writeFileSync(song, encodePresentation(planned));
    // Its own arrangement chosen, which any presentation at that path would have.
    const add = { add: [{ playlist: "Later", song: "Libraries/Default/Amazing Grace.pro" }] };
    const before = fs.readFileSync(path.join(dir, "Playlists", "Library"));
    const other = await planChangeApply(dir, add, () => fs.writeFileSync(song, encodePresentation({ ...planned, uuid: { string: "DDDDDDDD-0000-4000-8000-000000000001" } })));
    expect(other.files).toEqual([expect.objectContaining({ written: false, reason: "stale", detail: expect.stringMatching(/another presentation is at that path now/) })]);
    expect(fs.readFileSync(path.join(dir, "Playlists", "Library"))).toEqual(before);

    // One put there with no uuid is not the song either.
    const { uuid: _, ...bare } = planned;
    const taken = await planChangeApply(dir, add, () => fs.writeFileSync(song, encodePresentation(bare)));
    expect(taken.files).toEqual([expect.objectContaining({ written: false, reason: "stale", detail: expect.stringMatching(/another presentation/) })]);
    // And a song with none is refused at plan time: two such could not be told apart at apply.
    const [real] = await openRoots([dir]);
    await expect(planPlaylists([real], real, add, 1)).rejects.toThrow(/Amazing Grace\.pro has no uuid, so a playlist entry for it could not be checked at apply as the same song\. Nothing was planned\./);
    fs.writeFileSync(song, encodePresentation(planned));

    // The song itself, its uuid in another case, is still the song.
    const same = await planChangeApply(dir, add, () => fs.writeFileSync(song, encodePresentation({ ...planned, uuid: { string: planned.uuid.string.toLowerCase() } })));
    expect(same.files).toEqual([expect.objectContaining({ written: true })]);
  });

  it("refuses as stale an entry repointed from a missing song that is back since the plan, writing it otherwise", async () => {
    const dir = path.join(tmp, "ProPresenter");
    writeLibrary(dir, { "Libraries/Default/Amazing Grace.pro": SONG });
    writePlaylists(dir, { Sunday: [{ path: "Libraries/Default/Gone.pro" }] });
    const point = { point: [{ playlist: "Sunday", at: 0, name: "Gone", song: "Libraries/Default/Amazing Grace.pro" }] };
    const before = fs.readFileSync(path.join(dir, "Playlists", "Library"));
    const restored = await planChangeApply(dir, point, () => writeLibrary(dir, { "Libraries/Default/Gone.pro": { ...SONG, name: "Gone" } }));
    expect(restored.files).toEqual([expect.objectContaining({ written: false, reason: "stale", detail: expect.stringMatching(/Gone\.pro: no longer missing/) })]);
    expect(fs.readFileSync(path.join(dir, "Playlists", "Library"))).toEqual(before);

    fs.rmSync(path.join(dir, "Libraries", "Default", "Gone.pro"));
    const { run } = await planAndApply(dir, point);
    expect(run.files).toEqual([expect.objectContaining({ written: true })]);
    expect(rawItems(read(dir).root_node.playlists.playlists[0]).map((item: any) => item.name)).toEqual(["Amazing Grace"]);
  });

  it("leaves out a rename taking a name a rename left unticked would free, and every change that needs it", async () => {
    const dir = path.join(tmp, "ProPresenter");
    writeLibrary(dir, { "Libraries/Default/Amazing Grace.pro": SONG });
    writePlaylists(dir, { A: [], B: [], X: [], Later: [] });
    // A to C frees A for B, which frees B for X; a header into Later needs none of them.
    const asks = { rename: [{ playlist: "A", name: "C" }, { playlist: "B", name: "a" }, { playlist: "X", name: "B" }], add: [{ playlist: "Later", header: "Notes" }] };
    const { run, playlists } = await planAndApply(dir, asks, (all) => all.slice(1));
    expect(playlists.changes.map(({ n, needs }) => [n, needs])).toEqual([
      [1, undefined],
      [2, [1]],
      [3, [2]],
      [4, undefined],
    ]);
    expect(run.files).toEqual([expect.objectContaining({ written: true, structural: 1, detail: "change 2 not written: it needs change 1, left unticked; change 3 not written: it needs change 2, left out" })]);
    const top = read(dir).root_node.playlists.playlists;
    expect(top.map((p: any) => p.name)).toEqual(["A", "B", "X", "Later"]);
    expect(rawItems(top[3]).map((item: any) => item.name)).toEqual(["Notes"]);
  });
});

describe.skipIf(!sqlite)("playlist changes in a ProPresenter 22 workspace", () => {
  function workspace() {
    const root = createWritableWorkspace(tmp);
    putPresentation(root, "Amazing Grace", workspacePresentation(proFile(SONG)));
    putPlaylistLibrary(root, workspacePlaylists(document()));
    return root;
  }
  function stored(root: string) {
    const db = new sqlite!.DatabaseSync(storeOf(root), { readOnly: true });
    const row = db.prepare("SELECT snapshot FROM workspace_streams WHERE kind = 'PlaylistLibrary'").get() as { snapshot: Uint8Array };
    db.close();
    const doc = documentOf({});
    doc.import(row.snapshot);
    return playlistDocumentFromDatabase((doc.toJSON() as { root: unknown }).root).message;
  }

  it("writes the changes in the store, read back as planned", async () => {
    const root = workspace();
    const { run } = await planAndApply(root, {
      add: [{ playlist: "Later", song: "Libraries/Default/Amazing Grace.pro" }],
      move: [{ playlist: "Services / Sunday", at: 0, name: "Welcome", to: "Later" }],
    });
    expect(run.files).toEqual([expect.objectContaining({ name: "Playlists", written: true })]);
    const message = stored(root);
    expect(names(message, LATER)).toEqual(["Amazing Grace", "Welcome"]);
    expect(names(message, SUNDAY)).toEqual(["Be Thou My Vision"]);
  });

  it("writes a playlist made, one renamed, an entry taken out and one rearranged, in one run, read back from the store", async () => {
    const root = workspace();
    const arranged: any = decodePresentation(proFile(SONG));
    arranged.arrangements = [{ uuid: { string: "EEEEEEEE-0000-4000-8000-000000000001" }, name: "Short" }];
    putPresentation(root, "Be Thou My Vision", workspacePresentation(encodePresentation(arranged)), { library: "Songs" });
    const { run } = await planAndApply(root, {
      create: [{ playlist: "Evening" }],
      rename: [{ playlist: "Later", name: "Afterwards" }],
      remove: [{ playlist: "Services / Sunday", at: 0, name: "Welcome" }],
      arrange: [{ playlist: "Services / Sunday", at: 1, name: "Be Thou My Vision", arrangement: "Short" }],
    });
    expect(run.files).toEqual([expect.objectContaining({ name: "Playlists", written: true })]);
    const top = stored(root).root_node.playlists.playlists;
    expect(top.map((p: any) => p.name)).toEqual(["Services", "Afterwards", "Evening"]);
    expect(top[1].uuid.string.toUpperCase()).toBe(LATER);
    expect(rawItems(top[2])).toEqual([]);
    // Welcome gone; the song left playing the arrangement chosen as ProPresenter 22 writes one: its uuid alone, in upper case, its name "".
    const sunday = rawItems(top[0].playlists.playlists[0]);
    expect(sunday.map((item: any) => [item.name, item.presentation.arrangement?.string, item.presentation.arrangement_name ?? ""])).toEqual([
      ["Be Thou My Vision", "EEEEEEEE-0000-4000-8000-000000000001", ""],
    ]);
  });

  it("refuses, inside the store's lock, a song whose document is gone since the plan", async () => {
    const root = workspace();
    const run = await planChangeApply(root, { add: [{ playlist: "Later", song: "Libraries/Default/Amazing Grace.pro" }] }, () => {
      const db = new sqlite!.DatabaseSync(storeOf(root));
      db.prepare("UPDATE workspace_streams SET availability = 1 WHERE kind = 'Presentation'").run();
      db.close();
    });
    expect(run.files).toEqual([expect.objectContaining({ name: "Playlists", written: false, reason: "stale" })]);
    expect(names(stored(root), LATER)).toEqual([]);
  });

  it("refuses as stale, inside the store's lock, another presentation put in a song's document since the plan, its own arrangement chosen", async () => {
    const root = workspace();
    const before = stored(root);
    const run = await planChangeApply(root, { add: [{ playlist: "Later", song: "Libraries/Default/Amazing Grace.pro" }] }, () =>
      replacePresentation(root, "Default/Amazing Grace", workspacePresentation(proFile({ ...SONG, uuid: "DDDDDDDD-0000-4000-8000-000000000001" })))
    );
    expect(run.files).toEqual([expect.objectContaining({ name: "Playlists", written: false, reason: "stale" })]);
    expect(stored(root)).toEqual(before);

    // The song itself, its uuid in another case, is still the song.
    const own = "dddddddd-0000-4000-8000-000000000002";
    replacePresentation(root, "Default/Amazing Grace", workspacePresentation(proFile({ ...SONG, uuid: own.toUpperCase() })));
    const same = await planChangeApply(root, { add: [{ playlist: "Later", song: "Libraries/Default/Amazing Grace.pro" }] }, () =>
      replacePresentation(root, "Default/Amazing Grace", workspacePresentation(proFile({ ...SONG, uuid: own })))
    );
    expect(same.files).toEqual([expect.objectContaining({ name: "Playlists", written: true })]);
    expect(names(stored(root), LATER)).toEqual(["Amazing Grace"]);
  });

  it("refuses as stale, inside the store's lock, an entry repointed from a missing song whose document is back, writing it otherwise", async () => {
    const root = workspace();
    const point = { point: [{ playlist: "Services / Sunday", at: 1, name: "Be Thou My Vision", song: "Libraries/Default/Amazing Grace.pro" }] };
    const restored = await planChangeApply(root, point, () => putPresentation(root, "Be Thou My Vision", workspacePresentation(proFile(SONG)), { library: "Songs" }));
    expect(restored.files).toEqual([expect.objectContaining({ name: "Playlists", written: false, reason: "stale" })]);
    expect(names(stored(root), SUNDAY)).toEqual(["Welcome", "Be Thou My Vision"]);

    const db = new sqlite!.DatabaseSync(storeOf(root));
    db.prepare("DELETE FROM workspace_streams WHERE core_path = 'Songs/Be Thou My Vision'").run();
    db.close();
    const { run } = await planAndApply(root, point);
    expect(run.files).toEqual([expect.objectContaining({ name: "Playlists", written: true })]);
    expect(names(stored(root), SUNDAY)).toEqual(["Welcome", "Amazing Grace"]);
  });

  /**
   * Rename a song in the store, as ProPresenter does -- its row's path
   * changes, its id does not -- just after the run has found its document
   * by path, before the store's lock is taken.
   */
  const renameOnceFound = (root: string, from: string, to: string) => () => {
    found.then = (p) => {
      // Compared with `/`, as the plan names it, whatever the platform's separator.
      if (!p.split(path.sep).join("/").endsWith(`${from}.pro`)) return;
      found.then = undefined;
      const db = new sqlite!.DatabaseSync(storeOf(root));
      db.prepare("UPDATE workspace_streams SET core_path = ? WHERE core_path = ?").run(to, from);
      db.close();
    };
  };

  it.each([
    ["an added entry's song", { add: [{ playlist: "Later", song: "Libraries/Default/Amazing Grace.pro" }] }, "Default/Amazing Grace"],
    ["a repointed entry's new song", { point: [{ playlist: "Services / Sunday", at: 1, name: "Be Thou My Vision", song: "Libraries/Default/Amazing Grace.pro" }] }, "Default/Amazing Grace"],
    ["a rearranged entry's song", { arrange: [{ playlist: "Services / Sunday", at: 1, name: "Be Thou My Vision", arrangement: "Short" }] }, "Songs/Be Thou My Vision"],
  ] as [string, PlaylistAsks, string][])("refuses as stale, inside the store's lock, %s renamed once the run has found it", async (_, asks, song) => {
    const root = workspace();
    if (asks.arrange) {
      const arranged: any = decodePresentation(proFile(SONG));
      arranged.arrangements = [{ uuid: { string: "EEEEEEEE-0000-4000-8000-000000000001" }, name: "Short" }];
      putPresentation(root, "Be Thou My Vision", workspacePresentation(encodePresentation(arranged)), { library: "Songs" });
    }
    const before = stored(root);
    const run = await planChangeApply(root, asks, renameOnceFound(root, song, `${song} (old)`));
    expect(run.files).toEqual([expect.objectContaining({ name: "Playlists", written: false, reason: "stale" })]);
    expect(stored(root)).toEqual(before);
  });

  const media = { playlist: "Backgrounds", at: 0, name: "Dawn 01" };

  it("adds a media entry from the workspace's own media bin, its file kept", async () => {
    const root = workspace();
    putMediaBin(root, mediaBin());
    const { run, playlists } = await planAndApply(root, { add: [{ playlist: "Later", media }] });
    expect(playlists.database?.media).toBeInstanceOf(Uint8Array);
    expect(run.files).toEqual([expect.objectContaining({ name: "Playlists", written: true })]);
    expect(names(stored(root), LATER)).toEqual(["Dawn 01"]);
    const db = new sqlite!.DatabaseSync(storeOf(root), { readOnly: true });
    const row = db.prepare("SELECT snapshot FROM workspace_streams WHERE kind = 'PlaylistLibrary'").get() as { snapshot: Uint8Array };
    db.close();
    const doc = documentOf({});
    doc.import(row.snapshot);
    expect(JSON.stringify(doc.toJSON())).toContain(DAWN.url);
  });

  it("reads the media bin again inside the lock, refusing a media entry no longer in it", async () => {
    const again = workspace();
    putMediaBin(again, mediaBin());
    const gone = await planChangeApply(again, { add: [{ playlist: "Later", media }] }, () => {
      const store = new sqlite!.DatabaseSync(storeOf(again));
      store.prepare("UPDATE workspace_streams SET availability = 1 WHERE kind = 'PlaylistMedia'").run();
      store.close();
    });
    expect(gone.files).toEqual([expect.objectContaining({ name: "Playlists", written: false, reason: "stale" })]);
  });

  it("refuses as stale a media entry whose file changed in the bin since the plan, nothing written", async () => {
    const root = workspace();
    putMediaBin(root, mediaBin());
    const before = stored(root);
    const moved = await planChangeApply(root, { add: [{ playlist: "Later", media }] }, () => replaceMediaBin(root, mediaBin("Dawn 01", { url: "file:///Users/me/Movies/Dusk.mov" })));
    expect(moved.files).toEqual([expect.objectContaining({ name: "Playlists", written: false, reason: "stale" })]);
    expect(stored(root)).toEqual(before);
  });

  it("refuses as stale a media bin row that no longer passes the gate, or a plan naming no media bin", async () => {
    const root = workspace();
    putMediaBin(root, mediaBin());
    const corrupt = await planChangeApply(root, { add: [{ playlist: "Later", media }] }, () => {
      const store = new sqlite!.DatabaseSync(storeOf(root));
      store.prepare("UPDATE workspace_streams SET sha256 = zeroblob(32) WHERE kind = 'PlaylistMedia'").run();
      store.close();
    });
    expect(corrupt.files).toEqual([expect.objectContaining({ name: "Playlists", written: false, reason: "stale" })]);
  });

  it("refuses at apply time a plan whose media entry names no media bin", async () => {
    const root = workspace();
    putMediaBin(root, mediaBin());
    const [real] = await openRoots([root]);
    const playlists = await planPlaylists([real], real, { add: [{ playlist: "Later", media }] }, 1);
    delete playlists.database!.media;
    const backups = path.join(tmp, "backups");
    fs.mkdirSync(backups, { recursive: true });
    const run = await applyPlan([real], newPlan([], undefined, Date.now(), playlists), new Set([1]), backups);
    expect(run.files).toEqual([expect.objectContaining({ name: "Playlists", written: false, reason: "stale" })]);
  });

  it("refuses to plan a media entry from a media bin that is not the workspace's own document", async () => {
    const root = workspace();
    // A media bin file where the workspace keeps none in its store.
    fs.mkdirSync(path.join(root, "Playlists"), { recursive: true });
    fs.writeFileSync(path.join(root, "Playlists", "Media"), encodeDocument(playlistDocumentFromDatabase(mediaBin()).message));
    const [real] = await openRoots([root]);
    await expect(planPlaylists([real], real, { add: [{ playlist: "Later", media }] }, 1)).rejects.toThrow(/same workspace's media bin/);
  });
});
