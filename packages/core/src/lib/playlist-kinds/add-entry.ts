import { FixError } from "../fixes";
import { applyOperationsInPlace } from "../operations";
import { decodeEntry, PlaylistError, type EntryAdd, type PlaylistRequest } from "../playlist-change";
import { copiedFrom, entryJson, entryMeta, itemType, kindTag, TREE, type PlaylistLoroContext } from "../playlist-database";
import { playlistNodeMessage } from "../database";
import type { StructureOp } from "../database-structure";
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

/** The uuids a media entry owns, in order: its own, its cue's, and each action's. What `mediaEntry()` gives new ones. */
const ownedUuids = (item: any): string[] => [item?.uuid?.string, item?.cue?.uuid?.string, ...(item?.cue?.actions ?? []).map((a: any) => a?.uuid?.string)].map((u) => String(u ?? ""));

/**
 * A ProPresenter 22 media entry: the media bin's entry as the workspace's own
 * `PlaylistMedia` document holds it, never as a `.pro` file or the
 * conversion has it, which leave out its file's url and its `provider`. It
 * must still be the one planned, by the hash of the whole entry as the plan
 * read it, its file's url included, and its name and everything the
 * conversion reads of it unchanged (`stale` otherwise), and it is put in
 * whole, the uuids it owns given the plan's new ones.
 */
function fromMediaBin(change: EntryAdd, at: PlaylistLoroContext): StructureOp {
  const found = at.media?.(change.media!.uuid);
  if (!found || !change.media!.hash || found.hash !== change.media!.hash || String(found.meta?.name ?? "") !== change.media!.name || kindTag(found.meta) !== "item" || itemType(found.meta) !== TAG.media) throw new FixError("stale");
  const bin = playlistNodeMessage(found.meta) as any;
  const planned = decodeEntry(change.entry) as any;
  const from = ownedUuids(bin);
  const to = ownedUuids(planned);
  if (from.length !== to.length || from[0] === "" || to.includes("")) throw new FixError("stale");
  // The bin's entry as the plan was made from it, with the plan's uuids: anything else changed since is stale.
  const again = mediaEntryWith(bin, to);
  if (entryJson(again) !== entryJson(planned)) throw new FixError("stale");
  const before = beforeNode(at, change.before);
  // Each uuid renamed wherever the entry names it; one it lacks, or shares with another it owns, also set where it belongs.
  const once = (uuid: string) => uuid !== "" && from.filter((u) => up(u) === up(uuid)).length === 1;
  const renames = from.flatMap((uuid, i): [string, string][] => (once(uuid) ? [[uuid, to[i].toLowerCase()]] : []));
  const sets = from.flatMap((uuid, i) => (!once(uuid) ? [{ path: ownedPath(i), key: "uuid", value: to[i].toLowerCase() }] : []));
  return { op: "putNode", tree: TREE, parent: loroNode(at, change.playlist).id, ...(before ? { before } : {}), node: found.typed, renames, ...(sets.length > 0 && { sets }) };
}

/** Where the `i`th uuid of `ownedUuids()` is in an entry's node: its own, its cue's, or an action's. */
const ownedPath = (i: number): (string | number)[] => (i === 0 ? [] : ["Kind", "item", "ItemType", "cue", ...(i === 1 ? [] : ["actions", i - 2])]);

/** A media bin entry, decoded, with the uuids it owns set to `uuids`, in `ownedUuids()`' order. */
function mediaEntryWith(bin: any, uuids: string[]): any {
  const copy = structuredClone(bin);
  copy.uuid = { string: uuids[0] };
  copy.cue.uuid = { string: uuids[1] };
  (copy.cue.actions ?? []).forEach((action: any, i: number) => (action.uuid = { string: uuids[2 + i] }));
  return copy;
}

/** The member of `ItemType` each kind of entry is, as a snapshot tags it. */
const TAG = { presentation: "presentation", header: "header", media: "cue" } as const;

export const addEntry: PlaylistKind<EntryAdd, Request> = {
  resolve(request, ctx) {
    const node = playlistOnly(ctx.playlist(request.playlist, request), ctx.now, request);
    const before = ctx.before(node, request.at, request);
    const source = request.source;
    let entry;
    let media: EntryAdd["media"];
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
      const bin = source.media as any;
      media = { uuid: String(bin?.uuid?.string ?? ""), name: String(bin?.name ?? "") };
    }
    return { kind: "addEntry", playlist: node.id, ...(before !== undefined ? { before } : {}), entry, uuid: decodeEntry(entry).uuid.string, ...(media && { media }) };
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
    if (change.entry.kind === "media" && change.media) return { values: [], ops: [fromMediaBin(change, at)] };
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
