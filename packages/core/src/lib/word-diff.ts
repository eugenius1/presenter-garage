import { lcs } from "./lcs";
import { SPACE_CLASS } from "./presentation";
import { visibleWhitespace } from "./whitespace";

/**
 * Two texts compared word by word, as `git diff --word-diff` compares them:
 * what both share, what only the first has and what only the second has.
 * One place for every word diff a person reads -- a changed line wherever a
 * change is chosen (#162), a comparison's songs side by side, and the words
 * of two versions of a group (#157) -- so that a word marked in one is
 * marked the same way in the others.
 *
 * A diff never hides a change: whitespace is compared exactly wherever it
 * stands between two shared words, and a part of a line that differs only
 * in its spaces is marked like any other.
 */

/** A stretch of two lists: an item each side shares, or a gap where they differ, `[from, to)` on each side. */
export type Stretch = { kind: "same"; a: number; b: number } | { kind: "gap"; a: [number, number]; b: [number, number] };

/** Past this many pairs to weigh, two lists are one gap rather than seconds and hundreds of megabytes on one pair. */
const MAX_PAIRS = 25_000_000;

/**
 * Two lists as stretches, in order: the longest run of items they share
 * (by `key`), and the gaps between. A gap empty on both sides is left out.
 */
export function stretches<T>(a: readonly T[], b: readonly T[], key: (item: T) => string = String): Stretch[] {
  const [ka, kb] = [a.map(key), b.map(key)];
  // The ends both share are matched before the size is weighed: two long lists alike but for a word are not one gap.
  let start = 0;
  while (start < ka.length && start < kb.length && ka[start] === kb[start]) start++;
  let end = 0;
  while (end < ka.length - start && end < kb.length - start && ka[ka.length - 1 - end] === kb[kb.length - 1 - end]) end++;
  const [n, m] = [ka.length - start - end, kb.length - start - end];
  const middle =
    n * m > MAX_PAIRS ? [] : lcs(ka.slice(start, start + n), kb.slice(start, start + m)).map(([x, y]): [number, number] => [x + start, y + start]);
  const anchors: [number, number][] = [
    ...Array.from({ length: start }, (_, k): [number, number] => [k, k]),
    ...middle,
    ...Array.from({ length: end }, (_, k): [number, number] => [start + n + k, start + m + k]),
  ];
  const out: Stretch[] = [];
  let i = 0;
  let j = 0;
  for (const [ai, bj] of [...anchors, [a.length, b.length] as [number, number]]) {
    if (i < ai || j < bj) out.push({ kind: "gap", a: [i, ai], b: [j, bj] });
    if (ai < a.length) out.push({ kind: "same", a: ai, b: bj });
    i = ai + 1;
    j = bj + 1;
  }
  return out;
}

/** A piece of a line diff: in both, only before, or only after. */
export interface DiffPart {
  kind: "same" | "removed" | "added";
  text: string;
}

/** A piece of one side of a line, marked where it differs from the other side. */
export interface Marked {
  text: string;
  changed: boolean;
}

// One class, never two that overlap: alternatives both matching a space backtrack exponentially on a long run of them.
const SPACE = `[\\s${SPACE_CLASS.slice(1, -1)}]`;
const SPLIT = new RegExp(`(${SPACE}+)`);
const ONLY_SPACE = new RegExp(`^${SPACE}+$`);
const isSpaceRun = (text: string) => ONLY_SPACE.test(text);

/**
 * A changed line as a word diff. Words are matched as the longest run the
 * two share. Between two shared words, spaces are compared as they are, so
 * a doubled or non-breaking space is marked, never folded away. Where one
 * word stands in place of one word, only the characters between what they
 * share at either end are marked, if that is at least half the longer word
 * (an accent, an apostrophe, a capital); otherwise the whole word is.
 */
export function lineDiff(before: string, after: string): DiffPart[] {
  if (before === after) return before ? [{ kind: "same", text: before }] : [];
  const ta = before.split(SPLIT).filter(Boolean);
  const tb = after.split(SPLIT).filter(Boolean);
  const wordsA = ta.flatMap((t, i) => (isSpaceRun(t) ? [] : [i]));
  const wordsB = tb.flatMap((t, j) => (isSpaceRun(t) ? [] : [j]));
  const out: DiffPart[] = [];
  // Token positions reached on each side: everything before them is said.
  let pa = 0;
  let pb = 0;
  const gap = (toA: number, toB: number) => {
    gapParts(ta.slice(pa, toA).join(""), tb.slice(pb, toB).join(""), out);
    pa = toA;
    pb = toB;
  };
  for (const s of stretches(
    wordsA.map((i) => ta[i]),
    wordsB.map((j) => tb[j])
  )) {
    if (s.kind !== "same") continue;
    const [ia, ib] = [wordsA[s.a], wordsB[s.b]];
    gap(ia, ib);
    push(out, "same", ta[ia]);
    pa = ia + 1;
    pb = ib + 1;
  }
  gap(ta.length, tb.length);
  return out;
}

