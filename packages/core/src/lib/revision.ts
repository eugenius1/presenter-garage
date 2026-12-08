/**
 * Who made a revision of a ProPresenter 22 presentation, as a person would
 * put it: what `packages/node/src/workspace-revisions.ts` works out from a
 * Loro change, and what the desktop app's page words (`history.by` in the
 * dictionaries).
 */
export type RevisionAuthor =
  /** ProPresenter 22's upgrade importing the old file: no time at all. */
  | "upgrade"
  /**
   * ProPresenter making a new presentation: its first content, by peer 1 as
   * the upgrade's is, but with a time. Peer 1 is no computer's own.
   */
  | "created"
  /** ProPresenter itself, naming what it did: a migration, media attached. */
  | "propresenter"
  /** This app's write path, which names itself. */
  | "presenterGarage"
  /** A person at ProPresenter on this computer, whose peer this computer's ProPresenter uses. */
  | "thisComputer"
  /** A person at ProPresenter on another computer. Nothing in a workspace names which. */
  | "otherComputer";
