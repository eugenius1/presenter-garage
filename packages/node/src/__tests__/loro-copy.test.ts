import { LoroDoc, LoroList, LoroMap, LoroMovableList, LoroText, LoroTree, type TreeID } from "loro-crdt/base64";
import { describe, expect, it } from "vitest";
import { FixError } from "@presenter-garage/core/lib/fixes";
import type { StructureOp, DatabaseEdit } from "@presenter-garage/core/lib/database-edit";
import { checkCopies, checkValues, editDocument } from "../loro-edit";
import { DOUBLE, jsonText, readKinds, typedSpelling, unmarked } from "../loro-kinds";
import type { TypedNode } from "@presenter-garage/core/lib/database-structure";

/**
 * Copies made on Loro documents built by hand, each number written as the
 * kind it is through Loro's JSON form: what a copy holds, read back with its
 * kinds, and each place it is refused. The workspaces built as real ones
 * are in `database-slides.test.ts`.
 */

type Json = any;

const d = (n: number) => ({ [DOUBLE]: n });
const copies = (ops: StructureOp[]) => ({ boxes: [], values: [], ops }) as unknown as DatabaseEdit;

const refusal = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof FixError) return e.reason;
    throw e;
  }
  return undefined;
};

/**
 * A document whose `root` holds a map `cue` with `values`, a list of
 * strings, a movable list of maps and a nested map, its doubles written as
 * doubles, and a tree with a group holding two slides.
 */
function cueDoc(values: Record<string, Json>): { doc: LoroDoc; group: TreeID; slides: TreeID[] } {
  const plain = new LoroDoc();
  plain.setPeerId(1);
  const root = plain.getMap("root");
  const cue = root.setContainer("cue", new LoroMap());
  // Bytes after, by the same peer: Loro's JSON form cannot hold them.
  for (const [key, value] of Object.entries(values)) if (!ArrayBuffer.isView(value)) cue.set(key, unmarked(value));
  cue.setContainer("names", new LoroList()).insert(0, "A");
  cue.setContainer("elements", new LoroMovableList()).insertContainer(0, new LoroMap()).set("name", "x");
  cue.setContainer("nested", new LoroMap()).set("deep", "y");
  root.setContainer("cues", new LoroMap());
  const tree = root.setContainer("cue_group_placements", new LoroTree());
  tree.enableFractionalIndex(0);
  const group = tree.createNode();
  const slides = [group.createNode(), group.createNode()];
  for (const [i, slide] of slides.entries()) slide.data.set("uuid", `S${i}`);
  plain.commit();
  const json = plain.exportJsonUpdates(undefined, undefined, false);
  const ids = { cue: cue.id, group: group.id, slides: slides.map((s) => s.id) };
  plain.free();
  const doc = new LoroDoc();
  doc.importJsonUpdates(jsonText(json, (cid, at) => (cid === ids.cue ? values[at] : undefined)));
  doc.setPeerId(1);
  for (const [key, value] of Object.entries(values)) if (ArrayBuffer.isView(value)) (doc.getContainerById(ids.cue as never) as LoroMap).set(key, value);
  doc.commit();
  doc.setPeerId(2);
  return { doc, group: ids.group, slides: ids.slides };
}

const VALUES = { whole: d(1), zero: d(-0), big: d(1e21), half: 0.5, count: 3, bounds: { x: d(0), w: d(100) }, bytes: new Uint8Array([7, 8]) };

