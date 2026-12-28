import { LoroDoc, LoroTree } from "loro-crdt/base64";
import { describe, expect, it } from "vitest";
import { playlistDocumentFromDatabase } from "@presenter-garage/core/lib/database";
import { FixError } from "@presenter-garage/core/lib/fixes";
import { rawChildren, rawItems } from "@presenter-garage/core/lib/model";
import { ROOT, type PlaylistRequest } from "@presenter-garage/core/lib/playlist-change";
import { kindTag, TREE, treeOf } from "@presenter-garage/core/lib/playlist-database";
import { rawNode } from "@presenter-garage/core/lib/playlist-kinds/shared";
import { planPlaylistChanges } from "@presenter-garage/core/lib/playlist-plan";
import { workspacePlaylists } from "@presenter-garage/core/lib/__tests__/database-fixtures";
import { AMAZING, document, LATER, MAC, SUNDAY, TIMER, TIMER_ACTION } from "@presenter-garage/core/lib/__tests__/playlist-fixtures";
import { checkPlaylistWrite, editPlaylists, mediaBinEntries, mediaWanted, withMediaHashes, withTemplateHashes } from "../playlist-loro";
import { DAWN, documentOf, mediaBin, mediaEntryOf } from "./database-writable";
import { ownedInMap } from "@presenter-garage/core/lib/playlists";
import { plainOf } from "@presenter-garage/core/lib/database-structure";
import { DOUBLE, readKinds } from "../loro-kinds";

/** The library as a ProPresenter 22 snapshot holds it, and that snapshot as a document to edit. */
function library() {
  const root = workspacePlaylists(document());
  return { root, doc: documentOf(root) };
}

const rootOf = (doc: LoroDoc) => (doc.toJSON() as { root?: unknown }).root;

/** The requests planned on `doc`, the library to start, written by a new peer and read back; `missing` the entries whose song is gone. */
function edited(requests: PlaylistRequest[], { doc = library().doc, peer = 42n, missing = (_: any) => new Set<string>(), bin = undefined as Uint8Array | undefined } = {}) {
  const before = rootOf(doc);
  const read = playlistDocumentFromDatabase(before).message;
  const planned = planPlaylistChanges(read, requests, { location: MAC, missing: missing(read), workspace: true });
  const media = bin && mediaBinEntries(bin, mediaWanted(planned));
  // Each header's template fingerprinted as the library holds it when planned, as the planning does.
  const changes = withTemplateHashes(media ? withMediaHashes(planned, media) : planned, doc.export({ mode: "snapshot" }));
  doc.setPeerId(peer);
  const made = editPlaylists(doc, changes, {}, media);
  // Read back from a fresh import, as the write path reads it.
  const again = new LoroDoc();
  again.import(doc.export({ mode: "snapshot" }));
  checkPlaylistWrite(again, before, changes, made);
  return { doc: again, message: playlistDocumentFromDatabase(rootOf(again)).message, changes };
}

const names = (message: any, uuid: string) => rawItems(rawNode(message, uuid)).map((item: any) => item.name);

/** An entry playing one of the song's arrangements as ProPresenter 22 keeps it: by its uuid alone, in upper case, its name "". */
const plays = (item: any, name: string) => {
  expect(item.presentation.arrangement.string).toBe(AMAZING.arrangements.find((a) => a.name === name)!.uuid.toUpperCase());
  expect(item.presentation.arrangement_name ?? "").toBe("");
};

