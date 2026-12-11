import { cueNode, treePlace } from "../database-structure";
import { plannedPlace } from "../planned-change";
import { groupHolding, groupIndexOf, sameUuid, StructureError, type SlideMove } from "../structure";
import type { StructureKind } from "../edit";
import { besideSlide, fits, inGroup, placeable, placeCue, putCue, reorder, takeCue } from "./shared";

/** A slide moved to another group, or to another place in its own. */
export const moveSlide: StructureKind<SlideMove> = {
  phase: 1,

  resolve(request, { structure, once, slideOf, moving, placeOf }) {
    moving(request);
    const slide = slideOf(request);
    const at = structure.groups[slide.groupIndex!];
    if (!at.uuid) throw new StructureError("noUuid", request);
    const to = placeOf(request, slide, request.slideIndex);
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
  },

  stale: (structure, change) => fits(inGroup(structure, change.cueUuid, change.from.groupUuid) && placeable(structure, change.to, change.cueUuid)),

  expect(out, change) {
    const from = out.groups[groupHolding(out, change.cueUuid)].cues;
    from.splice(from.indexOf(change.cueUuid), 1);
    placeCue(out.groups[groupIndexOf(out, change.to.groupUuid)].cues, change.cueUuid, change.to);
    reorder(out);
  },

  toMessage(raw, change) {
    putCue(raw, takeCue(raw, change.cueUuid), change.to);
  },

  toLoro: (change, { root }) => ({ values: [], ops: [{ op: "moveNode", node: cueNode(root, change.cueUuid).id, ...treePlace(root, change.to) }] }),

  view: (n, change) => ({ n, kind: "moveSlide", slideIndex: change.slideIndex, from: plannedPlace(change.from), to: plannedPlace(change.to) }),

  slides: (change) => [change.slideIndex, ...besideSlide(change.to)],

  footprint: (change, at) => [
    [...at.group(change.from.groupUuid), "cue_identifiers"],
    [...at.group(change.to.groupUuid), "cue_identifiers"],
  ],
};
