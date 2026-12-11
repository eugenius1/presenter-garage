import type { RawDoc } from "./decode";
import { editFootprint, kindOf, type Edit } from "./edit";
import { footprintContext, keyed, sameOutside, type Footprint, type FootprintContext } from "./footprint";
import type { StructureChange } from "./structure";

/**
 * Guard 4's whole-message read-back on a `.pro` file, run by `applyFixes()`.
 * Kept out of `footprint.ts`, which the kinds import: that file needs
 * nothing from `edit.ts`, so the kinds load in any order.
 */

/** A value as `toObject()` gives it. */
type Json = any;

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
