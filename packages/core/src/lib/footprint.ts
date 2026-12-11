import { messageType, type RawDoc } from "./decode";
import { editFootprint, kindOf, type Edit } from "./edit";
import { textBoxAddresses } from "./presentation";
import { canonical, type StructureChange } from "./structure";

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
 * does not move under another's: `cues` and `cue_groups` are maps by uuid
 * (lower case; `#n` by position for one with none, or one sharing it), with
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

/** The key each item of a list is known by in the keyed form: its uuid in lower case, or its position. */
function keysOf(list: readonly Json[], uuidOf: (item: Json) => unknown): string[] {
  const uuids = list.map((item) => {
    const uuid = uuidOf(item);
    return typeof uuid === "string" && uuid !== "" ? uuid.toLowerCase() : undefined;
  });
  const counts = new Map<string, number>();
  for (const uuid of uuids) if (uuid) counts.set(uuid, (counts.get(uuid) ?? 0) + 1);
  return uuids.map((uuid, i) => (uuid && counts.get(uuid) === 1 ? uuid : `#${i}`));
}

const cueUuid = (cue: Json) => cue?.uuid?.string;
const groupUuid = (entry: Json) => entry?.group?.uuid?.string;

function byKey(list: readonly Json[] | undefined, uuidOf: (item: Json) => unknown): Json {
  const items = list ?? [];
  const keys = keysOf(items, uuidOf);
  return { [ORDER]: keys, ...Object.fromEntries(keys.map((key, i) => [key, items[i]])) };
}

/** The whole message as plain values, every field it holds, with its cues and groups keyed by uuid. */
export function keyed(raw: RawDoc): Json {
  const type = messageType("rv.data.Presentation");
  const plain = type.toObject(raw as never, { longs: String, enums: String, bytes: String });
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
  /** The text message of a box, by `TextBox.boxIndex`: the map holding its `rtf_data`. */
  text(boxIndex: number): Footprint | undefined;
}

/** Where things are in `raw` as it is now: later changes to the message do not move what it says. */
export function footprintContext(raw: RawDoc): FootprintContext {
  const doc = raw as Json;
  const cues: Json[] = [...(doc.cues ?? [])];
  const groups: Json[] = [...(doc.cue_groups ?? [])];
  const cueKeys = keysOf(cues, cueUuid);
  const groupKeys = keysOf(groups, groupUuid);
  const keyOf = (keys: string[], list: Json[], uuidOf: (item: Json) => unknown, uuid: string) => {
    const at = list.findIndex((item) => typeof uuidOf(item) === "string" && (uuidOf(item) as string).toLowerCase() === uuid.toLowerCase());
    // A uuid that is not there names a key nothing has: one that is only after, a copy's, say.
    return at >= 0 ? keys[at] : uuid.toLowerCase();
  };
  const texts = new Map(
    textBoxAddresses(raw).map((a) => [
      a.boxIndex,
      ["cues", cueKeys[a.cueIndex], "actions", a.actionIndex, "slide", "presentation", "base_slide", "elements", a.elementIndex, "element", "text"],
    ])
  );
  return {
    cue: (uuid) => ["cues", keyOf(cueKeys, cues, cueUuid, uuid)],
    group: (uuid) => ["cue_groups", keyOf(groupKeys, groups, groupUuid, uuid)],
    groupAt: (index) => ["cue_groups", groupKeys[index] ?? `#${index}`],
    text: (boxIndex) => texts.get(boxIndex),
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

/** Whether two keyed messages are the same everywhere outside the footprints. */
export function sameOutside(before: Json, after: Json, footprints: readonly Footprint[]): boolean {
  return canonical(outside(before, footprints)) === canonical(outside(after, footprints));
}

/** A message as read, before any edit changes it: the whole of it, keyed, and every part the edits may change. */
export interface AsRead {
  baseline: Json;
  at: FootprintContext;
  footprints: Footprint[];
}

/** `raw` as read, for `readsBackWhole()`; taken before any edit changes it. */
export function asRead(raw: RawDoc, edits: readonly Edit[]): AsRead {
  const at = footprintContext(raw);
  return { baseline: keyed(raw), at, footprints: edits.flatMap((edit) => editFootprint(edit, at)) };
}

/**
 * Guard 4's whole-message read-back on a `.pro` file: `reread`, the message
 * as written and read again, is the message as read everywhere outside the
 * footprints of its edits; and every change with a check of its own holds
 * it, against the message as read (`read`, decoded only if one is needed).
 * docs/adr/0003-footprint-read-back.md says why.
 */
export function readsBackWhole({ baseline, at, footprints }: AsRead, reread: RawDoc, changes: readonly StructureChange[], read: () => RawDoc): boolean {
  if (!sameOutside(baseline, keyed(reread), footprints)) return false;
  const checked = changes.filter((change) => kindOf(change).check);
  if (checked.length === 0) return true;
  const before = read();
  return checked.every((change) => kindOf(change).check!(before, reread, change as never, at));
}
