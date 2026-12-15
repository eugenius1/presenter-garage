import { useMemo, type ReactNode } from "react";
import type { PresentationReport, TextIssueKind } from "@presenter-garage/core/lib/presentation";
import { useI18n } from "../../i18n";
import type { ContextSlide } from "@presenter-garage/core/lib/slide-context";
import { canFix, isMacroRow, reviewRuns, type MacroRow, type ReviewSlide, type Row, type ShownRow } from "./rows";
import { visibleWhitespace } from "@presenter-garage/core/lib/whitespace";
import { lineMarks } from "@presenter-garage/core/lib/word-diff";
import { wordsFor } from "@presenter-garage/core/lib/change-words";
import { shownAs } from "@presenter-garage/core/lib/macro-fixes";
import { ContextLine, LineChange, LineText, SlideBlock } from "@presenter-garage/ui/slides";
import { ChangeText, FoldableSong, FoldAllButtons } from "@presenter-garage/ui/collapse";
import { useFolded } from "@presenter-garage/ui/folded";

/**
 * Every line with something wrong, file by file, each one as it is and as it
 * would read, with a tick box on every line a fix exists for, among the
 * slides around it; and every macro a team's rules found a slide lacks,
 * with what the rule found and the change adding it, said as the MCP
 * server's review page says it, ticked the same way. The run writes only
 * the lines and macros left ticked. Each file
 * can be folded away, and all at once, its heading still saying how many
 * lines it has and how many are ticked; folding unticks nothing.
 */
export function FindingsCard({
  withIssues,
  totalIssues,
  kinds,
  active,
  countOf,
  onToggleKind,
  rows,
  contextOf,
  excluded,
  running,
  showFolders,
  folderLabel,
  onToggleRow,
  onSetFileSelected,
}: {
  /** The files with a finding of a kind on screen, or that would not open. */
  withIssues: PresentationReport[];
  totalIssues: number;
  /** The kinds switched on, one pill each. */
  kinds: TextIssueKind[];
  /** The kinds not filtered out by a pill. */
  active: ReadonlySet<TextIssueKind>;
  countOf: (kind: TextIssueKind) => number;
  onToggleKind: (kind: TextIssueKind) => void;
  rows: ReadonlyMap<string, ShownRow[]>;
  /** The slides around a file's findings, shown with its rows to read them by. */
  contextOf: (filename: string) => readonly ContextSlide[];
  /** The lines the reader has taken out of the run. */
  excluded: ReadonlySet<string>;
  running: boolean;
  showFolders: boolean;
  folderLabel: (filename: string) => string;
  onToggleRow: (key: string) => void;
  onSetFileSelected: (filename: string, on: boolean) => void;
}) {
  const { t, f, num, plural } = useI18n();
  const p = t.tools.presentations;
  const folded = useFolded();

  return (
    <div className="card">
      <h2>
        {totalIssues === 0
          ? p.clean
          : plural(p.issuesFound, totalIssues, {
              files: plural(p.inFiles, withIssues.length),
            })}
      </h2>
      <p className="sub">{p.emptyBoxesNote}</p>

      <div className="filters">
        {kinds.map((kind) => (
          <button
            key={kind}
            className="pill"
            aria-pressed={active.has(kind)}
            disabled={countOf(kind) === 0}
            title={p.why[kind]}
            onClick={() => onToggleKind(kind)}
          >
            {p.kinds[kind]} {num(countOf(kind))}
          </button>
        ))}
      </div>

      {withIssues.length > 0 && (
        <div className="review-actions">
          <FoldAllButtons onFold={() => folded.foldAll(withIssues.map((report) => report.filename))} onOpen={folded.openAll} />
        </div>
      )}

      {withIssues.map((report) => {
        const lines = rows.get(report.filename) ?? [];
        const fixable = lines.filter(canFix);
        const ticked = fixable.filter((row) => !excluded.has(row.key)).length;
        const allOn = fixable.length > 0 && ticked === fixable.length;

        return (
          <div className="finding" key={report.filename}>
            <FoldableSong
              heading="h3"
              name={
                <>
                  {showFolders && <span className="finding-folder">{folderLabel(report.filename)}</span>}
                  {report.name || report.filename}
                </>
              }
              counts={
                <>
                  <span className="count-badge">{report.error ? "!" : num(lines.length)}</span>
                  {fixable.length > 0 && (
                    <span className="song-counts">{plural(p.tickedFixes, fixable.length, { ticked: num(ticked) })}</span>
                  )}
                </>
              }
              folded={folded.isFolded(report.filename)}
              onToggle={() => folded.toggle(report.filename)}
            >
              <p className="why">
                {report.error
                  ? report.error === "unreadable"
                    ? f(p.problems.unreadable, { reason: report.errorDetail ?? "" })
                    : p.problems[report.error]
                  : f(p.slidesAndBoxes, {
                      slides: num(report.slideCount),
                      empty: num(report.emptyTextBoxes),
                    })}
              </p>

              {fixable.length > 0 && (
                <label className="option">
                  <input
                    type="checkbox"
                    checked={allOn}
                    onChange={(e) => onSetFileSelected(report.filename, e.target.checked)}
                    disabled={running}
                  />
                  <span>{p.selectFile}</span>
                </label>
              )}

              {!report.error && (
                <Review
                  rows={lines}
                  context={contextOf(report.filename)}
                  slideCount={report.slideCount}
                  excluded={excluded}
                  running={running}
                  onToggleRow={onToggleRow}
                />
              )}
            </FoldableSong>
          </div>
        );
      })}
    </div>
  );
}

