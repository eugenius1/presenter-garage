/**
 * A duplicate set as marking it shows the person (`markDuplicates`): every
 * copy of the song, the one kept included, by name and library, and how each
 * compares with the kept one, as find_duplicates compares copies (`copyOf()`
 * in `packages/node/src/commands/duplicates.ts`, given the kept copy as its
 * reference). Carried beside each copy's rename, said and never written, so
 * the person sees what they would lose before ticking it.
 */

/** What two copies with the same words differ in, as find_duplicates names it. */
export type CopyLayout = "spelling" | "lineBreaks" | "slides" | "groupBreaks" | "groupNames" | "macros";

export interface MarkedCopy {
  /** The file's name, without its extension. */
  name: string;
  /** The library it is in, where it is in one. */
  library?: string;
  /**
   * Against the kept copy: `kept` for that copy; `identical` in its text,
   * groups and macros (fonts and backgrounds are not compared);
   * `sameWords` in the same order, differing in `differs`; `reordered`, the
   * same groups in another order; or `variant`, its words differing.
   */
  likeness: "kept" | "identical" | "sameWords" | "reordered" | "variant";
  /** For `reordered` and `variant`: how alike, 0 to 1. */
  similarity?: number;
  /** For `sameWords`. */
  differs?: CopyLayout[];
  /** For `reordered` and `variant`: where its groups differ from the kept copy's, by name. */
  groups?: { extra: string[]; missing: string[]; changed: string[]; order: boolean };
  /** For a `variant`: lines this copy has and the kept one has not, as first written, up to 20. */
  onlyHere?: string[];
  /** The playlists that play it, where it is not renamed because they do, or already carries the mark: their names. */
  playlists?: string[];
  /** Where it is not renamed because its name already carries the mark. */
  alreadyMarked?: true;
  /** The copy this rename is for. */
  self?: true;
}

/** The set's copies, the kept one first. */
export interface MarkedSet {
  copies: MarkedCopy[];
}
