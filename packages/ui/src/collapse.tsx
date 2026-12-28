import { useId, type ReactNode } from "react";
import type { ChangeSaid } from "@presenter-garage/core/lib/change-words";
import { useI18n } from "./i18n";

/**
 * Folding a long list of songs, and a change's details, away from sight, as
 * the review page and the web app's findings both do. Only what is shown
 * changes: a tick, a note, anything a person chose, is the caller's state
 * and is neither read nor touched here, so a change in a folded song is
 * still sent. Every song starts open, so that nothing is out of sight unless
 * the person put it there, and where it is folded its heading still says
 * how many changes it holds and how many are ticked. Nothing is kept across
 * a reload: what is folded is how a person reads the page this time, not a
 * choice. Which are folded is `useFolded()`'s (`folded.ts`), apart so that
 * this file holds only components.
 */

/** "Collapse all" and "Expand all", for every song at once. */
export function FoldAllButtons({ onFold, onOpen }: { onFold: () => void; onOpen: () => void }) {
  const { t } = useI18n();
  return (
    <>
      <button type="button" className="btn" onClick={onFold}>
        {t.collapse.collapseAll}
      </button>
      <button type="button" className="btn" onClick={onOpen}>
        {t.collapse.expandAll}
      </button>
    </>
  );
}

/**
 * A song's heading as the button that folds and opens it, and below it,
 * unless folded, its body. What is said beside the name -- how many
 * changes, how many ticked -- stays in sight either way.
 */
export function FoldableSong({
  heading: Heading,
  name,
  counts,
  folded,
  onToggle,
  children,
}: {
  heading: "h2" | "h3";
  name: ReactNode;
  counts?: ReactNode;
  folded: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const body = useId();
  // The counts beside the heading rather than in it, so that it is named by the song alone.
  return (
    <>
      <div className="song-head">
        <Heading>
          <button type="button" className="song-toggle" aria-expanded={!folded} aria-controls={body} onClick={onToggle}>
            {name}
          </button>
        </Heading>
        {counts}
      </div>
      <div id={body} hidden={folded}>
        {children}
      </div>
    </>
  );
}

/**
 * A change in a line, then anything shown with it (`children`: a name as
 * it is and as it would be, say), and where there is more to it, a "?"
 * beside the line that opens the rest under it. The "?" is there whenever a change has
 * details: folding them is fine, hiding that there are some is not.
 */
export function ChangeText({ said, children }: { said: ChangeSaid; children?: ReactNode }) {
  const { t } = useI18n();
  return (
    <div className="change-said">
      {said.summary}
      {children}
      {said.details && said.details.length > 0 && (
        <details className="change-details">
          <summary aria-label={t.review.details} title={t.review.details}>
            ?
          </summary>
          <ul>
            {said.details.map((part, i) => (
              <li key={i}>{part}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
