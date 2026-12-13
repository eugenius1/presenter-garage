import { describe, expect, it } from "vitest";
import { decodeGroupsDocument, decodeMacrosDocument, readGroups, readMacros } from "../configuration";
import { applyFixes, FixError, planLineEdits } from "../fixes";
import { decodePresentation, encodePresentation, readPresentation } from "../presentation";
import { kindOf } from "../edit";
import {
  ownUuids,
  readStructure,
  StaleChange,
  StructureError,
  type MacroAdd,
  type MacroRemoval,
  type SlideDuplicate,
  type StructureChange,
  type StructureConfiguration,
  type StructureRequest,
} from "../structure";
import { planStructure } from "../structure-plan";
import { MACROS, syntheticBridgeSong, syntheticGroupsFile, syntheticMacrosFile, syntheticTextPresentation } from "./synthetic";

/**
 * A slide moved, copied or removed, a group dropped once empty, a macro
 * added, in a `.pro` file: planned against the synthetic macro song given
 * a third group, and written and read back through `applyFixes`, which
 * compares every line of every box and the whole structure.
 *
 * The song, as these tests give it: Couplet 1 holds slides 1-2 (Clean,
 * Leading), Chorus slides 3-7 (Trailing, Gap, Doubled, Empty, Comma) and
 * Bridge slide 8 (Punctuation); arrangement "Default" sings Couplet,
 * Chorus, Bridge, Chorus, Bridge.
 */

const config: StructureConfiguration = {
  groups: readGroups(decodeGroupsDocument(syntheticGroupsFile())),
  macros: readMacros(decodeMacrosDocument(syntheticMacrosFile())),
};

/** The song's first group is named with a non-breaking space, as the synthetic song has it. */
const COUPLET = "Couplet\u00a01";
const song = syntheticBridgeSong;

const plan = (bytes: Uint8Array, requests: StructureRequest[]) => planStructure(decodePresentation(bytes), requests, config);
const apply = (bytes: Uint8Array, changes: StructureChange[]) => applyFixes(bytes, changes);
const structureOf = (bytes: Uint8Array) => readStructure(decodePresentation(bytes));

/** Each slide as `group: cue name`, in ProPresenter's order. */
const slides = (bytes: Uint8Array) => readPresentation(decodePresentation(bytes)).slides.map((s) => `${s.groupName}: ${s.cueName}`);
/** Each slide's text, every line of every box. */
const texts = (bytes: Uint8Array) => {
  const read = readPresentation(decodePresentation(bytes));
  return read.slides.map((_, i) => read.textBoxes.filter((b) => b.slideIndex === i).flatMap((b) => b.lines.map((l) => l.text)));
};
const refusal = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof StructureError || e instanceof FixError) return e.reason;
    throw e;
  }
  return undefined;
};

const BEFORE = [
  `${COUPLET}: Clean`,
  `${COUPLET}: Leading`,
  "Chorus: Trailing",
  "Chorus: Gap",
  "Chorus: Doubled",
  "Chorus: Empty",
  "Chorus: Comma",
  "Bridge: Punctuation",
];

