import type { ConfiguredMacro } from "./configuration";
import type { RawDoc } from "./decode";
import { EditError, planLineEdits, type LineChange, type LineFix } from "./fixes";
import { readPresentation, type PresentationDoc, type TextBox } from "./presentation";
import { hasLineControl } from "./rtf-edit";
import {
  canonical,
  caseLike,
  groupIndexOf,
  groupSlides,
  lookOf,
  ownUuids,
  readStructure,
  referencedElsewhere,
  sameUuid,
  StructureError,
  uuidOf,
  type GroupLink,
  type GroupLook,
  type MacroRef,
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
 * each one checked against the presentation as it reads and against the
 * others of the plan, and said as the change `structure-apply.ts` makes
 * and checks. `structure.ts` says what each kind of change is.
 */

/** A new uuid for each of `uuids`, cased as it is, `first` first. */
const renaming = (first: string, uuids: readonly string[]): [string, string][] =>
  [first, ...uuids.filter((u) => !sameUuid(u, first))].map((uuid) => [uuid, caseLike(uuid, crypto.randomUUID())]);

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
 * already has with its uuid, name and macro replaced.
 *
 * A slide is moved or copied into a group, before a slide of that group or
 * at its end, or removed. Every slide and group is named by uuid, so the
 * changes can be chosen in any combination: a slide is moved or removed by
 * one change at most, and no change places a slide beside one another
 * moves or removes. A group is dropped only if the plan's other changes
 * leave it empty, and from every arrangement too.
 */
export function planStructure(
  raw: RawDoc,
  requests: readonly StructureRequest[],
  config: StructureConfiguration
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

  const planned: (StructureChange | undefined)[] = requests.map((request): StructureChange | undefined => {
    switch (request.kind) {
      case "renameGroup": {
        const group = structure.groups[request.groupIndex];
        if (!group || !doc.cue_groups?.[request.groupIndex]?.group) throw new StructureError("noSuchGroup", request);
        once(`group:${request.groupIndex}`, request);
        if (request.name.trim() === "" || hasLineControl(request.name)) throw new StructureError("badName", request);
        const before: GroupLook = lookOf(doc.cue_groups[request.groupIndex].group);
        const after = request.look ? { name: request.name, ...structuredClone(request.look) } : lookNamed(request, before, config);
        if (canonical(before) === canonical(after)) throw new StructureError("unchanged", request);
        // Which configured group each tie is to, where it records only a uuid.
        const nameOf = (link: GroupLink | undefined) => (link?.uuid && !link.name ? config.groups?.find((g) => sameUuid(g.uuid, link.uuid))?.name : undefined);
        const configured = { ...(nameOf(before.link) && { before: nameOf(before.link) }), ...(nameOf(after.link) && { after: nameOf(after.link) }) };
        return {
          kind: "renameGroup",
          groupIndex: request.groupIndex,
          groupUuid: group.uuid,
          slides: groupSlides(structure, request.groupIndex),
          before,
          after,
          ...(request.look && { restored: true as const }),
          ...(Object.keys(configured).length > 0 && { configured }),
        };
      }

      case "swapMacro": {
        const slide = slideOf(request);
        // By the name a slide's macros are listed under, which falls back to the action's own as `readPresentation` does.
        const matching = slide.macros.filter((m) => (m.name || m.actionName) === request.from || sameUuid(m.uuid, request.from));
        if (matching.length === 0) throw new StructureError("noSuchMacro", request);
        if (matching.length > 1) throw new StructureError("ambiguousMacro", request);
        const old = matching[0];
        if (!cueOf(slide.cueUuid)?.actions?.[old.actionIndex]?.macro?.identification) throw new StructureError("noIdentification", request);
        once(`macro:${request.slideIndex}:${old.actionIndex}`, request);
        const target = configuredMacro(request, request.to, config);
        if (sameUuid(target.uuid, old.uuid) && target.name === old.name) throw new StructureError("unchanged", request);
        const collection = old.collection && collectionFor(request, target, old.collection.uuid);
        const { actionIndex, enabled: _enabled, ...before } = old;
        return {
          kind: "swapMacro",
          slideIndex: request.slideIndex,
          cueUuid: slide.cueUuid,
          actionIndex,
          macroIndex: slide.macros.indexOf(old),
          groupName: groupName(slide),
          before,
          after: {
            uuid: caseLike(old.uuid, target.uuid!),
            name: target.name,
            ...(collection && { collection }),
            // ProPresenter names a macro's action after the macro; one renamed by hand keeps its own name.
            actionName: old.actionName === old.name ? target.name : old.actionName,
          },
        };
      }

      case "addMacro": {
        const slide = slideOf(request);
        const target = configuredMacro(request, request.macro, config);
        once(`add:${request.slideIndex}:${target.uuid!.toLowerCase()}`, request);
        if (slide.macros.some((m) => sameUuid(m.uuid, target.uuid))) throw new StructureError("unchanged", request);
        // The shape to copy: an action triggering this macro already, or else the first macro action there is.
        const candidates = structure.slides.flatMap((s, slideIndex) =>
          s.macros.filter((m) => cueOf(s.cueUuid ?? "")?.actions?.[m.actionIndex]?.macro?.identification).map((m) => ({ slideIndex, cueUuid: s.cueUuid!, m }))
        );
        const template = candidates.find(({ m }) => sameUuid(m.uuid, target.uuid)) ?? candidates[0];
        if (!template) throw new StructureError("noTemplate", request);
        const templateAction = cueOf(template.cueUuid).actions[template.m.actionIndex];
        const own = uuidOf(templateAction.uuid);
        if (!own) throw new StructureError("noUuid", request);
        const collection = template.m.collection && collectionFor(request, target, template.m.collection.uuid);
        return {
          kind: "addMacro",
          slideIndex: request.slideIndex,
          cueUuid: slide.cueUuid,
          groupName: groupName(slide),
          actionIndex: cueOf(slide.cueUuid)?.actions?.length ?? 0,
          uuids: renaming(own, ownUuids(templateAction)),
          macro: {
            uuid: caseLike(template.m.uuid, target.uuid!),
            name: target.name,
            ...(collection && { collection }),
            actionName: target.name,
          },
          template: { slideIndex: template.slideIndex, cueUuid: template.cueUuid, actionIndex: template.m.actionIndex },
        };
      }

      case "addSlide": {
        moving(request);
        const slide = slideOf({ ...request, slideIndex: request.like });
        const at = structure.groups[slide.groupIndex!];
        if (!at.uuid) throw new StructureError("noUuid", request);
        if (request.lines.length === 0 || request.lines.some(hasLineControl)) throw new StructureError("badText", request);
        presentation ??= readPresentation(raw);
        // The box holding its words, not a placeholder before it: the one the new words replace.
        const boxes = presentation.textBoxes.filter((b) => b.slideIndex === request.like);
        const box = boxes.find((b) => b.lines.some((line) => line.text.trim() !== "")) ?? boxes[0];
        if (!box) throw new StructureError("noTextBox", request);
        let fixes: LineFix[];
        try {
          fixes = planLineEdits(presentation, linesTo(box, request.lines));
        } catch (e) {
          throw e instanceof EditError ? new StructureError("slideText", request) : e;
        }
        return {
          kind: "addSlide",
          template: { slideIndex: request.like, cueUuid: slide.cueUuid, boxIndex: box.boxIndex },
          uuids: renaming(slide.cueUuid, ownUuids(cueOf(slide.cueUuid))),
          lines: [...request.lines],
          fixes,
          to: placeOf(request, slide, request.like),
          groupName: at.name || undefined,
        };
      }

      case "moveSlide":
      case "duplicateSlide": {
        moving(request);
        const slide = slideOf(request);
        const at = structure.groups[slide.groupIndex!];
        if (!at.uuid) throw new StructureError("noUuid", request);
        const to = placeOf(request, slide, request.slideIndex);
        if (request.kind === "duplicateSlide") {
          const uuids = renaming(slide.cueUuid, ownUuids(cueOf(slide.cueUuid)));
          return {
            kind: "duplicateSlide",
            slideIndex: request.slideIndex,
            cueUuid: slide.cueUuid,
            groupName: at.name || undefined,
            uuids,
            to,
          };
        }
        once(`slide:${slide.cueUuid}`, request);
        const next = at.cues[at.cues.indexOf(slide.cueUuid) + 1];
        if (sameUuid(to.groupUuid, at.uuid) && (to.beforeCue === next || to.beforeCue === slide.cueUuid)) throw new StructureError("unchanged", request);
        const nextSlide = next === undefined ? undefined : structure.slides.findIndex((s) => s.cueUuid === next);
        return {
          kind: "moveSlide",
          slideIndex: request.slideIndex,
          cueUuid: slide.cueUuid,
          from: {
            groupIndex: slide.groupIndex!,
            groupUuid: at.uuid,
            groupName: at.name,
            ...(next !== undefined && { beforeCue: next, beforeSlide: nextSlide }),
          },
          to,
        };
      }

      case "removeSlide": {
        moving(request);
        const slide = slideOf(request);
        const at = structure.groups[slide.groupIndex!];
        if (!at.uuid) throw new StructureError("noUuid", request);
        once(`slide:${slide.cueUuid}`, request);
        // Another slide pointing at it would be left pointing at nothing.
        if (referencedElsewhere(raw, slide.cueUuid, [cueOf(slide.cueUuid), doc.cue_groups])) throw new StructureError("referenced", request);
        return {
          kind: "removeSlide",
          slideIndex: request.slideIndex,
          cueUuid: slide.cueUuid,
          groupIndex: slide.groupIndex!,
          groupUuid: at.uuid,
          groupName: at.name,
          lines: readPresentation(raw)
            .textBoxes.filter((box) => box.slideIndex === request.slideIndex)
            .flatMap((box) => box.lines.map((line) => line.text)),
          macros: slide.macros.map((m) => m.name || m.actionName),
        };
      }

      case "dropGroup":
        // Planned once the rest are, against what they leave.
        moving(request);
        if (!structure.groups[request.groupIndex]) throw new StructureError("noSuchGroup", request);
        if (!structure.groups[request.groupIndex].uuid) throw new StructureError("noUuid", request);
        once(`drop:${request.groupIndex}`, request);
        // Named anywhere but its own entry and the arrangements, which the drop takes it out of: left naming nothing.
        if (
          referencedElsewhere(raw, structure.groups[request.groupIndex].uuid!, [
            doc.cue_groups[request.groupIndex],
            ...(doc.arrangements ?? []).map((a: any) => a.group_identifiers),
          ])
        ) {
          throw new StructureError("referenced", request);
        }
        return undefined;
    }
  });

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
  // A macro added goes after the slide's last action, wherever another change to its macros leaves it: one such change to a slide.
  const macrosChanged = planned.flatMap((c) => (c?.kind === "addMacro" || c?.kind === "swapMacro" ? [c.cueUuid] : []));
  for (const [i, change] of planned.entries()) {
    const conflict = () => new StructureError("conflict", requests[i]);
    if (!change) continue;
    const anchor = (change.kind === "moveSlide" || change.kind === "duplicateSlide" || change.kind === "addSlide") && (change.to.beforeCue ?? change.to.afterCue);
    if (anchor && (moved.has(anchor) || removed.has(anchor))) {
      // Unless it is the slide itself, moved within its own group: refused as unchanged above.
      throw conflict();
    }
    if ((change.kind === "swapMacro" || change.kind === "addMacro" || change.kind === "duplicateSlide") && removed.has(change.cueUuid)) throw conflict();
    if (change.kind === "addSlide" && removed.has(change.template.cueUuid)) throw conflict();
    if (change.kind === "addMacro" && copied.has(change.cueUuid)) throw conflict();
    if (change.kind === "swapMacro" && templates.has(change.cueUuid)) throw conflict();
    if (change.kind === "addMacro" && macrosChanged.filter((c) => c === change.cueUuid).length > 1) throw conflict();
    if (change.kind === "renameGroup" && dropped.has(change.groupIndex)) throw conflict();
  }

  // A group dropped must be left empty by the rest; planned against the structure they leave.
  const rest = planned.filter((c): c is StructureChange => c !== undefined);
  const left = requests.some((r) => r.kind === "dropGroup") ? expectStructure(structure, rest) : structure;
  return planned.map((change, i): StructureChange => {
    if (change) return change;
    const request = requests[i] as Extract<StructureRequest, { kind: "dropGroup" }>;
    const group = structure.groups[request.groupIndex];
    if (left.groups[groupIndexOf(left, group.uuid!)].cues.length > 0) throw new StructureError("notEmpty", request);
    return {
      kind: "dropGroup",
      groupIndex: request.groupIndex,
      groupUuid: group.uuid!,
      name: group.name,
      leftBy: group.cues.filter((c): c is string => c !== undefined),
      slides: groupSlides(structure, request.groupIndex),
      arrangements: structure.arrangements.flatMap((arrangement, index) => {
        const positions = arrangement.groups.flatMap((g, p) => (sameUuid(g, group.uuid) ? [p] : []));
        return positions.length ? [{ index, name: arrangement.name, positions }] : [];
      }),
    };
  });
}

/**
 * What a group renamed to `request.name` looks like: the colour of the
 * configured group of that name, or its own; tied to that group if it was
 * tied to one, and to none if no configured group has the name.
 */
function lookNamed(request: Extract<StructureRequest, { kind: "renameGroup" }>, before: GroupLook, config: StructureConfiguration): GroupLook {
  // Without the list, a rename cannot know whether the name brings a colour or a tie, and would cut a tie it should move.
  if (!config.groups?.length) throw new StructureError("noGroupList", request);
  const named = config.groups.filter((g) => g.name === request.name);
  if (named.length > 1) throw new StructureError("ambiguousGroup", request);
  const configured = named[0];
  if (before.link && configured && !configured.uuid) throw new StructureError("groupTie", request);
  const color = configured?.rgba ?? before.color;
  const link = before.link && configured?.uuid ? { uuid: caseLike(before.link.uuid, configured.uuid), name: configured.name } : undefined;
  return { name: request.name, ...(color && { color }), ...(link && { link }) };
}

/**
 * The line edits that make a box read `lines`: its lines replaced in order,
 * those it has more of taken from its start rather than its end, which
 * would leave the last line's break with nothing after it, and those it has
 * fewer of added after its last.
 */
function linesTo(box: TextBox, lines: readonly string[]): LineChange[] {
  const have = box.lines.map((line) => line.text);
  const extra = Math.max(0, have.length - lines.length);
  const changes: LineChange[] = [];
  for (let i = 0; i < extra; i++) changes.push({ boxIndex: box.boxIndex, lineIndex: i, text: null });
  for (let i = extra; i < have.length; i++) {
    const text = lines[i - extra];
    if (text !== have[i]) changes.push({ boxIndex: box.boxIndex, lineIndex: i, text });
  }
  for (const text of lines.slice(have.length)) changes.push({ boxIndex: box.boxIndex, lineIndex: have.length - 1, text, insert: "after" });
  return changes;
}

/** The configured macro a request names, by name or uuid: exactly one, with a uuid. */
function configuredMacro(request: StructureRequest, name: string, config: StructureConfiguration): ConfiguredMacro {
  if (!config.macros?.length) throw new StructureError("noMacroList", request);
  const targets = config.macros.filter((m) => m.name === name || sameUuid(m.uuid, name));
  if (targets.length > 1) throw new StructureError("ambiguousMacro", request);
  if (!targets[0]?.uuid) throw new StructureError("unknownMacro", request);
  return targets[0];
}

/** The collection a slide records a configured macro in: the one it recorded before (`was`), if the macro is in it too, or else the first it is in. */
function collectionFor(request: StructureRequest, macro: ConfiguredMacro, was: string | undefined): MacroRef["collection"] {
  const ref = macro.collectionRefs?.find((c) => sameUuid(c.uuid, was)) ?? macro.collectionRefs?.find((c) => c.uuid);
  if (!ref?.uuid) throw new StructureError("macroCollection", request);
  return { uuid: caseLike(was, ref.uuid), name: ref.name };
}

