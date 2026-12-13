import { canonicalObject, messageType, type RawDoc } from "../decode";
import { FixError } from "../fixes";
import type { PresentationDoc } from "../presentation";
import { slidesInOrder } from "../presentation";
import { decodeRtf, encodeRtf } from "../rtf";
import { inGroup } from "../planned-change";
import { StaleChange, StructureError, canonical, renamedBy, uuidOf, type StructureChange, type StyleApply } from "../structure";
import { isObject } from "../database";
import { checkOwned } from "../database-copy";
import { cueKey, locate, plainOf, renamed, valueAt, type LoroKey, type StructureOp, type TypedNode } from "../database-structure";
import {
  balanced,
  isTextElement,
  lookFrom,
  prepareStyle,
  restyle,
  restyledLines,
  restyleRtf,
  styleAttributeCopies,
  styleUuids,
  wordSources,
  type SlideStyle,
} from "../style";
import { compareLook, lookChanges } from "../style-look";
import type { Edit, StructureKind } from "../edit";
import { cueIn } from "./shared";

/**
 * A slide given a style's look, in place: every element on it replaced by
 * the style's, its words poured into the style's text boxes, the style's
 * guides set as the theme's (`restyle()` in `style.ts`, which says what
 * ProPresenter's Themes menu was found to write).
 *
 * Everything a restyle writes is the slide's own -- its elements, the order
 * they build in, its background and size, and the theme's guides beside it
 * -- and nothing it changes shows in the structure. So it is checked on its
 * own terms (`check()`): the slide reads back exactly as restyling it said,
 * its words exactly as they were, each box with its words keeping its
 * uuid, and its look the style's (`compareLook()`).
 *
 * A restyle is made alone: a file it is planned in may hold no other edit,
 * line or structural (`restyleAlone`), since a style replaces the boxes a
 * line edit is addressed to, and the slides read back box by box against
 * what each restyled slide will hold (`restyledBoxes()`).
 *
 * In a ProPresenter 22 document the style is put in from the document it
 * was read from (`StyleLook.loro`), every number of its own kind, through
 * Loro's JSON form, as a copy is (`put`): the slide's elements emptied, the
 * style's put in their place, renamed as planned, its words and their
 * attributes set in the boxes taking them.
 */

const PresentationSlide = messageType("rv.data.PresentationSlide");
const Presentation = messageType("rv.data.Presentation");

const seenOnce = new WeakMap<object, string>();

/**
 * A presentation as read, all of it, to tell whether it is still the one a
 * restyle was chosen in (`seen`): whoever chose it read the file once to tell
 * which slides to leave alone, by what each holds and by the macros of all
 * of them, and planning reads it again.
 */
export function presentationSeen(raw: RawDoc): string {
  let seen = seenOnce.get(raw as object);
  if (seen === undefined) seenOnce.set(raw as object, (seen = canonicalObject(Presentation, raw)));
  return seen;
}

/** The base slide's fields a restyle replaces with the style's: all but its uuid and its own guides. */
const REPLACED = ["elements", "element_build_order", "draws_background_color", "background_color", "size"] as const;

/** The style a change carries, decoded once. */
const styleOf = (change: StyleApply): SlideStyle => lookFrom(change.style.look, change.style.name);

/** The uuid of each element of a slide, in order: what a change was planned against. */
const elementUuids = (slide: any): string[] => (slide.base_slide?.elements ?? []).map((wrapper: any) => uuidOf(wrapper.element?.uuid) ?? "");

/** Whether a slide holds what a change was planned against: the same elements, its words the same. */
const plannedOn = (slide: any, change: StyleApply) =>
  canonical(elementUuids(slide)) === canonical(change.elements) && canonical(wordSources(slide)) === canonical(change.words);

/** The slide a change restyles, an `rv.data.PresentationSlide` in a decoded message, as found there; none if it is not. */
const slideIn = (raw: RawDoc, change: StyleApply): any => cueIn(raw, change.cueUuid)?.actions?.[change.actionIndex]?.slide?.presentation;

/** A box's uuid as compared: ProPresenter writes one in either case, and a database's in the case of the document it is copied from. */
const uuidKey = (uuid: string | undefined) => uuid?.toLowerCase() ?? null;

/**
 * Whether a restyled slide, as read back, has what restyling promised that
 * reads the same in a `.pro` file and through a database's conversion: its
 * words, box by box, each in the box that held them; every text box's RTF
 * closing every group it opens, which its words can read back right
 * without; and the style's look.
 */
