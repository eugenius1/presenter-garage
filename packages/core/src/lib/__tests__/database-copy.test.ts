import { describe, expect, it } from "vitest";
import { decodeGroupsDocument, decodeMacrosDocument, readGroups, readMacros } from "../configuration";
import { FixError, planLineEdits } from "../fixes";
import { readStructure, type StructureChange, type StructureConfiguration, type StructureRequest } from "../structure";
import { planStructure } from "../structure-plan";
import { readPresentation } from "../presentation";
import { presentationFromDatabase } from "../database";
import { copySlideOps } from "../database-copy";
import { kindOf } from "../edit";
import { checkDatabaseEdit, editedRoot, planDatabaseEdit } from "../database-edit";
import { capsByLine, syntheticBridgeSong, syntheticGroupsFile, syntheticMacrosFile, withAttributes } from "./synthetic";
import { workspacePresentation } from "./database-fixtures";

/**
 * A slide copied and a macro added, said in a ProPresenter 22 document's
 * own terms: copies of maps it holds, put where nothing is. The Loro half,
 * and the kinds of the numbers a copy holds, are tested in `packages/node`.
 */

type Json = any;

const config: StructureConfiguration = {
  groups: readGroups(decodeGroupsDocument(syntheticGroupsFile())),
  macros: readMacros(decodeMacrosDocument(syntheticMacrosFile())),
};

const refusal = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof FixError) return e.reason;
    throw e;
  }
  return undefined;
};

const bridge = (): Json => workspacePresentation(syntheticBridgeSong());
const message = (root: Json) => presentationFromDatabase(root).message;

function planned<R extends StructureRequest>(root: Json, request: R): Extract<StructureChange, { kind: R["kind"] }> {
  return planStructure(message(root), [request], config)[0] as Extract<StructureChange, { kind: R["kind"] }>;
}

/** What Loro would write, said as the JSON: the copy's node with an id of Loro's, and every touched parent's children indexed in order. */
function asLoroWrites(after: Json): Json {
  const out = structuredClone(after);
  for (const group of out.cue_group_placements) {
    if (!(group.children as Json[]).some((node) => String(node.id).startsWith("new:"))) continue;
    for (const [i, node] of (group.children as Json[]).entries()) {
      if (String(node.id).startsWith("new:")) node.id = `${900 + i}@7`;
      node.fractional_index = `8${String(i).padStart(3, "0")}`;
    }
  }
  return out;
}

