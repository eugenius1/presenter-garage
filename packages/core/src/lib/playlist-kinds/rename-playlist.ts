import { applyOperationsInPlace } from "../operations";
import { PlaylistError, ROOT, type PlaylistRename, type PlaylistRequest } from "../playlist-change";
import { nodePath } from "../playlist-database";
import type { PlaylistKind } from "../playlist-kinds";
import { checkName, loroNode, modelNode, playlistOnly, sameName, withName } from "./shared";

/** A playlist's name, which no other playlist or folder beside it may have. A folder is not renamed here (#90). */

type Request = Extract<PlaylistRequest, { kind: "renamePlaylist" }>;

export const renamePlaylist: PlaylistKind<PlaylistRename, Request> = {
  resolve(request, ctx) {
    const node = ctx.playlist(request.playlist, request);
    // One this plan makes is made under the name it is to have.
    if (!ctx.read.nodes.has(node.uuid)) throw new PlaylistError("createdHere", request);
    playlistOnly(node, ctx.now, request);
    checkName(request.name, request);
    if (request.name === node.name) throw new PlaylistError("unchanged", request);
    const siblings = (node.parent !== undefined ? ctx.now.nodes.get(node.parent)?.children : undefined) ?? [];
    if (siblings.some((uuid) => uuid !== node.uuid && sameName(ctx.now.nodes.get(uuid)?.name ?? "", request.name))) throw new PlaylistError("nameTaken", request);
    return { kind: "renamePlaylist", playlist: node.id, folder: node.parent ?? ROOT, from: node.name, to: request.name };
  },

  // Its folder too: the name is checked against the playlists beside it only at plan time.
  touches: (change) => [change.playlist, change.folder],
  owns: (change) => [change.playlist],

  toMessage(doc, change) {
    applyOperationsInPlace(doc, [{ kind: "renamePlaylist", playlistUuid: change.playlist, from: change.from, to: change.to }]);
  },

  expect(model, change) {
    const node = modelNode(model, change.playlist);
    node.name = change.to;
    node.own = withName(node.own, change.to);
  },

  toLoro(change, at) {
    return { values: [{ path: nodePath(loroNode(at, change.playlist)), key: "name", value: change.to }], ops: [] };
  },
};
