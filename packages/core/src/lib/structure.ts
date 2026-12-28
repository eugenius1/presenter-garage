// Kept whole: one vocabulary. What a structural change is, the requests it is
// planned from and the refusals it can meet are read together by every
// writer; split, each kind's shape would sit apart from its refusals.

import type { MarkedSet } from "./marked-set";
import { rgbaOf, type ConfiguredGroup, type ConfiguredMacro, type Rgba } from "./configuration";
import type { RawDoc } from "./decode";
import type { LineFix } from "./fixes";
import { formatColor } from "./model";
import { slidesInOrder } from "./presentation";
import type { TypedNode } from "./database-structure";
import type { LookChange } from "./style-look";

/**
 * A presentation's structure, and the changes to it that are not slide text:
 * a group renamed, one macro on a slide swapped for another.
 *
 * Text is lines in boxes; structure is everything a person arranging a song
 * sees around them -- its groups, the order of its slides, its arrangements,
 * and the macros each slide triggers. A structural change is planned here
 * from the decoded message, as a text fix is, and carried out by the same
 * writers: `applyFixes()` for a `.pro` file, and the database staging for a
 * ProPresenter 22 document, which says each change again in the Loro
 * document's terms (`database-edit.ts`).
 *
 * Guard 4 reads the *whole* structure back, not the changed part: every
 * group, every slide in order, every arrangement and every macro on every
 * slide must come back as the plan promised, and the untouched ones as they
 * were. `readStructure()` is what is compared, so whatever it holds is held
 * to account by every write, a text-only one included.
 *
 * Most structural changes set values on messages that are already there,
 * or take messages out. A slide copied and a macro added make new ones: in
 * a database document, new containers, made and checked as
 * `database-copy.ts` and `packages/node/src/loro-edit.ts` say.
 */

/** Which configured group a song's group is tied to: `application_group_identifier` and `application_group_name`. */
export interface GroupLink {
  uuid?: string;
  name?: string;
}

/** What renaming a group can change about it. */
export interface GroupLook {
  name: string;
  /** Unset for a group that stores no colour. */
  color?: Rgba;
  /** Unset for a group tied to no configured group. */
  link?: GroupLink;
}

export interface StructureGroup extends GroupLook {
  uuid?: string;
  /** The slides it holds, by cue uuid, in its own order. */
  cues: (string | undefined)[];
}

/** A macro as a slide records it: `macro.identification` on one of its actions. */
export interface MacroRef {
  uuid?: string;
  /** The name the slide recorded, which can be older than the configured one. */
  name: string;
  /** The collection the slide records the macro as being in, when it records one. */
  collection?: { uuid?: string; name: string };
  /** The action's own name, which ProPresenter sets to the macro's. */
  actionName: string;
}

export interface SlideMacroAction extends MacroRef {
  /** Position among the cue's actions. */
  actionIndex: number;
  enabled: boolean;
}

export interface StructureSlide {
  cueUuid?: string;
  /** Position of its group in the stored group order; unset for a cue no group places. */
  groupIndex?: number;
  macros: SlideMacroAction[];
}

export interface StructureArrangement {
  uuid?: string;
  name: string;
  /** Group uuids, in the arrangement's order, a group repeated as often as it is sung. */
  groups: (string | undefined)[];
}

/** Everything about a presentation that is not slide text, as guard 4 compares it. */
export interface PresentationStructure {
  /** In the stored group order. */
  groups: StructureGroup[];
  /** In ProPresenter's order, as `readPresentation` numbers them. */
  slides: StructureSlide[];
  arrangements: StructureArrangement[];
}

export const uuidOf = (message: any): string | undefined => message?.string || undefined;

export function lookOf(group: any): GroupLook {
  const uuid = uuidOf(group?.application_group_identifier);
  const name: string | undefined = group?.application_group_name || undefined;
  return {
    name: group?.name ?? "",
    ...(group?.color && { color: rgbaOf(group.color) }),
    ...((uuid || name) && { link: { uuid, name } }),
  };
}

