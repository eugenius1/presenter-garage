import { randomBytes } from "node:crypto";
import { isContainer, LoroDoc, LoroList, LoroMap, LoroMovableList, type Container, type JsonSchema } from "loro-crdt/base64";
import { FixError } from "@presenter-garage/core/lib/fixes";
import { isObject } from "@presenter-garage/core/lib/database";
import { DOUBLE, unmarked, type TypedNode } from "@presenter-garage/core/lib/database-structure";

/**
 * Telling a double from an integer in a ProPresenter 22 document, which
 * `toJSON()` gives alike, and writing each back as what it was.
 *
 * ProPresenter keeps a number as Loro's 64-bit integer or its double as the
 * message's field is one or the other: a range's ends and an enum as
 * integers, a colour's channels, a position or a size as doubles, whole or
 * not. Seen across the 474 presentations of a real workspace: 268,637
 * single numbers held as integers and 399,594 whole ones as doubles, and
 * every plain object of one kind or the other by its key. `loro-crdt` reads
 * both as JavaScript numbers, and writes a whole one as an integer.
 *
 * Its JSON form can write either (`1.0` is a double), but nothing in
 * `loro-crdt` reads one back as such: `toContainerTreeJson()` writes every
 * number as a double. So the kinds are found by what Loro does with two
 * values the same: setting a key to the value it holds makes no change, and
 * the difference between two versions leaves out a key set to what it held.
 * Both compare the value itself, kinds included. Each is tried on a fork,
 * never on the document.
 */

/** A value as `LoroDoc.toJSON()` gives it. */
type Json = any;

/**
 * The handles `loro-crdt` gives out, a container or a tree node, each keep
 * the whole document behind it in WebAssembly memory until JavaScript's
 * collector gets to it, freed or not, and the collector does not see that
 * memory. A survey copying every slide of a real workspace ran out of it.
 * So each handle taken inside `scoped()` is `track()`ed and freed as it ends.
 */
const scopes: { free(): void }[][] = [];

/** A handle, freed when the innermost `scoped()` ends; outside one, left to the collector. */
export function track<T>(handle: T): T {
  if (handle && typeof (handle as { free?: unknown }).free === "function") scopes.at(-1)?.push(handle as unknown as { free(): void });
  return handle;
}

/** Run `fn`, then free every handle it tracked. Nothing it returns may hold one. */
export function scoped<T>(fn: () => T): T {
  scopes.push([]);
  try {
    return fn();
  } finally {
    for (const handle of scopes.pop()!) handle.free();
  }
}

export { DOUBLE, type TypedNode } from "@presenter-garage/core/lib/database-structure";

const isDouble = (v: unknown): v is Record<string, number> => isObject(v) && Object.keys(v).length === 1 && typeof v[DOUBLE] === "number";

/** Whether a value holds a whole number, the one kind of number whose kind JavaScript cannot tell. */
export const holdsWhole = (v: unknown): boolean =>
  typeof v === "number" ? Number.isInteger(v) : Array.isArray(v) ? v.some(holdsWhole) : isObject(v) ? Object.values(v).some(holdsWhole) : false;

/** A value with every whole number in it marked a double. */
export const allDoubles = (v: Json): Json =>
  typeof v === "number" && Number.isInteger(v) ? { [DOUBLE]: v } : Array.isArray(v) ? v.map(allDoubles) : isObject(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, allDoubles(x)])) : v;

export { unmarked };

/** A double as JSON text: a whole one with its `.0`, which is what makes it one to Loro's JSON reader. */
function doubleText(n: number): string {
  if (!Number.isFinite(n)) throw new FixError("newContainer");
  if (Object.is(n, -0)) return "-0.0";
  const text = String(n);
  return /[.e]/.test(text) ? text : `${text}.0`;
}

/**
 * Loro's JSON of a change, as text, each value of a map or list `typed`
 * gives a marked version of written with its doubles as doubles. `typed`
 * is asked for each value an op inserts, by the container and the key or
 * place.
 */
export function jsonText(json: JsonSchema, typed: (container: string, at: string | number) => Json | undefined): string {
  const mark = `pg-double-${randomBytes(16).toString("hex")}`;
  const withMarks = (v: Json): Json =>
    isDouble(v) ? `${mark}${doubleText(v[DOUBLE])}` : Array.isArray(v) ? v.map(withMarks) : isObject(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, withMarks(x)])) : v;
  for (const change of json.changes) {
    for (const op of change.ops) {
      const content = op.content as { type: string; key?: string; pos?: number; value?: Json };
      if (content.type !== "insert") continue;
      if (content.key !== undefined) {
        const value = typed(op.container, content.key);
        if (value !== undefined) content.value = withMarks(value);
      } else if (Array.isArray(content.value)) {
        content.value = content.value.map((v: Json, i: number) => {
          const value = typed(op.container, content.pos! + i);
          return value === undefined ? v : withMarks(value);
        });
      }
    }
  }
  return JSON.stringify(json).replace(new RegExp(`"${mark}([^"]*)"`, "g"), "$1");
}

/** A value of a map whose kinds are to be found. */
interface Position {
  cid: string;
  key: string;
  node: TypedNode;
}