describe("a copy made through Loro's JSON form", () => {
  it("holds every value of its original, of the same kind, in new containers of the same kinds, bytes included", () => {
    const { doc } = cueDoc(VALUES);
    const op: StructureOp = { op: "copyMap", from: ["cue"], to: ["cues"], key: "copy", renames: [], sets: [] };
    editDocument(doc, copies([op]));
    const cues = doc.getMap("root").get("cues") as LoroMap;
    const copy = cues.get("copy") as LoroMap;
    expect(copy.get("names")).toBeInstanceOf(LoroList);
    expect(copy.get("elements")).toBeInstanceOf(LoroMovableList);
    expect(copy.get("bytes")).toEqual(new Uint8Array([7, 8]));
    const [mine, original] = readKinds(doc, [copy, doc.getMap("root").get("cue") as LoroMap]);
    expect(typedSpelling(mine)).toBe(typedSpelling(original));
    expect(typedSpelling(mine)).toContain('"double:-0"');
    expect(() => checkCopies(doc, [op])).not.toThrow();
  });

  it("puts a copy at the end of a list, and refuses one under a key that holds something or anywhere else in a list", () => {
    const { doc } = cueDoc({ a: 1 });
    const into = (to: (string | number)[], key: string | number, from = ["cue", "nested"]): StructureOp => ({ op: "copyMap", from, to, key, renames: [], sets: [] });
    editDocument(doc, copies([into(["cue", "elements"], 1)]));
    expect(((doc.getMap("root").get("cue") as LoroMap).get("elements") as LoroMovableList).length).toBe(2);
    expect(refusal(() => editDocument(doc, copies([into(["cue", "elements"], 0)])))).toBe("documentShape");
    expect(refusal(() => editDocument(doc, copies([into(["cue"], "nested")])))).toBe("documentShape");
    expect(refusal(() => editDocument(doc, copies([into(["cues"], "x", ["cue", "names"])])))).toBe("documentShape");
  });

  it("sets plain values in a copy, in a map it holds too, and never over a container", () => {
    const { doc } = cueDoc({ a: 1 });
    const op = (sets: { path: (string | number)[]; key: string; value: Json }[]): StructureOp => ({ op: "copyMap", from: ["cue"], to: ["cues"], key: "c", renames: [], sets });
    editDocument(doc, copies([op([{ path: ["nested"], key: "deep", value: "set" }, { path: [], key: "a", value: 2 }])]));
    const copy = (doc.getMap("root").get("cues") as LoroMap).get("c") as LoroMap;
    expect((copy.get("nested") as LoroMap).get("deep")).toBe("set");
    // Through a list too, as a new slide's ranges are set on its attributes.
    const listed = cueDoc({ a: 1 }).doc;
    editDocument(listed, copies([op([{ path: ["elements", 0], key: "name", value: "listed" }])]));
    const item = (((listed.getMap("root").get("cues") as LoroMap).get("c") as LoroMap).get("elements") as LoroMovableList).get(0) as LoroMap;
    expect(item.get("name")).toBe("listed");
    expect(copy.get("a")).toBe(2);
    const again = cueDoc({ a: 1 }).doc;
    // Never a number made null, a string, or a double: ProPresenter reads a value of the kind it wrote.
    for (const value of [null, "1", 1.5]) expect(refusal(() => editDocument(again, copies([op([{ path: [], key: "a", value }])])))).toBe("documentShape");
    expect(refusal(() => editDocument(again, copies([op([{ path: [], key: "nested", value: "x" }])])))).toBe("documentShape");
    expect(refusal(() => editDocument(again, copies([op([{ path: ["missing"], key: "a", value: "x" }])])))).toBe("documentShape");
  });

  it("reads back a node put in from another document as refused when it shares a uuid with it, but one naming something else", () => {
    const uuid = (n: number) => `EEEEEEEE-0000-4000-8000-${String(n).padStart(12, "0")}`;
    const node: TypedNode = {
      type: "Map",
      value: {
        uuid: { type: "Value", value: uuid(1) },
        // A file in the media store, which every copy names alike.
        asset_id: { type: "Value", value: uuid(3) },
        element: { type: "Map", value: { uuid: { type: "Value", value: uuid(2) } } },
      },
    };
    const put = (renames: [string, string][]): StructureOp => ({ op: "putNode", parent: "", node, renames });
    for (const [renames, reason] of [
      [[[uuid(1), uuid(11)], [uuid(2), uuid(12)]], undefined],
      // The element's own uuid kept, as the entry ProPresenter 22 could not open held it.
      [[[uuid(1), uuid(11)]], "verifyFailed"],
    ] as [[string, string][], string | undefined][]) {
      const { doc, group } = cueDoc({ a: 1 });
      const op = { ...put(renames), parent: group };
      editDocument(doc, copies([op]));
      expect(refusal(() => checkCopies(doc, [op]))).toBe(reason);
    }
  });

  it("refuses to copy a container no copy makes: a tree, a text", () => {
    for (const make of [() => new LoroTree(), () => new LoroText()]) {
      const { doc } = cueDoc({ a: 1 });
      (doc.getMap("root").get("cue") as LoroMap).setContainer("odd", make() as never);
      doc.commit();
      const op: StructureOp = { op: "copyMap", from: ["cue"], to: ["cues"], key: "c", renames: [], sets: [] };
      expect(refusal(() => editDocument(doc, copies([op])))).toBe("newContainer");
    }
  });

  it("copies a node before, after, or at the end of its group, and refuses one placed beside a node that is not there", () => {
    const node = (where: Partial<Extract<StructureOp, { op: "copyNode" }>>, uuid: string): StructureOp => ({
      op: "copyNode",
      node: "",
      parent: "",
      renames: [["S0", uuid]],
      ...where,
    });
    const { doc, group, slides } = cueDoc({ a: 1 });
    const ops = [node({ node: slides[0], parent: group, after: slides[0] }, "N1"), node({ node: slides[0], parent: group, before: slides[0] }, "N2"), node({ node: slides[0], parent: group }, "N3")];
    editDocument(doc, copies(ops));
    const tree = doc.getMap("root").get("cue_group_placements") as LoroTree;
    expect((tree.getNodeByID(group)!.children() ?? []).map((n) => n.data.get("uuid"))).toEqual(["N2", "S0", "N1", "S1", "N3"]);
    expect(() => checkCopies(doc, ops)).not.toThrow();
    // A copy that is not there, or a node to put it beside that is not.
    expect(refusal(() => checkCopies(doc, [node({ node: slides[0], parent: group }, "N9")]))).toBe("verifyFailed");
    const other = cueDoc({ a: 1 });
    expect(refusal(() => editDocument(other.doc, copies([node({ node: other.slides[0], parent: other.group, before: "99@9" }, "N4")])))).toBe("documentShape");
  });

  it("refuses at read-back a copy whose list holds a value where its original holds a map", () => {
    const { doc } = cueDoc({ a: 1 });
    const op: StructureOp = { op: "copyMap", from: ["cue"], to: ["cues"], key: "c", renames: [], sets: [] };
    editDocument(doc, copies([op]));
    const copy = (doc.getMap("root").get("cues") as LoroMap).get("c") as LoroMap;
    const elements = copy.get("elements") as LoroMovableList;
    elements.delete(0, 1);
    elements.insert(0, { name: "x" });
    doc.commit();
    expect(refusal(() => checkCopies(doc, [op]))).toBe("verifyFailed");
  });
});