/** Every macro a cue triggers, with where it sits among the cue's actions. */
function macroActions(cue: any): SlideMacroAction[] {
  return (cue.actions ?? []).flatMap((action: any, actionIndex: number) => {
    if (!action?.macro) return [];
    const id = action.macro.identification;
    const parent = id?.parent_collection;
    return [
      {
        actionIndex,
        uuid: uuidOf(id?.parameter_uuid),
        name: id?.parameter_name ?? "",
        ...(parent && { collection: { uuid: uuidOf(parent.parameter_uuid), name: parent.parameter_name ?? "" } }),
        actionName: action.name ?? "",
        enabled: action.isEnabled === true,
      },
    ];
  });
}

/** A presentation's structure, from its decoded message (or a database document converted to one). */
export function readStructure(raw: RawDoc): PresentationStructure {
  const doc = raw as any;
  return {
    groups: (doc.cue_groups ?? []).map((entry: any) => ({
      uuid: uuidOf(entry?.group?.uuid),
      ...lookOf(entry?.group),
      cues: (entry?.cue_identifiers ?? []).map(uuidOf),
    })),
    slides: slidesInOrder(raw).map(({ cue, groupIndex }) => ({
      cueUuid: uuidOf(cue.uuid),
      ...(groupIndex !== undefined && { groupIndex }),
      macros: macroActions(cue),
    })),
    arrangements: (doc.arrangements ?? []).map((arrangement: any) => ({
      uuid: uuidOf(arrangement?.uuid),
      name: arrangement?.name ?? "",
      groups: (arrangement?.group_identifiers ?? []).map(uuidOf),
    })),
  };
}

export interface GroupRename {
  kind: "renameGroup";
  /** In the stored group order. */
  groupIndex: number;
  groupUuid?: string;
  /** The slides the group holds, for showing the change among them. */
  slides: number[];
  before: GroupLook;
  after: GroupLook;
  /** Set when `after`'s colour and tie are a revision's, as a revert puts them back, not the configured group's. */
  restored?: true;
  /** The configured group each side is tied to, by name, where the tie records only a uuid: said, never written. */
  configured?: { before?: string; after?: string };
}

export interface MacroSwap {
  kind: "swapMacro";
  slideIndex: number;
  cueUuid: string;
  /** Position among the cue's actions. */
  actionIndex: number;
  /** Position among the slide's macros, as a slide's macros are listed. */
  macroIndex: number;
  groupName?: string;
  before: MacroRef;
  after: MacroRef;
}

/** A macro put on a slide: a new action, shaped as a macro action the presentation already has. */
export interface MacroAdd {
  kind: "addMacro";
  slideIndex: number;
  cueUuid: string;
  groupName?: string;
  /**
   * Where the new action goes among the cue's actions: after the last, as
   * planned, every macro added to one slide alike; `inOrder()` numbers each
   * on by the ones made before it in the same run.
   */
  actionIndex: number;
  /** Set by `inOrder()` alone: how many macros the run adds to the slide before this one. */
  addedBefore?: number;
  /**
   * The uuids the copied action gives things of its own, with the new one
   * the new action gives each, the action's own first.
   */
  uuids: [string, string][];
  macro: MacroRef;
  /**
   * The macro action whose shape the new one copies, field for field, with
   * its uuid, name and macro replaced: one triggering the same macro if any
   * slide has one, or else the first macro action in the presentation.
   * `shape` is every field of it the copy takes, as planned (`shapeOf()`, all
   * but the macro and name the copy sets): one changed since, its delay say,
   * is refused, as the copy a person chose was of it as it was.
   */
  template: { slideIndex: number; cueUuid: string; actionIndex: number; shape: string };
}

/**
 * A macro taken off a slide: its action taken out of the cue, every other
 * action left as it is. The action is found by its own uuid, which no other
 * change on the slide moves; the macro it triggers, as recorded, says it is
 * still the one planned.
 */
export interface MacroRemoval {
  kind: "removeMacro";
  slideIndex: number;
  cueUuid: string;
  groupName?: string;
  /** Position among the cue's actions, as read. */
  actionIndex: number;
  /** Position among the slide's macros, as a slide's macros are listed. */
  macroIndex: number;
  /** The action's own uuid, held by no other action of the cue. */
  actionUuid: string;
  macro: MacroRef;
}

