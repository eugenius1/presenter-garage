import { describe, expect, it } from "vitest";
import { decodeDocument, encodeDocument, type RawDoc } from "../decode";
import { FixError } from "../fixes";
import { rawItems } from "../model";
import { PlaylistError, type PlaylistRequest } from "../playlist-change";
import { fingerprint, playlistModel } from "../playlist-model";
import { applyPlaylistChanges, entryNames, planPlaylistChanges, playlistNeeds, seenOf } from "../playlist-plan";
import { rawNode } from "../playlist-kinds/shared";
import { AMAZING, document, FOLDER, LATER, MAC, SUNDAY } from "./playlist-fixtures";

const hash = (text: string) => String(text.length) + ":" + text.slice(0, 64);

const plan = (bytes: Uint8Array, requests: PlaylistRequest[]) =>
  planPlaylistChanges(decodeDocument(bytes, "presentation"), requests, { location: MAC, missing: new Set() });

function written(bytes: Uint8Array, requests: PlaylistRequest[]) {
  const changes = plan(bytes, requests);
  const seen = seenOf(playlistModel(decodeDocument(bytes, "presentation")), changes, hash);
  return decodeDocument(applyPlaylistChanges(bytes, changes, seen, hash), "presentation");
}

const names = (doc: RawDoc, uuid: string) => rawItems(rawNode(doc, uuid)).map((item: any) => item.name);