describe("moving a slide", () => {
  it("puts it in another group before the slide named, its text and macros with it, nothing else changed", () => {
    const bytes = song();
    expect(slides(bytes)).toEqual(BEFORE);
    const [change] = plan(bytes, [{ kind: "moveSlide", slideIndex: 1, beforeSlide: 3 }]);
    expect(change).toMatchObject({
      kind: "moveSlide",
      slideIndex: 1,
      from: { groupIndex: 0, groupName: COUPLET },
      to: { groupIndex: 1, groupName: "Chorus", beforeSlide: 3 },
    });
    const after = apply(bytes, [change]);
    expect(slides(after)).toEqual([
      `${COUPLET}: Clean`,
      "Chorus: Trailing",
      "Chorus: Leading",
      "Chorus: Gap",
      "Chorus: Doubled",
      "Chorus: Empty",
      "Chorus: Comma",
      "Bridge: Punctuation",
    ]);
    const was = texts(bytes);
    expect(texts(after)).toEqual([was[0], was[2], was[1], ...was.slice(3)]);
    expect(structureOf(after).slides[2].macros).toEqual(structureOf(bytes).slides[1].macros);
    expect(structureOf(after).arrangements).toEqual(structureOf(bytes).arrangements);
  });

  it("puts it at the end of a group, or elsewhere in its own, and refuses a move that leaves it where it is", () => {
    const bytes = song();
    const toEnd = apply(bytes, plan(bytes, [{ kind: "moveSlide", slideIndex: 0, toGroup: 2 }]));
    expect(slides(toEnd).slice(-2)).toEqual(["Bridge: Punctuation", "Bridge: Clean"]);
    const within = apply(bytes, plan(bytes, [{ kind: "moveSlide", slideIndex: 6, beforeSlide: 2 }]));
    expect(slides(within).slice(2, 4)).toEqual(["Chorus: Comma", "Chorus: Trailing"]);
    expect(refusal(() => plan(bytes, [{ kind: "moveSlide", slideIndex: 2, beforeSlide: 3 }]))).toBe("unchanged");
    expect(refusal(() => plan(bytes, [{ kind: "moveSlide", slideIndex: 6, toGroup: 1 }]))).toBe("unchanged");
    expect(refusal(() => plan(bytes, [{ kind: "moveSlide", slideIndex: 2 }]))).toBe("noPlace");
    expect(refusal(() => plan(bytes, [{ kind: "moveSlide", slideIndex: 2, toGroup: 0, beforeSlide: 4 }]))).toBe("noPlace");
    expect(refusal(() => plan(bytes, [{ kind: "moveSlide", slideIndex: 2, toGroup: 9 }]))).toBe("noSuchGroup");
    expect(refusal(() => plan(bytes, [{ kind: "moveSlide", slideIndex: 2, beforeSlide: 99 }]))).toBe("noSuchSlide");
    expect(refusal(() => plan(bytes, [{ kind: "moveSlide", slideIndex: 99, toGroup: 0 }]))).toBe("noSuchSlide");
  });
});

describe("removing a slide", () => {
  it("takes it out of the presentation and its group, saying what it held", () => {
    const bytes = song();
    const [change] = plan(bytes, [{ kind: "removeSlide", slideIndex: 3 }]);
    expect(change).toMatchObject({ kind: "removeSlide", groupName: "Chorus", lines: ["Above", "", "Below"], macros: ["Louange", "Lumières"] });
    const after = apply(bytes, [change]);
    expect(slides(after)).toEqual(BEFORE.filter((s) => s !== "Chorus: Gap"));
    const was = texts(bytes);
    expect(texts(after)).toEqual(was.filter((_, i) => i !== 3));
    expect((decodePresentation(after) as any).cues).toHaveLength(7);
  });
});

describe("copying a slide", () => {
  it("puts a copy right after it, with uuids of its own and the macros it refers to kept", () => {
    const bytes = song();
    const [change] = plan(bytes, [{ kind: "duplicateSlide", slideIndex: 3 }]);
    expect(change).toMatchObject({ kind: "duplicateSlide", to: { groupName: "Chorus", afterSlide: 3 } });
    const after = apply(bytes, [change]);
    expect(slides(after)).toEqual([...BEFORE.slice(0, 4), "Chorus: Gap", ...BEFORE.slice(4)]);
    const was = texts(bytes);
    expect(texts(after)).toEqual([...was.slice(0, 4), was[3], ...was.slice(4)]);

    const doc = decodePresentation(after) as any;
    const [original, copy] = readStructure(doc).slides.slice(3, 5).map((s) => doc.cues.find((c: any) => c.uuid.string === s.cueUuid));
    const mine = ownUuids(original).map((u) => u.toLowerCase());
    // Nothing of its own shared with the original: the cue, its actions, its slide, its element.
    expect(ownUuids(copy).filter((u) => mine.includes(u.toLowerCase()))).toEqual([]);
    expect(ownUuids(copy)).toHaveLength(mine.length);
    // What it refers to, the same: the macros it triggers.
    expect(readStructure(doc).slides[4].macros.map(({ uuid, name, enabled }) => ({ uuid, name, enabled }))).toEqual(
      readStructure(doc).slides[3].macros.map(({ uuid, name, enabled }) => ({ uuid, name, enabled }))
    );
  });

  it("puts a copy into another group, and copies a slide as a text fix chosen with it leaves it", () => {
    const bytes = song();
    const changes = plan(bytes, [{ kind: "duplicateSlide", slideIndex: 0, toGroup: 2 }]);
    const fixes = planLineEdits(readPresentation(decodePresentation(bytes)), [{ boxIndex: 0, lineIndex: 0, text: "A tidier line" }]);
    const after = applyFixes(bytes, [...fixes, ...changes]);
    expect(slides(after).slice(-1)).toEqual(["Bridge: Clean"]);
    expect(texts(after)[0][0]).toBe("A tidier line");
    expect(texts(after).at(-1)![0]).toBe("A tidier line");
  });
});