describe("a style put in through Loro's JSON form", () => {
  const map = (value: Record<string, TypedNode>): TypedNode => ({ type: "Map", value });
  const v = (value: Json): TypedNode => ({ type: "Value", value });
  const cueOf = (doc: LoroDoc) => doc.getMap("root").get("cue") as LoroMap;

  it("empties a list and puts maps, lists and values in, each number of its own kind, and reads them back", () => {
    const { doc } = cueDoc({ a: 1, size: { w: d(1) } });
    const ops: StructureOp[] = [
      { op: "emptyList", path: ["cue"], key: "elements", count: 1 },
      { op: "put", path: ["cue", "elements"], key: 0, node: map({ name: v("put"), x: v(d(43)) }) },
      { op: "put", path: ["cue", "names"], key: 1, node: v("B") },
      { op: "put", path: ["cue"], key: "guides", node: { type: "List", value: [map({ at: v(d(840)) })] } },
      { op: "put", path: ["cue"], key: "size", node: v({ w: d(1920) }) },
      { op: "put", path: ["cue"], key: "data", node: v(new Uint8Array([1, 2])) },
    ];
    editDocument(doc, copies(ops));
    expect(() => checkCopies(doc, ops)).not.toThrow();
    const cue = cueOf(doc);
    expect((cue.get("elements") as LoroMovableList).toJSON()).toEqual([{ name: "put", x: 43 }]);
    expect((cue.get("names") as LoroList).toJSON()).toEqual(["A", "B"]);
    expect(cue.get("data")).toEqual(new Uint8Array([1, 2]));
    const spelling = typedSpelling(readKinds(doc, [cue])[0]);
    expect(spelling).toContain('"x":{"type":"Value","value":"double:43"}');
    expect(spelling).toContain('"at":{"type":"Value","value":"double:840"}');

    // What the document holds afterwards is not what was put: refused at read-back.
    (cue.get("guides") as LoroList).delete(0, 1);
    doc.commit();
    expect(refusal(() => checkCopies(doc, ops))).toBe("verifyFailed");
  });

  it("refuses a put over a container, a container over a value, bytes or anything but the end in a list, and a list emptied of more than it holds", () => {
    const put = (path: (string | number)[], key: string | number, node: TypedNode) => refusal(() => editDocument(cueDoc({ a: 1 }).doc, copies([{ op: "put", path, key, node }])));
    expect(put(["cue"], "nested", v("x"))).toBe("documentShape");
    expect(put(["cue"], "a", map({}))).toBe("documentShape");
    expect(put(["cue", "names"], 0, v("x"))).toBe("documentShape");
    expect(put(["cue", "names"], 1, v(new Uint8Array([1])))).toBe("newContainer");
    expect(refusal(() => editDocument(cueDoc({ a: 1 }).doc, copies([{ op: "emptyList", path: ["cue"], key: "names", count: 2 }])))).toBe("documentShape");
    expect(refusal(() => editDocument(cueDoc({ a: 1 }).doc, copies([{ op: "emptyList", path: ["cue"], key: "a", count: 1 }])))).toBe("documentShape");
  });
});

