import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { playlistUses, readPresentationPlaylists } from "../playlists";
import { playlistUsesByShow } from "../renames";
import { openRoots } from "../workspace";
import { decodePresentation, encodePresentation } from "@presenter-garage/core/lib/presentation";
import { proFile, writeLibrary, writePlaylists } from "./songs";

/**
 * An entry that keeps its arrangement by uuid alone, as ProPresenter 22 keeps
 * every one (#188), read from a folder of `.pro` files: named from its song
 * where the song has that arrangement, and otherwise the uuid, said plainly,
 * whatever is wrong with the song, never a read that fails for it.
 */

let dir: string;
let show: string;
const GONE = "DDDDDDDD-0000-4000-8000-000000000009";

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-arrangements-")));
  show = path.join(dir, "ProPresenter");
  writeLibrary(show, { "Libraries/Default/Plain.pro": { name: "Plain", groups: [{ name: "Verse", slides: [["One line"]] }] } });
  fs.writeFileSync(path.join(show, "Libraries", "Default", "Broken.pro"), Buffer.from("not a presentation at all"));
});

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("an arrangement kept by its uuid alone", () => {
  it("keeps the uuid, marked, where the song has no such arrangement or cannot be read as a presentation, and reads every other entry", async () => {
    writePlaylists(show, {
      Sunday: [
        { path: "Libraries/Default/Plain.pro", arrangementUuid: GONE },
        { path: "Libraries/Default/Broken.pro", arrangementUuid: GONE },
        { path: "Libraries/Default/Plain.pro", arrangement: "Named", arrangementUuid: GONE },
        { path: "Libraries/Default/Plain.pro" },
      ],
    });
    const [root] = await openRoots([show]);
    const { playlists } = (await readPresentationPlaylists(root!))!;
    expect(playlists[0].items.map(({ arrangement, unknownArrangement }) => ({ arrangement, unknownArrangement }))).toEqual([
      { arrangement: GONE, unknownArrangement: true },
      { arrangement: GONE, unknownArrangement: true },
      // A name the entry holds is the one it plays, as ProPresenter 7 records it beside the uuid.
      { arrangement: "Named", unknownArrangement: undefined },
      { arrangement: undefined, unknownArrangement: undefined },
    ]);
  });

  it("names one the song has, though its name is its own uuid, and marks none", async () => {
    const SELF = "EEEEEEEE-0000-4000-8000-000000000001";
    const song = decodePresentation(proFile({ name: "Self", groups: [{ name: "Verse", slides: [["One line"]] }] })) as any;
    song.arrangements = [{ uuid: { string: SELF }, name: SELF, group_identifiers: [] }];
    fs.writeFileSync(path.join(show, "Libraries", "Default", "Self.pro"), encodePresentation(song));
    writePlaylists(show, { Sunday: [{ path: "Libraries/Default/Self.pro", arrangementUuid: SELF }] });
    const [root] = await openRoots([show]);
    const { playlists } = (await readPresentationPlaylists(root!))!;
    expect(playlists[0].items.map(({ arrangement, unknownArrangement }) => ({ arrangement, unknownArrangement }))).toEqual([{ arrangement: SELF, unknownArrangement: undefined }]);
  });

  it("names none from a song found only by a path left relative to another root, which may be another song of that uuid", async () => {
    const SHARED = "EEEEEEEE-0000-4000-8000-000000000002";
    const song = decodePresentation(proFile({ name: "Here", groups: [{ name: "Verse", slides: [["One line"]] }] })) as any;
    song.arrangements = [{ uuid: { string: SHARED }, name: "Here's own", group_identifiers: [] }];
    fs.writeFileSync(path.join(show, "Libraries", "Default", "Here.pro"), encodePresentation(song));
    // Relative to Documents on the computer that recorded it: the same path here, inside the show, is not known to be that song.
    writePlaylists(show, { Sunday: [{ path: "Libraries/Default/Here.pro", documentsOnly: "Libraries/Default/Here.pro", arrangementUuid: SHARED }] });
    const [root] = await openRoots([show]);
    const { playlists } = (await readPresentationPlaylists(root!))!;
    expect(playlists[0].items.map(({ arrangement, unknownArrangement }) => ({ arrangement, unknownArrangement }))).toEqual([{ arrangement: SHARED, unknownArrangement: true }]);
  });

  it("reads no more songs than its limit to name arrangements, the entries of the rest keeping their uuid, and none when asked for no names", async () => {
    const uuid = (n: number) => `EEEEEEEE-0000-4000-8000-00000000001${n}`;
    for (const n of [1, 2]) {
      const song = decodePresentation(proFile({ name: `Song ${n}`, groups: [{ name: "Verse", slides: [["One line"]] }] })) as any;
      song.arrangements = [{ uuid: { string: uuid(n) }, name: `Arranged ${n}`, group_identifiers: [] }];
      fs.writeFileSync(path.join(show, "Libraries", "Default", `Song ${n}.pro`), encodePresentation(song));
    }
    writePlaylists(show, {
      Sunday: [
        { path: "Libraries/Default/Song 1.pro", arrangementUuid: uuid(1) },
        { path: "Libraries/Default/Song 2.pro", arrangementUuid: uuid(2) },
        { path: "Libraries/Default/Song 1.pro", arrangementUuid: uuid(1) },
      ],
    });
    const [root] = await openRoots([show]);
    const said = async (options: Parameters<typeof readPresentationPlaylists>[2]) =>
      (await readPresentationPlaylists(root!, undefined, options))!.playlists[0].items.map(({ arrangement, unknownArrangement }) => ({ arrangement, unknownArrangement }));
    // The first song the playlists name is read, its two entries named; the second is beyond the limit.
    expect(await said({ maxSongs: 1 })).toEqual([
      { arrangement: "Arranged 1", unknownArrangement: undefined },
      { arrangement: uuid(2), unknownArrangement: true },
      { arrangement: "Arranged 1", unknownArrangement: undefined },
    ]);
    // A song's uses list the arrangements its entries play by name, never the uuid of one beyond the limit.
    const capped = (await readPresentationPlaylists(root!, undefined, { maxSongs: 1 }))!.playlists;
    const uses = playlistUses(capped, ["Default/Song 1.pro", "Default/Song 2.pro"]);
    expect([uses.get("Default/Song 1.pro"), uses.get("Default/Song 2.pro")]).toEqual([[{ playlist: "Sunday", entries: 2, arrangements: ["Arranged 1"] }], [{ playlist: "Sunday", entries: 1 }]]);
    expect(await said({ names: false })).toEqual([1, 2, 1].map((n) => ({ arrangement: uuid(n), unknownArrangement: true })));
    expect((await said({})).every(({ unknownArrangement }) => !unknownArrangement)).toBe(true);
  });

  it("lists a song's arrangements where its playlists are read for them, and reads no song where only which playlists play it is asked", async () => {
    const SHORT = "EEEEEEEE-0000-4000-8000-000000000021";
    const song = decodePresentation(proFile({ name: "Used", groups: [{ name: "Verse", slides: [["One line"]] }] })) as any;
    song.arrangements = [{ uuid: { string: SHORT }, name: "Short", group_identifiers: [] }];
    const file = path.join(show, "Libraries", "Default", "Used.pro");
    fs.writeFileSync(file, encodePresentation(song));
    writePlaylists(show, { Sunday: [{ path: "Libraries/Default/Used.pro", arrangementUuid: SHORT }] });
    const [root] = await openRoots([show]);
    expect((await playlistUsesByShow(root!, [file])).get(file)).toEqual([{ playlist: "Sunday", entries: 1, arrangements: ["Short"] }]);
    expect((await playlistUsesByShow(root!, [file], undefined, undefined, undefined, false)).get(file)).toEqual([{ playlist: "Sunday", entries: 1 }]);
  });
});
