import { FixError } from "../fixes";
import { applyOperationsInPlace } from "../operations";
import { PlaylistError, type EntryMove, type PlaylistRequest } from "../playlist-change";
import { TREE } from "../playlist-database";
import type { PlaylistKind } from "../playlist-kinds";
import { beforeNode, insertInModel, loroNode, modelNode, placeIn, playlistOnly, rawNode, takeFromModel, up } from "./shared";

/**
 * An entry moved within its playlist or into another, before the entry at
 * a place there or at its end: in ProPresenter 22 a tree move, so the
 * entry stays the node it was.
 */

type Request = Extract<PlaylistRequest, { kind: "moveEntry" }>;

export const moveEntry: PlaylistKind<EntryMove, Request> = {
  resolve(request, ctx) {
    const from = playlistOnly(ctx.playlist(request.playlist, request), ctx.now, request);
    const { item } = ctx.entry(from, request.at, request.name, request);
    const entry: string = item.uuid.string;
    const to = playlistOnly(ctx.playlist(request.to, request), ctx.now, request);
    const before = ctx.before(to, request.toAt, request);
    if (before !== undefined && up(before) === up(entry)) throw new PlaylistError("unchanged", request);
    if (to.uuid === from.uuid) {
      const items = (from.items ?? []).map((i) => i.uuid);
      const at = items.indexOf(up(entry));
      const next = items[at + 1];
      if (before === undefined ? at === items.length - 1 : next === up(before)) throw new PlaylistError("unchanged", request);
    }
    return { kind: "moveEntry", playlist: from.id, entry, name: item.name ?? "", to: to.id, ...(before !== undefined ? { before } : {}) };
  },

  touches: (change) => (up(change.to) === up(change.playlist) ? [change.playlist] : [change.playlist, change.to]),
  owns: () => [],

  toMessage(doc, change) {
    const from = rawNode(doc, change.playlist);
    const to = rawNode(doc, change.to);
    const itemUuid = from.items?.items?.[placeIn(from, change.entry)]?.uuid?.string;
    if (itemUuid === undefined) throw new FixError("stale");
    const toUuid = to.uuid.string;
    if (from !== to) applyOperationsInPlace(doc, [{ kind: "moveItem", itemUuid, itemName: change.name, fromPlaylistUuid: from.uuid.string, toPlaylistUuid: toUuid }]);
    // Where it goes, counted in the playlist without it: at its end, or where the entry it goes before is.
    let toIndex = Number.MAX_SAFE_INTEGER;
    if (change.before !== undefined) {
      const anchor = placeIn(to, change.before);
      if (anchor < 0) throw new FixError("stale");
      toIndex = anchor - (placeIn(to, itemUuid) < anchor ? 1 : 0);
    }
    applyOperationsInPlace(doc, [{ kind: "reorderItem", playlistUuid: toUuid, itemUuid, itemName: change.name, toIndex }]);
  },

  expect(model, change) {
    const entry = takeFromModel(modelNode(model, change.playlist), change.entry);
    insertInModel(modelNode(model, change.to), entry, change.before);
  },

  toLoro(change, at) {
    const before = beforeNode(at, change.before);
    return { values: [], ops: [{ op: "moveNode", tree: TREE, node: loroNode(at, change.entry).id, parent: loroNode(at, change.to).id, ...(before ? { before } : {}) }] };
  },
};
