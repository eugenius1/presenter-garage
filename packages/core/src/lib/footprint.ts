import { messageType, type RawDoc } from "./decode";
import { textBoxAddresses } from "./presentation";

/**
 * Guard 4's last word on a `.pro` file: the whole message read back, not
 * only the views of it the edits are about. docs/adr/0003-footprint-read-back.md
 * says why.
 *
 * Each edit says where in the message it may change anything, its
 * footprint (`EditKind.footprint()` in `edit.ts`). The message as written
 * and read again must then be the message as read, exactly, everywhere
 * outside the union of footprints -- every field, at any depth, known to
 * the views or not. Inside a footprint each kind checks its own promise:
 * the lines, the ranges, the structure, a copy holding what its original
 * does. A database document is held to the same shape by
 * `checkDatabaseEdit()`, which compares the whole document with what the
 * edit should leave.
 *
 * Paths are into a keyed form of the message, so that one edit's footprint
 * does not move under another's: `cues`, `cue_groups` and each cue's
 * `actions` are maps by uuid (lower case; `#n`, its place among those, for
 * one with none or one sharing it), with
 * the order of their keys under `#order`. A key a footprint takes out of a
 * map is taken out of its order too, so a slide removed or copied leaves
 * every other cue's order still compared. `*` in a path is every key or
 * position there.
 */

export type Footprint = readonly (string | number)[];

/** A value as `toObject()` gives it. */
type Json = any;

const ORDER = "#order";
const WILD = "*";

/**
 * The key each item of a list is known by in the keyed form: its uuid in
 * lower case, or for one without a uuid of its own, its place among those:
 * so that a slide or group with a uuid taken out or put in moves no other
 * item's key.
 */
function keysOf(list: readonly Json[], uuidOf: (item: Json) => unknown): string[] {
  const uuids = list.map((item) => {
    const uuid = uuidOf(item);
    return typeof uuid === "string" && uuid !== "" ? uuid.toLowerCase() : undefined;
  });
  const counts = new Map<string, number>();
  for (const uuid of uuids) if (uuid) counts.set(uuid, (counts.get(uuid) ?? 0) + 1);
  let unkeyed = 0;
  return uuids.map((uuid) => (uuid && counts.get(uuid) === 1 ? uuid : `#${unkeyed++}`));
}

const cueUuid = (cue: Json) => cue?.uuid?.string;
const groupUuid = (entry: Json) => entry?.group?.uuid?.string;
const actionUuid = (action: Json) => action?.uuid?.string;

function byKey(list: readonly Json[] | undefined, uuidOf: (item: Json) => unknown): Json {
  const items = list ?? [];
  const keys = keysOf(items, uuidOf);
  return { [ORDER]: keys, ...Object.fromEntries(keys.map((key, i) => [key, items[i]])) };
}

/**
 * The whole message as plain values, every field it holds, with its cues
 * and groups keyed by uuid, and each cue's actions too: a macro taken off a
 * slide moves no other action's key, the slide's own included.
 */
export function keyed(raw: RawDoc): Json {
  const type = messageType("rv.data.Presentation");
  // An empty list or map kept as one, as a footprint taking out its last item leaves it.
  const plain = type.toObject(raw as never, { longs: String, enums: String, bytes: String, arrays: true, objects: true });
  for (const cue of plain.cues ?? []) if (cue && typeof cue === "object") cue.actions = byKey(cue.actions, actionUuid);
  plain.cues = byKey(plain.cues, cueUuid);
  plain.cue_groups = byKey(plain.cue_groups, groupUuid);
  return plain;
}

/** Where things are in the message as read before any edit, in the keyed form, for saying footprints. */
export interface FootprintContext {
  /** A cue, by its uuid as planned. */
  cue(uuid: string): Footprint;
  /** A group's entry in `cue_groups`, by the group's uuid as planned. */
  group(uuid: string): Footprint;
  /** A group's entry in `cue_groups`, by its place there as read. */
  groupAt(index: number): Footprint;
  /**
   * An action of a cue: by its place among the cue's actions as read, or by
   * its own uuid, for one a change puts there that nothing has yet.
   */
  action(cueUuid: string, at: number | { uuid: string }): Footprint;
  /** The text message of a box, by `TextBox.boxIndex`: the map holding its `rtf_data`. */
  text(boxIndex: number): Footprint | undefined;
  /** The same, as a path into its cue's plain message, its actions a list: for comparing a copy of the cue with it. */
  textInCue(boxIndex: number): Footprint | undefined;
}

