import type protobuf from "protobufjs";
import { messageType, type RawDoc } from "./decode";
import { isObject, playlistDocumentFromDatabase, playlistNodeMessage } from "./database";
import { defaultLike, DOUBLE, keepsKind, kindsLike, kindUnknown, plainOf, unmarked, type CopySet, type LoroKey, type StructureOp, type TypedNode, type ValueEdit } from "./database-structure";
import { stableJson } from "./database-edit";
import { FixError } from "./fixes";
import { cloneModel, entryJson, foldUuids, modelDifference, ownFields, playlistModel, type PlaylistModel } from "./playlist-model";
import { ROOT, type PlaylistChange } from "./playlist-change";
import { playlistKind, type Made } from "./playlist-kinds";

/**
 * The presentation playlists of a ProPresenter 22 workspace, written in the
 * document's own terms: the `PlaylistLibrary` document is one Loro tree
 * under `playlists`, each node's map holding its `uuid`, `name` and `Kind`
 * (`group`, `playlist` or `item`, with what that kind carries). Pure, as
 * `database-edit.ts` is; `packages/node/src/playlist-database.ts` carries
 * it out inside the store's lock.
 *
 * Nothing is made from nothing. A playlist or an entry is a copy of a node
 * of the same kind the document already holds (`copiedFrom()`), its values
 * set to what it should hold wherever they are plain values; a copy that
 * would need a container made, emptied or added is refused for that node,
 * and the change refused where no node of its kind will do. A move is a
 * tree move, a removal a node deleted, and a value set over a plain value
 * only, but for an arrangement taken off, null set over its uuid as
 * ProPresenter 22 takes one off (`ValueEdit.clears`, ADR 0006). What
 * ProPresenter 22 itself writes for each other has not been watched
 * yet: the read-back holds the result to the plan, not to ProPresenter.
 */

/** A value as `LoroDoc.toJSON()` gives it. */
type Json = any;

/** Where the playlists are in the document's `root`. */
export const TREE = "playlists";

/** A node of the tree as `toJSON()` gives it. */
export interface TreeJson {
  id: string;
  parent: string | null;
  meta: Json;
  children?: TreeJson[];
}

export interface PlaylistLoroContext {
  /** A playlist, folder or entry by uuid, any case; `ROOT` the top one. */
  node(uuid: string): TreeJson | undefined;
  /** Every node, depth first. */
  nodes: readonly TreeJson[];
  /** A node's map as the document holds it, every container and number of its kind: what a copy copies. */
  typed(id: string): TypedNode | undefined;
  /** Nodes no copy may be made from, by uuid upper-cased: the plan removes or replaces them, and a copy is read back against its original. */
  avoid: ReadonlySet<string>;
  /** The SHA-256 of a node's map as `typed()` gives it, in one spelling (`typedSpelling()`): what a template's `templateHash` is compared to. */
  typedHash(id: string): string;
  /** A media bin entry by uuid, any case, as the workspace's `PlaylistMedia` document holds it; none where it was not read, or holds none. */
  media?(uuid: string): MediaBinEntry | undefined;
}

/**
 * A media bin entry as its own document holds it: its map's JSON, the same
 * map with every container and number of its kind, and the SHA-256 of that
 * typed map in one spelling (`typedSpelling()`), which tells it from the
 * entry changed in anything at all, its file's url included.
 */
export interface MediaBinEntry {
  meta: Json;
  typed: TypedNode;
  hash: string;
  /** Every uuid the media bin's document holds, in lower case (`uuidsIn()`): none of which a copy may be given. */
  uuids?: ReadonlySet<string>;
}

/** One change in the document's terms. */
export interface LoroStage {
  values: ValueEdit[];
  ops: StructureOp[];
  /** A created playlist's own fields as its copy holds them: what the read-back expects of it. */
  own?: [string, string];
}

export const up = (uuid: string) => uuid.toUpperCase();

