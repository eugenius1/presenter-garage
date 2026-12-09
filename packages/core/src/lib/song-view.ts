/**
 * A song as a person sees it on screen, and two versions of one laid side
 * by side: the shapes the comparison's report draws (`packages/node/src/commands`)
 * and the desktop app's revision history draws too. Types only, here in
 * `core` so the page, which cannot import `node`, draws exactly what the
 * shell worked out.
 */

export interface Slide {
  /** Every line of every text box that shows something, padding above and below each box left out. */
  lines: string[];
  /** The macros the slide triggers, by name; one switched off on the slide is marked `(off)`. */
  macros: string[];
}

export interface Group {
  /** Exactly as the file names it, a non-breaking space included; empty for slides no group holds. */
  name: string;
  slides: Slide[];
}

/**
 * Text as it is drawn: a plain string, or one in a one-element array where it
 * differs from the other side. `["\n"]` ends a line the other side does not
 * break there; no line holds a line break of its own, so it cannot be text.
 */
export type Run = string | [string];

export interface SlideView {
  macros: Run[];
  lines: Run[][];
  /** Set where this slide ends and the other side's carries on: the words are split across slides differently. */
  split?: true;
}

export interface GroupView {
  name: Run;
  slides: SlideView[];
}

/** One row of the side-by-side view; a side is absent where it has no group to set against the other's. */
export interface Row {
  a?: GroupView;
  b?: GroupView;
}
