import { groupBy } from "./collections";
import { messageType, type RawDoc } from "./decode";
import type { PresentationDoc } from "./presentation";
import {
  canonical,
  groupHolding,
  groupIndexOf,
  inOrder,
  ownUuids,
  referencedElsewhere,
  renamedBy,
  sameUuid,
  sameUuids,
  StaleChange,
  uuidOf,
  type MacroRef,
  type PresentationStructure,
  type SlideAdd,
  type SlidePlace,
  type StructureChange,
  type StructureSlide,
} from "./structure";
import type { Rgba } from "./configuration";

/**
 * Making structural changes, and saying what they should leave: on the
 * structure, for guard 4 to compare the result with (`expectStructure`),
 * and on a decoded `.pro` message (`applyStructure`). A ProPresenter 22
 * document is changed in its own terms instead, by `workspace-structure.ts`,
 * and compared with the same expectation.
 */

/**
 * Why a change does not describe the structure as it reads, or undefined
 * when it does: what was planned against is still there, and where a slide
 * goes, the group and the slide it goes before are.
 */
function staleness(structure: PresentationStructure, change: StructureChange): StaleChange["reason"] | undefined {
  const fits = (ok: boolean) => (ok ? undefined : "stale");
  /** The group is there, and the slide to go before is in it: not the slide moved itself, which a copy can go before. */
  const placeable = (place: SlidePlace, moving?: string) => {
    const group = structure.groups[groupIndexOf(structure, place.groupUuid)];
    const anchor = place.beforeCue ?? place.afterCue;
    return !!group && (anchor === undefined || (anchor !== moving && group.cues.includes(anchor)));
  };
  const inGroup = (cueUuid: string, groupUuid: string) => sameUuid(structure.groups[groupHolding(structure, cueUuid)]?.uuid, groupUuid);
  switch (change.kind) {
    case "renameGroup": {
      const group = structure.groups[change.groupIndex];
      if (!group || group.uuid !== change.groupUuid) return "stale";
      const { uuid: _uuid, cues: _cues, ...look } = group;
      return fits(canonical(look) === canonical(change.before));
    }
    case "swapMacro": {
      const slide = structure.slides[change.slideIndex];
      const macro = slide?.cueUuid === change.cueUuid ? slide.macros.find((m) => m.actionIndex === change.actionIndex) : undefined;
      if (!macro) return "stale";
      const { actionIndex: _actionIndex, enabled: _enabled, ...ref } = macro;
      return fits(canonical(ref) === canonical(change.before));
    }
    case "addMacro": {
      const slide = structure.slides[change.slideIndex];
      return fits(slide?.cueUuid === change.cueUuid && !slide.macros.some((m) => sameUuid(m.uuid, change.macro.uuid) || m.actionIndex >= change.actionIndex));
    }
    case "moveSlide":
      return fits(inGroup(change.cueUuid, change.from.groupUuid) && placeable(change.to, change.cueUuid));
    case "duplicateSlide":
    case "addSlide": {
      const original = change.kind === "addSlide" ? change.template.cueUuid : change.cueUuid;
      return fits(
        groupHolding(structure, original) >= 0 && !structure.slides.some((s) => sameUuid(s.cueUuid, change.uuids[0][1])) && placeable(change.to)
      );
    }
    case "removeSlide":
      return fits(inGroup(change.cueUuid, change.groupUuid));
    case "dropGroup": {
      const group = structure.groups[groupIndexOf(structure, change.groupUuid)];
      if (!group) return "stale";
      if (group.cues.length === 0) return undefined;
      // Still holding only slides the plan took out: one of those changes was left out.
      return group.cues.every((c) => c !== undefined && change.leftBy.includes(c)) ? "needsChange" : "stale";
    }
  }
}

/** Whether the change still describes the presentation as it reads now. */
export const isCurrent = (structure: PresentationStructure, change: StructureChange): boolean => staleness(structure, change) === undefined;

/**
 * The structure as it should read once the changes are in, everything else
 * exactly as it was. The changes are made in their order (`inOrder`), each
 * checked against the structure those before it leave: throws `StaleChange`
 * for one that no longer fits.
 */
