import type { Rgba } from "./configuration";
import { FixError } from "./fixes";
import { caseLike, sameUuid, type SlidePlace } from "./structure";
import { isObject } from "./database";

/**
 * Where things are in a ProPresenter 22 presentation document, and the
 * shapes its structural changes take in the document's own terms: values set
 * in maps it holds, and the tree, map and list operations that move, copy and
 * delete its slides and groups. Each kind of change says itself in these
 * terms in its own `toLoro()` (`edit-kinds/`); where a copy is made, and what
 * it holds, is planned in `database-copy.ts`. `database-edit.ts` puts them in a plan beside the
 * text, and `packages/node/src/database-write.ts` carries them out on the
 * Loro document. Pure, like the rest: JSON in, JSON out.
 */

/** A value as `LoroDoc.toJSON()` gives it. */
type Json = any;

/**
 * A key into a Loro map, a position in a Loro list, or a node of a Loro
 * tree by its id: the node's own map, which `toJSON()` gives as its `meta`.
 * A presentation's groups and slides are such a tree (`cue_group_placements`).
 */
export type LoroKey = string | number | { node: string };

/**
 * One value set in a map that is already there, for a structural change: a
 * group's name, a macro's uuid, a group's colour. Never a container, and
 * never over one: a colour is a message ProPresenter keeps as one plain
 * value, as it keeps an attribute's range, so it is replaced whole.
 */
export interface ValueEdit {
  /** From the document's `root` to the map. */
  path: LoroKey[];
  key: string;
  value: string | number | boolean | null | Rgba | Record<string, unknown>;
  /**
   * The value is null where the document held one, as ProPresenter keeps
   * that field when it holds nothing: the one null a value may set over
   * another (`keepsKind()` refuses any other).
   */
  clears?: true;
  /**
   * Every number in the value is a double, as its field is: a colour's
   * channels. Said where the document may hold nothing to take the kind
   * from, as a group with no colour holds null.
   */
  doubles?: true;
}

export const CHANNELS = ["red", "green", "blue", "alpha"] as const;

/**
 * A structural change that is more than a value: a node of the tree of
 * groups and slides moved, deleted or copied, a map's entry deleted, items
 * taken out of a list, or a map copied.
 *
 * A copy is the one op that creates containers: a new map, under a key that
 * holds nothing or at the end of a list, holding what the map it copies
 * holds, every container in it a new one of the same kind and every number
 * of the same kind too. ProPresenter keeps a number as Loro's integer or its
 * double as the message's field is one or the other, a whole double
 * included, and `loro-crdt` writes every whole JavaScript number as an
 * integer, so `packages/node/src/loro-edit.ts` writes a copy through Loro's
 * JSON form, which can say which. The JSON `toJSON()` gives cannot, so
 * guard 4 reads the kinds back there too (`checkCopies()`).
 */
