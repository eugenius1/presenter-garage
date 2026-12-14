import type { ConfiguredMacro, Rgba } from "../configuration";
import { messageType, type RawDoc } from "../decode";
import { exact, outside, type Footprint, type FootprintContext } from "../footprint";
import {
  canonical,
  caseLike,
  groupHolding,
  groupIndexOf,
  ownUuids,
  renamedBy,
  sameUuid,
  sameUuids,
  StaleChange,
  StructureError,
  uuidOf,
  type MacroRef,
  type PresentationStructure,
  type SlideAdd,
  type SlideDuplicate,
  type SlidePlace,
  type StructureRequest,
  type StructureSlide,
} from "../structure";

/**
 * What more than one kind of edit needs: placing a slide among a group's,
 * reaching a cue or group in a decoded message, copying one, and the
 * configured macros a request names. Each kind's own module is in this
 * folder; `edit.ts` is the seam they sit behind.
 */

/** A value as protobuf.js gives it, or `toObject()` does. */
type Json = any;

// --- On the structure ---

/** Put a slide into a group's list of slides, before the slide named or at the end. */
export function placeCue(cues: (string | undefined)[], cueUuid: string, place: SlidePlace): void {
  const at = place.beforeCue !== undefined ? cues.indexOf(place.beforeCue) : place.afterCue !== undefined ? cues.indexOf(place.afterCue) + 1 : cues.length;
  cues.splice(at, 0, cueUuid);
}

/** The slides in the order the groups now give them, each with its group's new place. */
export function reorder(out: PresentationStructure, extra?: StructureSlide): void {
  const byCue = new Map(out.slides.map((s) => [s.cueUuid, s]));
  if (extra) byCue.set(extra.cueUuid, extra);
  out.slides = out.groups.flatMap((group, groupIndex) => group.cues.flatMap((c) => (byCue.has(c) ? [{ ...byCue.get(c)!, groupIndex }] : [])));
}

export const fits = (ok: boolean): "stale" | undefined => (ok ? undefined : "stale");

/** The group is there, and the slide to go before is in it: not the slide moved itself, which a copy can go before. */
export function placeable(structure: PresentationStructure, place: SlidePlace, moving?: string): boolean {
  const group = structure.groups[groupIndexOf(structure, place.groupUuid)];
  const anchor = place.beforeCue ?? place.afterCue;
  return !!group && (anchor === undefined || (anchor !== moving && group.cues.includes(anchor)));
}

/** Whether the slide is in that group. */
export const inGroup = (structure: PresentationStructure, cueUuid: string, groupUuid: string) =>
  sameUuid(structure.groups[groupHolding(structure, cueUuid)]?.uuid, groupUuid);

/** The slide a slide moved or copied goes beside, by its place when planned, if any. */
export const besideSlide = (place: SlidePlace): number[] => [place.beforeSlide ?? place.afterSlide].filter((i): i is number => i !== undefined);

// --- In a decoded message ---

export const cueIn = (raw: RawDoc, uuid: string): Json => (raw as Json).cues?.find((c: Json) => uuidOf(c?.uuid) === uuid);
export const groupIn = (raw: RawDoc, uuid: string): Json => (raw as Json).cue_groups?.find((g: Json) => sameUuid(uuidOf(g?.group?.uuid), uuid));

/** Take a slide out of whichever group holds it, giving back its identifier there; `stale` if none does. */
export function takeCue(raw: RawDoc, cueUuid: string): Json {
  for (const entry of (raw as Json).cue_groups ?? []) {
    const at = (entry.cue_identifiers ?? []).findIndex((id: Json) => uuidOf(id) === cueUuid);
    if (at >= 0) return entry.cue_identifiers.splice(at, 1)[0];
  }
  throw new StaleChange("stale");
}

/** Put a slide's identifier into a group's list, where the place says. */
export function putCue(raw: RawDoc, identifier: Json, place: SlidePlace): void {
  const list = (groupIn(raw, place.groupUuid).cue_identifiers ??= []);
  const find = (cue: string) => list.findIndex((id: Json) => uuidOf(id) === cue);
  const at = place.beforeCue !== undefined ? find(place.beforeCue) : place.afterCue !== undefined ? find(place.afterCue) + 1 : list.length;
  list.splice(at, 0, identifier);
}

export const sameColor = (a: Rgba | undefined, b: Rgba | undefined) => canonical(a) === canonical(b);

/** A copy of a message, by its type, through its own encoding: every field, unknown to the copy's prototype or not, carried. */
export function copyMessage(typeName: string, message: unknown): Json {
  const type = messageType(typeName);
  return type.decode(type.encode(message as never).finish());
}

/** Give every uuid in a copied message that `renamed` maps its new one, wherever it stands: as the copy's own, or referred to. */
export function renameUuids(message: unknown, renamed: ReadonlyMap<string, string>): void {
  const UUID = messageType("rv.data.UUID").ctor;
  const visit = (value: Json): void => {
    if (!value || typeof value !== "object" || ArrayBuffer.isView(value)) return;
    if (value instanceof UUID) {
      const uuid = value as { string?: unknown };
      const now = typeof uuid.string === "string" ? renamed.get(uuid.string.toLowerCase()) : undefined;
      if (now) uuid.string = now;
      return;
    }
    if (Array.isArray(value)) return value.forEach(visit);
    Object.values(value).forEach(visit);
  };
  visit(message);
}

/** Record `macro` in an action's macro identification, and its collection where the slide records one. */
export function setMacro(action: Json, macro: MacroRef): void {
  const UUID = messageType("rv.data.UUID");
  const id = action.macro.identification;
  id.parameter_uuid = UUID.fromObject({ string: macro.uuid });
  id.parameter_name = macro.name;
  if (macro.collection) {
    id.parent_collection.parameter_uuid = UUID.fromObject({ string: macro.collection.uuid });
    id.parent_collection.parameter_name = macro.collection.name;
  }
}