export function expectStructure(structure: PresentationStructure, changes: readonly StructureChange[]): PresentationStructure {
  const out: PresentationStructure = structuredClone(structure);
  for (const change of inOrder(changes)) {
    const stale = staleness(out, change);
    if (stale) throw new StaleChange(stale);
    expectOne(out, change);
  }
  return out;
}

/** Put a slide into a group's list of slides, before the slide named or at the end. */
function placeCue(cues: (string | undefined)[], cueUuid: string, place: SlidePlace): void {
  const at = place.beforeCue !== undefined ? cues.indexOf(place.beforeCue) : place.afterCue !== undefined ? cues.indexOf(place.afterCue) + 1 : cues.length;
  cues.splice(at, 0, cueUuid);
}

/** The slides in the order the groups now give them, each with its group's new place. */
function reorder(out: PresentationStructure, extra?: StructureSlide): void {
  const byCue = new Map(out.slides.map((s) => [s.cueUuid, s]));
  if (extra) byCue.set(extra.cueUuid, extra);
  out.slides = out.groups.flatMap((group, groupIndex) => group.cues.flatMap((c) => (byCue.has(c) ? [{ ...byCue.get(c)!, groupIndex }] : [])));
}

function expectOne(out: PresentationStructure, change: StructureChange): void {
  switch (change.kind) {
    case "renameGroup": {
      const { uuid, cues } = out.groups[change.groupIndex];
      out.groups[change.groupIndex] = { uuid, ...structuredClone(change.after), cues };
      return;
    }
    case "swapMacro": {
      const macros = out.slides[change.slideIndex].macros;
      const at = macros.findIndex((m) => m.actionIndex === change.actionIndex);
      macros[at] = { actionIndex: change.actionIndex, ...structuredClone(change.after), enabled: macros[at].enabled };
      return;
    }
    case "addMacro":
      out.slides[change.slideIndex].macros.push({ actionIndex: change.actionIndex, ...structuredClone(change.macro), enabled: true });
      return;
    case "moveSlide": {
      const from = out.groups[groupHolding(out, change.cueUuid)].cues;
      from.splice(from.indexOf(change.cueUuid), 1);
      placeCue(out.groups[groupIndexOf(out, change.to.groupUuid)].cues, change.cueUuid, change.to);
      return reorder(out);
    }
    case "duplicateSlide":
    case "addSlide": {
      const source = out.slides.find((s) => s.cueUuid === (change.kind === "addSlide" ? change.template.cueUuid : change.cueUuid))!;
      const cueUuid = change.uuids[0][1];
      placeCue(out.groups[groupIndexOf(out, change.to.groupUuid)].cues, cueUuid, change.to);
      return reorder(out, { ...structuredClone(source), cueUuid });
    }
    case "removeSlide": {
      const from = out.groups[groupHolding(out, change.cueUuid)].cues;
      from.splice(from.indexOf(change.cueUuid), 1);
      return reorder(out);
    }
    case "dropGroup": {
      out.groups.splice(groupIndexOf(out, change.groupUuid), 1);
      for (const arrangement of out.arrangements) arrangement.groups = arrangement.groups.filter((g) => !sameUuid(g, change.groupUuid));
      return reorder(out);
    }
  }
}

/**
 * Where each slide of the structure the changes leave comes from: its place
 * in `before`, or for a copy, the place of the slide it copies. For reading
 * every line of every box back against what it held.
 */
export function slideSources(before: PresentationStructure, after: PresentationStructure, changes: readonly StructureChange[]): number[] {
  const copyOf = new Map(
    changes.flatMap((c) =>
      c.kind === "duplicateSlide" ? [[c.uuids[0][1], c.cueUuid] as const] : c.kind === "addSlide" ? [[c.uuids[0][1], c.template.cueUuid] as const] : []
    )
  );
  const at = new Map(before.slides.map((s, i) => [s.cueUuid, i]));
  return after.slides.map((s) => at.get(copyOf.get(s.cueUuid ?? "") ?? s.cueUuid) ?? -1);
}

const sameColor = (a: Rgba | undefined, b: Rgba | undefined) => canonical(a) === canonical(b);