export type StructureOp =
  /**
   * Put tree node `node` in node `parent`'s children, before node `before` or after the last. In the tree at `tree`, from
   * the document's `root`: a presentation's groups and slides (`cue_group_placements`) when unset, or the playlists.
   */
  | { op: "moveNode"; node: string; parent: string; before?: string; tree?: string }
  /** Take a node out of the tree; only ever one with no children. */
  | { op: "deleteNode"; node: string; tree?: string }
  | { op: "deleteEntry"; path: LoroKey[]; key: string }
  /**
   * Take every item naming `uuid` out of the list under `key` in the map at
   * `path`, a container or a plain value: `count` of them, or none. By what
   * they hold rather than where, since another op can have taken items out
   * of the same list before it.
   */
  | { op: "deleteUuids"; path: LoroKey[]; key: string; uuid: string; count: number }
  /**
   * Take out of the list under `key` in the map at `path` the one item whose
   * own `uuid` is `uuid`: a macro's action taken off a slide. By what it
   * holds rather than where, since an op before it can have put an item in
   * the same list.
   */
  | { op: "deleteItem"; path: LoroKey[]; key: string; uuid: string }
  /**
   * A copy of the map at `from`, every string in it naming an old uuid of
   * `renames` naming the new one instead, then `sets` made in it: put under
   * `key` in the map at `to`, which holds nothing there, or at position
   * `key` of the list at `to`, its end.
   */
  | { op: "copyMap"; from: LoroKey[]; to: LoroKey[]; key: string | number; renames: [string, string][]; sets: CopySet[] }
  /**
   * A copy of tree node `node`'s map, renamed as `copyMap` renames, as a new
   * node among node `parent`'s children: before node `before`, after node
   * `after`, or after the last. Its id is Loro's to give; `newNodeId()` is
   * what it is compared as. `sets` are made in the copy as `copyMap`'s are: a playlist's new entry, copied from one of
   * the same kind, made to hold what it plays.
   */
  | { op: "copyNode"; node: string; parent: string; before?: string; after?: string; renames: [string, string][]; tree?: string; sets?: CopySet[] }
  /**
   * Take every item out of the list under `key` in the map at `path`, a
   * container holding `count` items: a slide's elements, before a style's
   * are put in their place.
   */
  | { op: "emptyList"; path: LoroKey[]; key: string; count: number }
  /**
   * Put what `node` holds under `key` in the map at `path`, or at position
   * `key` of the list at `path`, its end: a new container of the node's
   * kind, under a key holding nothing, or a plain value, over nothing or a
   * plain value, never a container. Every number of the kind the node says,
   * as a copy's are: a style's elements are put in so, from the document
   * the style is read from.
   */
  | { op: "put"; path: LoroKey[]; key: string | number; node: TypedNode }
  /**
   * A new tree node among node `parent`'s children, before node `before` or
   * after the last, holding `node` with every string naming an old uuid of
   * `renames` naming the new one: a map read from another document of the
   * same workspace (a media bin's entry, put in a playlist), put in as a
   * `put` is, every number of the kind the node says, then `sets` made in it
   * as a copy's are. Only ever in a playlist tree, which `checkPlaylistDocument()`
   * reads back, never a presentation's, so `applyOps()` has no case for it.
   */
  | { op: "putNode"; tree?: string; parent: string; before?: string; node: TypedNode; renames: [string, string][]; sets?: CopySet[] };

/** How a double is held where it has to be told from an integer: `{ [DOUBLE]: n }`. A key ProPresenter never writes. */
export const DOUBLE = "\u0000double";

/**
 * A container, or a value, as a document holds it, every whole double in it
 * marked `{ [DOUBLE]: n }`: what `readKinds()` in
 * `packages/node/src/loro-kinds.ts` reads, and what a `put` writes.
 */
export interface TypedNode {
  type: "Map" | "List" | "MovableList" | "Value";
  /** The container's id, for a container read from a document. */
  cid?: string;
  /** A map's nodes by key, a list's in order, or the value. */
  value: Json;
}

const isDouble = (v: unknown): v is Record<string, number> => isObject(v) && Object.keys(v).length === 1 && typeof v[DOUBLE] === "number";

/** What kind of plain value a document holds: a number told integer or double, as `readKinds()` marks them. */
const valueKind = (v: Json): string =>
  isDouble(v) ? "double" : typeof v === "number" ? (Number.isInteger(v) ? "integer" : "double") : v === null || v === undefined ? "none" : Array.isArray(v) ? "list" : ArrayBuffer.isView(v) ? "bytes" : typeof v;

/**
 * Whether `value`, set over `was`, keeps the kind of value it held: a number
 * the same kind of number, a string a string, a boolean a boolean, never
 * null, and an object every key it held, each kept so. Anything may be set
 * where nothing was. ProPresenter 22 holds every number and boolean it
 * writes as one, never as null, and a colour with all four of its parts; a
 * set that made a double an integer or null, or left a part out, would read
 * back through the conversion as the same message while ProPresenter reads
 * a value it does not expect.
 */
export function keepsKind(was: Json, value: Json): boolean {
  const kind = valueKind(was);
  if (kind === "none") return true;
  if (kind === "object" && valueKind(value) === "object") return Object.keys(was).every((k) => k in value && keepsKind(was[k], value[k]));
  return kind === valueKind(value);
}

