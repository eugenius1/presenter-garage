import { stretches } from "@presenter-garage/core/lib/word-diff";
import { alignGroups } from "./diff";
import type { Group, Song } from "./song";

/**
 * Two versions of a song compared for their words alone (#157): what a
 * person reads to choose the better words, without the changes that are
 * only layout. Each pair of groups, as the side-by-side view lines them up,
 * is read as one run of words, so a verse split across slides another way,
 * or a line broken at another place, is no change at all; and so are
 * spacing, `.,;:` at the end of a word (which reflow moves), and the team's
 * line markers (`(2x)`, `bis`), which matching songs by their words sets
 * aside too. Case counts -- not every team's slides are in capitals -- but
 * a change in case alone is marked as one, for whoever would rather not
 * see it.
 *
 * Group names, macros and the order of slides are not words: the full view
 * has them.
 */

/** At most this many words out and this many in, and a change is a word or two to read one by one. */
export const SMALL_WORDS = 3;

/** Words shown either side of a change, to read it by. */
export const CONTEXT_WORDS = 3;

/**
 * One place two versions' words differ: the words only one side has, each
 * as written, and the words around it, as the base workspace writes them.
 * - `small`: at most `SMALL_WORDS` out and in, a spelling or a word swapped,
 *   read one by one. `large`: more, or a group only one side has, a choice
 *   for the song.
 * - `caseOnly`: the words out and the words in are the same but for case.
 */
export interface WordChange {
  size: "small" | "large";
  caseOnly?: true;
  removed: string[];
  added: string[];
  before: string[];
  after: string[];
}

/**
 * The changes in one pair of groups, `row` being its place in the
 * side-by-side view, small first. `ignoringCase` is the same group compared
 * with case ignored, given only where that is not simply `changes` without
 * those that are `caseOnly`: a change mixing case with a real one reads
 * differently once case is set aside.
 */
export interface GroupWords {
  row: number;
  group: { a?: string; b?: string };
  changes: WordChange[];
  ignoringCase?: WordChange[];
}

/** How many songs' words differ, and how many changes of each size: counts, no words. */
export interface WordCounts {
  songs: number;
  small: number;
  large: number;
}

/** A word as written, and what it is compared as. */
interface Word {
  text: string;
  key: string;
}

const SPACES = /[\s   ]+/;
const END_PUNCTUATION = /[.,;:]+$/;

/** A group's words in order, as compared: every slide and line run together, markers removed, a word of nothing but `.,;:` left out. */
function wordsOf(group: Group, markers: readonly RegExp[]): Word[] {
  const out: Word[] = [];
  for (const slide of group.slides) {
    for (const line of slide.lines) {
      let text = line.normalize("NFC");
      for (const marker of markers) text = text.replace(marker, " ");
      for (const word of text.split(SPACES)) {
        const key = word.replace(END_PUNCTUATION, "");
        if (key) out.push({ text: word, key });
      }
    }
  }
  return out;
}

/** Every pair of groups whose words differ, in the side-by-side view's order. */
export function wordChangesOf(a: Song, b: Song, base: "a" | "b", markers: readonly RegExp[] = []): GroupWords[] {
  const out: GroupWords[] = [];
  alignGroups(a.groups, b.groups).forEach(([ga, gb], row) => {
    const group = { ...(ga && { a: ga.name }), ...(gb && { b: gb.name }) };
    const [wa, wb] = [ga ? wordsOf(ga, markers) : [], gb ? wordsOf(gb, markers) : []];
    // A group only one side has is all one change, and a choice for the song however short.
    if (!ga || !gb) {
      if (wa.length || wb.length) out.push({ row, group, changes: [{ size: "large", removed: wa.map((w) => w.text), added: wb.map((w) => w.text), before: [], after: [] }] });
      return;
    }
    const changes = changesOf(wa, wb, base, (w) => w.key);
    if (changes.length === 0) return;
    const caseless = changesOf(wa, wb, base, (w) => w.key.toLocaleLowerCase());
    const sameOnceCaseless = JSON.stringify(caseless) === JSON.stringify(changes.filter((c) => !c.caseOnly));
    out.push({ row, group, changes, ...(!sameOnceCaseless && { ignoringCase: caseless }) });
  });
  return out;
}

/** The changes between two runs of words, compared by `key`, small first and otherwise in order. */
function changesOf(wa: readonly Word[], wb: readonly Word[], base: "a" | "b", key: (w: Word) => string): WordChange[] {
  const changes: WordChange[] = [];
  const around = base === "a" ? wa : wb;
  for (const s of stretches(wa, wb, key)) {
    if (s.kind !== "gap") continue;
    const removed = wa.slice(...s.a);
    const added = wb.slice(...s.b);
    const [from, to] = base === "a" ? s.a : s.b;
    const lower = (words: readonly Word[]) => words.map((w) => w.key.toLocaleLowerCase()).join(" ");
    changes.push({
      size: removed.length <= SMALL_WORDS && added.length <= SMALL_WORDS ? "small" : "large",
      ...(removed.length > 0 && added.length > 0 && lower(removed) === lower(added) && { caseOnly: true as const }),
      removed: removed.map((w) => w.text),
      added: added.map((w) => w.text),
      before: around.slice(Math.max(0, from - CONTEXT_WORDS), from).map((w) => w.text),
      after: around.slice(to, to + CONTEXT_WORDS).map((w) => w.text),
    });
  }
  // Stable: each size keeps the order the song reads in.
  return [...changes.filter((c) => c.size === "small"), ...changes.filter((c) => c.size === "large")];
}

/** The counts over every pair's groups, case counting. */
export function wordCounts(groupsOf: readonly (readonly GroupWords[])[]): WordCounts {
  const changes = groupsOf.flatMap((groups) => groups.flatMap((g) => g.changes));
  return {
    songs: groupsOf.filter((groups) => groups.length > 0).length,
    small: changes.filter((c) => c.size === "small").length,
    large: changes.filter((c) => c.size === "large").length,
  };
}
