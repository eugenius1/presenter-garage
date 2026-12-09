import type { RawDoc } from "./decode";
import type { LineChange } from "./fixes";
import { lcs } from "./lcs";
import { textBoxAddresses, type PresentationDoc } from "./presentation";
import { canonical, colorName, readStructure, type PresentationStructure, type StructureRequest } from "./structure";
import { keyOf, linkKey } from "./structure-diff";

/**
 * A revert worked out as ordinary edits: what makes a presentation read
 * again as an earlier version of itself -- a ProPresenter 22 document at
 * one of its revisions -- said as the line edits and structural changes a
 * person can already plan and choose one by one (`plan_slide_edits`).
 *
 * Nothing here writes, and nothing is written around the edits: they are
 * planned, chosen, written and read back as any others are (AGENTS.md).
 * Whatever no such edit can make -- a slide or a group deleted since,
 * which would have to be made anew, macros taken off or reordered, a text
 * box added -- is a gap, said in what it is about and never dropped.
 *
 * Everything is matched by uuid, as the history view compares two
 * revisions (`structure-diff.ts`): a slide by its cue's, a group by its
 * own, a text box by its element's. Structured, never sentences, for the
 * reason in CONTRIBUTING.md's *Localisation*.
 */

/** One version of a presentation, decoded. */
export interface RevertSide {
  raw: RawDoc;
  doc: PresentationDoc;
}

/** A slide as a person finds it, in the revision (in the presentation now for none: a slide the revision has, or had): its place in ProPresenter's order, from 1, and its group (empty for none). */
export interface RevertSlide {
  slide: number;
  group: string;
}

/**
 * What the edits cannot put back.
 *
 * - `slideGone`, `groupGone`: there then and deleted since; putting it back would make a new one.
 * - `groupsReordered`: the groups come in another order; no edit moves a group.
 * - `groupLook`: a group kept its name but not its colour or its tie to a configured group; a rename alone sets those.
 * - `noUuid`: a slide or group with no uuid to match it by, now or then.
 * - `unplaced`: a slide that was in no group then and is in one now, or the other way round.
 * - `boxes`: a slide whose text boxes are not the same ones then and now, or two of whose boxes cannot be told apart.
 * - `macros`: a slide given a macro since, or its macros reordered or switched on or off, or more than one taken off.
 * - `emptyBox`: a text box with no line to put words beside.
 */
export type RevertGap =
  | { kind: "slideGone"; at: RevertSlide }
  | { kind: "groupGone"; name: string }
  | { kind: "groupsReordered" }
  | { kind: "groupLook"; name: string }
  | { kind: "noUuid" }
  | { kind: "unplaced"; at: RevertSlide }
  | { kind: "boxes"; at: RevertSlide }
  | { kind: "macros"; at: RevertSlide }
  | { kind: "emptyBox"; at: RevertSlide };

export interface RevertEdits {
  /** Line edits, naming lines as the presentation reads now. */
  lines: LineChange[];
  /** Structural changes, naming slides and groups as it reads now. */
  structure: StructureRequest[];
  gaps: RevertGap[];
}

const key = (uuid: string | undefined) => uuid?.toLowerCase();

/** Each slide's place and group, as a person finds it. */
function slideAt(structure: PresentationStructure, index: number): RevertSlide {
  const groupIndex = structure.slides[index].groupIndex;
  return { slide: index + 1, group: groupIndex === undefined ? "" : (structure.groups[groupIndex]?.name ?? "") };
}

/** A text box's identity on its slide: its element's uuid, or failing one, where it sits. */
function boxKeys(raw: RawDoc): Map<number, string> {
  const doc = raw as any;
  const cues = new Map<string | undefined, any>((doc.cues ?? []).map((cue: any) => [cue?.uuid?.string, cue]));
  return new Map(
    textBoxAddresses(raw).map(({ boxIndex, cueUuid, actionIndex, elementIndex }) => {
      const element = cues.get(cueUuid)?.actions?.[actionIndex]?.slide?.presentation?.base_slide?.elements?.[elementIndex]?.element;
      return [boxIndex, key(element?.uuid?.string) ?? `${actionIndex}:${elementIndex}`];
    })
  );
}

/** A slide's text boxes, by identity, each as its index in the file and its lines. */
function boxesBySlide(side: RevertSide): { boxes: Map<number, Map<string, { boxIndex: number; lines: string[] }>>; twice: Set<number> } {
  const keys = boxKeys(side.raw);
  const boxes = new Map<number, Map<string, { boxIndex: number; lines: string[] }>>();
  /** Slides two of whose boxes share an identity: which is which cannot be told. */
  const twice = new Set<number>();
  for (const box of side.doc.textBoxes) {
    const slide = boxes.get(box.slideIndex) ?? new Map();
    const key = keys.get(box.boxIndex)!;
    if (slide.has(key)) twice.add(box.slideIndex);
    slide.set(key, { boxIndex: box.boxIndex, lines: box.lines.map((l) => l.text) });
    boxes.set(box.slideIndex, slide);
  }
  return { boxes, twice };
}