describe("playlist changes in a .pro workspace", () => {
  it("adds a song with an arrangement, a header, and moves an entry into another playlist", () => {
    const doc = written(document(), [
      { kind: "addEntry", playlist: "Services / Sunday", at: 1, source: { song: AMAZING, arrangement: "long" } },
      { kind: "addEntry", playlist: SUNDAY.toLowerCase(), source: { header: "Offering" } },
      { kind: "moveEntry", playlist: "Services / Sunday", at: 0, name: "Welcome", to: "Later" },
    ]);
    expect(names(doc, SUNDAY)).toEqual(["Amazing Grace", "Be Thou My Vision", "Offering"]);
    expect(names(doc, LATER)).toEqual(["Welcome"]);
    const added = rawItems(rawNode(doc, SUNDAY))[0];
    expect(added.presentation.arrangement.string).toBe(AMAZING.arrangements[1].uuid);
    expect(added.presentation.arrangement_name).toBe("Long");
  });

  it("creates a playlist in a folder and fills it in the same plan", () => {
    const changes = plan(document(), [
      { kind: "addEntry", playlist: "Services / Evening", source: { header: "Prayer" } },
      { kind: "createPlaylist", playlist: "Services / Evening" },
    ]);
    expect(changes.map((c) => c.kind)).toEqual(["createPlaylist", "addEntry"]);
    expect(playlistNeeds(changes)).toEqual(new Map([[1, [0]]]));
    const bytes = document();
    const doc = decodeDocument(applyPlaylistChanges(bytes, changes, seenOf(playlistModel(decodeDocument(bytes, "presentation")), changes, hash), hash), "presentation");
    const created = changes[0].kind === "createPlaylist" ? changes[0].uuid : "";
    expect(names(doc, created)).toEqual(["Prayer"]);
  });

  it("renames a playlist, removes an entry and changes a song's arrangement", () => {
    const first = written(document(), [{ kind: "addEntry", playlist: "Later", source: { song: AMAZING, arrangement: "Short" } }]);
    const bytes = encodeDocument(first);
    const doc = written(bytes, [
      { kind: "renamePlaylist", playlist: "Later", name: "Next week" },
      { kind: "setArrangement", playlist: "Later", at: 0, name: "Amazing Grace", arrangement: null, song: AMAZING },
      { kind: "removeEntry", playlist: "Services / Sunday", at: 0, name: "Welcome" },
    ]);
    expect(rawNode(doc, LATER).name).toBe("Next week");
    expect(rawItems(rawNode(doc, LATER))[0].presentation.arrangement).toBeFalsy();
    expect(names(doc, SUNDAY)).toEqual(["Be Thou My Vision"]);
  });

  it("finds an entry by its name in either Unicode form", () => {
    const decomposed = "Prie\u0300re";
    const once = written(document(), [{ kind: "addEntry", playlist: "Services / Sunday", source: { header: decomposed } }]);
    const bytes = encodeDocument(once);
    const doc = written(bytes, [{ kind: "removeEntry", playlist: "Services / Sunday", at: 2, name: "Pri\u00e8re" }]);
    expect(names(doc, SUNDAY)).toEqual(["Welcome", "Be Thou My Vision"]);
  });

  it("refuses what cannot be planned", () => {
    const refusal = (requests: PlaylistRequest[]) => {
      try {
        plan(document(), requests);
      } catch (e) {
        if (e instanceof PlaylistError) return e.reason;
        throw e;
      }
      return undefined;
    };
    expect(refusal([{ kind: "renamePlaylist", playlist: "Nowhere", name: "x" }])).toBe("noPlaylist");
    expect(refusal([{ kind: "createPlaylist", playlist: "Services / Sunday" }])).toBe("nameTaken");
    expect(refusal([{ kind: "createPlaylist", playlist: "Later / Inside" }])).toBe("notAFolder");
    expect(refusal([{ kind: "addEntry", playlist: "Services", source: { header: "x" } }])).toBe("notAPlaylist");
    expect(refusal([{ kind: "removeEntry", playlist: "Services / Sunday", at: 0, name: "Goodbye" }])).toBe("entryChanged");
    expect(refusal([{ kind: "removeEntry", playlist: "Services / Sunday", at: 5, name: "Welcome" }])).toBe("noEntry");
    expect(
      refusal([
        { kind: "removeEntry", playlist: "Services / Sunday", at: 0, name: "Welcome" },
        { kind: "moveEntry", playlist: "Services / Sunday", at: 0, name: "Welcome", to: "Later" },
      ])
    ).toBe("twice");
    expect(refusal([{ kind: "addEntry", playlist: "Later", source: { song: AMAZING, arrangement: "Medium" } }])).toBe("noArrangement");
    // Two alike but neither exact is no guess to make; one exact among them is taken.
    const cased = { ...AMAZING, arrangements: [...AMAZING.arrangements, { uuid: "BBBBBBBB-0000-4000-8000-000000000003", name: "LONG" }] };
    expect(refusal([{ kind: "addEntry", playlist: "Later", source: { song: cased, arrangement: "long" } }])).toBe("ambiguousArrangement");
    expect(refusal([{ kind: "addEntry", playlist: "Later", source: { song: cased, arrangement: "LONG" } }])).toBeUndefined();
    const twice = { ...AMAZING, arrangements: [...AMAZING.arrangements, { uuid: "BBBBBBBB-0000-4000-8000-000000000004", name: "Long" }] };
    expect(refusal([{ kind: "addEntry", playlist: "Later", source: { song: twice, arrangement: "Long" } }])).toBe("ambiguousArrangement");
    expect(refusal([{ kind: "moveEntry", playlist: "Services / Sunday", at: 1, name: "Be Thou My Vision", to: "Services / Sunday" }])).toBe("unchanged");
    expect(refusal([{ kind: "addEntry", playlist: "Later", source: { header: "two\nlines" } }])).toBe("badName");
  });

  it("refuses to write once a touched playlist changed, and writes when only another did", () => {
    const bytes = document();
    const changes = plan(bytes, [{ kind: "addEntry", playlist: "Later", source: { header: "Notes" } }]);
    const seen = seenOf(playlistModel(decodeDocument(bytes, "presentation")), changes, hash);

    const touched = decodeDocument(bytes, "presentation");
    rawNode(touched, LATER).name = "Renamed meanwhile";
    expect(() => applyPlaylistChanges(encodeDocument(touched), changes, seen, hash)).toThrow(FixError);

    const elsewhere = decodeDocument(bytes, "presentation");
    rawItems(rawNode(elsewhere, SUNDAY)).pop();
    const doc = decodeDocument(applyPlaylistChanges(encodeDocument(elsewhere), changes, seen, hash), "presentation");
    expect(names(doc, LATER)).toEqual(["Notes"]);
    expect(names(doc, SUNDAY)).toEqual(["Welcome"]);
    expect(fingerprint(playlistModel(doc), FOLDER)).toBe(fingerprint(playlistModel(elsewhere), FOLDER));
  });

  it("refuses a document holding a field the schema does not declare, which writing it would drop", () => {
    const bytes = document();
    const changes = plan(bytes, [{ kind: "addEntry", playlist: "Later", source: { header: "Notes" } }]);
    const seen = seenOf(playlistModel(decodeDocument(bytes, "presentation")), changes, hash);
    // Field 999, a varint of 1: what a later ProPresenter could add, and protobuf.js would silently lose.
    const unknown = new Uint8Array([...bytes, 0xb8, 0x3e, 0x01]);
    let refused: unknown;
    try {
      applyPlaylistChanges(unknown, changes, seen, hash);
    } catch (e) {
      refused = e;
    }
    expect(refused).toBeInstanceOf(FixError);
    expect((refused as FixError).reason).toBe("lossy");
  });

  it("refuses a rename once a playlist beside it took the name", () => {
    const bytes = document();
    const changes = plan(bytes, [{ kind: "renamePlaylist", playlist: "Later", name: "Next week" }]);
    const seen = seenOf(playlistModel(decodeDocument(bytes, "presentation")), changes, hash);
    const meanwhile = decodeDocument(bytes, "presentation");
    rawNode(meanwhile, FOLDER).name = "Next week";
    expect(() => applyPlaylistChanges(encodeDocument(meanwhile), changes, seen, hash)).toThrow(FixError);
  });

  it("names a media entry by a file name holding a plain %", () => {
    const item = { cue: { actions: [{ media: { element: { url: { local: { path: "Movies/50% off.mov" } } } } }] } };
    expect(entryNames(item)).toEqual(["50% off.mov"]);
    expect(entryNames({ cue: { actions: [{ media: { element: { url: { absolute_string: "file:///Movies/Hymne%20%231.mov" } } } }] } })).toEqual(["Hymne #1.mov"]);
  });
});
