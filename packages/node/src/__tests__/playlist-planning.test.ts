import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { encodeDocument, messageType, type RawDoc } from "@presenter-garage/core/lib/decode";
import { newPlan } from "../edits";
import { askedCount, planPlaylists, playlistsView, type PlaylistAsks } from "../playlist-planning";
import { tickedPlaylistChanges } from "../playlist-write";
import { reviewNotes } from "../operations/review-ops";
import type { Review } from "../review";
import { openRoots, UserError } from "../workspace";
import { decodePresentation, encodePresentation } from "@presenter-garage/core/lib/presentation";
import { proFile, writeLibrary, writePlaylists, type SongSpec } from "./songs";

/**
 * Playlist changes planned from what `plan_edits` is given, in a folder of
 * `.pro` files: songs, arrangements and media entries found in the
 * workspace, and every request that cannot be planned refused, with nothing
 * planned. Synthetic files only.
 */

const SONG: SongSpec = { name: "Amazing Grace", groups: [{ name: "Verse 1", slides: [["Amazing grace"]] }] };

let tmp: string;
let show: string;
beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "playlist-planning-")));
  show = path.join(tmp, "ProPresenter");
  writeLibrary(show, { "Libraries/Default/Amazing Grace.pro": SONG, "Elsewhere/Stray.pro": SONG });
  writePlaylists(show, {
    "Services / Sunday": [{ path: "Libraries/Default/Amazing Grace.pro", arrangement: "Short" }, { path: "Libraries/Default/Gone.pro" }],
    Later: [],
  });
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** The media bin, `Playlists/Media`, holding one clip; with `twin`, a second playlist of the same name holding one of the same name. */
function writeMediaBin({ twin = false } = {}) {
  const Document = messageType("rv.data.PlaylistDocument");
  const clip = {
    uuid: { string: "DDDDDDDD-0000-4000-8000-000000000001" },
    name: "Clip",
    cue: {
      uuid: { string: "DDDDDDDD-0000-4000-8000-000000000002" },
      name: "Clip",
      actions: [{ uuid: { string: "DDDDDDDD-0000-4000-8000-000000000003" }, name: "Clip", media: { element: { url: { absolute_string: "file:///Movies/Clip.mov" } } } }],
    },
  };
  // A file ProPresenter imported, named only by its file, which its importer prefixed with a uuid.
  const imported = {
    uuid: { string: "DDDDDDDD-0000-4000-8000-000000000004" },
    cue: { uuid: { string: "DDDDDDDD-0000-4000-8000-000000000005" }, actions: [{ uuid: { string: "DDDDDDDD-0000-4000-8000-000000000006" }, media: { element: { url: { absolute_string: "file:///Movies/0F0F0F0F-0000-4000-8000-000000000001Intro.mov" } } } }] },
  };
  const doc = Document.fromObject({
    type: "TYPE_MEDIA",
    root_node: { uuid: { string: "DDDDDDDD-0000-4000-8000-000000000010" }, playlists: {
        playlists: [
          { uuid: { string: "DDDDDDDD-0000-4000-8000-000000000011" }, name: "Clips", items: { items: [clip, imported] } },
          ...(twin ? [{ uuid: { string: "DDDDDDDD-0000-4000-8000-000000000012" }, name: "Clips", items: { items: [{ ...clip, uuid: { string: "DDDDDDDD-0000-4000-8000-000000000013" }, cue: { ...clip.cue, uuid: { string: "DDDDDDDD-0000-4000-8000-000000000014" } } }] } }] : []),
        ],
      },
    },
  });
  fs.writeFileSync(path.join(show, "Playlists", "Media"), encodeDocument(doc as RawDoc));
}

async function planned(asks: PlaylistAsks) {
  const [real] = await openRoots([show]);
  return planPlaylists([real], real, asks, 1);
}
const refused = async (asks: PlaylistAsks) => (await planned(asks).then(() => undefined, (e: Error) => e)) as Error | undefined;

