import { useMemo } from "react";
import type { RecoveryView } from "@presenter-garage/core/lib/review-data";
import { recoveryWords } from "@presenter-garage/core/lib/recovery-words";
import { useI18n } from "../i18n";
import type { RecoveryChoice } from "./saving";

/**
 * A run stopped half done in the review's workspace (#189), at the top of
 * its page: song by song, a pair of choices, neither chosen until the
 * person chooses, and what finishing updates, in the confirmation form's
 * own short lines (`recoveryWords()`). The next `apply_edits` recovers it
 * as chosen here, before anything else, and writes nothing else in that
 * call. One whose files have changed since offers nothing, and says which,
 * each file on a line of its own.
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
  const { t, lang } = useI18n();
  const r = t.recovery;
  const words = useMemo(() => recoveryWords(lang), [lang]);
  if (recovery.kind === "mismatch") {
    // Each file, and the backup folder, on a line of its own after the sentence that leads to it.
    const [files, backup] = words.mismatch(recovery.why, recovery.backup);
    return (
      <section className="card finding review-recovery" role="alert">
        <h2>{r.title}</h2>
        <Lines lines={files} paths />
        <Lines lines={backup} paths />
      </section>
    );
  }
  const unchosen = recovery.songs.some(({ n }) => chosen[n] === undefined);
  const said = words.songs(recovery.songs);
  return (
    <section className="card finding review-recovery">
      <h2>{r.title}</h2>
      {words.stopped(recovery.songs.length, recovery.others ?? 0).map((lines, i) => (
        <Lines key={i} lines={lines} />
      ))}
      <p className="review-warning">{r.closeFirst}</p>
      {recovery.songs.map((song, i) => (
        <fieldset key={song.n} className="recovery-song">
          <legend className="path">{said[i].title}</legend>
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
          {/* Each entry said by itself: its playlist as it is and as it would be is the whole run's, songs put back included. */}
          <Lines lines={said[i].description} />
        </fieldset>
      ))}
      {unchosen && <p>{r.choiceNeeded}</p>}
      <p>{r.notApplied}</p>
    </section>
  );
}

/** A paragraph as the form says it, a line to each; where `paths`, every line after the first is a path. */
function Lines({ lines, paths = false }: { lines: readonly string[]; paths?: boolean }) {
  return (
    <div className="recovery-lines">
      {lines.map((line, i) => (
        <p key={i} className={paths && i > 0 ? "path" : undefined}>
          {line}
        </p>
      ))}
    </div>
  );
}
