import type { ReactNode } from "react";
import { useI18n } from "./i18n";

/**
 * A change drawn among the slides around it, as the web app's findings and
 * the MCP server's review page both draw one: each slide headed with its
 * number, group and macros, its lines set back to read by, and the line a
 * change is about as it reads now and as it would read.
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

/** What a line becomes: its new text, or that it is removed. */
export function Becomes({ text }: { text: string | null }) {
  const { t } = useI18n();
  const p = t.tools.presentations;
  return (
    <div className="path whitespace becomes">
      <span className="becomes-label">{p.becomes}</span> {text === null ? <em>{p.lineRemoved}</em> : shown(text)}
    </div>
  );
}
