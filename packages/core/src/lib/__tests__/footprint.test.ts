import { afterEach, describe, expect, it, vi } from "vitest";
import { decodeGroupsDocument, decodeMacrosDocument, readGroups, readMacros } from "../configuration";
import { applyFixes, FixError, planLineEdits } from "../fixes";
import { messageType } from "../decode";
import { decodePresentation, encodePresentation, readPresentation, textBoxAddresses } from "../presentation";
import { readStructure, type GroupRename, type MacroAdd, type SlideAdd, type SlideDuplicate, type StructureConfiguration, type StructureRequest } from "../structure";
import { planStructure } from "../structure-plan";
import { exact, footprintContext, keyed, outside, sameOutside } from "../footprint";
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
const tampered = (edits: Parameters<typeof applyFixes>[1], change: (doc: any) => void, file = bytes) => {
  tamper.next = change;
  return refusal(() => applyFixes(file, edits));
};

/** `bytes`, with `change` made to its message and written again. */
const variant = (change: (doc: any) => void) => {
  const doc = decodePresentation(bytes) as any;
  change(doc);
  return encodePresentation(doc);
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

  it("refuses a renamed group changed beyond its name, colour and tie", () => {
    const changes = plan([{ kind: "renameGroup", groupIndex: 1, name: "Pont" }]);
    expect(tampered(changes, (doc) => (doc.cue_groups[1].group.hotKey = { control_identifier: "x" }))).toBe("verifyFailed");
  });

  it("refuses a colour a rename keeps turned to -0, which only an exact comparison tells from 0", () => {
    const coloured = variant((doc) => (doc.cue_groups[1].group.color = messageType("rv.data.Color").fromObject({ red: 0, green: 0.5, blue: 0.25, alpha: 1 })));
    const changes = planStructure(decodePresentation(coloured), [{ kind: "renameGroup", groupIndex: 1, name: "Un nom nouveau" }], config);
    expect(refusal(() => applyFixes(coloured, changes))).toBeUndefined();
    expect(tampered(changes, (doc) => (doc.cue_groups[1].group.color.red = -0), coloured)).toBe("verifyFailed");
  });

  it("writes a rename that keeps a tie with an empty identifier, and refuses that tie changed", () => {
    const UUID = messageType("rv.data.UUID");
    const tied = variant((doc) => {
      doc.cue_groups[1].group.application_group_identifier = UUID.fromObject({ string: "" });
      doc.cue_groups[1].group.application_group_name = "Pont";
    });
    const [planned] = planStructure(decodePresentation(tied), [{ kind: "renameGroup", groupIndex: 1, name: "Un nom nouveau" }], config) as GroupRename[];
    // As a revert plans one: the name restored, the tie as it was.
    const changes = [{ ...planned, after: { ...planned.after, link: planned.before.link } }];
    expect(refusal(() => applyFixes(tied, changes))).toBeUndefined();
    const written = decodePresentation(applyFixes(tied, changes)) as any;
    expect(written.cue_groups[1].group.application_group_identifier).toEqual(UUID.fromObject({ string: "" }));
    expect(tampered(changes, (doc) => (doc.cue_groups[1].group.application_group_identifier = null), tied)).toBe("verifyFailed");
  });

  it("leaves out the swapped action of the cue the swap writes, not another whose uuid differs only in case", () => {
    const louange = readStructure(decodePresentation(bytes)).slides.findIndex((s) => s.macros.some((m) => m.name === "Louange"));
    const cueUuid = readStructure(decodePresentation(bytes)).slides[louange].cueUuid!;
    const other = readStructure(decodePresentation(bytes)).slides.findIndex((s, i) => i < louange && s.macros.length > 0);
    // An earlier cue given the swapped cue's uuid in other letters, as `placedOnce()` lets through.
    const twin = /[a-z]/.test(cueUuid) ? cueUuid.toUpperCase() : cueUuid.toLowerCase();
    const cased = variant((doc) => {
      const cue = doc.cues.find((c: any) => c.uuid.string === readStructure(decodePresentation(bytes)).slides[other].cueUuid);
      for (const entry of doc.cue_groups) for (const id of entry.cue_identifiers ?? []) if (id.string === cue.uuid.string) id.string = twin;
      cue.uuid.string = twin;
    });
    const changes = planStructure(decodePresentation(cased), [{ kind: "swapMacro", slideIndex: louange, from: "Louange", to: "Bienvenue" }], config);
    const { actionIndex } = changes[0] as Extract<(typeof changes)[number], { kind: "swapMacro" }>;
    expect(refusal(() => applyFixes(cased, changes))).toBeUndefined();
    const twinTampered = (doc: any) => (doc.cues.find((c: any) => c.uuid.string === twin).actions[actionIndex].name = "Renamed by a bug");
    expect(tampered(changes, twinTampered, cased)).toBe("verifyFailed");
  });

  it("refuses a swapped macro's action changed beyond the macro it names", () => {
    const louange = readStructure(decodePresentation(bytes)).slides.findIndex((s) => s.macros.some((m) => m.name === "Louange"));
    const changes = plan([{ kind: "swapMacro", slideIndex: louange, from: "Louange", to: "Bienvenue" }]);
    const { cueUuid, actionIndex } = changes[0] as Extract<(typeof changes)[number], { kind: "swapMacro" }>;
    expect(tampered(changes, (doc) => (cueOf(doc, cueUuid).actions[actionIndex].delay_time = 4))).toBe("verifyFailed");
  });

  it("refuses a moved slide's own cue changed", () => {
    const changes = plan([{ kind: "moveSlide", slideIndex: 3, toGroup: 0 }]);
    const { cueUuid } = changes[0] as Extract<(typeof changes)[number], { kind: "moveSlide" }>;
    expect(tampered(changes, (doc) => (cueOf(doc, cueUuid).completion_time = 5))).toBe("verifyFailed");
  });

  it("refuses another group changed beside a group dropped", () => {
    const changes = plan([
      { kind: "moveSlide", slideIndex: 7, toGroup: 1 },
      { kind: "dropGroup", groupIndex: 2 },
    ]);
    expect(tampered(changes, (doc) => (doc.cue_groups[0].group.hotKey = { control_identifier: "x" }))).toBe("verifyFailed");
  });

  it("refuses a new slide that is not its template but for its words", () => {
    const changes = plan([{ kind: "addSlide", like: 3, lines: ["Fresh words"] }]);
    const copy = (changes[0] as SlideAdd).uuids[0][1];
    expect(refusal(() => applyFixes(bytes, changes))).toBeUndefined();
    expect(tampered(changes, (doc) => (cueOf(doc, copy).completion_time = 9))).toBe("verifyFailed");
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

  it("keeps the key of a group without a uuid when one before it goes", () => {
    const groups = decodePresentation(bytes) as any;
    groups.cue_groups[2].group.uuid = null;
    const order = keyed(groups).cue_groups["#order"];
    expect(order[2]).toBe("#0");
    groups.cue_groups.splice(0, 1);
    expect(keyed(groups).cue_groups["#order"]).toEqual(order.slice(1));
  });

  it("writes a slide's first macro onto a cue with no actions, from another cue's template", () => {
    const slides = readStructure(decodePresentation(bytes)).slides;
    const bare = slides.findIndex((slide) => slide.macros.length === 0);
    expect(slides.some((slide) => slide.macros.length > 0)).toBe(true);
    const file = variant((doc) => {
      cueOf(doc, slides[bare].cueUuid!).actions = [];
    });
    const [change] = planStructure(decodePresentation(file), [{ kind: "addMacro", slideIndex: bare, macro: "Bienvenue" }], config) as MacroAdd[];
    expect(change.actionIndex).toBe(0);
    expect(change.template.cueUuid).not.toBe(slides[bare].cueUuid);
    expect(refusal(() => applyFixes(file, [change]))).toBeUndefined();
    const written = decodePresentation(applyFixes(file, [change])) as any;
    expect(cueOf(written, slides[bare].cueUuid!).actions).toHaveLength(1);
    expect(readStructure(written).slides[bare].macros.map((m) => m.name)).toEqual(["Bienvenue"]);
  });

  it("keeps an empty list, so a list given its first item reads back the same outside it", () => {
    const before = decodePresentation(bytes) as any;
    const after = decodePresentation(bytes) as any;
    before.cues[0].actions = [];
    after.cues[0].actions = after.cues[0].actions.slice(0, 1);
    const cue = footprintContext(before).cue(before.cues[0].uuid.string);
    expect(keyed(before).cues[cue[1]].actions).toEqual({ "#order": [] });
    const added = footprintContext(before).action(before.cues[0].uuid.string, { uuid: after.cues[0].actions[0].uuid.string });
    expect(sameOutside(keyed(before), keyed(after), [added])).toBe(true);
  });

  it("keys a cue's actions by uuid, so taking one out moves no other's key", () => {
    const before = decodePresentation(bytes) as any;
    const cue = before.cues.find((c: any) => c.actions.length > 1);
    const after = decodePresentation(bytes) as any;
    const gone = cue.actions[0].uuid.string;
    after.cues.find((c: any) => c.uuid.string === cue.uuid.string).actions.splice(0, 1);
    const at = footprintContext(before);
    expect(at.action(cue.uuid.string, 0)).toEqual(["cues", cue.uuid.string.toLowerCase(), "actions", gone.toLowerCase()]);
    expect(sameOutside(keyed(before), keyed(after), [at.action(cue.uuid.string, 0)])).toBe(true);
    // Taken out by its place in a list instead, the next action would be compared with the one taken out.
    expect(sameOutside(keyed(before), keyed(after), [at.action(cue.uuid.string, 1)])).toBe(false);
  });

  it("tells every number apart, and sorts keys", () => {
    expect(exact({ a: NaN })).not.toBe(exact({ a: Infinity }));
    expect(exact({ a: Infinity })).not.toBe(exact({ a: -Infinity }));
    expect(exact({ a: -0 })).not.toBe(exact({ a: 0 }));
    expect(exact({ b: 1, a: [2, { d: 3, c: 4 }] })).toBe(exact({ a: [2, { c: 4, d: 3 }], b: 1 }));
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
