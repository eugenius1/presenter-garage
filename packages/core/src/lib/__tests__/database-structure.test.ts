import { describe, expect, it } from "vitest";
import { decodeGroupsDocument, decodeMacrosDocument, readGroups, readMacros } from "../configuration";
import { FixError } from "../fixes";
import { decodePresentation, encodePresentation } from "../presentation";
import { readStructure, type StructureConfiguration, type StructureRequest } from "../structure";
import { planStructure } from "../structure-plan";
import { presentationFromDatabase } from "../database";
import { checkDatabaseEdit, editedRoot, planDatabaseEdit, valueAt } from "../database-edit";
import { comparable, DOUBLE, keepsKind, kindsLike, kindUnknown, setsKeepKinds } from "../database-structure";
import { MACROS, syntheticGroupsFile, syntheticMacroSong, syntheticMacrosFile } from "./synthetic";
import { workspacePresentation } from "./database-fixtures";

/**
 * Structural changes said in a ProPresenter 22 document's own terms: values
 * set in maps it already has, a group reached through the tree of groups and
 * slides by its node's id. The Loro half is tested in `packages/node`.
 */

type Json = any;

const config: StructureConfiguration = {
  groups: readGroups(decodeGroupsDocument(syntheticGroupsFile())),
  macros: readMacros(decodeMacrosDocument(syntheticMacrosFile())),
};

/** The macro song as a database document, with what a test needs done to its message first. */
function document(edit?: (doc: Json) => void): Json {
  const doc = decodePresentation(syntheticMacroSong()) as Json;
  edit?.(doc);
  return workspacePresentation(encodePresentation(doc));
}

const plan = (root: Json, requests: StructureRequest[]) => planStructure(presentationFromDatabase(root).message, requests, config);
const refusal = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof FixError) return e.reason;
    throw e;
  }
  return undefined;
};

