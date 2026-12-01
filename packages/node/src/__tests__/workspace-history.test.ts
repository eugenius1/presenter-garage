import { describe, expect, it } from "vitest";
import { LoroDoc, LoroList, LoroMap } from "loro-crdt/base64";
import { historyOf, isEdit } from "../workspace-history";

/**
 * Which changes in a document's history are a person's edits: not the
 * upgrade's import or its named migrations, and not what ProPresenter saves
 * just from opening a song, the arrangement it opened on
 * (docs/propresenter-22-writing.md). Built with Loro as ProPresenter keeps a
 * presentation: one map, `root`, each message a container of its own.
 */

const T = (iso: string) => Date.parse(iso) / 1000;

/** A presentation's history: the import, a migration, then `steps`, each committed by its own peer at its own time. */
function history(steps: ((root: LoroMap, doc: LoroDoc) => void)[]) {
  const doc = new LoroDoc();
  doc.setPeerId(1);
  const root = doc.getMap("root");
  root.set("name", "Gloire");
  root.setContainer("selected_arrangement", new LoroMap()).set("string", "A");
  const cues = root.setContainer("cues", new LoroList());
  cues.insertContainer(0, new LoroMap()).set("name", "Couplet");
  doc.commit();
  doc.setPeerId(77);
  root.set("value_array_migration_version", "2");
  doc.commit({ timestamp: T("2026-11-07T16:50:47Z"), message: "ProCore media identity migration" });
  steps.forEach((step, i) => {
    doc.setPeerId(100 + i);
    step(root, doc);
    doc.commit({ timestamp: T(`2026-11-${10 + i}T12:00:00Z`) });
  });
  const snapshot = doc.export({ mode: "snapshot" });
  doc.free();
  return historyOf(snapshot, "Gloire.pro");
}

/** Opening the song on an arrangement, as ProPresenter records it: the field replaced whole. */
const open = (arrangement: string) => (root: LoroMap) => root.setContainer("selected_arrangement", new LoroMap()).set("string", arrangement);

describe("a document's history", () => {
  it("leaves out the import and the upgrade's named migrations", () => {
    const changes = history([]);
    // With no change that could be an edit, nothing traces what any touched.
    expect(changes.map((c) => [c.message ?? null, c.fields, isEdit(c)])).toEqual([
      [null, [], false],
      ["ProCore media identity migration", [], false],
    ]);
    expect(history([(root) => root.set("notes", "x")]).slice(0, 2).map((c) => c.fields)).toEqual([
      ["cues", "name", "selected_arrangement"],
      ["value_array_migration_version"],
    ]);
  });

  it("does not count opening a song as an edit, however often it is opened", () => {
    // The second open changes the arrangement in place; the third replaces it, leaving the first two's container behind.
    const inPlace = (root: LoroMap) => (root.get("selected_arrangement") as LoroMap).set("string", "A");
    const changes = history([open("B"), inPlace, open("C")]).slice(2);
    expect(changes.map((c) => [c.fields, isEdit(c)])).toEqual([
      [["selected_arrangement"], false],
      [["selected_arrangement"], false],
      [["selected_arrangement"], false],
    ]);
  });

  it("counts a change to anything else, however deep, as an edit, opened at the same time or not", () => {
    let n = 0;
    // A value that differs each time: setting one a field already holds records nothing.
    const notes = (root: LoroMap) => root.set("notes", `edited ${++n}`);
    const cue = (root: LoroMap) => ((root.get("cues") as LoroList).get(0) as LoroMap).set("name", "Refrain");
    const both = (root: LoroMap) => {
      open("D")(root);
      notes(root);
    };
    const changes = history([notes, cue, both]).slice(2);
    expect(changes.map((c) => [c.fields, isEdit(c)])).toEqual([
      [["notes"], true],
      [["cues"], true],
      [["notes", "selected_arrangement"], true],
    ]);
  });

  it("counts a change it cannot trace to a field as an edit, rather than lose one", () => {
    const elsewhere = (_root: LoroMap, doc: LoroDoc) => doc.getMap("other").set("x", "y");
    expect(history([elsewhere]).slice(2).map((c) => [c.fields, isEdit(c)])).toEqual([[["?"], true]]);
  });

  it("says which file it could not read when the document is not one", () => {
    expect(() => historyOf(new Uint8Array([1, 2, 3]), "Gloire.pro")).toThrow("Could not read Gloire.pro");
  });
});