export function restyleReadsBack(slide: any, change: StyleApply): boolean {
  if (!slide) return false;
  // Read from the style's text boxes only: a shape the style brings keeps text of its own.
  const words = wordSources(slide, true);
  if (canonical(words.map((w) => w.lines)) !== canonical(change.words.map((w) => w.lines))) return false;
  if (canonical(words.map((w) => uuidKey(w.uuid))) !== canonical(change.words.map((w) => uuidKey(w.uuid)))) return false;
  const texts: any[] = (slide.base_slide?.elements ?? []).filter(isTextElement);
  if (!texts.every((wrapper) => balanced(decodeRtf(wrapper.element.text.rtf_data)))) return false;
  const { differences, boxFont } = compareLook(slide, styleOf(change));
  return differences.length === 0 && !boxFont;
}

/**
 * Every text box's lines once a file's restyles are made, in the order
 * `readPresentation()` numbers them, with where each comes from: the box of
 * `before` it still is, or none for one of a restyled slide, which reads as
 * the style's boxes do once its words are in (`restyledLines()`). Undefined
 * when no change restyles a slide.
 */
export function restyledBoxes(raw: RawDoc, before: PresentationDoc, changes: readonly StructureChange[]): { lines: string[][]; sources: (number | undefined)[] } | undefined {
  const restyles = new Map(changes.flatMap((c) => (c.kind === "applyStyle" ? [[`${c.cueUuid}\u0000${c.actionIndex}`, c] as const] : [])));
  if (restyles.size === 0) return undefined;
  const lines: string[][] = [];
  const sources: (number | undefined)[] = [];
  let boxIndex = 0;
  // The walk `readPresentation()` makes: every slide in order, every action of its cue, every element with RTF.
  for (const { cue } of slidesInOrder(raw)) {
    for (const [actionIndex, action] of (cue.actions as any[]).entries()) {
      const elements: any[] = action?.slide?.presentation?.base_slide?.elements ?? [];
      const boxes = elements.filter((wrapper) => ArrayBuffer.isView(wrapper?.element?.text?.rtf_data)).length;
      const change = restyles.get(`${uuidOf(cue.uuid)}\u0000${actionIndex}`);
      if (change) {
        for (const read of restyledLines(styleOf(change), change.words.map((w) => w.lines))) {
          lines.push(read);
          sources.push(undefined);
        }
      } else {
        for (let i = boxIndex; i < boxIndex + boxes; i++) {
          lines.push(before.textBoxes[i].lines.map((line) => line.text));
          sources.push(i);
        }
      }
      boxIndex += boxes;
    }
  }
  return { lines, sources };
}

/** Refuses a file whose edits restyle a slide and do anything else besides (`restyleAlone`). */
export function restyledAlone(edits: readonly Edit[]): void {
  const restyles = edits.filter((edit) => edit.kind === "applyStyle").length;
  if (restyles > 0 && restyles < edits.length) throw new FixError("restyleAlone");
}

export const applyStyle: StructureKind<StyleApply> = {
  phase: 0,

  resolve(request, { raw, cueOf, once, slideOf, groupName }) {
    const slide = slideOf(request);
    once(`applyStyle:${slide.cueUuid}`, request);
    const cue = cueOf(slide.cueUuid);
    // A presentation changed since its slides were chosen may hold one that
    // would have been left alone: a slide that has gained an image, say,
    // which restyling drops, or one whose macro is now the commonest.
    if (request.seen !== undefined && presentationSeen(raw) !== request.seen) throw new StructureError("changed", request);
    const actionIndex: number = cue.actions.findIndex((action: any) => action?.slide?.presentation);
    if (actionIndex < 0) throw new StructureError("notASlide", request);
    const target = cue.actions[actionIndex].slide.presentation;
    const style = lookFrom(request.style.look, request.style.name);
    const prepared = prepareStyle(style);
    if (prepared.boxes.size === 0) throw new StructureError("noStyleBox", request);
    const words = wordSources(target);
    // Words with nowhere to go would be lost, which a restyle must never do.
    if (words.length > prepared.boxes.size) throw new StructureError("moreText", request);
    const look = lookChanges(target, style);
    if (look.length === 0) throw new StructureError("unchanged", request);
    const group = groupName(slide);
    return {
      kind: "applyStyle",
      slideIndex: request.slideIndex,
      cueUuid: slide.cueUuid,
      actionIndex,
      ...(group !== undefined && { groupName: group }),
      style: request.style,
      uuids: styleUuids(target, style),
      elements: elementUuids(target),
      words,
      look,
    };
  },

  stale: (structure, change) => (structure.slides[change.slideIndex]?.cueUuid === change.cueUuid ? undefined : "stale"),

  // Nothing the structure holds: a slide's groups, place, arrangements and macros are as they were.
  expect: () => {},

  toMessage(raw, change) {
    const slide = slideIn(raw, change);
    if (!slide || !plannedOn(slide, change)) throw new StaleChange("stale");
    restyle(slide, prepareStyle(styleOf(change)), renamedBy(change.uuids));
  },

  toLoro: (change, { root, message }) => ({ values: [], ops: restyleOps(root, message, change) }),

  view: (n, change) => ({
    n,
    kind: "applyStyle",
    slideIndex: change.slideIndex,
    ...inGroup(change.groupName),
    style: change.style.name,
    ...(change.style.theme !== undefined && { theme: change.style.theme }),
    ...(change.style.from !== undefined && { from: change.style.from }),
    lines: change.words.flatMap((w) => w.lines),
    look: change.look,
  }),

  slides: (change) => [change.slideIndex],

  footprint(change, at) {
    const slide = [...at.cue(change.cueUuid), "actions", change.actionIndex, "slide", "presentation"];
    return [...REPLACED.map((field) => [...slide, "base_slide", field]), [...slide, "template_guidelines"]];
  },

  // The slide exactly as restyling the one read makes it, every field; and its words and look besides, as said.
  check(before, after, change) {
    const was = slideIn(before, change);
    const now = slideIn(after, change);
    if (!was || !now) return false;
    const expected = PresentationSlide.decode(PresentationSlide.encode(was).finish());
    restyle(expected, prepareStyle(styleOf(change)), renamedBy(change.uuids));
    if (canonicalObject(PresentationSlide, expected) !== canonicalObject(PresentationSlide, now)) return false;
    return restyleReadsBack(now, change);
  },
};

