import { LoroDoc, LoroMap } from "loro-crdt/base64";
import { describe, expect, it } from "vitest";
import { FixError } from "@presenter-garage/core/lib/fixes";
import type { DatabaseEdit, ValueEdit } from "@presenter-garage/core/lib/database-edit";
import { checkValues, editDocument } from "../loro-edit";
import { DOUBLE, readKinds } from "../loro-kinds";

/**
 * Values set over a document's own, on Loro documents built by hand: each
 * number written as the kind of the one it replaces, and read back against
 * that one rather than against the plan. A group colour is the case that
 * went wrong: its 0 and 1 channels were written as integers.
 */

type Json = any;

const d = (n: number) => ({ [DOUBLE]: n });

const refusal = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof FixError) return e.reason;
    throw e;
  }
  return undefined;
};

/** A document whose `root` holds a map `group` with `values`, each double written as one, by peer 1; edited next by peer 2, as a write is by a new peer. */
function groupDoc(values: Record<string, Json>): LoroDoc {
  const doc = new LoroDoc();
  doc.setPeerId(1);
  const group = doc.getMap("root").setContainer("group", new LoroMap());
  for (const [key, value] of Object.entries(values)) group.set(key, value);
  doc.commit();
  doc.setPeerId(2);
  return doc;
}

const groupKinds = (doc: LoroDoc): Json => (readKinds(doc, [doc.getMap("root").get("group") as LoroMap])[0] as Json).value;
const edited = (values: ValueEdit[]) => ({ boxes: [], values, ops: [] }) as unknown as DatabaseEdit;

describe("a value set over one of the document's", () => {
  it("writes each number as the kind of the one it replaces: a group colour's whole channels as doubles", () => {
    const doc = groupDoc({ color: { red: 0.5, green: 0.25, blue: 0.75, alpha: 0.5 }, name: "Verse" });
    const values: ValueEdit[] = [
      { path: ["group"], key: "color", value: { red: 1, green: 0.27, blue: 0, alpha: 1 } },
      { path: ["group"], key: "name", value: "Chorus" },
    ];
    editDocument(doc, edited(values));
    expect(groupKinds(doc).color.value).toEqual({ red: d(1), green: 0.27, blue: d(0), alpha: d(1) });
    expect(groupKinds(doc).name.value).toBe("Chorus");
    expect(refusal(() => checkValues(doc, values))).toBeUndefined();
  });

  it("is read back against the value it replaced, not the plan: an integer over a double is refused", () => {
    const doc = groupDoc({ color: { red: 0.5, green: 0.25, blue: 0.75, alpha: 0.5 } });
    // Written through Loro's JavaScript API, as every value was: the plan's JSON, the wrong kind.
    (doc.getMap("root").get("group") as LoroMap).set("color", { red: 0.5, green: 0.25, blue: 0.75, alpha: 1 });
    doc.commit();
    expect(refusal(() => checkValues(doc, [{ path: ["group"], key: "color", value: { red: 0.5, green: 0.25, blue: 0.75, alpha: 1 } }]))).toBe("verifyFailed");
  });

  it("refuses null over a value but where the edit clears it, and lets anything go where nothing was", () => {
    const uuid = "AAAAAAAA-0000-4000-8000-000000000001";
    const doc = groupDoc({ parameter_uuid: uuid, color: { red: 0.5, green: 0.25, blue: 0.75, alpha: 0.5 } });
    const values: ValueEdit[] = [
      { path: ["group"], key: "parameter_uuid", value: null },
      { path: ["group"], key: "color", value: null, clears: true },
      { path: ["group"], key: "name", value: "Bridge" },
    ];
    editDocument(doc, edited(values));
    expect(refusal(() => checkValues(doc, values))).toBe("verifyFailed");
    // The colour taken away, as ProPresenter keeps a group with none, and a name where there was none: both kept.
    expect(refusal(() => checkValues(doc, values.slice(1)))).toBeUndefined();
  });
});

