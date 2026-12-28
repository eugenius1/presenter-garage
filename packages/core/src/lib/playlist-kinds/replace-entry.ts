import { FixError } from "../fixes";
import { applyOperationsInPlace } from "../operations";
import { DOUBLE, type ValueEdit } from "../database-structure";
import { decodeEntry, PlaylistError, type EntryReplace, type PlannedEntry, type PlaylistRequest } from "../playlist-change";
import { entryJson, nodePath, setsToHold, workspaceForm } from "../playlist-database";
import { foldUuids } from "../playlist-model";
import { isObject } from "../database";
import { messageType } from "../decode";
import type { PlaylistKind, PlaylistResolveContext } from "../playlist-kinds";
import type { PlaylistLoroContext } from "../playlist-database";
import { arrangedAs, arrangementOf, arrangementUnknown, playingArrangement, insertInModel, loroNode, modelNode, plannedEntry, playlistOnly, rawNode, songEntry, takeFromModel } from "./shared";

/**
 * An entry made again with one thing changed, keeping its uuid and its
 * place: a song's arrangement (`setArrangement`), or a missing song's entry
 * pointed at a song of the workspace (`pointEntry`), or following its song
 * to a new path (`followSong`). The entry is the one it was with only its
 * name, its song's paths and its arrangement changed, every other field
 * kept, as are the fields of a ProPresenter 22 entry's node the conversion
 * does not read: there only the leaves that differ between the entry as it
 * was and as it will be, as the conversion writes each, are set, as plain
 * values (`changedLeaves()`), so a field of its URL the conversion does not
 * read stays as it is, and the read-back holds the rest of the node's map,
 * every other leaf of its URL included, to the map as read.
 */

export const Item = messageType("rv.data.PlaylistItem");

/** What a replacement may set in a song's entry: in its node, `name`, and these of what it plays. */
const SONG_KEYS = ["document_path", "arrangement", "arrangement_name"] as const;

/** The song an entry's node plays, as a snapshot holds it. */
export const songIn = (meta: any): any => meta?.Kind?.item?.ItemType?.presentation;

/** Where, in an entry's node, the song it plays is. */
const SONG_AT = ["Kind", "item", "ItemType", "presentation"];

/** The value at `keys` inside `value`, if every step is an object. */
const leaf = (value: unknown, keys: readonly string[]): unknown => keys.reduce<unknown>((at, key) => (isObject(at) ? at[key] : undefined), value);

/** Two values as a snapshot holds them, compared whole: a key held as null and one not held both nothing, as the node and the conversion say it. */
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** A leaf as the node holds it and as the plan read it, alike: a uuid in either case, as ProPresenter 22 holds an arrangement's in upper case and the conversion writes it in lower. */
const sameAt = (held: unknown, read: unknown, key: string): boolean => same(foldUuids(held ?? null, key), foldUuids(read ?? null, key));

/**
 * The one leaf a replacement takes off by setting it to null, as ProPresenter
 * 22 takes an arrangement off an entry ("Master"): `arrangement` alone, the key
 * kept and `arrangement_name` left as it is (#185). Every other leaf taken off
 * is set to its default, as `setsToHold()` sets it.
 */
const CLEARED = "arrangement";

/** The name beside it, which an entry Presenter Garage gave an arrangement holds and ProPresenter 22 leaves "". */
const NAMED = "arrangement_name";

/** A scalar at its default, which the conversion leaves out as it leaves out a field not held: null, "", 0 or false. */
const DEFAULTS: readonly unknown[] = [undefined, null, "", 0, false];
const isDefault = (v: unknown): boolean => DEFAULTS.includes(v);

/** Whether a value is a map to look inside: an object that is not bytes nor a number marked a double. */
const isMap = (v: unknown): v is Record<string, unknown> => isObject(v) && !ArrayBuffer.isView(v) && !(DOUBLE in v);

/** Every path, from `at`, where two values differ, as deep as both are maps. */
function differences(a: unknown, b: unknown, at: string[]): string[][] {
  if (same(a, b)) return [];
  if (!isMap(a) || !isMap(b)) return [at];
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((key) => differences(a[key], b[key], [...at, key]));
}

/** An entry as a ProPresenter 22 node holds it, as the conversion writes it. */
const nodeForm = (entry: PlannedEntry): any => workspaceForm(Item, decodeEntry(entry));

/**
 * The leaves of an entry's node a replacement sets, each by its path in the
 * node, and its value before and after, as the conversion writes each:
 * its name, and of what it plays only `SONG_KEYS`, each followed down as
 * far as both forms hold maps. So a change of arrangement sets nothing of
 * the song's URL, a follow only the leaves of its path, and a missing entry
 * pointed at a song only what differs between the two URLs.
 */
export function changedLeaves(change: Pick<EntryReplace, "before" | "after">): { at: string[]; from: unknown; to: unknown }[] {
  const was = nodeForm(change.before);
  const now = nodeForm(change.after);
  const song = ["ItemType", "presentation"];
  const paths = [
    ...differences(was.name, now.name, ["name"]),
    ...SONG_KEYS.flatMap((key) => differences(leaf(was, [...song, key]), leaf(now, [...song, key]), [...song, key])),
  ];
  return paths.map((p) => ({ at: p[0] === "name" ? p : [...SONG_AT.slice(0, 2), ...p], from: leaf(was, p), to: leaf(now, p) }));
}