/** A typed node with every string naming an old uuid naming its new one. */
function renamedNode(node: TypedNode, renames: readonly [string, string][]): TypedNode {
  if (node.type === "Value") return { type: "Value", value: renamed(node.value, renames) };
  if (node.type === "Map") {
    return { type: "Map", value: Object.fromEntries(Object.entries(node.value as Record<string, TypedNode>).map(([k, v]) => [k, renamedNode(v, renames)])) };
  }
  return { type: node.type, value: (node.value as TypedNode[]).map((v) => renamedNode(v, renames)) };
}

/** The node under `field` of a map node: none of the fields a restyle reads is a oneof's member. */
const child = (node: TypedNode | undefined, field: string): TypedNode | undefined => (node?.type === "Map" ? node.value[field] : undefined);

/** A list node's items; none for a list that is not there. */
function items(node: TypedNode | undefined): TypedNode[] {
  if (node === undefined || (node.type === "Value" && node.value === null)) return [];
  if (node.type !== "List" && node.type !== "MovableList") throw new FixError("documentShape");
  return node.value as TypedNode[];
}

/**
 * The ops that make the list under `key` of the map at `path` hold `node`'s
 * items: the list emptied and each put at its end, or, where there is no
 * list, a new one put under the key.
 */
function replaceList(path: LoroKey[], key: string, current: unknown, node: TypedNode | undefined): StructureOp[] {
  if (Array.isArray(current)) {
    return [
      ...(current.length > 0 ? [{ op: "emptyList" as const, path, key, count: current.length }] : []),
      ...items(node).map((item, i): StructureOp => ({ op: "put", path: [...path, key], key: i, node: item })),
    ];
  }
  if (current !== null && current !== undefined) throw new FixError("documentShape");
  return node && items(node).length > 0 ? [{ op: "put", path, key, node }] : [];
}

/**
 * A style's elements as the slide is given them: renamed as planned, and
 * each box taking words given its RTF, and its attributes copied from its
 * own (`styleAttributeCopies()`), in a new list of the kind the box had.
 */
function withWords(elements: TypedNode[], style: SlideStyle, change: StyleApply): TypedNode[] {
  const prepared = prepareStyle(style);
  const renames = change.uuids;
  return elements.map((node, i) => {
    const box = prepared.boxes.get(i);
    const out = renamedNode(node, renames);
    if (!box) return out;
    const lines = change.words[box.slot]?.lines ?? [];
    const text = child(child(out, "element"), "text");
    if (text?.type !== "Map" || child(text, "rtf_data")?.type !== "Value") throw new FixError("documentShape");
    text.value.rtf_data = { type: "Value", value: encodeRtf(restyleRtf(box.rtf, lines)) };
    const attributes = child(text, "attributes");
    if (attributes?.type !== "Map") return out;
    const list = child(attributes, "custom_attributes");
    const own = items(list);
    // A box with no list of attributes has none to copy: no list is made for it, whose kind nothing would say.
    if (list === undefined || list.type === "Value") {
      if ((style.baseSlide.elements[i].element.text.attributes?.custom_attributes ?? []).length > 0) throw new FixError("documentShape");
      return out;
    }
    const decoded: any[] = style.baseSlide.elements[i].element.text.attributes?.custom_attributes ?? [];
    // The list as the conversion read it, one for one: an attribute found by its place is the one the plan read.
    if (own.length !== decoded.length) throw new FixError("documentShape");
    const copies = styleAttributeCopies(box, decoded, lines).map(({ from, range }): TypedNode => {
      const attribute = own[from];
      if (attribute?.type !== "Map" || attribute.value.range?.type === "Map" || attribute.value.range?.type === "List" || attribute.value.range?.type === "MovableList") {
        throw new FixError("documentShape");
      }
      return { type: "Map", value: { ...attribute.value, range: { type: "Value", value: range } } };
    });
    attributes.value.custom_attributes = { type: list.type, value: copies };
    return out;
  });
}

