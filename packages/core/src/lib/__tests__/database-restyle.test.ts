import { describe, expect, it } from "vitest";
import { FixError } from "../fixes";
import { decodePresentation, encodePresentation, slidesInOrder } from "../presentation";
import { presentationFromDatabase } from "../database";
import { checkDatabaseEdit, editedRoot, planDatabaseEdit } from "../database-edit";
import { cueKey, locate, valueAt, type TypedNode } from "../database-structure";
import { uuidOf, type StyleApply, type StyleLook } from "../structure";
import { planStructure } from "../structure-plan";
import { encodeLook, presentationStyle } from "../style";
import { capsByLine, syntheticTextPresentation, withAttributes } from "./synthetic";
import { workspacePresentation } from "./database-fixtures";

/**
 * A slide given a style's look, said in a ProPresenter 22 document's own
 * terms (`restyleOps()` in `edit-kinds/apply-style.ts`), and every way a
 * document that does not hold what the plan read is refused. The Loro half,
 * and the kinds of the numbers a style holds, are tested in `packages/mcp`.
 */

type Json = any;

const refusal = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof FixError) return e.reason;
    throw e;
  }
  return undefined;
};

/** Fields ProPresenter keeps as one plain value, not a map: a range, a box's bounds, a colour, a size. */
const PLAIN = new Set(["range", "bounds", "background_color", "size", "font"]);

/** A value of a document as Loro's JSON form spells it: every other object a map, every array a movable list. */
function typed(value: Json, key = ""): TypedNode {
  if (PLAIN.has(key)) return { type: "Value", value };
  if (Array.isArray(value)) return { type: "MovableList", value: value.map((v) => typed(v)) };
  if (value && typeof value === "object" && !ArrayBuffer.isView(value)) {
    return { type: "Map", value: Object.fromEntries(Object.entries(value).map(([k, v]) => [k, typed(v, k)])) };
  }
  return { type: "Value", value };
}

/** A song whose first slide's box is moved and carries All Caps line by line, with a guide: the style. */
function styleSong(): Uint8Array {
  const doc = decodePresentation(withAttributes(syntheticTextPresentation("Model"), { 0: capsByLine(["A tidy line", "And another"]) })) as Json;
  const slide = slidesInOrder(doc)[0].cue.actions[0].slide.presentation;
  slide.template_guidelines = [{ uuid: { string: "6a1de000-0000-4000-8000-000000000001" }, location: 840 }];
  const wrapper = slide.base_slide.elements[0];
  // A text element, as ProPresenter marks a box that takes words.
  wrapper.info = 3;
  const box = wrapper.element;
  box.bounds = { origin: { x: 40, y: 600 }, size: { width: 1840, height: 400 } };
  return encodePresentation(doc);
}

/** The style's slide, decoded, and as its document holds it. */
function styleOf(bytes = styleSong()): StyleLook {
  const style = presentationStyle(bytes, 0);
  const root = workspacePresentation(bytes);
  const cue = slidesInOrder(decodePresentation(bytes))[0].cue;
  const action = root.cues[cueKey(root, uuidOf(cue.uuid)!)!].actions[0];
  const slide = valueAt(action, locate(action, ["slide", "presentation"])!);
  return { name: style.name, from: "Model.pro", look: encodeLook(style), loro: { slide: typed(slide.base_slide), guides: typed(slide.template_guidelines ?? []) } };
}

const song = (): Json => workspacePresentation(syntheticTextPresentation());
const message = (root: Json) => presentationFromDatabase(root).message;
const plan = (root: Json, style = styleOf()): StyleApply =>
  planStructure(message(root), [{ kind: "applyStyle", slideIndex: 0, style }], {})[0] as StyleApply;

/** The base slide of the first slide's cue in a document. */
function baseOf(root: Json, change: StyleApply): Json {
  const action = root.cues[cueKey(root, change.cueUuid)!].actions[change.actionIndex];
  return valueAt(action, locate(action, ["slide", "presentation"])!).base_slide;
}