/**
 * A file's rows among the slides around them, two either side, with each
 * slide's group and macros: whether a line is right is often plain only
 * from the lines around it. The slides and lines only there to read are set
 * apart from the rows and offer nothing to tick; only a row does, as before.
 */
function Review({
  rows,
  context,
  slideCount,
  excluded,
  running,
  onToggleRow,
}: {
  rows: ShownRow[];
  context: readonly ContextSlide[];
  slideCount: number;
  excluded: ReadonlySet<string>;
  running: boolean;
  onToggleRow: (key: string) => void;
}) {
  const { runs, stray } = reviewRuns(rows, context, slideCount);
  const item = (row: ShownRow) =>
    isMacroRow(row) ? (
      <MacroFixRow key={row.key} row={row} checked={!excluded.has(row.key)} running={running} onToggle={onToggleRow} />
    ) : (
      <FindingRow key={row.key} row={row} checked={!excluded.has(row.key)} running={running} onToggle={onToggleRow} />
    );
  return (
    <>
      {runs.map((run) => (
        <div className="context-run" key={run[0].slideIndex}>
          {run.map((slide) => (
            <ContextSlideView key={slide.slideIndex} slide={slide} item={item} />
          ))}
        </div>
      ))}
      {stray.length > 0 && <ul className="rows">{stray.map(item)}</ul>}
    </>
  );
}

/** One slide of a run, drawn as the review page draws one, a row in place of each line it is about. */
function ContextSlideView({ slide, item }: { slide: ReviewSlide; item: (row: ShownRow) => ReactNode }) {
  const { t, f } = useI18n();
  const p = t.tools.presentations;
  return (
    <SlideBlock
      slideIndex={slide.slideIndex}
      group={slide.groupName}
      macros={slide.macros.map((m) => (m.enabled ? m.name : f(p.macroOff, { name: m.name })))}
      holds={slide.holdsRow}
      empty={slide.items.length === 0}
    >
      {slide.items.map((entry) =>
        "row" in entry ? (
          item(entry.row)
        ) : (
          <ContextLine key={`${entry.line.boxIndex}:${entry.line.lineIndex}`} text={entry.line.text} />
        )
      )}
    </SlideBlock>
  );
}

