import { FixError, spliceBoxes, verifyLines, verifyRestyled, type LineFix } from "./fixes";
import { restyledAlone, restyledBoxes, restyleReadsBack } from "./edit-kinds/apply-style";
import { cueIn } from "./edit-kinds/shared";
import { readPresentation, textBoxAddresses, type PresentationDoc, type TextBoxAddress } from "./presentation";
import { isAllCaps, rangesAfter, type LineStyling } from "./ranges";
import { decodeRtf, encodeRtf } from "./rtf";
import { readStructure, sameStructure, type PresentationStructure, type SlideAdd } from "./structure";
import { addedBoxes, boxSources, expectStructure, reordered, structural } from "./structure-apply";
import { isObject, presentationFromDatabase } from "./database";
import { inOrder, isLine, kindOf as editKind, split, type Edit, type LoroContext } from "./edit";
import type { RawDoc } from "./decode";
import { applyOps, comparable, cueKey, locate, valueAt, type LoroKey, type StructureOp, type ValueEdit } from "./database-structure";

/**
 * Writing slide text into a ProPresenter 22 workspace document: the parts
 * that need neither SQLite nor Loro, so they can be held to account here
 * with nothing but JSON.
 *
 * A database document is edited in its own form, never by converting back
 * from the message `database.ts` makes of it, which is a projection with
 * fields dropped. So the plan is made here as for a `.pro` file -- the same
 * `LineFix`es, the same `spliceBoxes` -- and then said again in the Loro
 * document's terms: which map holds each edited box, the bytes its
 * `rtf_data` becomes, and where each of its attribute ranges moves to.
 * `packages/node/src/database-write.ts` carries that out on the document
 * and hands the result back to `checkDatabaseEdit` here.
 *
 * docs/propresenter-22-writing.md has why each step is there.
 */

/** A value as `LoroDoc.toJSON()` gives it. */
type Json = any;

/** One attribute range as it should be once the text moves. */
interface RangeMove {
  /** Position in the box's `attributes.custom_attributes`. */
  index: number;
  start: number;
  end: number;
}

/** What one text box becomes, in the Loro document's own terms. */
export interface BoxEdit {
  boxIndex: number;
  /** From the document's `root` map down to the text element's map, the one holding `rtf_data`. */
  path: LoroKey[];
  rtf: Uint8Array;
  /** Only the ranges that move. */
  ranges: RangeMove[];
  /** Attributes whose range ran past the end of the text and is cut back to it, by position in `custom_attributes`. */
  cutBack: number[];
}

export interface DatabaseEdit {
  boxes: BoxEdit[];
  /** The structural changes that set values; in the order the changes are made. */
  values: ValueEdit[];
  /** The structural changes that do more, in the order the changes are made, after the values and the boxes. */
  ops: StructureOp[];
  /** Where each slide comes from once the ops are made, when they move one: by its place before. */
  slides?: number[];
  /** The boxes of new slides, by their place once the ops are made, each with the change whose words it holds (`addedBoxes()`). */
  added?: Map<number, SlideAdd>;
  /** Every box's lines once the ops are made, where they restyle a slide (`restyledBoxes()`). */
  restyled?: string[][];
  /** One per fix, in the order of the fixes. */
  styling: LineStyling[];
  /** The presentation as read from the document the edit was planned on, for `checkDatabaseEdit`. */
  before: PresentationDoc;
  /** Its whole structure as it should read once the edit is in. */
  structure: PresentationStructure;
}

// Where a box's ranges go is the rule a `.pro` file's move by too, in `ranges.ts`.
// Where things are in the document, and its structural changes, are `database-structure.ts`.
export {
  cueKey,
  locate,
  renamed,
  treeNode,
  valueAt,
  type CopySet,
  type LoroKey,
  type StructureOp,
  type ValueEdit,
} from "./database-structure";
export { AttributeRangeError, type LineStyling, type RangeRefusal } from "./ranges";