/** The fields of an action that a macro swapped or added sets, from the action: everything else stays as it was. */
export const MACRO_FIELDS: Footprint[] = [
  ["name"],
  ["isEnabled"],
  ["macro", "identification", "parameter_uuid"],
  ["macro", "identification", "parameter_name"],
  ["macro", "identification", "parent_collection", "parameter_uuid"],
  ["macro", "identification", "parent_collection", "parameter_name"],
];

/** Every field of a message but `except`, as one string: what a change planned on it finds again only if none of them changed. */
export function shapeOf(typeName: string, message: unknown, except: readonly Footprint[] = []): string {
  return exact(outside(messageType(typeName).toObject(copyMessage(typeName, message) as never, { longs: String, enums: String, bytes: String }), except));
}

/**
 * Whether `copy`, read back, holds exactly what `original` does with the
 * uuids a copy renames given their new ones, everywhere but `except`
 * (paths from the copied message): a copy made field for field, through
 * its encoding, so nothing it carries can go missing or change on the way.
 */
export function copyHolds(typeName: string, original: unknown, copy: unknown, uuids: readonly [string, string][], except: readonly Footprint[] = []): boolean {
  if (!original || !copy) return false;
  const type = messageType(typeName);
  const expected = copyMessage(typeName, original);
  renameUuids(expected, renamedBy(uuids));
  const plain = (message: unknown) => outside(type.toObject(message as never, { longs: String, enums: String, bytes: String }), except);
  return exact(plain(expected)) === exact(plain(copy));
}

// --- Planning from a request ---

/** A new uuid for each of `uuids`, cased as it is, `first` first. */
export const renaming = (first: string, uuids: readonly string[]): [string, string][] =>
  [first, ...uuids.filter((u) => !sameUuid(u, first))].map((uuid) => [uuid, caseLike(uuid, crypto.randomUUID())]);

/** The configured macro a request names, by name or uuid: exactly one, with a uuid. */
export function configuredMacro(request: StructureRequest, name: string, macros: readonly ConfiguredMacro[] | undefined): ConfiguredMacro {
  if (!macros?.length) throw new StructureError("noMacroList", request);
  const targets = macros.filter((m) => m.name === name || sameUuid(m.uuid, name));
  if (targets.length > 1) throw new StructureError("ambiguousMacro", request);
  if (!targets[0]?.uuid) throw new StructureError("unknownMacro", request);
  return targets[0];
}

/** The collection a slide records a configured macro in: the one it recorded before (`was`), if the macro is in it too, or else the first it is in. */
export function collectionFor(request: StructureRequest, macro: ConfiguredMacro, was: string | undefined): MacroRef["collection"] {
  const ref = macro.collectionRefs?.find((c) => sameUuid(c.uuid, was)) ?? macro.collectionRefs?.find((c) => c.uuid);
  if (!ref?.uuid) throw new StructureError("macroCollection", request);
  return { uuid: caseLike(was, ref.uuid), name: ref.name };
}

// --- A slide copied, as it is or with words of its own ---

/** The slide a copy is made from. */
const originalOf = (change: SlideDuplicate | SlideAdd) => (change.kind === "addSlide" ? change.template.cueUuid : change.cueUuid);

/** Whether a copy still fits: its original is in a group, its new uuid is not taken, and where it goes is there. */
export const copyStale = (structure: PresentationStructure, change: SlideDuplicate | SlideAdd) =>
  fits(groupHolding(structure, originalOf(change)) >= 0 && !structure.slides.some((s) => sameUuid(s.cueUuid, change.uuids[0][1])) && placeable(structure, change.to));

/** The copy on the structure: its original's slide, under its new uuid, where it goes. */
export function expectCopy(out: PresentationStructure, change: SlideDuplicate | SlideAdd): void {
  const source = out.slides.find((s) => s.cueUuid === originalOf(change))!;
  const cueUuid = change.uuids[0][1];
  placeCue(out.groups[groupIndexOf(out, change.to.groupUuid)].cues, cueUuid, change.to);
  reorder(out, { ...structuredClone(source), cueUuid });
}

/** The copy in a decoded message: its original's cue, field for field, after it in `cues`, and placed in its group. */
export function copySlide(raw: RawDoc, change: SlideDuplicate | SlideAdd): void {
  const doc = raw as Json;
  const source = cueIn(raw, originalOf(change));
  // The copy gives a new uuid to exactly what was planned: anything else of its own would be shared with the original.
  if (!sameUuids(ownUuids(source), change.uuids)) throw new StaleChange("stale");
  const copy = copyMessage("rv.data.Cue", source);
  renameUuids(copy, renamedBy(change.uuids));
  doc.cues.splice(doc.cues.indexOf(source) + 1, 0, copy);
  putCue(raw, messageType("rv.data.UUID").fromObject({ string: change.uuids[0][1] }), change.to);
}

/** A copy's footprint: the new cue, and the group it is put in. */
export const copyFootprint = (change: SlideDuplicate | SlideAdd, at: FootprintContext): Footprint[] => [
  at.cue(change.uuids[0][1]),
  [...at.group(change.to.groupUuid), "cue_identifiers"],
];

/** Whether the copy, read back, is its original as that now reads, renamed, everywhere but `except`. */
export const copyReadsBack = (after: RawDoc, change: SlideDuplicate | SlideAdd, except: readonly Footprint[] = []) =>
  copyHolds("rv.data.Cue", cueIn(after, originalOf(change)), cueIn(after, change.uuids[0][1]), change.uuids, except);
