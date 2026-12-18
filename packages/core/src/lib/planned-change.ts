import type { MarkedSet } from "./marked-set";
import type { LookChange } from "./style-look";
import { canonical, colorName, type GroupLink, type GroupLook, type GroupRename, type MacroRef, type MacroSwap, type SlidePlace } from "./structure";

/**
 * A structural change as a plan reports it, to the model and to the person
 * choosing: what each kind's `view()` gives (`edit.ts`). Plain data, no
 * words, said by `change-words.ts` in the language of whoever reads it.
 * It carries every part of the change that is written, so that a person
 * can be told all of it: a uuid where two names alone would read the same.
 */

/** A group as a plan shows it: its name, its colour in words, and the configured group it is tied to. */
export interface PlannedGroup {
  name: string;
  color: string;
  linkedTo?: string;
}

/** Where a slide is or goes: its group, and the slide it is before there, unless it is the last, or for a copy, right after. */
export interface PlannedPlace {
  groupIndex: number;
  group: string;
  beforeSlide?: number;
  /** The slide it goes right after, wherever that slide is when the change is made: a copy given no place. */
  afterSlide?: number;
  /** At the group's end: its last slide when planned, which it follows; unset with neither of the above for a group with no slides. */
  lastSlide?: number;
}

/** A configured group a group is tied to, as said: by name, its uuid beside it only where the name alone would not tell, or by uuid. */
export interface PlannedTie {
  name?: string;
  uuid?: string;
}

/** A macro or collection as said: its name, and its uuid where the name alone would read the same on both sides (null: none). */
export interface PlannedRef {
  name: string;
  uuid?: string | null;
}

/** One structural change of a plan, as the model and the person both see it. */
export type PlannedChange =
  | {
      n: number;
      kind: "renameGroup";
      groupIndex: number;
      slides: number[];
      before: PlannedGroup;
      after: PlannedGroup;
      /** Set where the colour is written at all, compared exactly; `sameToEye` where its name in words does not change. */
      recolored?: { sameToEye?: true };
      /** The tie it loses, where it loses one. */
      untied?: PlannedTie;
      /** The tie it gets instead of the one it has, where that changes. */
      retied?: { from: PlannedTie; to: PlannedTie };
      /** Its colour and tie are a revision's, as a revert puts them back, not the configured group's. */
      restored?: true;
    }
  | {
      n: number;
      kind: "swapMacro";
      slideIndex: number;
      /** Among the slide's macros. */
      macroIndex: number;
      group?: string;
      before: string;
      after: string;
      /** The uuids, where both macros have one name. */
      uuids?: { before: string | null; after: string | null };
      /** The collection the slide records the macro as in, where it records one. */
      collection?: { before?: string; after: string };
      /** That collection where it changes, as said. */
      recorded?: { before?: PlannedRef; after: PlannedRef };
      /** The action's own name, where it is renamed to match. */
      actionName?: { before: string; after: string };
    }
  | {
      n: number;
      kind: "addMacro";
      slideIndex: number;
      group?: string;
      macro: string;
      collection?: string;
      /** The slide whose macro action the new one is stored as. */
      like: number;
    }
  | {
      n: number;
      kind: "removeMacro";
      slideIndex: number;
      /** Among the slide's macros. */
      macroIndex: number;
      group?: string;
      macro: string;
    }
  | { n: number; kind: "moveSlide"; slideIndex: number; from: PlannedPlace; to: PlannedPlace }
  | { n: number; kind: "duplicateSlide"; slideIndex: number; group?: string; to: PlannedPlace }
  /**
   * A new slide made from slide `like`, the first of its text boxes holding
   * words reading `lines` instead of `was`; where none of its lines go,
   * `adds` are the lines put beside them.
   */
  | { n: number; kind: "addSlide"; like: number; group?: string; lines: string[]; was: string[]; adds?: string[]; to: PlannedPlace }
  | { n: number; kind: "removeSlide"; slideIndex: number; group: string; lines: string[]; macros: string[] }
  | {
      n: number;
      kind: "dropGroup";
      groupIndex: number;
      name: string;
      /** The slides it holds now, each moved or removed by another change of the plan. */
      slides: number[];
      /** Each arrangement naming it, and the positions in it that go. */
      arrangements: { name: string; positions: number[] }[];
    }
  | {
      n: number;
      kind: "applyStyle";
      slideIndex: number;
      group?: string;
      /** The style's name, and the theme it is a style of, or the presentation whose slide it is. */
      style: string;
      theme?: string;
      from?: string;
      /** Every line of its words, box after box: what it reads before and after. */
      lines: string[];
      /** What of its look changes, each as it is and as it would be. */
      look: LookChange[];
    }
  | {
      n: number;
      kind: "renamePresentation";
      /** The file's name, without its extension, as it is and as it would be. */
      before: string;
      after: string;
      /** The name it holds inside it now, which becomes `after` too; unset where it holds none. */
      inner?: string;
      /** The duplicate set it is in, where the rename marks a copy. */
      set?: MarkedSet;
      /** The team's rules with an exception naming it by the name it has now. */
      exceptions?: string[];
    }
  | {
      n: number;
      kind: "movePresentation";
      /** The file's name, without its extension, which it keeps. */
      name: string;
      /** The library it is in, and the one it goes to. */
      before: string;
      after: string;
      /** The team's rules with an exception naming it in the library it leaves, and in the one it goes to. */
      exceptions?: string[];
      exceptionsThere?: string[];
    };