/** Where a slide goes: into a group, before one of its slides or at its end. */
export interface SlidePlace {
  /** In the stored group order, as read when planned. */
  groupIndex: number;
  groupUuid: string;
  groupName: string;
  /** The slide it goes before, by cue uuid; unset for the end of the group, or with `afterCue`. */
  beforeCue?: string;
  /** That slide, by its place in ProPresenter's order when planned. */
  beforeSlide?: number;
  /**
   * The slide it goes right after, by cue uuid, wherever that slide is in
   * the group when the change is made: a copy with no place given, which
   * follows the slide it copies. Unset otherwise.
   */
  afterCue?: string;
  /**
   * With `afterCue`, that slide's place when planned. Otherwise the group's
   * last slide when planned, which a slide put at its end follows; unset
   * for a group with none.
   */
  afterSlide?: number;
}

/** A slide moved to another group, or to another place in its own. */
export interface SlideMove {
  kind: "moveSlide";
  slideIndex: number;
  cueUuid: string;
  /** Where it is now: its group, and the slide after it there. */
  from: SlidePlace;
  to: SlidePlace;
}

/** A copy of a slide put in a group, the original left where it is. */
export interface SlideDuplicate {
  kind: "duplicateSlide";
  slideIndex: number;
  cueUuid: string;
  groupName?: string;
  /**
   * Every uuid the slide gives something of its own -- the cue, each action,
   * each element of its slide -- with the new one the copy gives it, the
   * cue's first. A uuid it only refers to, a macro's or a media file's, is
   * copied as it is.
   */
  uuids: [string, string][];
  to: SlidePlace;
}

/**
 * A new slide with its own words: a copy of a slide the presentation has,
 * its look, its macros and every text box but one as they are, and that one
 * box, the first holding any words (or else the first), reading `lines`.
 * Put in a group as a copy is.
 */
export interface SlideAdd {
  kind: "addSlide";
  /** The slide it is made from, and the text box given the new words, by `TextBox.boxIndex`. */
  template: { slideIndex: number; cueUuid: string; boxIndex: number };
  /** As `SlideDuplicate.uuids`: what the template owns, each with the new slide's, the cue's first. */
  uuids: [string, string][];
  lines: string[];
  /**
   * The edits that make the template's box read `lines`, planned against it
   * as any text is: what is written into the new slide's box instead, the
   * template's own left as it is.
   */
  fixes: LineFix[];
  to: SlidePlace;
  groupName?: string;
}

/** A slide taken out of the presentation, and out of its group. */
export interface SlideRemoval {
  kind: "removeSlide";
  slideIndex: number;
  cueUuid: string;
  groupIndex: number;
  groupUuid: string;
  groupName: string;
  /** Every line of every text box on it, for saying what goes. */
  lines: string[];
  /** The macros it triggers, by name, for the same. */
  macros: string[];
}

/** A group taken out, once the plan's other changes leave it empty, and out of every arrangement naming it. */
export interface GroupDrop {
  kind: "dropGroup";
  groupIndex: number;
  groupUuid: string;
  name: string;
  /** The slides it holds when planned, by cue uuid: each one another change of the plan moves or removes. */
  leftBy: string[];
  /** The same slides, by their place in ProPresenter's order. */
  slides: number[];
  /** Each arrangement naming the group, with the positions in it that go. */
  arrangements: { index: number; name: string; positions: number[] }[];
}

/**
 * A style as a plan carries it: the look a slide is given, and where it was
 * read from, for saying so.
 */
export interface StyleLook {
  /** The style's name, as its theme lists it, or the presentation and slide it was copied from. */
  name: string;
  /** The theme it is a style of; unset for a slide of a presentation (`from`). */
  theme?: string;
  /** The presentation whose slide it is, for a style copied from a slide. */
  from?: string;
  /** The style's slide and the guides that come with it, as `encodeLook()` in `style.ts` gives them. */
  look: Uint8Array;
  /**
   * For a slide of a ProPresenter 22 workspace: the same style as the
   * document it was read from holds it, every number of its own kind, its
   * slide's map and the list of its guides (none for a style with none).
   * What is put into the slide's document, renamed.
   */
  loro?: { slide: TypedNode; guides?: TypedNode };
}