describe("a value whose field holds doubles", () => {
  it.each([
    ["every channel whole", { red: 1, green: 0, blue: 0, alpha: 1 }, { red: d(1), green: d(0), blue: d(0), alpha: d(1) }],
    ["whole and fractional channels", { red: 1, green: 0.27, blue: 0, alpha: 1 }, { red: d(1), green: 0.27, blue: d(0), alpha: d(1) }],
  ])("is written as doubles where the document held nothing to take the kind from: a colour given to a group with none, %s", (_, color, kinds) => {
    const doc = groupDoc({ color: null });
    const values: ValueEdit[] = [{ path: ["group"], key: "color", value: color, doubles: true }];
    editDocument(doc, edited(values));
    expect(groupKinds(doc).color.value).toEqual(kinds);
    expect(refusal(() => checkValues(doc, values))).toBeUndefined();

    // Written through Loro's JavaScript API, its whole channels integers: refused on reading back.
    const plain = groupDoc({ color: null });
    (plain.getMap("root").get("group") as LoroMap).set("color", color);
    plain.commit();
    expect(refusal(() => checkValues(plain, values))).toBe("verifyFailed");
  });

  it("refuses a whole number where nothing was to take its kind from and the edit declares none", () => {
    const values: ValueEdit[] = [{ path: ["group"], key: "color", value: { red: 1, green: 0.27, blue: 0, alpha: 1 } }];
    expect(refusal(() => editDocument(groupDoc({ color: null }), edited(values)))).toBe("documentShape");
    expect(refusal(() => editDocument(groupDoc({}), edited([{ path: ["group"], key: "count", value: 3 }])))).toBe("documentShape");
    // A key the value it replaces lacks is as unknown: the kind of a channel it never held cannot be taken from it.
    expect(refusal(() => editDocument(groupDoc({ color: { red: 0.5 } }), edited(values)))).toBe("documentShape");

    // Read back too, written where a write let it through.
    const plain = groupDoc({ color: null });
    (plain.getMap("root").get("group") as LoroMap).set("color", { red: 1, green: 0.27, blue: 0, alpha: 1 });
    plain.commit();
    expect(refusal(() => checkValues(plain, values))).toBe("verifyFailed");
    // A fractional number where nothing was is a double whatever the field: told, and let through.
    expect(refusal(() => editDocument(groupDoc({}), edited([{ path: ["group"], key: "ratio", value: 0.5 }])))).toBeUndefined();
  });
});

describe("a colour the old write left with numbers of both kinds", () => {
  it("is mended by a new colour, read back as four doubles, but never over a value of another shape", () => {
    // Written through Loro's JavaScript API, as every colour was: its 1 an integer, its 0.5 a double.
    const doc = groupDoc({ color: { red: 1, green: 0.5, blue: 0.25, alpha: 1 } });
    expect(groupKinds(doc).color.value).toEqual({ red: 1, green: 0.5, blue: 0.25, alpha: 1 });
    const values: ValueEdit[] = [{ path: ["group"], key: "color", value: { red: 1, green: 0, blue: 0, alpha: 1 }, doubles: true }];
    editDocument(doc, edited(values));
    expect(groupKinds(doc).color.value).toEqual({ red: d(1), green: d(0), blue: d(0), alpha: d(1) });
    expect(refusal(() => checkValues(doc, values))).toBeUndefined();

    // A key the colour held left out, or a string where a colour was: refused alike.
    expect(refusal(() => editDocument(groupDoc({ color: { red: 1, green: 0.5, blue: 0.25, alpha: 1, extra: 1 } }), edited(values)))).toBe("documentShape");
    expect(refusal(() => editDocument(groupDoc({ color: "red" }), edited(values)))).toBe("documentShape");
    // A lone number its field holds as a double, written over an integer the same way.
    const ratio = groupDoc({ ratio: 1 });
    const set: ValueEdit[] = [{ path: ["group"], key: "ratio", value: 2, doubles: true }];
    editDocument(ratio, edited(set));
    expect(groupKinds(ratio).ratio.value).toEqual(d(2));
    expect(refusal(() => checkValues(ratio, set))).toBeUndefined();
  });
});

