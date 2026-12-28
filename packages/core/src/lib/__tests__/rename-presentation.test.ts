import type { MarkedSet } from "../marked-set";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applyFixes, FixError, planLineEdits } from "../fixes";
import { decodePresentation, readPresentation } from "../presentation";
import { readStructure, StructureError, type PresentationRename, type StructureRequest } from "../structure";
import { planStructure } from "../structure-plan";
import { databaseName, formShown, isFileName } from "../edit-kinds/rename-presentation";
import { wordsFor } from "../change-words";
import { syntheticBridgeSong, syntheticTextPresentation } from "./synthetic";
import { kindOf } from "../edit";

/**
 * A presentation renamed, in a `.pro` file: nothing it holds changed, the
 * name inside included, as ProPresenter renames one, read back whole; the
 * file's path is `packages/node`'s. Refused for a name no file could have on macOS or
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
    // The ohm sign, 3 bytes as typed, is Ω (2 bytes) once composed either way: the file is made as typed.
    expect(isFileName("\u2126".repeat(85), ".pro")).toBe(false);
    expect(isFileName("\u2126".repeat(83), ".pro")).toBe(true);
  });
});

describe("renaming a presentation", () => {
  it("is planned from the file's name alone", () => {
    const [change] = rename("zz delete - Bridge Song");
    expect(change).toEqual({ kind: "renamePresentation", before: "Bridge Song", after: "zz delete - Bridge Song" });
    expect(rename("New Song", unnamed)[0]).toEqual({ kind: "renamePresentation", before: "Bridge Song", after: "New Song" });
  });

  it("names a file decomposed where it is to be, as ProPresenter names one on a Mac, and as given elsewhere", () => {
    const typed = "Gr\u00e2ce";
    const onAMac = planStructure(decodePresentation(named), [{ kind: "renamePresentation", name: typed }], {}, { ...FILE, fileNameForm: "NFD" }) as PresentationRename[];
    expect(onAMac[0]!.after).toBe(typed.normalize("NFD"));
    expect(onAMac[0]!.after).not.toBe(typed);
    expect(rename(typed)[0]!.after).toBe(typed);
  });

  it("carries its duplicate set and the rules' exceptions, said and never written", () => {
    const set: MarkedSet = {
      copies: [
        { name: "Bridge Song", library: "Chants", likeness: "kept" },
        { name: "Bridge Song 2", library: "Chants", likeness: "variant", similarity: 0.82, groups: { extra: ["Verse 3", "Verse 3"], missing: [], changed: ["Chorus"], order: true }, onlyHere: ["A line only here"], self: true },
        { name: "Bridge Song copy", library: "Archive", likeness: "sameWords", differs: ["lineBreaks", "macros"] },
        { name: "Bridge Song old", likeness: "identical", playlists: ["Sunday"] },
        { name: "zz Bridge Song", library: "Chants", likeness: "reordered", similarity: 0.9, alreadyMarked: true },
      ],
    };
    const [change] = planStructure(decodePresentation(named), [{ kind: "renamePresentation", name: "x Bridge Song", set, exceptions: ["group-order"] }], {}, FILE);
    expect(change).toMatchObject({ set, exceptions: ["group-order"] });
    const said = describeChange("en", kindOf(change).view(1, change as never));
    expect(said.summary).toBe(
      "Presentation renamed: “Bridge Song” → “x Bridge Song”, its file in the same library. Only its file is renamed: any name it holds inside stays as it is, as ProPresenter leaves it. " +
        "The copy kept is “Bridge Song” in Chants; against it, this one is 82% alike; only here: “Verse 3”; reworded: “Chorus”; groups in another order. " +
        "The team's rules have an exception naming it by the name it has now (“group-order”), which will no longer match it."
    );
    expect(said.details).toEqual([
      "“Bridge Song” in Chants: kept, not renamed.",
      "“Bridge Song 2” in Chants, this one: 82% alike; only here: “Verse 3”; reworded: “Chorus”; groups in another order.",
      "“Bridge Song copy” in Archive: the same words, differing in line breaks and macros; renamed by its own change.",
      "“Bridge Song old”: the same in text, groups and macros (fonts and backgrounds not compared); won't be renamed: used in playlist “Sunday”.",
      "“zz Bridge Song” in Chants: 90% alike: the same groups, in another order; already carries the mark, so not renamed again.",
      "Lines only in this copy: “A line only here”.",
    ]);
    const fr = describeChange("fr", kindOf(change).view(1, change as never));
    expect(fr.summary).toMatch(/^Présentation renommée : «.Bridge Song.» → «.x Bridge Song.»/);
    expect(fr.summary).toContain("La copie gardée est «\u202fBridge Song\u202f» dans Chants\u202f; par rapport à elle, celle-ci est semblable à 82\u202f%");
    expect(fr.details![3]).toBe("«\u202fBridge Song old\u202f»\u202f: identique en texte, groupes et macros (polices et arrière-plans non comparés)\u202f; ne sera pas renommée\u202f: utilisée dans la liste «\u202fSunday\u202f».");
  });

  it("says a change of whitespace alone as a change, its spaces made visible as a line's are", () => {
    const [change] = planStructure(decodePresentation(named), [{ kind: "renamePresentation", name: "Bridge  Song" }], {}, FILE);
    const said = describeChange("en", kindOf(change).view(1, change as never)).summary;
    expect(said).toMatch(/^Presentation renamed: “Bridge Song” → “Bridge··Song”/);
    expect(describeChange("fr", kindOf(change).view(1, change as never)).summary).toContain("Bridge··Song");
  });

  it("says a ProPresenter 22 workspace's rename without a file, which that workspace does not keep", () => {
    const [change] = planStructure(decodePresentation(named), [{ kind: "renamePresentation", name: "Grace" }], {}, { ...FILE, database: true });
    expect(change).toMatchObject({ database: true });
    const view = kindOf(change).view(1, change as never);
    expect(describeChange("en", view).summary).toBe(
      "Presentation renamed: “Bridge Song” → “Grace”, in the same library. Only its name in the workspace changes: nothing it holds does, as ProPresenter leaves it."
    );
    expect(describeChange("fr", view).summary).toMatch(
      /^Présentation renommée : «.Bridge Song.» → «.Grace.», dans la même bibliothèque\. Seul son nom dans l’espace de travail change : rien de ce qu’elle contient ne change, comme ProPresenter le laisse\.$/
    );
    // A folder's says its file, as before.
    const [inAFolder] = rename("Grace");
    expect(inAFolder.database).toBeUndefined();
    expect(describeChange("en", kindOf(inAFolder).view(1, inAFolder as never)).summary).toContain("its file in the same library");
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

  it("writes nothing it holds otherwise, the name inside left as it was, as ProPresenter 20 leaves it", () => {
    const changes = rename("zz delete - Bridge Song");
    const written = decodePresentation(applyFixes(named, changes)) as any;
    // Rewritten, with the playlists' entries following the file, ProPresenter 20 listed the song twice in its library.
    expect(written.name).toBe("Macro Song");
    expect(applyFixes(named, changes)).toEqual(named);
    const before = decodePresentation(named);
    expect(readStructure(written)).toEqual(readStructure(before));
    expect(readPresentation(written).textBoxes.map((b) => b.lines.map((l) => l.text))).toEqual(readPresentation(before).textBoxes.map((b) => b.lines.map((l) => l.text)));
  });

  it("writes a file that holds no name as it was, giving it none", () => {
    const written = decodePresentation(applyFixes(unnamed, rename("New Song", unnamed))) as any;
    expect(written.name ?? "").toBe("");
  });

  it("refuses anything changed, the name inside above all", () => {
    const changes = rename("zz delete - Bridge Song");
    tamper.next = (doc) => (doc.cues[0].completion_time = 4);
    expect(fixRefusal(() => applyFixes(named, changes))).toBe("verifyFailed");
    tamper.next = (doc) => (doc.name = "zz delete - Bridge Song");
    expect(fixRefusal(() => applyFixes(named, changes))).toBe("verifyFailed");
    // A file holding no name may not be given one.
    tamper.next = (doc) => (doc.name = "New Song");
    expect(fixRefusal(() => applyFixes(unnamed, rename("New Song", unnamed)))).toBe("verifyFailed");
  });

  it("renames a file whose name inside changed since it was planned, leaving that name as it now is", () => {
    const other = syntheticTextPresentation("Other");
    expect(decodePresentation(applyFixes(other, rename("zz delete - Bridge Song"))).name).toBe("Other");
  });

  it("is written alone: never with a line of text", () => {
    const line = planLineEdits(readPresentation(decodePresentation(named)), [{ boxIndex: 0, lineIndex: 0, text: "A changed line" }]);
    expect(fixRefusal(() => applyFixes(named, [...line, ...rename("x")]))).toBe("renameAlone");
  });

  it("is never written into a ProPresenter 22 document: its name there is its row's path", () => {
    expect(kindOf(rename("x")[0]).slides(rename("x")[0])).toEqual([]);
    expect(kindOf(rename("x")[0]).toLoro(rename("x")[0], {} as never)).toEqual({ values: [], ops: [] });
  });

  it("keeps the form an old name in a ProPresenter 22 workspace shows, and refuses one that cannot be told", () => {
    expect(databaseName("Éloge".normalize("NFD"), "Été")).toBe("Été".normalize("NFD"));
    expect(databaseName("Éloge".normalize("NFC"), "Été".normalize("NFD"))).toBe("Été".normalize("NFC"));
    expect(databaseName("Song", "Grace")).toBe("Grace");
    expect(databaseName("Song", "Été")).toBeUndefined();
    // Where the old name says nothing, the form the workspace keeps its paths in; the old name's own first.
    expect(databaseName("Song", "Été", "NFD")).toBe("Été".normalize("NFD"));
    expect(databaseName("Song", "Été", "NFC")).toBe("Été".normalize("NFC"));
    expect(databaseName("Éloge".normalize("NFC"), "Été", "NFD")).toBe("Été".normalize("NFC"));
    expect(databaseName("Song", "Grace", "NFD")).toBe("Grace");
  });

  it("tells the form a text shows", () => {
    expect(["Song", "Été".normalize("NFC"), "Été".normalize("NFD"), `${"É".normalize("NFC")}${"é".normalize("NFD")}`].map(formShown)).toEqual([undefined, "NFC", "NFD", "mixed"]);
  });
});
