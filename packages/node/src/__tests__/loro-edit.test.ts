import { isContainer, LoroDoc, LoroList, LoroMap, LoroTree, type TreeID } from "loro-crdt/base64";
import { describe, expect, it } from "vitest";
import { FixError } from "@presenter-garage/core/lib/fixes";
import type { BoxEdit, StructureOp, ValueEdit, DatabaseEdit } from "@presenter-garage/core/lib/database-edit";
import { checkValues, editDocument } from "../loro-edit";

/**
 * The edit made on a Loro document itself, on documents built by hand: each
 * place it finds the document shaped otherwise than the plan read it is
 * refused as `documentShape`, and nothing it sets is a container. The
 * workspaces built as real ones are in `database-structure.test.ts` and
 * `database-slides.test.ts`.
 */

const edit = ({ boxes = [], values = [], ops = [] }: { boxes?: BoxEdit[]; values?: ValueEdit[]; ops?: StructureOp[] }) =>
  ({ boxes, values, ops }) as unknown as DatabaseEdit;

const refusal = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof FixError) return e.reason;
    throw e;
  }
  return undefined;
};

/** A document whose `root` holds a text map with one attribute, its range as `range` makes it. */
function textDoc(range: (attribute: LoroMap) => void): LoroDoc {
  const doc = new LoroDoc();
  const text = doc.getMap("root").setContainer("text", new LoroMap());
  text.set("rtf_data", new Uint8Array([1]));
  const attributes = text.setContainer("attributes", new LoroMap()).setContainer("custom_attributes", new LoroList());
  range(attributes.insertContainer(0, new LoroMap()));
  doc.commit();
  return doc;
}

const box = (path: (string | number)[]): BoxEdit => ({ boxIndex: 0, path, rtf: new Uint8Array([2]), ranges: [{ index: 0, start: 0, end: 1 }], cutBack: [] });

/** A document whose tree holds a group with one slide, and a list of uuids beside it. */
function treeDoc(): { doc: LoroDoc; group: TreeID; slide: TreeID } {
  const doc = new LoroDoc();
  const root = doc.getMap("root");
  const tree = root.setContainer("cue_group_placements", new LoroTree());
  tree.enableFractionalIndex(0);
  const group = tree.createNode();
  const slide = group.createNode();
  root.setContainer("cues", new LoroMap()).set("a", 1);
  const arrangement = root.setContainer("arrangement", new LoroMap());
  const list = arrangement.setContainer("group_identifiers", new LoroList());
  list.insert(0, "G");
  arrangement.set("plain", ["G", "H"]);
  arrangement.set("other", 1);
  doc.commit();
  return { doc, group: group.id, slide: slide.id };
}

describe("an edit made on the Loro document", () => {
  it("sets a box's range as one plain value, and refuses a box or range not shaped so", () => {
    const doc = textDoc((a) => a.set("range", { start: 0, end: 0 }));
    editDocument(doc, edit({ boxes: [box(["text"])] }));
    const range = ((doc.getMap("root").get("text") as LoroMap).get("attributes") as LoroMap).get("custom_attributes") as LoroList;
    expect((range.get(0) as LoroMap).get("range")).toEqual({ start: 0, end: 1 });
    // No map where the box should be.
    expect(refusal(() => editDocument(doc, edit({ boxes: [box(["missing"])] })))).toBe("documentShape");
    // A range kept as a map of its own, or none at all.
    const asMap = textDoc((a) => a.setContainer("range", new LoroMap()).set("start", 0));
    expect(refusal(() => editDocument(asMap, edit({ boxes: [box(["text"])] })))).toBe("documentShape");
    const none = textDoc((a) => a.set("other", 1));
    expect(refusal(() => editDocument(none, edit({ boxes: [box(["text"])] })))).toBe("documentShape");
  });

  it("refuses tree ops without a tree, on a node it does not have, or a node that still has children", () => {
    const flat = new LoroDoc();
    flat.getMap("root").setContainer("cue_group_placements", new LoroMap());
    expect(refusal(() => editDocument(flat, edit({ ops: [{ op: "deleteNode", node: "0@1" }] })))).toBe("documentShape");
    const { doc, group, slide } = treeDoc();
    expect(refusal(() => editDocument(doc, edit({ ops: [{ op: "moveNode", node: "9@9", parent: group }] })))).toBe("documentShape");
    expect(refusal(() => editDocument(doc, edit({ ops: [{ op: "deleteNode", node: group }] })))).toBe("documentShape");
    editDocument(doc, edit({ ops: [{ op: "deleteNode", node: slide }] }));
    // A node already deleted is not there to delete again.
    expect(refusal(() => editDocument(doc, edit({ ops: [{ op: "deleteNode", node: slide }] })))).toBe("documentShape");
  });

  it("refuses an entry or uuids to delete that are not there as planned", () => {
    const { doc } = treeDoc();
    expect(refusal(() => editDocument(doc, edit({ ops: [{ op: "deleteEntry", path: ["cues"], key: "b" }] })))).toBe("documentShape");
    const uuids = (key: string, count: number): StructureOp => ({ op: "deleteUuids", path: ["arrangement"], key, uuid: "g", count });
    // A list container holding it a different number of times.
    expect(refusal(() => editDocument(doc, edit({ ops: [uuids("group_identifiers", 2)] })))).toBe("documentShape");
    // A list kept as one value: the same, and replaced whole without it when it holds what was planned.
    expect(refusal(() => editDocument(doc, edit({ ops: [uuids("plain", 2)] })))).toBe("documentShape");
    editDocument(doc, edit({ ops: [uuids("plain", 1)] }));
    expect((doc.getMap("root").get("arrangement") as LoroMap).get("plain")).toEqual(["H"]);
    // Neither kind of list.
    expect(refusal(() => editDocument(doc, edit({ ops: [uuids("other", 0)] })))).toBe("documentShape");
  });

  it("sets a colour as one plain value, and its read-back refuses a container where a value was set", () => {
    const doc = new LoroDoc();
    const group = doc.getMap("root").setContainer("group", new LoroMap());
    const color = { red: 1, green: 0.5, blue: 0, alpha: 1 };
    // A colour's channels are doubles, which the edit says, since nothing was there to take the kind from.
    const values: ValueEdit[] = [{ path: ["group"], key: "color", value: color, doubles: true }];
    editDocument(doc, edit({ values }));
    expect(isContainer(group.get("color"))).toBe(false);
    expect(group.get("color")).toEqual(color);
    expect(() => checkValues(doc, values)).not.toThrow();
    group.setContainer("color", new LoroMap());
    expect(refusal(() => checkValues(doc, values))).toBe("verifyFailed");
    // Never set over the container.
    expect(refusal(() => editDocument(doc, edit({ values })))).toBe("documentShape");
  });
});
