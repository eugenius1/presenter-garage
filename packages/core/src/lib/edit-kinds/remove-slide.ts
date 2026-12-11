import { FixError } from "../fixes";
import { cueKey, cueNode, mentions } from "../database-structure";
import { readPresentation } from "../presentation";
import { groupHolding, referencedElsewhere, StaleChange, StructureError, type SlideRemoval } from "../structure";
import type { StructureKind } from "../edit";
import { cueIn, fits, inGroup, reorder, takeCue } from "./shared";

/** A slide taken out of the presentation, and out of its group. */
export const removeSlide: StructureKind<SlideRemoval> = {
  phase: 1,

  resolve(request, { raw, structure, cueOf, once, slideOf, moving }) {
    moving(request);
    const slide = slideOf(request);
    const at = structure.groups[slide.groupIndex!];
    if (!at.uuid) throw new StructureError("noUuid", request);
    once(`slide:${slide.cueUuid}`, request);
    // Another slide pointing at it would be left pointing at nothing.
    if (referencedElsewhere(raw, slide.cueUuid, [cueOf(slide.cueUuid), (raw as any).cue_groups])) throw new StructureError("referenced", request);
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
  },

  stale: (structure, change) => fits(inGroup(structure, change.cueUuid, change.groupUuid)),

  expect(out, change) {
    const from = out.groups[groupHolding(out, change.cueUuid)].cues;
    from.splice(from.indexOf(change.cueUuid), 1);
    reorder(out);
  },

  toMessage(raw, change) {
    const doc = raw as any;
    // Checked again on the message as it is now: something may have come to point at it since the plan.
    const cue = cueIn(raw, change.cueUuid);
    if (referencedElsewhere(raw, change.cueUuid, [cue, doc.cue_groups])) throw new StaleChange("stale");
    takeCue(raw, change.cueUuid);
    doc.cues.splice(doc.cues.indexOf(cue), 1);
  },

  toLoro(change, { root }) {
    const key = cueKey(root, change.cueUuid);
    if (key === undefined) throw new FixError("documentShape");
    // Named anywhere but by itself and its node, even in what the conversion leaves out: taken out, it would leave that naming nothing.
    const { cues, cue_group_placements: _tree, ...rest } = root;
    if (mentions(rest, change.cueUuid) || Object.entries(cues).some(([k, cue]) => k !== key && mentions(cue, change.cueUuid))) {
      throw new FixError("lossy");
    }
    return {
      values: [],
      ops: [
        { op: "deleteNode", node: cueNode(root, change.cueUuid).id },
        { op: "deleteEntry", path: ["cues"], key },
      ],
    };
  },

  view: (n, change) => ({ n, kind: "removeSlide", slideIndex: change.slideIndex, group: change.groupName, lines: change.lines, macros: change.macros }),

  slides: (change) => [change.slideIndex],

  footprint: (change, at) => [at.cue(change.cueUuid), [...at.group(change.groupUuid), "cue_identifiers"]],
};
