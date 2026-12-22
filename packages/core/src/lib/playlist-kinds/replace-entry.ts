import { FixError } from "../fixes";
import { applyOperationsInPlace } from "../operations";
import { DOUBLE, type ValueEdit } from "../database-structure";
import { decodeEntry, PlaylistError, type EntryReplace, type PlaylistRequest } from "../playlist-change";
import { entryJson, nodePath, setsToHold, workspaceForm } from "../playlist-database";
import { messageType } from "../decode";
import type { PlaylistKind, PlaylistResolveContext } from "../playlist-kinds";
import type { PlaylistLoroContext } from "../playlist-database";
import { arrangementOf, playingArrangement, insertInModel, loroNode, modelNode, plannedEntry, playlistOnly, rawNode, songEntry, takeFromModel } from "./shared";

/**
 * An entry made again with one thing changed, keeping its uuid and its
 * place: a song's arrangement (`setArrangement`), or a missing song's entry
 * pointed at a song of the workspace (`pointEntry`). The entry is the one
 * it was with only its name, its song's paths and its arrangement changed,
 * every other field kept, as are the fields of a ProPresenter 22 entry's
 * node the conversion does not read: there only those keys are set, as
 * plain values, and the read-back holds the rest of the node's map to the
 * map as read (`outside()`).
 */

const Item = messageType("rv.data.PlaylistItem");

/** What a replacement may set in a song's entry: in its node, `name`, and these of what it plays. */
const SONG_KEYS = ["document_path", "arrangement", "arrangement_name"] as const;

/** The song an entry's node plays, as a snapshot holds it. */
const songIn = (meta: any): any => meta?.Kind?.item?.ItemType?.presentation;

/** A song entry's node with what a replacement may set taken out: the read-back holds the rest to the map as read. */
export function outside(meta: any): any {
  const copy = structuredClone(meta ?? {});
  delete copy.name;
  const song = songIn(copy);
  if (song) for (const key of SONG_KEYS) delete song[key];
  return copy;
}

type SetRequest = Extract<PlaylistRequest, { kind: "setArrangement" }>;
type PointRequest = Extract<PlaylistRequest, { kind: "pointEntry" }>;

/** Whether a value holds a number marked a double, at any depth. */
const marked = (v: unknown): boolean => (v !== null && typeof v === "object" ? DOUBLE in v || Object.values(v).some(marked) : false);

/** The entry at a place, and the playlist holding it. */
function found(request: SetRequest | PointRequest, ctx: PlaylistResolveContext) {
  const playlist = playlistOnly(ctx.playlist(request.playlist, request), ctx.now, request);
  const { item } = ctx.entry(playlist, request.at, request.name, request);
  if (!item.presentation) throw new PlaylistError("notASong", request);
  return { playlist, item };
}

/** What every entry replaced does alike, whatever it changes: its uuid and place kept, the rest of its node held to the map as read. */
export const replaced = {
  touches: (change: EntryReplace) => [change.playlist],
  owns: (change: EntryReplace) => [change.entry],
  outside: (change: EntryReplace) => ({ node: change.entry, without: outside }),

  toMessage(doc: any, change: EntryReplace) {
    const playlist = rawNode(doc, change.playlist);
    applyOperationsInPlace(doc, [{ kind: "replaceItem", playlistUuid: playlist.uuid.string, itemUuid: change.entry, itemName: change.after.name, entry: decodeEntry(change.after) }]);
  },

  expect(model: any, change: EntryReplace) {
    const playlist = modelNode(model, change.playlist);
    const at = (playlist.items ?? []).findIndex((item) => item.uuid === change.entry.toUpperCase());
    const before = playlist.items?.[at + 1]?.uuid;
    const was = takeFromModel(playlist, change.entry);
    insertInModel(playlist, { ...was, json: entryJson(decodeEntry(change.after)) }, before);
  },

  toLoro(change: EntryReplace, at: PlaylistLoroContext): { values: ValueEdit[]; ops: [] } {
    const node = loroNode(at, change.entry);
    const typed = at.typed(node.id);
    // The node as it is, with only its name and its song's keys set to the new entry's.
    const want = structuredClone(node.meta);
    const after = workspaceForm(Item, decodeEntry(change.after)) as any;
    want.name = after.name ?? "";
    const song = songIn(want);
    if (!song) throw new FixError("documentShape");
    for (const key of SONG_KEYS) {
      if (after.ItemType?.presentation?.[key] === undefined) delete song[key];
      else song[key] = after.ItemType.presentation[key];
    }
    const sets = typed && setsToHold(typed, want);
    if (!sets) throw new FixError("newContainer");
    // A value set is written through Loro's JavaScript API, which writes a whole double as an integer.
    if (sets.some(({ value }) => marked(value))) throw new FixError("newContainer");
    return { values: sets.map(({ path, key, value }) => ({ path: [...nodePath(node), ...path], key, value: value as ValueEdit["value"] })), ops: [] };
  },
};

export const setArrangement: PlaylistKind<EntryReplace, SetRequest> = {
  ...replaced,
  resolve(request, ctx) {
    const { playlist, item } = found(request, ctx);
    const was = item.presentation.arrangement?.string as string | undefined;
    const after = structuredClone(item);
    let arrangement: string | undefined;
    if (request.arrangement === null) {
      if (!was && !item.presentation.arrangement_name) throw new PlaylistError("unchanged", request);
      delete after.presentation.arrangement;
      delete after.presentation.arrangement_name;
    } else {
      const chosen = arrangementOf(request.song, request.arrangement, request);
      if (was && was.toUpperCase() === chosen.uuid.toUpperCase()) throw new PlaylistError("unchanged", request);
      after.presentation.arrangement = { string: chosen.uuid };
      after.presentation.arrangement_name = chosen.name;
      arrangement = chosen.name;
    }
    const before = plannedEntry(item, "presentation", request.song, playingArrangement(item));
    return { kind: "setArrangement", playlist: playlist.id, entry: item.uuid.string, before, after: plannedEntry(after, "presentation", request.song, arrangement) };
  },
};

export const pointEntry: PlaylistKind<EntryReplace, PointRequest> = {
  ...replaced,
  resolve(request, ctx) {
    const { playlist, item } = found(request, ctx);
    if (!ctx.missing.has(item.uuid.string.toUpperCase())) throw new PlaylistError("notMissing", request);
    const made = songEntry(request.song, request.arrangement, ctx.location, request);
    // The entry as it is -- its tags, whether it is hidden, where it shows -- with only its name, its song and its arrangement changed.
    const after = structuredClone(item);
    after.name = made.item.name;
    after.presentation.document_path = made.item.presentation.document_path;
    delete after.presentation.arrangement;
    delete after.presentation.arrangement_name;
    if (made.item.presentation.arrangement) {
      after.presentation.arrangement = made.item.presentation.arrangement;
      after.presentation.arrangement_name = made.item.presentation.arrangement_name;
    }
    const before = plannedEntry(item, "presentation", undefined, playingArrangement(item));
    return { kind: "pointEntry", playlist: playlist.id, entry: item.uuid.string, before, after: plannedEntry(after, "presentation", request.song, made.arrangement) };
  },
};