/**
 * The leaves a replacement sets: those that differ, and an arrangement given
 * by the person, which the node may hold in lower case where the conversion
 * tells no case apart, so that it is written in upper case as ProPresenter 22
 * writes it (`arrangedAs()`). A follow gives none, and sets only its path.
 */
function leavesSet(change: EntryReplace): ReturnType<typeof changedLeaves> {
  const leaves = changedLeaves(change);
  const at = [...SONG_AT, CLEARED];
  const given = leaf(nodeForm(change.after), [...SONG_AT.slice(2), CLEARED]);
  if (change.kind !== "followSong" && typeof given === "string" && !leaves.some((l) => same(l.at, at))) leaves.push({ at, from: given, to: given });
  return leaves;
}

/** A song entry's node with the leaves a replacement sets taken out: the read-back holds the rest to the map as read. */
function without(meta: any, leaves: readonly { at: string[] }[]): any {
  const copy = structuredClone(meta ?? {});
  for (const { at } of leaves) {
    const holder = leaf(copy, at.slice(0, -1));
    if (isObject(holder)) delete holder[at[at.length - 1]];
  }
  return copy;
}

type SetRequest = Extract<PlaylistRequest, { kind: "setArrangement" }>;
type PointRequest = Extract<PlaylistRequest, { kind: "pointEntry" }>;

/** Whether a value holds a number marked a double, at any depth. */
export const marked = (v: unknown): boolean => (v !== null && typeof v === "object" ? DOUBLE in v || Object.values(v).some(marked) : false);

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
  outside: (change: EntryReplace) => {
    const leaves = leavesSet(change);
    return { node: change.entry, without: (meta: any) => without(meta, leaves) };
  },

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
    // The node as it is, with only the leaves that differ set: never its song's URL made again from the conversion.
    const want = structuredClone(node.meta);
    if (!songIn(want)) throw new FixError("documentShape");
    const cleared: ValueEdit[] = [];
    for (const { at: p, from, to } of leavesSet(change)) {
      const key = p[p.length - 1];
      const held = leaf(want, p);
      // The node must hold each as the plan read it.
      if (!(sameAt(held, from, key) || (from === undefined && isDefault(held)))) throw new FixError("documentShape");
      // An arrangement taken off: null set over its uuid, as ProPresenter does, and left in `want` so no other set is made there.
      if (to === undefined && key === CLEARED && p.length === SONG_AT.length + 1 && typeof held === "string") {
        cleared.push({ path: [...nodePath(node), ...p.slice(0, -1)], key, value: null, clears: true });
        continue;
      }
      let holder: any = want;
      for (const step of p.slice(0, -1)) {
        if (holder[step] === undefined) holder[step] = {};
        holder = holder[step];
        if (!isObject(holder)) throw new FixError("documentShape");
      }
      // An arrangement's name taken off is "", as ProPresenter keeps it for an entry with none: never null over a string.
      if (to === undefined && key === NAMED && typeof held === "string") holder[key] = "";
      else if (to === undefined) delete holder[key];
      // An arrangement given is its uuid in upper case, as ProPresenter 22 writes it; the conversion writes every uuid in lower.
      else if (key === CLEARED && p.length === SONG_AT.length + 1 && typeof to === "string") holder[key] = to.toUpperCase();
      else holder[key] = structuredClone(to);
    }
    const sets = typed && setsToHold(typed, want);
    if (!sets) throw new FixError("newContainer");
    // A value set is written through Loro's JavaScript API, which writes a whole double as an integer.
    if (sets.some(({ value }) => marked(value))) throw new FixError("newContainer");
    return { values: [...sets.map(({ path, key, value }) => ({ path: [...nodePath(node), ...path], key, value: value as ValueEdit["value"] })), ...cleared], ops: [] };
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
      arrangedAs(after.presentation, chosen, ctx.workspace);
      arrangement = chosen.name;
    }
    const before = { ...plannedEntry(item, "presentation", request.song, playingArrangement(item, request.song)), ...(arrangementUnknown(item, request.song) && { arrangementUnknown: true as const }) };
    return { kind: "setArrangement", playlist: playlist.id, entry: item.uuid.string, before, after: plannedEntry(after, "presentation", request.song, arrangement) };
  },
};

export const pointEntry: PlaylistKind<EntryReplace, PointRequest> = {
  ...replaced,
  resolve(request, ctx) {
    const { playlist, item } = found(request, ctx);
    if (!ctx.missing.has(item.uuid.string.toUpperCase())) throw new PlaylistError("notMissing", request);
    const made = songEntry(request.song, request.arrangement, ctx.location, request, ctx.workspace);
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
    // With no song to name it from, the arrangement it played is the uuid it holds.
    const before = plannedEntry(item, "presentation", undefined, playingArrangement(item) || item.presentation.arrangement?.string);
    return { kind: "pointEntry", playlist: playlist.id, entry: item.uuid.string, before, after: plannedEntry(after, "presentation", request.song, made.arrangement) };
  },
};
