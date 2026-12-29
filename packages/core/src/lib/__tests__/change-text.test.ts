import { describe, expect, it } from "vitest";
import { showChanges, type ChangeOnSlides } from "../change-view";
import { changesAsText, marksExplained, type Mark } from "../change-text";
import { wordsFor } from "../change-words";
import type { ContextSlide } from "../slide-context";

const slide = (slideIndex: number, lines: string[], groupName = "Verse", macros: ContextSlide["macros"] = []): ContextSlide => ({
  slideIndex,
  groupName,
  macros,
  lines: lines.map((text, lineIndex) => ({ boxIndex: 0, lineIndex, text })),
});

const context = [slide(0, ["a"]), slide(1, ["b"], "Verse", [{ name: "Louange", enabled: true }]), slide(2, ["c"], "Chorus"), slide(3, ["d"], "Chorus")];

/** The text of a plan's one file, and the marks it used. */
function text(changes: ChangeOnSlides[], radius = 1) {
  const used = new Set<Mark>();
  const out = changesAsText(wordsFor("en"), { name: "Song", changes: changes.map((c) => c.change), shown: showChanges(changes, context, radius) }, used);
  return { out, used };
}

describe("a structural change among the slides, as plain text", () => {
  it("marks a slide moved where it is and where it goes, and a macro swapped and added in the heading", () => {
    const { out, used } = text([
      { change: { n: 1, kind: "moveSlide", slideIndex: 0, from: { groupIndex: 0, group: "Verse", beforeSlide: 1 }, to: { groupIndex: 1, group: "Chorus", beforeSlide: 3 } }, slides: [0, 3] },
      { change: { n: 2, kind: "swapMacro", slideIndex: 1, macroIndex: 0, group: "Verse", before: "Louange", after: "Bienvenue" }, slides: [1] },
      { change: { n: 3, kind: "addMacro", slideIndex: 1, group: "Verse", macro: "Lumières", like: 1 }, slides: [1] },
    ]);
    expect(out.get(1)!.description.split("\n\n").slice(1)).toEqual([
      [
        "Slides 1–4:",
        "• > 1 [Verse] ⟦1: moves to “Chorus”⟧: a",
        "• > 2 [Verse] (⟦2: Louange⟧, ⟦3: + Lumières⟧): b",
        "• 3 [Chorus]: c",
        "• > 4 [Chorus] ⟦1: slide 1 goes before this⟧: d",
      ].join("\n"),
    ]);
    expect(out.get(2)!.description.endsWith("Slides 1–4: shown under change 1.")).toBe(true);
    expect([...used].sort()).toEqual(["head", "holds", "macroAdded", "note"]);
  });

  it("explains only the marks used, in the reader's language", () => {
    expect(marksExplained(wordsFor("en"), new Set<Mark>(["changed"]))).toBe("Marks:\n• ⟦n: …⟧ the line edited in change n");
    expect(marksExplained(wordsFor("fr"), new Set<Mark>(["changed"]))).toBe("Repères\u202f:\n• ⟦n: …⟧ la ligne modifiée par la modification n");
    expect(marksExplained(wordsFor("en"), new Set())).toBe("");
  });

  it("says a line marked blank, and a box's lines joined, only when they are", () => {
    const { used } = text([
      { change: { n: 1, kind: "line", slideIndex: 2, group: "Chorus", boxIndex: 0, lineIndex: 0, before: "c", after: "C" }, slides: [2] },
    ], 0);
    expect([...used]).toEqual(["changed"]);
  });

  it("puts a line's word diff after its two readings, ended before the slides, and explains a marked space only where one is drawn", () => {
    const line = (before: string, after: string) => text([{ change: { n: 1, kind: "line", slideIndex: 2, group: "Chorus", boxIndex: 0, lineIndex: 0, before, after }, slides: [2] }], 0);
    const word = line("Above", "Above it");
    expect(word.out.get(1)!.description.split("\n\n")[0]).toBe("“Above” → “Above it” (Above{+ it+}).");
    expect(word.used.has("diff") && !word.used.has("space")).toBe(true);
    const space = line("a  b", "a b");
    expect(space.out.get(1)!.description.split("\n\n")[0]).toContain("·");
    expect(marksExplained(wordsFor("en"), space.used)).toContain("· a space that matters");
  });

  it("shows the whitespace a group's rename changes, as a presentation's does", () => {
    const { out, used } = text([{ change: { n: 1, kind: "renameGroup", groupIndex: 0, slides: [0], before: { name: "Verse 1", color: "none" }, after: { name: "Verse  1", color: "none" } }, slides: [0] }], 0);
    expect(out.get(1)!.description).toContain("Group renamed: “Verse 1” → “Verse··1”.");
    expect(used.has("space")).toBe(true);
  });
});

describe("a structural change in words", () => {
  const empty = (groupIndex: number) => ({ n: groupIndex + 1, kind: "dropGroup" as const, groupIndex, name: "Verse", slides: [], arrangements: [] });

  it("tells apart two groups of one name by their place, an empty one having no slides to tell it by", () => {
    const en = wordsFor("en");
    expect([en.changeWhere(empty(1)), en.changeWhere(empty(4))]).toEqual(["group 2 “Verse”", "group 5 “Verse”"]);
    expect(wordsFor("fr").changeWhere(empty(1))).toBe("groupe 2 « Verse »");
  });

  it("says a group with no colour in the reader's language, and a colour as it is", () => {
    const rename = {
      n: 1,
      kind: "renameGroup" as const,
      groupIndex: 0,
      slides: [0],
      before: { name: "Verse", color: "none" },
      after: { name: "Couplet", color: "rgb(255, 0, 0)" },
      recolored: {},
    };
    expect(wordsFor("fr").describeChange(rename).summary).toContain("Couleur : aucune → rgb(255, 0, 0), comme dans le groupe configuré.");
    expect(wordsFor("en").describeChange(rename).summary).toContain("Colour: none → rgb(255, 0, 0), as the configured group has it.");
  });
});
