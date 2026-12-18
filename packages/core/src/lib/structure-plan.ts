import type { RawDoc } from "./decode";
import { kinds, type PresentationFile, type ResolveContext } from "./edit";
import { readPresentation, type PresentationDoc } from "./presentation";
import {
  groupSlides,
  readStructure,
  StructureError,
  uuidOf,
  type PresentationStructure,
  type SlidePlace,
  type StructureChange,
  type StructureConfiguration,
  type StructureRequest,
  type StructureSlide,
} from "./structure";
import { expectStructure } from "./structure-apply";

/**
 * Planning structural changes from what a model or a person asked for:
 * each one planned by its kind (`resolve()` in `edit-kinds/`), checked
 * against the presentation as it reads, then against the others of the
 * plan here, where one change meets another. `structure.ts` says what each
 * kind of change is.
 */

/** Whether every slide is in exactly one group, once, and every group names only slides there are: what moving one needs. */
function placedOnce(structure: PresentationStructure): boolean {
  const placements = structure.groups.flatMap((g) => g.cues);
  const cues = structure.slides.map((s) => s.cueUuid);
  const uuids = structure.groups.flatMap((g) => (g.uuid ? [g.uuid.toLowerCase()] : []));
  return (
    placements.every(Boolean) &&
    new Set(placements).size === placements.length &&
    cues.every(Boolean) &&
    new Set(cues).size === cues.length &&
    placements.length === cues.length &&
    structure.slides.every((s) => s.groupIndex !== undefined) &&
    new Set(uuids).size === uuids.length
  );
}

/**
 * Plan structural changes, all or nothing, as `planLineEdits` plans text:
 * one change that cannot be planned refuses the lot. Throws `StructureError`.
 *
 * A group is renamed to exactly the name given, a non-breaking space kept.
 * When that is the name of a configured group, the group takes that group's
 * colour, and if it was tied to a configured group it is tied to that one
 * instead; when it is not, a tie it had is cut, since it would name a group
 * this one no longer is. A group's uuid never changes, so the arrangements,
 * which name groups by uuid, keep it wherever it was.
 *
 * A macro is swapped for a configured one: the slide records the new
 * macro's uuid and name, and the collection the configured list has it in
 * where the slide recorded one for the old macro. A macro is added as a new
 * action after the slide's last, a copy of a macro action the presentation
 * already has with its uuid, name and macro replaced; several to one slide
 * go one after another. A macro is taken off by taking its action out of
 * the slide, the others left as they are.
 *
 * A slide is moved or copied into a group, before a slide of that group or
 * at its end, or removed. Every slide and group is named by uuid, so the
 * changes can be chosen in any combination: a slide is moved or removed by
 * one change at most, and no change places a slide beside one another
 * moves or removes. A group is dropped only if the plan's other changes
 * leave it empty, and from every arrangement too.
 *
 * A presentation is renamed alone, with no other change to it, and only
 * where the planner says what its `file` is called now.
 */
