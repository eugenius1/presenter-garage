import type { RawDoc } from "./decode";
import type { LineFix } from "./fixes";
import type { PresentationDoc } from "./presentation";
import type { PlannedChange } from "./planned-change";
import type {
  PresentationStructure,
  StaleChange,
  StructureChange,
  StructureConfiguration,
  StructureRequest,
  StructureSlide,
  SlidePlace,
} from "./structure";
import type { BoxWords } from "./database-edit";
import type { StructureOp, ValueEdit } from "./database-structure";
import type { Footprint, FootprintContext } from "./footprint";
import { renameGroup } from "./edit-kinds/rename-group";
import { swapMacro } from "./edit-kinds/swap-macro";
import { addMacro } from "./edit-kinds/add-macro";
import { removeMacro } from "./edit-kinds/remove-macro";
import { moveSlide } from "./edit-kinds/move-slide";
import { duplicateSlide } from "./edit-kinds/duplicate-slide";
import { addSlide } from "./edit-kinds/add-slide";
import { removeSlide } from "./edit-kinds/remove-slide";
import { dropGroup } from "./edit-kinds/drop-group";
import { applyStyle, restyledAlone } from "./edit-kinds/apply-style";
import { renamedAlone, renamePresentation } from "./edit-kinds/rename-presentation";
import { movedAlone, movePresentation } from "./edit-kinds/move-presentation";
import { line } from "./edit-kinds/line";

/**
 * One list of edits to a presentation, and the seam every kind of edit
 * sits behind. docs/adr/0002-edit-kinds.md says why it is shaped so.
 *
 * A plan holds one list (`Edit[]`), one tick box to an edit: a line of text
 * (`LineFix`, addressed by box and line), or a structural change. Every
 * writer -- `applyFixes()` for a `.pro` file, `planDatabaseEdit()` for a
 * ProPresenter 22 document -- takes that list and asks each edit's kind
 * what to do, so a new kind is one module in `edit-kinds/` and an entry in
 * `kinds()` below, and nothing else has to learn a switch.
 *
 * Text is the one kind that does not go edit by edit: several lines of one
 * box are one splice, their ranges moved together (`spliceBoxes()`,
 * `rangesAfter()`), so the writers take a file's lines at once and give
 * the seam's per-edit methods to the structural kinds.
 */

export type Edit = LineFix | StructureChange;

export const isLine = (edit: Edit): edit is LineFix => edit.kind === "line";
export const isStructural = (edit: Edit): edit is StructureChange => edit.kind !== "line";

/**
 * How many of a file's edits are lines of text and how many structural
 * changes: reported apart, since a person who ticked five lines and two
 * structural changes changed five lines, not seven.
 */
export function countEdits(edits: readonly Edit[]): { lines: number; structural: number } {
  const lines = edits.filter(isLine).length;
  return { lines, structural: edits.length - lines };
}

/** Refuses a file's edits holding a kind that is written on its own, a restyle, a rename or a move, beside any other (`FixError`). */
export function writtenAlone(edits: readonly Edit[]): void {
  restyledAlone(edits);
  renamedAlone(edits);
  movedAlone(edits);
}

/** A plan's edits as the writers take them: the lines, and the structural changes, each in the order given. */
export function split(edits: readonly Edit[]): { lines: LineFix[]; changes: StructureChange[] } {
  return { lines: edits.filter(isLine), changes: edits.filter(isStructural) };
}

/** What a kind's resolver may ask of the presentation it plans against, beyond the request itself. */
export interface ResolveContext {
  raw: RawDoc;
  structure: PresentationStructure;
  config: StructureConfiguration;
  /** The file's name now, without its extension, its extension and its library, where the planner knows them: what a rename or a move starts from. */
  file?: PresentationFile;
  /** The presentation read, once, for a kind that needs its text. */
  presentation(): PresentationDoc;
  /** The cue with this uuid, as the message holds it. */
  cueOf(uuid: string): any;
  /** Refuses a second request naming the same thing (`duplicate`). */
  once(key: string, request: StructureRequest): void;
  /** The slide a request names, with a uuid, or `noSuchSlide`. */
  slideOf(request: StructureRequest & { slideIndex: number }): StructureSlide & { cueUuid: string };
  /** The name of the group a slide is in, if any. */
  groupName(slide: StructureSlide): string | undefined;
  /** Refuses moving any slide when they are not each in exactly one group, once (`placement`). */
  moving(request: StructureRequest): void;
  /** Where a slide moved, copied or made goes, from what was asked. */
  placeOf(
    request: Extract<StructureRequest, { kind: "moveSlide" | "duplicateSlide" | "addSlide" }>,
    slide: StructureSlide & { cueUuid: string },
    slideIndex: number
  ): SlidePlace;
}

/** A presentation's file, by its name without its extension, and the extension (`.pro`, as the file spells it). */
export interface PresentationFile {
  name: string;
  extension: string;
  /** The library folder it is straight inside (`Libraries/<library>/`), as spelled on disk; unset where it is in none. */
  library?: string;
  /** A presentation of a ProPresenter 22 workspace: its name and library are its row's path, not a file's. */
  database?: true;
  /** In such a workspace, the Unicode form its paths are kept in, where it can be told (`pathFormOf()` in `packages/node/src/renames.ts`). */
  pathForm?: "NFC" | "NFD";
  /**
   * In a folder of `.pro` files, the Unicode form a new name is written in:
   * decomposed on a Mac, as ProPresenter names a file it renames, so the
   * file and the playlist entries following it share one form
   * (`renaming()` in `packages/node/src/renames.ts`); unset elsewhere, the
   * name as given.
   */
  fileNameForm?: "NFD";
}

