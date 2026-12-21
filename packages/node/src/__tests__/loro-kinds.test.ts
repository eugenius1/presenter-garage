import { LoroDoc, LoroMap, LoroMovableList } from "loro-crdt/base64";
import { describe, expect, it } from "vitest";
import { FixError } from "@presenter-garage/core/lib/fixes";
import type { StructureOp } from "@presenter-garage/core/lib/database-edit";
import { checkCopies } from "../loro-edit";
import { DOUBLE, jsonText, readKinds, typedSpelling, unmarked } from "../loro-kinds";

/**
 * Telling Loro's doubles from its integers, which `toJSON()` gives alike,
 * on documents built by hand: each written through Loro's JSON form, the
 * one way `loro-crdt` writes a whole double.
 */

type Json = any;

const d = (n: number) => ({ [DOUBLE]: n });

/** A document whose `root` holds `values`, each number marked a double written as one, and a map `copy` holding `copy`. */
function docWith(values: Record<string, Json>, copy?: Record<string, Json>): LoroDoc {
  const plain = new LoroDoc();
  plain.setPeerId(1);
  const root = plain.getMap("root");
  for (const [key, value] of Object.entries(values)) root.set(key, unmarked(value));
  const inner = copy && root.setContainer("copy", new LoroMap());
  for (const [key, value] of Object.entries(copy ?? {})) inner!.set(key, unmarked(value));
  plain.commit();
  const json = plain.exportJsonUpdates(undefined, undefined, false);
  const innerId = inner?.id;
  plain.free();
  const doc = new LoroDoc();
  doc.importJsonUpdates(jsonText(json, (cid, at) => (cid === "cid:root-root:Map" ? values[at] : cid === innerId ? copy![at] : undefined)));
  return doc;
}

const refusal = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof FixError) return e.reason;
    throw e;
  }
  return undefined;
};

describe("the kind of each number in a Loro document", () => {
  it("tells a whole double from an integer, alone or in a plain value, and leaves the rest as they are", () => {
    const values = { opacity: d(1), enum: 2, half: 0.5, name: "x", bounds: { x: d(0), y: d(100), w: 1.5 }, range: { start: 0, end: 4 } };
    const doc = docWith(values);
    expect(doc.toJSON().root.opacity).toBe(1);
    const read = readKinds(doc, [doc.getMap("root")])[0];
    expect(Object.fromEntries(Object.entries(read.value).map(([k, v]) => [k, (v as { value: unknown }).value]))).toEqual(values);
    doc.free();
  });

  it("refuses what it cannot tell: a value holding both kinds, a whole number in a list", () => {
    const mixed = docWith({ bounds: { x: d(0), y: 1 } });
    expect(refusal(() => readKinds(mixed, [mixed.getMap("root")]))).toBe("newContainer");
    mixed.free();
    const listed = new LoroDoc();
    listed.getMap("root").setContainer("list", new LoroMovableList()).insert(0, 3);
    listed.commit();
    expect(refusal(() => readKinds(listed, [listed.getMap("root")]))).toBe("newContainer");
    // A list of strings, as a real document's lists of uuids are, is read as it is.
    const uuids = new LoroDoc();
    uuids.getMap("root").setContainer("list", new LoroMovableList()).insert(0, "A");
    uuids.commit();
    expect(readKinds(uuids, [uuids.getMap("root")])[0].value.list.type).toBe("MovableList");
  });

  it("is read on forks, leaving the document as it was", () => {
    const doc = docWith({ a: d(1), b: 2 });
    const version = JSON.stringify([...doc.oplogVersion().toJSON()]);
    readKinds(doc, [doc.getMap("root")]);
    expect(JSON.stringify([...doc.oplogVersion().toJSON()])).toBe(version);
  });

  it("spells a map's own key named cid, leaving out only a container's id", () => {
    const spell = (values: Record<string, Json>) => {
      const doc = docWith(values);
      return typedSpelling(readKinds(doc, [doc.getMap("root")])[0]);
    };
    expect(spell({ cid: "a" })).not.toBe(spell({ cid: "b" }));
    expect(spell({ x: 1, nested: { cid: "a" } })).not.toBe(spell({ x: 1, nested: { cid: "b" } }));
    expect(spell({ x: 1 })).not.toBe(spell({ x: 1, cid: "a" }));
    // Two documents, their containers' ids apart, spell the same.
    expect(spell({ x: 1, nested: { y: 2 } })).toBe(spell({ x: 1, nested: { y: 2 } }));
  });

  it("spells two maps alike only when their numbers are of the same kinds", () => {
    const a = docWith({ x: d(1) });
    const b = docWith({ x: 1 });
    expect(typedSpelling(readKinds(a, [a.getMap("root")])[0])).not.toBe(typedSpelling(readKinds(b, [b.getMap("root")])[0]));
    expect(typedSpelling(readKinds(a, [a.getMap("root")])[0])).toBe(typedSpelling((() => { const c = docWith({ x: d(1) }); return readKinds(c, [c.getMap("root")])[0]; })()));
  });
});