describe("copying a slide, what it refers to", () => {
  it("keeps the media item and layer a slide refers to, giving the rest of its own new uuids", () => {
    const media = "00000000-0000-4000-8000-00000000aaaa";
    const layer = "00000000-0000-4000-8000-00000000bbbb";
    const bytes = song((doc) => {
      const gap = doc.cues.find((c: any) => c.name === "Gap");
      gap.actions.push({ uuid: { string: "00000000-0000-4000-8000-00000000cccc" }, media: { element: { uuid: { string: media } } } });
      gap.actions[1].layer_identification = { uuid: { string: layer }, name: "Lyrics" };
    });
    const after = apply(bytes, plan(bytes, [{ kind: "duplicateSlide", slideIndex: 3 }]));
    const doc = decodePresentation(after) as any;
    const [original, copy] = readStructure(doc).slides.slice(3, 5).map((s) => doc.cues.find((c: any) => c.uuid.string === s.cueUuid));
    expect(copy.actions.at(-1).media.element.uuid.string).toBe(media);
    expect(copy.actions[1].layer_identification.uuid.string).toBe(layer);
    expect(copy.actions.at(-1).uuid.string).not.toBe(original.actions.at(-1).uuid.string);
  });

  it("puts a copy before the slide it copies", () => {
    const bytes = song();
    const [change] = plan(bytes, [{ kind: "duplicateSlide", slideIndex: 3, beforeSlide: 3 }]) as SlideDuplicate[];
    const after = apply(bytes, [change]);
    expect(structureOf(after).slides.slice(3, 5).map((s) => s.cueUuid)).toEqual([change.uuids[0][1], change.cueUuid]);
  });

  it("keeps a copy with no place given right after its slide, whatever another change puts after that slide", () => {
    const bytes = song();
    // Clean moved before Doubled, the slide after Gap; the copy of Gap still follows Gap.
    const changes = plan(bytes, [
      { kind: "moveSlide", slideIndex: 0, beforeSlide: 4 },
      { kind: "duplicateSlide", slideIndex: 3 },
    ]);
    const { cueUuid, uuids } = changes[1] as SlideDuplicate;
    const cues = structureOf(apply(bytes, changes)).slides.map((s) => s.cueUuid);
    expect(cues.slice(2, 5)).toEqual([cueUuid, uuids[0][1], structureOf(bytes).slides[0].cueUuid]);
    // Its slide moved by another change, the copy has nowhere planned to go.
    expect(refusal(() => plan(bytes, [{ kind: "moveSlide", slideIndex: 3, toGroup: 0 }, { kind: "duplicateSlide", slideIndex: 3 }]))).toBe("conflict");
  });
});

describe("dropping a group", () => {
  it("drops a group the plan leaves empty, from every arrangement too", () => {
    const bytes = song();
    const changes = plan(bytes, [
      { kind: "moveSlide", slideIndex: 7, toGroup: 1 },
      { kind: "dropGroup", groupIndex: 2 },
    ]);
    expect(changes[1]).toMatchObject({
      kind: "dropGroup",
      name: "Bridge",
      slides: [7],
      arrangements: [{ index: 0, name: "Default", positions: [2, 4] }],
    });
    const after = apply(bytes, changes);
    const structure = structureOf(after);
    expect(structure.groups.map((g) => g.name)).toEqual([COUPLET, "Chorus"]);
    expect(structure.arrangements.map((a) => a.groups.length)).toEqual([3, 1]);
    expect(slides(after).at(-1)).toBe("Chorus: Punctuation");
    expect(texts(after)).toEqual(texts(bytes));
  });

  it("takes two groups out of one arrangement", () => {
    const bytes = song();
    const after = apply(bytes, plan(bytes, [
      { kind: "moveSlide", slideIndex: 0, toGroup: 1 },
      { kind: "moveSlide", slideIndex: 1, toGroup: 1 },
      { kind: "moveSlide", slideIndex: 7, toGroup: 1 },
      { kind: "dropGroup", groupIndex: 0 },
      { kind: "dropGroup", groupIndex: 2 },
    ]));
    const structure = structureOf(after);
    expect(structure.groups.map((g) => g.name)).toEqual(["Chorus"]);
    expect(structure.arrangements.map((a) => a.groups.length)).toEqual([2, 1]);
  });

  it("refuses a group the plan leaves holding slides, and writes nothing when its slides' move is left out", () => {
    const bytes = song();
    expect(refusal(() => plan(bytes, [{ kind: "dropGroup", groupIndex: 2 }]))).toBe("notEmpty");
    const [move, drop] = plan(bytes, [
      { kind: "moveSlide", slideIndex: 7, toGroup: 1 },
      { kind: "dropGroup", groupIndex: 2 },
    ]);
    expect(refusal(() => apply(bytes, [drop]))).toBe("needsChange");
    expect(refusal(() => apply(bytes, [move]))).toBeUndefined();
    // An empty group needs nothing else.
    const empty = song((doc) => doc.cue_groups.push({ group: { uuid: { string: "00000000-0000-4000-8000-0000000061ab" }, name: "Pont" }, cue_identifiers: [] }));
    const after = apply(empty, plan(empty, [{ kind: "dropGroup", groupIndex: 3 }]));
    expect(structureOf(after).groups.map((g) => g.name)).toEqual([COUPLET, "Chorus", "Bridge"]);
  });
});

