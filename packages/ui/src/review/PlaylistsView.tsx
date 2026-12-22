import { useMemo } from "react";
import type { Choice, ReviewData } from "@presenter-garage/core/lib/review-data";
import type { PlaylistChangeView } from "@presenter-garage/core/lib/playlist-view";
import { playlistWords } from "@presenter-garage/core/lib/playlist-words";
import { useI18n } from "../i18n";
import { ChangeText, FoldableSong } from "../collapse";
import { Row } from "./row";

/**
 * A plan's changes to ProPresenter's playlists on the review page: each
 * with its tick box and note, but an entry following a song renamed or
 * moved, whose box shows that change's choice, locked, with no note, said in the page's language as the
 * confirmation form says it, its playlist as it is and as it would be
 * behind the "?" beside it, under a heading that folds them away and still
 * says how many there are and how many are chosen.
 */
export function PlaylistsView({
  changes,
  choices,
  data,
  readOnly,
  disabled,
  folded,
  onFold,
  onTick,
  onNote,
}: {
  changes: PlaylistChangeView[];
  choices: Record<string, Choice>;
  data: ReviewData;
  readOnly: boolean;
  disabled: boolean;
  folded: boolean;
  onFold: () => void;
  onTick: (ns: readonly number[], ticked: boolean) => void;
  onNote: (n: number, note: string) => void;
}) {
  const { t, plural, lang } = useI18n();
  const r = t.review;
  const words = useMemo(() => playlistWords(lang), [lang]);
  // Chosen by their own tick boxes: an entry following a song renamed or moved goes with that change, so is counted as it is.
  const ns = changes.filter(({ follows }) => follows === undefined).map(({ n }) => n);
  const chosen = changes.filter((view) => choices[view.follows ?? view.n]?.ticked).length;
  return (
    <section className="card finding">
      <FoldableSong
        heading="h2"
        name={t.playlistChange.atTop}
        counts={<span className="song-counts">{plural(r.chosen, changes.length, { chosen })}</span>}
        folded={folded}
        onToggle={onFold}
      >
        {!readOnly && ns.length > 0 && (
          <div className="review-actions">
            <button type="button" className="btn" disabled={disabled} onClick={() => onTick(ns, true)}>
              {t.playlistChange.selectAll}
            </button>
            <button type="button" className="btn" disabled={disabled} onClick={() => onTick(ns, false)}>
              {t.playlistChange.deselectAll}
            </button>
          </div>
        )}
        <ul className="rows">
          {changes.map((view) => (
            <Row
              key={view.n}
              n={view.n}
              where={words.where(view)}
              choice={choices[view.follows ?? view.n] ?? { ticked: false }}
              written={data.written.includes(view.n)}
              unread={data.unread?.includes(view.n)}
              needNewPlan={data.needNewPlan.includes(view.n)}
              follows={view.follows}
              readOnly={readOnly}
              disabled={disabled}
              onTick={onTick}
              onNote={onNote}
            >
              <ChangeText said={words.said(view)} />
            </Row>
          ))}
        </ul>
      </FoldableSong>
    </section>
  );
}