/**
 * Whether `value`, set over `was`, holds a whole number where `was` holds nothing to take its kind
 * from: one only the field's kind, declared by the edit (`ValueEdit.doubles`), can say.
 */
export function kindUnknown(was: Json, value: Json): boolean {
  if (valueKind(was) === "none") return holdsWholeNumber(value);
  if (valueKind(was) === "object" && valueKind(value) === "object") return Object.keys(value).some((k) => kindUnknown(was[k], value[k]));
  return false;
}

const holdsWholeNumber = (v: Json): boolean =>
  isDouble(v) ? Number.isInteger(v[DOUBLE]) : typeof v === "number" ? Number.isInteger(v) : Array.isArray(v) ? v.some(holdsWholeNumber) : isObject(v) ? Object.values(v).some(holdsWholeNumber) : false;

/** A value to set over `was`, every number of the kind `was` holds it where it holds one: a double marked, whole or not. */
export function kindsLike(was: Json, value: Json): Json {
  if (typeof value === "number" && ((isObject(was) && DOUBLE in was) || (typeof was === "number" && !Number.isInteger(was)))) return { [DOUBLE]: value };
  if (isObject(value) && !(DOUBLE in value) && isObject(was) && !(DOUBLE in was)) {
    // Every key the document held kept, the default of its kind where the plan leaves it out: a colour with all four parts.
    const keys = new Set([...Object.keys(was), ...Object.keys(value)]);
    return Object.fromEntries([...keys].map((k) => [k, k in value ? kindsLike(was[k], value[k]) : defaultLike(was[k])]));
  }
  return value;
}

/** The default of a field the document holds `was` in, of the same kind: 0 for a number, false for a boolean, null otherwise. */
export const defaultLike = (was: Json): Json => (typeof unmarked(was) === "number" ? kindsLike(was, 0) : typeof was === "boolean" ? false : null);

/**
 * Whether every value `sets` set in `copy` keeps the kind of the value at the
 * same place in `original`, as `keepsKind()` says: the copy read back
 * against its original, not against the plan.
 */
export function setsKeepKinds(original: TypedNode, copy: TypedNode, sets: readonly { path: LoroKey[]; key: string }[]): boolean {
  const at = (node: TypedNode | undefined, steps: LoroKey[]): TypedNode | undefined => {
    for (const step of steps) node = node?.type === "Map" ? (node.value as Record<string, TypedNode>)[String(step)] : node?.type === "List" || node?.type === "MovableList" ? (node.value as TypedNode[])[Number(step)] : undefined;
    return node;
  };
  return sets.every(({ path, key }) => {
    const was = at(original, [...path, key]);
    const now = at(copy, [...path, key]);
    return was?.type !== "Value" || (now?.type === "Value" && keepsKind(was.value, now.value));
  });
}

/** A value with its doubles unmarked, as JavaScript gives Loro one. */
export const unmarked = (v: Json): Json =>
  isDouble(v) ? v[DOUBLE] : Array.isArray(v) ? v.map(unmarked) : isObject(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, unmarked(x)])) : v;

/** What a typed node reads as in `toJSON()`: every container its plain JSON, every double unmarked. */
export function plainOf(node: TypedNode): Json {
  switch (node.type) {
    case "Value":
      return unmarked(node.value);
    case "Map":
      return Object.fromEntries(Object.entries(node.value as Record<string, TypedNode>).map(([k, v]) => [k, plainOf(v)]));
    default:
      return (node.value as TypedNode[]).map(plainOf);
  }
}

/** A value set in a copy, by the keys from the copy's own map: a macro added takes its macro's name and uuid so, a new slide its words. */
export interface CopySet {
  path: LoroKey[];
  key: string;
  /** A plain value; a new slide's RTF is bytes, and its ranges plain objects as ProPresenter keeps them. */
  value: string | number | boolean | null | Uint8Array | Record<string, unknown>;
}

