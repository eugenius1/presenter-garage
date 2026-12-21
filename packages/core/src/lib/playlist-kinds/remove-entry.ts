import { applyOperationsInPlace } from "../operations";
import type { EntryRemove, PlaylistRequest } from "../playlist-change";
import { TREE } from "../playlist-database";
import type { PlaylistKind } from "../playlist-kinds";
import { loroNode, modelNode, playlistOnly, takeFromModel } from "./shared";

/** An entry taken out of its playlist: in ProPresenter 22, its node deleted. */

type Request = Extract<PlaylistRequest, { kind: "removeEntry" }>;

export const removeEntry: PlaylistKind<EntryRemove, Request> = {
  resolve(request, ctx) {
    const node = playlistOnly(ctx.playlist(request.playlist, request), ctx.now, request);
    const { item } = ctx.entry(node, request.at, request.name, request);
    return { kind: "removeEntry", playlist: node.id, entry: item.uuid.string, name: item.name ?? "" };
  },

  touches: (change) => [change.playlist],
  owns: (change) => [change.entry],

  toMessage(doc, change) {
    applyOperationsInPlace(doc, [{ kind: "removeItem", playlistUuid: change.playlist, itemUuid: change.entry, itemName: change.name }]);
  },

  expect(model, change) {
    takeFromModel(modelNode(model, change.playlist), change.entry);
  },

  toLoro(change, at) {
    return { values: [], ops: [{ op: "deleteNode", tree: TREE, node: loroNode(at, change.entry).id }] };
  },
};
