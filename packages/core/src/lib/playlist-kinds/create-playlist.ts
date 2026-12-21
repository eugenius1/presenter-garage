import { messageType, newUuid } from "../decode";
import { applyOperationsInPlace } from "../operations";
import { linkedAbove, ownFields } from "../playlist-model";
import { PlaylistError, ROOT, type PlaylistCreate, type PlaylistRequest } from "../playlist-change";
import { copiedFrom, kindTag, ownOfCopy, TREE } from "../playlist-database";
import type { PlaylistKind } from "../playlist-kinds";
import { checkName, loroNode, modelNode, sameName, up } from "./shared";

/**
 * An empty playlist, in a folder or at the top, under a name no other
 * playlist or folder there has. In a `.pro` workspace it is made as the
 * media bin tool makes one (`operations.ts`); in ProPresenter 22 it is a
 * copy of a playlist the document holds, with none of what makes that one
 * its own: its hot key, its link to a Planning Center plan or a folder,
 * its timing, what triggers it at startup.
 */

const Playlist = messageType("rv.data.Playlist");

/** A playlist's own fields a new one does not take from the one it is copied from. */
const NOT_COPIED = ["hot_key", "startup_info", "smart_directory_path", "targeted_layer_uuid", "cues", "LinkData", "timecode_enabled", "timing", "children", "ChildrenType"];

type Request = Extract<PlaylistRequest, { kind: "createPlaylist" }>;

export const createPlaylist: PlaylistKind<PlaylistCreate, Request> = {
  resolve(request, ctx) {
    const parts = request.playlist.split(" / ");
    const name = parts.pop()!;
    const parent = parts.length === 0 ? ctx.now.nodes.get(ROOT)! : ctx.playlist(parts.join(" / "), request);
    if (!parent.children) throw new PlaylistError("notAFolder", request);
    if (linkedAbove(ctx.now, parent.uuid)) throw new PlaylistError("linked", request);
    checkName(name, request);
    if (parent.children.some((child) => sameName(ctx.now.nodes.get(child)?.name ?? "", name))) throw new PlaylistError("nameTaken", request);
    return { kind: "createPlaylist", uuid: newUuid().string, name, ...(parent.uuid !== ROOT && { parent: parent.id }) };
  },

  touches: (change) => [change.parent ?? ROOT],
  owns: (change) => [change.uuid],

  toMessage(doc, change) {
    applyOperationsInPlace(doc, [{ kind: "createPlaylist", uuid: change.uuid, name: change.name, ...(change.parent && { parentUuid: change.parent }) }]);
  },

  expect(model, change, made) {
    const parent = modelNode(model, change.parent ?? ROOT);
    const uuid = up(change.uuid);
    model.nodes.set(uuid, {
      uuid,
      id: change.uuid,
      own: made.own.get(uuid) ?? ownFields(Playlist.fromObject({ uuid: { string: change.uuid }, name: change.name })),
      name: change.name,
      parent: parent.uuid,
      items: [],
      linked: false,
    });
    (parent.children ??= []).push(uuid);
  },

  toLoro(change, at) {
    const parent = loroNode(at, change.parent ?? ROOT);
    const { node, sets } = copiedFrom(
      at,
      (meta) => kindTag(meta) === "playlist" && !meta?.Kind?.playlist?.LinkData?.__tag,
      (meta) => {
        const own = { ...(meta?.Kind?.playlist ?? {}) };
        for (const key of NOT_COPIED) delete own[key];
        return { ...meta, name: change.name, Kind: { __tag: "playlist", playlist: own } };
      }
    );
    return {
      values: [],
      ops: [{ op: "copyNode", tree: TREE, node: node.id, parent: parent.id, renames: [[node.meta.uuid, change.uuid.toLowerCase()]], sets }],
      own: [up(change.uuid), ownOfCopy(node.meta, sets, change.uuid)],
    };
  },
};
