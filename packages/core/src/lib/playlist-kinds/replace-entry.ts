import { FixError } from "../fixes";
import { applyOperationsInPlace } from "../operations";
import { DOUBLE, type ValueEdit } from "../database-structure";
import { decodeEntry, PlaylistError, type EntryReplace, type PlaylistRequest } from "../playlist-change";
import { entryJson, entryMeta, nodePath, setsToHold } from "../playlist-database";
import type { PlaylistKind, PlaylistResolveContext } from "../playlist-kinds";
import type { PlaylistLoroContext } from "../playlist-database";
import { arrangementOf, insertInModel, loroNode, modelNode, plannedEntry, playlistOnly, rawNode, songEntry, takeFromModel } from "./shared";

/**
 * An entry made again with one thing changed, keeping its uuid and its
 * place: a song's arrangement (`setArrangement`), or a missing song's entry
 * pointed at a song of the workspace (`pointEntry`). In ProPresenter 22 the
 * entry's node keeps its id, and only its plain values change; one that
 * would need a container made or emptied is refused.
 */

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

/** The new entry, with the old one's uuid. */
function keeping(old: any, item: any): any {
  item.uuid = old.uuid;
  return item;
}

const common = {
  touches: (change: EntryReplace) => [change.playlist],
  owns: (change: EntryReplace) => [change.entry],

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
    const sets = typed && setsToHold(typed, entryMeta(decodeEntry(change.after), node.meta));
    if (!sets) throw new FixError("newContainer");
    // A value set is written through Loro's JavaScript API, which writes a whole double as an integer.
    if (sets.some(({ value }) => marked(value))) throw new FixError("newContainer");
    return { values: sets.map(({ path, key, value }) => ({ path: [...nodePath(node), ...path], key, value: value as ValueEdit["value"] })), ops: [] };
  },
};

export const setArrangement: PlaylistKind<EntryReplace, SetRequest> = {
  ...common,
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
    const before = plannedEntry(item, "presentation", request.song, item.presentation.arrangement_name || undefined);
    return { kind: "setArrangement", playlist: playlist.id, entry: item.uuid.string, before, after: plannedEntry(after, "presentation", request.song, arrangement) };
  },
};

export const pointEntry: PlaylistKind<EntryReplace, PointRequest> = {
  ...common,
  resolve(request, ctx) {
    const { playlist, item } = found(request, ctx);
    if (!ctx.missing.has(item.uuid.string.toUpperCase())) throw new PlaylistError("notMissing", request);
    const made = songEntry(request.song, request.arrangement, ctx.location, request);
    const before = plannedEntry(item, "presentation", undefined, item.presentation.arrangement_name || undefined);
    return { kind: "pointEntry", playlist: playlist.id, entry: item.uuid.string, before, after: plannedEntry(keeping(item, made.item), "presentation", request.song, made.arrangement) };
  },
};
