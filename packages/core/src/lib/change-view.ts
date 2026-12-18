import type { PlannedChange } from "./planned-change";
import type { SlideMacro } from "./presentation";
import { placeAmongSlides, type ContextSlide } from "./slide-context";

/**
 * A planned change shown among the slides around it, as every surface that
 * asks a person to choose one shows it: the confirmation form, the review
 * page, and whatever comes next. Structured and ready to show, with no
 * words in it: `change-words.ts` says it in the reader's language,
 * `change-text.ts` draws it as plain text, and `packages/ui` draws it in
 * React. Display only: nothing here decides which changes are offered,
 * which are chosen, or what is written.
 */

/**
 * What a line's change does to one styling range on it, kept only where
 * the range changes: one that stays on the whole line as before says
 * nothing a person needs. A line added is all new, so its styling is. The
 * attribute is named as ProPresenter's Text inspector names it, which is
 * its own vocabulary and stays untranslated.
 */
export type StylingNote =
  /** On `before`, then on `after`; either can be "" for none of the line. */
  | { kind: "moves"; attribute: string; before: string; after: string }
  /** On `before`, which goes with the line removed. */
  | { kind: "goes"; attribute: string; before: string }
  /** On the whole of a line added, taken from the line beside it. */
  | { kind: "likeBeside"; attribute: string }
  /** On `after` of a line added, where that is not the whole of it. */
  | { kind: "added"; attribute: string; after: string }
  /** Formatting that ran past the end of the box, cut back to it: nothing visible changes. */
  | { kind: "cutBack" };

/** A line changed, removed or added, as a person is shown it. */
export interface LineChange {
  n: number;
  kind: "line";
  slideIndex: number;
  group?: string;
  boxIndex: number;
  lineIndex: number;
  /** Set for a line added on this side of the line named. */
  insert?: "before" | "after";
  /** The line as it reads now, or for an added line, the line it goes beside. */
  before: string;
  /** What it would read; null for a line removed. */
  after: string | null;
  styling?: StylingNote[];
}

/** Any change of a plan, as a person is shown it. */
export type ShownChange = LineChange | PlannedChange;

/**
 * What a structural change does to a slide shown around it, marked on that
 * slide: its group renamed or dropped, one of its macros swapped, a macro
 * added, the slide moved, copied or removed, or another slide landing
 * beside it.
 */
export type SlideMark =
  | { n: number; kind: "group" }
  | { n: number; kind: "groupDropped" }
  | { n: number; kind: "macro"; index: number }
  | { n: number; kind: "macroAdded"; name: string }
  | { n: number; kind: "moves"; group: string }
  | { n: number; kind: "copied" }
  | { n: number; kind: "removed" }
  | { n: number; kind: "restyled"; style: string }
  | {
      n: number;
      kind: "lands";
      /** The slide moved or copied here, or a new slide's lines. */
      what: { kind: "moved" | "copy"; slideIndex: number } | { kind: "new"; lines: string[] };
      side: "before" | "after" | "end";
      group: string;
    };

/** One slide of a run: its heading, then its lines in order, each a line to read or a change in its place. */
export interface ShownSlide {
  slideIndex: number;
  /** Exactly as the file names it, a non-breaking space included. */
  group?: string;
  macros: SlideMacro[];
  /** Whether a change is on it, which sets it apart from the slides only there to read. */
  holds: boolean;
  /** A line only to read, or change `n` in its place: a line in the line's, one added beside it, a structural change at the top. */
  entries: ({ text: string; boxIndex: number } | { n: number })[];
  marks: SlideMark[];
}

/** A file's changes among the slides around them. */
export interface ChangesShown {
  /** Slides that follow one another, each run one stretch of context. */
  runs: ShownSlide[][];
  /** Changes with no slide around them to show them on: shown on their own, never left off. */
  stray: number[];
}

/** The most slides a person can ask to see either side of a change. */
export const MAX_CONTEXT_SLIDES = 5;

