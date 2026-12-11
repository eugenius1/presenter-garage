import { describe, expect, it } from "vitest";
import { decodeGroupsDocument, decodeMacrosDocument, readGroups, readMacros } from "../configuration";
import { FixError, planLineEdits } from "../fixes";
import { readPresentation } from "../presentation";
import { type StructureChange, type StructureConfiguration, type StructureRequest } from "../structure";
import { planStructure } from "../structure-plan";
import { presentationFromDatabase } from "../database";
import { planDatabaseEdit } from "../database-edit";
import { kindOf } from "../edit";
import { syntheticBridgeSong, syntheticGroupsFile, syntheticMacrosFile, syntheticTextPresentation } from "./synthetic";
import { workspacePresentation } from "./database-fixtures";

/**
 * A ProPresenter 22 document not shaped where or as a change was planned
 * against it: each refused as `documentShape`, rather than said to use
 * something the schema does not cover. Every change is planned on the
 * document as it was, then said against one changed since in a way its
 * conversion may not show.
 */

type Json = any;

const config: StructureConfiguration = {
  groups: readGroups(decodeGroupsDocument(syntheticGroupsFile())),
  macros: readMacros(decodeMacrosDocument(syntheticMacrosFile())),
};

/** What a structural change's kind writes into the document, none of these kinds reading a box. */
const loro = (root: Json, change: StructureChange) =>
  kindOf(change).toLoro(change as never, { root, message: {} as never, boxWords: () => { throw new Error("no box read"); } });
const structureOps = (root: Json, change: StructureChange) => loro(root, change).ops;
const valueEdits = (root: Json, change: StructureChange) => loro(root, change).values;

const refusal = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof FixError) return e.reason;
    throw e;
  }
  return undefined;
};

/** Couplet 1 holds slides 0-1, Chorus 2-6, Bridge 7; "Default" sings Couplet, Chorus, Bridge, Chorus, Bridge. */
const bridge = (): Json => workspacePresentation(syntheticBridgeSong());

/** The change a request plans, of its own kind. */
function planned<R extends StructureRequest>(root: Json, request: R): Extract<StructureChange, { kind: R["kind"] }> {
  const found = planStructure(presentationFromDatabase(root).message, [request], config).find((c) => c.kind === request.kind);
  return found as Extract<StructureChange, { kind: R["kind"] }>;
}

/** The node of the group at `index` among the tree's groups. */
const group = (root: Json, index: number) => root.cue_group_placements.filter((n: Json) => n.meta?.Kind?.__tag === "group")[index];

describe("a document not shaped as a structural change was planned", () => {
  it("refuses a slide moved whose node, or group's node, is not found", () => {
    const move = planned(bridge(), { kind: "moveSlide", slideIndex: 0, beforeSlide: 3 });
    expect(structureOps(bridge(), move)).toHaveLength(1);
    const noCue = bridge();
    group(noCue, 0).children[0].meta.uuid = "00000000-0000-4000-8000-00000000dead";
    expect(refusal(() => structureOps(noCue, move))).toBe("documentShape");
    const noGroup = bridge();
    group(noGroup, 1).meta.uuid = "00000000-0000-4000-8000-00000000dead";
    expect(refusal(() => structureOps(noGroup, move))).toBe("documentShape");
    // A place after a slide is a copy's, never a move's.
    expect(refusal(() => structureOps(bridge(), { ...move, to: { ...move.to, afterCue: move.cueUuid } }))).toBe("documentShape");
  });

  it("refuses a slide removed whose cue is not in `cues`", () => {
    const root = bridge();
    const remove = planned(root, { kind: "removeSlide", slideIndex: 5 });
    delete root.cues[remove.cueUuid];
    expect(refusal(() => structureOps(root, remove))).toBe("documentShape");
  });

  it("refuses a group dropped that still holds slides, or whose arrangements do not hold it as planned", () => {
    const root = bridge();
    const [, drop] = planStructure(
      presentationFromDatabase(root).message,
      [
        { kind: "moveSlide", slideIndex: 7, toGroup: 1 },
        { kind: "dropGroup", groupIndex: 2 },
      ],
      config
    ) as [unknown, Extract<StructureChange, { kind: "dropGroup" }>];
    expect(drop.arrangements.length).toBeGreaterThan(0);
    expect(() => structureOps(root, drop)).not.toThrow();
    // Its slide still in it, with no change planned to take it out.
    expect(refusal(() => structureOps(root, { ...drop, leftBy: [] }))).toBe("documentShape");
    const [{ index }] = drop.arrangements;
    // Two lists to read it by, where the conversion reads one.
    const both = bridge();
    const arrangement = both.arrangements[index];
    const list = arrangement.group_identifiers_v2 ? "group_identifiers_v2" : "group_identifiers";
    arrangement[list === "group_identifiers" ? "group_identifiers_v2" : "group_identifiers"] = [...arrangement[list]];
    expect(refusal(() => structureOps(both, drop))).toBe("documentShape");
    // Named once more than the plan read.
    const again = bridge();
    again.arrangements[index][list].push(drop.groupUuid);
    expect(refusal(() => structureOps(again, drop))).toBe("documentShape");
  });
});

