import { lcs } from "@presenter-garage/core/lib/lcs";
import { diffTokens } from "@presenter-garage/core/lib/word-diff";
import type { Group, GroupView, Row, Run, SlideView } from "@presenter-garage/core/lib/song-view";

/**
 * Two versions of a song laid side by side for the report: groups aligned by
 * name, and within each pair of groups every word marked that the other side
 * does not have (`diffTokens()` in core's `word-diff.ts`, which every word
 * diff a person reads shares). Worked out here rather than in the page, so the page only
 * draws and the alignment is tested with everything else. What it draws is
 * typed in `song-view.ts`, which the desktop app's page draws as well.
 */

export type { GroupView, Row, Run, SlideView };
export { lcs };

/** Ends a line the other side does not break there: see `Run`. */
export const BREAK = "\n";

/** A group name as alignment matches it: a non-breaking space is still a space, and case is not a different group. */
const groupKey = (name: string) => name.replace(/[\s   ]+/g, " ").trim().toLowerCase();

/**
 * Pair the two songs' groups. Groups with the same name are lined up in
 * order (the longest such run); the groups left between two of them are set
 * against each other in order, since a group renamed in place is still the
 * group beside it, and what is left over stands alone.
 */
export function alignGroups(a: readonly Group[], b: readonly Group[]): [Group | undefined, Group | undefined][] {
  return alignBy(a, b, (g) => groupKey(g.name));
}

/**
 * Pair two lists as `alignGroups` pairs groups: what has the same key lined
 * up in order (the longest such run), what is left between two of those set
 * against each other in order, and the rest standing alone.
 */
export function alignBy<T>(a: readonly T[], b: readonly T[], key: (item: T) => string): [T | undefined, T | undefined][] {
  const anchors = lcs(a.map(key), b.map(key));
  const rows: [T | undefined, T | undefined][] = [];
  let i = 0;
  let j = 0;
  for (const [ai, bj] of [...anchors, [a.length, b.length] as [number, number]]) {
    while (i < ai || j < bj) rows.push([i < ai ? a[i++] : undefined, j < bj ? b[j++] : undefined]);
    if (ai < a.length) rows.push([a[i++], b[j++]]);
  }
  return rows;
}

export function sideBySide(a: readonly Group[], b: readonly Group[]): Row[] {
  return alignGroups(a, b).map(([ga, gb]) => {
    // A group the other side has nothing beside: all of it differs.
    if (!ga) return { b: drawn(gb!, true) };
    if (!gb) return { a: drawn(ga, true) };
    const [fa, fb] = diffTokens(tokens(ga), tokens(gb));
    // One pairing of each slide's macros with the other side's, in order, read from both ends: worked
    // out twice, the two sides could pair two swapped macros differently and mark ones that do not match.
    const pairs = ga.slides.map((slide, si) => lcs(slide.macros, gb.slides[si]?.macros ?? []));
    const keptA = pairs.map((p) => new Set(p.map(([i]) => i)));
    const keptB = gb.slides.map((_, si) => new Set((pairs[si] ?? []).map(([, j]) => j)));
    return { a: view(ga, gb, fa, keptA), b: view(gb, ga, fb, keptB) };
  });
}

/** A group drawn on its own, every piece of it marked or none. */
function drawn(group: Group, marked: boolean): GroupView {
  const mark = (s: string): Run => (marked ? [s] : s);
  return {
    name: mark(group.name),
    slides: group.slides.map((s) => ({ macros: s.macros.map(mark), lines: s.lines.map((l) => (l ? [mark(l)] : [])) })),
  };
}

const LINE_END = BREAK;
const SLIDE_END = "\f";

/** Words and the spaces between them, each a token, with line and slide ends as tokens of their own. */
function tokens(group: Group): string[] {
  const out: string[] = [];
  for (const slide of group.slides) {
    for (const line of slide.lines) {
      out.push(...line.split(/(\s+)/).filter(Boolean), LINE_END);
    }
    out.push(SLIDE_END);
  }
  return out;
}

/**
 * Rebuild a group from its tokens and their marks, joining neighbouring
 * tokens that are marked alike. `keptMacros` holds, slide by slide, which of
 * its macros are paired with the other side's: the rest are marked.
 */
function view(group: Group, other: Group, marks: boolean[], keptMacros: readonly Set<number>[]): GroupView {
  const list = tokens(group);
  const slides: SlideView[] = [];
  let k = 0;
  group.slides.forEach((slide, si) => {
    const kept = keptMacros[si] ?? new Set<number>();
    const lines: Run[][] = [];
    for (let li = 0; li < slide.lines.length; li++) {
      const runs: Run[] = [];
      for (; k < marks.length; k++) {
        const token = list[k];
        if (token === LINE_END) break;
        const last = runs.at(-1);
        if (marks[k] && Array.isArray(last)) last[0] += token;
        else if (!marks[k] && typeof last === "string") runs[runs.length - 1] = last + token;
        else runs.push(marks[k] ? [token] : token);
      }
      if (marks[k]) runs.push([BREAK]);
      k++; // the line's end
      lines.push(runs);
    }
    const split = marks[k];
    k++; // the slide's end
    slides.push({ macros: slide.macros.map((m, i) => (kept.has(i) ? m : [m])), lines, ...(split ? { split } : {}) });
  });
  return { name: group.name === other.name ? group.name : [group.name], slides };
}

/** A song with nothing to set it against, drawn as it is. */
export function onItsOwn(groups: readonly Group[], side: "a" | "b"): Row[] {
  return groups.map((group) => ({ [side]: drawn(group, false) }));
}