/** The slides a change is on: a line's slide, or every slide a structural change holds, as `editSlides()` gives them. */
export interface ChangeOnSlides {
  change: ShownChange;
  slides: readonly number[];
}

/**
 * `changes` among the slides around them, `radius` either side, from
 * `context`, the slides kept with the plan (cut at least as wide). Every
 * change comes back exactly once, in a run or in `stray`.
 */
export function showChanges(changes: readonly ChangeOnSlides[], context: readonly ContextSlide[], radius: number): ChangesShown {
  type Item = { n: number; slideIndex: number; boxIndex?: number; lineIndex?: number; insert?: "before" | "after"; slides: readonly number[] };
  const items = changes.map(({ change, slides }): Item =>
    change.kind === "line"
      ? { n: change.n, slideIndex: change.slideIndex, boxIndex: change.boxIndex, lineIndex: change.lineIndex, insert: change.insert, slides }
      : { n: change.n, slideIndex: slides[0] ?? -1, slides }
  );
  const structural = changes.flatMap(({ change }) => (change.kind === "line" ? [] : [change]));
  // The plan does not keep the slide count; the context it does keep was cut by the same windows.
  const { runs, stray } = placeAmongSlides(items, context, Number.MAX_SAFE_INTEGER, (item) => item.slides, radius);
  return {
    runs: runs.map((run) =>
      run.map((slide): ShownSlide => ({
        slideIndex: slide.slideIndex,
        ...(slide.groupName !== undefined && { group: slide.groupName }),
        macros: slide.macros,
        holds: slide.holds,
        entries: slide.items.map((entry) => ("item" in entry ? { n: entry.item.n } : { text: entry.line.text, boxIndex: entry.line.boxIndex })),
        marks: structural.flatMap((change) => marksOn(slide.slideIndex, change)),
      }))
    ),
    stray: stray.map(({ n }) => n),
  };
}

/** What `change` does to slide `at`, or puts beside it. */
function marksOn(at: number, change: PlannedChange): SlideMark[] {
  const { n } = change;
  const lands = (what: Extract<SlideMark, { kind: "lands" }>["what"], to: { group: string; beforeSlide?: number; afterSlide?: number; lastSlide?: number }): SlideMark[] => {
    const side = to.beforeSlide === at ? "before" : to.afterSlide === at ? "after" : to.beforeSlide === undefined && to.lastSlide === at ? "end" : undefined;
    return side ? [{ n, kind: "lands", what, side, group: to.group }] : [];
  };
  switch (change.kind) {
    case "renameGroup":
      return change.slides.includes(at) ? [{ n, kind: "group" }] : [];
    case "dropGroup":
      return change.slides.includes(at) ? [{ n, kind: "groupDropped" }] : [];
    case "swapMacro":
    case "removeMacro":
      return change.slideIndex === at ? [{ n, kind: "macro", index: change.macroIndex }] : [];
    case "addMacro":
      return change.slideIndex === at ? [{ n, kind: "macroAdded", name: change.macro }] : [];
    case "moveSlide":
      return [...(change.slideIndex === at ? [{ n, kind: "moves" as const, group: change.to.group }] : []), ...lands({ kind: "moved", slideIndex: change.slideIndex }, change.to)];
    case "duplicateSlide":
      return [...(change.slideIndex === at ? [{ n, kind: "copied" as const }] : []), ...lands({ kind: "copy", slideIndex: change.slideIndex }, change.to)];
    case "addSlide":
      return lands({ kind: "new", lines: change.lines }, change.to);
    case "removeSlide":
      return change.slideIndex === at ? [{ n, kind: "removed" }] : [];
    case "applyStyle":
      return change.slideIndex === at ? [{ n, kind: "restyled", style: change.style }] : [];
    // On no slide: shown on its own.
    case "renamePresentation":
    case "movePresentation":
      return [];
  }
}