describe("playlist changes in a ProPresenter 22 workspace", () => {
  it("adds entries as copies of entries of their kind, moves and removes them as nodes", () => {
    const { message } = edited([
      { kind: "addEntry", playlist: "Services / Sunday", at: 1, source: { song: AMAZING, arrangement: "Long" } },
      { kind: "addEntry", playlist: "Services / Sunday", source: { header: "Offering" } },
      { kind: "moveEntry", playlist: "Services / Sunday", at: 0, name: "Welcome", to: "Later" },
    ]);
    expect(names(message, SUNDAY)).toEqual(["Amazing Grace", "Be Thou My Vision", "Offering"]);
    expect(names(message, LATER)).toEqual(["Welcome"]);
    plays(rawItems(rawNode(message, SUNDAY))[0], "Long");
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

  it("changes an entry's arrangement, and points a missing song's entry at another, keeping each entry's node", () => {
    const first = edited([{ kind: "addEntry", playlist: "Later", source: { song: AMAZING, arrangement: "Short" } }]);
    const { message } = edited([{ kind: "setArrangement", playlist: "Later", at: 0, name: "Amazing Grace", arrangement: "Long", song: AMAZING }], {
      doc: first.doc,
      peer: 43n,
    });
    const entry = rawItems(rawNode(message, LATER))[0];
    plays(entry, "Long");
    expect(entry.uuid.string).toBe(rawItems(rawNode(first.message, LATER))[0].uuid.string);

    const gone = (read: any) => new Set([String(rawItems(rawNode(read, SUNDAY))[1].uuid.string).toUpperCase()]);
    const pointed = edited([{ kind: "pointEntry", playlist: "Services / Sunday", at: 1, name: "Be Thou My Vision", song: AMAZING }], { missing: gone });
    const now = rawItems(rawNode(pointed.message, SUNDAY))[1];
    expect(now.presentation.document_path.local.path).toBe(AMAZING.path);
    expect(names(pointed.message, SUNDAY)).toEqual(["Welcome", "Amazing Grace"]);
  });

  it("moves an entry before another as a tree move, and adds one before another", () => {
    const { message } = edited([
      { kind: "moveEntry", playlist: "Services / Sunday", at: 1, name: "Be Thou My Vision", to: "Services / Sunday", toAt: 0 },
      { kind: "addEntry", playlist: "Later", source: { header: "Notes" } },
    ]);
    expect(names(message, SUNDAY)).toEqual(["Be Thou My Vision", "Welcome"]);
    expect(names(message, LATER)).toEqual(["Notes"]);
  });

  it("adds a header as a copy of one the document holds: its whole colour and its timer's action, under uuids of its own", () => {
    // A header as ProPresenter 22 holds one: all four parts of its colour, each a double, and a countdown timer's action.
    const read = document({ headerColor: { red: 1, green: 0.2705882489681244, blue: 0.5, alpha: 1 }, headerTimer: true });
    const { doc, changes } = edited([{ kind: "addEntry", playlist: "Later", source: { header: "Notes" } }], { doc: documentOf(workspacePlaylists(read)) });
    const uuid = changes[0].kind === "addEntry" ? changes[0].uuid.toUpperCase() : "";
    const tree = doc.getMap("root").get("playlists") as any;
    const node = tree.getNodes().find((n: any) => String(n.data.get("uuid")).toUpperCase() === uuid);
    const typed = readKinds(doc, [node.data.get("Kind").get("item").get("ItemType").get("header")])[0];
    const header = plainOf(typed);
    // The template's colour whole, never part of it, each part of the kind it holds it.
    expect(typed.value.color.value).toEqual({ red: { [DOUBLE]: 1 }, green: 0.2705882489681244, blue: 0.5, alpha: { [DOUBLE]: 1 } });
    // Its timer's action: a uuid of its own, the timer it starts the template's.
    expect(header.actions).toHaveLength(1);
    expect(header.actions[0].uuid.toUpperCase()).not.toBe(TIMER_ACTION);
    expect(JSON.stringify(rootOf(doc)).split(header.actions[0].uuid)).toHaveLength(2);
    expect(header.actions[0].ActionTypeData.timer.timer_identification.parameter_uuid.toUpperCase()).toBe(TIMER);
    expect(changes[0]).toMatchObject({ templateHash: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(node.data.get("name")).toBe("Notes");
  });

  it("gives an arrangement to an entry that played the song's own as ProPresenter 22 gives one: its uuid alone, in upper case, one op", () => {
    const song = { ...AMAZING, path: "Libraries/Songs/Be Thou My Vision.pro", file: "Libraries/Songs/Be Thou My Vision.pro", name: "Be Thou My Vision" };
    const doc = library().doc;
    const from = doc.oplogVersion();
    const { message } = edited([{ kind: "setArrangement", playlist: "Services / Sunday", at: 1, name: "Be Thou My Vision", arrangement: "Long", song }], { doc });
    plays(rawItems(rawNode(message, SUNDAY))[1], "Long");
    const ops = doc.exportJsonUpdates(from, undefined, false).changes.flatMap((change) => change.ops);
    expect(ops.map((op) => op.content)).toEqual([{ type: "insert", key: "arrangement", value: AMAZING.arrangements[1].uuid.toUpperCase() }]);
  });

  describe("an arrangement taken off an entry, as ProPresenter 22 takes it off (#185)", () => {
    const BE_THOU = { ...AMAZING, path: "Libraries/Songs/Be Thou My Vision.pro", file: "Libraries/Songs/Be Thou My Vision.pro", name: "Be Thou My Vision" };
    const LONG = AMAZING.arrangements[1].uuid;
    const arrange = (arrangement: string | null): PlaylistRequest[] => [{ kind: "setArrangement", playlist: "Services / Sunday", at: 1, name: "Be Thou My Vision", arrangement, song: BE_THOU }];
    /** The library with Be Thou My Vision's entry playing "Long" as ProPresenter 22 records it: its uuid in upper case, its name left "". */
    function arranged() {
      const root = workspacePlaylists(document());
      const entry = treeOf(root).nodes.find((node) => node.meta?.name === "Be Thou My Vision")!;
      Object.assign(entry.meta.Kind.item.ItemType.presentation, { arrangement: LONG.toUpperCase(), arrangement_name: "" });
      return documentOf(root);
    }
    const song = (doc: LoroDoc) => treeOf(rootOf(doc)).nodes.find((node) => node.meta?.name === "Be Thou My Vision")!.meta.Kind.item.ItemType.presentation;
    /** Every op the edit made, as Loro's JSON form gives them. */
    function opsOf(requests: PlaylistRequest[], doc: LoroDoc) {
      const from = doc.oplogVersion();
      const { doc: again, message } = edited(requests, { doc });
      return { ops: doc.exportJsonUpdates(from, undefined, false).changes.flatMap((change) => change.ops), again, message };
    }

    it("sets null over its uuid and nothing else: the key kept, its name left as it is", () => {
      const doc = arranged();
      expect(rawItems(rawNode(playlistDocumentFromDatabase(rootOf(doc)).message, SUNDAY))[1].presentation.arrangement.string.toUpperCase()).toBe(LONG);
      const { ops, again, message } = opsOf(arrange(null), doc);
      expect(ops).toHaveLength(1);
      expect(ops[0].content).toEqual({ type: "insert", key: "arrangement", value: null });
      expect(song(again)).toMatchObject({ arrangement: null, arrangement_name: "" });
      expect("arrangement" in song(again)).toBe(true);
      expect(rawItems(rawNode(message, SUNDAY))[1].presentation.arrangement).toBeFalsy();
    });

    it.each([null, ""])("gives one to an entry ProPresenter never arranged, its name held as %j: the uuid alone, in upper case, its name left as it is", (name) => {
      const root = workspacePlaylists(document());
      const entry = treeOf(root).nodes.find((node) => node.meta?.name === "Be Thou My Vision")!;
      Object.assign(entry.meta.Kind.item.ItemType.presentation, { arrangement: null, arrangement_name: name });
      const { ops, again } = opsOf(arrange("Short"), documentOf(root));
      expect(ops.map((op) => op.content)).toEqual([{ type: "insert", key: "arrangement", value: AMAZING.arrangements[0].uuid.toUpperCase() }]);
      expect(song(again)).toMatchObject({ arrangement: AMAZING.arrangements[0].uuid.toUpperCase(), arrangement_name: name });
    });

    it("reads its uuid in either case, to give it another", () => {
      const { ops, message } = opsOf(arrange("Short"), arranged());
      expect(rawItems(rawNode(message, SUNDAY))[1].presentation.arrangement.string.toUpperCase()).toBe(AMAZING.arrangements[0].uuid);
      expect(ops.map((op) => op.content)).toEqual([{ type: "insert", key: "arrangement", value: AMAZING.arrangements[0].uuid.toUpperCase() }]);
    });

    it("takes off one Presenter Garage gave with its name, the name made \"\" as ProPresenter keeps it", () => {
      // As Presenter Garage wrote an arrangement before it wrote one as ProPresenter 22 does: its uuid in lower case, and its name.
      const root = workspacePlaylists(document());
      const entry = treeOf(root).nodes.find((node) => node.meta?.name === "Be Thou My Vision")!;
      Object.assign(entry.meta.Kind.item.ItemType.presentation, { arrangement: LONG.toLowerCase(), arrangement_name: "Long" });
      const { ops, again } = opsOf(arrange(null), documentOf(root));
      expect(song(again)).toMatchObject({ arrangement: null, arrangement_name: "" });
      expect(ops).toHaveLength(2);
    });

    it("gives another to one Presenter Garage gave with its name, the name made \"\" with it", () => {
      const root = workspacePlaylists(document());
      const entry = treeOf(root).nodes.find((node) => node.meta?.name === "Be Thou My Vision")!;
      Object.assign(entry.meta.Kind.item.ItemType.presentation, { arrangement: LONG.toLowerCase(), arrangement_name: "Long" });
      const { ops, again } = opsOf(arrange("Short"), documentOf(root));
      expect(song(again)).toMatchObject({ arrangement: AMAZING.arrangements[0].uuid.toUpperCase(), arrangement_name: "" });
      // The two values and nothing else.
      expect(ops).toHaveLength(2);
      expect(ops.map((op) => op.content)).toEqual(
        expect.arrayContaining([
          { type: "insert", key: "arrangement", value: AMAZING.arrangements[0].uuid.toUpperCase() },
          { type: "insert", key: "arrangement_name", value: "" },
        ])
      );
    });

    it("takes the arrangement off a missing song's entry pointed at a song with none asked, as it takes one off any entry", () => {
      const root = workspacePlaylists(document());
      const entry = treeOf(root).nodes.find((node) => node.meta?.name === "Be Thou My Vision")!;
      Object.assign(entry.meta.Kind.item.ItemType.presentation, { arrangement: LONG.toUpperCase(), arrangement_name: "Long" });
      const gone = (read: any) => new Set([String(rawItems(rawNode(read, SUNDAY))[1].uuid.string).toUpperCase()]);
      const { doc, message } = edited([{ kind: "pointEntry", playlist: "Services / Sunday", at: 1, name: "Be Thou My Vision", song: AMAZING }], {
        doc: documentOf(root),
        missing: gone,
      });
      // Found by its uuid: pointed at Amazing Grace, the entry takes its name.
      const pointed = treeOf(rootOf(doc)).byUuid.get(String(entry.meta.uuid).toUpperCase())!.meta.Kind.item.ItemType.presentation;
      expect(pointed).toMatchObject({ arrangement: null, arrangement_name: "" });
      expect("arrangement" in pointed).toBe(true);
      const now = rawItems(rawNode(message, SUNDAY))[1];
      expect(now.presentation.document_path.local.path).toBe(AMAZING.path);
      expect(now.presentation.arrangement).toBeFalsy();
    });

    it("writes in upper case an arrangement given that the entry, or the entry it copies, held in lower case", () => {
      // As Presenter Garage wrote an arrangement before it wrote one as ProPresenter 22 does: its uuid in lower case.
      const held = (arrangement: string, name: string) => {
        const root = workspacePlaylists(document());
        const entry = treeOf(root).nodes.find((node) => node.meta?.name === "Be Thou My Vision")!;
        Object.assign(entry.meta.Kind.item.ItemType.presentation, { arrangement, arrangement_name: name });
        return { root, entry };
      };
      const lower = () => held(LONG.toLowerCase(), "Long");
      const gone = (read: any) => new Set([String(rawItems(rawNode(read, SUNDAY))[1].uuid.string).toUpperCase()]);
      /** The entry pointed at a song with the same arrangement, and the ops on its arrangement's two keys. */
      const point = ({ root, entry }: ReturnType<typeof held>) => {
        const doc = documentOf(root);
        const from = doc.oplogVersion();
        const pointed = edited([{ kind: "pointEntry", playlist: "Services / Sunday", at: 1, name: "Be Thou My Vision", song: AMAZING, arrangement: "Long" }], { doc, missing: gone });
        const ops = doc
          .exportJsonUpdates(from, undefined, false)
          .changes.flatMap((change) => change.ops)
          .map((op) => op.content as any)
          .filter((content) => content.key === "arrangement" || content.key === "arrangement_name");
        return { ops, held: treeOf(rootOf(pointed.doc)).byUuid.get(String(entry.meta.uuid).toUpperCase())!.meta.Kind.item.ItemType.presentation };
      };
      // The uuid held is the one given, its case all that changes, and the name Presenter Garage wrote beside it made "".
      const pointed = point(lower());
      expect(pointed.held).toMatchObject({ arrangement: LONG.toUpperCase(), arrangement_name: "" });
      expect(pointed.ops).toHaveLength(2);
      expect(pointed.ops).toEqual(
        expect.arrayContaining([
          { type: "insert", key: "arrangement", value: LONG.toUpperCase() },
          { type: "insert", key: "arrangement_name", value: "" },
        ])
      );
      // As ProPresenter 22 holds it already: nothing set on either.
      expect(point(held(LONG.toUpperCase(), "")).ops).toEqual([]);
      // Added as a copy of that entry, which already holds the arrangement given.
      const added = edited([{ kind: "addEntry", playlist: "Later", source: { song: AMAZING, arrangement: "Long" } }], { doc: documentOf(lower().root) });
      const uuid = added.changes[0].kind === "addEntry" ? added.changes[0].uuid.toUpperCase() : "";
      expect(treeOf(rootOf(added.doc)).byUuid.get(uuid)!.meta.Kind.item.ItemType.presentation).toMatchObject({ arrangement: LONG.toUpperCase(), arrangement_name: "" });
    });

    it("refuses a read-back where the arrangement's key was taken out rather than set to null", () => {
      const doc = arranged();
      const before = rootOf(doc);
      const changes = planPlaylistChanges(playlistDocumentFromDatabase(before).message, arrange(null), { location: MAC, missing: new Set(), workspace: true });
      doc.setPeerId(42n);
      const made = editPlaylists(doc, changes, {});
      const tree = doc.getMap("root").get("playlists") as any;
      const node = tree.getNodes().find((n: any) => n.data.get("name") === "Be Thou My Vision");
      node.data.get("Kind").get("item").get("ItemType").get("presentation").delete("arrangement");
      doc.commit();
      expect(() => checkPlaylistWrite(doc, before, changes, made)).toThrow(FixError);
    });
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

  it("keeps an entry's fields the conversion does not read when its arrangement changes, and refuses a write that drops one", () => {
    const root = workspacePlaylists(document());
    const entry = treeOf(root).nodes.find((node) => node.meta?.name === "Be Thou My Vision")!;
    entry.meta.Kind.item.future_flag = "kept";
    const song = { ...AMAZING, path: "Libraries/Songs/Be Thou My Vision.pro", file: "Libraries/Songs/Be Thou My Vision.pro", name: "Be Thou My Vision" };
    const arrange: PlaylistRequest[] = [{ kind: "setArrangement", playlist: "Services / Sunday", at: 1, name: "Be Thou My Vision", arrangement: "Long", song }];
    const { doc } = edited(arrange, { doc: documentOf(root) });
    expect(treeOf(rootOf(doc)).byUuid.get(String(entry.meta.uuid).toUpperCase())!.meta.Kind.item.future_flag).toBe("kept");

    const fresh = documentOf(root);
    const before = rootOf(fresh);
    const changes = planPlaylistChanges(playlistDocumentFromDatabase(before).message, arrange, { location: MAC, missing: new Set(), workspace: true });
    fresh.setPeerId(42n);
    const made = editPlaylists(fresh, changes, {});
    const tree = fresh.getMap("root").get("playlists") as any;
    const node = tree.getNodes().find((n: any) => n.data.get("name") === "Be Thou My Vision");
    node.data.get("Kind").get("item").delete("future_flag");
    fresh.commit();
    expect(() => checkPlaylistWrite(fresh, before, changes, made)).toThrow(FixError);
  });

  describe("an entry replaced keeps every field of its song's URL the conversion does not read", () => {
    const vision = { path: "Libraries/Songs/Be Thou My Vision.pro", file: "Libraries/Songs/Be Thou My Vision.pro" };
    const song = { ...AMAZING, ...vision, name: "Be Thou My Vision" };
    const at = { playlist: "Services / Sunday", at: 1, name: "Be Thou My Vision" };
    const gone = (read: any) => new Set([String(rawItems(rawNode(read, SUNDAY))[1].uuid.string).toUpperCase()]);
    const cases: [string, PlaylistRequest[], (read: any) => Set<string>][] = [
      ["setArrangement", [{ kind: "setArrangement", ...at, arrangement: "Long", song }], () => new Set()],
      ["pointEntry", [{ kind: "pointEntry", ...at, song: AMAZING }], gone],
      ["followSong", [{ kind: "followSong", ...at, from: vision, to: { path: "Libraries/Songs/Vision.pro", file: "Libraries/Songs/Vision.pro" } }], () => new Set()],
    ];
    /** The library with the entry's URL holding two fields no schema declares: a true boolean and a number not 0, which a write made from the conversion would reset. */
    function holding() {
      const root = workspacePlaylists(document());
      const entry = treeOf(root).nodes.find((node) => node.meta?.name === "Be Thou My Vision")!;
      Object.assign(entry.meta.Kind.item.ItemType.presentation.document_path, { bookmarked: true, generation: 7 });
      return { root, uuid: String(entry.meta.uuid).toUpperCase() };
    }
    const urlOf = (doc: LoroDoc, uuid: string) => treeOf(rootOf(doc)).byUuid.get(uuid)!.meta.Kind.item.ItemType.presentation.document_path;

    it.each(cases)("%s", (_, requests, missing) => {
      const { root, uuid } = holding();
      const { doc } = edited(requests, { doc: documentOf(root), missing });
      expect(urlOf(doc, uuid)).toMatchObject({ bookmarked: true, generation: 7 });

      // Lost in the write, the read-back refuses it.
      const fresh = documentOf(root);
      const before = rootOf(fresh);
      const read = playlistDocumentFromDatabase(before).message;
      const changes = planPlaylistChanges(read, requests, { location: MAC, missing: missing(read) });
      fresh.setPeerId(42n);
      const made = editPlaylists(fresh, changes, {});
      const node = (fresh.getMap("root").get("playlists") as any).getNodes().find((n: any) => n.data.get("name") === (requests[0].kind === "pointEntry" ? "Amazing Grace" : "Be Thou My Vision"));
      const url = node.data.get("Kind").get("item").get("ItemType").get("presentation").get("document_path");
      url.set("bookmarked", false);
      url.set("generation", 0);
      fresh.commit();
      expect(() => checkPlaylistWrite(fresh, before, changes, made)).toThrow(FixError);
    });

    it("refuses an entry whose URL no longer holds what the plan read", () => {
      const { root } = holding();
      const doc = documentOf(root);
      const before = rootOf(doc);
      const read = playlistDocumentFromDatabase(before).message;
      const changes = planPlaylistChanges(read, cases[2][1], { location: MAC, missing: new Set(), workspace: true });
      // ProPresenter has pointed the entry elsewhere since the plan.
      const node = (doc.getMap("root").get("playlists") as any).getNodes().find((n: any) => n.data.get("name") === "Be Thou My Vision");
      node.data.get("Kind").get("item").get("ItemType").get("presentation").get("document_path").get("RelativeFilePath").get("local").set("path", "Libraries/Songs/Elsewhere.pro");
      doc.commit();
      doc.setPeerId(42n);
      expect(() => editPlaylists(doc, changes, {})).toThrow(expect.objectContaining({ reason: "documentShape" }));
    });

    it("sets nothing of the URL for a change of arrangement", () => {
      const { root, uuid } = holding();
      const before = structuredClone(treeOf(root).byUuid.get(uuid)!.meta.Kind.item.ItemType.presentation.document_path);
      const { doc } = edited(cases[0][1], { doc: documentOf(root) });
      expect(urlOf(doc, uuid)).toEqual(before);
    });
  });

  it("takes the top as the conversion does: one group alone, never a lone playlist", () => {
    const { root } = library();
    const { nodes, byUuid } = treeOf(root);
    expect(kindTag(byUuid.get(ROOT)?.meta)).toBe("group");
    const playlist = nodes.find((node) => kindTag(node.meta) === "playlist")!;
    expect(treeOf({ [TREE]: [playlist] }).byUuid.has(ROOT)).toBe(false);
  });

  describe("a media entry, from the workspace's own media bin", () => {
    /** A media bin as its `PlaylistMedia` snapshot holds it, and its one entry as the conversion reads it: what a plan is made from. */
    function bin(name = "Dawn 01", uuids: Parameters<typeof mediaBin>[1] = {}) {
      const root = mediaBin(name, uuids);
      const doc = documentOf(root);
      const snapshot = doc.export({ mode: "snapshot" });
      doc.free();
      const read = playlistDocumentFromDatabase(root).message;
      return { snapshot, entry: rawItems(rawChildren(read.root_node)[0])[0] };
    }
    const add = (entry: unknown): PlaylistRequest[] => [{ kind: "addEntry", playlist: "Later", source: { media: entry, name: "Dawn 01" } }];
    const element = (meta: any) => meta.Kind.item.ItemType.cue.actions[0].ActionTypeData.media.element;

    it("puts the bin's entry in whole, its file and provider kept, every uuid it owns a new one", () => {
      const { snapshot, entry } = bin();
      const { doc, message, changes } = edited(add(entry), { bin: snapshot });
      expect(names(message, LATER)).toEqual(["Dawn 01"]);
      const uuid = changes[0].kind === "addEntry" ? changes[0].uuid : "";
      const meta = treeOf(rootOf(doc)).byUuid.get(uuid.toUpperCase())!.meta;
      expect(element(meta).TypeProperties.video.source.SourceType.file.url.absolute_string).toBe(DAWN.url);
      expect(element(meta).provider).toEqual({ parent_id: null, rendition_id: null, provider: "procontent", item_id: DAWN.item, content_version: null });
      const cue = meta.Kind.item.ItemType.cue;
      // The entry, its cue, its action and its media, the media's too: none the bin's.
      const owned = [meta.uuid, cue.uuid, cue.actions[0].uuid, element(meta).uuid];
      expect(new Set([...owned, DAWN.uuid, DAWN.cue, DAWN.action, DAWN.element].map((u: string) => u.toUpperCase())).size).toBe(8);
      for (const uuid of ownedInMap(meta)) expect(ownedInMap(mediaEntryOf(mediaBin()))).not.toContain(uuid);
    });

    it("gives the entry new uuids as the bin's holds them: none where it holds none, one where two share one", () => {
      for (const uuids of [{ action: null }, { cue: DAWN.uuid }]) {
        const { snapshot, entry } = bin("Dawn 01", uuids);
        const { doc, changes } = edited(add(entry), { bin: snapshot });
        const uuid = changes[0].kind === "addEntry" ? changes[0].uuid : "";
        const meta = treeOf(rootOf(doc)).byUuid.get(uuid.toUpperCase())!.meta;
        const cue = meta.Kind.item.ItemType.cue;
        // As ProPresenter 22 gives a media entry its cue's uuid: the copy's two share their new one.
        if (uuids.cue) expect(cue.uuid.toUpperCase()).toBe(meta.uuid.toUpperCase());
        else expect(cue.actions[0].uuid).toBeUndefined();
        for (const uuid of ownedInMap(meta)) expect(ownedInMap(mediaEntryOf(mediaBin("Dawn 01", uuids)))).not.toContain(uuid);
        expect(element(meta).TypeProperties.video.source.SourceType.file.url.absolute_string).toBe(DAWN.url);
      }
    });

    it("refuses a bin entry holding a uuid it neither owns nor names something by, and a put read back sharing one", () => {
      // A uuid in a field the conversion leaves out: nobody can say whether the copy should own it.
      const root = mediaBin();
      mediaEntryOf(root).Kind.item.ItemType.cue.actions[0].ActionTypeData.media.element.unknown_link = "EEEEEEEE-0000-4000-8000-0000000000AA";
      const doc = documentOf(root);
      const odd = doc.export({ mode: "snapshot" });
      doc.free();
      const read = rawItems(rawChildren(playlistDocumentFromDatabase(root).message.root_node)[0])[0];
      expect(() => edited(add(read), { bin: odd })).toThrow(expect.objectContaining({ reason: "lossy" }));

      // A reference that is also a uuid the entry owns: renaming it would leave the copy naming nothing.
      const looped = mediaBin();
      const loopedMedia = mediaEntryOf(looped).Kind.item.ItemType.cue.actions[0].ActionTypeData.media.element;
      loopedMedia.asset_id = loopedMedia.uuid;
      const loopedDoc = documentOf(looped);
      const loopedBin = loopedDoc.export({ mode: "snapshot" });
      loopedDoc.free();
      const loopedRead = rawItems(rawChildren(playlistDocumentFromDatabase(looped).message.root_node)[0])[0];
      expect(() => edited(add(loopedRead), { bin: loopedBin })).toThrow(expect.objectContaining({ reason: "lossy" }));

      // Written with the bin's media uuid kept, as the entry ProPresenter 22 could not open held it: refused on reading back.
      const { snapshot, entry } = bin();
      const library0 = library().doc;
      const before = rootOf(library0);
      const planned = planPlaylistChanges(playlistDocumentFromDatabase(before).message, add(entry), { location: MAC, missing: new Set(), workspace: true });
      const media = mediaBinEntries(snapshot, mediaWanted(planned));
      const changes = withMediaHashes(planned, media);
      library0.setPeerId(42n);
      const made = editPlaylists(library0, changes, {}, media);
      const uuid = changes[0].kind === "addEntry" ? changes[0].uuid.toUpperCase() : "";
      const tree = library0.getMap("root").get("playlists") as any;
      const node = tree.getNodes().find((n: any) => String(n.data.get("uuid")).toUpperCase() === uuid);
      const at = (map: any, ...keys: (string | number)[]) => keys.reduce((m, k) => m.get(k), map);
      at(node.data, "Kind", "item", "ItemType", "cue", "actions", 0, "ActionTypeData", "media", "element").set("uuid", DAWN.element);
      library0.commit();
      expect(() => checkPlaylistWrite(library0, before, changes, made)).toThrow(expect.objectContaining({ reason: "verifyFailed" }));
    });

    it("refuses a put read back without its file", () => {
      const { snapshot, entry } = bin();
      const { doc } = library();
      const before = rootOf(doc);
      const planned = planPlaylistChanges(playlistDocumentFromDatabase(before).message, add(entry), { location: MAC, missing: new Set(), workspace: true });
      const media = mediaBinEntries(snapshot, mediaWanted(planned));
      const changes = withMediaHashes(planned, media);
      doc.setPeerId(42n);
      const made = editPlaylists(doc, changes, {}, media);
      const uuid = changes[0].kind === "addEntry" ? changes[0].uuid.toUpperCase() : "";
      const tree = doc.getMap("root").get("playlists") as any;
      const node = tree.getNodes().find((n: any) => String(n.data.get("uuid")).toUpperCase() === uuid);
      const at = (map: any, ...keys: (string | number)[]) => keys.reduce((m, k) => m.get(k), map);
      at(node.data, "Kind", "item", "ItemType", "cue", "actions", 0, "ActionTypeData", "media", "element", "TypeProperties", "video", "source", "SourceType", "file").delete("url");
      doc.commit();
      expect(() => checkPlaylistWrite(doc, before, changes, made)).toThrow(expect.objectContaining({ reason: "verifyFailed" }));
    });

    it("refuses as stale a bin entry renamed since the plan, gone, or not read at all", () => {
      const { entry } = bin();
      const renamed = bin("Dawn 02").snapshot;
      expect(() => edited(add(entry), { bin: renamed })).toThrow(expect.objectContaining({ reason: "stale" }));
      const empty = documentOf({ ...mediaBin(), playlists: [] });
      const gone = empty.export({ mode: "snapshot" });
      empty.free();
      expect(() => edited(add(entry), { bin: gone })).toThrow(expect.objectContaining({ reason: "stale" }));
      expect(() => edited(add(entry))).toThrow(expect.objectContaining({ reason: "stale" }));
    });

    it("hashes an entry by every key it holds, one named cid too", () => {
      const hash = (cid: string) => {
        const json: any = mediaBin();
        json.playlists[0].children[0].children[0].meta.cid = cid;
        const doc = documentOf(json);
        const snapshot = doc.export({ mode: "snapshot" });
        doc.free();
        return mediaBinEntries(snapshot, [DAWN.uuid]).get(DAWN.uuid)!.hash;
      };
      expect(hash("a")).not.toBe(hash("b"));
      expect(hash("a")).toBe(hash("a"));
    });

    it("refuses as stale a bin entry whose file changed since the plan, though the conversion reads it the same", () => {
      const { snapshot, entry } = bin();
      const { doc } = library();
      const planned = planPlaylistChanges(playlistDocumentFromDatabase(rootOf(doc)).message, add(entry), { location: MAC, missing: new Set(), workspace: true });
      const changes = withMediaHashes(planned, mediaBinEntries(snapshot, mediaWanted(planned)));
      const moved = documentOf(mediaBin("Dawn 01", { url: "file:///Users/me/Movies/Dusk.mov" }));
      const now = moved.export({ mode: "snapshot" });
      moved.free();
      expect(() => editPlaylists(doc, changes, {}, mediaBinEntries(now, mediaWanted(changes)))).toThrow(expect.objectContaining({ reason: "stale" }));
      expect(() => editPlaylists(doc, planned, {}, mediaBinEntries(snapshot, mediaWanted(planned)))).toThrow(expect.objectContaining({ reason: "stale" }));
    });
  });

  it("refuses a header whose template changed since the plan was made, in anything at all, or was planned without its fingerprint", () => {
    const read = document({ headerColor: { red: 1, green: 0.25, blue: 0.5, alpha: 1 }, headerTimer: true });
    const doc = documentOf(workspacePlaylists(read));
    const message = playlistDocumentFromDatabase(rootOf(doc)).message;
    const planned = planPlaylistChanges(message, [{ kind: "addEntry", playlist: "Later", source: { header: "Notes" } }], { location: MAC, missing: new Set(), workspace: true });
    const changes = withTemplateHashes(planned, doc.export({ mode: "snapshot" }));
    expect(() => editPlaylists(documentOf(workspacePlaylists(read)), planned, {})).toThrow(expect.objectContaining({ reason: "stale" }));
    // Changed since in a field the conversion does not read, which neither the plan nor its entry would show.
    const changed = documentOf(workspacePlaylists(read));
    const template = (changed.getMap("root").get("playlists") as LoroTree).getNodes().find((n) => n.data.get("uuid") === (changes[0] as any).template.toLowerCase() || String(n.data.get("uuid")).toUpperCase() === (changes[0] as any).template.toUpperCase())!;
    template.data.set("hidden_note", "changed");
    changed.commit();
    expect(() => editPlaylists(changed, changes, {})).toThrow(expect.objectContaining({ reason: "stale" }));
    // Unchanged, it is written.
    expect(() => editPlaylists(documentOf(workspacePlaylists(read)), changes, {})).not.toThrow();
  });

  it("refuses a header copied from one the same plan takes away, or from one gone since the plan was made", () => {
    const read = document({ headerColor: { red: 1, green: 0.25, blue: 0.5, alpha: 1 } });
    const message = playlistDocumentFromDatabase(rootOf(documentOf(workspacePlaylists(read)))).message;
    const plan = (requests: PlaylistRequest[]) =>
      withTemplateHashes(planPlaylistChanges(message, requests, { location: MAC, missing: new Set() }), documentOf(workspacePlaylists(read)).export({ mode: "snapshot" }));
    const added = plan([{ kind: "addEntry", playlist: "Later", source: { header: "Notes" } }]);
    const removed = plan([{ kind: "removeEntry", playlist: "Services / Sunday", at: 0, name: "Welcome" }]);
    const welcome = String((rawItems(rawNode(message, SUNDAY))[0] as any).uuid.string).toUpperCase();
    expect(String((added[0] as any).template).toUpperCase()).toBe(welcome);
    // Planned apart and put in one plan: the copy would be made from the node the next change deletes.
    expect(() => editPlaylists(documentOf(workspacePlaylists(read)), [...added, ...removed], {})).toThrow(expect.objectContaining({ reason: "newContainer" }));
    // Its template deleted since, by another hand: nothing is copied.
    const gone = documentOf(workspacePlaylists(read));
    editPlaylists(gone, removed, {});
    expect(() => editPlaylists(gone, added, {})).toThrow(expect.objectContaining({ reason: "stale" }));
  });

  it("refuses a header in a library holding none to copy, saying so", () => {
    const root = workspacePlaylists(document());
    const drop = (nodes: any[]): any[] => nodes.filter((n) => n.meta?.Kind?.item?.ItemType?.__tag !== "header").map((n) => ({ ...n, children: drop(n.children ?? []) }));
    root.playlists = drop(root.playlists);
    expect(() => edited([{ kind: "addEntry", playlist: "Later", source: { header: "Offering" } }], { doc: documentOf(root) })).toThrow(
      expect.objectContaining({ reason: "noTemplate" })
    );
  });
});
