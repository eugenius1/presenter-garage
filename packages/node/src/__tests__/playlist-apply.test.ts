import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decodePlaylistsDocument } from "@presenter-garage/core/lib/playlists";
import { rawItems } from "@presenter-garage/core/lib/model";
import { rawNode } from "@presenter-garage/core/lib/playlist-kinds/shared";
import { playlistDocumentFromDatabase } from "@presenter-garage/core/lib/database";
import { workspacePlaylists, workspacePresentation } from "@presenter-garage/core/lib/__tests__/database-fixtures";
import { document, SUNDAY, LATER } from "@presenter-garage/core/lib/__tests__/playlist-fixtures";
import { applyPlan, newPlan } from "../edits";
import { openRoots } from "../workspace";
import { planPlaylists, type PlaylistAsks } from "../playlist-planning";
import { sqlite, storeOf } from "./database-db";
import { createWritableWorkspace, documentOf, putPlaylistLibrary, putPresentation } from "./database-writable";
import { proFile, writeLibrary, writePlaylists, type SongSpec } from "./songs";

/**
 * Playlist changes written through `applyPlan()`, the one write path: a
 * folder of `.pro` files' `Playlists/Library`, refused while ProPresenter
 * runs, and a ProPresenter 22 workspace's playlist library, inside the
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

const SONG: SongSpec = { name: "Amazing Grace", groups: [{ name: "Verse 1", slides: [["Amazing grace"]] }] };

let tmp: string;
beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "playlist-apply-")));
  running.now = false;
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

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
    expect(run.files).toEqual([expect.objectContaining({ written: true, structural: 1, detail: expect.stringMatching(/^change 2 not written/) })]);
    const top = read(dir).root_node.playlists.playlists;
    expect(top.map((p: any) => p.name)).not.toContain("Evening");
    expect(rawItems(top.find((p: any) => p.name === "Later")).map((item: any) => item.name)).toEqual(["Notes"]);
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
});