describe("playlist changes planned from plan_edits", () => {
  it("counts what is asked", () => {
    expect(askedCount(undefined)).toBe(0);
    expect(askedCount({ create: [{ playlist: "A" }], add: [{ playlist: "A", header: "x" }, { playlist: "A", header: "y" }] })).toBe(3);
  });

  it("numbers each change after the presentations', with the change it needs", async () => {
    const playlists = await planned({ create: [{ playlist: "Evening" }], add: [{ playlist: "Evening", header: "Welcome" }] });
    expect(playlists.changes.map(({ n, needs }) => [n, needs])).toEqual([
      [1, undefined],
      [2, [1]],
    ]);
    const view = playlistsView(newPlan([], undefined, Date.now(), playlists));
    expect(view).toEqual([
      { n: 1, kind: "createPlaylist", summary: expect.stringContaining("Evening") },
      { n: 2, kind: "addEntry", summary: expect.stringContaining("Welcome"), needs: [1] },
    ]);
    expect(tickedPlaylistChanges(playlists, new Set([2]))).toEqual({ changes: [], follows: [], dropped: [2], why: ["change 2 not written: it needs change 1, left unticked"] });

    // A note the person left on one, said back with the document it is in.
    const review = { root: path.dirname(path.dirname(playlists.path)), plan: newPlan([], undefined, Date.now(), playlists), choices: { changes: { 2: { ticked: false, note: "later" } } } } as unknown as Review;
    expect(reviewNotes(review)).toEqual([expect.objectContaining({ path: "Playlists/Library", n: 2, kind: "addEntry", ticked: false, note: "later" })]);
  });

  it("adds a media bin entry, found by its playlist, place and name", async () => {
    expect((await refused({ add: [{ playlist: "Later", media: { playlist: "Clips", at: 0, name: "Clip" } }] }))?.message).toMatch(/No media bin found/);
    writeMediaBin();
    const playlists = await planned({ add: [{ playlist: "Later", media: { playlist: "Clips", at: 0, name: "Clip" } }] });
    expect(playlists.changes[0].view).toMatchObject({ kind: "addEntry", entry: "Clip" });
    // Named as the media bin labels it, without the import prefix, or with it.
    for (const name of ["Intro.mov", "0F0F0F0F-0000-4000-8000-000000000001Intro.mov"]) {
      expect((await planned({ add: [{ playlist: "Later", media: { playlist: "Clips", at: 1, name } }] })).changes).toHaveLength(1);
    }
    const wrong = await refused({ add: [{ playlist: "Later", media: { playlist: "Clips", at: 0, name: "Other" } }] });
    expect(wrong).toBeInstanceOf(UserError);
    expect(wrong?.message).toMatch(/no entry "Other" there/);
  });

  it("refuses a media entry from a path two media playlists share, though each holds an entry of that name there", async () => {
    writeMediaBin({ twin: true });
    const twice = await refused({ add: [{ playlist: "Later", media: { playlist: "Clips", at: 0, name: "Clip" } }] });
    expect(twice).toBeInstanceOf(UserError);
    expect(twice?.message).toMatch(/Media bin Clips: 2 media playlists have that path, so which one the entry is in cannot be told\. .*Nothing was planned/);
  });

  it("adds a song playing one of its arrangements, found by name in the file", async () => {
    const song: any = decodePresentation(proFile(SONG));
    song.arrangements = [{ uuid: { string: "EEEEEEEE-0000-4000-8000-000000000001" }, name: "Short" }, { name: "No uuid" }];
    fs.writeFileSync(path.join(show, "Libraries", "Default", "Arranged.pro"), encodePresentation(song));
    const playlists = await planned({ add: [{ playlist: "Later", song: "Libraries/Default/Arranged.pro", arrangement: "short" }] });
    expect(playlists.changes[0].view).toMatchObject({ kind: "addEntry", song: { library: "Default", name: "Arranged", arrangement: "Short" } });
    expect((await refused({ add: [{ playlist: "Later", song: "Libraries/Default/Arranged.pro", arrangement: "No uuid" }] }))?.message).toMatch(/no arrangement/);
  });

  it("sets an entry's arrangement, and points a missing song's entry at a song", async () => {
    const playlists = await planned({
      arrange: [{ playlist: "Services / Sunday", at: 0, name: "Amazing Grace", arrangement: null }],
      point: [{ playlist: "Services / Sunday", at: 1, name: "Gone", song: "Libraries/Default/Amazing Grace.pro" }],
    });
    expect(playlists.changes.map(({ view }) => view.kind)).toEqual(["setArrangement", "pointEntry"]);
    expect(playlists.changes[1].view.song).toMatchObject({ library: "Default", name: "Amazing Grace" });
  });

  it("refuses an arrangement for an entry naming its song by a path relative to another computer's folder, though the same path here holds a song", async () => {
    const song = decodePresentation(proFile(SONG)) as any;
    song.arrangements = [{ uuid: { string: "EEEEEEEE-0000-4000-8000-000000000003" }, name: "Short" }];
    fs.writeFileSync(path.join(show, "Libraries", "Default", "Amazing Grace.pro"), encodePresentation(song));
    writePlaylists(show, { Sunday: [{ path: "Libraries/Default/Amazing Grace.pro", documentsOnly: "Libraries/Default/Amazing Grace.pro" }] });
    for (const arrangement of ["Short", null]) {
      expect((await refused({ arrange: [{ playlist: "Sunday", at: 0, name: "Amazing Grace", arrangement }] }))?.message).toMatch(/relative to a folder of another computer \(Libraries\/Default\/Amazing Grace\.pro\)/);
    }
    // The same entry naming the song by its path in the show folder is given it.
    writePlaylists(show, { Sunday: [{ path: "Libraries/Default/Amazing Grace.pro" }] });
    expect((await planned({ arrange: [{ playlist: "Sunday", at: 0, name: "Amazing Grace", arrangement: "Short" }] })).changes[0].view).toMatchObject({ kind: "setArrangement", becomes: "Short" });
  });

  it("refuses, with nothing planned, what cannot be found or planned", async () => {
    expect((await refused({ add: [{ playlist: "Later", song: "Elsewhere/Stray.pro" }] }))?.message).toMatch(/not a presentation in one of the workspace's libraries/);
    expect((await refused({ add: [{ playlist: "Later", header: "x", song: "Libraries/Default/Amazing Grace.pro" }] }))?.message).toMatch(/one of `song`, `header` or `media`/);
    expect((await refused({ add: [{ playlist: "Later" }] }))?.message).toMatch(/one of `song`, `header` or `media`/);
    expect((await refused({ arrange: [{ playlist: "Later", at: 0, name: "x", arrangement: null }] }))?.message).toMatch(/plays no song/);
    // Its playlist found as every request finds one: in any case, and refused when there is none.
    expect((await planned({ arrange: [{ playlist: "SERVICES / sunday", at: 0, name: "Amazing Grace", arrangement: null }] })).changes[0].view).toMatchObject({ kind: "setArrangement", where: "Services / Sunday" });
    expect((await refused({ arrange: [{ playlist: "Elsewhere", at: 0, name: "x", arrangement: null }] }))?.message).toMatch(/no playlist or folder has that uuid or path/);
    expect((await refused({ rename: [{ playlist: "Nowhere", name: "x" }] }))?.message).toMatch(/^Playlist "Nowhere" \(renamePlaylist\): no playlist/);
  });

  it("refuses a workspace with no presentation playlists", async () => {
    fs.rmSync(path.join(show, "Playlists", "Library"));
    expect((await refused({ create: [{ playlist: "Evening" }] }))?.message).toMatch(/No presentation playlists found/);
  });
});
