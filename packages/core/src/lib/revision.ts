/**
 * Who made a revision of a ProPresenter 22 presentation, as a person would
 * put it: what `packages/node/src/workspace-revisions.ts` works out from a
 * Loro change, and what the desktop app's page words (`history.by` in the
 * dictionaries).
 */
export type RevisionAuthor =
  /**
   * ProPresenter 22's upgrade importing the old file: no time at all. Its
   * peer, `1`, was otherwise seen only running ProPresenter's migrations,
   * which name themselves; anything else it made, with a time and no
   * message, would be put down to another computer like any other peer.
   */
  | "upgrade"
  /** ProPresenter itself, naming what it did: a migration, media attached. */
  | "propresenter"
  /** This app's write path, which names itself. */
  | "presenterGarage"
  /** A person at ProPresenter on this computer, whose peer this computer's ProPresenter uses. */
  | "thisComputer"
  /** A person at ProPresenter on another computer. Nothing in a workspace names which. */
  | "otherComputer";