/** A slide given a style's look: its elements replaced by the style's, its words poured into the style's text boxes. */
export interface StyleApply {
  kind: "applyStyle";
  slideIndex: number;
  cueUuid: string;
  /** The cue's action holding the slide. */
  actionIndex: number;
  groupName?: string;
  style: StyleLook;
  /**
   * Every uuid the style owns -- each element, each build, each guide --
   * with the one it takes on the slide: a box taking the slide's words,
   * that box's uuid; anything else, a new one (`styleUuids()`).
   */
  uuids: [string, string][];
  /** The slide's elements when planned, by uuid, in order: what the style's replace. */
  elements: string[];
  /**
   * Each of its boxes holding words, when planned, in order (`wordSources()`
   * in `style.ts`): the box's uuid, which the style's box taking its words
   * takes, and its lines, which that box must read back.
   */
  words: { uuid?: string; lines: string[] }[];
  /** What of its look changes, as it is and as it would be (`lookChanges()`): what the person chooses by. */
  look: LookChange[];
}

/**
 * A presentation given a new name: its file renamed in the folder it is in,
 * and nothing it holds changed, the name inside (`rv.data.Presentation.name`)
 * included, as ProPresenter renames one. The file's new path is the writer's to work out from it
 * (`pathAfter()` in `packages/node/src/path-change.ts`); nothing here knows
 * where the file is. Written alone, never with another change to the same
 * presentation, and only in a folder of `.pro` files.
 */
export interface PresentationRename {
  kind: "renamePresentation";
  /** The file's name without its extension, as it is and as it would be. */
  before: string;
  after: string;
  /** The duplicate set it is in, where the rename marks a copy (`markDuplicates`): said beside it, never written. */
  set?: MarkedSet;
  /** The team's rules with an exception naming the presentation by the name it has now: said, never written. */
  exceptions?: string[];
  /** Set in a ProPresenter 22 workspace, which keeps no file: its name is its path there, and is said so. */
  database?: true;
  /**
   * Where the rename marks a duplicate, the copy kept, as the set was shown:
   * its path and its bytes' SHA-256. The planner's note, never written or
   * said: the rename is written only while that copy is still there,
   * unrenamed and unchanged (`keptStill()` in `packages/node`).
   */
  keep?: KeptCopy;
}

/**
 * A presentation moved into another library of the same ProPresenter
 * folder: its file taken from `Libraries/<before>/` to `Libraries/<after>/`
 * under the same name, and nothing it holds changed, the name inside
 * included. The file's new path is the writer's to work out from it
 * (`pathAfter()` in `packages/node/src/path-change.ts`), and that the
 * library is there, the planner's. Written alone, never with another change
 * to the same presentation, and only in a folder of `.pro` files.
 */
export interface PresentationMove {
  kind: "movePresentation";
  /** The file's name, without its extension, which it keeps. */
  name: string;
  /** The library it is in, and the one it goes to, each as its folder is spelled. */
  before: string;
  after: string;
  /** The team's rules with an exception naming it in the library it leaves, which will no longer match it: said, never written. */
  exceptions?: string[];
  /** The team's rules with an exception naming it in the library it goes to, which will match it there: said, never written. */
  exceptionsThere?: string[];
}

/** A copy kept, as a marked duplicate's set was shown: where it is, and its bytes' SHA-256. */
export interface KeptCopy {
  path: string;
  sha256: string;
}

/** A change to a presentation that is not slide text. */
export type StructureChange =
  | GroupRename
  | MacroSwap
  | MacroAdd
  | MacroRemoval
  | SlideMove
  | SlideDuplicate
  | SlideAdd
  | SlideRemoval
  | GroupDrop
  | StyleApply
  | PresentationRename
  | PresentationMove;