/** What a kind's Loro adapter may ask for: the document, the message it converts to, and a box as edits leave it. */
export interface LoroContext {
  root: any;
  message: RawDoc;
  /** A box as `fixes` leave it, in the document's terms (`boxEdit()` in `database-edit.ts`). */
  boxWords(boxIndex: number, fixes: readonly LineFix[]): BoxWords;
}

/** What every kind of edit says, the line of text included. */
export interface EditKind<E extends Edit> {
  /** The slides it is about, by their place when planned: where it is shown among the others. */
  slides(edit: E): number[];
  /**
   * Every part of a `.pro` file's message the edit may change, as paths in
   * the keyed form `footprint.ts` compares (cues and groups by uuid). The
   * read-back holds everything outside every edit's footprint to the
   * original exactly; inside it, the kind's own promise is checked.
   */
  footprint(edit: E, at: FootprintContext): Footprint[];
}

/**
 * A structural kind, behind the seam: planned from a request (`resolve`),
 * checked against the structure it meets (`stale`), said as what it leaves
 * (`expect`), made in a `.pro` message (`toMessage`) or a database
 * document (`toLoro`), reported (`view`), and read back (`check`).
 */
export interface StructureKind<C extends StructureChange> extends EditKind<C> {
  /**
   * When it is made among the others, whatever order they were asked in:
   * 0 for those naming a group or slide by its place, while every place is
   * the one planned against; 1 for slides moved, copied and removed, each
   * naming slides and groups by uuid; 2 for groups dropped, once empty.
   */
  phase: 0 | 1 | 2;
  /**
   * The change a request asks for, or `StructureError`. A kind that can only
   * be planned against what the others leave (a group dropped) gives back a
   * function of that structure instead, called once the rest are planned.
   */
  resolve(request: Extract<StructureRequest, { kind: C["kind"] }>, at: ResolveContext): C | ((left: PresentationStructure) => C);
  /** Why it does not describe the structure as it reads now, or undefined when it does. */
  stale(structure: PresentationStructure, change: C): StaleChange["reason"] | undefined;
  /** Say it on the structure, which it fits (`stale`): what guard 4 compares the result with. */
  expect(structure: PresentationStructure, change: C): void;
  /** Make it in a decoded `.pro` message. Throws `StaleChange` where the message no longer holds what it was planned against. */
  toMessage(raw: RawDoc, change: C): void;
  /** Say it in a ProPresenter 22 document's own terms. Throws `FixError`. */
  toLoro(change: C, at: LoroContext): { values: ValueEdit[]; ops: StructureOp[] };
  /** What a plan reports of it, to the model and the person. */
  view(n: number, change: C): PlannedChange;
  /**
   * What the structure cannot show of its footprint, read back from a
   * `.pro` file: a copy holds what its original does. `before` and `after`
   * are the messages as read and as written. True when it holds.
   */
  check?(before: RawDoc, after: RawDoc, change: C, at: FootprintContext): boolean;
}

type Kinds = { [K in StructureChange["kind"]]: StructureKind<Extract<StructureChange, { kind: K }>> };

let registry: Kinds | undefined;

/**
 * Every structural kind, by name. Built on first use rather than on load:
 * the kinds reach `fixes.ts` for its refusals, which reaches this file, and
 * an object built on load could meet a kind module still loading.
 */
export function kinds(): Kinds {
  return (registry ??= { renameGroup, swapMacro, addMacro, removeMacro, moveSlide, duplicateSlide, addSlide, removeSlide, dropGroup, applyStyle, renamePresentation, movePresentation });
}

/** A structural change's kind. */
export const kindOf = <C extends StructureChange>(change: C): StructureKind<C> => kinds()[change.kind] as unknown as StructureKind<C>;

/**
 * The order changes are made in, whatever order they were asked in: by
 * phase, in the order asked within one. Macros added to one slide go one
 * after another after the actions it had when planned, which every one of
 * them was planned at (`MacroAdd.actionIndex`): each is numbered here by the
 * ones made before it, so that any of them can be left out.
 */
export function inOrder<T extends StructureChange>(changes: readonly T[]): T[] {
  const added = new Map<string, number>();
  return [...changes]
    .sort((a, b) => kindOf(a).phase - kindOf(b).phase)
    .map((change) => {
      if (change.kind !== "addMacro") return change;
      const before = added.get(change.cueUuid) ?? 0;
      added.set(change.cueUuid, before + 1);
      return before === 0 ? change : ({ ...change, actionIndex: change.actionIndex + before, addedBefore: before } as T);
    });
}

/** The slides an edit is about, by their place when planned, for showing it among them. */
export const editSlides = (edit: Edit): number[] => (isLine(edit) ? line.slides(edit) : kindOf(edit).slides(edit));

/** Every part of a `.pro` message an edit may change (`EditKind.footprint()`). */
export const editFootprint = (edit: Edit, at: FootprintContext): Footprint[] => (isLine(edit) ? line.footprint(edit, at) : kindOf(edit).footprint(edit, at));
