import { useMemo } from "react";
import type { Choice, ReviewData } from "@presenter-garage/core/lib/review-data";
import type { PlaylistChangeView } from "@presenter-garage/core/lib/playlist-view";
import { playlistWords } from "@presenter-garage/core/lib/playlist-words";
import { useI18n } from "../i18n";
import { lineMarks } from "@presenter-garage/core/lib/word-diff";
import { visibleWhitespace } from "@presenter-garage/core/lib/whitespace";
import { ChangeText, FoldableSong } from "../collapse";
import { MarkedText } from "../slides";
import { Row } from "./row";

/**
 * A plan's changes to ProPresenter's playlists on the review page: each
 * with its tick box and note, but an entry following a song renamed or
 * moved, whose box shows that change's choice, locked, with no note, said in the page's language as the
 * confirmation form says it, its playlist before and after the change
 * behind the "?" beside it, under a heading that folds them away and still
 * says how many there are and how many are chosen. An entry following its
 * song is shown as it is over as it would be, side by side by the song's
 * library and name, and the entry's own name where it changes with it, the
 * part that changes marked (`FollowChange`).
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
              {view.kind === "followSong" ? (
                <ChangeText said={{ summary: words.followedShort(view) }}>
                  <FollowChange view={view} />
                </ChangeText>
              ) : (
                <ChangeText said={{ ...words.said(view), summary: capital(words.said(view).summary) }} />
              )}
            </Row>
          ))}
        </ul>
      </FoldableSong>
    </section>
  );
}

/** A change's line on a line of its own, below where it is: the form runs it on from there, after a colon. */
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * An entry following its song, as it is over as it would be: the song by
 * its library and name, in two columns, and the entry's own name before
 * them where the follow renames it, each part that changes marked as a
 * line's changed words are, struck through and underlined as well as
 * coloured, and said to a screen reader. Every cell is the plan's own: the
 * song as the entry plays it now (`songWas`), as it will (`song`), and the
 * name the follow writes (`named`).
 */
export function FollowChange({ view }: { view: PlaylistChangeView }) {
  const { t } = useI18n();
  const p = t.playlistChange;
  const tp = t.tools.presentations;
  const was = view.songWas ?? { name: "" };
  const now = view.song ?? { name: "" };
  const columns = [
    ...(view.named !== undefined ? [{ head: p.followColumns.entry, before: view.entry ?? "", after: view.named }] : []),
    { head: p.followColumns.library, before: was.library ?? "", after: now.library ?? "" },
    { head: p.followColumns.name, before: was.name, after: now.name },
  ].map((column) => ({ ...column, marks: lineMarks(column.before, column.after) }));
  return (
    <table className="follow-change">
      <thead>
        <tr>
          <td />
          {columns.map(({ head }) => (
            <th scope="col" key={head}>
              {head}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        <tr>
          <th scope="row" className="becomes-label">
            {tp.now}
          </th>
          {columns.map(({ head, before, marks }) => (
            <td key={head} className="path">
              <Spelled text={before} pieces={marks.before} kind="removed" />
            </td>
          ))}
        </tr>
        <tr>
          <th scope="row" className="becomes-label">
            {tp.becomes}
          </th>
          {columns.map(({ head, after, marks }) => (
            <td key={head} className="path becomes">
              <Spelled text={after} pieces={marks.after} kind="added" />
            </td>
          ))}
        </tr>
      </tbody>
    </table>
  );
}

/**
 * A cell's text, its whitespace made visible as `lineMarks()` makes it, so a
 * doubled space taken out still reads as a change; marked where it differs,
 * or as it is where the marks spell other text: marks never stand in for it.
 */
export function Spelled({ text, pieces, kind }: { text: string; pieces: ReturnType<typeof lineMarks>["before"]; kind: "removed" | "added" }) {
  const shown = visibleWhitespace(text);
  return pieces.map((m) => m.text).join("") === shown ? <MarkedText pieces={pieces} kind={kind} /> : <>{shown === "" ? "—" : shown}</>;
}