/** A structural change as asked for, by a model or a person, before it is planned. */
export type StructureRequest =
  /**
   * `look`, from a revert only: the colour and tie a revision had (unset for none), not those the name brings.
   * `from` and `configured`, from a rename by name only: the name the group was found by, which it must still have,
   * and that `name` must be a configured group's, as it was when the groups were found.
   */
  | { kind: "renameGroup"; groupIndex: number; name: string; look?: Omit<GroupLook, "name">; from?: string; configured?: true }
  /** `from` names a macro on the slide, `to` a configured macro, each by name or uuid. */
  | { kind: "swapMacro"; slideIndex: number; from: string; to: string }
  /** `macro` names a configured macro, by name or uuid. */
  | { kind: "addMacro"; slideIndex: number; macro: string }
  /** `macro` names a macro on the slide, by name or uuid. */
  | { kind: "removeMacro"; slideIndex: number; macro: string }
  /**
   * To the end of group `toGroup`, or before slide `beforeSlide` (in that
   * group, which `toGroup` may then leave out).
   */
  | { kind: "moveSlide"; slideIndex: number; toGroup?: number; beforeSlide?: number }
  /** As a move; with neither, right after the slide it copies. */
  | { kind: "duplicateSlide"; slideIndex: number; toGroup?: number; beforeSlide?: number }
  /**
   * A new slide reading `lines`, made from slide `like`, the first of its
   * text boxes holding words given the new ones: placed as a copy of `like` would be.
   */
  | { kind: "addSlide"; like: number; lines: string[]; toGroup?: number; beforeSlide?: number }
  | { kind: "removeSlide"; slideIndex: number }
  | { kind: "dropGroup"; groupIndex: number }
  /** The style as read by whoever asked (`StyleLook`): the server reads it from a theme or a presentation. */
  | {
      kind: "applyStyle";
      slideIndex: number;
      style: StyleLook;
      /** The presentation as whoever chose the slide read it (`presentationSeen()`), which it must still be. */
      seen?: string;
    }
  /**
   * The presentation's file renamed to `name`, kept as given, the name it
   * holds inside left as it is. `set` and `exceptions` are the planner's, said beside it;
   * `keep` and `seen`, its notes (the copy kept, and this file's SHA-256 as
   * its set was compared), never said.
   */
  | { kind: "renamePresentation"; name: string; set?: MarkedSet; exceptions?: string[]; keep?: KeptCopy; seen?: string }
  /**
   * The presentation's file moved into the library `library`, which the
   * planner has found beside the one it is in, as that folder is spelled.
   * `exceptions` and `exceptionsThere` are the planner's, said beside it.
   */
  | { kind: "movePresentation"; library: string; exceptions?: string[]; exceptionsThere?: string[] };

