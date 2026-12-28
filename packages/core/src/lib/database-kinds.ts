import { isObject } from "./database";
import type { LoroKey } from "./database-structure";

/**
 * The kinds of the numbers a ProPresenter 22 document holds, which
 * `toJSON()` gives alike: every whole double marked `{ [DOUBLE]: n }`, as
 * `readKinds()` in `packages/node/src/loro-kinds.ts` reads them and a `put`
 * writes them, and whether a value set keeps the kind of the one it
 * replaces. Apart from `database-structure.ts`, which re-exports them, only
 * to keep that file whole. Pure: JSON in, JSON out.
 */

/** A value as `LoroDoc.toJSON()` gives it. */
type Json = any;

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