/** The nodes of a document's playlist tree, depth first, and each by uuid. */
export function treeOf(root: Json): { nodes: TreeJson[]; byUuid: Map<string, TreeJson> } {
  const nodes: TreeJson[] = [];
  const walk = (list: Json) => {
    for (const node of Array.isArray(list) ? list : []) {
      nodes.push(node);
      walk(node.children);
    }
  };
  walk(root?.[TREE]);
  const byUuid = new Map<string, TreeJson>();
  for (const node of nodes) if (typeof node.meta?.uuid === "string") byUuid.set(up(node.meta.uuid), node);
  // The top as `playlistDocumentFromDatabase()` takes it: one group alone, its playlists and groups counted, else no node at all.
  const tops = (Array.isArray(root?.[TREE]) ? root[TREE] : []).filter((node: TreeJson) => ["group", "playlist"].includes(kindTag(node.meta) ?? ""));
  if (tops.length === 1 && kindTag(tops[0].meta) === "group") byUuid.set(ROOT, tops[0]);
  return { nodes, byUuid };
}

export const kindTag = (meta: Json): string | undefined => meta?.Kind?.__tag ?? undefined;

/** What an entry's node plays: its `ItemType`'s member, as a snapshot holds it. */
export const itemType = (meta: Json): string | undefined => {
  const item = meta?.Kind?.item;
  return isObject(item) && isObject(item.ItemType) ? (item.ItemType.__tag ?? undefined) : undefined;
};

/** Where a node's own map is, from `root`. */
export const nodePath = (node: TreeJson): LoroKey[] => [TREE, { node: node.id }];

/**
 * A message in the shape a snapshot holds it: a oneof as `{ __tag, [tag]: value }`,
 * a uuid as its bare string in lower case, an enum as its number, and every whole number
 * of a `double` or `float` field marked a double. Only the fields it holds.
 */
export function workspaceForm(type: protobuf.Type, message: unknown): Record<string, Json> {
  const plain = type.toObject(message as never, { enums: Number, longs: Number, defaults: false, arrays: false, objects: false });
  return formOf(type, plain);
}

function formOf(type: protobuf.Type, plain: Json): Record<string, Json> {
  const out: Record<string, Json> = {};
  const inOneof = new Set<string>();
  for (const oneof of type.oneofsArray) {
    oneof.fieldsArray.forEach((f) => inOneof.add(f.name));
    const chosen = oneof.fieldsArray.find((f) => plain[f.name] !== undefined && plain[f.name] !== null);
    if (chosen) out[oneof.name] = { __tag: chosen.name, [chosen.name]: valueOf(chosen, plain[chosen.name]) };
  }
  for (const field of type.fieldsArray) {
    if (inOneof.has(field.name)) continue;
    const v = plain[field.name];
    if (v === undefined || v === null) continue;
    out[field.name] = field.repeated ? (v as Json[]).map((x) => valueOf(field, x)) : valueOf(field, v);
  }
  return out;
}

function valueOf(field: protobuf.Field, v: Json): Json {
  field.resolve();
  const resolved = field.resolvedType;
  if (resolved && "fields" in resolved) {
    // Bare and lower-case, as a snapshot holds every uuid.
    if (resolved.fullName === ".rv.data.UUID") return typeof v?.string === "string" ? v.string.toLowerCase() : null;
    return formOf(resolved as protobuf.Type, v);
  }
  if ((field.type === "double" || field.type === "float") && Number.isInteger(v)) return { [DOUBLE]: v };
  return v;
}

/** Whether a value says nothing: null, a proto3 default, or a map or list of such. */
function empty(v: Json): boolean {
  if (v === null || v === undefined || v === false || v === 0 || v === "") return true;
  if (Array.isArray(v)) return v.every(empty);
  if (isObject(v) && !(DOUBLE in v)) return Object.values(v).every(empty);
  return false;
}