/** A copy of a message, by its type, through its own encoding: every field, unknown to the copy's prototype or not, carried. */
function copyMessage(typeName: string, message: unknown): any {
  const type = messageType(typeName);
  return type.decode(type.encode(message as never).finish());
}

/**
 * Make the changes in a decoded message, leaving every other field as it
 * is, in their order (`inOrder`). The caller has checked each fits the
 * structure (`expectStructure`), and reads the result back against it.
 * Throws `StaleChange` where the message itself no longer holds what a
 * change was planned against, beyond what the structure says: the uuids of
 * a slide copied, the action a macro is added after, the action copied.
 */
export function applyStructure(raw: RawDoc, changes: readonly StructureChange[]): void {
  const doc = raw as any;
  const Color = messageType("rv.data.Color");
  const UUID = messageType("rv.data.UUID");
  const cueOf = (uuid: string) => doc.cues.find((c: any) => uuidOf(c?.uuid) === uuid);
  const groupOf = (uuid: string) => doc.cue_groups.find((g: any) => sameUuid(uuidOf(g?.group?.uuid), uuid));
  const takeCue = (cueUuid: string) => {
    for (const entry of doc.cue_groups) {
      const at = (entry.cue_identifiers ?? []).findIndex((id: any) => uuidOf(id) === cueUuid);
      if (at >= 0) return entry.cue_identifiers.splice(at, 1)[0];
    }
    throw new StaleChange("stale");
  };
  const put = (identifier: any, place: SlidePlace) => {
    const list = (groupOf(place.groupUuid).cue_identifiers ??= []);
    const find = (cue: string) => list.findIndex((id: any) => uuidOf(id) === cue);
    const at = place.beforeCue !== undefined ? find(place.beforeCue) : place.afterCue !== undefined ? find(place.afterCue) + 1 : list.length;
    list.splice(at, 0, identifier);
  };

  for (const change of inOrder(changes)) {
    switch (change.kind) {
      case "renameGroup": {
        const group = doc.cue_groups[change.groupIndex].group;
        group.name = change.after.name;
        if (change.after.color && !sameColor(change.after.color, change.before.color)) group.color = Color.fromObject(change.after.color);
        else if (!change.after.color) delete group.color;
        if (change.after.link) {
          group.application_group_identifier = change.after.link.uuid ? UUID.fromObject({ string: change.after.link.uuid }) : null;
          group.application_group_name = change.after.link.name ?? "";
        } else if (change.before.link) {
          delete group.application_group_identifier;
          delete group.application_group_name;
        }
        break;
      }
      case "swapMacro": {
        const action = cueOf(change.cueUuid).actions[change.actionIndex];
        setMacro(action, change.after, UUID);
        action.name = change.after.actionName;
        break;
      }
      case "addMacro": {
        const cue = cueOf(change.cueUuid);
        const template = cueOf(change.template.cueUuid)?.actions?.[change.template.actionIndex];
        if ((cue.actions?.length ?? 0) !== change.actionIndex || !template?.macro?.identification) throw new StaleChange("stale");
        if (!sameUuids(ownUuids(template), change.uuids)) throw new StaleChange("stale");
        const action = copyMessage("rv.data.Action", template);
        renameUuids(action, renamedBy(change.uuids), UUID.ctor);
        action.name = change.macro.actionName;
        action.isEnabled = true;
        setMacro(action, change.macro, UUID);
        (cue.actions ??= []).push(action);
        break;
      }
      case "moveSlide":
        put(takeCue(change.cueUuid), change.to);
        break;
      case "duplicateSlide":
      case "addSlide": {
        // A new slide's words are written into it once it is made (`applyFixes()`), by its box's place in the file then.
        const source = cueOf(change.kind === "addSlide" ? change.template.cueUuid : change.cueUuid);
        // The copy gives a new uuid to exactly what was planned: anything else of its own would be shared with the original.
        if (!sameUuids(ownUuids(source), change.uuids)) throw new StaleChange("stale");
        const copy = copyMessage("rv.data.Cue", source);
        renameUuids(copy, renamedBy(change.uuids), UUID.ctor);
        doc.cues.splice(doc.cues.indexOf(source) + 1, 0, copy);
        put(UUID.fromObject({ string: change.uuids[0][1] }), change.to);
        break;
      }
      case "removeSlide": {
        // Checked again on the message as it is now: something may have come to point at it since the plan.
        const cue = cueOf(change.cueUuid);
        if (referencedElsewhere(raw, change.cueUuid, [cue, doc.cue_groups])) throw new StaleChange("stale");
        takeCue(change.cueUuid);
        doc.cues.splice(doc.cues.indexOf(cue), 1);
        break;
      }
      case "dropGroup":
        if (referencedElsewhere(raw, change.groupUuid, [groupOf(change.groupUuid), ...(doc.arrangements ?? []).map((a: any) => a.group_identifiers)])) {
          throw new StaleChange("stale");
        }
        doc.cue_groups.splice(doc.cue_groups.indexOf(groupOf(change.groupUuid)), 1);
        for (const arrangement of doc.arrangements ?? []) {
          arrangement.group_identifiers = (arrangement.group_identifiers ?? []).filter((id: any) => !sameUuid(uuidOf(id), change.groupUuid));
        }
        break;
    }
  }
}