/**
 * Why a structural change could not be planned.
 *
 * - `noSuchGroup`, `noSuchSlide`: the presentation has no such group or slide.
 * - `duplicate`: two changes name the same group, the same macro on a slide (to swap or take off), or move or remove the same slide.
 * - `unchanged`: the group or the macro is already what was asked for, the slide already where it would go, or the slide already triggers that macro.
 * - `badName`: an empty name, or one holding a line break or another control character.
 * - `noSuchMacro`: the slide triggers no macro by that name or uuid.
 * - `ambiguousMacro`: the slide triggers it twice, or two configured macros go by that name.
 * - `noGroupList`: ProPresenter's configured groups could not be read, so whether the new name brings a colour or a tie cannot be told.
 * - `ambiguousGroup`: two configured groups go by the new name.
 * - `groupTie`: the group is tied to a configured group, and the configured group of the new name has no uuid to tie it to.
 * - `noMacroList`: ProPresenter's configured macros could not be read, so no macro can be put on a slide.
 * - `noIdentification`: the slide's macro records no uuid or name of its own to replace or take off.
 * - `unknownMacro`: no configured macro has that name or uuid.
 * - `macroCollection`: the slide records which collection its macro is in, and the new macro is in none that has a uuid.
 * - `noTemplate`: no slide of the presentation triggers a macro, so how a macro action is stored cannot be copied from one.
 * - `noTextBox`: the slide a new one is made from has no text box to give the words.
 * - `badText`: a new slide's words are none, or a line holds a line break or another control character.
 * - `slideText`: the text box a new slide is made from cannot be made to read its words (`EditError`).
 * - `placement`: the presentation's slides are not each in exactly one group, once, so where a slide is or goes is not plain.
 * - `noUuid`: a slide or group the change needs to name has no uuid, or a macro to take off is on an action with none of its own.
 * - `noPlace`: no place was given for the slide, or the slide to put it before is not in the group named.
 * - `conflict`: one change needs a slide or group as another change leaves it: a slide placed beside one that is moved or removed (a copy placed after its own slide included), a slide copied or given or relieved of a macro that is removed, or copied as well as given or relieved of a macro, a new slide's template whose macro is swapped or taken off, a slide given a macro whose macro another change swaps, or relieved of the macro another change swaps one of its macros for, a group renamed that is dropped.
 * - `referenced`: something else in the presentation names the slide or group to take out, which would be left naming nothing.
 * - `notEmpty`: the group to drop still holds slides once the plan's other changes are made.
 * - `changed`: the presentation is no longer as it was read when the slide to restyle was chosen.
 * - `badFileName`: the new name cannot be a file's name on both macOS and Windows (`isFileName()`).
 * - `caseOnly`: the new name differs from the old only in case or in how its accents are composed.
 * - `nameForm`: in a ProPresenter 22 workspace, the new name's accents could be kept composed or decomposed, and nothing the old name holds says which (`databaseName()`).
 * - `renameAlone`: a presentation renamed with another change to it, which a rename is never planned with.
 * - `noFile`: the presentation has no file to rename or move: whoever planned it gave no name it has now.
 * - `moveAlone`: a presentation moved with another change to it, which a move is never planned with.
 * - `noLibrary`: the presentation is not straight inside a library folder (`Libraries/<library>/`), so there is no library to move it from.
 * - `badLibrary`: the library named is not one folder's name.
 * - `sameLibrary`: the library named is the one it is in already, however cased or composed.
 */
export type StructureRefusal =
  | "noSuchGroup"
  | "noSuchSlide"
  | "duplicate"
  | "unchanged"
  | "badName"
  | "noSuchMacro"
  | "ambiguousMacro"
  | "noMacroList"
  | "noGroupList"
  | "ambiguousGroup"
  | "groupTie"
  | "noIdentification"
  | "unknownMacro"
  | "macroCollection"
  | "noTemplate"
  | "noTextBox"
  | "badText"
  | "slideText"
  | "placement"
  | "noUuid"
  | "noPlace"
  | "conflict"
  | "notEmpty"
  | "referenced"
  | "notASlide"
  | "noStyleBox"
  | "moreText"
  | "changed"
  | "restyleAlone"
  | "renamedSince"
  | "notConfigured"
  | "badFileName"
  | "caseOnly"
  | "nameForm"
  | "renameAlone"
  | "noFile"
  | "moveAlone"
  | "noLibrary"
  | "badLibrary"
  | "sameLibrary";

export class StructureError extends Error {
  readonly reason: StructureRefusal;
  readonly request: StructureRequest;

  constructor(reason: StructureRefusal, request: StructureRequest) {
    super(`${reason}: ${JSON.stringify(request)}`);
    this.name = "StructureError";
    this.reason = reason;
    this.request = request;
  }
}

/**
 * A change that no longer describes the presentation as the changes made
 * before it leave it (`stale`), or that needs one that was not chosen
 * (`needsChange`): a group dropped whose slides are not all moved or
 * removed by the changes chosen with it.
 */
export class StaleChange extends Error {
  readonly reason: "stale" | "needsChange";

  constructor(reason: "stale" | "needsChange") {
    super(reason);
    this.name = "StaleChange";
    this.reason = reason;
  }
}

/** The configured lists a structural change is planned against. */
export interface StructureConfiguration {
  groups?: readonly ConfiguredGroup[];
  macros?: readonly ConfiguredMacro[];
}

export const sameUuid = (a: string | undefined, b: string | undefined) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

