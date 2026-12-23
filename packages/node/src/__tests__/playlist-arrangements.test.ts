import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readPresentationPlaylists } from "../playlists";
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
});