/** Record `macro` in an action's macro identification, and its collection where the slide records one. */
function setMacro(action: any, macro: MacroRef, UUID: ReturnType<typeof messageType>): void {
  const id = action.macro.identification;
  id.parameter_uuid = UUID.fromObject({ string: macro.uuid });
  id.parameter_name = macro.name;
  if (macro.collection) {
    id.parent_collection.parameter_uuid = UUID.fromObject({ string: macro.collection.uuid });
    id.parent_collection.parameter_name = macro.collection.name;
  }
}

/** Give every uuid in a copied message that `renamed` maps its new one, wherever it stands: as the copy's own, or referred to. */
function renameUuids(message: unknown, renamed: ReadonlyMap<string, string>, UUID: Function): void {
  const visit = (value: any): void => {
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


/**
 * Where each slide comes from once the changes are in, by its place before
 * them, when a change moves, copies or removes a slide; undefined when every
 * slide stays where it was.
 */
export function reordered(
  before: PresentationStructure,
  after: PresentationStructure,
  changes: readonly StructureChange[]
): number[] | undefined {
  const moves = changes.some((c) => c.kind === "moveSlide" || c.kind === "duplicateSlide" || c.kind === "addSlide" || c.kind === "removeSlide");
  return moves ? slideSources(before, after, changes) : undefined;
}

/**
 * Where each text box comes from: by its place once the slides are in their
 * new order (`slides`, each the place a slide had before), the place of the
 * box of `before` it holds. Every box where it was when no slide moved.
 */
export function boxSources(before: PresentationDoc, slides?: readonly number[]): number[] {
  if (!slides) return before.textBoxes.map((box) => box.boxIndex);
  const bySlide = groupBy(before.textBoxes, (box) => String(box.slideIndex));
  return slides.flatMap((slide) => (bySlide.get(String(slide)) ?? []).map((box) => box.boxIndex));
}

/**
 * The boxes of the new slides once the changes are in, by their place then:
 * each the template box a new slide's words go into, with the change whose
 * edits make it read them. Every other box of a new slide reads as its
 * template's, as a copy's does. `slides` is what `reordered()` gives.
 */
export function addedBoxes(
  before: PresentationDoc,
  after: PresentationStructure,
  slides: readonly number[] | undefined,
  changes: readonly StructureChange[]
): Map<number, SlideAdd> {
  const out = new Map<number, SlideAdd>();
  const adds = new Map(changes.flatMap((c) => (c.kind === "addSlide" ? [[c.uuids[0][1], c] as const] : [])));
  if (!slides || adds.size === 0) return out;
  const bySlide = groupBy(before.textBoxes, (box) => String(box.slideIndex));
  let boxIndex = 0;
  for (const [i, source] of slides.entries()) {
    const add = adds.get(after.slides[i]?.cueUuid ?? "");
    for (const box of bySlide.get(String(source)) ?? []) {
      if (add && box.boxIndex === add.template.boxIndex) out.set(boxIndex, add);
      boxIndex++;
    }
  }
  return out;
}
