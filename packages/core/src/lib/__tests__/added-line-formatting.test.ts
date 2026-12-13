import { describe, expect, it } from "vitest";
import type { LineFix } from "../fixes";
import { AttributeRangeError, rangesAfter, type Range, type WorkspaceKind } from "../ranges";

/**
 * What a line added beside formatted text takes from it (#84): each case of
 * the issue's checklist, and those the ProPresenter checks added, for each
 * kind of range-stored formatting, in a `.pro` file in a folder and in a
 * ProPresenter 22 database. Ranges are one to a line and leave the break
 * out, as in every real library surveyed, but where a case says otherwise.
 *
 * What ProPresenter did, typing the line by hand with real key presses
 * (20.0.1 and 22.0.1, 2026-12-13, the issue's comments): the new line took
 * the formatting of the line it was added beside, in every case, except
 * that 22 types a line added before another in the formatting of the break
 * above it, so plain under a plain line. All Caps, title case and a
 * gradient fill went as the RTF's formatting did. An `original_font` range
 * was never stretched over the new line (ProPresenter adds its own, which a
 * writer that creates no range cannot), and `original_font_size` was
 * dropped from the box, so a line that would take either is refused.
 */

/** The new line wholly inside the formatting, wholly outside it, or the box refused as a guess. */
type Outcome = "covered" | "plain" | "refused";

const KINDS = {
  allCaps: { caps: true, kind: "capitalization", value: 1, style: "allCaps" },
  titleCase: { caps: false, kind: "capitalization", value: 3, style: "titleCase" },
  gradient: { caps: false, kind: "text_gradient_fill", style: "gradient" },
  originalFont: { caps: false, kind: "original_font", style: "originalFont" },
  originalFontSize: { caps: false, kind: "original_font_size", value: 55, style: "originalFontSize" },
} satisfies Record<string, Omit<Range, "start" | "end">>;
type Kind = keyof typeof KINDS;

interface Case {
  what: string;
  lines: string[];
  /** The formatted spans, by offset in the box's text as it reads now. */
  spans: [number, number][];
  add: { lineIndex: number; insert: "before" | "after" };
  /** What the new line comes out as, in a folder and in a database, for the styling that carries over. */
  expected: Record<WorkspaceKind, Outcome>;
}

const CASES: Record<string, Case> = {
  A: { what: "after a whole formatted line", lines: ["alpha one", "plain two"], spans: [[0, 9]], add: { lineIndex: 0, insert: "after" }, expected: { folder: "covered", database: "covered" } },
  B: { what: "before a whole formatted line, under a plain one", lines: ["plain one", "alpha two"], spans: [[10, 19]], add: { lineIndex: 1, insert: "before" }, expected: { folder: "covered", database: "plain" } },
  C: { what: "after a line whose end is formatted", lines: ["plain alpha", "plain two"], spans: [[6, 11]], add: { lineIndex: 0, insert: "after" }, expected: { folder: "covered", database: "covered" } },
  D: { what: "before a line whose start is formatted, under a plain one", lines: ["plain one", "alpha plain"], spans: [[10, 15]], add: { lineIndex: 1, insert: "before" }, expected: { folder: "covered", database: "plain" } },
  E: { what: "after a line, inside one range over the whole box", lines: ["alpha one", "alpha two"], spans: [[0, 19]], add: { lineIndex: 0, insert: "after" }, expected: { folder: "covered", database: "covered" } },
  E2: { what: "before a line, inside one range over the whole box", lines: ["alpha one", "alpha two"], spans: [[0, 19]], add: { lineIndex: 1, insert: "before" }, expected: { folder: "covered", database: "covered" } },
  F: { what: "between two lines one range covers, of three", lines: ["alpha one", "alpha two", "plain three"], spans: [[0, 19]], add: { lineIndex: 0, insert: "after" }, expected: { folder: "covered", database: "covered" } },
  G: { what: "after a line, between two formatted each on its own", lines: ["alpha one", "alpha two"], spans: [[0, 9], [10, 19]], add: { lineIndex: 0, insert: "after" }, expected: { folder: "covered", database: "covered" } },
  L: { what: "before a line, between two formatted each on its own", lines: ["alpha one", "alpha two"], spans: [[0, 9], [10, 19]], add: { lineIndex: 1, insert: "before" }, expected: { folder: "covered", database: "plain" } },
  M: { what: "before a plain line, under one formatted with its break", lines: ["alpha one", "plain two"], spans: [[0, 10]], add: { lineIndex: 1, insert: "before" }, expected: { folder: "plain", database: "covered" } },
  H: { what: "after the last line, formatted", lines: ["plain one", "alpha two"], spans: [[10, 19]], add: { lineIndex: 1, insert: "after" }, expected: { folder: "covered", database: "covered" } },
  I: { what: "before the first line, formatted", lines: ["alpha one", "plain two"], spans: [[0, 9]], add: { lineIndex: 0, insert: "before" }, expected: { folder: "covered", database: "covered" } },
  K: { what: "before the only line, formatted", lines: ["alpha one"], spans: [[0, 9]], add: { lineIndex: 0, insert: "before" }, expected: { folder: "covered", database: "covered" } },
};

