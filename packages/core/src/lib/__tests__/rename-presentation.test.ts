import { afterEach, describe, expect, it, vi } from "vitest";
import { applyFixes, FixError, planLineEdits } from "../fixes";
import { decodePresentation, readPresentation } from "../presentation";
import { readStructure, StructureError, type PresentationRename, type StructureRequest } from "../structure";
import { planStructure } from "../structure-plan";
import { isFileName } from "../edit-kinds/rename-presentation";
import { wordsFor } from "../change-words";
import { syntheticBridgeSong, syntheticTextPresentation } from "./synthetic";
import { kindOf } from "../edit";

/**
 * A presentation renamed, in a `.pro` file: the name it holds inside set
 * to the new one and nothing else changed, read back whole; the file's path
 * is `packages/node`'s. Refused for a name no file could have on macOS or
 * Windows, a change of case alone, and beside another change.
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

const named = syntheticBridgeSong();
const unnamed = syntheticTextPresentation("");
const FILE = { name: "Bridge Song", extension: ".pro" };

const rename = (name: string, bytes = named, more: StructureRequest[] = []) =>
  planStructure(decodePresentation(bytes), [{ kind: "renamePresentation", name }, ...more], {}, FILE) as PresentationRename[];

const structureRefusal = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof StructureError) return e.reason;
    throw e;
  }
  return undefined;
};

const describeChange = (lang: "en" | "fr", change: Parameters<ReturnType<typeof wordsFor>["describeChange"]>[0]) => wordsFor(lang).describeChange(change);

const fixRefusal = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof FixError) return e.reason;
    throw e;
  }
  return undefined;
};

describe("a file's name", () => {
  it("is kept as given wherever both macOS and Windows take it", () => {
    for (const name of ["zz delete - Amazing Grace", "Ô Dieu (2)", "Psaume 23 · v2", "a.b", "Chant d’été", "x".repeat(251)]) {
      expect(isFileName(name, ".pro"), name).toBe(true);
    }
  });

  it("is refused where either would not take it, or no listing would show it", () => {
    const refused = ["", "   ", "a/b", "a\\b", "a:b", "a<b", "a>b", 'a"b', "a|b", "a?b", "a*b", "a\tb", "a\nb", "a\u0007b", " lead", "trail ", "end.", ".hidden", "CON", "nul", "com1", "LPT9.v2", "x".repeat(252)];
    for (const name of refused) expect(isFileName(name, ".pro"), JSON.stringify(name)).toBe(false);
  });

  it("is measured in bytes however its accents are composed", () => {
    // 125 é: 250 bytes composed, 375 decomposed, as macOS keeps them.
    expect(isFileName("é".repeat(125), ".pro")).toBe(false);
    expect(isFileName("é".repeat(83), ".pro")).toBe(true);
  });
});

describe("renaming a presentation", () => {
  it("is planned from the file's name and the name it holds", () => {
    const [change] = rename("zz delete - Bridge Song");
    expect(change).toEqual({ kind: "renamePresentation", before: "Bridge Song", after: "zz delete - Bridge Song", inner: "Macro Song" });
    expect(rename("New Song", unnamed)[0]).toEqual({ kind: "renamePresentation", before: "Bridge Song", after: "New Song" });
  });

  it("carries the copy kept and the rules' exceptions, said and never written", () => {
    const [change] = planStructure(decodePresentation(named), [{ kind: "renamePresentation", name: "x Bridge Song", kept: "Chants/Bridge Song", exceptions: ["group-order"] }], {}, FILE);
    expect(change).toMatchObject({ kept: "Chants/Bridge Song", exceptions: ["group-order"] });
    const said = describeChange("en", kindOf(change).view(1, change as never));
    expect(said.summary).toBe(
      "Presentation renamed: “Bridge Song” → “x Bridge Song”, its file in the same library. The name it holds inside, “Macro Song”, becomes “x Bridge Song” too. " +
        "A copy of the same song, “Chants/Bridge Song”, is kept as it is. The team's rules have an exception naming it by the name it has now (“group-order”), which will no longer match it."
    );
    expect(describeChange("fr", kindOf(change).view(1, change as never)).summary).toMatch(/^Présentation renommée : «.Bridge Song.» → «.x Bridge Song.»/);
  });

  it("is refused for a bad name, the same name, a change of case, no file, or beside another change", () => {
    expect(structureRefusal(() => rename("a/b"))).toBe("badFileName");
    expect(structureRefusal(() => rename("Bridge Song"))).toBe("unchanged");
    expect(structureRefusal(() => rename("bridge song"))).toBe("caseOnly");
    expect(structureRefusal(() => rename("Bridge Sóng".normalize("NFC")))).toBeUndefined();
    expect(structureRefusal(() => planStructure(decodePresentation(named), [{ kind: "renamePresentation", name: "x" }], {}))).toBe("noFile");
    expect(structureRefusal(() => rename("x", named, [{ kind: "removeSlide", slideIndex: 1 }]))).toBe("renameAlone");
    expect(structureRefusal(() => rename("x", named, [{ kind: "renamePresentation", name: "y" }]))).toBe("duplicate");
  });

  it("writes the name it holds and nothing else, its slides and structure as they were", () => {
    const changes = rename("zz delete - Bridge Song");
    const written = decodePresentation(applyFixes(named, changes)) as any;
    expect(written.name).toBe("zz delete - Bridge Song");
    const before = decodePresentation(named);
    expect(readStructure(written)).toEqual(readStructure(before));
    expect(readPresentation(written).textBoxes.map((b) => b.lines.map((l) => l.text))).toEqual(readPresentation(before).textBoxes.map((b) => b.lines.map((l) => l.text)));
  });

  it("writes a file that holds no name as it was, giving it none", () => {
    const written = decodePresentation(applyFixes(unnamed, rename("New Song", unnamed))) as any;
    expect(written.name ?? "").toBe("");
  });

  it("refuses anything changed outside the name, and a name read back otherwise", () => {
    const changes = rename("zz delete - Bridge Song");
    tamper.next = (doc) => (doc.cues[0].completion_time = 4);
    expect(fixRefusal(() => applyFixes(named, changes))).toBe("verifyFailed");
    tamper.next = (doc) => (doc.name = "Something else");
    expect(fixRefusal(() => applyFixes(named, changes))).toBe("verifyFailed");
    // A file holding no name may not be given one.
    tamper.next = (doc) => (doc.name = "New Song");
    expect(fixRefusal(() => applyFixes(unnamed, rename("New Song", unnamed)))).toBe("verifyFailed");
  });

  it("refuses a file whose name inside changed since it was planned", () => {
    const changes = rename("zz delete - Bridge Song");
    expect(fixRefusal(() => applyFixes(syntheticTextPresentation("Other"), changes))).toBe("stale");
  });

  it("is written alone: never with a line of text", () => {
    const line = planLineEdits(readPresentation(decodePresentation(named)), [{ boxIndex: 0, lineIndex: 0, text: "A changed line" }]);
    expect(fixRefusal(() => applyFixes(named, [...line, ...rename("x")]))).toBe("renameAlone");
  });

  it("is never written into a ProPresenter 22 document", () => {
    expect(kindOf(rename("x")[0]).slides(rename("x")[0])).toEqual([]);
    expect(() => kindOf(rename("x")[0]).toLoro(rename("x")[0], {} as never)).toThrow(FixError);
  });
});