describe("a structural change in a database document", () => {
  it("renames a group by setting values on its node's map, and reads back as promised", () => {
    const root = document((doc) => (doc.cue_groups[1].group.color = { red: 0.5, green: 0.5, blue: 0.5, alpha: 1 }));
    const changes = plan(root, [{ kind: "renameGroup", groupIndex: 1, name: "Refrain" }]);
    const edit = planDatabaseEdit(root, changes);
    const node = root.cue_group_placements[1];
    const group = ["cue_group_placements", { node: node.id }, "Kind", "group"];
    // The colour one plain value, as ProPresenter keeps it: replaced whole.
    expect(edit.values).toEqual([
      { path: group, key: "name", value: "Refrain" },
      // Every channel a double, as ProPresenter keeps them: said, since a group with no colour holds nothing to take the kind from.
      { path: group, key: "color", value: { red: 1, green: config.groups![2].rgba!.green, blue: 0, alpha: 0.5 }, doubles: true },
    ]);
    expect(valueAt(root, group)).toBe(node.meta.Kind.group);

    const after = editedRoot(root, edit.boxes, edit.values);
    expect(() => checkDatabaseEdit(root, after, edit, [])).not.toThrow();
    expect(readStructure(presentationFromDatabase(after).message).groups[1].name).toBe("Refrain");
  });

  it("gives a group that stores no colour one, a value like any other", () => {
    const root = document();
    const changes = plan(root, [{ kind: "renameGroup", groupIndex: 1, name: "Refrain" }]);
    const edit = planDatabaseEdit(root, changes);
    expect(edit.values.map(({ key, value }) => [key, value])).toEqual([
      ["name", "Refrain"],
      ["color", config.groups![2].rgba],
    ]);
    const after = editedRoot(root, edit.boxes, edit.values);
    expect(() => checkDatabaseEdit(root, after, edit, [])).not.toThrow();
    expect(readStructure(presentationFromDatabase(after).message).groups[1].color).toEqual(config.groups![2].rgba);
    // A name no configured group has brings no colour, so needs none.
    expect(planDatabaseEdit(root, plan(root, [{ kind: "renameGroup", groupIndex: 1, name: "Pont" }])).values).toHaveLength(1);
  });

  it("refuses to replace a colour holding anything but the colour the plan read", () => {
    const grey = { red: 0.5, green: 0.5, blue: 0.5, alpha: 1 };
    const root = document((doc) => (doc.cue_groups[1].group.color = grey));
    const changes = plan(root, [{ kind: "renameGroup", groupIndex: 1, name: "Refrain" }]);
    const color = () => root.cue_group_placements[1].meta.Kind.group.color;
    // Something beside the four channels, which replacing it whole would lose.
    color().extra = 1;
    expect(refusal(() => planDatabaseEdit(root, changes))).toBe("documentShape");
    delete color().extra;
    // A channel that is not a number.
    color().red = "0.5";
    expect(refusal(() => planDatabaseEdit(root, changes))).toBe("documentShape");
    color().red = 0.5;
    expect(() => planDatabaseEdit(root, changes)).not.toThrow();
  });

  it("renames a name kept on the node itself too, and refuses one that disagrees with the group's", () => {
    const root = document();
    root.cue_group_placements[1].meta.name = "Chorus";
    const changes = plan(root, [{ kind: "renameGroup", groupIndex: 1, name: "Pont" }]);
    expect(planDatabaseEdit(root, changes).values.map((v) => v.key)).toEqual(["name", "name"]);
    root.cue_group_placements[1].meta.name = "Something else";
    expect(refusal(() => planDatabaseEdit(root, changes))).toBe("documentShape");
  });

  it("cuts a tie to a configured group by clearing it", () => {
    const root = document((doc) => {
      doc.cue_groups[1].group.application_group_identifier = { string: "c3fdfda2-0000-4000-8000-000000000002" };
      doc.cue_groups[1].group.application_group_name = "Couplet 4";
    });
    const changes = plan(root, [{ kind: "renameGroup", groupIndex: 1, name: "Pont" }]);
    const edit = planDatabaseEdit(root, changes);
    expect(edit.values.slice(1).map(({ key, value }) => [key, value])).toEqual([
      ["application_group_identifier", null],
      ["application_group_name", ""],
    ]);
    const after = editedRoot(root, edit.boxes, edit.values);
    expect(() => checkDatabaseEdit(root, after, edit, [])).not.toThrow();
    expect(readStructure(presentationFromDatabase(after).message).groups[1].link).toBeUndefined();
  });

  it("swaps a macro by setting its identification's values and the action's name", () => {
    const root = document();
    const changes = plan(root, [{ kind: "swapMacro", slideIndex: 2, from: "Louange", to: "Bienvenue" }]);
    const edit = planDatabaseEdit(root, changes);
    const change = changes[0] as { cueUuid: string; actionIndex: number };
    const action = ["cues", change.cueUuid, "actions", change.actionIndex];
    expect(edit.values).toEqual([
      { path: [...action, "ActionTypeData", "macro", "identification"], key: "parameter_uuid", value: MACROS.bienvenue.uuid },
      { path: [...action, "ActionTypeData", "macro", "identification"], key: "parameter_name", value: "Bienvenue" },
      { path: action, key: "name", value: "Bienvenue" },
    ]);
    const after = editedRoot(root, edit.boxes, edit.values);
    expect(() => checkDatabaseEdit(root, after, edit, [])).not.toThrow();
  });

  it("swaps a macro whose identification leaves its name out, which reads as the empty default", () => {
    const root = document();
    const [planned] = plan(root, [{ kind: "swapMacro", slideIndex: 2, from: "Louange", to: "Bienvenue" }]) as { cueUuid: string; actionIndex: number }[];
    const id = ["cues", planned.cueUuid, "actions", planned.actionIndex, "ActionTypeData", "macro", "identification"];
    delete valueAt(root, id).parameter_name;
    // Found by its action's name, as read_presentation lists it.
    const changes = plan(root, [{ kind: "swapMacro", slideIndex: 2, from: "Louange", to: "Bienvenue" }]);
    expect(changes[0].kind === "swapMacro" && changes[0].before.name).toBe("");
    const edit = planDatabaseEdit(root, changes);
    expect(edit.values.find((v) => v.key === "parameter_name")).toEqual({ path: id, key: "parameter_name", value: "Bienvenue" });
    expect(() => checkDatabaseEdit(root, editedRoot(root, edit.boxes, edit.values), edit, [])).not.toThrow();
    // Only the empty default stands in for a field left out: a name the plan did not read is still refused.
    valueAt(root, id).parameter_name = "Other";
    expect(refusal(() => planDatabaseEdit(root, changes))).toBe("stale");
  });

  it("swaps a macro the database way: upper-case uuids, the collection the slide records moved with it", () => {
    const root = document();
    const [planned] = plan(root, [{ kind: "swapMacro", slideIndex: 2, from: "Louange", to: "Bienvenue" }]) as { cueUuid: string; actionIndex: number }[];
    const id = ["cues", planned.cueUuid, "actions", planned.actionIndex, "ActionTypeData", "macro", "identification"];
    const identification = valueAt(root, id);
    identification.parameter_uuid = MACROS.louange.uuid.toUpperCase();
    identification.parent_collection = { parameter_uuid: "00000000-0000-4000-8000-000000006979".toUpperCase(), parameter_name: "Louange", parent_collection: null };
    const changes = plan(root, [{ kind: "swapMacro", slideIndex: 2, from: "Louange", to: "Bienvenue" }]);
    const edit = planDatabaseEdit(root, changes);
    expect(edit.values.map(({ key, value }) => [key, value])).toEqual([
      ["parameter_uuid", MACROS.bienvenue.uuid.toUpperCase()],
      ["parameter_name", "Bienvenue"],
      ["parameter_uuid", "00000000-0000-4000-8000-000000006978".toUpperCase()],
      ["parameter_name", "Default Collection"],
      ["name", "Bienvenue"],
    ]);
    expect(() => checkDatabaseEdit(root, editedRoot(root, edit.boxes, edit.values), edit, [])).not.toThrow();
  });

  it("re-ties a group tied to a configured group to the one of its new name", () => {
    const root = document((doc) => {
      doc.cue_groups[1].group.color = { red: 0.5, green: 0.5, blue: 0.5, alpha: 1 };
      doc.cue_groups[1].group.application_group_identifier = { string: "c3fdfda2-0000-4000-8000-000000000002" };
      doc.cue_groups[1].group.application_group_name = "Couplet 4";
    });
    const edit = planDatabaseEdit(root, plan(root, [{ kind: "renameGroup", groupIndex: 1, name: "Refrain" }]));
    expect(edit.values.filter((v) => v.key.startsWith("application")).map(({ key, value }) => [key, value])).toEqual([
      ["application_group_identifier", "143b5f28-0000-4000-8000-000000000003"],
      ["application_group_name", "Refrain"],
    ]);
    expect(() => checkDatabaseEdit(root, editedRoot(root, edit.boxes, edit.values), edit, [])).not.toThrow();
  });

  it("refuses a document that also changed anything else, the structure included", () => {
    const root = document();
    const changes = plan(root, [{ kind: "swapMacro", slideIndex: 2, from: "Louange", to: "Bienvenue" }]);
    const edit = planDatabaseEdit(root, changes);
    const elsewhere = editedRoot(root, edit.boxes, edit.values);
    elsewhere.cue_group_placements[0].meta.Kind.group.name = "Other";
    expect(refusal(() => checkDatabaseEdit(root, elsewhere, edit, []))).toBe("verifyFailed");
    // And a structure promised otherwise than the document reads.
    const promised = { ...edit, structure: { ...edit.structure, arrangements: [{ name: "x", groups: [] }] } };
    expect(refusal(() => checkDatabaseEdit(root, editedRoot(root, edit.boxes, edit.values), promised, []))).toBe("verifyFailed");
  });

  it("refuses a change the document no longer holds", () => {
    const root = document();
    const changes = plan(root, [{ kind: "renameGroup", groupIndex: 1, name: "Pont" }]);
    root.cue_group_placements[1].meta.Kind.group.name = "Moved on";
    expect(refusal(() => planDatabaseEdit(root, changes))).toBe("stale");
  });
});

