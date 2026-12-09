import type { NativeRevisionComparison } from "@presenter-garage/core/lib/desktop";
import type { Group, GroupView, Run } from "@presenter-garage/core/lib/song-view";
import { useI18n } from "../../i18n";
import { describeDifference } from "./history-words";

/**
 * What the revision history draws: one revision's slides, and two side by
 * side with every differing word marked and the structure's changes listed.
 * Only draws: the shell worked out the alignment and the marks
 * (`packages/node/src/commands/diff.ts`), as the comparison's report does.
 */

/** Ends a line the other side does not break there (`Run` in `song-view.ts`). */
const BREAK = "\n";

export function SlidesView({ groups }: { groups: Group[] }) {
  const { t } = useI18n();
  const h = t.tools.presentations.history;
  if (groups.length === 0) return <p className="sub">{h.noSlides}</p>;
  return (
    <div className="history-song">
      {groups.map((group, g) => (
        <section key={g} className="history-group">
          <h4>{group.name || h.noGroup}</h4>
          {group.slides.map((slide, s) => (
            <div key={s} className="history-slide">
              {slide.macros.map((macro, m) => (
                <span key={m} className="tag">
                  {macro}
                </span>
              ))}
              {slide.lines.map((line, l) => (
                <div key={l}>{line || " "}</div>
              ))}
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}

function RunText({ run, breakLabel }: { run: Run; breakLabel: string }) {
  if (typeof run === "string") return <>{run}</>;
  return run[0] === BREAK ? <mark title={breakLabel}>↵</mark> : <mark>{run[0]}</mark>;
}

function Side({ group, side }: { group?: GroupView; side: "a" | "b" }) {
  const { t } = useI18n();
  const h = t.tools.presentations.history;
  if (!group) return <div className={`history-side ${side} empty`} />;
  return (
    <div className={`history-side ${side}`}>
      <h4>{typeof group.name === "string" ? group.name || h.noGroup : <mark>{group.name[0] || h.noGroup}</mark>}</h4>
      {group.slides.map((slide, s) => (
        <div key={s} className="history-slide" title={slide.split ? h.slideSplit : undefined}>
          {slide.macros.map((macro, m) => (
            <span key={m} className="tag">
              <RunText run={macro} breakLabel={h.lineBreak} />
            </span>
          ))}
          {slide.lines.map((line, l) => (
            <div key={l}>
              {line.length === 0 ? " " : line.map((run, r) => <RunText key={r} run={run} breakLabel={h.lineBreak} />)}
            </div>
          ))}
          {slide.split && <div className="history-split">{h.slideSplit}</div>}
        </div>
      ))}
    </div>
  );
}

export function ComparisonView({ comparison }: { comparison: NativeRevisionComparison }) {
  const i18n = useI18n();
  const h = i18n.t.tools.presentations.history;
  const marked = (group?: GroupView) =>
    group !== undefined &&
    (typeof group.name !== "string" ||
      group.slides.some((slide) => slide.split || [...slide.macros, ...slide.lines.flat()].some((run) => typeof run !== "string")));
  // A macro taken from a slide that runs it twice leaves its name on both sides: the structure says so.
  const textChanged =
    comparison.rows.some((row) => !row.a || !row.b || marked(row.a) || marked(row.b)) ||
    comparison.structure.some((d) => d.kind.startsWith("macro"));
  return (
    <>
      <h4>{h.structureTitle}</h4>
      {comparison.structure.length === 0 ? (
        <p className="sub">{h.noStructureChanges}</p>
      ) : (
        <ul className="rows">
          {comparison.structure.map((d, i) => (
            <li key={i}>{describeDifference(d, i18n)}</li>
          ))}
        </ul>
      )}
      {!textChanged && <p className="sub">{h.noTextChanges}</p>}
      <div className="history-compare">
        {comparison.rows.map((row, i) => (
          <div key={i} className="history-row">
            <Side group={row.a} side="a" />
            <Side group={row.b} side="b" />
          </div>
        ))}
      </div>
    </>
  );
}
