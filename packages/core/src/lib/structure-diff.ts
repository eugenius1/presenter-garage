import { lcs } from "./lcs";
import { colorName, type GroupLink, type PresentationStructure, type StructureSlide } from "./structure";

/**
 * What changed in a presentation's structure between two versions of it:
 * its groups, the order of its slides, the macros on each slide and its
 * arrangements -- everything `readStructure()` holds, which is what guard 4
 * compares on every write. The words are compared beside it, side by side
 * (`packages/node/src/commands/diff.ts`); this says what words cannot, a
 * slide moved or a group recoloured.
 *
 * Everything is matched by uuid, as ProPresenter itself ties a slide to its
 * group and a group to an arrangement, so a group renamed is a rename and
 * not one group gone and another come. Structured, never sentences, for the
 * reason in CONTRIBUTING.md's *Localisation*.
 */

/** A slide as a person finds it: its place in ProPresenter's order, from 1, and the group it is in (empty for none). */
export interface SlideAt {
  slide: number;
  group: string;
}

export type StructureDifference =
  | { kind: "groupAdded"; name: string }
  | { kind: "groupRemoved"; name: string }
  | { kind: "groupRenamed"; from: string; to: string }
  | { kind: "groupRecoloured"; name: string; from: string; to: string }
  /** Which configured group it is tied to, by name where it records one, else uuid; empty for none. */
  | { kind: "groupRelinked"; name: string; from: string; to: string }
  /** The groups both versions hold, in each one's order: a group with no slides moves without any slide moving. */
  | { kind: "groupsReordered"; from: string[]; to: string[] }
  | { kind: "slideAdded"; at: SlideAt }
  | { kind: "slideRemoved"; at: SlideAt }
  | { kind: "slideMoved"; from: SlideAt; to: SlideAt }
  | { kind: "macroAdded"; at: SlideAt; macro: string }
  | { kind: "macroRemoved"; at: SlideAt; macro: string }
  | { kind: "macroSwitched"; at: SlideAt; macro: string; on: boolean }
  | { kind: "macrosReordered"; at: SlideAt; from: string[]; to: string[] }
  | { kind: "arrangementAdded"; name: string }
  | { kind: "arrangementRemoved"; name: string }
  | { kind: "arrangementRenamed"; from: string; to: string }
  | { kind: "arrangementChanged"; name: string; from: string[]; to: string[] };

/** What an object is matched by: its uuid, whatever its case, or failing one its name. */
export const keyOf = (uuid: string | undefined, name: string) => (uuid ? `uuid:${uuid.toLowerCase()}` : `name:${name}`);

/**
 * Pair what two lists hold by key: those in both, in the later list's order,
 * and those in only one. Several with one key -- the same macro twice on a
 * slide -- are paired in order, so one of two taken away is still reported.
 */
function pairUp<T>(before: readonly T[], after: readonly T[], key: (item: T) => string) {
  const waiting = new Map<string, T[]>();
  for (const item of before) waiting.set(key(item), [...(waiting.get(key(item)) ?? []), item]);
  const both: (readonly [T, T])[] = [];
  const added: T[] = [];
  for (const item of after) {
    const match = waiting.get(key(item))?.shift();
    if (match === undefined) added.push(item);
    else both.push([match, item]);
  }
  const left = new Set([...waiting.values()].flat());
  return { both, added, removed: before.filter((item) => left.has(item)) };
}

/**
 * Whether what both lists hold comes in another order in the later one, and
 * if so each list's order of it: `both` is in the later order, so the earlier
 * order is that of `before`.
 */
function reorder<T>(before: readonly T[], both: readonly (readonly [T, T])[]): { was: T[]; now: T[] } | undefined {
  const places = both.map(([was]) => before.indexOf(was));
  if (places.every((place, i) => i === 0 || place > places[i - 1])) return undefined;
  const was = both.map(([item]) => item).sort((a, b) => before.indexOf(a) - before.indexOf(b));
  return { was, now: both.map(([, item]) => item) };
}

/** A version's slides with where a person finds each. */
function placed(structure: PresentationStructure) {
  return structure.slides.map((slide, i) => ({
    slide,
    at: { slide: i + 1, group: slide.groupIndex === undefined ? "" : (structure.groups[slide.groupIndex]?.name ?? "") },
    group: slide.groupIndex === undefined ? undefined : keyOf(structure.groups[slide.groupIndex]?.uuid, structure.groups[slide.groupIndex]?.name ?? ""),
  }));
}

const slideKey = ({ slide, at }: { slide: StructureSlide; at: SlideAt }) => keyOf(slide.cueUuid, `#${at.slide}`);

