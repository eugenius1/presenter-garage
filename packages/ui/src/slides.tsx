import type { ReactNode } from "react";
import type { Marked } from "@presenter-garage/core/lib/word-diff";
import { useI18n } from "./i18n";

/**
 * A change drawn among the slides around it, as the web app's findings and
 * the MCP server's review page both draw one: each slide headed with its
 * number, group and macros, its lines set back to read by, and the line a
 * change is about as it reads now and as it would read, what changes in it
 * marked.
 *
 * Every text here is given already shown: with the whitespace that matters
 * made visible by core's `visibleWhitespace()`, where the caller wants it.
 * React sets it as text, never as markup: it is lyrics.
 */

/** A line's text, or a dash for an empty one, which would otherwise show as nothing. */
const shown = (text: string) => (text === "" ? "—" : text);

/** One slide of a run: its heading, then its lines, each a line to read or a change in its place. */
export function SlideBlock({
  slideIndex,
  group,
  macros,
  holds,
  empty,
  children,
}: {
  slideIndex: number;
  group?: string;
  /** Already worded, a switched-off macro saying so. */
  macros: readonly string[];
  /** Whether a change is on it, which edges it in the accent. */
  holds: boolean;
  /** No line on it to show. */
  empty: boolean;
  children: ReactNode;
}) {
  const { t, f, num } = useI18n();
  const p = t.tools.presentations;
  return (
    <div className={holds ? "context-slide holds-row" : "context-slide"}>
      <div className="context-head">
        {f(p.slide, { n: num(slideIndex + 1) })}
        {group ? ` · ${group}` : ""}
        {macros.length > 0 ? ` · ${macros.join(", ")}` : ""}
      </div>
      <ul className="rows">
        {empty && <li className="context-line empty">{p.noTextOnSlide}</li>}
        {children}
      </ul>
    </div>
  );
}

/** A line only there to read the change by. */
export function ContextLine({ text }: { text: string }) {
  return <li className="context-line">{shown(text)}</li>;
}

/** A line as it reads now, in the rows' monospace. */
export function LineText({ text, label }: { text: string; label?: string }) {
  return (
    <div className="path whitespace">
      {label && <span className="becomes-label">{label}</span>}
      {label && " "}
      {shown(text)}
    </div>
  );
}

/** Each side of a changed line in pieces, marked where it differs: core's `lineMarks()`. */
export interface LineMarks {
  before: readonly Marked[];
  after: readonly Marked[];
}

/**
 * A changed line as it reads now and as it would read, one above the
 * other, their texts starting at the same place so the eye can run down
 * from one to the other. Given `marks`, what is removed is struck through
 * and what is added underlined, on red and green but readable without
 * either, and each said to a screen reader. The whole of both lines is
 * always there: marks that do not spell the line exactly are not drawn.
 */
export function LineChange({ before, after, label, marks }: { before: string; after: string | null; label?: string; marks?: LineMarks }) {
  const { t } = useI18n();
  const p = t.tools.presentations;
  const spells = (pieces: readonly Marked[] | undefined, text: string) => pieces !== undefined && pieces.map((m) => m.text).join("") === text;
  return (
    <div className="line-change">
      <span className="becomes-label">{label ?? p.now}</span>
      <div className="path whitespace">{spells(marks?.before, before) ? <MarkedText pieces={marks!.before} kind="removed" /> : shown(before)}</div>
      <span className="becomes-label">{p.becomes}</span>
      <div className="path whitespace becomes">
        {after === null ? <em>{p.lineRemoved}</em> : spells(marks?.after, after) ? <MarkedText pieces={marks!.after} kind="added" /> : shown(after)}
      </div>
    </div>
  );
}

/** One side's pieces, each that differs from the other side marked as `kind`. */
export function MarkedText({ pieces, kind }: { pieces: readonly Marked[]; kind: "removed" | "added" }) {
  const { t } = useI18n();
  const said = t.tools.presentations.marked[kind];
  if (pieces.length === 0) return <>{shown("")}</>;
  return (
    <>
      {pieces.map((piece, i) => {
        if (!piece.changed) return <span key={i}>{piece.text}</span>;
        const Mark = kind === "removed" ? "del" : "ins";
        return (
          <Mark key={i}>
            <span className="sr-only">{said} </span>
            {piece.text}
          </Mark>
        );
      })}
    </>
  );
}