describe("a value set over one of the document's", () => {
  it("keeps the kind of every number it replaces: a group colour's whole channels doubles, as ProPresenter holds them", () => {
    const doc = new LoroDoc();
    doc.setPeerId(1);
    doc.getMap("root").setContainer("group", new LoroMap()).set("color", { red: 0.5, green: 0.25, blue: 0.75, alpha: 0.5 });
    doc.commit();
    doc.setPeerId(2);
    const values = [{ path: ["group"], key: "color", value: { red: 1, green: 0.27, blue: 0, alpha: 1 } }];
    editDocument(doc, { boxes: [], values, ops: [] } as unknown as DatabaseEdit);
    const group = readKinds(doc, [doc.getMap("root").get("group") as LoroMap])[0] as Json;
    expect(group.value.color.value).toEqual({ red: d(1), green: 0.27, blue: d(0), alpha: d(1) });
    expect(() => checkValues(doc, values as never)).not.toThrow();

    // Read back against the value it replaced: an integer written over a double is refused.
    const plain = new LoroDoc();
    plain.setPeerId(1);
    plain.getMap("root").setContainer("group", new LoroMap()).set("color", { red: 0.5, green: 0.25, blue: 0.75, alpha: 0.5 });
    plain.commit();
    plain.setPeerId(2);
    (plain.getMap("root").get("group") as LoroMap).set("color", { red: 0.5, green: 0.25, blue: 0.75, alpha: 1 });
    plain.commit();
    expect(refusal(() => checkValues(plain, [{ path: ["group"], key: "color", value: { red: 0.5, green: 0.25, blue: 0.75, alpha: 1 } }]))).toBe("verifyFailed");
  });
});
