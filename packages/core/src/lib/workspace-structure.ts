import { rgbaOf, type Rgba } from "./configuration";
import { FixError } from "./fixes";
import {
  caseLike,
  canonical,
  sameUuid,
  type SlidePlace,
  type StructureChange,
} from "./structure";
import { isObject } from "./workspace";

/**
 * Where things are in a ProPresenter 22 presentation document, and its
 * structural changes in the document's own terms: values set in maps it
 * holds, and the tree, map and list operations that move, copy and delete
 * its slides and groups. Where a copy is made, and what it holds, is
 * planned in `workspace-copy.ts`. `workspace-edit.ts` puts them in a plan beside the
 * text, and `packages/node/src/workspace-write.ts` carries them out on the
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
  value: string | number | boolean | null | Rgba;
}

const CHANNELS = ["red", "green", "blue", "alpha"] as const;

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
  /** Put tree node `node` in node `parent`'s children, before node `before` or after the last. */
  | { op: "moveNode"; node: string; parent: string; before?: string }
  /** Take a node out of the tree; only ever one with no children. */
  | { op: "deleteNode"; node: string }
  | { op: "deleteEntry"; path: LoroKey[]; key: string }
  /**
   * Take every item naming `uuid` out of the list under `key` in the map at
   * `path`, a container or a plain value: `count` of them, or none. By what
   * they hold rather than where, since another op can have taken items out
   * of the same list before it.
   */
  | { op: "deleteUuids"; path: LoroKey[]; key: string; uuid: string; count: number }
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
   * what it is compared as.
   */
  | { op: "copyNode"; node: string; parent: string; before?: string; after?: string; renames: [string, string][] };