/** The style the changes here carry, its guides without their uuids. */
function unnamedLook(): Uint8Array {
  const style = presentationStyle(styleSong(), 0);
  const guidelines = style.guidelines!.map((guide: Json) => {
    const copy = { ...guide };
    delete copy.uuid;
    return copy;
  });
  return encodeLook({ ...style, guidelines });
}

/** A typed map's node under a path of keys. */
const at = (node: TypedNode, ...keys: string[]): TypedNode => keys.reduce((n, k) => n.value[k], node);

describe("a slide given a style's look in a database document", () => {
  it("empties the slide's elements, puts the style's in, its attributes ranged over the slide's words, and reads back as planned", () => {
    const root = song();
    const change = plan(root);
    const edit = planDatabaseEdit(root, [change]);
    expect(edit.ops.map((op) => op.op)).toContain("emptyList");
    const after = editedRoot(root, edit.boxes, edit.values, edit.ops);
    expect(() => checkDatabaseEdit(root, after, edit, [change])).not.toThrow();
    const box = baseOf(after, change).elements[0].element;
    expect(box.uuid).toBe(baseOf(root, change).elements[0].element.uuid);
    expect(box.bounds.origin).toMatchObject({ x: 40, y: 600 });
    expect(box.text.attributes.custom_attributes.length).toBeGreaterThan(0);
  });

  it("refuses a slide that is not the one planned, in the document or as converted", () => {
    const root = song();
    const change = plan(root);
    expect(refusal(() => planDatabaseEdit(root, [{ ...change, elements: ["another"] }]))).toBe("stale");
    const moved = structuredClone(root);
    baseOf(moved, change).elements[0].element.uuid = "another";
    expect(refusal(() => planDatabaseEdit(moved, [{ ...change }]))).toBe("stale");
    const gone = structuredClone(root);
    delete gone.cues[cueKey(gone, change.cueUuid)!];
    expect(refusal(() => planDatabaseEdit(gone, [change]))).toBeDefined();
  });

  it("refuses a style read from a file, or whose document does not hold what it was decoded from", () => {
    const root = song();
    const change = plan(root);
    const withLoro = (loro: StyleLook["loro"]) => [{ ...change, style: { ...change.style, loro } }];
    expect(refusal(() => planDatabaseEdit(root, withLoro(undefined)))).toBe("documentShape");
    const loro = change.style.loro!;
    expect(refusal(() => planDatabaseEdit(root, withLoro({ slide: { type: "Value", value: null } })))).toBe("documentShape");

    // One element fewer than the style decoded holds; elements that are not a list.
    const fewer = structuredClone(loro);
    at(fewer.slide, "elements").value.pop();
    expect(refusal(() => planDatabaseEdit(root, withLoro(fewer)))).toBe("documentShape");
    const notAList = structuredClone(loro);
    notAList.slide.value.elements = { type: "Map", value: {} };
    expect(refusal(() => planDatabaseEdit(root, withLoro(notAList)))).toBe("documentShape");

    // A box with no RTF to put the words in.
    const noRtf = structuredClone(loro);
    delete at(noRtf.slide, "elements").value[0].value.element.value.text.value.rtf_data;
    expect(refusal(() => planDatabaseEdit(root, withLoro(noRtf)))).toBe("documentShape");
  });

  it("makes no list of attributes for a style box that has none", () => {
    const root = song();
    const doc = decodePresentation(syntheticTextPresentation("Model")) as Json;
    const wrapper = slidesInOrder(doc)[0].cue.actions[0].slide.presentation.base_slide.elements[0];
    wrapper.info = 3;
    wrapper.element.bounds = { origin: { x: 40, y: 600 }, size: { width: 1840, height: 400 } };
    wrapper.element.text.attributes = { font: { name: "Helvetica", size: 72 } };
    const look = styleOf(encodePresentation(doc));
    delete at(look.loro!.slide, "elements").value[0].value.element.value.text.value.attributes.value.custom_attributes;
    const edit = planDatabaseEdit(root, [plan(root, look)]);
    const put = edit.ops.find((op) => op.op === "put" && op.key === 0);
    expect(JSON.stringify(put)).not.toContain("custom_attributes");
  });

  it("refuses attributes that are not the ones the style was decoded with", () => {
    const root = song();
    const change = plan(root);
    const withLoro = (loro: StyleLook["loro"]) => [{ ...change, style: { ...change.style, loro } }];
    const attributes = (loro: StyleLook["loro"]) => at(loro!.slide, "elements").value[0].value.element.value.text.value.attributes;

    // No list of them, where the style decoded has one; a list of another length.
    const none = structuredClone(change.style.loro!);
    delete attributes(none).value.custom_attributes;
    expect(refusal(() => planDatabaseEdit(root, withLoro(none)))).toBe("documentShape");
    const more = structuredClone(change.style.loro!);
    attributes(more).value.custom_attributes.value.push(attributes(more).value.custom_attributes.value[0]);
    expect(refusal(() => planDatabaseEdit(root, withLoro(more)))).toBe("documentShape");

    // A range held as a container, which a value cannot be put over.
    const container = structuredClone(change.style.loro!);
    attributes(container).value.custom_attributes.value[0].value.range = { type: "Map", value: {} };
    expect(refusal(() => planDatabaseEdit(root, withLoro(container)))).toBe("documentShape");
  });

  it("puts a list in where the slide has none, and refuses one over a value, or a container over a slide's own size", () => {
    const root = song();
    const change = plan(root);
    // No guides beside the slide: the style's put in as a new list.
    const noGuides = structuredClone(root);
    const action = noGuides.cues[cueKey(noGuides, change.cueUuid)!].actions[change.actionIndex];
    delete valueAt(action, locate(action, ["slide", "presentation"])!).template_guidelines;
    const edit = planDatabaseEdit(noGuides, [plan(noGuides)]);
    expect(edit.ops.filter((op) => op.op === "put" && op.key === "template_guidelines")).toHaveLength(1);

    const notAList = structuredClone(root);
    baseOf(notAList, change).element_build_order = "a value";
    expect(refusal(() => planDatabaseEdit(notAList, [change]))).toBe("documentShape");
    // A slide with no elements at all, as a list not there or one held as nothing: the style's put in.
    for (const none of [undefined, null]) {
      const empty = structuredClone(root);
      const base = baseOf(empty, change);
      if (none === undefined) delete base.elements;
      else base.elements = none;
      const emptied = plan(empty);
      expect(planDatabaseEdit(empty, [emptied]).ops).toContainEqual(expect.objectContaining({ op: "put", key: "elements" }));
      // Elements held as a value, which the conversion reads as none too: not a list to put them in.
      base.elements = "a value";
      expect(refusal(() => planDatabaseEdit(empty, [emptied]))).toBe("documentShape");
    }

    // A style guide without a uuid, which a `.pro` file is given one for: here it would be a container no copy makes.
    const unnamed = structuredClone(change.style.loro!);
    delete unnamed.guides!.value[0].value.uuid;
    expect(refusal(() => planDatabaseEdit(root, [{ ...change, style: { ...change.style, loro: unnamed, look: unnamedLook() } }]))).toBe("documentShape");

    const sized = structuredClone(change.style.loro!);
    sized.slide.value.size = { type: "Map", value: { width: { type: "Value", value: 1280 }, height: { type: "Value", value: 720 } } };
    const ownSize = structuredClone(root);
    baseOf(ownSize, change).size = { width: 1920, height: 1080 };
    expect(refusal(() => planDatabaseEdit(ownSize, [{ ...change, style: { ...change.style, loro: sized } }]))).toBe("documentShape");
    // Over nothing, a container is put in whole.
    expect(planDatabaseEdit(root, [{ ...change, style: { ...change.style, loro: sized } }]).ops).toContainEqual(expect.objectContaining({ op: "put", key: "size" }));
  });
});