/** `configured` names the configured group a tie with no name of its own is to. */
export const plannedGroup = ({ name, color, link }: GroupLook, configured?: string): PlannedGroup => {
  // "name (uuid)", or what the file keeps: a database's groups often keep no name, and a rename writes both.
  const tiedTo = link?.name ?? configured;
  return { name, color: colorName(color), ...(link && { linkedTo: tiedTo && link.uuid ? `${tiedTo} (${link.uuid})` : tiedTo || link.uuid || "" }) };
};

/**
 * A group renamed as said: its colour where it is written, compared
 * exactly, since a difference too small to show is still written; and its
 * tie where it changes. Said alike on both sides, though a database's group
 * often keeps the uuid without the name a rename writes: by the configured
 * group's name, its uuid only where no configured group has it, or beside a
 * name both sides share.
 */
export function plannedRename(n: number, { groupIndex, slides, before, after, configured, restored }: GroupRename): Extract<PlannedChange, { kind: "renameGroup" }> {
  const [wasName, willName] = [before.link?.name ?? configured?.before, after.link?.name ?? configured?.after];
  const tie = (link: GroupLink | undefined, name: string | undefined): PlannedTie => {
    if (!name) return link?.uuid ? { uuid: link.uuid } : {};
    return wasName === willName && link?.uuid ? { name, uuid: link.uuid } : { name };
  };
  const [was, will] = [tie(before.link, wasName), tie(after.link, willName)];
  const recolored = canonical(before.color) !== canonical(after.color);
  return {
    n,
    kind: "renameGroup",
    groupIndex,
    slides,
    before: plannedGroup(before, configured?.before),
    after: plannedGroup(after, configured?.after),
    ...(recolored && { recolored: colorName(before.color) === colorName(after.color) ? { sameToEye: true as const } : {} }),
    ...(before.link && !after.link
      ? { untied: was }
      : after.link && canonical(after.link) !== canonical(before.link)
        ? { retied: { from: was, to: will } }
        : {}),
    ...(restored && { restored }),
  };
}

/** A macro swapped as said: names alone where they differ, with uuids where they do not, so nothing written goes unsaid. */
export function plannedSwap(n: number, { slideIndex, macroIndex, groupName, before, after }: MacroSwap): Extract<PlannedChange, { kind: "swapMacro" }> {
  const recorded = after.collection && canonical(after.collection) !== canonical(before.collection);
  const sameCollection = before.collection?.name === after.collection?.name;
  const ref = (c: NonNullable<MacroRef["collection"]>): PlannedRef => ({ name: c.name, ...(sameCollection && { uuid: c.uuid ?? null }) });
  return {
    n,
    kind: "swapMacro",
    slideIndex,
    macroIndex,
    ...inGroup(groupName),
    before: before.name,
    after: after.name,
    ...(before.name === after.name && { uuids: { before: before.uuid ?? null, after: after.uuid ?? null } }),
    ...(after.collection && { collection: { before: before.collection?.name, after: after.collection.name } }),
    ...(recorded && { recorded: { ...(before.collection && { before: ref(before.collection) }), after: ref(after.collection!) } }),
    ...(after.actionName !== before.actionName && { actionName: { before: before.actionName, after: after.actionName } }),
  };
}

export const plannedPlace = (place: SlidePlace): PlannedPlace => ({
  groupIndex: place.groupIndex,
  group: place.groupName,
  ...(place.beforeSlide !== undefined && { beforeSlide: place.beforeSlide }),
  ...(place.afterSlide !== undefined && (place.afterCue !== undefined ? { afterSlide: place.afterSlide } : { lastSlide: place.afterSlide })),
});

/** `{ group }` for a slide in a group, nothing for one in none. */
export const inGroup = (name: string | undefined) => (name !== undefined ? { group: name } : {});
