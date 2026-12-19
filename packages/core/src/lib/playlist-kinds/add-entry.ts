import { FixError } from "../fixes";
import { applyOperationsInPlace } from "../operations";
import { decodeEntry, PlaylistError, type EntryAdd, type PlaylistRequest } from "../playlist-change";
import { copiedFrom, entryJson, entryMeta, itemType, kindTag, TREE } from "../playlist-database";
import type { PlaylistKind } from "../playlist-kinds";
import { headerEntry, mediaEntry } from "../playlists";
import { beforeNode, checkName, insertInModel, loroNode, modelNode, placeIn, plannedEntry, playlistOnly, rawNode, songEntry, up } from "./shared";

/**
 * An entry put in a playlist, before the one at a place or at its end: a
 * song, playing one of its arrangements or its own; a header; or media,
 * copied whole from the media bin. In ProPresenter 22 it is a copy of an
 * entry of the same kind the document holds, made to hold the new one.
 */

type Request = Extract<PlaylistRequest, { kind: "addEntry" }>;

/** The member of `ItemType` each kind of entry is, as a snapshot tags it. */
const TAG = { presentation: "presentation", header: "header", media: "cue" } as const;

export const addEntry: PlaylistKind<EntryAdd, Request> = {
  resolve(request, ctx) {
    const node = playlistOnly(ctx.playlist(request.playlist, request), ctx.now, request);
    const before = ctx.before(node, request.at, request);
    const source = request.source;
    let entry;
    if ("song" in source) {
      const { item, arrangement } = songEntry(source.song, source.arrangement, ctx.location, request);
      entry = plannedEntry(item, "presentation", source.song, arrangement);
    } else if ("header" in source) {
      checkName(source.header, request);
      entry = plannedEntry(headerEntry(source.header), "header");
    } else {
      let item;
      try {
        item = mediaEntry(source.media);
      } catch {
        throw new PlaylistError("notAMedia", request);
      }
      entry = { ...plannedEntry(item, "media"), name: String(item.name || source.name) };
    }
    return { kind: "addEntry", playlist: node.id, ...(before !== undefined ? { before } : {}), entry, uuid: decodeEntry(entry).uuid.string };
  },

  touches: (change) => [change.playlist],
  owns: (change) => [change.uuid],

  toMessage(doc, change) {
    const playlist = rawNode(doc, change.playlist);
    const index = change.before === undefined ? undefined : placeIn(playlist, change.before);
    if (index !== undefined && index < 0) throw new FixError("stale");
    applyOperationsInPlace(doc, [{ kind: "insertItem", playlistUuid: playlist.uuid.string, itemName: change.entry.name, entry: decodeEntry(change.entry), ...(index !== undefined ? { index } : {}) }]);
  },

  expect(model, change) {
    insertInModel(modelNode(model, change.playlist), { uuid: up(change.uuid), id: change.uuid, json: entryJson(decodeEntry(change.entry)) }, change.before);
  },

  toLoro(change, at) {
    const item = decodeEntry(change.entry);
    const tag = TAG[change.entry.kind];
    const { node, sets } = copiedFrom(
      at,
      (meta) => kindTag(meta) === "item" && itemType(meta) === tag,
      (meta) => entryMeta(item, meta)
    );
    const before = beforeNode(at, change.before);
    return {
      values: [],
      ops: [{ op: "copyNode", tree: TREE, node: node.id, parent: loroNode(at, change.playlist).id, ...(before ? { before } : {}), renames: [[node.meta.uuid, change.uuid.toLowerCase()]], sets }],
    };
  },
};