describe("a slide copied in a database document", () => {
  it("copies the cue under its new uuid and its node beside the original, and reads back as planned", () => {
    const root = bridge();
    const change = planned(root, { kind: "duplicateSlide", slideIndex: 3 });
    const edit = planDatabaseEdit(root, [change]);
    expect(edit.ops.map((op) => op.op)).toEqual(["copyMap", "copyNode"]);
    const newUuid = change.uuids[0][1];
    expect(edit.ops[0]).toMatchObject({ from: ["cues", change.cueUuid], to: ["cues"], key: newUuid });

    const after = asLoroWrites(editedRoot(root, edit.boxes, edit.values, edit.ops));
    expect(() => checkDatabaseEdit(root, after, edit, [])).not.toThrow();
    const slides = readStructure(message(after)).slides.map((s) => s.cueUuid);
    expect(slides.slice(3, 5)).toEqual([change.cueUuid, newUuid]);
    // Every uuid the cue owns renamed, its macro's left as it is.
    const copy = JSON.stringify(after.cues[newUuid]);
    for (const [old, now] of change.uuids) {
      expect(copy).not.toContain(old);
      expect(copy).toContain(now);
    }

    // A copy that is not where the plan put it, or another node changed besides, is not what was promised.
    const wrong = asLoroWrites(editedRoot(root, edit.boxes, edit.values, edit.ops));
    wrong.cue_group_placements[1].children.reverse();
    expect(refusal(() => checkDatabaseEdit(root, wrong, edit, []))).toBe("verifyFailed");
  });

  it("refuses a copy whose cue holds a uuid the conversion does not read, which could be its own or another's", () => {
    const root = bridge();
    const change = planned(root, { kind: "duplicateSlide", slideIndex: 3 });
    root.cues[change.cueUuid].mystery = "0F0F0F0F-0000-4000-8000-000000000001";
    expect(refusal(() => copySlideOps(root, message(root), change))).toBe("lossy");
    // A media file in ProPresenter 22's media store is named so, and is referred to by the copy as by its original.
    const media = bridge();
    media.cues[change.cueUuid].asset_id = "0F0F0F0F-0000-4000-8000-000000000001";
    expect(copySlideOps(media, message(media), change)).toHaveLength(2);
  });

  it("refuses a copy holding its own uuid where the message has no uuid field, which a .pro file's copy would not rename", () => {
    const root = bridge();
    const change = planned(root, { kind: "duplicateSlide", slideIndex: 3 });
    // A name that reads as the cue's own uuid: display text, which renaming every matching string would change.
    root.cues[change.cueUuid].name = change.cueUuid;
    expect(refusal(() => copySlideOps(root, message(root), change))).toBe("newContainer");
    // The same uuid in the node beside its `uuid`.
    const beside = bridge();
    beside.cue_group_placements[1].children.find((n: Json) => n.meta.uuid === change.cueUuid).meta.note = change.cueUuid;
    expect(refusal(() => copySlideOps(beside, message(beside), change))).toBe("newContainer");
  });

  it("refuses a copy whose uuids are not the ones the cue gives its own, or whose new key is taken", () => {
    const root = bridge();
    const change = planned(root, { kind: "duplicateSlide", slideIndex: 3 });
    expect(refusal(() => copySlideOps(root, message(root), { ...change, uuids: change.uuids.slice(0, -1) }))).toBe("stale");
    const taken = bridge();
    taken.cues[change.uuids[0][1].toUpperCase()] = {};
    expect(refusal(() => copySlideOps(taken, message(bridge()), change))).toBe("documentShape");
  });
});

/** What adding a macro writes into the document, through its kind. */
const macroOps = (root: Json, message: unknown, change: StructureChange) =>
  kindOf(change).toLoro(change as never, { root, message: message as never, boxWords: () => { throw new Error("no box read"); } }).ops;

describe("a macro added in a database document", () => {
  it("copies a macro action after the slide's last, naming the new macro, and reads back as planned", () => {
    const root = bridge();
    const change = planned(root, { kind: "addMacro", slideIndex: 6, macro: "Bienvenue" });
    const edit = planDatabaseEdit(root, [change]);
    expect(edit.ops).toHaveLength(1);
    const after = editedRoot(root, edit.boxes, edit.values, edit.ops);
    expect(() => checkDatabaseEdit(root, after, edit, [])).not.toThrow();
    const action = after.cues[change.cueUuid].actions[change.actionIndex];
    expect(action.name).toBe("Bienvenue");
    expect(action.ActionTypeData.macro.identification.parameter_name).toBe("Bienvenue");
    expect(action.uuid).toBe(change.uuids[0][1]);
  });

  it("refuses when the slide's actions are not the ones planned, or the action copied does not trigger a macro", () => {
    const root = bridge();
    const change = planned(root, { kind: "addMacro", slideIndex: 6, macro: "Bienvenue" });
    const more = bridge();
    more.cues[change.cueUuid].actions.push({});
    expect(refusal(() => macroOps(more, message(root), change))).toBe("stale");
    const noMacro = bridge();
    const template = noMacro.cues[change.template.cueUuid].actions[change.template.actionIndex];
    template.ActionTypeData = { __tag: "slide", slide: {} };
    expect(refusal(() => macroOps(noMacro, message(root), change))).toBe("documentShape");
    // A value to set that is a map in the action copied: set over, it would replace a container.
    const named = bridge();
    named.cues[change.template.cueUuid].actions[change.template.actionIndex].name = { text: "x" };
    expect(refusal(() => macroOps(named, message(root), change))).toBe("documentShape");
  });
});

