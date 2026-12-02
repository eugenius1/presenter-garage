import { describe, expect, it } from "vitest";
import { decodeGroupsDocument, decodeMacrosDocument, readGroups, readMacros } from "../configuration";
import { applyFixes, FixError, planLineEdits } from "../fixes";
import { decodePresentation, readPresentation, textBoxRanges } from "../presentation";
import { readStructure, StructureError, type SlideAdd, type StructureConfiguration, type StructureRequest } from "../structure";
import { planStructure } from "../structure-plan";
import { capsByLine, syntheticBridgeSong, syntheticGroupsFile, syntheticMacrosFile, withAttributes } from "./synthetic";

/**
 * A new slide with its own words, in a `.pro` file: a copy of a slide the
 * song has, its first text box reading the words given, everything else as
 * its template's. The workspace half is in `packages/core`'s
 * `workspace-copy.test.ts` and `packages/node`'s `workspace-slides.test.ts`.
 */

const config: StructureConfiguration = {
  groups: readGroups(decodeGroupsDocument(syntheticGroupsFile())),
  macros: readMacros(decodeMacrosDocument(syntheticMacrosFile())),
};

/** The bridge song with All Caps over each line of its first slide's box, one range to a line. */
const song = () => withAttributes(syntheticBridgeSong(), { 0: capsByLine(["A tidy line", "And another"]) });
const plan = (bytes: Uint8Array, requests: StructureRequest[]) => planStructure(decodePresentation(bytes), requests, config);
const read = (bytes: Uint8Array) => readPresentation(decodePresentation(bytes));
const texts = (bytes: Uint8Array) => {
  const doc = read(bytes);
  return doc.slides.map((_, i) => doc.textBoxes.filter((b) => b.slideIndex === i).flatMap((b) => b.lines.map((l) => l.text)));
};
/** A slide's first box as ProPresenter shows it: every character a capitalization covers in capitals. */
function shown(bytes: Uint8Array, slideIndex: number): string[] {
  const box = read(bytes).textBoxes.find((b) => b.slideIndex === slideIndex)!;
  const text = box.lines.map((l) => l.text).join("\n");
  const caps = textBoxRanges(decodePresentation(bytes)).get(box.boxIndex)!.filter((r) => r.caps);
  return [...text].map((c, i) => (caps.some((r) => r.start <= i && i < r.end) ? c.toUpperCase() : c)).join("").split("\n");
}
const refusal = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof StructureError || e instanceof FixError) return e.reason;
    throw e;
  }
  return undefined;
};

describe("a new slide with its own words", () => {
  it("is made from another, right after it, reading its words with its template's macros, the template as it was", () => {
    const bytes = song();
    const [change] = plan(bytes, [{ kind: "addSlide", like: 3, lines: ["New words", "On two lines", "And a third"] }]) as SlideAdd[];
    expect(change).toMatchObject({ kind: "addSlide", template: { slideIndex: 3 }, to: { groupName: "Chorus", afterSlide: 3 } });
    const after = applyFixes(bytes, [], [change]);
    const was = texts(bytes);
    expect(texts(after)).toEqual([...was.slice(0, 4), ["New words", "On two lines", "And a third"], ...was.slice(4)]);
    const structure = readStructure(decodePresentation(after));
    expect(structure.slides[4].cueUuid).toBe(change.uuids[0][1]);
    expect(structure.slides[4].macros.map((m) => m.name)).toEqual(structure.slides[3].macros.map((m) => m.name));
  });

  it("keeps its template's capitals on every line it has, fewer lines or more", () => {
    const bytes = song();
    expect(shown(bytes, 0)).toEqual(["A TIDY LINE", "AND ANOTHER"]);
    const fewer = applyFixes(bytes, [], plan(bytes, [{ kind: "addSlide", like: 0, lines: ["Just one"] }]));
    expect(shown(fewer, 1)).toEqual(["JUST ONE"]);
    const more = applyFixes(bytes, [], plan(bytes, [{ kind: "addSlide", like: 0, lines: ["One", "Two", "Three"] }]));
    expect(shown(more, 1)).toEqual(["ONE", "TWO", "THREE"]);
    expect(shown(more, 0)).toEqual(["A TIDY LINE", "AND ANOTHER"]);
  });

  it("goes into another group before a slide there, beside a line edited on its template", () => {
    const bytes = song();
    const changes = plan(bytes, [{ kind: "addSlide", like: 0, lines: ["Bridged"], beforeSlide: 7 }]);
    const fixes = planLineEdits(read(bytes), [{ boxIndex: 0, lineIndex: 0, text: "A tidier line" }]);
    const after = applyFixes(bytes, fixes, changes);
    const now = read(after);
    expect(now.slides.map((s) => s.groupName).slice(-2)).toEqual(["Bridge", "Bridge"]);
    expect(texts(after)[7]).toEqual(["Bridged"]);
    expect(texts(after)[0]).toEqual(["A tidier line", "And another"]);
  });

  it("refuses no words, a line holding a break, and a template removed in the same plan", () => {
    expect(refusal(() => plan(song(), [{ kind: "addSlide", like: 0, lines: [] }]))).toBe("badText");
    expect(refusal(() => plan(song(), [{ kind: "addSlide", like: 0, lines: ["one\ntwo"] }]))).toBe("badText");
    expect(refusal(() => plan(song(), [{ kind: "addSlide", like: 99, lines: ["x"] }]))).toBe("noSuchSlide");
    // Words the box cannot be made to read as a text edit would: an empty line added after its last, which reads back as none.
    expect(refusal(() => plan(song(), [{ kind: "addSlide", like: 0, lines: ["A tidy line", "And another", ""] }]))).toBe("slideText");
    expect(refusal(() => plan(song(), [{ kind: "addSlide", like: 3, lines: ["x"] }, { kind: "removeSlide", slideIndex: 3 }]))).toBe("conflict");
    // A new slide takes the macros its template triggers, which it may have been chosen for: none swapped under it.
    const swap = { kind: "swapMacro", slideIndex: 3, from: "Louange", to: "Bienvenue" } as const;
    expect(refusal(() => plan(song(), [{ kind: "addSlide", like: 3, lines: ["x"] }, swap]))).toBe("conflict");
    expect(refusal(() => plan(song(), [swap, { kind: "addSlide", like: 4, lines: ["x"] }]))).toBeUndefined();
  });

  it("writes nothing when its template's box changed since the plan", () => {
    const bytes = song();
    const changes = plan(bytes, [{ kind: "addSlide", like: 0, lines: ["x"] }]);
    const edited = applyFixes(bytes, planLineEdits(read(bytes), [{ boxIndex: 0, lineIndex: 1, text: "Changed meanwhile" }]));
    expect(refusal(() => applyFixes(edited, [], changes))).toBe("stale");
  });
});
