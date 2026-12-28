import type { FileRefusal } from "./outcomes";
import type { ChangesShown, ShownChange } from "./change-view";
import type { Destination } from "./change-words";
import type { Marked } from "./word-diff";
import type { PlaylistChangeView } from "./playlist-view";

/**
 * What a review page is sent, or its read-only snapshot holds: every
 * change, each among the slides around it as they read when the plan was
 * made, with the person's choices and what earlier applies did. No words:
 * the page says each change from core's dictionaries in the browser's
 * language (`change-words.ts`), as the confirmation form does in the
 * person's.
 *
 * Types only, as `desktop.ts` is, so the MCP server that builds this
 * (`packages/mcp/src/review-view.ts`) and the page that draws it
 * (`packages/ui/src/review/`) agree on one contract without the page
 * importing anything that needs Node.
 */

/** The longest note kept: one line, said in a sentence or two. */
export const MAX_NOTE = 500;

/**
 * One change, ready to say and draw. A line's text has the whitespace that
 * matters made visible, and a changed line comes with each side in pieces,
 * marked where it differs (`lineMarks()`), which spell that text exactly.
 */
export type ViewChange = Exclude<ShownChange, { kind: "line" }> | (Extract<ShownChange, { kind: "line" }> & { marks?: { before: Marked[]; after: Marked[] } });

/** A presentation by name only: the snapshot is for sending to someone, and its path would say where the workspace is, and whose. */
export interface ViewFile extends ChangesShown {
  name: string;
  changes: ViewChange[];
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
  reason?: FileRefusal;
  /** The system's own words on why, after the app's sentence for `reason`; never in the snapshot, where they could name a backup's path. */
  detail?: string;
  /** Written, and its playlist entries could not follow it: said beside `reason`. */
  entriesBroken?: true;
}

/**
 * A run stopped between renaming or moving songs and writing the playlist
 * entries following them, in the review's workspace (#189), as the page
 * offers it: song by song, finish or put back, each with the entries
 * finishing it writes, paths inside the workspace; or, where its files no
 * longer match its record, what was found, with nothing to choose. Named by
 * its journal's hash, which the page sends back with what is chosen. Never
 * in the snapshot: it is about the workspace, not the review.
 */
export type RecoveryView =
  | {
      kind: "open";
      journal: string;
      songs: { n: number; from: string; to: string; entries: PlaylistChangeView[] }[];
      /** The run's playlist changes that follow none of its songs, never written. */
      others?: number;
      chosen: Record<string, "finish" | "putBack">;
    }
  /** `backup`: the stopped run's backup folder, outside the workspace, where its files can be recovered by hand. */
  | { kind: "mismatch"; journal: string; backup: string; why: { path: string; how: "changed" | "gone" | "both" }[] };

export interface ReviewData {
  files: ViewFile[];
  recovery?: RecoveryView;
  /**
   * What the person is told before a write: what it goes into, one to each
   * root; whether a Cloud workspace is written, and a database, which
   * ProPresenter must be quit for.
   */
  writing: { to: Destination[]; cloud: boolean; database: boolean; playlists?: boolean };
  /** The plan's changes to ProPresenter's playlists, each said by `playlistWords()` in the page's language. */
  playlists?: { changes: PlaylistChangeView[] };
  choices: Record<string, Choice>;
  /** Changes an apply wrote. */
  written: number[];
  /** Changes in a presentation an apply wrote, which only a new plan can make. */
  needNewPlan: number[];
  /** Changes written, among `written`, whose presentation or playlists did not read back as written: said so beside each, never as plainly written. */
  unread?: number[];
  /**
   * Every apply, `pending` for one whose outcome is not saved: `running`
   * while it is under way, `unsaved` once it is not, when nothing more can
   * be applied from the review.
   */
  runs: {
    at: string;
    files: ViewRunFile[];
    pending?: "running" | "elsewhere" | "unsaved";
    lock?: { pid: number; at: string };
    /** For an outcome not saved: what the plan writes, so the page names what it may have written. */
    writes?: "presentations" | "playlists" | "both";
  }[];
}

/** What `review.html` holds: the review as it stood, and when. */
export interface ReviewSnapshot {
  review: ReviewData;
  at: string;
}