/** Two plain values alike, a uuid in any case, held under `key`. */
function alike(a: Json, b: Json, key?: string): boolean {
  return stableJson(foldUuids(unmarked(a ?? null), key)) === stableJson(foldUuids(unmarked(b ?? null), key));
}

/**
 * The values to set in a map as the document holds it (`typed`) for it to
 * hold `want`, each a plain value set over a plain value or nothing; or
 * nothing at all where that cannot be done: a container to make, or one
 * holding something to empty, or a list of another length.
 */
export function setsToHold(typed: TypedNode, want: Json, path: LoroKey[] = [], out: CopySet[] = []): CopySet[] | undefined {
  if (typed.type !== "Map" || !isObject(want)) return undefined;
  const held = typed.value as Record<string, TypedNode>;
  for (const key of new Set([...Object.keys(held), ...Object.keys(want)])) {
    const has = held[key];
    const w = want[key];
    if (!has) {
      if (empty(w)) continue;
      // A whole number where nothing was has no kind to take, integer or double: another template may hold it.
      if (isObject(w) || Array.isArray(w) || kindUnknown(undefined, w)) return undefined;
      out.push({ path, key, value: w });
      continue;
    }
    if (has.type === "Value") {
      // An arrangement's uuid is compared exactly: one held in lower case is set to the upper case asked, as ProPresenter 22 writes it (`arrangedAs()`).
      const kept = key === "arrangement" ? stableJson(unmarked(has.value ?? null)) === stableJson(unmarked(w ?? null)) : alike(has.value, w, key);
      if (kept || (w === undefined && empty(unmarked(has.value)))) continue;
      // What the plan leaves out is the field's default, of the kind the document holds it: never null over a number.
      // An arrangement's name a copy leaves out is "", as ProPresenter 22 keeps it, over the name an entry Presenter Garage arranged holds: never null over a string.
      const value = key === "arrangement_name" && w == null && typeof has.value === "string" ? "" : w === undefined ? defaultLike(has.value) : kindsLike(has.value, w);
      // A value of another kind, null over a string among them, is no set this template allows: another may.
      if (!keepsKind(has.value, value)) return undefined;
      out.push({ path, key, value });
      continue;
    }
    if (has.type === "Map") {
      if (w === undefined || w === null) {
        if (empty(plainOf(has))) continue;
        return undefined;
      }
      if (!setsToHold(has, w, [...path, key], out)) return undefined;
      continue;
    }
    if (has.type === "List" || has.type === "MovableList") {
      const items = has.value as TypedNode[];
      const wanted = Array.isArray(w) ? w : [];
      if (items.length !== wanted.length) return undefined;
      for (const [i, item] of items.entries()) {
        if (item.type === "Value") {
          if (!alike(item.value, wanted[i], key)) return undefined;
        } else if (!setsToHold(item, wanted[i], [...path, key, i], out)) return undefined;
      }
      continue;
    }
    return undefined;
  }
  return out;
}

/**
 * A node of the same kind to copy, and the values that make its copy hold
 * `want`, its own uuid left for the copy's renaming: the first in the tree
 * that will do, none the plan removes or replaces. Refused as
 * `noTemplate` where the document holds none of that kind the plan leaves alone, and as
 * `newContainer` where it holds some but none will do.
 */
export function copiedFrom(at: PlaylistLoroContext, like: (meta: Json) => boolean, want: (meta: Json) => Json): { node: TreeJson; sets: CopySet[] } {
  let any = false;
  for (const node of at.nodes) {
    const uuid = node.meta?.uuid;
    if (typeof uuid !== "string" || !like(node.meta) || at.avoid.has(up(uuid))) continue;
    any = true;
    const typed = at.typed(node.id);
    const sets = typed && setsToHold(typed, want(node.meta));
    if (sets) return { node, sets };
  }
  // None of that kind to copy is a refusal of its own: the person can make one in ProPresenter.
  throw new FixError(any ? "newContainer" : "noTemplate");
}