/** A copy of a value, every string in it that names an old uuid of `renames` naming its new one, in the old one's case. */
export function renamed(value: Json, renames: readonly [string, string][]): Json {
  const by = new Map(renames.map(([old, now]) => [old.toLowerCase(), now]));
  const visit = (v: Json): Json => {
    if (typeof v === "string") {
      const now = by.get(v.toLowerCase());
      return now === undefined ? v : caseLike(v, now);
    }
    if (Array.isArray(v)) return v.map(visit);
    if (isObject(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, visit(x)]));
    return v;
  };
  return visit(value);
}

/** The id a copied node is compared as, its own being Loro's to give: by the uuid it holds, which is new. */
export const newNodeId = (meta: Json) => `new:${meta?.uuid}`;

/**
 * The keys that reach a field of the message in the snapshot's JSON. A field
 * is either a key of its own, or the chosen member of a oneof, which the
 * snapshot keeps under the oneof's name as `{ __tag, [tag]: value }`.
 */
export function locate(json: Json, fields: readonly string[]): LoroKey[] | undefined {
  const keys: LoroKey[] = [];
  let at = json;
  for (const field of fields) {
    if (!isObject(at)) return undefined;
    if (field in at) {
      keys.push(field);
      at = at[field];
      continue;
    }
    const oneof = Object.keys(at).find((key) => isObject(at[key]) && at[key].__tag === field && field in at[key]);
    if (oneof === undefined) return undefined;
    keys.push(oneof, field);
    at = at[oneof][field];
  }
  return keys;
}

/**
 * A cue's key in the document's `cues` map: its uuid, or failing that the
 * key whose cue carries that uuid, should the two ever be spelled differently.
 */
export function cueKey(root: Json, cueUuid: string): string | undefined {
  if (!isObject(root?.cues)) return undefined;
  return cueUuid in root.cues ? cueUuid : Object.keys(root.cues).find((k) => root.cues[k]?.uuid === cueUuid);
}

/** A node of a tree as `toJSON()` gives one, found by id at any depth. */
export function treeNode(nodes: Json, id: string): Json {
  if (!Array.isArray(nodes)) return undefined;
  for (const node of nodes) {
    if (node?.id === id) return node;
    const found = treeNode(node?.children, id);
    if (found) return found;
  }
  return undefined;
}

/** The value at a path of keys, or undefined where there is none. */
export function valueAt(json: Json, path: readonly LoroKey[]): Json {
  let at = json;
  for (const key of path) {
    if (at === null || typeof at !== "object") return undefined;
    at = typeof key === "object" ? treeNode(at, key.node)?.meta : at[key];
  }
  return at;
}

/** The tree of a presentation's groups and slides, as `toJSON()` gives it. */
export const placements = (root: Json): Json[] => (Array.isArray(root?.cue_group_placements) ? root.cue_group_placements : []);

/** The group nodes, in the order the conversion numbers groups: anything else at the tree's top left out. */
export const groupNodes = (root: Json): Json[] => placements(root).filter((n: Json) => n?.meta?.Kind?.__tag === "group");

/** A group's node, by the group's uuid: exactly one, or `documentShape`. */
export function groupNode(root: Json, uuid: string): Json {
  const found = groupNodes(root).filter((n) => sameUuid(n.meta.uuid ?? undefined, uuid));
  if (found.length !== 1 || typeof found[0].id !== "string") throw new FixError("documentShape");
  return found[0];
}

/** A slide's node, by its cue's uuid: exactly one, in a group, or `documentShape`. */
export function cueNode(root: Json, cueUuid: string): Json {
  const found = groupNodes(root).flatMap((g) => (Array.isArray(g.children) ? g.children : []).filter((c: Json) => c?.meta?.uuid === cueUuid));
  if (found.length !== 1 || typeof found[0].id !== "string" || found[0].meta?.Kind?.__tag !== "cue") throw new FixError("documentShape");
  return found[0];
}

/** Whether a value names `uuid` anywhere in it, as a string in any case. */
export function mentions(value: Json, uuid: string): boolean {
  if (typeof value === "string") return sameUuid(value, uuid);
  if (!value || typeof value !== "object" || ArrayBuffer.isView(value)) return false;
  return (Array.isArray(value) ? value : Object.values(value)).some((v) => mentions(v, uuid));
}