describe("a new slide in a database document", () => {
  it("copies its template's cue and node, its box given the new words' RTF and every range, and reads back as planned", () => {
    // All Caps over each line of the template's box, which the new words take too.
    const root = workspacePresentation(withAttributes(syntheticBridgeSong(), { 0: capsByLine(["A tidy line", "And another"]) }));
    const change = planned(root, { kind: "addSlide", like: 0, lines: ["Fresh words", "Second", "Third"] });
    const edit = planDatabaseEdit(root, [change]);
    const [copy] = edit.ops;
    expect(copy).toMatchObject({ op: "copyMap", key: change.uuids[0][1] });
    expect((copy as { sets: { key: string }[] }).sets.map((s) => s.key)).toEqual(["rtf_data", "range", "range"]);
    const after = asLoroWrites(editedRoot(root, edit.boxes, edit.values, edit.ops));
    expect(() => checkDatabaseEdit(root, after, edit, [])).not.toThrow();
    const read = readPresentation(message(after));
    expect(read.textBoxes.filter((b) => b.slideIndex === 1).flatMap((b) => b.lines.map((l) => l.text))).toEqual(["Fresh words", "Second", "Third"]);
    expect(read.textBoxes.filter((b) => b.slideIndex === 0).flatMap((b) => b.lines.map((l) => l.text))).toEqual(["A tidy line", "And another"]);
    // Words found in another cue than the one copied are refused.
    const words = { edit: { ...(edit.boxes[0] ?? { boxIndex: 0, rtf: new Uint8Array(), ranges: [], cutBack: [] }), path: ["cues", "elsewhere"] }, ranges: [] };
    expect(refusal(() => copySlideOps(root, message(root), change, words as never))).toBe("documentShape");
    // The words the plan promised and nothing else: the template's own words in the new slide are not.
    const wrong = structuredClone(after);
    wrong.cues[change.uuids[0][1]] = structuredClone(after.cues[change.template.cueUuid]);
    expect(refusal(() => checkDatabaseEdit(root, wrong, edit, []))).toBe("verifyFailed");
  });

  it("checks each box's ranges against its own text, a new slide before its edited template too", () => {
    const root = workspacePresentation(withAttributes(syntheticBridgeSong(), { 0: capsByLine(["A tidy line", "And another"]) }));
    const change = planned(root, { kind: "addSlide", like: 0, lines: ["Bridged"], beforeSlide: 0 });
    const fixes = planLineEdits(readPresentation(message(root)), [{ boxIndex: 0, lineIndex: 0, text: "A tidier line" }]);
    const edit = planDatabaseEdit(root, [...fixes, ...[change]]);
    const after = asLoroWrites(editedRoot(root, edit.boxes, edit.values, edit.ops));
    // The template's ranges run past the new slide's seven characters: read against them, a right edit would be refused.
    expect(() => checkDatabaseEdit(root, after, edit, fixes)).not.toThrow();
    const read = readPresentation(message(after));
    expect(read.textBoxes.filter((b) => b.slideIndex === 0).flatMap((b) => b.lines.map((l) => l.text))).toEqual(["Bridged"]);
    expect(read.textBoxes.filter((b) => b.slideIndex === 1).flatMap((b) => b.lines.map((l) => l.text))).toEqual(["A tidier line", "And another"]);
    // A plan whose new slide's range runs past its words is refused, even when the document holds just what it says.
    const [copy] = edit.ops as Extract<(typeof edit.ops)[number], { op: "copyMap" }>[];
    const past = { ...edit, ops: [{ ...copy, sets: copy.sets.map((set) => (set.key === "range" ? { ...set, value: { start: 0, end: 99 } } : set)) }, ...edit.ops.slice(1)] };
    expect(refusal(() => checkDatabaseEdit(root, asLoroWrites(editedRoot(root, past.boxes, past.values, past.ops)), past, fixes))).toBe("verifyFailed");
  });
});