/**
 * The keys from `root` to the text element's map at an address, by the
 * walk `textBoxAddresses` makes of the message: the cue, its action, the
 * slide's element, its text.
 */
export function loroPathOf(root: Json, address: TextBoxAddress | undefined): LoroKey[] | undefined {
  if (!address?.cueUuid) return undefined;
  const key = cueKey(root, address.cueUuid);
  if (key === undefined) return undefined;
  const action = root.cues[key]?.actions?.[address.actionIndex];
  const toElements = locate(action, ["slide", "presentation", "base_slide", "elements"]);
  const element = toElements && valueAt(action, toElements)?.[address.elementIndex];
  const toText = element && locate(element, ["element", "text"]);
  if (!toElements || !toText) return undefined;
  return ["cues", key, "actions", address.actionIndex, ...toElements, address.elementIndex, ...toText];
}

/** The member of an attribute's `Attribute` oneof, and its value where that is a plain one. */
function kindOf(attribute: Json): { kind: string; value?: unknown } {
  const oneof = isObject(attribute) ? attribute.Attribute : undefined;
  const kind = isObject(oneof) && typeof oneof.__tag === "string" ? oneof.__tag : "unknown";
  const value = isObject(oneof) ? oneof[kind] : undefined;
  return value === null || typeof value !== "object" ? { kind, value } : { kind };
}

/** Whether an attribute is All Caps: its oneof, as the snapshot keeps one, tagged a capitalization of that value. */
function isCapitalization(attribute: Json): boolean {
  return isObject(attribute) && Object.values(attribute).some((v) => isObject(v) && v.__tag === "capitalization" && isAllCaps(v.capitalization));
}

/** An attribute's range, or nothing for one without a range, which covers no characters to move. */
function rangeOf(attribute: Json): { start: number; end: number } | undefined {
  const range = isObject(attribute) ? attribute.range : undefined;
  if (!isObject(range)) return undefined;
  const { start = 0, end = 0 } = range;
  if (!Number.isInteger(start) || !Number.isInteger(end)) throw new FixError("lossy");
  return { start, end };
}

/**
 * Say an edit planned against the message in the Loro document's terms.
 *
 * `root` is the `root` of the document as it is about to be edited. Throws
 * `FixError("stale")` when a box no longer holds what the fix was planned
 * against, `FixError("documentShape")` when a box the person was shown
 * cannot be found in the document holding exactly the RTF the plan read, and
 * `AttributeRangeError` when a box's ranges cannot be moved with its text,
 * or whether a line added to it takes one would be a guess (`rangesAfter`,
 * the rule a `.pro` file's ranges move by too). The structural edits are
 * said by their kinds (`toLoro()`) as values to set, and tree, map and list
 * operations and copies; one that no longer describes the document is
 * `stale` too.
 */
export function planDatabaseEdit(root: Json, edits: readonly Edit[]): DatabaseEdit {
  if (edits.length === 0) throw new FixError("unchanged");
  restyledAlone(edits);
  const { lines: fixes, changes } = split(edits);
  const { message } = presentationFromDatabase(root);
  const before = readPresentation(message);
  const structure = readStructure(message);
  const expected = structural(() => expectStructure(structure, changes));
  const replacements = spliceBoxes(before, fixes, "database");
  const addresses = new Map(textBoxAddresses(message).map((a) => [a.boxIndex, a]));

  const boxes: BoxEdit[] = [];
  const styling = new Map<LineFix, LineStyling>();
  for (const [boxIndex, rtf] of replacements) {
    const { edit } = boxEdit(root, before, addresses.get(boxIndex), boxIndex, rtf, fixes, styling);
    boxes.push(edit);
  }
  const at: LoroContext = {
    root,
    message,
    boxWords(boxIndex, words) {
      const rtf = spliceBoxes(before, words, "database").get(boxIndex) ?? before.textBoxes.find((b) => b.boxIndex === boxIndex)?.rtf;
      if (rtf === undefined) throw new FixError("stale");
      return boxEdit(root, before, addresses.get(boxIndex), boxIndex, rtf, words);
    },
  };
  const values: ValueEdit[] = [];
  const ops: StructureOp[] = [];
  for (const change of inOrder(changes)) {
    const said = editKind(change).toLoro(change, at);
    values.push(...said.values);
    ops.push(...said.ops);
  }
  const slides = reordered(structure, expected, changes);
  const added = addedBoxes(before, expected, slides, changes);
  const restyled = restyledBoxes(message, before, changes);
  return {
    boxes: boxes.sort((a, b) => a.boxIndex - b.boxIndex),
    values,
    ops,
    ...(slides && { slides }),
    ...(added.size > 0 && { added }),
    ...(restyled && { restyled: restyled.lines }),
    styling: fixes.map((fix) => styling.get(fix)!),
    before,
    structure: expected,
  };
}