/** Where things are in `raw` as it is now: later changes to the message do not move what it says. */
export function footprintContext(raw: RawDoc): FootprintContext {
  const doc = raw as Json;
  const cues: Json[] = [...(doc.cues ?? [])];
  const groups: Json[] = [...(doc.cue_groups ?? [])];
  const cueKeys = keysOf(cues, cueUuid);
  const groupKeys = keysOf(groups, groupUuid);
  // The item a writer finds by that uuid: a cue by exactly that uuid (`cueIn()`), a group by the first that matches it in any case (`groupIn()`).
  const keyOf = (keys: string[], list: Json[], uuidOf: (item: Json) => unknown, uuid: string, exactly: boolean) => {
    const at = list.findIndex((item) => {
      const its = uuidOf(item);
      return typeof its === "string" && (exactly ? its === uuid : its.toLowerCase() === uuid.toLowerCase());
    });
    // A uuid that is not there names a key nothing has: one that is only after, a copy's, say.
    return at >= 0 ? keys[at] : uuid.toLowerCase();
  };
  const cueKey = (uuid: string) => keyOf(cueKeys, cues, cueUuid, uuid, true);
  const actionKeys = cues.map((cue) => keysOf([...(cue?.actions ?? [])], actionUuid));
  const actionKey = (cueIndex: number, actionIndex: number) => actionKeys[cueIndex]?.[actionIndex] ?? `#${actionIndex}`;
  const inText = (elementIndex: number) => ["slide", "presentation", "base_slide", "elements", elementIndex, "element", "text"];
  const addresses = new Map(textBoxAddresses(raw).map((a) => [a.boxIndex, a]));
  return {
    cue: (uuid) => ["cues", cueKey(uuid)],
    group: (uuid) => ["cue_groups", keyOf(groupKeys, groups, groupUuid, uuid, false)],
    groupAt: (index) => ["cue_groups", groupKeys[index] ?? `#${index}`],
    action(uuid, at) {
      if (typeof at !== "number") return ["cues", cueKey(uuid), "actions", at.uuid.toLowerCase()];
      const cueIndex = cues.findIndex((cue) => cueUuid(cue) === uuid);
      return ["cues", cueKey(uuid), "actions", actionKey(cueIndex, at)];
    },
    text(boxIndex) {
      const a = addresses.get(boxIndex);
      return a && ["cues", cueKeys[a.cueIndex], "actions", actionKey(a.cueIndex, a.actionIndex), ...inText(a.elementIndex)];
    },
    textInCue(boxIndex) {
      const a = addresses.get(boxIndex);
      return a && ["actions", a.actionIndex, ...inText(a.elementIndex)];
    },
  };
}

/** Marks a position a footprint takes out of a list, removed once every footprint is taken out. */
const GONE = Symbol("gone");

function drop(at: Json, path: Footprint, i: number): void {
  if (at === null || typeof at !== "object") return;
  const key = path[i];
  const keys = key === WILD ? (Array.isArray(at) ? at.map((_, j) => j) : Object.keys(at)) : [key];
  for (const k of keys) {
    if (!(k in at)) continue;
    if (i === path.length - 1) {
      if (Array.isArray(at)) at[k as number] = GONE;
      else delete at[k];
    } else drop(at[k], path, i + 1);
  }
}

/** Every list without the positions taken out, and every keyed map's order without the keys taken out of it. */
function settle(value: Json): Json {
  if (Array.isArray(value)) return value.filter((v) => v !== GONE).map(settle);
  if (value === null || typeof value !== "object") return value;
  const out: Json = {};
  for (const [k, v] of Object.entries(value)) if (k !== ORDER) out[k] = settle(v);
  if (Array.isArray(value[ORDER])) out[ORDER] = value[ORDER].filter((k: string) => k in value);
  return out;
}

/** The keyed message with every footprint taken out of it. */
export function outside(tree: Json, footprints: readonly Footprint[]): Json {
  const copy = structuredClone(tree);
  for (const path of footprints) if (path.length > 0) drop(copy, path, 0);
  return settle(copy);
}

/**
 * A value as one string, its keys sorted, every number told apart as it is:
 * JSON alone writes NaN and both infinities as `null`, and -0 as `0`.
 */
export function exact(value: unknown): string {
  return JSON.stringify(value, (_key, v) => {
    if (typeof v === "number" && (!Number.isFinite(v) || Object.is(v, -0))) return `#number:${Object.is(v, -0) ? "-0" : String(v)}`;
    return v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v;
  });
}

/** Whether two keyed messages are the same everywhere outside the footprints. */
export function sameOutside(before: Json, after: Json, footprints: readonly Footprint[]): boolean {
  return exact(outside(before, footprints)) === exact(outside(after, footprints));
}