/** One line with something wrong: as it is, as it would read, and the tick box choosing it where a fix exists. */
function FindingRow({
  row,
  checked,
  running,
  onToggle,
}: {
  row: Row;
  checked: boolean;
  running: boolean;
  onToggle: (key: string) => void;
}) {
  const { t, f, num } = useI18n();
  const p = t.tools.presentations;
  return (
    <li className="finding-row">
      <div className="fix-head">
        {row.fix && (
          <input
            type="checkbox"
            // Named by where the line is rather than by what
            // it says: the text is on screen beside it, and
            // a label of " leading space" would announce the
            // problem instead of the choice.
            aria-label={`${f(p.slide, { n: num(row.slideIndex + 1) })} ${f(p.line, { n: num(row.lineIndex + 1) })}`}
            checked={checked}
            onChange={() => onToggle(row.key)}
            disabled={running}
          />
        )}
        <span>
          {row.kinds.map((kind) => (
            <span className={`tag ${kind}`} key={kind}>
              {p.kinds[kind]}
            </span>
          ))}{" "}
          <span className="node-count">
            {f(p.slide, { n: num(row.slideIndex + 1) })}
            {row.groupName ? ` · ${row.groupName}` : ""} {"·"} {f(p.line, { n: num(row.lineIndex + 1) })}
          </span>
        </span>
      </div>

      {/* Rendered with the whitespace made visible, since the
          whole point is characters you cannot otherwise see, and
          what the fix changes marked within the line. */}
      {row.fix ? (
        <LineChange
          before={visibleWhitespace(row.text)}
          after={row.fix.after === null ? null : visibleWhitespace(row.fix.after)}
          marks={row.fix.after === null ? undefined : lineMarks(row.text, row.fix.after)}
        />
      ) : (
        <>
          <LineText text={visibleWhitespace(row.text)} />
          <div className="why">{p.noFixFor}</div>
        </>
      )}
    </li>
  );
}

/**
 * A macro a team's rule found the slide lacks: the change adding it, with a
 * tick box, or why no change can be made. What else the rule found is in
 * the team's rules' own list, not said twice here.
 */
function MacroFixRow({
  row,
  checked,
  running,
  onToggle,
}: {
  row: MacroRow;
  checked: boolean;
  running: boolean;
  onToggle: (key: string) => void;
}) {
  const { t, f, num, lang } = useI18n();
  const p = t.tools.presentations;
  const words = useMemo(() => wordsFor(lang), [lang]);
  const quoted = `${t.change.quoteOpen}${row.macro}${t.change.quoteClose}`;
  return (
    <li className="finding-row">
      <div className="fix-head">
        {row.change && (
          <input
            type="checkbox"
            aria-label={`${f(p.slide, { n: num(row.slideIndex + 1) })} ${f(p.macroFix.label, { name: row.macro })}`}
            checked={checked}
            onChange={() => onToggle(row.key)}
            disabled={running}
          />
        )}
        <span>
          <span className="tag added">{p.macroFix.tag}</span>{" "}
          <span className="node-count">
            {f(p.slide, { n: num(row.slideIndex + 1) })}
            {row.groupName ? ` · ${row.groupName}` : ""}
          </span>
        </span>
      </div>
      {row.change ? (
        <ChangeText said={words.describeChange(shownAs(row.change))} />
      ) : (
        <div className="why">
          {/* Already there but switched off: adding it again would put it on the slide twice. */}
          {row.refusal === "unchanged"
            ? f(p.macroFix.off, { name: quoted })
            : f(p.macroFix.none, { name: quoted, reason: p.structureRefusals[row.refusal!] })}
        </div>
      )}
    </li>
  );
}

/** How many presentations were read, and how many findings of each kind switched on. */
export function SummaryCard({
  files,
  kinds,
  countOf,
}: {
  files: number;
  kinds: TextIssueKind[];
  countOf: (kind: TextIssueKind) => number;
}) {
  const { t, num } = useI18n();
  const p = t.tools.presentations;

  return (
    <div className="card">
      <h2>{p.summary}</h2>
      <div className="stats">
        <div className="stat">
          <div className="n">{num(files)}</div>
          <div className="l">{p.name}</div>
        </div>
        {kinds.map((kind) => (
          <div className="stat" key={kind}>
            <div className="n">{num(countOf(kind))}</div>
            <div className="l">{p.kinds[kind]}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