/** A box as edits leave it, in the document's terms: what a box edit sets, and every range where it then is. */
export interface BoxWords {
  edit: BoxEdit;
  /** Every attribute with a range, where the edits put it, ranges that do not move included. */
  ranges: { index: number; range: Json }[];
}

/**
 * One box as `fixes` leave it, `rtf` its new RTF, in the document's terms:
 * the map that holds it, found by `address` and proved by holding exactly
 * the RTF the plan read, and where each of its attribute ranges moves.
 * Throws `FixError("documentShape")` and `AttributeRangeError`. What each
 * fix does to the styling on its line goes into `styling`, when given.
 */
function boxEdit(
  root: Json,
  before: PresentationDoc,
  address: TextBoxAddress | undefined,
  boxIndex: number,
  rtf: string,
  fixes: readonly LineFix[],
  styling?: Map<LineFix, LineStyling>
): BoxWords {
  const box = before.textBoxes.find((b) => b.boxIndex === boxIndex)!;
  const path = loroPathOf(root, address);
  if (!path) throw new FixError("documentShape");
  // The conversion and the document have to agree about which box this
  // is, and the only proof is the box itself: the RTF the person was
  // shown, byte for byte, in the map about to be changed.
  const text = valueAt(root, path);
  if (!isObject(text) || !ArrayBuffer.isView(text.rtf_data) || decodeRtf(text.rtf_data) !== box.rtf) {
    throw new FixError("documentShape");
  }

  const attributes: Json[] = Array.isArray(text.attributes?.custom_attributes) ? text.attributes.custom_attributes : [];
  const present = attributes.flatMap((attribute, index) => {
    const range = rangeOf(attribute);
    // Ranges of the same styling: the attribute apart from its range.
    const style = stableJson({ ...attribute, range: null });
    return range ? [{ index, ...range, caps: isCapitalization(attribute), ...kindOf(attribute), style }] : [];
  });
  const moved = rangesAfter(box, fixes, present, "database");
  for (const [fix, said] of moved.styling) styling?.set(fix, said);
  const ranges: RangeMove[] = present.flatMap(({ index, start, end }, i) =>
    moved.moved[i].start !== start || moved.moved[i].end !== end ? [{ index, ...moved.moved[i] }] : []
  );
  const length = box.lines.map((line) => line.text).join("\n").length;
  const cutBack = present.filter(({ end }) => end > length).map(({ index }) => index);
  return {
    edit: { boxIndex, path, rtf: encodeRtf(rtf), ranges, cutBack },
    ranges: present.map(({ index }, i) => ({ index, range: { ...attributes[index].range, ...moved.moved[i] } })),
  };
}