describe("comparing a tree Loro reordered", () => {
  const node = (id: string, fractional_index: string, children: unknown[] = []) => ({ id, parent: null, index: 0, fractional_index, meta: {}, children });
  const ops = [{ op: "deleteNode" as const, node: "3@1" }];

  it("takes siblings that share a fractional index, as Loro lets them, and refuses an index that goes back", () => {
    const before = { cue_group_placements: [node("1@1", "80"), node("2@1", "80"), node("3@1", "81")] };
    const tied = { cue_group_placements: [node("1@1", "80"), node("2@1", "80")] };
    expect(comparable(before, tied, ops).cue_group_placements.map((n: { fractional_index: unknown }) => n.fractional_index)).toEqual([null, null]);
    const backwards = { cue_group_placements: [node("1@1", "81"), node("2@1", "80")] };
    expect(refusal(() => comparable(before, backwards, ops))).toBe("verifyFailed");
  });
});

describe("the kinds of a value set over one a document holds", () => {
  const d = (n: number) => ({ [DOUBLE]: n });

  it("keeps a value's kind: a number the same kind of number, and every other kind as it is", () => {
    expect(keepsKind(d(1), d(2))).toBe(true);
    expect(keepsKind(0.5, 2)).toBe(false);
    expect(keepsKind(3, 4)).toBe(true);
    expect(keepsKind("Verse", "Chorus")).toBe(true);
    expect(keepsKind("Verse", null)).toBe(false);
    expect(keepsKind(true, "yes")).toBe(false);
    expect(keepsKind([1], [2])).toBe(true);
    expect(keepsKind(new Uint8Array([1]), "bytes")).toBe(false);
    expect(keepsKind(new Uint8Array([1]), new Uint8Array([2]))).toBe(true);
    // Anything where nothing was; an object every key it held, each kept so.
    expect(keepsKind(undefined, 3)).toBe(true);
    expect(keepsKind({ red: d(1), green: 0.5 }, { red: d(0), green: 0.25, alpha: d(1) })).toBe(true);
    expect(keepsKind({ red: d(1), green: 0.5 }, { red: 0, green: 0.25 })).toBe(false);
    expect(keepsKind({ red: d(1), green: 0.5 }, { red: d(0) })).toBe(false);
    expect(keepsKind({ red: d(1) }, "red")).toBe(false);
  });

  it("tells a whole number written where nothing is there to take its kind from", () => {
    expect(kindUnknown(null, 1)).toBe(true);
    expect(kindUnknown(undefined, d(1))).toBe(true);
    expect(kindUnknown(null, d(0.5))).toBe(false);
    expect(kindUnknown(null, [0.5, 2])).toBe(true);
    expect(kindUnknown(null, { red: 0.5, green: [1] })).toBe(true);
    expect(kindUnknown(null, "Chorus")).toBe(false);
    // Each key as the value it replaces holds it: a key it lacks is nothing.
    expect(kindUnknown({ red: d(1) }, { red: 0 })).toBe(false);
    expect(kindUnknown({ red: d(1) }, { red: 0, green: 1 })).toBe(true);
    // Over a value of another kind, it is `keepsKind()` that refuses it.
    expect(kindUnknown("red", { red: 1 })).toBe(false);
  });

  it("marks a number a double where the value it replaces holds one, whole or not", () => {
    expect(kindsLike(d(1), 0)).toEqual(d(0));
    expect(kindsLike(0.5, 1)).toEqual(d(1));
    expect(kindsLike(3, 4)).toBe(4);
    expect(kindsLike({ red: d(1), green: 0.5, blue: 2 }, { red: 0, green: 1, blue: 3 })).toEqual({ red: d(0), green: d(1), blue: 3 });
    // Nothing else is changed: a string, an object over another kind, an object already marked.
    expect(kindsLike("Verse", "Chorus")).toBe("Chorus");
    expect(kindsLike(null, { red: 1 })).toEqual({ red: 1 });
    expect(kindsLike({ red: 1 }, d(1))).toEqual(d(1));
  });

  it("keeps every key the value it replaces held, the default of its kind where the new one leaves it out", () => {
    expect(kindsLike({ red: d(1), green: 2, on: true, name: "Verse", extra: null }, { red: 1 })).toEqual({ red: d(1), green: 0, on: false, name: null, extra: null });
  });

  it("reads a value set in a copy against its original through lists as through maps", () => {
    const value = (v: unknown) => ({ type: "Value" as const, value: v });
    const listed = (v: unknown) => ({ type: "Map" as const, value: { items: { type: "List" as const, value: [{ type: "Map" as const, value: { n: value(v) } }] } } });
    const sets = [{ path: ["items", 0], key: "n" }];
    expect(setsKeepKinds(listed(d(1)), listed(d(2)), sets)).toBe(true);
    expect(setsKeepKinds(listed(d(1)), listed(2), sets)).toBe(false);
    // A step through a value, not a container: nothing there in the original, so nothing to keep.
    expect(setsKeepKinds(value(1), value(2), sets)).toBe(true);
  });
});