/**
 * `value` in the case `model` is written in. A `.pro` file writes uuids
 * lower-case and a database upper-case, so a uuid copied in follows the one
 * it replaces; with nothing to follow, the configured list's own spelling,
 * which is the same format's.
 */
export function caseLike(model: string | undefined, value: string): string {
  if (!model || model.toLowerCase() === model.toUpperCase()) return value;
  if (model === model.toUpperCase()) return value.toUpperCase();
  if (model === model.toLowerCase()) return value.toLowerCase();
  return value;
}

/**
 * The messages whose `uuid` is their own identity, within a slide: copied,
 * each gets a new one. Every other `uuid` in a slide names something else
 * -- a media item, a layer, an effect, a message, a data link's zone -- and
 * a copy refers to the same thing.
 */
const OWNS_ITS_UUID = new Set([
  ".rv.data.Cue",
  ".rv.data.Action",
  ".rv.data.Slide",
  ".rv.data.Graphics.Element",
  ".rv.data.Slide.Element.Build",
  ".rv.data.Slide.Element.ChildBuild",
]);

/** The uuids a decoded message gives things of its own (`OWNS_ITS_UUID`), each once, in the order met. */
export function ownUuids(message: unknown): string[] {
  const out = new Map<string, string>();
  const visit = (value: any): void => {
    if (!value || typeof value !== "object" || ArrayBuffer.isView(value)) return;
    if (Array.isArray(value)) return value.forEach(visit);
    const own = OWNS_ITS_UUID.has(value.$type?.fullName) ? value.uuid?.string : undefined;
    if (typeof own === "string" && own !== "") out.set(own.toLowerCase(), own);
    Object.values(value as Record<string, unknown>).forEach(visit);
  };
  visit(message);
  return [...out.values()];
}

/**
 * Whether anything in a decoded presentation but `except` refers to
 * `uuid`: a slide that another slide's action names, say, which taking it
 * out would leave pointing at nothing.
 */
export function referencedElsewhere(raw: RawDoc, uuid: string, except: readonly unknown[]): boolean {
  const skip = new Set(except);
  const visit = (value: any): boolean => {
    if (!value || typeof value !== "object" || ArrayBuffer.isView(value) || skip.has(value)) return false;
    if (Array.isArray(value)) return value.some(visit);
    if (value.$type?.fullName === ".rv.data.UUID") return sameUuid(value.string, uuid);
    return Object.values(value as Record<string, unknown>).some(visit);
  };
  return visit(raw);
}

export const groupIndexOf = (structure: PresentationStructure, uuid: string) => structure.groups.findIndex((g) => sameUuid(g.uuid, uuid));
export const groupHolding = (structure: PresentationStructure, cueUuid: string) => structure.groups.findIndex((g) => g.cues.includes(cueUuid));

/** The slides a group holds, by their place in ProPresenter's order. */
export const groupSlides = (structure: PresentationStructure, groupIndex: number) =>
  structure.slides.flatMap((slide, i) => (slide.groupIndex === groupIndex ? [i] : []));

/** Whether two structures are the same, whatever order their objects' keys were written in. */
export function sameStructure(a: PresentationStructure, b: PresentationStructure): boolean {
  return canonical(a) === canonical(b);
}

/**
 * One spelling of a value, keys in order and unset fields left out, to
 * compare two by. Not `stableJson()` in `database-edit.ts`, which spells
 * bytes too: that file imports this one, and a structure holds no bytes.
 */
export function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v) =>
    v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v
  );
}

/** Whether `uuids` are exactly the old uuids of a renaming, whatever their case or order. */
export const sameUuids = (uuids: readonly string[], renaming: readonly [string, string][]) =>
  canonical(uuids.map((u) => u.toLowerCase()).sort()) === canonical(renaming.map(([u]) => u.toLowerCase()).sort());

/** A renaming as a lookup, by the old uuid in lower case. */
export const renamedBy = (renaming: readonly [string, string][]) => new Map(renaming.map(([old, now]) => [old.toLowerCase(), now]));

/** A colour in words, as the configured list's is shown. */
export const colorName = (color: Rgba | undefined) => (color ? formatColor(color) : "none");