/**
 * The line edits that make one box's lines `now` read as `then`. Lines
 * both have, in the same order, stay; between two of them, the lines now
 * there take the words then there one for one, and the rest are removed
 * from the start of the run, or the words left over added after the last
 * line kept or changed (before the next one, where the run opens the box).
 * Lines to remove at the end of the box are removed with the line kept
 * before them, whose words the box's last line then takes: a box's last
 * line cannot be removed with the one before it (`lastLines`). Undefined
 * for a box with no line to add words beside.
 */
export function boxEdits(boxIndex: number, now: readonly string[], then: readonly string[]): LineChange[] | undefined {
  const edits: LineChange[] = [];
  let i = 0;
  let j = 0;
  for (const [toI, toJ] of [...lcs(now, then), [now.length, then.length] as [number, number]]) {
    const x = toI - i;
    const y = toJ - j;
    const both = Math.min(x, y);
    if (toI === now.length && y === 0 && x >= 2 && i > 0) {
      // Words added before that kept line go before the last line instead, which takes its words: never beside a line removed.
      for (const e of edits) if (e.insert === "before" && e.lineIndex === i - 1) e.lineIndex = now.length - 1;
      for (let k = i - 1; k < now.length - 1; k++) edits.push({ boxIndex, lineIndex: k, text: null });
      if (now.at(-1) !== now[i - 1]) edits.push({ boxIndex, lineIndex: now.length - 1, text: now[i - 1] });
      break;
    }
    // Removed from the start of the run: removing a box's last line with the one before it is refused (`lastLines`).
    const extra = x - both;
    for (let k = 0; k < extra; k++) edits.push({ boxIndex, lineIndex: i + k, text: null });
    for (let k = 0; k < both; k++) {
      if (now[i + extra + k] !== then[j + k]) edits.push({ boxIndex, lineIndex: i + extra + k, text: then[j + k] });
    }
    if (y > both) {
      const after = both > 0 ? i + extra + both - 1 : i > 0 ? i - 1 : undefined;
      const before = toI < now.length ? toI : undefined;
      if (after === undefined && before === undefined) return undefined;
      for (let k = j + both; k < toJ; k++) {
        edits.push({ boxIndex, lineIndex: (after ?? before)!, text: then[k], insert: after !== undefined ? "after" : "before" });
      }
    }
    i = toI + 1;
    j = toJ + 1;
  }
  return edits;
}

/** Which macro, as the history view tells them apart: by uuid, or failing one by name. */
const macroKey = (m: { uuid?: string; name: string; actionName: string }) => keyOf(m.uuid, m.name || m.actionName);

/** How a macro is named in a request: its uuid, or failing one its name. */
const macroName = (m: { uuid?: string; name: string; actionName: string }) => m.uuid ?? (m.name || m.actionName);

/**
 * The edits that make `now` read as `then`, and what they cannot put back.
 * Gaps are worked out first and the edits beside them, so a caller that
 * refuses a revert with gaps can say all of them at once.
 */