/** Whether a list item is a uuid, `uuid` in any case. */
export const namesUuid = (item: unknown, uuid: string) => typeof item === "string" && sameUuid(item, uuid);

/** Where a slide goes, in the tree: the group's node, and the node it goes before, or for a copy the one it goes after. */
export function treePlace(root: Json, place: SlidePlace, copy = false): { parent: string; before?: string; after?: string } {
  // Only a copy goes after a slide.
  if (place.afterCue !== undefined && !copy) throw new FixError("documentShape");
  return {
    parent: groupNode(root, place.groupUuid).id,
    ...(place.beforeCue !== undefined && { before: cueNode(root, place.beforeCue).id }),
    ...(place.afterCue !== undefined && { after: cueNode(root, place.afterCue).id }),
  };
}

/**
 * A setter of plain values in maps `root` already has, each pushed onto
 * `edits`: `set(path, key, was, value)` sets `key` in the map at `path`,
 * which must hold `was` there (or nothing, where `was` is undefined). A
 * string field left out of the map reads as its default, `""`, through the
 * conversion, so a `was` of `""` is held by a map without the key too --
 * and only that default stands in for it. Throws `FixError("documentShape")`
 * when the map is not there or holds something else, a container above all.
 */
export function valueSetter(root: Json, edits: ValueEdit[]) {
  /** `clears`: a null `value` is how ProPresenter keeps the field holding nothing, the one null set over a value (`ValueEdit.clears`). */
  return (path: LoroKey[], key: string, was: unknown, value: ValueEdit["value"], clears = false): void => {
    const map = valueAt(root, path);
    if (!isObject(map)) throw new FixError("documentShape");
    const now = map[key];
    const empty = (v: unknown) => v === null || v === undefined || v === "";
    const holds = now === was || (was === undefined && empty(now)) || (was === "" && now === undefined);
    if (!holds || isObject(now) || Array.isArray(now)) throw new FixError("documentShape");
    if (now !== value && !(empty(now) && empty(value))) edits.push(clears && value === null ? { path, key, value, clears: true } : { path, key, value });
  };
}

/** Where a node is: the list of its siblings (the tree's top for a group), and its place there. */
function siblingsOf(tree: Json[], id: string): { list: Json[]; at: number } {
  for (const [at, node] of tree.entries()) if (node?.id === id) return { list: tree, at };
  for (const node of tree) {
    const found = Array.isArray(node?.children) ? siblingsOf(node.children, id) : undefined;
    if (found && found.at >= 0) return found;
  }
  return { list: tree, at: -1 };
}

/** The tree's top, or a node's children, by the node's id (null for the top); none for a node no longer there. */
const childrenOf = (tree: Json[], parent: string | null): Json[] => (parent === null ? tree : (treeNode(tree, parent)?.children ?? []));

/**
 * The ops of an edit made on the JSON. The fractional indexes Loro gives
 * the nodes it places cannot be known before: every node among children an
 * op changes has its `fractional_index` left out, as `comparable()` leaves
 * it out of what Loro wrote. That their order is right is what the `index`
 * of each says, set here from where it is. Nor can the id of a node
 * copied, which is `newNodeId()` here and there.
 */
