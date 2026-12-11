import { afterEach, describe, expect, it, vi } from "vitest";
import { decodeGroupsDocument, decodeMacrosDocument, readGroups, readMacros } from "../configuration";
import { applyFixes, FixError, planLineEdits } from "../fixes";
import { decodePresentation, readPresentation, textBoxAddresses } from "../presentation";
import type { MacroAdd, SlideDuplicate, StructureConfiguration, StructureRequest } from "../structure";
import { planStructure } from "../structure-plan";
import { footprintContext, keyed, outside, sameOutside } from "../footprint";
import { syntheticBridgeSong, syntheticGroupsFile, syntheticMacrosFile } from "./synthetic";

/**
 * Guard 4's whole-message read-back on a `.pro` file (ADR 0003): whatever
 * the edits did, the message written must be the message read everywhere
 * outside their footprints, and a copy must hold what its original does.
 *
 * Each tamper below changes the message after the edits are made and
 * before it is encoded, as a bug in a kind's `toMessage()` would, and
 * somewhere none of the views (lines, ranges, structure) reads, so only
 * the read-back can see it.
 */

const tamper = vi.hoisted(() => ({ next: undefined as ((doc: any) => void) | undefined }));

vi.mock("../presentation", async (original) => {
  const actual = await original<typeof import("../presentation")>();
  return {
    ...actual,
    encodePresentation: (doc: Parameters<typeof actual.encodePresentation>[0]) => {
      const once = tamper.next;
      tamper.next = undefined;
      once?.(doc);
      return actual.encodePresentation(doc);
    },
  };
});

afterEach(() => {
  tamper.next = undefined;
});

const config: StructureConfiguration = {
  groups: readGroups(decodeGroupsDocument(syntheticGroupsFile())),
  macros: readMacros(decodeMacrosDocument(syntheticMacrosFile())),
};

const bytes = syntheticBridgeSong();
const plan = (requests: StructureRequest[]) => planStructure(decodePresentation(bytes), requests, config);
const lineEdit = () => planLineEdits(readPresentation(decodePresentation(bytes)), [{ boxIndex: 0, lineIndex: 0, text: "A changed line" }]);

const refusal = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof FixError) return e.reason;
    throw e;
  }
  return undefined;
};

/** `applyFixes`, with `change` done to the message just before it is encoded. */
const tampered = (edits: Parameters<typeof applyFixes>[1], change: (doc: any) => void) => {
  tamper.next = change;
  return refusal(() => applyFixes(bytes, edits));
};

const cueOf = (doc: any, uuid: string) => doc.cues.find((cue: any) => cue.uuid.string.toLowerCase() === uuid.toLowerCase());

describe("the whole message read back from a .pro file", () => {
  it("writes an edit that changes nothing outside its footprint", () => {
    expect(refusal(() => applyFixes(bytes, lineEdit()))).toBeUndefined();
    expect(refusal(() => applyFixes(bytes, plan([{ kind: "duplicateSlide", slideIndex: 3 }])))).toBeUndefined();
    expect(refusal(() => applyFixes(bytes, plan([{ kind: "addMacro", slideIndex: 6, macro: "Bienvenue" }])))).toBeUndefined();
    expect(refusal(() => applyFixes(bytes, plan([{ kind: "removeSlide", slideIndex: 4 }])))).toBeUndefined();
  });

  it("refuses a field of another slide changed beside a line edit", () => {
    expect(tampered(lineEdit(), (doc) => (doc.cues.at(-1).completion_time = 7))).toBe("verifyFailed");
  });

  it("refuses the edited box's own element changed outside its text", () => {
    const [box] = textBoxAddresses(decodePresentation(bytes));
    const element = (doc: any) => doc.cues[box.cueIndex].actions[box.actionIndex].slide.presentation.base_slide.elements[box.elementIndex].element;
    expect(tampered(lineEdit(), (doc) => (element(doc).opacity = 0.25))).toBe("verifyFailed");
  });

  it("refuses the order of the cues changed, which no view of the slides reads", () => {
    expect(tampered(lineEdit(), (doc) => doc.cues.push(doc.cues.shift()))).toBe("verifyFailed");
  });

  it("refuses another slide changed beside a slide removed", () => {
    expect(tampered(plan([{ kind: "removeSlide", slideIndex: 4 }]), (doc) => (doc.cues[0].completion_time = 3))).toBe("verifyFailed");
  });

  it("refuses a copied slide that does not hold what its original does", () => {
    const changes = plan([{ kind: "duplicateSlide", slideIndex: 3 }]);
    const copy = (changes[0] as SlideDuplicate).uuids[0][1];
    expect(tampered(changes, (doc) => (cueOf(doc, copy).completion_time = 9))).toBe("verifyFailed");
  });

  it("refuses a macro added that is not its template, renamed", () => {
    const changes = plan([{ kind: "addMacro", slideIndex: 6, macro: "Bienvenue" }]);
    const { cueUuid, actionIndex } = changes[0] as MacroAdd;
    expect(tampered(changes, (doc) => (cueOf(doc, cueUuid).actions[actionIndex].delay_time = 2))).toBe("verifyFailed");
  });
});

describe("a message outside footprints", () => {
  const raw = decodePresentation(bytes) as any;
  const tree = keyed(raw);
  const [first, second] = raw.cues.map((cue: any) => cue.uuid.string.toLowerCase());

  it("keys cues and groups by uuid in lower case, keeping their order", () => {
    expect(tree.cues["#order"]).toEqual(raw.cues.map((cue: any) => cue.uuid.string.toLowerCase()));
    expect(tree.cue_groups["#order"]).toHaveLength(raw.cue_groups.length);
    expect(tree.cues[first].name).toBe(raw.cues[0].name);
  });

  it("keys by position a cue whose uuid another shares", () => {
    const twin = structuredClone(raw);
    twin.cues[1].uuid.string = twin.cues[0].uuid.string;
    expect(keyed(twin).cues["#order"].slice(0, 2)).toEqual(["#0", "#1"]);
  });

  it("takes a key out of its map and out of the map's order", () => {
    const left = outside(tree, [["cues", first]]);
    expect(left.cues[first]).toBeUndefined();
    expect(left.cues["#order"]).toEqual(tree.cues["#order"].filter((k: string) => k !== first));
  });

  it("takes a position out of a list and compares the rest", () => {
    const before = { list: [1, 2, 3] };
    expect(outside(before, [["list", 1]])).toEqual({ list: [1, 3] });
    expect(sameOutside(before, { list: [1, 9, 3] }, [["list", 1]])).toBe(true);
    expect(sameOutside(before, { list: [1, 9, 4] }, [["list", 1]])).toBe(false);
  });

  it("takes a field out of every key with a wildcard", () => {
    const before = { a: { x: 1, y: 1 }, b: { x: 2, y: 2 } };
    expect(sameOutside(before, { a: { x: 5, y: 1 }, b: { x: 6, y: 2 } }, [["*", "x"]])).toBe(true);
    expect(sameOutside(before, { a: { x: 5, y: 3 }, b: { x: 6, y: 2 } }, [["*", "x"]])).toBe(false);
  });

  it("says where a box's text is, under its cue's key", () => {
    const at = footprintContext(raw);
    const [box] = textBoxAddresses(raw);
    expect(at.text(box.boxIndex)?.slice(0, 2)).toEqual(["cues", tree.cues["#order"][box.cueIndex]]);
    expect(at.cue(second.toUpperCase())).toEqual(["cues", second]);
    // A uuid nothing has yet, a copy's, names a key nothing has.
    expect(at.cue("NEW-UUID")).toEqual(["cues", "new-uuid"]);
  });
});