function groupChanges(before: PresentationStructure, after: PresentationStructure): StructureDifference[] {
  const { both, added, removed } = pairUp(before.groups, after.groups, (g) => keyOf(g.uuid, g.name));
  return [
    ...removed.map((g) => ({ kind: "groupRemoved" as const, name: g.name })),
    ...added.map((g) => ({ kind: "groupAdded" as const, name: g.name })),
    ...both.flatMap(([was, now]): StructureDifference[] => [
      ...(was.name !== now.name ? [{ kind: "groupRenamed" as const, from: was.name, to: now.name }] : []),
      ...(colorName(was.color) !== colorName(now.color)
        ? [{ kind: "groupRecoloured" as const, name: now.name, from: colorName(was.color), to: colorName(now.color) }]
        : []),
      ...(linkKey(was.link) !== linkKey(now.link)
        ? [{ kind: "groupRelinked" as const, name: now.name, from: linkName(was.link), to: linkName(now.link) }]
        : []),
    ]),
    ...[reorder(before.groups, both)].flatMap((moved) =>
      moved ? [{ kind: "groupsReordered" as const, from: moved.was.map((g) => g.name), to: moved.now.map((g) => g.name) }] : []
    ),
  ];
}

/** A group's tie to a configured group, as compared: its uuid whatever its case, and the name it records. */
export const linkKey = (link: GroupLink | undefined) => (link ? `${link.uuid?.toLowerCase() ?? ""} ${link.name ?? ""}` : "");
const linkName = (link: GroupLink | undefined) => link?.name || link?.uuid || "";

/**
 * Slides come and go by their cue's uuid. Of those in both, the longest run
 * still in the same order stayed where it was; the rest moved, and so did
 * one still in order but now in another group.
 */
function slideChanges(before: PresentationStructure, after: PresentationStructure): StructureDifference[] {
  const { both, added, removed } = pairUp(placed(before), placed(after), slideKey);
  const laterOrder = both.map(([, now]) => slideKey(now));
  const inBoth = new Set(laterOrder);
  const earlierOrder = placed(before).map(slideKey).filter((k) => inBoth.has(k));
  const kept = new Set(lcs(earlierOrder, laterOrder).map(([, j]) => laterOrder[j]));
  const moves = both.filter(([was, now]) => !kept.has(slideKey(now)) || was.group !== now.group);
  const macros = both.flatMap(([was, now]) => macroChanges(was.slide, now.slide, now.at));
  return [
    ...removed.map((s) => ({ kind: "slideRemoved" as const, at: s.at })),
    ...added.map((s) => ({ kind: "slideAdded" as const, at: s.at })),
    ...moves.map(([was, now]) => ({ kind: "slideMoved" as const, from: was.at, to: now.at })),
    ...macros,
  ];
}

function macroChanges(before: StructureSlide, after: StructureSlide, at: SlideAt): StructureDifference[] {
  const name = (m: { name: string; actionName: string }) => m.name || m.actionName;
  const { both, added, removed } = pairUp(before.macros, after.macros, (m) => keyOf(m.uuid, name(m)));
  return [
    ...removed.map((m) => ({ kind: "macroRemoved" as const, at, macro: name(m) })),
    ...added.map((m) => ({ kind: "macroAdded" as const, at, macro: name(m) })),
    ...both.flatMap(([was, now]) =>
      was.enabled !== now.enabled ? [{ kind: "macroSwitched" as const, at, macro: name(now), on: now.enabled }] : []
    ),
    // The order a slide's macros run in.
    ...[reorder(before.macros, both)].flatMap((moved) =>
      moved ? [{ kind: "macrosReordered" as const, at, from: moved.was.map(name), to: moved.now.map(name) }] : []
    ),
  ];
}

function arrangementChanges(before: PresentationStructure, after: PresentationStructure): StructureDifference[] {
  // A group in an arrangement by its name in that version, so one renamed reads as itself on each side.
  const namesIn = (structure: PresentationStructure) => {
    const names = new Map(structure.groups.flatMap((g) => (g.uuid ? [[g.uuid.toLowerCase(), g.name] as const] : [])));
    return (uuids: readonly (string | undefined)[]) => uuids.map((u) => (u && names.get(u.toLowerCase())) ?? "?");
  };
  const [earlierNames, laterNames] = [namesIn(before), namesIn(after)];
  const { both, added, removed } = pairUp(before.arrangements, after.arrangements, (a) => keyOf(a.uuid, a.name));
  return [
    ...removed.map((a) => ({ kind: "arrangementRemoved" as const, name: a.name })),
    ...added.map((a) => ({ kind: "arrangementAdded" as const, name: a.name })),
    ...both.flatMap(([was, now]): StructureDifference[] => {
      const [from, to] = [earlierNames(was.groups), laterNames(now.groups)];
      const order = (uuids: readonly (string | undefined)[]) => uuids.map((u) => u?.toLowerCase() ?? "").join(" ");
      return [
        ...(was.name !== now.name ? [{ kind: "arrangementRenamed" as const, from: was.name, to: now.name }] : []),
        ...(order(was.groups) !== order(now.groups) ? [{ kind: "arrangementChanged" as const, name: now.name, from, to }] : []),
      ];
    }),
  ];
}

/** Everything in the structure that differs from `before` to `after`, groups first, then slides and their macros, then arrangements. */
export function structureChanges(before: PresentationStructure, after: PresentationStructure): StructureDifference[] {
  return [...groupChanges(before, after), ...slideChanges(before, after), ...arrangementChanges(before, after)];
}