describe("an edit setting a number in a map it copies", () => {
  it("is refused, since a copy reads its original before the number is set", () => {
    const doc = groupDoc({ color: { red: 0.5, green: 0.25, blue: 0.75, alpha: 0.5 } });
    const edit = {
      boxes: [],
      values: [{ path: ["group"], key: "color", value: { red: 1, green: 0.27, blue: 0, alpha: 1 }, doubles: true }],
      ops: [{ op: "copyMap", from: ["group"], to: [], key: "copy", renames: [], sets: [] }],
    } as unknown as DatabaseEdit;
    expect(refusal(() => editDocument(doc, edit))).toBe("documentShape");
  });
});

describe("a value set where the document holds something else", () => {
  const colour = { red: 1, green: 0.27, blue: 0, alpha: 1 };

  it("is refused over a container, or in a map that is not there, before anything is written", () => {
    const doc = groupDoc({});
    (doc.getMap("root").get("group") as LoroMap).setContainer("color", new LoroMap());
    doc.commit();
    expect(refusal(() => editDocument(doc, edited([{ path: ["group"], key: "color", value: colour, doubles: true }])))).toBe("documentShape");
    expect(refusal(() => editDocument(groupDoc({}), edited([{ path: ["missing"], key: "color", value: colour, doubles: true }])))).toBe("documentShape");
  });

  it("is refused on reading back over a container, and a colour over a value of another shape", () => {
    // A colour set by hand where the group held a map, as no write lets through.
    const overMap = groupDoc({});
    overMap.setPeerId(3);
    (overMap.getMap("root").get("group") as LoroMap).setContainer("color", new LoroMap());
    overMap.commit();
    overMap.setPeerId(2);
    (overMap.getMap("root").get("group") as LoroMap).set("color", colour);
    overMap.commit();
    expect(refusal(() => checkValues(overMap, [{ path: ["group"], key: "color", value: colour, doubles: true }]))).toBe("verifyFailed");

    // A fractional colour is set as it is, through the JavaScript API: only reading back sees it replaced a string.
    const fractional = { red: 0.5, green: 0.25, blue: 0.75, alpha: 0.5 };
    const overString = groupDoc({ color: "red" });
    const values: ValueEdit[] = [{ path: ["group"], key: "color", value: fractional, doubles: true }];
    editDocument(overString, edited(values));
    expect(refusal(() => checkValues(overString, values))).toBe("verifyFailed");
  });

  it("is refused on reading back where the value it replaced held both kinds of number", () => {
    // A colour of a 1.0 and a 0 put by peer 3 through Loro's JSON form, as no ProPresenter colour is.
    const doc = groupDoc({});
    doc.setPeerId(3);
    editDocument(doc, { boxes: [], values: [], ops: [{ op: "put", path: ["group"], key: "color", node: { type: "Value", value: { red: d(1), green: 0 } } }] } as unknown as DatabaseEdit);
    expect(() => groupKinds(doc)).toThrow(FixError);
    doc.setPeerId(2);
    (doc.getMap("root").get("group") as LoroMap).set("color", { red: 0.5, green: 0.5, blue: 0.5, alpha: 0.5 });
    doc.commit();
    expect(refusal(() => checkValues(doc, [{ path: ["group"], key: "color", value: { red: 0.5, green: 0.5, blue: 0.5, alpha: 0.5 } }]))).toBe("verifyFailed");
  });

  it("is refused on reading back a document with more than one head, which is not an edit made alone", () => {
    const doc = groupDoc({ name: "Verse" });
    const other = doc.fork();
    other.setPeerId(3);
    (other.getMap("root").get("group") as LoroMap).set("name", "Bridge");
    other.commit();
    (doc.getMap("root").get("group") as LoroMap).set("name", "Chorus");
    doc.commit();
    doc.import(other.export({ mode: "update" }));
    other.free();
    expect(doc.frontiers()).toHaveLength(2);
    expect(refusal(() => checkValues(doc, [{ path: ["group"], key: "name", value: "Chorus" }]))).toBe("verifyFailed");
  });
});

describe("a value whose map is not in the document", () => {
  it("is left to the JSON's comparison, which finds nothing where the plan put it", () => {
    const doc = groupDoc({ name: "Verse" });
    (doc.getMap("root").get("group") as LoroMap).set("name", "Chorus");
    doc.commit();
    expect(refusal(() => checkValues(doc, [{ path: ["missing"], key: "name", value: "Chorus" }]))).toBeUndefined();
  });
});