export function applyOps(root: Json, ops: readonly StructureOp[]): void {
  const tree = placements(root);
  const touched = new Set<string | null>();
  for (const op of ops) {
    switch (op.op) {
      case "moveNode": {
        const { list, at } = siblingsOf(tree, op.node);
        const [node] = list.splice(at, 1);
        touched.add(node.parent ?? null).add(op.parent);
        const into = childrenOf(tree, op.parent);
        into.splice(op.before === undefined ? into.length : into.findIndex((n: Json) => n.id === op.before), 0, { ...node, parent: op.parent });
        break;
      }
      case "deleteNode": {
        const { list, at } = siblingsOf(tree, op.node);
        touched.add(list[at].parent ?? null);
        list.splice(at, 1);
        break;
      }
      case "deleteEntry":
        delete valueAt(root, op.path)[op.key];
        break;
      case "deleteItem": {
        const list: Json[] = valueAt(root, op.path)[op.key];
        const at = list.flatMap((item, p) => (isObject(item) && typeof item.uuid === "string" && sameUuid(item.uuid, op.uuid) ? [p] : []));
        if (at.length !== 1) throw new FixError("documentShape");
        list.splice(at[0], 1);
        break;
      }
      case "deleteUuids": {
        const map = valueAt(root, op.path);
        map[op.key] = map[op.key].filter((item: Json) => !namesUuid(item, op.uuid));
        break;
      }
      case "copyMap": {
        const copy = renamed(valueAt(root, op.from), op.renames);
        for (const { path, key, value } of op.sets) valueAt(copy, path)[key] = value;
        const into = valueAt(root, op.to);
        if (Array.isArray(into)) into.splice(Number(op.key), 0, copy);
        else into[op.key] = copy;
        break;
      }
      case "emptyList":
        valueAt(root, op.path)[op.key] = [];
        break;
      case "put": {
        const into = valueAt(root, op.path);
        if (Array.isArray(into)) into.splice(Number(op.key), 0, plainOf(op.node));
        else into[op.key] = plainOf(op.node);
        break;
      }
      case "copyNode": {
        const meta = renamed(treeNode(tree, op.node).meta, op.renames);
        const into = childrenOf(tree, op.parent);
        const anchor = into.findIndex((n: Json) => n.id === (op.before ?? op.after));
        const at = op.before !== undefined ? anchor : op.after !== undefined ? anchor + 1 : into.length;
        into.splice(at, 0, { parent: op.parent, index: at, meta, id: newNodeId(meta), fractional_index: null, children: [] });
        touched.add(op.parent);
        break;
      }
    }
  }
  for (const parent of touched) {
    for (const [index, node] of childrenOf(tree, parent).entries()) {
      node.index = index;
      node.fractional_index = null;
    }
  }
}

/** The parents (null for the top) whose children an edit's tree ops change, by id. */
function touchedParents(before: Json, ops: readonly StructureOp[]): Set<string | null> {
  const tree = placements(before);
  const out = new Set<string | null>();
  for (const op of ops) {
    if (op.op === "moveNode" || op.op === "copyNode") out.add(op.parent);
    if (op.op === "moveNode" || op.op === "deleteNode") out.add(treeNode(tree, op.node)?.parent ?? null);
  }
  return out;
}

/** Every node of a tree as `toJSON()` gives it, at any depth. */
const allNodes = (nodes: Json): Json[] => (Array.isArray(nodes) ? nodes.flatMap((n) => [n, ...allNodes(n?.children)]) : []);

/**
 * What Loro wrote, said as `editedRoot` says what it should be: among
 * children an op changed, no `fractional_index`, once those indexes are seen
 * to agree with the order Loro gives them, never decreasing; and every node
 * that was not there before known by `newNodeId()`. Throws
 * `FixError("verifyFailed")` if the indexes do not agree.
 */
export function comparable(before: Json, after: Json, ops: readonly StructureOp[]): Json {
  if (!ops.some((op) => op.op === "moveNode" || op.op === "deleteNode" || op.op === "copyNode")) return after;
  const copy = structuredClone(after);
  const tree = placements(copy);
  const was = new Set(allNodes(placements(before)).map((n) => n?.id));
  for (const node of allNodes(tree)) if (!was.has(node?.id)) node.id = newNodeId(node.meta);
  for (const parent of touchedParents(before, ops)) {
    const children: Json[] = childrenOf(tree, parent);
    const indexes = children.map((n) => n.fractional_index);
    // Never decreasing: Loro lets siblings share an index, and orders those by who made them.
    if (!indexes.every((f, i) => typeof f === "string" && (i === 0 || f >= indexes[i - 1]))) throw new FixError("verifyFailed");
    for (const node of children) node.fractional_index = null;
  }
  return copy;
}