describe("Loro's JSON form, written with doubles", () => {
  it("writes a double as one, whole, negative zero, huge or in a plain value or list, and refuses one not finite", () => {
    const values = { a: d(1), z: d(-0), huge: d(1e21), tiny: d(1e-7), list: [d(2), "x"], nested: { deep: { n: d(3) } } };
    const doc = docWith(values);
    const read = readKinds(doc, [doc.getMap("root")])[0];
    // A double that is not whole, or too big for an integer, is one whatever JavaScript writes, so it needs no mark.
    const { z: _z, ...rest } = Object.fromEntries(Object.entries(read.value).map(([k, v]) => [k, (v as { value: unknown }).value]));
    const { z: _zero, ...want } = values;
    expect(rest).toEqual({ ...want, tiny: 1e-7, huge: 1e21 });
    expect(typedSpelling(read.value.z)).toBe('{"type":"Value","value":"double:-0"}');
    expect(Object.is(doc.getMap("root").get("z"), -0)).toBe(true);
    expect(refusal(() => docWith({ inf: d(Infinity) }))).toBe("newContainer");
  });

  it("writes the items a list insert holds by their place, leaving those it is not asked for", () => {
    const plain = new LoroDoc();
    plain.setPeerId(1);
    const list = plain.getMap("root").setContainer("list", new LoroMovableList());
    list.insert(0, 1);
    list.insert(1, 2);
    list.insert(2, "s");
    plain.commit();
    const json = plain.exportJsonUpdates(undefined, undefined, false);
    const id = list.id;
    plain.free();
    const doc = new LoroDoc();
    doc.importJsonUpdates(jsonText(json, (cid, at) => (cid === id && at === 1 ? d(2) : undefined)));
    expect(doc.toJSON().root.list).toEqual([1, 2, "s"]);
    // The second a double, which no list a copy reads holds: refused as it is read.
    expect(refusal(() => readKinds(doc, [doc.getMap("root")]))).toBe("newContainer");
    expect(unmarked([d(1), { x: d(2) }])).toEqual([1, { x: 2 }]);
  });
});

describe("guard 4 on a copy", () => {
  const op: StructureOp = { op: "copyMap", from: ["original"], to: [], key: "copy", renames: [], sets: [] };

  /** A document with the map `original` and a copy beside it holding `copy`. */
  function withOriginal(original: Record<string, Json>, copy: Record<string, Json>): LoroDoc {
    const doc = docWith({}, copy);
    const map = doc.getMap("root").setContainer("original", new LoroMap());
    for (const [key, value] of Object.entries(original)) map.set(key, unmarked(value));
    doc.commit();
    // Written again as JSON, so the original's doubles are doubles too.
    const json = doc.exportJsonUpdates(undefined, undefined, false);
    const id = map.id;
    const copyId = (doc.getMap("root").get("copy") as LoroMap).id;
    doc.free();
    const out = new LoroDoc();
    out.importJsonUpdates(jsonText(json, (cid, at) => (cid === id ? original[at] : cid === copyId ? copy[at] : undefined)));
    return out;
  }

  it("passes a copy holding every number as its original holds it", () => {
    const doc = withOriginal({ opacity: d(1), enum: 3 }, { opacity: d(1), enum: 3 });
    expect(() => checkCopies(doc, [op])).not.toThrow();
  });

  it("refuses a copy holding an integer where its original holds a double, which the JSON shows the same", () => {
    const doc = withOriginal({ opacity: d(1), enum: 3 }, { opacity: 1, enum: 3 });
    expect(doc.toJSON().root.copy).toEqual(doc.toJSON().root.original);
    expect(refusal(() => checkCopies(doc, [op]))).toBe("verifyFailed");
  });

  it("refuses a copy holding a plain value where its original holds a map", () => {
    const doc = withOriginal({ inner: 1 }, {});
    (doc.getMap("root").get("original") as LoroMap).setContainer("nested", new LoroMap()).set("a", "b");
    (doc.getMap("root").get("copy") as LoroMap).set("inner", 1);
    (doc.getMap("root").get("copy") as LoroMap).set("nested", { a: "b" });
    doc.commit();
    expect(doc.toJSON().root.copy).toEqual(doc.toJSON().root.original);
    expect(refusal(() => checkCopies(doc, [op]))).toBe("verifyFailed");
  });
});