export function revertEdits(now: RevertSide, then: RevertSide): RevertEdits {
  const sN = readStructure(now.raw);
  const sT = readStructure(then.raw);
  const lines: LineChange[] = [];
  const structure: StructureRequest[] = [];
  const gaps: RevertGap[] = [];

  if ([...sN.groups, ...sT.groups].some((g) => !g.uuid) || [...sN.slides, ...sT.slides].some((s) => !s.cueUuid)) {
    return { lines, structure, gaps: [{ kind: "noUuid" }] };
  }

  // Groups, by uuid.
  const groupNow = new Map(sN.groups.map((g, i) => [key(g.uuid), i]));
  const groupThen = new Map(sT.groups.map((g, i) => [key(g.uuid), i]));
  for (const g of sT.groups) if (!groupNow.has(key(g.uuid))) gaps.push({ kind: "groupGone", name: g.name });
  const shared = sN.groups.flatMap((g, i) => (groupThen.has(key(g.uuid)) ? [i] : []));
  if (canonical(shared.map((i) => key(sN.groups[i].uuid))) !== canonical(sT.groups.filter((g) => groupNow.has(key(g.uuid))).map((g) => key(g.uuid)))) {
    gaps.push({ kind: "groupsReordered" });
  }
  for (const i of shared) {
    const [n, t] = [sN.groups[i], sT.groups[groupThen.get(key(sN.groups[i].uuid))!]];
    if (n.name !== t.name) structure.push({ kind: "renameGroup", groupIndex: i, name: t.name });
    else if (colorName(n.color) !== colorName(t.color) || linkKey(n.link) !== linkKey(t.link)) gaps.push({ kind: "groupLook", name: t.name });
  }

  // Slides, by their cue's uuid.
  const slideNow = new Map(sN.slides.map((s, i) => [key(s.cueUuid), i]));
  const slideThen = new Map(sT.slides.map((s, i) => [key(s.cueUuid), i]));
  for (const [k, i] of slideThen) if (!slideNow.has(k)) gaps.push({ kind: "slideGone", at: slideAt(sT, i) });
  const removed: StructureRequest[] = [];
  for (const [k, i] of slideNow) if (!slideThen.has(k)) removed.push({ kind: "removeSlide", slideIndex: i });
  const groupKeyOf = (s: PresentationStructure, i: number) => {
    const g = s.slides[i].groupIndex;
    return g === undefined ? undefined : key(s.groups[g].uuid);
  };
  for (const [k, i] of slideNow) {
    const t = slideThen.get(k);
    if (t !== undefined && (groupKeyOf(sN, i) === undefined) !== (groupKeyOf(sT, t) === undefined)) gaps.push({ kind: "unplaced", at: slideAt(sT, t) });
  }

  // Slides into place: within each group, those still in the order they had then stay, and the rest
  // are moved before the next of those, or to the group's end, in the order they had then.
  const moves: StructureRequest[] = [];
  for (const g of sT.groups) {
    const toGroup = groupNow.get(key(g.uuid));
    if (toGroup === undefined) continue;
    const then = g.cues.map(key).filter((k): k is string => k !== undefined && slideNow.has(k));
    const thenSet = new Set(then);
    const now = sN.groups[toGroup].cues.map(key).filter((k): k is string => k !== undefined && thenSet.has(k));
    const kept = new Set(lcs(now, then).map(([, j]) => then[j]));
    for (const [j, k] of then.entries()) {
      if (kept.has(k)) continue;
      const next = then.slice(j + 1).find((c) => kept.has(c));
      moves.push({ kind: "moveSlide", slideIndex: slideNow.get(k)!, toGroup, ...(next !== undefined && { beforeSlide: slideNow.get(next)! }) });
    }
  }

  // Each slide both have: its macros, and the words in its boxes.
  const { boxes: boxesNow, twice: twiceNow } = boxesBySlide(now);
  const { boxes: boxesThen, twice: twiceThen } = boxesBySlide(then);
  const macros: StructureRequest[] = [];
  for (const [k, i] of slideNow) {
    const t = slideThen.get(k);
    if (t === undefined) continue;
    const at = slideAt(sT, t);

    const mN = sN.slides[i].macros;
    const mT = sT.slides[t].macros;
    const same = (a: (typeof mN)[number], b: (typeof mN)[number]) => macroKey(a) === macroKey(b) && a.enabled === b.enabled;
    if (mN.length === mT.length) {
      for (const [p, m] of mN.entries()) {
        if (same(m, mT[p])) continue;
        if (m.enabled !== mT[p].enabled || macroKey(m) === macroKey(mT[p])) gaps.push({ kind: "macros", at });
        else macros.push({ kind: "swapMacro", slideIndex: i, from: macroName(m), to: macroName(mT[p]) });
      }
    } else if (mT.length === mN.length + 1 && mN.every((m, p) => same(m, mT[p]))) {
      macros.push({ kind: "addMacro", slideIndex: i, macro: macroName(mT.at(-1)!) });
    } else gaps.push({ kind: "macros", at });

    const bN = boxesNow.get(i) ?? new Map();
    const bT = boxesThen.get(t) ?? new Map();
    if (twiceNow.has(i) || twiceThen.has(t) || canonical([...bN.keys()].sort()) !== canonical([...bT.keys()].sort())) {
      gaps.push({ kind: "boxes", at });
      continue;
    }
    for (const [box, { boxIndex, lines: was }] of bN) {
      const edits = boxEdits(boxIndex, was, bT.get(box)!.lines);
      if (edits === undefined) gaps.push({ kind: "emptyBox", at });
      else lines.push(...edits);
    }
  }

  // Groups made since go once the slides in them are removed; then in the order planning makes them anyway.
  const drops: StructureRequest[] = sN.groups.flatMap((g, i) => (groupThen.has(key(g.uuid)) ? [] : [{ kind: "dropGroup" as const, groupIndex: i }]));
  structure.push(...macros, ...moves, ...removed, ...drops);
  return { lines, structure, gaps: dedupe(gaps) };
}

/** Each gap once: a slide whose macros differ in two places is one gap. */
function dedupe(gaps: readonly RevertGap[]): RevertGap[] {
  const seen = new Set<string>();
  return gaps.filter((g) => {
    const k = canonical(g);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
