import { groupBy } from "./collections";
import type { RawDoc } from "./decode";
import { inOrder, kindOf } from "./edit";
import { FixError } from "./fixes";
import type { PresentationDoc } from "./presentation";
import { StaleChange, type PresentationStructure, type SlideAdd, type StructureChange } from "./structure";

/**
 * Making structural changes, and saying what they should leave: on the
 * structure, for guard 4 to compare the result with (`expectStructure`),
 * and on a decoded `.pro` message (`applyStructure`), each change by its
 * kind (`edit.ts`, `edit-kinds/`). A ProPresenter 22 document is changed
 * in its own terms instead, by each kind's `toLoro()`, and compared with
 * the same expectation.
 */

/**
 * The structure as it should read once the changes are in, everything else
 * exactly as it was. The changes are made in their order (`inOrder`), each
 * checked against the structure those before it leave: throws `StaleChange`
 * for one that no longer fits.
 */
export function expectStructure(structure: PresentationStructure, changes: readonly StructureChange[]): PresentationStructure {
  const out: PresentationStructure = structuredClone(structure);
  for (const change of inOrder(changes)) {
    const kind = kindOf(change);
    const stale = kind.stale(out, change);
    if (stale) throw new StaleChange(stale);
    kind.expect(out, change);
  }
  return out;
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

/**
 * Make the changes in a decoded message, leaving every other field as it
 * is, in their order (`inOrder`), each by its kind (`toMessage()`). The
 * caller has checked each fits the structure (`expectStructure`), and reads
 * the result back against it. Throws `StaleChange` where the message itself
 * no longer holds what a change was planned against, beyond what the
 * structure says: the uuids of a slide copied, the action a macro is added
 * after, the action copied.
 */
export function applyStructure(raw: RawDoc, changes: readonly StructureChange[]): void {
  for (const change of inOrder(changes)) kindOf(change).toMessage(raw, change);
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

/** Run a step of a structural change, saying a change that no longer fits as the refusal it is. */
export function structural<T>(step: () => T): T {
  try {
    return step();
  } catch (e) {
    if (e instanceof StaleChange) throw new FixError(e.reason);
    throw e;
  }
}
