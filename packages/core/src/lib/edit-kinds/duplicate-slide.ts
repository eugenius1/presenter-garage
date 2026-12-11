import { copySlideOps } from "../database-copy";
import { inGroup, plannedPlace } from "../planned-change";
import { ownUuids, StructureError, type SlideDuplicate } from "../structure";
import type { StructureKind } from "../edit";
import { besideSlide, copyFootprint, copyReadsBack, copySlide, copyStale, expectCopy, renaming } from "./shared";

/** A copy of a slide put in a group, the original left where it is. */
export const duplicateSlide: StructureKind<SlideDuplicate> = {
  phase: 1,

  resolve(request, { structure, cueOf, slideOf, moving, placeOf }) {
    moving(request);
    const slide = slideOf(request);
    const at = structure.groups[slide.groupIndex!];
    if (!at.uuid) throw new StructureError("noUuid", request);
    const to = placeOf(request, slide, request.slideIndex);
    return {
      kind: "duplicateSlide",
      slideIndex: request.slideIndex,
      cueUuid: slide.cueUuid,
      groupName: at.name || undefined,
      uuids: renaming(slide.cueUuid, ownUuids(cueOf(slide.cueUuid))),
      to,
    };
  },

  stale: copyStale,
  expect: expectCopy,
  toMessage: copySlide,
  toLoro: (change, { root, message }) => ({ values: [], ops: copySlideOps(root, message, change) }),

  view: (n, change) => ({ n, kind: "duplicateSlide", slideIndex: change.slideIndex, ...inGroup(change.groupName), to: plannedPlace(change.to) }),

  slides: (change) => [change.slideIndex, ...besideSlide(change.to)],

  footprint: copyFootprint,

  // The copy is its original, as any other change to it leaves it, with uuids of its own: every field, not only what the structure reads.
  check: (_before, after, change) => copyReadsBack(after, change),
};
