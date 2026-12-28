import { useMemo } from "react";
import type { RecoveryView } from "@presenter-garage/core/lib/review-data";
import { playlistWords } from "@presenter-garage/core/lib/playlist-words";
import { useI18n } from "../i18n";
import { ChangeText } from "../collapse";
import type { RecoveryChoice } from "./saving";

/**
 * A run stopped half done in the review's workspace (#189), at the top of
 * its page: song by song, a pair of choices, neither chosen until the
 * person chooses, and what finishing writes, each entry said as a
 * playlist change is. The next `apply_edits` recovers it as chosen here,
 * before anything else, and writes nothing else in that call. One whose
 * files have changed since offers nothing, and says which.
 */
export function RecoveryPanel({
  recovery,
  chosen,
  disabled,
  onChoose,
}: {
  recovery: RecoveryView;
  chosen: Record<string, RecoveryChoice>;
  disabled: boolean;
  onChoose: (n: number, choice: RecoveryChoice) => void;
}) {
  const { t, f, plural, list, lang } = useI18n();
  const r = t.recovery;
  const words = useMemo(() => playlistWords(lang), [lang]);
  if (recovery.kind === "mismatch") {
    return (
      <section className="card finding review-recovery" role="alert">
        <h2>{r.title}</h2>
        <p>{f(r.mismatch, { files: list(recovery.why.map(({ path, how }) => f(r[how], { path }))), dir: recovery.backup })}</p>
      </section>
    );
  }
  const unchosen = recovery.songs.some(({ n }) => chosen[n] === undefined);
  return (
    <section className="card finding review-recovery">
      <h2>{r.title}</h2>
      <p>{plural(r.stopped, recovery.songs.length, { n: recovery.songs.length })}</p>
      <p>{r.choose}</p>
      {recovery.others !== undefined && <p>{plural(r.others, recovery.others, { n: recovery.others })}</p>}
      <p className="review-warning">{r.closeFirst}</p>
      {recovery.songs.map((song) => (
        <fieldset key={song.n} className="recovery-song">
          <legend className="path">{f(r.song, { from: song.from, to: song.to })}</legend>
          {(["finish", "putBack"] as const).map((choice) => (
            <label key={choice}>
              <input
                type="radio"
                name={`recovery-song-${song.n}`}
                value={choice}
                checked={chosen[song.n] === choice}
                disabled={disabled}
                onChange={() => onChoose(song.n, choice)}
              />{" "}
              {r[choice]}
            </label>
          ))}
          {song.entries.length > 0 && (
            <>
              <p>{r.writes}</p>
              <ul className="rows">
                {song.entries.map((view) => (
                  <li key={view.n}>
                    <span className="where">{words.where(view)}</span>
                    {/* The entry alone: its playlist as it is and as it would be is the whole run's, songs put back included. */}
                    <ChangeText said={{ summary: words.said(view).summary }} />
                  </li>
                ))}
              </ul>
            </>
          )}
        </fieldset>
      ))}
      {unchosen && <p>{r.choiceNeeded}</p>}
      <p>{r.notApplied}</p>
    </section>
  );
}
