import { LoroDoc, LoroMap, LoroMovableList } from "loro-crdt/base64";
import { describe, expect, it } from "vitest";
import { FixError } from "@presenter-garage/core/lib/fixes";
import { checkLibrary, isMove, libraryEdit, librariesListed, PathRefused, type LibraryItemChange } from "../database-path";
import { containerAt, editDocument } from "../loro-edit";
import { DOUBLE, jsonText, readKinds, typedSpelling, unmarked } from "../loro-kinds";

/**
 * The library list's change for a ProPresenter 22 rename or move, on lists
 * built by hand: a rename sets an item's `url` in its place; a move takes
 * the item out of its library and puts a new map holding only its `url` at
 * the end of the other's, as ProPresenter 22.0.1 does, every number of the
 * kind the old one held.
 */

type Json = any;

const d = (n: number) => ({ [DOUBLE]: n });

/**
 * An item's `url`, as ProPresenter 22.0.1 keeps one: its numbers whole
 * doubles where asked, which only Loro's JSON form writes, or, `mixed`, its
 * `platform` alone, a value holding both kinds.
 */
const itemUrl = (corePath: string, double: false | true | "mixed" = false): Json => ({
  RelativeFilePath: { local: { root: double === true ? d(10) : 10, path: `Libraries/${corePath}.pro` }, __tag: "local" },
  Storage: null,
  platform: double ? d(0) : 0,
});

/**
 * A library list holding `libraries`, each item's `url` written through
 * Loro's JSON form, so a marked double stays one; `extra` adds a key to
 * the item of that path, as no item ProPresenter keeps holds.
 */
function libraryDoc(libraries: Record<string, Json[]>, extra?: string): LoroDoc {
  const plain = new LoroDoc();
  plain.setPeerId(1);
  const children = plain.getMap("root").setContainer("rootLibrary", new LoroMap()).setContainer("ChildType", new LoroMap());
  children.set("__tag", "libraryChildren");
  const list = children.setContainer("libraryChildren", new LoroMap()).setContainer("libraries", new LoroMovableList());
  const urls = new Map<string, Json>();
  for (const [name, items] of Object.entries(libraries)) {
    const library = list.pushContainer(new LoroMap());
    const type = library.setContainer("ChildType", new LoroMap());
    type.set("__tag", "libraryItems");
    const inIt = type.setContainer("libraryItems", new LoroMap()).setContainer("items", new LoroMovableList());
    for (const url of items) {
      const item = inIt.pushContainer(new LoroMap());
      item.set("url", unmarked(url));
      urls.set(item.id, url);
      if (extra !== undefined && url.RelativeFilePath.local.path === `Libraries/${extra}.pro`) item.set("bookmark", "kept");
    }
    library.set("url", { RelativeFilePath: { local: { root: 10, path: `Libraries/${name}` }, __tag: "local" }, Storage: null, platform: 1 });
  }
  plain.commit();
  const json = plain.exportJsonUpdates(undefined, undefined, false);
  plain.free();
  const doc = new LoroDoc();
  doc.importJsonUpdates(jsonText(json, (cid, at) => (at === "url" ? urls.get(cid) : undefined)));
  return doc;
}

const rootOf = (doc: LoroDoc) => (doc.toJSON() as { root: unknown }).root;

/** The library list's paths, by library. */
const paths = (doc: LoroDoc): string[][] =>
  (rootOf(doc) as Json).rootLibrary.ChildType.libraryChildren.libraries.map((library: Json) =>
    library.ChildType.libraryItems.items.map((item: Json) => item.url.RelativeFilePath.local.path)
  );