describe("adding a macro", () => {
  it("refuses as stale a template changed since the plan, so the copy is the one chosen", () => {
    const bytes = song();
    const [change] = plan(bytes, [{ kind: "addMacro", slideIndex: 5, macro: "Louange" }]) as MacroAdd[];
    const delayed = song((doc) => (doc.cues.find((c: any) => c.uuid?.string === change.template.cueUuid).actions[change.template.actionIndex].delay_time = 10));
    expect(refusal(() => apply(delayed, [change]))).toBe("stale");
    expect(refusal(() => apply(bytes, [change]))).toBeUndefined();
  });

  it("adds a copy of a template whose macro another change in the run swaps first", () => {
    const bytes = song();
    const changes = plan(bytes, [
      { kind: "swapMacro", slideIndex: 1, from: "Louange", to: "Bienvenue" },
      { kind: "addMacro", slideIndex: 5, macro: "Louange" },
    ]);
    expect(changes.find((c) => c.kind === "addMacro")).toMatchObject({ template: { slideIndex: 1 } });
    for (let mask = 1; mask < 4; mask++) {
      const chosen = changes.filter((_, i) => mask & (1 << i));
      expect(refusal(() => apply(bytes, chosen)), `changes ${mask.toString(2)}`).toBeUndefined();
    }
    const slides = structureOf(apply(bytes, changes)).slides;
    expect(slides[1].macros.map((m) => m.name)).toEqual(["Bienvenue"]);
    expect(slides[5].macros.map((m) => m.name)).toEqual(["Louange"]);

    // The template records a collection, which the copy then sets itself: a swap beside it still leaves the add as planned.
    const collected = song((doc) => {
      doc.cues.find((c: any) => c.name === "Leading").actions[1].macro.identification.parent_collection = {
        parameter_uuid: { string: "00000000-0000-4000-8000-000000006978" },
        parameter_name: "Default Collection",
      };
    });
    const both = plan(collected, [
      { kind: "swapMacro", slideIndex: 1, from: "Louange", to: "Bienvenue" },
      { kind: "addMacro", slideIndex: 5, macro: "Louange" },
    ]);
    expect(both.find((c) => c.kind === "addMacro")).toMatchObject({ template: { slideIndex: 1 }, macro: { collection: { name: "Default Collection" } } });
    expect(refusal(() => apply(collected, both))).toBeUndefined();
  });

  it("refuses as stale a template given a collection since the plan, which a copy recording none would take", () => {
    const bytes = song();
    const [change] = plan(bytes, [{ kind: "addMacro", slideIndex: 5, macro: "Louange" }]) as MacroAdd[];
    expect(change.macro.collection).toBeUndefined();
    // By name alone: a uuid would also be one the copy has no new one for, refused on that count.
    const collected = song((doc) => {
      doc.cues.find((c: any) => c.uuid?.string === change.template.cueUuid).actions[change.template.actionIndex].macro.identification.parent_collection = {
        parameter_name: "Default Collection",
      };
    });
    expect(refusal(() => apply(collected, [change]))).toBe("stale");
    // Refused when the copy is made, not only by reading back the structure afterwards.
    expect(() => kindOf(change).toMessage(decodePresentation(collected), change)).toThrow(StaleChange);
    expect(() => kindOf(change).toMessage(decodePresentation(bytes), change)).not.toThrow();
  });

  it("adds an action after the slide's last, copied from a macro action already there, switched on", () => {
    const bytes = song();
    const [change] = plan(bytes, [{ kind: "addMacro", slideIndex: 5, macro: "Louange" }]);
    // One triggering the same macro is the shape copied.
    expect(change).toMatchObject({ kind: "addMacro", template: { slideIndex: 1 }, macro: { name: "Louange", uuid: MACROS.louange.uuid } });
    const after = apply(bytes, [change]);
    expect(structureOf(after).slides[5].macros).toEqual([
      { actionIndex: 1, uuid: MACROS.louange.uuid, name: "Louange", actionName: "Louange", enabled: true },
    ]);
    const doc = decodePresentation(after) as any;
    const cue = doc.cues.find((c: any) => c.name === "Empty");
    const template = doc.cues.find((c: any) => c.name === "Leading").actions[1];
    expect(cue.actions[1].uuid.string).not.toBe(template.uuid.string);
    expect(texts(after)).toEqual(texts(bytes));
  });

  it("adds one a slide already has another of, copying the collection the shape it copies records", () => {
    const collected = song((doc) => {
      doc.cues.find((c: any) => c.name === "Clean").actions[1].macro.identification.parent_collection = {
        parameter_uuid: { string: "00000000-0000-4000-8000-000000006978" },
        parameter_name: "Default Collection",
      };
    });
    const [change] = plan(collected, [{ kind: "addMacro", slideIndex: 2, macro: "Bienvenue" }]);
    expect(change).toMatchObject({ macro: { name: "Bienvenue", collection: { name: "Default Collection" } }, template: { slideIndex: 0 } });
    expect(structureOf(apply(collected, [change])).slides[2].macros.map((m) => m.name)).toEqual(["Louange", "Bienvenue"]);
  });

  it("refuses a macro the slide has, one nobody configured, and a presentation with no macro to copy", () => {
    const bytes = song();
    expect(refusal(() => plan(bytes, [{ kind: "addMacro", slideIndex: 2, macro: "Louange" }]))).toBe("unchanged");
    expect(refusal(() => plan(bytes, [{ kind: "addMacro", slideIndex: 2, macro: "Nothing" }]))).toBe("unknownMacro");
    expect(refusal(() => planStructure(decodePresentation(bytes), [{ kind: "addMacro", slideIndex: 2, macro: "Bienvenue" }], {}))).toBe("noMacroList");
    const bare = syntheticTextPresentation();
    expect(refusal(() => plan(bare, [{ kind: "addMacro", slideIndex: 0, macro: "Bienvenue" }]))).toBe("noTemplate");
    expect(refusal(() => plan(bytes, [
      { kind: "addMacro", slideIndex: 5, macro: "Louange" },
      { kind: "addMacro", slideIndex: 5, macro: "Louange" },
    ]))).toBe("duplicate");
  });
});

