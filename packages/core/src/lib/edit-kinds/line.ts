import type { LineFix } from "../fixes";
import type { EditKind } from "../edit";

/**
 * A line of text changed, removed or added, addressed by box and line. Its
 * planning, splicing and read-back are `fixes.ts`'s, and its ranges
 * `ranges.ts`'s: the lines of one box are one splice, so the writers take
 * them together rather than through the per-edit methods structural kinds
 * have.
 */
export const line: EditKind<LineFix> = {
  slides: (fix) => [fix.slideIndex],

  // Its box's RTF, and where each of its attributes' ranges is; every other part of the attributes stays as it was.
  footprint(fix, at) {
    const text = at.text(fix.boxIndex);
    return text ? [[...text, "rtf_data"], [...text, "attributes", "custom_attributes", "*", "range"]] : [];
  },
};