/** The edit planned on `doc`, then made on it by a new peer and read back afresh as the writer does; the document it leaves. */
function made(doc: LoroDoc, items: readonly LibraryItemChange[]): LoroDoc {
  const edit = libraryEdit(doc, rootOf(doc), items);
  doc.setPeerId(2);
  editDocument(doc, { boxes: [], values: edit.values, ops: edit.ops }, { message: "test", timestamp: false });
  const after = new LoroDoc();
  after.import(doc.export({ mode: "snapshot" }));
  checkLibrary(after, edit);
  return after;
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

describe("a library list's item moved to another library", () => {
  it("is taken out of its library and put, holding its url alone, at the end of the other's", () => {
    const doc = libraryDoc({ Default: [itemUrl("Default/Song"), itemUrl("Default/Other")], Chants: [itemUrl("Chants/Hymn")] });
    const edit = libraryEdit(doc, rootOf(doc), [{ from: "Default/Song", to: "Chants/Song" }]);
    expect(edit.values).toEqual([]);
    expect(edit.ops.map((op) => op.op)).toEqual(["deleteHolding", "put"]);
    expect(edit.ops[1]).toMatchObject({ op: "put", key: 1 });
    const after = made(doc, [{ from: "Default/Song", to: "Chants/Song" }]);
    expect(paths(after)).toEqual([["Libraries/Default/Other.pro"], ["Libraries/Chants/Hymn.pro", "Libraries/Chants/Song.pro"]]);
    expect(Object.keys((rootOf(after) as Json).rootLibrary.ChildType.libraryChildren.libraries[1].ChildType.libraryItems.items[1])).toEqual(["url"]);
  });

  it("is found by the path its item holds, spelled otherwise than its row, and put at the row's new path exactly", () => {
    for (const stored of ["Default/song", `Default/${"Éloge".normalize("NFD")}`]) {
      const row = stored === "Default/song" ? "Default/Song" : `Default/${"Éloge".normalize("NFC")}`;
      const doc = libraryDoc({ Default: [itemUrl(stored), itemUrl("Default/Other")], Chants: [] });
      const to = `Chants/${row.split("/")[1]}`;
      const edit = libraryEdit(doc, rootOf(doc), [{ from: row, to }]);
      expect(edit.ops[0]).toMatchObject({ op: "deleteHolding", value: `Libraries/${stored}.pro` });
      const after = made(doc, [{ from: row, to }]);
      expect(paths(after)).toEqual([["Libraries/Default/Other.pro"], [`Libraries/${to}.pro`]]);
    }
  });

  it("keeps every number of its url of the kind it was, a whole double included", () => {
    const doc = libraryDoc({ Default: [itemUrl("Default/Song", true)], Chants: [] });
    const before = readKinds(doc, [containerAt(doc, ["rootLibrary", "ChildType", "libraryChildren", "libraries", 0, "ChildType", "libraryItems", "items", 0])!]);
    const after = made(doc, [{ from: "Default/Song", to: "Chants/Song" }]);
    const [moved] = readKinds(after, [containerAt(after, ["rootLibrary", "ChildType", "libraryChildren", "libraries", 1, "ChildType", "libraryItems", "items", 0])!]);
    const want = structuredClone(before[0]) as Json;
    want.value.url.value.RelativeFilePath.local.path = "Libraries/Chants/Song.pro";
    expect(typedSpelling(moved)).toBe(typedSpelling(want));
    expect((moved as Json).value.url.value.platform).toEqual(d(0));
    expect((moved as Json).value.url.value.RelativeFilePath.local.root).toEqual(d(10));
  });

  it("goes into an empty library, and two go in, in the order planned", () => {
    const doc = libraryDoc({ Default: [itemUrl("Default/Song"), itemUrl("Default/Other"), itemUrl("Default/Third")], Archive: [] });
    const items = [
      { from: "Default/Other", to: "Archive/Other" },
      { from: "Default/Song", to: "Archive/Song" },
    ];
    expect(libraryEdit(doc, rootOf(doc), items).ops.filter((op) => op.op === "put").map((op) => (op as { key: number }).key)).toEqual([0, 1]);
    expect(paths(made(doc, items))).toEqual([["Libraries/Default/Third.pro"], ["Libraries/Archive/Other.pro", "Libraries/Archive/Song.pro"]]);
  });

  it("reads a rename in the same library back where its item is once a move has taken another out before it", () => {
    const doc = libraryDoc({ Default: [itemUrl("Default/Song"), itemUrl("Default/Other")], Chants: [itemUrl("Chants/Hymn")] });
    const items = [
      { from: "Default/Other", to: "Default/Renamed" },
      { from: "Default/Song", to: "Chants/Song" },
      { from: "Chants/Hymn", to: "Default/Hymn" },
    ];
    const edit = libraryEdit(doc, rootOf(doc), items);
    expect(edit.values.map((v) => v.path.at(-1))).toEqual([1]);
    expect(edit.readBack.map((v) => v.path.at(-1))).toEqual([0]);
    expect(paths(made(doc, items))).toEqual([["Libraries/Default/Renamed.pro", "Libraries/Default/Hymn.pro"], ["Libraries/Chants/Song.pro"]]);
  });

  it("reads a renamed item's numbers back against its own url, not the one now where it was before the move", () => {
    // The item before it holds doubles, it integers: compared with that item, its kinds would read as changed.
    const doc = libraryDoc({ Default: [itemUrl("Default/Song"), itemUrl("Default/Other", true), itemUrl("Default/Third")], Chants: [] });
    const items = [
      { from: "Default/Song", to: "Chants/Song" },
      { from: "Default/Third", to: "Default/Renamed" },
    ];
    expect(paths(made(doc, items))).toEqual([["Libraries/Default/Other.pro", "Libraries/Default/Renamed.pro"], ["Libraries/Chants/Song.pro"]]);
  });

  it("goes under the library's path as the library spells it", () => {
    // Composed, where the old library's ASCII name would have it decomposed as a Mac's new segment is.
    const doc = libraryDoc({ Default: [itemUrl("Default/Song")], "\u00c9glise": [] });
    expect(paths(made(doc, [{ from: "Default/Song", to: "\u00c9glise/Song" }]))).toEqual([[], ["Libraries/\u00c9glise/Song.pro"]]);
  });

  it.each([
    ["cased otherwise", "\u00c9GLISE/Song"],
    ["composed otherwise", "E\u0301glise/Song"],
  ])("refuses as stale a library spelled otherwise than the move's path, %s, as one renamed since the plan is", (_what, to) => {
    // The row would take the path as planned and the item the library as it is: the two would no longer agree.
    const doc = libraryDoc({ Default: [itemUrl("Default/Song")], "\u00c9glise": [] });
    let thrown: unknown;
    try {
      libraryEdit(doc, rootOf(doc), [{ from: "Default/Song", to }]);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(PathRefused);
    expect([(thrown as PathRefused).reason, (thrown as PathRefused).detail]).toEqual(["stale", "Libraries/\u00c9glise"]);
  });

  it("refuses a library the list holds once but keeping no items as not as ProPresenter keeps it", () => {
    const doc = libraryDoc({ Default: [itemUrl("Default/Song")], Chants: [] });
    const root = rootOf(doc) as { rootLibrary: { ChildType: { libraryChildren: { libraries: { ChildType?: unknown }[] } } } };
    delete root.rootLibrary.ChildType.libraryChildren.libraries[1].ChildType;
    expect(refusal(() => libraryEdit(doc, root, [{ from: "Default/Song", to: "Chants/Song" }]))).toBe("documentShape");
  });

  it.each<[string, Record<string, Json[]>, LibraryItemChange, string | undefined, string]>([
    ["a library the list does not hold", { Default: [itemUrl("Default/Song")] }, { from: "Default/Song", to: "Chants/Song" }, undefined, "stale"],
    ["a library the list holds twice", { Default: [itemUrl("Default/Song")], Chants: [], chants: [] }, { from: "Default/Song", to: "Chants/Song" }, undefined, "stale"],
    ["an item the list does not hold", { Default: [itemUrl("Default/Other")], Chants: [] }, { from: "Default/Song", to: "Chants/Song" }, undefined, "stale"],
    ["an item listed in another library than its path's", { Default: [], Chants: [itemUrl("Default/Song")] }, { from: "Default/Song", to: "Chants/Song" }, undefined, "stale"],
    ["an item holding more than its url", { Default: [itemUrl("Default/Song")], Chants: [] }, { from: "Default/Song", to: "Chants/Song" }, "Default/Song", "documentShape"],
    ["an item whose url holds both kinds of number, which cannot be put in again as it is", { Default: [itemUrl("Default/Song", "mixed")], Chants: [] }, { from: "Default/Song", to: "Chants/Song" }, undefined, "newContainer"],
    ["a song not straight inside its library", { Default: [itemUrl("Default/Sub/Song")], Chants: [] }, { from: "Default/Sub/Song", to: "Chants/Sub/Song" }, undefined, "documentShape"],
  ])("refuses %s", (_what, libraries, change, extra, reason) => {
    const doc = libraryDoc(libraries, extra);
    expect(refusal(() => libraryEdit(doc, rootOf(doc), [change]))).toBe(reason);
  });

  it.each<[string, Record<string, Json[]>, LibraryItemChange, string]>([
    ["a move onto an item the other library holds with no row of its own", { Default: [itemUrl("Default/Song")], Other: [itemUrl("Other/Song")] }, { from: "Default/Song", to: "Other/Song" }, "Libraries/Other/Song.pro"],
    ["a move onto one cased otherwise", { Default: [itemUrl("Default/Song")], Other: [itemUrl("Other/SONG")] }, { from: "Default/Song", to: "Other/Song" }, "Libraries/Other/SONG.pro"],
    ["a rename onto another item of its library", { Default: [itemUrl("Default/Song"), itemUrl("Default/grace")] }, { from: "Default/Song", to: "Default/Grace" }, "Libraries/Default/grace.pro"],
  ])("refuses %s, naming it, so the song is never listed twice", (_what, libraries, change, taken) => {
    const doc = libraryDoc(libraries);
    let thrown: unknown;
    try {
      libraryEdit(doc, rootOf(doc), [change]);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(PathRefused);
    expect([(thrown as PathRefused).reason, (thrown as PathRefused).detail]).toEqual(["nameTaken", taken]);
  });

  it("refuses a library the list holds twice where only one keeps items, whichever is asked", () => {
    const doc = libraryDoc({ Default: [itemUrl("Default/Song")], Chants: [], chants: [] });
    const root = rootOf(doc) as { rootLibrary: { ChildType: { libraryChildren: { libraries: { ChildType?: unknown }[] } } } };
    delete root.rootLibrary.ChildType.libraryChildren.libraries[1].ChildType;
    for (const to of ["Chants/Song", "chants/Song"]) expect(refusal(() => libraryEdit(doc, root, [{ from: "Default/Song", to }]))).toBe("stale");
  });

  it("passes over a library holding no items list, and refuses to move an item whose url is a container, not a plain value", () => {
    const url = itemUrl("Default/Song");
    const root = { rootLibrary: { ChildType: { libraryChildren: { libraries: [{ url: { RelativeFilePath: { local: { path: "Libraries/Empty" } } } }, { url: { RelativeFilePath: { local: { path: "Libraries/Default" } } }, ChildType: { libraryItems: { items: [{ url }] } } }] } } } };
    expect(libraryEdit(new LoroDoc(), root, [{ from: "Default/Song", to: "Default/Grace" }]).values).toHaveLength(1);

    const doc = libraryDoc({ Default: [], Chants: [] });
    const items = containerAt(doc, ["rootLibrary", "ChildType", "libraryChildren", "libraries", 0, "ChildType", "libraryItems", "items"]) as LoroMovableList;
    items.pushContainer(new LoroMap()).setContainer("url", new LoroMap()).set("RelativeFilePath", url.RelativeFilePath);
    doc.commit();
    expect(refusal(() => libraryEdit(doc, rootOf(doc), [{ from: "Default/Song", to: "Chants/Song" }]))).toBe("documentShape");
  });

  it.each<[string, (root: LoroMap) => void, string[]]>([
    ["a path to no map", (root) => root.setContainer("list", new LoroMovableList()), ["list"]],
    ["a key holding no list", (root) => root.setContainer("map", new LoroMap()).set("items", "none"), ["map"]],
    ["a list whose items are no maps", (root) => root.setContainer("map", new LoroMap()).setContainer("items", new LoroMovableList()).push("Libraries/Default/Song.pro"), ["map"]],
  ])("takes nothing out of %s", (_what, make, path) => {
    const doc = new LoroDoc();
    make(doc.getMap("root"));
    doc.commit();
    const op = { op: "deleteHolding" as const, path, key: path[0] === "list" ? "0" : "items", holding: ["url", "RelativeFilePath", "local", "path"], value: "Libraries/Default/Song.pro" };
    expect(refusal(() => editDocument(doc, { boxes: [], values: [], ops: [op] }))).toBe("documentShape");
  });

  it("refuses two songs of one name moved into one library in the same edit, naming the first", () => {
    const doc = libraryDoc({ Default: [itemUrl("Default/Song")], Chants: [itemUrl("Chants/song")], Other: [] });
    let thrown: unknown;
    try {
      libraryEdit(doc, rootOf(doc), [
        { from: "Default/Song", to: "Other/Song" },
        { from: "Chants/song", to: "Other/song" },
      ]);
    } catch (e) {
      thrown = e;
    }
    expect(thrown).toBeInstanceOf(PathRefused);
    expect([(thrown as PathRefused).reason, (thrown as PathRefused).detail]).toEqual(["nameTaken", "Libraries/Other/Song.pro"]);
  });

  it("is told from a rename by its library, however cased", () => {
    expect([isMove({ from: "Default/Song", to: "Chants/Song" }), isMove({ from: "Default/Song", to: "default/Grace" })]).toEqual([true, false]);
  });

  it("is never written where the item has gone from its library since it was planned", () => {
    const doc = libraryDoc({ Default: [itemUrl("Default/Song")], Chants: [] });
    const edit = libraryEdit(doc, rootOf(doc), [{ from: "Default/Song", to: "Chants/Song" }]);
    const items = containerAt(doc, ["rootLibrary", "ChildType", "libraryChildren", "libraries", 0, "ChildType", "libraryItems", "items"]) as LoroMovableList;
    items.delete(0, 1);
    doc.commit();
    expect(refusal(() => editDocument(doc, { boxes: [], values: [], ops: edit.ops }))).toBe("documentShape");
  });

  it("fails its read-back where the list does not hold what was planned", () => {
    const doc = libraryDoc({ Default: [itemUrl("Default/Song")], Chants: [] });
    const edit = libraryEdit(doc, rootOf(doc), [{ from: "Default/Song", to: "Chants/Song" }]);
    // Not made at all: the list read back is the list as it was.
    expect(refusal(() => checkLibrary(doc, edit))).toBe("verifyFailed");
  });
});

describe("the libraries a library list holds", () => {
  it("are named as each library's own path spells them, an empty one included", () => {
    const doc = libraryDoc({ Default: [itemUrl("Default/Song")], "Été": [] });
    expect(librariesListed(rootOf(doc))).toEqual(["Default", "Été"]);
  });

  it.each([
    ["no list", {}],
    ["a library whose path is not straight under Libraries", { rootLibrary: { ChildType: { libraryChildren: { libraries: [{ url: { RelativeFilePath: { local: { path: "Libraries/A/B" } } } }] } } } }],
    ["a library with no path", { rootLibrary: { ChildType: { libraryChildren: { libraries: [{}] } } } }],
  ])("refuses %s", (_what, root) => {
    expect(refusal(() => librariesListed(root))).toBe("documentShape");
  });
});