export function planStructure(
  raw: RawDoc,
  requests: readonly StructureRequest[],
  config: StructureConfiguration,
  file?: PresentationFile
): StructureChange[] {
  const structure = readStructure(raw);
  const seen = new Set<string>();
  const once = (key: string, request: StructureRequest) => {
    if (seen.has(key)) throw new StructureError("duplicate", request);
    seen.add(key);
  };
  const doc = raw as any;
  let presentation: PresentationDoc | undefined;
  const cueOf = (uuid: string) => doc.cues?.find((c: any) => uuidOf(c?.uuid) === uuid);
  const groupName = (slide: StructureSlide) => (slide.groupIndex === undefined ? undefined : structure.groups[slide.groupIndex]?.name || undefined);
  const slideOf = (request: StructureRequest & { slideIndex: number }) => {
    const slide = structure.slides[request.slideIndex];
    if (!slide?.cueUuid) throw new StructureError("noSuchSlide", request);
    return slide as StructureSlide & { cueUuid: string };
  };
  const moving = (request: StructureRequest) => {
    if (!placedOnce(structure)) throw new StructureError("placement", request);
  };

  /** Where a slide moved or copied goes, from what was asked; a slide made from another, as a copy of it. */
  const placeOf = (
    request: Extract<StructureRequest, { kind: "moveSlide" | "duplicateSlide" | "addSlide" }>,
    slide: StructureSlide & { cueUuid: string },
    slideIndex: number
  ): SlidePlace => {
    let groupIndex = request.toGroup;
    let beforeCue: string | undefined;
    let beforeSlide: number | undefined;
    let afterCue: string | undefined;
    if (request.beforeSlide !== undefined) {
      const anchor = structure.slides[request.beforeSlide];
      if (!anchor?.cueUuid) throw new StructureError("noSuchSlide", request);
      if (groupIndex !== undefined && anchor.groupIndex !== groupIndex) throw new StructureError("noPlace", request);
      groupIndex = anchor.groupIndex;
      beforeCue = anchor.cueUuid;
      beforeSlide = request.beforeSlide;
    } else if (groupIndex === undefined) {
      if (request.kind === "moveSlide") throw new StructureError("noPlace", request);
      // A copy with no place given goes right after the slide it copies, wherever another change leaves the slide after it.
      groupIndex = slide.groupIndex!;
      afterCue = slide.cueUuid;
    }
    const group = structure.groups[groupIndex!];
    if (!group) throw new StructureError("noSuchGroup", request);
    if (!group.uuid) throw new StructureError("noUuid", request);
    const held = groupSlides(structure, groupIndex!);
    return {
      groupIndex: groupIndex!,
      groupUuid: group.uuid,
      groupName: group.name,
      ...(beforeCue !== undefined && { beforeCue, beforeSlide }),
      ...(afterCue !== undefined && { afterCue, afterSlide: slideIndex }),
      ...(beforeCue === undefined && afterCue === undefined && held.length > 0 && { afterSlide: held.at(-1) }),
    };
  };

  const at: ResolveContext = {
    raw,
    structure,
    config,
    ...(file && { file }),
    presentation: () => (presentation ??= readPresentation(raw)),
    cueOf,
    once,
    slideOf,
    groupName,
    moving,
    placeOf,
  };
  // Each by its kind; one planned only against what the rest leave (a group dropped) is finished below.
  const resolved = requests.map((request) => kinds()[request.kind].resolve(request as never, at));
  const planned = resolved.map((r) => (typeof r === "function" ? undefined : r));

  // What one change needs of a slide or group, no other change may move, remove or drop.
  const moved = new Set<string>();
  const removed = new Set<string>();
  const dropped = new Set<number>();
  for (const [i, change] of planned.entries()) {
    if (change?.kind === "moveSlide") moved.add(change.cueUuid);
    if (change?.kind === "removeSlide") removed.add(change.cueUuid);
    const request = requests[i];
    if (request.kind === "dropGroup") dropped.add(request.groupIndex);
  }
  const copied = new Set(planned.flatMap((c) => (c?.kind === "duplicateSlide" ? [c.cueUuid] : c?.kind === "addSlide" ? [c.template.cueUuid] : [])));
  // A new slide takes its template's macros, which it was chosen for: a swap on the template would change them under it.
  const templates = new Set(planned.flatMap((c) => (c?.kind === "addSlide" ? [c.template.cueUuid] : [])));
  // A macro added is not added where another change swaps one: the swap could make the slide trigger it already.
  const swapped = new Set(planned.flatMap((c) => (c?.kind === "swapMacro" ? [c.cueUuid] : [])));
  // Nor taken off where a swap puts the same macro: which of the two it means could not be told.
  const swappedTo = new Set(planned.flatMap((c) => (c?.kind === "swapMacro" && c.after.uuid ? [`${c.cueUuid}:${c.after.uuid.toLowerCase()}`] : [])));
  // A macro added is stored as another macro's action is, which must still be there to be read back against.
  const macroTemplates = new Set(planned.flatMap((c) => (c?.kind === "addMacro" ? [`${c.template.cueUuid}:${c.template.actionIndex}`] : [])));
  for (const [i, change] of planned.entries()) {
    const conflict = () => new StructureError("conflict", requests[i]);
    if (!change) continue;
    const anchor = (change.kind === "moveSlide" || change.kind === "duplicateSlide" || change.kind === "addSlide") && (change.to.beforeCue ?? change.to.afterCue);
    if (anchor && (moved.has(anchor) || removed.has(anchor))) {
      // Unless it is the slide itself, moved within its own group: refused as unchanged above.
      throw conflict();
    }
    const macros = change.kind === "swapMacro" || change.kind === "addMacro" || change.kind === "removeMacro";
    if ((macros || change.kind === "duplicateSlide") && removed.has(change.cueUuid)) throw conflict();
    if (change.kind === "addSlide" && removed.has(change.template.cueUuid)) throw conflict();
    if ((change.kind === "addMacro" || change.kind === "removeMacro") && copied.has(change.cueUuid)) throw conflict();
    if ((change.kind === "swapMacro" || change.kind === "removeMacro") && templates.has(change.cueUuid)) throw conflict();
    if (change.kind === "addMacro" && swapped.has(change.cueUuid)) throw conflict();
    if (change.kind === "removeMacro" && macroTemplates.has(`${change.cueUuid}:${change.actionIndex}`)) throw conflict();
    if (change.kind === "removeMacro" && change.macro.uuid && swappedTo.has(`${change.cueUuid}:${change.macro.uuid.toLowerCase()}`)) throw conflict();
    if (change.kind === "renameGroup" && dropped.has(change.groupIndex)) throw conflict();
  }
  // A restyle is made alone: it replaces the boxes the others' words and checks are addressed by.
  const restyles = requests.filter((r) => r.kind === "applyStyle").length;
  if (restyles > 0 && restyles < requests.length) throw new StructureError("restyleAlone", requests.find((r) => r.kind !== "applyStyle")!);
  // So is a rename: its file is written anew under its new name, and the write is that and nothing else.
  const rename = requests.find((r) => r.kind === "renamePresentation");
  if (rename && requests.length > 1) throw new StructureError("renameAlone", rename);
  // And a move, which writes the file anew in another library.
  const move = requests.find((r) => r.kind === "movePresentation");
  if (move && requests.length > 1) throw new StructureError("moveAlone", move);

  // A group dropped must be left empty by the rest; planned against the structure they leave.
  const rest = planned.filter((c): c is StructureChange => c !== undefined);
  const left = resolved.some((r) => typeof r === "function") ? expectStructure(structure, rest) : structure;
  return resolved.map((r) => (typeof r === "function" ? r(left) : r));
}
