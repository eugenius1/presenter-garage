import { colorName, type GroupLook, type SlidePlace } from "./structure";

/**
 * A structural change as a plan reports it, to the model and to the person
 * choosing: what each kind's `view()` gives (`edit.ts`). Plain data, said in
 * words by each surface.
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
  afterSlide?: number;
}

/** One structural change of a plan, as the model and the person both see it. */
export type PlannedChange =
  | { n: number; kind: "renameGroup"; groupIndex: number; slides: number[]; before: PlannedGroup; after: PlannedGroup }
  | {
      n: number;
      kind: "swapMacro";
      slideIndex: number;
      group?: string;
      before: string;
      after: string;
      /** The collection the slide records the macro as in, where it records one. */
      collection?: { before?: string; after: string };
    }
  | { n: number; kind: "addMacro"; slideIndex: number; group?: string; macro: string; collection?: string }
  | { n: number; kind: "moveSlide"; slideIndex: number; from: PlannedPlace; to: PlannedPlace }
  | { n: number; kind: "duplicateSlide"; slideIndex: number; group?: string; to: PlannedPlace }
  /** A new slide made from slide `like`, the first of its text boxes holding words reading `lines` instead of `was`. */
  | { n: number; kind: "addSlide"; like: number; group?: string; lines: string[]; was: string[]; to: PlannedPlace }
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
    };

/** `configured` names the configured group a tie with no name of its own is to. */
export const plannedGroup = ({ name, color, link }: GroupLook, configured?: string): PlannedGroup => {
  // "name (uuid)", or what the file keeps: a database's groups often keep no name, and a rename writes both.
  const tiedTo = link?.name ?? configured;
  return { name, color: colorName(color), ...(link && { linkedTo: tiedTo && link.uuid ? `${tiedTo} (${link.uuid})` : tiedTo || link.uuid || "" }) };
};

export const plannedPlace = (place: SlidePlace): PlannedPlace => ({
  groupIndex: place.groupIndex,
  group: place.groupName,
  ...(place.beforeSlide !== undefined && { beforeSlide: place.beforeSlide }),
  ...(place.afterCue !== undefined && { afterSlide: place.afterSlide }),
});

/** `{ group }` for a slide in a group, nothing for one in none. */
export const inGroup = (name: string | undefined) => (name !== undefined ? { group: name } : {});