/** A value set in a copy, by the keys from the copy's own map: a macro added takes its macro's name and uuid so, a new slide its words. */
export interface CopySet {
  path: LoroKey[];
  key: string;
  /** A plain value; a new slide's RTF is bytes, and its ranges plain objects as ProPresenter keeps them. */
  value: string | boolean | null | Uint8Array | Record<string, unknown>;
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
const placements = (root: Json): Json[] => (Array.isArray(root?.cue_group_placements) ? root.cue_group_placements : []);

/** The group nodes, in the order the conversion numbers groups: anything else at the tree's top left out. */
const groupNodes = (root: Json): Json[] => placements(root).filter((n: Json) => n?.meta?.Kind?.__tag === "group");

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
function mentions(value: Json, uuid: string): boolean {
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
 * A structural change that is more than values, in the document's own
 * terms, every container it reaches found where the conversion read it and
 * holding what the plan read. Throws `FixError("documentShape")` otherwise,
 * and `FixError("lossy")` for a slide or group something else in the
 * document names, which taking it out would leave naming nothing.
 */
export function structureOps(
  root: Json,
  change: Exclude<StructureChange, { kind: "renameGroup" | "swapMacro" | "duplicateSlide" | "addMacro" | "addSlide" }>
): StructureOp[] {
  switch (change.kind) {
    case "moveSlide":
      return [{ op: "moveNode", node: cueNode(root, change.cueUuid).id, ...treePlace(root, change.to) }];
    case "removeSlide": {
      const key = cueKey(root, change.cueUuid);
      if (key === undefined) throw new FixError("documentShape");
      // Named anywhere but by itself and its node, even in what the conversion leaves out: taken out, it would leave that naming nothing.
      const { cues, cue_group_placements: _tree, ...rest } = root;
      if (mentions(rest, change.cueUuid) || Object.entries(cues).some(([k, cue]) => k !== key && mentions(cue, change.cueUuid))) {
        throw new FixError("lossy");
      }
      return [
        { op: "deleteNode", node: cueNode(root, change.cueUuid).id },
        { op: "deleteEntry", path: ["cues"], key },
      ];
    }
    case "dropGroup": {
      const node = groupNode(root, change.groupUuid);
      if (Array.isArray(node.children) && node.children.length > 0 && change.leftBy.length === 0) throw new FixError("documentShape");
      const arrangements: Json[] = Array.isArray(root.arrangements) ? root.arrangements : [];
      const ops: StructureOp[] = [{ op: "deleteNode", node: node.id }];
      for (const { index, positions } of change.arrangements) {
        const arrangement = arrangements[index];
        const keys = ["group_identifiers_v2", "group_identifiers"].filter((k) => isObject(arrangement) && Array.isArray(arrangement[k]));
        // One list to read it by, as the conversion does; holding the group exactly where the plan read it, and nowhere else.
        if (keys.length !== 1) throw new FixError("documentShape");
        const list: Json[] = arrangement[keys[0]];
        const holds = list.flatMap((g, p) => (namesUuid(g, change.groupUuid) ? [p] : []));
        if (canonical(holds) !== canonical(positions)) throw new FixError("documentShape");
        ops.push({ op: "deleteUuids", path: ["arrangements", index], key: keys[0], uuid: change.groupUuid, count: positions.length });
      }
      // Named nowhere else, an arrangement the plan did not read it in included: taken out, it would leave that naming nothing.
      const { cue_group_placements: tree, arrangements: _arrangements, ...rest } = root;
      const otherGroups = placements(root).filter((n) => n !== node);
      const otherArrangements = arrangements.map((a: Json, index: number) => {
        if (!change.arrangements.some((planned) => planned.index === index) || !isObject(a)) return a;
        const { group_identifiers_v2: _v2, group_identifiers: _v1, ...others } = a;
        return others;
      });
      if (mentions(rest, change.groupUuid) || mentions(otherGroups, change.groupUuid) || mentions(otherArrangements, change.groupUuid) || !Array.isArray(tree)) {
        throw new FixError("lossy");
      }
      return ops;
    }
  }
}

/**
 * A structural change in the document's own terms: the values to set, each
 * in a map the document already has, holding exactly what the change was
 * planned against. Throws `FixError("documentShape")` when the document is
 * not shaped as the conversion read it.
 */
export function valueEdits(root: Json, change: Extract<StructureChange, { kind: "renameGroup" | "swapMacro" }>): ValueEdit[] {
  const edits: ValueEdit[] = [];
  /**
   * Set `key` at `path`, which must be a map holding `was` there (or nothing,
   * where `was` is undefined). A string field left out of the map reads as
   * its default, `""`, through the conversion, so a `was` of `""` is held by
   * a map without the key too -- and only that default stands in for it.
   */
  const set = (path: LoroKey[], key: string, was: unknown, value: ValueEdit["value"]) => {
    const map = valueAt(root, path);
    if (!isObject(map)) throw new FixError("documentShape");
    const now = map[key];
    const empty = (v: unknown) => v === null || v === undefined || v === "";
    const holds = now === was || (was === undefined && empty(now)) || (was === "" && now === undefined);
    if (!holds || isObject(now) || Array.isArray(now)) throw new FixError("documentShape");
    if (now !== value && !(empty(now) && empty(value))) edits.push({ path, key, value });
  };

  if (change.kind === "renameGroup") {
    // The conversion numbers groups as the tree holds them, leaving out anything else at its top.
    const node = groupNodes(root)[change.groupIndex];
    if (typeof node?.id !== "string" || (node.meta.uuid || undefined) !== change.groupUuid) throw new FixError("documentShape");
    const meta: LoroKey[] = ["cue_group_placements", { node: node.id }];
    const group = [...meta, "Kind", "group"];
    set(group, "name", change.before.name, change.after.name);
    // A name kept beside the kind as well, as a playlist's node keeps one, follows it.
    if (typeof node.meta.name === "string") set(meta, "name", change.before.name, change.after.name);
    if (canonical(change.after.color) !== canonical(change.before.color)) {
      // One plain value, as ProPresenter keeps a colour: replaced whole, its
      // four channels and nothing else, so it must hold exactly the colour
      // the plan read and nothing beside it (none for a group without one).
      // No colour is `null`, as ProPresenter keeps it; only a revert takes
      // one away. That it is a value and not a map is for the Loro side to
      // see. The group's map is there: its name was set in it above.
      const now = valueAt(root, [...group, "color"]);
      const holds = change.before.color
        ? isObject(now) &&
          Object.entries(now).every(([k, v]) => (CHANNELS as readonly string[]).includes(k) && typeof v === "number") &&
          canonical(rgbaOf(now)) === canonical(change.before.color)
        : now === null || now === undefined;
      if (!holds) throw new FixError("documentShape");
      const after = change.after.color;
      edits.push({ path: group, key: "color", value: after ? { red: after.red, green: after.green, blue: after.blue, alpha: after.alpha } : null });
    }
    if (change.before.link || change.after.link) {
      set(group, "application_group_identifier", change.before.link?.uuid, change.after.link?.uuid ?? null);
      set(group, "application_group_name", change.before.link?.name, change.after.link?.name ?? "");
    }
    return edits;
  }

  const key = cueKey(root, change.cueUuid);
  const actionPath: LoroKey[] = ["cues", key ?? "", "actions", change.actionIndex];
  const action = valueAt(root, actionPath);
  const toId = key !== undefined && locate(action, ["macro", "identification"]);
  if (!toId) throw new FixError("documentShape");
  const id = [...actionPath, ...toId];
  set(id, "parameter_uuid", change.before.uuid, change.after.uuid ?? null);
  set(id, "parameter_name", change.before.name, change.after.name);
  if (change.after.collection) {
    const parent = [...id, "parent_collection"];
    set(parent, "parameter_uuid", change.before.collection?.uuid, change.after.collection.uuid ?? null);
    set(parent, "parameter_name", change.before.collection?.name, change.after.collection.name);
  }
  set(actionPath, "name", change.before.actionName, change.after.actionName);
  return edits;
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
