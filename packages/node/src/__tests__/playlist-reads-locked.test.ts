import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decodePresentation, encodePresentation } from "@presenter-garage/core/lib/presentation";
import { notFollowed } from "../playlist-follow";
import { playedNow, playlistUsesByShow } from "../renames";
import { openRoots, readWorkspaceFile } from "../workspace";
import { proFile, writeLibrary, writePlaylists } from "./songs";

/**
 * What the checks a rename or move makes under the playlists' lock read:
 * the playlists, and never a song to name an arrangement, which nothing
 * they decide reads (`readPresentationPlaylists()`'s `names`).
 */

vi.mock("../workspace", async (original) => {
  const real = await original<typeof import("../workspace")>();
  return { ...real, readWorkspaceFile: vi.fn(real.readWorkspaceFile) };
});

let dir: string;
let show: string;
let song: string;

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-locked-reads-")));
  show = path.join(dir, "ProPresenter");
  writeLibrary(show, { "Libraries/Default/Plain.pro": { name: "Plain", groups: [{ name: "Verse", slides: [["One line"]] }] } });
  // Played by an entry keeping its arrangement by uuid alone, which naming it would read the song for.
  const arranged = decodePresentation(proFile({ name: "Used", groups: [{ name: "Verse", slides: [["One line"]] }] })) as any;
  arranged.arrangements = [{ uuid: { string: "EEEEEEEE-0000-4000-8000-000000000031" }, name: "Short", group_identifiers: [] }];
  song = path.join(show, "Libraries", "Default", "Used.pro");
  fs.writeFileSync(song, encodePresentation(arranged));
  writePlaylists(show, { Sunday: [{ path: "Libraries/Default/Used.pro", arrangementUuid: "EEEEEEEE-0000-4000-8000-000000000031" }] });
  vi.mocked(readWorkspaceFile).mockClear();
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const songsRead = () => vi.mocked(readWorkspaceFile).mock.calls.map(([, p]) => p).filter((p) => /\.pro$/i.test(p));

describe("the checks a rename or move makes under the playlists' lock", () => {
  it("read no song to name an arrangement, where the uses shown to the person do", async () => {
    const [root] = await openRoots([show]);
    const to = path.join(show, "Libraries", "Default", "Renamed.pro");
    expect([...(await playedNow([root!], [song], undefined, undefined, new Map([[song, to]])))]).toEqual([[song, ["Sunday"]]]);
    await notFollowed([root!], { document: path.join(show, "Playlists", "Library"), entries: new Map() }, [{ path: song, to }]);
    expect(songsRead()).toEqual([]);
    // As a duplicate's copies are shown: their uses with the arrangements they play, the song read for them.
    expect((await playlistUsesByShow(root!, [song])).get(song)).toEqual([{ playlist: "Sunday", entries: 1, arrangements: ["Short"] }]);
    expect(songsRead()).toEqual([song]);
  });
});
