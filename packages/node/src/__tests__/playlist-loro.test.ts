import { LoroDoc } from "loro-crdt/base64";
import { describe, expect, it } from "vitest";
import { playlistDocumentFromDatabase } from "@presenter-garage/core/lib/database";
import { FixError } from "@presenter-garage/core/lib/fixes";
import { rawItems } from "@presenter-garage/core/lib/model";
import type { PlaylistRequest } from "@presenter-garage/core/lib/playlist-change";
import { rawNode } from "@presenter-garage/core/lib/playlist-kinds/shared";
import { planPlaylistChanges } from "@presenter-garage/core/lib/playlist-plan";
import { workspacePlaylists } from "@presenter-garage/core/lib/__tests__/database-fixtures";
import { AMAZING, document, LATER, MAC, SUNDAY } from "@presenter-garage/core/lib/__tests__/playlist-fixtures";
import { checkPlaylistWrite, editPlaylists } from "../playlist-loro";
import { documentOf } from "./database-writable";

/** The library as a ProPresenter 22 snapshot holds it, and that snapshot as a document to edit. */
function library() {
  const root = workspacePlaylists(document());
  return { root, doc: documentOf(root) };
}

const rootOf = (doc: LoroDoc) => (doc.toJSON() as { root?: unknown }).root;

function edited(requests: PlaylistRequest[]) {
  const { doc } = library();
  const before = rootOf(doc);
  const changes = planPlaylistChanges(playlistDocumentFromDatabase(before).message, requests, { location: MAC, missing: new Set() });
  doc.setPeerId(42n);
  const made = editPlaylists(doc, changes, {});
  // Read back from a fresh import, as the write path reads it.
  const again = new LoroDoc();
  again.import(doc.export({ mode: "snapshot" }));
  checkPlaylistWrite(again, before, changes, made);
  return { doc: again, message: playlistDocumentFromDatabase(rootOf(again)).message, changes };
}

const names = (message: any, uuid: string) => rawItems(rawNode(message, uuid)).map((item: any) => item.name);

describe("playlist changes in a ProPresenter 22 workspace", () => {
  it("adds entries as copies of entries of their kind, moves and removes them as nodes", () => {
    const { message } = edited([
      { kind: "addEntry", playlist: "Services / Sunday", at: 1, source: { song: AMAZING, arrangement: "Long" } },
      { kind: "addEntry", playlist: "Services / Sunday", source: { header: "Offering" } },
      { kind: "moveEntry", playlist: "Services / Sunday", at: 0, name: "Welcome", to: "Later" },
    ]);
    expect(names(message, SUNDAY)).toEqual(["Amazing Grace", "Be Thou My Vision", "Offering"]);
    expect(names(message, LATER)).toEqual(["Welcome"]);
    expect(rawItems(rawNode(message, SUNDAY))[0].presentation.arrangement_name).toBe("Long");
  });

  it("creates a playlist as a copy of one the library holds, renames one, and fills the new one", () => {
    const { message, changes } = edited([
      { kind: "createPlaylist", playlist: "Services / Evening" },
      { kind: "renamePlaylist", playlist: "Later", name: "Next week" },
      { kind: "moveEntry", playlist: "Services / Sunday", at: 1, name: "Be Thou My Vision", to: "Services / Evening" },
    ]);
    const created = changes[0].kind === "createPlaylist" ? changes[0].uuid : "";
    expect(names(message, created)).toEqual(["Be Thou My Vision"]);
    expect(rawNode(message, created).name).toBe("Evening");
    expect(rawNode(message, LATER).name).toBe("Next week");
  });

  it("refuses a read-back that finds anything but the plan", () => {
    const { doc } = library();
    const before = rootOf(doc);
    const changes = planPlaylistChanges(playlistDocumentFromDatabase(before).message, [{ kind: "removeEntry", playlist: "Services / Sunday", at: 0, name: "Welcome" }], {
      location: MAC,
      missing: new Set(),
    });
    doc.setPeerId(42n);
    const made = editPlaylists(doc, changes, {});
    // A change no plan made, beside the planned one.
    const tree = doc.getMap("root").get("playlists") as any;
    const later = tree.getNodes().find((n: any) => n.data.get("name") === "Later");
    later.data.set("name", "Changed");
    doc.commit();
    expect(() => checkPlaylistWrite(doc, before, changes, made)).toThrow(FixError);
  });
});