/** The document's `root` with an edit made, as plain JSON: what the Loro document should read afterwards. */
export function editedRoot(root: Json, boxes: readonly BoxEdit[], values: readonly ValueEdit[] = [], ops: readonly StructureOp[] = []): Json {
  const copy = structuredClone(root);
  for (const { path, key, value } of values) valueAt(copy, path)[key] = value;
  for (const box of boxes) {
    const text = valueAt(copy, box.path);
    text.rtf_data = box.rtf;
    for (const { index, start, end } of box.ranges) {
      const attribute = text.attributes.custom_attributes[index];
      attribute.range = { ...attribute.range, start, end };
    }
  }
  if (ops.length > 0) applyOps(copy, ops);
  return copy;
}

/**
 * One spelling of a Loro document's JSON, so two can be compared: keys in
 * order, bytes as hex. Maps are unordered in Loro, and `toJSON` gives their
 * keys in whatever order it holds them.
 */
export function stableJson(value: Json): string {
  return JSON.stringify(value, (_key, v) => {
    if (ArrayBuffer.isView(v)) {
      const bytes = new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
      return `bytes:${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
    }
    if (typeof v === "bigint") return `bigint:${v}`;
    if (isObject(v)) return Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]]));
    return v;
  });
}

/**
 * Guard 4 on the document itself: throws `FixError("verifyFailed")` unless
 * `after`, the `root` of the edited document decoded afresh, is `before`
 * with exactly the planned edit and nothing else, and every line of every
 * box reads as promised through the same conversion the plan was read with.
 * The kind of each number a copy holds, which `toJSON()` cannot show, is
 * `checkCopies()`'s in `packages/node/src/loro-edit.ts`.
 */
export function checkDatabaseEdit(before: Json, after: Json, edit: DatabaseEdit, edits: readonly Edit[]): void {
  const fixes = edits.filter(isLine);
  if (stableJson(editedRoot(before, edit.boxes, edit.values, edit.ops)) !== stableJson(comparable(before, after, edit.ops))) {
    throw new FixError("verifyFailed");
  }
  let read: PresentationDoc;
  let structure: PresentationStructure;
  let message: RawDoc;
  try {
    ({ message } = presentationFromDatabase(after));
    read = readPresentation(message);
    structure = readStructure(message);
  } catch {
    throw new FixError("verifyFailed");
  }
  if (edit.restyled) {
    verifyRestyled(read, edit.restyled);
    // Each restyled slide, through the conversion: its words in the boxes that held them, and the style's look.
    for (const change of edits) if (change.kind === "applyStyle" && !restyleReadsBack(cueIn(message, change.cueUuid)?.actions?.[change.actionIndex]?.slide?.presentation, change)) throw new FixError("verifyFailed");
  } else verifyLines(read, edit.before, fixes, edit.slides, edit.added);
  // The whole structure through the conversion too, every group, slide, arrangement and macro.
  if (!sameStructure(structure, edit.structure)) throw new FixError("verifyFailed");
  // Every range of every edited box within its text and the right way round,
  // whatever the plan said: a backwards range matches a plan that has one.
  const sources = boxSources(edit.before, edit.slides);
  const within = (now: number, path: readonly LoroKey[]) => {
    const length = (read.textBoxes[now]?.lines ?? []).map((line) => line.text).join("\n").length;
    const attributes = valueAt(after, path)?.attributes?.custom_attributes;
    for (const attribute of Array.isArray(attributes) ? attributes : []) {
      const range = rangeOf(attribute);
      if (range && !(range.start >= 0 && range.start <= range.end && range.end <= length)) throw new FixError("verifyFailed");
    }
  };
  // Where each box is now, by the document as edited: a macro taken off a slide moves the actions after it.
  const afterAt = new Map(textBoxAddresses(message).map((a) => [a.boxIndex, a]));
  for (const box of edit.boxes) {
    // Every place the box is now, a copy's included, which reads as it does: a removed slide's box is in none. A new
    // slide made from it reads its own words, its ranges its own, so it is checked below against them, never here,
    // wherever it stands beside its template.
    for (const [now, source] of sources.entries()) {
      if (source !== box.boxIndex || edit.added?.has(now)) continue;
      const path = loroPathOf(after, afterAt.get(now));
      if (!path) throw new FixError("verifyFailed");
      within(now, path);
    }
  }
  const copies = edit.ops.flatMap((op) => (op.op === "copyMap" ? [op] : []));
  for (const [now, add] of edit.added ?? []) {
    // The new slide's box, in the copy of its template's cue: where the copy set its words. The document was found
    // above to hold exactly the copies planned, and the structure the new slide, so the copy and its words are there.
    const copy = copies.find((op) => op.key === add.uuids[0][1])!;
    const words = copy.sets.find((set) => set.key === "rtf_data")!;
    within(now, [...copy.to, copy.key, ...words.path]);
  }
}

/** Unsigned LEB128. */
function varint(n: bigint, out: number[]): void {
  do {
    let byte = Number(n & 0x7fn);
    n >>= 7n;
    if (n) byte |= 0x80;
    out.push(byte);
  } while (n);
}

/**
 * A version vector as ProPresenter stores it in `version_vector`: the number
 * of peers, then for each peer in ascending order of id the id as a varint
 * and its counter as a zigzag varint. Not what Loro's own `encode()` gives,
 * which is in no particular order. Reproduced for every row of a real
 * database.
 *
 * Keys are peer ids in decimal, as `VersionVector.toJSON()` gives them.
 */
export function encodeVersionVector(vv: ReadonlyMap<string, number>): Uint8Array {
  const entries = [...vv].map(([peer, counter]) => [BigInt(peer), counter] as const).sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const out: number[] = [];
  varint(BigInt(entries.length), out);
  for (const [peer, counter] of entries) {
    varint(peer, out);
    // Zigzag, since a counter is signed: 0, -1, 1, -2 ... as 0, 1, 2, 3 ...
    const c = BigInt(counter);
    varint(c >= 0n ? c * 2n : -c * 2n - 1n, out);
  }
  return Uint8Array.from(out);
}

/**
 * A stored version vector read back, as `encodeVersionVector` writes one, or
 * `undefined` for bytes that are not exactly one: anything left over, cut
 * short, or not in that order. Checked by encoding the result again, so
 * only bytes this would have written are taken.
 */
export function decodeVersionVector(bytes: Uint8Array): Map<string, number> | undefined {
  let at = 0;
  const read = (): bigint | undefined => {
    let n = 0n;
    for (let shift = 0n; at < bytes.length && shift < 70n; shift += 7n) {
      const byte = bytes[at++];
      n |= BigInt(byte & 0x7f) << shift;
      if (!(byte & 0x80)) return n;
    }
    return undefined;
  };
  const count = read();
  if (count === undefined || count > BigInt(bytes.length)) return undefined;
  const vv = new Map<string, number>();
  for (let i = 0n; i < count; i++) {
    const peer = read();
    const zigzag = read();
    if (peer === undefined || zigzag === undefined) return undefined;
    vv.set(peer.toString(), Number(zigzag % 2n === 0n ? zigzag / 2n : -(zigzag + 1n) / 2n));
  }
  if (at !== bytes.length || vv.size !== Number(count)) return undefined;
  const again = encodeVersionVector(vv);
  return again.length === bytes.length && again.every((b, i) => b === bytes[i]) ? vv : undefined;
}

/** Whether `shared` has every change `vv` has: each peer's counter at least as far. */
export function coversVersion(shared: ReadonlyMap<string, number>, vv: ReadonlyMap<string, number>): boolean {
  return [...vv].every(([peer, counter]) => (shared.get(peer) ?? 0) >= counter);
}

/** Whether `after` is `before` with one peer more, `peer`, and every other counter as it was. */
export function onlyPeerAdded(before: ReadonlyMap<string, number>, after: ReadonlyMap<string, number>, peer: string): boolean {
  if (before.has(peer) || after.size !== before.size + 1 || !((after.get(peer) ?? 0) > 0)) return false;
  return [...before].every(([p, counter]) => after.get(p) === counter);
}