describe("adding several macros to one slide", () => {
  it("puts each after the last, and reads back as shown whichever of them are chosen", () => {
    const bytes = song();
    const changes = plan(bytes, [
      { kind: "addMacro", slideIndex: 5, macro: "Louange" },
      { kind: "addMacro", slideIndex: 5, macro: "Bienvenue" },
      { kind: "addMacro", slideIndex: 5, macro: "Lumières" },
    ]);
    for (let mask = 1; mask < 1 << changes.length; mask++) {
      const chosen = changes.filter((_, i) => mask & (1 << i));
      expect(refusal(() => apply(bytes, chosen)), `changes ${mask.toString(2)}`).toBeUndefined();
      expect(structureOf(apply(bytes, chosen)).slides[5].macros.map((m) => [m.actionIndex, m.name])).toEqual(
        chosen.map((c, i) => [1 + i, (c as MacroAdd).macro.name])
      );
    }
  });
});

describe("taking a macro off", () => {
  it("takes its action out of the slide, leaving the slide's other actions and everything else as they were", () => {
    const bytes = song();
    const [change] = plan(bytes, [{ kind: "removeMacro", slideIndex: 3, macro: "Louange" }]);
    expect(change).toMatchObject({ kind: "removeMacro", slideIndex: 3, actionIndex: 1, macroIndex: 0, macro: { name: "Louange", uuid: MACROS.louange.uuid } });
    const after = apply(bytes, [change]);
    // The switched-off macro after it moves up one, and stays switched off.
    expect(structureOf(after).slides[3].macros).toEqual([
      { actionIndex: 1, uuid: MACROS.lumieres.uuid, name: "Lumières", actionName: "Lumières", enabled: false },
    ]);
    expect(structureOf(after).slides.map((s) => s.macros.length)).toEqual([1, 1, 1, 1, 1, 0, 1, 0]);
    expect(texts(after)).toEqual(texts(bytes));
  });

  it("finds it by name or uuid, and takes off several on one slide, beside text edited there", () => {
    // A macro before the slide's own action, so that taking it off moves the slide's.
    const first = song((doc) => {
      const gap = doc.cues.find((c: any) => c.name === "Gap");
      gap.actions.unshift(gap.actions.splice(1, 1)[0]);
    });
    const doc = decodePresentation(first);
    const box = readPresentation(doc).textBoxes.find((b) => b.slideIndex === 3)!;
    const changes = planStructure(doc, [
      { kind: "removeMacro", slideIndex: 3, macro: MACROS.louange.uuid.toUpperCase() },
      { kind: "removeMacro", slideIndex: 3, macro: "Lumières" },
    ], config);
    const lines = planLineEdits(readPresentation(doc), [{ boxIndex: box.boxIndex, lineIndex: 0, text: "Les mots changés" }]);
    for (let mask = 1; mask < 1 << 3; mask++) {
      const chosen = [...changes, ...lines].filter((_, i) => mask & (1 << i));
      expect(refusal(() => applyFixes(first, chosen)), `changes ${mask.toString(2)}`).toBeUndefined();
    }
    const after = applyFixes(first, [...changes, ...lines]);
    expect(structureOf(after).slides[3].macros).toEqual([]);
    expect(texts(after)[3][0]).toBe("Les mots changés");
  });

  it("refuses a macro the slide has not, one on an action with no uuid of its own, and the same macro twice", () => {
    const bytes = song();
    expect(refusal(() => plan(bytes, [{ kind: "removeMacro", slideIndex: 5, macro: "Louange" }]))).toBe("noSuchMacro");
    const nameless = song((doc) => delete doc.cues.find((c: any) => c.name === "Leading").actions[1].uuid);
    expect(refusal(() => plan(nameless, [{ kind: "removeMacro", slideIndex: 1, macro: "Louange" }]))).toBe("noUuid");
    expect(refusal(() => plan(bytes, [
      { kind: "removeMacro", slideIndex: 1, macro: "Louange" },
      { kind: "removeMacro", slideIndex: 1, macro: "Louange" },
    ]))).toBe("duplicate");
    expect(refusal(() => plan(bytes, [
      { kind: "swapMacro", slideIndex: 1, from: "Louange", to: "Bienvenue" },
      { kind: "removeMacro", slideIndex: 1, macro: "Louange" },
    ]))).toBe("duplicate");
  });

  it("refuses a macro action recording no macro, and takes off one recording a name but no uuid", () => {
    const leading = (doc: any) => doc.cues.find((c: any) => c.name === "Leading").actions[1];
    const unrecorded = song((doc) => delete leading(doc).macro.identification);
    expect(refusal(() => plan(unrecorded, [{ kind: "removeMacro", slideIndex: 1, macro: "Louange" }]))).toBe("noIdentification");
    const nameOnly = song((doc) => delete leading(doc).macro.identification.parameter_uuid);
    const [change] = plan(nameOnly, [{ kind: "removeMacro", slideIndex: 1, macro: "Louange" }]);
    expect(structureOf(apply(nameOnly, [change])).slides[1].macros).toEqual([]);
  });

  it("says a macro recorded with no name by the name of its action", () => {
    const lights = song((doc) => {
      const action = doc.cues.find((c: any) => c.name === "Leading").actions[1];
      action.name = "Lights";
      delete action.macro.identification.parameter_name;
    });
    const [change] = plan(lights, [{ kind: "removeMacro", slideIndex: 1, macro: "Lights" }]);
    expect(kindOf(change).view(1, change)).toMatchObject({ kind: "removeMacro", macro: "Lights" });
    expect(structureOf(apply(lights, [change])).slides[1].macros).toEqual([]);
  });

  it("reads back the action gone, not left in place with its macro emptied", () => {
    const bytes = song();
    const [change] = plan(bytes, [{ kind: "removeMacro", slideIndex: 1, macro: "Louange" }]) as MacroRemoval[];
    const before = decodePresentation(bytes);
    const taken = decodePresentation(apply(bytes, [change]));
    const emptied = decodePresentation(bytes) as any;
    delete emptied.cues.find((c: any) => c.name === "Leading").actions[1].macro;
    const check = kindOf(change).check!;
    expect(check(before, taken, change, undefined as never)).toBe(true);
    // Its macro gone, the slide reads as though it were taken off, but the action is still there.
    expect(structureOf(encodePresentation(emptied)).slides[1].macros).toEqual([]);
    expect(check(before, emptied, change, undefined as never)).toBe(false);
  });

  it("refuses one another change needs: a slide removed or copied, a new slide's template, an added macro's shape", () => {
    const bytes = song();
    const refused = (requests: StructureRequest[]) => refusal(() => plan(bytes, requests));
    const off: StructureRequest = { kind: "removeMacro", slideIndex: 1, macro: "Louange" };
    expect(refused([off, { kind: "removeSlide", slideIndex: 1 }])).toBe("conflict");
    expect(refused([off, { kind: "duplicateSlide", slideIndex: 1 }])).toBe("conflict");
    expect(refused([off, { kind: "addSlide", like: 1, lines: ["Nouveau"] }])).toBe("conflict");
    // Slide 1's Louange is the shape a Louange added elsewhere is stored as.
    expect(refused([off, { kind: "addMacro", slideIndex: 5, macro: "Louange" }])).toBe("conflict");
    // A macro added and another taken off one slide, and one moved slide relieved of its macro.
    expect(refused([{ kind: "removeMacro", slideIndex: 3, macro: "Louange" }, { kind: "addMacro", slideIndex: 3, macro: "Bienvenue" }])).toBeUndefined();
    expect(refused([off, { kind: "moveSlide", slideIndex: 1, toGroup: 2 }])).toBeUndefined();
    // Swapped onto the slide and taken off it: which of the two actions it means could not be told.
    expect(refused([{ kind: "swapMacro", slideIndex: 3, from: "Lumières", to: "Louange" }, { kind: "removeMacro", slideIndex: 3, macro: "Louange" }])).toBe("conflict");
  });

  it("refuses at apply time an action something has come to name since the plan, or one no longer triggering the macro", () => {
    const bytes = song();
    const [change] = plan(bytes, [{ kind: "removeMacro", slideIndex: 1, macro: "Louange" }]) as MacroRemoval[];
    const named = song((doc) => (doc.cues[0].completion_target_uuid = { string: change.actionUuid }));
    expect(refusal(() => apply(named, [change]))).toBe("stale");
    const swapped = apply(bytes, plan(bytes, [{ kind: "swapMacro", slideIndex: 1, from: "Louange", to: "Bienvenue" }]));
    expect(refusal(() => apply(swapped, [change]))).toBe("stale");
  });
});