/** What lies between two shared words (or a line's edge), on each side, said into `out`. */
function gapParts(a: string, b: string, out: DiffPart[]): void {
  if (a === b) return push(out, "same", a);
  // Nothing but spaces between the same two words: the spacing is the change, marked whole on both sides.
  if ((a === "" || isSpaceRun(a)) && (b === "" || isSpaceRun(b))) {
    push(out, "removed", a);
    return push(out, "added", b);
  }
  // Words differ: the spaces the gap opens and closes with alike on both sides are not part of the change.
  const lead = commonEnd(a, b, 1);
  const trail = commonEnd(a.slice(lead.length), b.slice(lead.length), -1);
  const midA = a.slice(lead.length, a.length - trail.length);
  const midB = b.slice(lead.length, b.length - trail.length);
  push(out, "same", lead);
  if (midA && midB && !SPLIT.test(midA) && !SPLIT.test(midB)) charParts(midA, midB, out);
  else {
    push(out, "removed", midA);
    push(out, "added", midB);
  }
  push(out, "same", trail);
}

/** The run of spaces both texts open with (`dir` 1) or close with (-1). */
function commonEnd(a: string, b: string, dir: 1 | -1): string {
  let n = 0;
  const at = (s: string, k: number) => (dir === 1 ? s[k] : s[s.length - 1 - k]);
  while (n < a.length && n < b.length && at(a, n) === at(b, n) && isSpaceRun(at(a, n))) n++;
  return dir === 1 ? a.slice(0, n) : a.slice(a.length - n);
}

/** Characters as a reader counts them: an accent and its letter are one, so no mark ever splits them. */
function graphemes(text: string): string[] {
  const Segmenter = (Intl as { Segmenter?: typeof Intl.Segmenter }).Segmenter;
  return Segmenter ? Array.from(new Segmenter(undefined, { granularity: "grapheme" }).segment(text), (s) => s.segment) : Array.from(text);
}

/** One word in place of another: the characters between what they share at either end, if they share at least half. */
function charParts(a: string, b: string, out: DiffPart[]): void {
  const ga = graphemes(a);
  const gb = graphemes(b);
  let start = 0;
  while (start < ga.length && start < gb.length && ga[start] === gb[start]) start++;
  let end = 0;
  while (end < ga.length - start && end < gb.length - start && ga[ga.length - 1 - end] === gb[gb.length - 1 - end]) end++;
  if ((start + end) * 2 < Math.max(ga.length, gb.length)) {
    push(out, "removed", a);
    return push(out, "added", b);
  }
  push(out, "same", ga.slice(0, start).join(""));
  push(out, "removed", ga.slice(start, ga.length - end).join(""));
  push(out, "added", gb.slice(start, gb.length - end).join(""));
  push(out, "same", ga.slice(ga.length - end).join(""));
}

/** Add a part, joined to the last where it is of the same kind; an empty one is nothing. */
function push(out: DiffPart[], kind: DiffPart["kind"], text: string): void {
  if (!text) return;
  const last = out.at(-1);
  if (last?.kind === kind) last.text += text;
  else out.push({ kind, text });
}

/** Whether two lines share any word, so that a diff of them says more than the two lines do. */
export const sharesWords = (parts: readonly DiffPart[]): boolean => parts.some((p) => p.kind === "same" && !isSpaceRun(p.text));

/**
 * Each part with its text as a person is shown it: the whitespace that
 * matters made visible by `visibleWhitespace()`, worked out on the whole
 * line each part is in -- which keeps a line's length, so every part keeps
 * its place.
 */
export function visibleParts(parts: readonly DiffPart[]): DiffPart[] {
  const side = (kind: DiffPart["kind"]) => visibleWhitespace(parts.filter((p) => p.kind !== kind).map((p) => p.text).join(""));
  const shown = { before: side("added"), after: side("removed") };
  let [at, bt] = [0, 0];
  return parts.map(({ kind, text }) => {
    const from = kind === "added" ? bt : at;
    const visible = (kind === "added" ? shown.after : shown.before).slice(from, from + text.length);
    if (kind !== "added") at += text.length;
    if (kind !== "removed") bt += text.length;
    return { kind, text: visible };
  });
}