/** Styling a line can be given; the rest refuses a line that would take it, and leaves alone one that would not. */
const CARRIED: readonly Kind[] = ["allCaps", "titleCase", "gradient"];

const ADDED = "x";

/** A fix as `rangesAfter` reads it. */
const fix = (lineIndex: number, after: string, insert: "before" | "after"): LineFix =>
  ({ boxIndex: 0, lineIndex, insert, after, before: "", slideIndex: 0, cueName: "", kinds: [], edits: [] }) as unknown as LineFix;

/** Each line's span in a box's text. */
function bounds(lines: readonly string[]): { start: number; end: number }[] {
  let at = 0;
  return lines.map((line) => {
    const span = { start: at, end: at + line.length };
    at = span.end + 1;
    return span;
  });
}

/** How much of each line a set of ranges covers: all of it, none, or some. */
function coverage(lines: readonly string[], ranges: readonly { start: number; end: number }[]): ("all" | "none" | "some")[] {
  return bounds(lines).map(({ start, end }) => {
    const covered = Array.from({ length: end - start }, (_, i) => ranges.some((r) => r.start <= start + i && start + i < r.end));
    return covered.every(Boolean) ? "all" : covered.some(Boolean) ? "some" : "none";
  });
}

/**
 * What the rule makes of a case: refused, or the new line covered or plain,
 * every other line keeping exactly the coverage it had.
 */
function outcome(target: WorkspaceKind, c: Case, kind: Kind): Outcome | "neighbours moved" | "new line partly covered" {
  const ranges = c.spans.map(([start, end]) => ({ start, end, ...KINDS[kind] }));
  let moved: { start: number; end: number }[];
  try {
    ({ moved } = rangesAfter({ boxIndex: 0, lines: c.lines.map((text) => ({ text })) }, [fix(c.add.lineIndex, ADDED, c.add.insert)], ranges, target));
  } catch (e) {
    if (e instanceof AttributeRangeError && e.reason === "addedLine") return "refused";
    throw e;
  }
  const at = c.add.insert === "after" ? c.add.lineIndex + 1 : c.add.lineIndex;
  const after = c.lines.toSpliced(at, 0, ADDED);
  const was = coverage(c.lines, ranges);
  const now = coverage(after, moved);
  if (JSON.stringify(now.toSpliced(at, 1)) !== JSON.stringify(was)) return "neighbours moved";
  return now[at] === "all" ? "covered" : now[at] === "none" ? "plain" : "new line partly covered";
}

describe("what a line added beside formatting takes from it (#84)", () => {
  for (const [name, c] of Object.entries(CASES)) {
    for (const target of ["folder", "database"] as const) {
      for (const kind of Object.keys(KINDS) as Kind[]) {
        const want = c.expected[target];
        // Styling that does not carry over is refused only where the new line would take it.
        const expected = CARRIED.includes(kind) || want === "plain" ? want : "refused";
        it(`${name}, ${c.what}: ${kind} in a ${target}, ${expected}`, () => {
          expect(outcome(target, c, kind)).toBe(expected);
        });
      }
    }
  }
});