/**
 * A restyle in a ProPresenter 22 document's own terms: the slide's map
 * found where the conversion read it, holding what the plan read; the
 * style's elements, the order they build in, the theme's guides and the
 * slide's background and size put in from the document the style was read
 * from, renamed as planned, its words and their attributes set. Throws
 * `FixError("documentShape")` where the document does not hold what the
 * plan read, `stale` where the slide no longer holds what it was planned
 * against, and `lossy` or `newContainer` where the style holds a uuid the
 * conversion does not read, as a copy is refused (`checkOwned()`).
 */
function restyleOps(root: any, message: RawDoc, change: StyleApply): StructureOp[] {
  const key = cueKey(root, change.cueUuid);
  const action = key === undefined ? undefined : root.cues[key].actions?.[change.actionIndex];
  const toSlide = action && locate(action, ["slide", "presentation"]);
  if (!toSlide) throw new FixError("documentShape");
  const slidePath: LoroKey[] = ["cues", key, "actions", change.actionIndex, ...toSlide];
  const slide = valueAt(root, slidePath);
  const read = slideIn(message, change);
  if (!read || !plannedOn(read, change)) throw new FixError("stale");
  const base = slide?.base_slide;
  // The document's elements one for one the conversion's, by uuid: a slide
  // with no list holds none, as the conversion reads it.
  if (!isObject(base)) throw new FixError("documentShape");
  const held = base.elements ?? [];
  if (!Array.isArray(held)) throw new FixError("documentShape");
  const uuids = held.map((wrapper: any) => {
    const element = valueAt(wrapper, locate(wrapper, ["element"]) ?? []);
    return isObject(element) && typeof element.uuid === "string" ? element.uuid : "";
  });
  if (canonical(uuids) !== canonical(change.elements)) throw new FixError("documentShape");

  // A style read from a `.pro` file has nothing to put in a document: only the document's own form can be copied.
  const loro = change.style.loro;
  const style = styleOf(change);
  if (!loro || loro.slide.type !== "Map") throw new FixError("documentShape");
  const elementList = child(loro.slide, "elements");
  const elements = items(elementList);
  const order = child(loro.slide, "element_build_order");
  if (elements.length !== style.baseSlide.elements.length) throw new FixError("documentShape");
  // A guide without a uuid is given one in a `.pro` file (`styleUuids()`);
  // here that would be a container no copy makes, so the slide is refused.
  if ((style.guidelines ?? []).some((guide: any) => !guide?.uuid?.string)) throw new FixError("documentShape");
  checkOwned(
    { elements: style.baseSlide.elements, order: style.baseSlide.element_build_order, guides: style.guidelines ?? [] },
    change.uuids,
    { elements: elements.map(plainOf), order: order ? plainOf(order) : [], guides: loro.guides ? plainOf(loro.guides) : [] }
  );

  const at: LoroKey[] = [...slidePath, "base_slide"];
  const ops: StructureOp[] = [
    // A list of the kind the style's document holds, where the slide has none to put them in.
    ...replaceList(at, "elements", base.elements, { type: elementList!.type, value: withWords(elements, style, change) }),
    ...replaceList(at, "element_build_order", base.element_build_order, order && renamedNode(order, change.uuids)),
  ];
  // A slide's background and size: a value, as ProPresenter keeps a colour or a size, over a value.
  for (const field of REPLACED.slice(2)) {
    const node = child(loro.slide, field) ?? { type: "Value", value: null };
    if (canonical(plainOf(node)) === canonical(base[field] ?? null)) continue;
    // A plain value over a plain value or nothing; a container only where there is nothing.
    if (node.type !== "Value" && base[field] !== null && base[field] !== undefined) throw new FixError("documentShape");
    ops.push({ op: "put", path: at, key: field, node });
  }
  ops.push(...replaceList(slidePath, "template_guidelines", slide.template_guidelines, loro.guides && renamedNode(loro.guides, change.uuids)));
  return ops;
}
