import { describe, expect, it } from "vitest";
import type { PresentationStructure, StructureSlide } from "../structure";
import { linkKey, structureChanges } from "../structure-diff";

/**
 * What changed in a presentation's structure between two versions: matched
 * by uuid throughout, so a rename is a rename and a slide moved is one
 * slide, not one gone and another come.
 */

const slide = (cueUuid: string | undefined, groupIndex: number | undefined, macros: [string, boolean][] = []): StructureSlide => ({
  ...(cueUuid && { cueUuid }),
  ...(groupIndex !== undefined && { groupIndex }),
  macros: macros.map(([name, enabled], actionIndex) => ({ actionIndex, uuid: `M-${name}`, name, actionName: name, enabled })),
});

/** A song of two groups, Couplet (slides 1, 2) and Refrain (slide 3, with a macro), and one arrangement. */
const before = (): PresentationStructure => ({
  groups: [
    { uuid: "G1", name: "Couplet", color: { red: 1, green: 0, blue: 0, alpha: 1 }, cues: ["C1", "C2"] },
    { uuid: "G2", name: "Refrain", cues: ["C3"] },
  ],
  slides: [slide("C1", 0), slide("C2", 0), slide("C3", 1, [["Fondu", true]])],
  arrangements: [{ uuid: "A1", name: "Normal", groups: ["G1", "G2", "G1"] }],
});

