import { alignBy, lcs } from "./diff";
import type { Group, Slide } from "./song";

/**
 * The smallest choices a difference between two versions of a song breaks
 * into: a group's name, a slide only one side has, a run of lines, a slide's
 * macros. A person takes each from one side or skips it, and the plan made
 * from their choices (`sync.ts`) turns each one taken from the other side
 * into changes to the base workspace.
 *
 * Worked out from the groups alone, so the report and the plan, which read
 * the workspaces at different times, number them alike: an item's `id` is
 * its row and its place in the row, the same for the same two versions.
 */

export type Side = "a" | "b";

interface ItemBase {
  /** `<row>.<k>`: the difference's row, and the item's place among the row's. */
  id: string;
  /** What it is, in words, for the page: "group name", "slide 2, lines 1–3". */
  label: string;
  /**
   * Why taking the side that is not the base cannot be written, where that
   * is known from the words alone: something only that side has, which the
   * writer has no way to make. Absent where it may be written; planning can
   * still refuse it once it reads the file.
   */
  cannot?: string;
}

/**
 * - `group`: a group only `side` has.
 * - `name`: the group is named differently.
 * - `slide`: a slide of the group only `side` has, `slide` being its place in that side's group.
 * - `lines`: a run of lines that differ on slides set against each other, `[from, to)` on each side.
 * - `macros`: the macros on slides set against each other differ.
 */
export type Item = ItemBase &
  (
    | { kind: "group"; side: Side }
    | { kind: "name" }
    | { kind: "slide"; side: Side; slide: number }
    | { kind: "lines"; slides: Record<Side, number>; lines: Record<Side, [number, number]> }
    | { kind: "macros"; slides: Record<Side, number> }
  );

/** An item before it is numbered: each kind without its `id`. */
type Unnumbered = Item extends infer I ? (I extends unknown ? Omit<I, "id"> : never) : never;

/** How a macro list becomes another: macros swapped in place, and macros added after the rest. */
export interface MacroSteps {
  swaps: [from: string, to: string][];
  adds: string[];
}

/** What a macro switched off on its slide is called in a song: the writer swaps and adds only macros that run. */
const OFF = " (off)";

/**
 * The swaps and additions that make the macros `from` into `to`, or why
 * there are none: a macro that would have to go, which no change removes,
 * one switched off, which no change switches, or a macro added beside any
 * other change to the slide's macros, which the structure planner refuses
 * (an added macro goes after the slide's last, wherever the others leave it).
 */
export function macroSteps(from: readonly string[], to: readonly string[]): MacroSteps | string {
  if ([...from, ...to].some((m) => m.endsWith(OFF))) return "a macro switched off on the slide, which the writer cannot switch";
  const swaps: [string, string][] = [];
  const adds: string[] = [];
  const rows = alignBy(from, to, (m) => m);
  // Added macros go after the slide's others, so one added before a macro kept would land in another order.
  const lastKept = rows.findLastIndex(([x]) => x !== undefined);
  for (const [i, [x, y]] of rows.entries()) {
    if (x === undefined) {
      if (i < lastKept) return "a macro that would go before one already on the slide, where an added macro cannot go";
      adds.push(y!);
    } else if (y === undefined) return "a macro that would have to come off the slide, which the writer cannot take off";
    else if (x !== y) swaps.push([x, y]);
  }
  if (adds.length > 0 && adds.length + swaps.length > 1) {
    return "a macro to add beside another change to the slide's macros, which one plan cannot make together";
  }
  return { swaps, adds };
}

export const slideKey = (slide: Slide) => JSON.stringify(slide);

/** "line 2" or "lines 2–4", counted from 1, of a run `[from, to)`. */
function linesLabel([from, to]: [number, number]): string {
  if (to - from === 1) return `line ${from + 1}`;
  return to === from ? `before line ${from + 1}` : `lines ${from + 1}–${to}`;
}

/**
 * The items one row of the side-by-side view breaks into. `base` is the side
 * written to: what `cannot` says is about taking the other.
 */
export function itemsOf(row: number, ga: Group | undefined, gb: Group | undefined, base: Side, labels: Record<Side, string>): Item[] {
  const other: Side = base === "a" ? "b" : "a";
  const items: Item[] = [];
  const add = (item: Unnumbered) => items.push({ id: `${row}.${items.length}`, ...item } as Item);

  if (!ga || !gb) {
    const side: Side = ga ? "a" : "b";
    add({
      kind: "group",
      side,
      label: "the whole group",
      ...(side === other && { cannot: `only ${labels[other]} has this group: a group with its own words cannot be added; copy it in ProPresenter` }),
    });
    return items;
  }

  const groups = { a: ga, b: gb };
  if (ga.name !== gb.name) {
    const cannot =
      groups[base].name === ""
        ? `these slides are in no group in ${labels[base]}, so there is no group to rename`
        : groups[other].name === ""
          ? `these slides are in no group in ${labels[other]}, and a group cannot be renamed to no name`
          : undefined;
    add({ kind: "name", label: "group name", ...(cannot && { cannot }) });
  }

  // Where slides stand: each paired slide's index on both sides.
  const index = { a: new Map(ga.slides.map((s, i) => [s, i])), b: new Map(gb.slides.map((s, i) => [s, i])) };
  for (const [sa, sb] of alignBy(ga.slides, gb.slides, slideKey)) {
    if (!sa || !sb) {
      const side: Side = sa ? "a" : "b";
      const slide = index[side].get((sa ?? sb)!)!;
      add({
        kind: "slide",
        side,
        slide,
        label: `slide ${slide + 1}, only in ${labels[side]}`,
        ...(side === other &&
          (sa ?? sb)!.lines.length === 0 && { cannot: `the slide has no text in ${labels[other]}, and a slide is added by its words` }),
      });
      continue;
    }
    if (slideKey(sa) === slideKey(sb)) continue;
    const slides = { a: index.a.get(sa)!, b: index.b.get(sb)! };
    const slide = { a: sa, b: sb };
    for (const lines of lineRuns(sa.lines, sb.lines)) {
      const cannot =
        slide[base].lines.length === 0
          ? `the slide has no text in ${labels[base]}, so there is no line to put the words beside`
          : undefined;
      add({ kind: "lines", slides, lines, label: `slide ${slides[base] + 1}, ${linesLabel(lines[base])}`, ...(cannot && { cannot }) });
    }
    if (JSON.stringify(sa.macros) !== JSON.stringify(sb.macros)) {
      const steps = macroSteps(slide[base].macros, slide[other].macros);
      add({ kind: "macros", slides, label: `slide ${slides[base] + 1}, macros`, ...(typeof steps === "string" && { cannot: steps }) });
    }
  }
  return items;
}

/** The runs of lines that differ between two slides: what lies between the lines both share, in order. */
export function lineRuns(a: readonly string[], b: readonly string[]): Record<Side, [number, number]>[] {
  const runs: Record<Side, [number, number]>[] = [];
  let i = 0;
  let j = 0;
  for (const [x, y] of [...lcs(a, b), [a.length, b.length] as [number, number]]) {
    if (x > i || y > j) runs.push({ a: [i, x], b: [j, y] });
    i = x + 1;
    j = y + 1;
  }
  return runs;
}