describe("a document not shaped as a value change was planned", () => {
  it("refuses a rename whose group's node is another's, or has no uuid", () => {
    const rename = planned(bridge(), { kind: "renameGroup", groupIndex: 1, name: "Pont" });
    const root = bridge();
    group(root, 1).meta.uuid = "";
    expect(refusal(() => valueEdits(root, rename))).toBe("documentShape");
    // The group's own map missing from its node: nothing to set a name in.
    const noMap = bridge();
    group(noMap, 1).meta.Kind.group = null;
    expect(refusal(() => valueEdits(noMap, rename))).toBe("documentShape");
  });

  it("gives a colour to a group whose map leaves its colour out, as well as one that holds none", () => {
    const rename = planned(bridge(), { kind: "renameGroup", groupIndex: 1, name: "Refrain" });
    expect(rename.before.color).toBeUndefined();
    const root = bridge();
    delete group(root, 1).meta.Kind.group.color;
    expect(valueEdits(root, rename).find((v) => v.key === "color")?.value).toEqual(config.groups![2].rgba);
    // One that holds a colour the plan did not read is not replaced.
    group(root, 1).meta.Kind.group.color = { red: 1, green: 1, blue: 1, alpha: 1 };
    expect(refusal(() => valueEdits(root, rename))).toBe("documentShape");
  });

  it("refuses a macro swapped whose action holds no macro", () => {
    const swap = planned(bridge(), { kind: "swapMacro", slideIndex: 2, from: "Louange", to: "Bienvenue" });
    const root = bridge();
    const action = root.cues[swap.cueUuid].actions[swap.actionIndex];
    for (const key of Object.keys(action)) if (action[key]?.__tag === "macro") delete action[key];
    expect(refusal(() => valueEdits(root, swap))).toBe("documentShape");
  });
});

describe("a document not shaped as a text edit was planned", () => {
  it("refuses a box found, by its cue's uuid, in a cue that holds other text", () => {
    const root = workspacePresentation(syntheticTextPresentation());
    const doc = readPresentation(presentationFromDatabase(root).message);
    const box = doc.textBoxes.find((b) => b.lines.length > 0)!;
    const other = doc.textBoxes.find((b) => b.boxIndex !== box.boxIndex && b.slideIndex !== box.slideIndex && b.rtf !== box.rtf)!;
    // Each box's cue, by where an edit to it is said.
    const [mine, theirs] = [box, other].map((b) => planDatabaseEdit(root, planLineEdits(doc, [{ boxIndex: b.boxIndex, lineIndex: 0, text: "x" }])).boxes[0].path[1] as string);
    expect(mine).not.toBe(theirs);
    // Two cues that each keep the other's key as their uuid: the conversion
    // reads each slide's text by uuid, the edit is said at the cue by key.
    root.cues[mine].uuid = theirs;
    root.cues[theirs].uuid = mine;
    const read = readPresentation(presentationFromDatabase(root).message);
    const fixes = planLineEdits(read, [{ boxIndex: box.boxIndex, lineIndex: 0, text: "Something else" }]);
    expect(refusal(() => planDatabaseEdit(root, fixes))).toBe("documentShape");
  });
});