/**
 * Mark each position's value with its kinds, found as the file's comment
 * says: a value Loro holds equal to the one JavaScript writes is integers
 * throughout; one that is not, but equal to the same with every whole
 * number a double, is doubles throughout. Throws `FixError("newContainer")`
 * for one that is neither, which holds both kinds at once.
 */
function markKinds(doc: LoroDoc, positions: readonly Position[]): void {
  if (positions.length === 0) return;
  const at = new Map(positions.map((p) => [`${p.cid}\u0000${p.key}`, p]));
  const probe = doc.fork();
  let check: LoroDoc | undefined;
  try {
    for (const { cid, key, node } of positions) (track(probe.getContainerById(cid as never)) as LoroMap).set(key, node.value);
    probe.commit();
    // Only the values Loro held otherwise are set: the rest are integers throughout, as JavaScript writes them.
    const json = probe.exportJsonUpdates(doc.oplogVersion(), undefined, false);
    const changed = json.changes.flatMap((c) => c.ops.map((op) => at.get(`${op.container}\u0000${(op.content as { key?: string }).key}`)));
    if (changed.length === 0) return;
    if (changed.some((p) => !p)) throw new FixError("newContainer");
    check = doc.fork();
    const from = check.frontiers();
    check.importJsonUpdates(jsonText(json, (cid, key) => allDoubles(at.get(`${cid}\u0000${key}`)?.node.value)));
    for (const [, diff] of check.diff(from, check.frontiers())) {
      // Still different: the value holds integers and doubles both.
      if ((diff as { type: string }).type !== "map" || Object.keys((diff as { updated: object }).updated).length > 0) throw new FixError("newContainer");
    }
    for (const p of changed) p!.node.value = allDoubles(p!.node.value);
  } finally {
    probe.free();
    check?.free();
  }
}

/**
 * The values at `key` of each map, every whole double in them marked, read
 * one position apiece rather than the whole map. Throws
 * `FixError("newContainer")` for one holding both kinds of number at once.
 */
export function readValues(doc: LoroDoc, at: readonly { map: LoroMap; key: string }[]): unknown[] {
  const positions: Position[] = at.map(({ map, key }) => ({ cid: map.id, key, node: { type: "Value", value: map.get(key) } }));
  markKinds(doc, positions.filter((p) => holdsWhole(p.node.value)));
  return positions.map((p) => p.node.value);
}

/**
 * Containers of `doc` and everything in each, every whole double marked: all
 * read in one go, a whole document's fork apiece being the cost. Throws
 * `FixError("newContainer")` for what cannot be told or copied so: a value
 * holding both kinds, a whole number in a list (which nothing seen holds),
 * or a tree, text or counter inside.
 */
export function readKinds(doc: LoroDoc, containers: readonly Container[]): TypedNode[] {
  return scoped(() => readKindsNow(doc, containers));
}

function readKindsNow(doc: LoroDoc, containers: readonly Container[]): TypedNode[] {
  const positions: Position[] = [];
  const read = (c: Container): TypedNode => {
    const node = (v: unknown): TypedNode => (isContainer(v) ? read(track(v)) : { type: "Value", value: v });
    if (c instanceof LoroMap) {
      const out: TypedNode = { type: "Map", cid: c.id, value: {} };
      for (const key of c.keys()) {
        const child = node(c.get(key));
        if (child.type === "Value" && holdsWhole(child.value)) positions.push({ cid: c.id, key, node: child });
        out.value[key] = child;
      }
      return out;
    }
    if (c instanceof LoroList || c instanceof LoroMovableList) {
      const items = Array.from({ length: c.length }, (_, i) => node(c.get(i)));
      if (items.some((item) => item.type === "Value" && holdsWhole(item.value))) throw new FixError("newContainer");
      return { type: c instanceof LoroList ? "List" : "MovableList", cid: c.id, value: items };
    }
    throw new FixError("newContainer");
  };
  const trees = containers.map(read);
  // A container read twice, an original copied twice, holds the same positions twice: each probed once.
  const unique = new Map(positions.map((p) => [`${p.cid}\u0000${p.key}`, p]));
  markKinds(doc, [...unique.values()]);
  for (const p of positions) p.node.value = unique.get(`${p.cid}\u0000${p.key}`)!.node.value;
  return trees;
}

const NODE_TYPES = new Set(["Map", "List", "MovableList", "Value"]);

/** Whether `holder` is a typed node, not a map's nodes by key (whose `type` would be a node) nor a value. */
const isTypedNode = (holder: any): boolean => isObject(holder) && NODE_TYPES.has(holder.type as string) && "value" in holder;

/**
 * A typed node in one spelling, its containers' ids left out: two that read
 * the same hold the same values, of the same kinds, in containers of the
 * same kinds. Only a typed node's own `cid` is its container's id; a map's
 * key named `cid` holds a node, and a value's is a value, both spelled.
 */
export function typedSpelling(node: TypedNode): string {
  return JSON.stringify(node, function (this: any, key, v) {
    if (key === "cid" && isTypedNode(this)) return undefined;
    if (ArrayBuffer.isView(v)) return `bytes:${Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString("hex")}`;
    if (typeof v === "number") return Number.isInteger(v) ? `int:${v}` : `double:${v}`;
    if (isDouble(v)) return `double:${Object.is(v[DOUBLE], -0) ? "-0" : v[DOUBLE]}`;
    return isObject(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v;
  });
}
