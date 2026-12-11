import type { ApplyRefusal } from "./desktop";

/**
 * What a review page is sent, or its read-only snapshot holds: every change
 * in words, each among the slides around it as they read when the plan was
 * made, with the person's choices and what earlier applies did.
 *
 * Types only, as `desktop.ts` is, so the MCP server that builds this
 * (`packages/mcp/src/review-view.ts`) and the page that draws it
 * (`packages/ui/src/review/`) agree on one contract without the page
 * importing anything that needs Node.
 */

/** The longest note kept: one line, said in a sentence or two. */
export const MAX_NOTE = 500;

/** One change, ready to draw. A line's text has the whitespace that matters made visible. */
export type ViewChange =
  | {
      n: number;
      kind: "line";
      where: string;
      /** Null for an added line. */
      before: string | null;
      /** Null for a line removed. */
      after: string | null;
      insert?: "before" | "after";
      /** The line an added line goes beside, as it reads now. */
      beside?: string;
      styling?: string[];
    }
  | { n: number; kind: "structure"; where: string; said: string };

/** One line of a slide around the changes, or the change that stands in its place or beside it. */
export type ViewEntry = { text: string } | { n: number };

export interface ViewSlide {
  slideIndex: number;
  group: string;
  macros: string[];
  /** Whether a change is on it. */
  holds: boolean;
  entries: ViewEntry[];
}

/** A presentation by name only: the snapshot is for sending to someone, and its path would say where the workspace is, and whose. */
export interface ViewFile {
  name: string;
  changes: ViewChange[];
  /** Slides that follow one another, each run one stretch of context. */
  runs: ViewSlide[][];
  /** Changes with no slide around them to show them on: shown on their own, never left off. */
  stray: number[];
}

/** One change as the person left it: ticked or not, and why, in a line. */
export interface Choice {
  ticked: boolean;
  note?: string;
}

/** What one apply did to one presentation. */
export interface ViewRunFile {
  name: string;
  written: boolean;
  reason?: ApplyRefusal;
  /** Why, in words: the system's own, or for the snapshot the app's sentence alone. */
  detail?: string;
}

export interface ReviewData {
  title: string;
  files: ViewFile[];
  /** Said before a write: that a Cloud workspace is Cloud, and to close ProPresenter. Empty when there is nothing to say. */
  warning: string;
  choices: Record<string, Choice>;
  /** Changes an apply wrote. */
  written: number[];
  /** Changes in a presentation an apply wrote, which only a new plan can make. */
  needNewPlan: number[];
  runs: { at: string; files: ViewRunFile[] }[];
}

/** What `review.html` holds: the review as it stood, and when. */
export interface ReviewSnapshot {
  review: ReviewData;
  at: string;
}
