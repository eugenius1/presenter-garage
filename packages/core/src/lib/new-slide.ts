import { AttributeRangeError } from "./ranges";
import { FixError, presentationRanges, spliceBoxes } from "./fixes";
import type { RawDoc } from "./decode";
import { textBoxAddresses, writeTextBoxes, type AttributeRange, type PresentationDoc } from "./presentation";
import type { SlideAdd, StructureChange } from "./structure";

/**
 * A new slide's words in a `.pro` file (`SlideAdd`): its template's box as
 * the slide's own edits would leave it, worked out by the same splice and
 * range move as any edit (`spliceBoxes()`, `presentationRanges()`), then
 * written into the slide once `applyStructure()` has made it, by its box's
 * place in the new cue. `applyFixes()` in `fixes.ts` calls both, and reads
 * the result back against them.
 */

/** A new slide's box as its words leave it: its RTF, its ranges moved with them, and where in its cue the box is. */
export interface NewWords {
  rtf: string;
  ranges: AttributeRange[];
  actionIndex: number;
  elementIndex: number;
}

/**
 * What each new slide's box becomes: its template's box with the slide's
 * own edits in, worked out as any edited box is, from the file as read
 * before anything is written. Throws as `spliceBoxes()` and `presentationRanges()` do.
 */
export function newSlideWords(raw: RawDoc, before: PresentationDoc, changes: readonly StructureChange[]): Map<SlideAdd, NewWords> {
  const out = new Map<SlideAdd, NewWords>();
  const addresses = new Map(textBoxAddresses(raw).map((a) => [a.boxIndex, a]));
  for (const change of changes) {
    if (change.kind !== "addSlide") continue;
    const { boxIndex } = change.template;
    const box = before.textBoxes.find((b) => b.boxIndex === boxIndex);
    const address = addresses.get(boxIndex);
    if (!box || address?.cueUuid !== change.template.cueUuid) throw new FixError("stale");
    let ranges;
    try {
      ranges = presentationRanges(raw, before, change.fixes);
    } catch (e) {
      if (e instanceof AttributeRangeError) throw new FixError("attributeRanges");
      throw e;
    }
    out.set(change, {
      rtf: spliceBoxes(before, change.fixes, "folder").get(boxIndex) ?? box.rtf,
      ranges: ranges.moved.get(boxIndex) ?? ranges.before.get(boxIndex) ?? [],
      actionIndex: address.actionIndex,
      elementIndex: address.elementIndex,
    });
  }
  return out;
}

/** Each new slide's words, into its box once the slide is made: the box at its template box's place in the new cue. */
export function writeNewSlides(raw: RawDoc, words: ReadonlyMap<SlideAdd, NewWords>): void {
  if (words.size === 0) return;
  const now = textBoxAddresses(raw);
  const replacements = new Map<number, string>();
  const ranges = new Map<number, AttributeRange[]>();
  for (const [change, word] of words) {
    const box = now.find((a) => a.cueUuid === change.uuids[0][1] && a.actionIndex === word.actionIndex && a.elementIndex === word.elementIndex);
    if (!box) throw new FixError("verifyFailed");
    replacements.set(box.boxIndex, word.rtf);
    ranges.set(box.boxIndex, word.ranges);
  }
  writeTextBoxes(raw, replacements, ranges);
}