describe("what changed in a presentation's structure", () => {
  it("is nothing for the same structure, whatever the case of its uuids", () => {
    const after = before();
    after.groups[0].uuid = "g1";
    after.arrangements[0].groups = ["g1", "G2", "g1"];
    expect(structureChanges(before(), after)).toEqual([]);
  });

  it("says a group renamed, recoloured, added or removed, by uuid", () => {
    const after = before();
    after.groups[0] = { ...after.groups[0], name: "Verset", color: { red: 0, green: 0, blue: 1, alpha: 1 } };
    after.groups[1] = { uuid: "G3", name: "Pont", cues: ["C3"] };
    expect(structureChanges(before(), after)).toEqual([
      { kind: "groupRemoved", name: "Refrain" },
      { kind: "groupAdded", name: "Pont" },
      { kind: "groupRenamed", from: "Couplet", to: "Verset" },
      { kind: "groupRecoloured", name: "Verset", from: "rgb(255,0,0)", to: "rgb(0,0,255)" },
      // Its group is a different one now, so the slide moved, though it is still third.
      { kind: "slideMoved", from: { slide: 3, group: "Refrain" }, to: { slide: 3, group: "Pont" } },
    ]);
  });

  it("says a slide added, removed, or moved out of order, and leaves the rest alone", () => {
    const after = before();
    // C2 before C1, C3 gone, C4 new at the end of the Refrain.
    after.groups = [
      { uuid: "G1", name: "Couplet", cues: ["C2", "C1"] },
      { uuid: "G2", name: "Refrain", cues: ["C4"] },
    ];
    after.slides = [slide("C2", 0), slide("C1", 0), slide("C4", 1)];
    const changes = structureChanges(before(), after).filter((c) => c.kind.startsWith("slide"));
    expect(changes).toEqual([
      { kind: "slideRemoved", at: { slide: 3, group: "Refrain" } },
      { kind: "slideAdded", at: { slide: 3, group: "Refrain" } },
      // One of the two is the one that moved: the longest run kept in order stays.
      { kind: "slideMoved", from: { slide: 1, group: "Couplet" }, to: { slide: 2, group: "Couplet" } },
    ]);
  });

  it("says a macro added, removed, or switched on or off on a slide, where the slide is now", () => {
    const after = before();
    after.slides = [slide("C1", 0, [["Noir", true]]), slide("C2", 0), slide("C3", 1, [["Fondu", false]])];
    const at1 = { slide: 1, group: "Couplet" };
    expect(structureChanges(before(), after)).toEqual([
      { kind: "macroAdded", at: at1, macro: "Noir" },
      { kind: "macroSwitched", at: { slide: 3, group: "Refrain" }, macro: "Fondu", on: false },
    ]);
    expect(structureChanges(after, before())).toContainEqual({ kind: "macroRemoved", at: at1, macro: "Noir" });
  });

  it("says one of two of the same macro on a slide taken away", () => {
    const twice = before();
    twice.slides[2] = slide("C3", 1, [["Fondu", true], ["Fondu", true]]);
    expect(structureChanges(twice, before())).toEqual([
      { kind: "macroRemoved", at: { slide: 3, group: "Refrain" }, macro: "Fondu" },
    ]);
  });

  it("says the groups reordered, an empty one moved included, and nothing for the same order", () => {
    const withEmpty = before();
    withEmpty.groups.push({ uuid: "G3", name: "Pont", cues: [] });
    const moved = before();
    moved.groups = [{ uuid: "G3", name: "Pont", cues: [] }, ...moved.groups];
    // Slides point at their group by its place, which moved with it.
    moved.slides = moved.slides.map((s) => ({ ...s, groupIndex: s.groupIndex! + 1 }));
    expect(structureChanges(withEmpty, moved)).toEqual([
      { kind: "groupsReordered", from: ["Couplet", "Refrain", "Pont"], to: ["Pont", "Couplet", "Refrain"] },
    ]);
    expect(structureChanges(withEmpty, withEmpty)).toEqual([]);
  });

  it("says a group tied to another configured group, whatever the case of the uuid", () => {
    const tied = before();
    tied.groups[1] = { ...tied.groups[1], link: { uuid: "CFG-1", name: "Chorus" } };
    const sameTie = before();
    sameTie.groups[1] = { ...sameTie.groups[1], link: { uuid: "cfg-1", name: "Chorus" } };
    expect(structureChanges(tied, sameTie)).toEqual([]);
    expect(structureChanges(before(), tied)).toEqual([{ kind: "groupRelinked", name: "Refrain", from: "", to: "Chorus" }]);
    const other = before();
    other.groups[1] = { ...other.groups[1], link: { uuid: "CFG-2" } };
    expect(structureChanges(tied, other)).toEqual([{ kind: "groupRelinked", name: "Refrain", from: "Chorus", to: "CFG-2" }]);
  });

  it("says a slide's macros run in another order", () => {
    const two = before();
    two.slides[2] = slide("C3", 1, [["Fondu", true], ["Noir", true]]);
    const swapped = before();
    swapped.slides[2] = slide("C3", 1, [["Noir", true], ["Fondu", true]]);
    expect(structureChanges(two, swapped)).toEqual([
      { kind: "macrosReordered", at: { slide: 3, group: "Refrain" }, from: ["Fondu", "Noir"], to: ["Noir", "Fondu"] },
    ]);
  });

  it("says an arrangement added, removed, renamed or reordered, by its groups' names", () => {
    const after = before();
    after.arrangements = [
      { uuid: "A1", name: "Dimanche", groups: ["G2", "G1"] },
      { uuid: "A2", name: "Court", groups: ["G1"] },
    ];
    expect(structureChanges(before(), after)).toEqual([
      { kind: "arrangementAdded", name: "Court" },
      { kind: "arrangementRenamed", from: "Normal", to: "Dimanche" },
      { kind: "arrangementChanged", name: "Dimanche", from: ["Couplet", "Refrain", "Couplet"], to: ["Refrain", "Couplet"] },
    ]);
    expect(structureChanges(after, before())).toContainEqual({ kind: "arrangementRemoved", name: "Court" });
  });

  it("matches what has no uuid by its name, and a slide with none by its place", () => {
    const plain: PresentationStructure = {
      groups: [{ name: "Couplet", cues: [undefined] }],
      slides: [slide(undefined, 0, [["Fondu", true]])],
      arrangements: [{ name: "Normal", groups: [undefined] }],
    };
    expect(structureChanges(plain, plain)).toEqual([]);
    const renamed = { ...plain, groups: [{ name: "Verset", cues: [undefined] }] };
    expect(structureChanges(plain, renamed)).toEqual([
      { kind: "groupRemoved", name: "Couplet" },
      { kind: "groupAdded", name: "Verset" },
      { kind: "slideMoved", from: { slide: 1, group: "Couplet" }, to: { slide: 1, group: "Verset" } },
    ]);
    const ungrouped = { ...plain, slides: [slide(undefined, undefined)] };
    expect(structureChanges(plain, ungrouped)).toContainEqual({
      kind: "slideMoved",
      from: { slide: 1, group: "Couplet" },
      to: { slide: 1, group: "" },
    });
  });
});

describe("a group's tie to a configured group, as compared", () => {
  it("is its uuid, whatever its case, and its name, each empty where it records none", () => {
    expect(linkKey(undefined)).toBe("");
    expect(linkKey({ uuid: "AB-C", name: "Refrain" })).toBe("ab-c Refrain");
    expect(linkKey({ name: "Refrain" })).toBe(" Refrain");
    expect(linkKey({ uuid: "AB-C" })).toBe("ab-c ");
  });
});
