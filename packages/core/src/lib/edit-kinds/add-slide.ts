import { EditError, planLineEdits, type LineChange, type LineFix } from "../fixes";
import { copySlideOps } from "../database-copy";
import { hasLineControl } from "../rtf-edit";
import { inGroup, plannedPlace } from "../planned-change";
import type { TextBox } from "../presentation";
import { ownUuids, StructureError, type SlideAdd } from "../structure";
import type { StructureKind } from "../edit";
import { besideSlide, copyFootprint, copyReadsBack, copySlide, copyStale, expectCopy, renaming } from "./shared";

/**
 * A new slide with its own words: a copy of a slide the presentation has,
 * one of its text boxes given the words. Made as a copy is; its words are
 * written into the copy once it is there (`writeNewSlides()`).
 */
export const addSlide: StructureKind<SlideAdd> = {
  phase: 1,

  resolve(request, { structure, presentation, cueOf, slideOf, moving, placeOf }) {
    moving(request);
    const slide = slideOf({ ...request, slideIndex: request.like });
    const at = structure.groups[slide.groupIndex!];
    if (!at.uuid) throw new StructureError("noUuid", request);
    if (request.lines.length === 0 || request.lines.some(hasLineControl)) throw new StructureError("badText", request);
    const read = presentation();
    // The box holding its words, not a placeholder before it: the one the new words replace.
    const boxes = read.textBoxes.filter((b) => b.slideIndex === request.like);
    const box = boxes.find((b) => b.lines.some((line) => line.text.trim() !== "")) ?? boxes[0];
    if (!box) throw new StructureError("noTextBox", request);
    let fixes: LineFix[];
    try {
      fixes = planLineEdits(read, linesTo(box, request.lines));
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
  },

  stale: copyStale,
  expect: expectCopy,
  toMessage: copySlide,

  toLoro(change, { root, message, boxWords }) {
    // The new slide's box as its own edits leave its template's, every range set where they put it.
    return { values: [], ops: copySlideOps(root, message, change, boxWords(change.template.boxIndex, change.fixes)) };
  },

  view: (n, change) => ({
    n,
    kind: "addSlide",
    like: change.template.slideIndex,
    ...inGroup(change.groupName),
    lines: change.lines,
    // What the template's box reads, which the new slide's does not: the lines its edits replace or take out.
    was: [...new Set(change.fixes.filter((fix) => !fix.insert).map((fix) => fix.before))],
    // None of them, but lines put beside them: the box keeps its own and gains these.
    ...(change.fixes.length > 0 && change.fixes.every((fix) => fix.insert) && { adds: change.fixes.flatMap((fix) => (fix.after === null ? [] : [fix.after])) }),
    to: plannedPlace(change.to),
  }),

  slides: (change) => [change.template.slideIndex, ...besideSlide(change.to).filter((i) => i !== change.template.slideIndex)],

  footprint: copyFootprint,

  // Its template, renamed, but for the box given the words, whose text and ranges the lines and ranges read back.
  check(_before, after, change, at) {
    const text = at.text(change.template.boxIndex);
    if (!text) return false;
    const inCue = text.slice(2);
    return copyReadsBack(after, change, [[...inCue, "rtf_data"], [...inCue, "attributes", "custom_attributes", "*", "range"]]);
  },
};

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