describe("changes chosen together", () => {
  it("refuses changes that need what another changes", () => {
    const bytes = song();
    const refused = (requests: StructureRequest[]) => refusal(() => plan(bytes, requests));
    // Placed beside a slide another change moves or removes.
    expect(refused([{ kind: "moveSlide", slideIndex: 0, beforeSlide: 3 }, { kind: "removeSlide", slideIndex: 3 }])).toBe("conflict");
    expect(refused([{ kind: "duplicateSlide", slideIndex: 0, beforeSlide: 3 }, { kind: "moveSlide", slideIndex: 3, toGroup: 0 }])).toBe("conflict");
    // A slide removed and also copied, or given a macro; one copied and given a macro.
    expect(refused([{ kind: "duplicateSlide", slideIndex: 4 }, { kind: "removeSlide", slideIndex: 4 }])).toBe("conflict");
    expect(refused([{ kind: "addMacro", slideIndex: 5, macro: "Louange" }, { kind: "removeSlide", slideIndex: 5 }])).toBe("conflict");
    expect(refused([{ kind: "addMacro", slideIndex: 5, macro: "Louange" }, { kind: "duplicateSlide", slideIndex: 5 }])).toBe("conflict");
    // A group renamed and dropped.
    expect(refused([{ kind: "moveSlide", slideIndex: 7, toGroup: 1 }, { kind: "renameGroup", groupIndex: 2, name: "Pont" }, { kind: "dropGroup", groupIndex: 2 }])).toBe("conflict");
    // One slide moved twice, or moved and removed.
    expect(refused([{ kind: "moveSlide", slideIndex: 2, toGroup: 0 }, { kind: "removeSlide", slideIndex: 2 }])).toBe("duplicate");
  });

  it("refuses a macro added beside a swap on its slide, and taking out what something else names", () => {
    const bytes = song();
    const refused = (requests: StructureRequest[], with_ = bytes) => refusal(() => plan(with_, requests));
    expect(refused([{ kind: "swapMacro", slideIndex: 2, from: "Louange", to: "Bienvenue" }, { kind: "addMacro", slideIndex: 2, macro: "Bienvenue" }])).toBe("conflict");
    // Another slide's completion goes to the slide to remove.
    const pointed = song((doc) => (doc.cues[0].completion_target_uuid = { string: doc.cues.find((c: any) => c.name === "Gap").uuid.string }));
    expect(refused([{ kind: "removeSlide", slideIndex: 3 }], pointed)).toBe("referenced");
    expect(refused([{ kind: "removeSlide", slideIndex: 4 }], pointed)).toBeUndefined();
  });

  it("refuses at apply time a slide or group something has come to point at since the plan", () => {
    const bytes = song();
    const [remove] = plan(bytes, [{ kind: "removeSlide", slideIndex: 3 }]);
    const gap = structureOf(bytes).slides[3].cueUuid!;
    const pointed = song((doc) => (doc.cues[0].completion_target_uuid = { string: gap }));
    expect(refusal(() => apply(pointed, [remove]))).toBe("stale");
    const pont = "00000000-0000-4000-8000-0000000061ab";
    const empty = (edit?: (doc: any) => void) =>
      song((doc) => {
        doc.cue_groups.push({ group: { uuid: { string: pont }, name: "Pont" }, cue_identifiers: [] });
        edit?.(doc);
      });
    const [drop] = plan(empty(), [{ kind: "dropGroup", groupIndex: 3 }]);
    expect(refusal(() => apply(empty((doc) => (doc.cues[0].completion_target_uuid = { string: pont })), [drop]))).toBe("stale");
    expect(refusal(() => apply(empty(), [drop]))).toBeUndefined();
  });

  it("reads back as shown whichever of them are chosen", () => {
    const bytes = song();
    const changes = plan(bytes, [
      { kind: "moveSlide", slideIndex: 1, beforeSlide: 4 },
      { kind: "duplicateSlide", slideIndex: 6, toGroup: 0 },
      { kind: "removeSlide", slideIndex: 5 },
      { kind: "addMacro", slideIndex: 7, macro: "Bienvenue" },
      { kind: "renameGroup", groupIndex: 1, name: "Refrain" },
      { kind: "swapMacro", slideIndex: 2, from: "Louange", to: "Bienvenue" },
      { kind: "addMacro", slideIndex: 7, macro: "Louange" },
      { kind: "removeMacro", slideIndex: 4, macro: "Louange" },
    ]);
    // Every subset: applyFixes compares the whole structure and every line with what it promised.
    for (let mask = 1; mask < 1 << changes.length; mask++) {
      const chosen = changes.filter((_, i) => mask & (1 << i));
      expect(refusal(() => apply(bytes, chosen)), `changes ${mask.toString(2)}`).toBeUndefined();
    }
    const all = apply(bytes, changes);
    expect(slides(all)).toEqual([
      `${COUPLET}: Clean`,
      `${COUPLET}: Comma`,
      "Refrain: Trailing",
      "Refrain: Gap",
      "Refrain: Leading",
      "Refrain: Doubled",
      "Refrain: Comma",
      "Bridge: Punctuation",
    ]);
  });

  it("refuses a file whose slides moved since the plan", () => {
    const bytes = song();
    const changes = plan(bytes, [{ kind: "moveSlide", slideIndex: 1, beforeSlide: 4 }]);
    const moved = apply(bytes, plan(bytes, [{ kind: "moveSlide", slideIndex: 1, toGroup: 2 }]));
    expect(refusal(() => apply(moved, changes))).toBe("stale");
    const removed = apply(bytes, plan(bytes, [{ kind: "removeSlide", slideIndex: 4 }]));
    expect(refusal(() => apply(removed, changes))).toBe("stale");
  });

  it("refuses to move slides where a slide is in no group or in two", () => {
    const twice = song((doc) => doc.cue_groups[0].cue_identifiers.push(doc.cue_groups[1].cue_identifiers[0]));
    expect(refusal(() => plan(twice, [{ kind: "removeSlide", slideIndex: 0 }]))).toBe("placement");
    const loose = song((doc) => doc.cue_groups[2].cue_identifiers.pop());
    expect(refusal(() => plan(loose, [{ kind: "moveSlide", slideIndex: 0, toGroup: 1 }]))).toBe("placement");
    expect(refusal(() => plan(loose, [{ kind: "dropGroup", groupIndex: 2 }]))).toBe("placement");
    // A rename needs no such thing.
    expect(refusal(() => plan(loose, [{ kind: "renameGroup", groupIndex: 1, name: "Refrain" }]))).toBeUndefined();
  });

  it("refuses a group or slide with no uuid to name it by", () => {
    const nameless = song((doc) => delete doc.cue_groups[2].group.uuid);
    expect(refusal(() => plan(nameless, [{ kind: "moveSlide", slideIndex: 0, toGroup: 2 }]))).toBe("noUuid");
    expect(refusal(() => plan(nameless, [{ kind: "removeSlide", slideIndex: 7 }]))).toBe("noUuid");
  });
});