/** One side of a diff, each piece marked where it differs: `before` without what is added, `after` without what is removed. */
export function sideOf(parts: readonly DiffPart[], side: "before" | "after"): Marked[] {
  const out: Marked[] = [];
  for (const { kind, text } of parts) {
    if (kind === (side === "before" ? "added" : "removed")) continue;
    const changed = kind !== "same";
    const last = out.at(-1);
    if (last && last.changed === changed) last.text += text;
    else out.push({ text, changed });
  }
  return out;
}

/** Marks a changed line two ways: both sides with the whitespace that matters made visible, each piece marked or not. */
export function lineMarks(before: string, after: string): { before: Marked[]; after: Marked[] } {
  const parts = lineDiff(before, after);
  // Each side made visible on its own: a space both share can be at the edge of one line and inside the other.
  const visible = (pieces: Marked[]) => {
    const shown = visibleWhitespace(pieces.map((m) => m.text).join(""));
    let at = 0;
    return pieces.map(({ text, changed }) => ({ text: shown.slice(at, (at += text.length)), changed }));
  };
  return { before: visible(sideOf(parts, "before")), after: visible(sideOf(parts, "after")) };
}

/** A line diff in plain text, `git diff --word-diff`'s marks round what is removed and added. */
export const diffText = (parts: readonly DiffPart[]): string =>
  parts.map(({ kind, text }) => (kind === "same" ? text : kind === "removed" ? `[-${text}-]` : `{+${text}+}`)).join("");

/** Spaces between words; never a line or slide end, which are tokens of their own. */
const isSpace = (token: string) => token !== "\n" && token !== "\f" && /^\s+$/.test(token);

/**
 * Which tokens of each side differ from the other's: the comparison's
 * side-by-side view of two songs, where a line or slide end (`\n`, `\f`) is
 * a token of its own.
 *
 * Words (and line and slide ends) are matched as the longest sequence the
 * two share. Spaces are not matched on their own: a space is as common as
 * any token, and matching them freely sets a space in a rewritten line
 * against one in the other version's, which splits a changed line into
 * marked words with unmarked gaps between. Instead the spaces between two
 * words that both sides share, next to each other, are compared as they
 * are, so a non-breaking or doubled space is marked; any other run of
 * spaces is marked only where the words on both sides of it are.
 *
 * Past a size no song reaches, every token is marked rather than spend
 * seconds and hundreds of megabytes on one pair.
 */
export function diffTokens(a: readonly string[], b: readonly string[]): [boolean[], boolean[]] {
  const ma = a.map(() => true);
  const mb = b.map(() => true);
  if (a.length * b.length > MAX_PAIRS) return [ma, mb];
  const wordsA = a.flatMap((t, i) => (isSpace(t) ? [] : [i]));
  const wordsB = b.flatMap((t, j) => (isSpace(t) ? [] : [j]));
  const partnerA = new Map<number, number>();
  const partnerB = new Map<number, number>();
  for (const [x, y] of lcs(wordsA.map((i) => a[i]), wordsB.map((j) => b[j]))) {
    partnerA.set(wordsA[x], wordsB[y]);
    partnerB.set(wordsB[y], wordsA[x]);
    ma[wordsA[x]] = false;
    mb[wordsB[y]] = false;
  }
  markSpaces(a, b, ma, partnerA);
  markSpaces(b, a, mb, partnerB);
  return [ma, mb];
}

/** Decide each run of spaces on one side, as `diffTokens` describes. */
function markSpaces(mine: readonly string[], theirs: readonly string[], marks: boolean[], partner: Map<number, number>): void {
  // The edges of the group stand for matched words, so a group that opens with a space compares it.
  const partnerOf = (k: number) => (k < 0 ? -1 : k >= mine.length ? theirs.length : partner.get(k));
  const between = (tokens: readonly string[], from: number, to: number) => tokens.slice(from + 1, to).join("");
  for (let k = 0; k < mine.length; k++) {
    if (!isSpace(mine[k])) continue;
    let prev = k - 1;
    while (prev >= 0 && isSpace(mine[prev])) prev--;
    let next = k + 1;
    while (next < mine.length && isSpace(mine[next])) next++;
    const [p, n] = [partnerOf(prev), partnerOf(next)];
    const adjacent = p !== undefined && n !== undefined && theirs.slice(p + 1, n).every(isSpace);
    marks[k] = adjacent
      ? between(mine, prev, next) !== between(theirs, p, n)
      : (prev < 0 || marks[prev]) && (next >= mine.length || marks[next]);
  }
}