/** A node's map with `sets` made in it, as JSON: what its copy is planned to hold. */
export function withSets(meta: Json, sets: readonly CopySet[]): Json {
  const copy = structuredClone(meta);
  for (const { path, key, value } of sets) {
    let at = copy;
    for (const step of path) at = at[typeof step === "object" ? step.node : step];
    at[key] = unmarked(value);
  }
  return copy;
}

/** A node's own fields once copied with `sets`, as the read-back's model holds a playlist's. */
export const ownOfCopy = (meta: Json, sets: readonly CopySet[], uuid: string): string => ownFields({ ...playlistNodeMessage(withSets(meta, sets)), uuid: { string: uuid } });

const Item = messageType("rv.data.PlaylistItem");

/** An entry's node as it should hold `item`, its uuid left as the node's own for the copy to rename. */
export function entryMeta(item: RawDoc, meta: Json): Json {
  const { uuid: _uuid, name, ...rest } = workspaceForm(Item, item);
  // An arrangement's uuid in upper case, as ProPresenter 22 writes it (`arrangedAs()`).
  const song = rest.ItemType?.presentation;
  if (typeof song?.arrangement === "string") song.arrangement = song.arrangement.toUpperCase();
  return { ...meta, uuid: meta?.uuid, name: name ?? "", Kind: { __tag: "item", item: rest } };
}

/**
 * A document's playlists, edited, are exactly the ones it held with the
 * ticked changes made, through the conversion: every playlist and entry, a
 * copy as its plan says (`modelDifference()`, with the empty messages of a
 * copy aside); every other node's map exactly as it was, unknown keys
 * included; and everything outside the tree as it was. Throws
 * `FixError("verifyFailed")`.
 */
export function checkPlaylistDocument(before: Json, after: Json, changes: readonly PlaylistChange[], made: Made): void {
  const outside = (root: Json) => stableJson(Object.fromEntries(Object.entries(isObject(root) ? root : {}).filter(([k]) => k !== TREE)));
  if (outside(before) !== outside(after)) throw new FixError("verifyFailed");
  const expected = expectPlaylists(playlistModel(playlistDocumentFromDatabase(before).message), changes, made);
  const actual = playlistModel(playlistDocumentFromDatabase(after).message);
  if (modelDifference(expected.model, actual, expected.lenient) !== undefined) throw new FixError("verifyFailed");
  // Every node no change names, its map as read: what the conversion drops is not left to it.
  const named = new Set(changes.flatMap(namedBy).map(up));
  const was = treeOf(before).byUuid;
  const now = treeOf(after).byUuid;
  for (const [uuid, node] of was) {
    if (uuid === ROOT || named.has(uuid)) continue;
    const again = now.get(uuid);
    if (!again || stableJson(again.meta) !== stableJson(node.meta)) throw new FixError("verifyFailed");
  }
  // A node a change sets only some keys of: every other key as read.
  for (const change of changes) {
    const kept = playlistKind(change).outside?.(change);
    if (!kept) continue;
    const old = was.get(up(kept.node));
    const again = now.get(up(kept.node));
    if (!old || !again || stableJson(kept.without(again.meta)) !== stableJson(kept.without(old.meta))) throw new FixError("verifyFailed");
  }
}

/** The nodes whose own maps a change may change. */
const namedBy = (change: PlaylistChange): string[] => playlistKind(change).owns(change);

/**
 * A document's model with the ticked changes made, by each kind's own
 * `expect()`, and the entries and playlists a copy made (compared without
 * the empty messages it may keep).
 */
export function expectPlaylists(model: PlaylistModel, changes: readonly PlaylistChange[], made: Made): { model: PlaylistModel; lenient: Set<string> } {
  const out = cloneModel(model);
  const lenient = new Set<string>();
  for (const change of changes) {
    playlistKind(change).expect(out, change, made);
    for (const uuid of namedBy(change)) lenient.add(up(uuid));
  }
  return { model: out, lenient };
}

export { entryJson };
