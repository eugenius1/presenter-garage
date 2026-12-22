import { afterEach, describe, expect, it, vi } from "vitest";
import { applyFixes, FixError, planLineEdits } from "../fixes";
import { decodePresentation, readPresentation } from "../presentation";
import { StructureError, type PresentationMove, type StructureRequest } from "../structure";
import { planStructure } from "../structure-plan";
import { wordsFor } from "../change-words";
import { kindOf } from "../edit";
import { syntheticBridgeSong } from "./synthetic";

/**
 * A presentation moved into another library, in a `.pro` file: nothing it
 * holds changes, the name inside included, so the whole message reads back
 * as it was; the file's path is `packages/node`'s. Refused for a file in no
 * library, the library it is in, a name that is not one folder's, and beside
 * another change.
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

const song = syntheticBridgeSong();
const FILE = { name: "Bridge Song", extension: ".pro", library: "Default" };

const move = (library: string, more: StructureRequest[] = [], file: Parameters<typeof planStructure>[3] = FILE) =>
  planStructure(decodePresentation(song), [{ kind: "movePresentation", library }, ...more], {}, file) as PresentationMove[];

const refusal = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof StructureError || e instanceof FixError) return e.reason;
    throw e;
  }
  return undefined;
};

describe("moving a presentation to another library", () => {
  it("is planned from the file's name and library, and the library named", () => {
    expect(move("Archive")).toEqual([{ kind: "movePresentation", name: "Bridge Song", before: "Default", after: "Archive" }]);
  });

  it("is said with its library as it is and as it would be, and the rules' exceptions it stops or starts matching", () => {
    const [change] = planStructure(
      decodePresentation(song),
      [{ kind: "movePresentation", library: "Archive", exceptions: ["group-order"], exceptionsThere: ["macros"] }],
      {},
      FILE
    );
    const view = kindOf(change).view(1, change as never);
    expect(view).toEqual({ n: 1, kind: "movePresentation", name: "Bridge Song", before: "Default", after: "Archive", exceptions: ["group-order"], exceptionsThere: ["macros"] });
    expect(wordsFor("en").describeChange(view)).toEqual({
      summary:
        "Presentation moved: from library “Default” to library “Archive”. Only its file moves, under the same name; nothing it holds changes. " +
        "The team's rules have an exception naming it in “Default” (“group-order”), which will no longer match it. " +
        "The team's rules have an exception naming it in “Archive” (“macros”), which will match it there.",
    });
    expect(wordsFor("en").changeWhere(view)).toBe("its library");
    // Said under the presentation's own name, so never naming it again, in either language.
    expect([wordsFor("en"), wordsFor("fr")].map((w) => w.describeChange(view).summary.includes("Bridge Song"))).toEqual([false, false]);
    expect(wordsFor("fr").describeChange(view).summary).toMatch(/^Présentation déplacée : de la bibliothèque «.Default.» vers la bibliothèque «.Archive.»\./);
  });

  it("is refused for no file, a file in no library, the library it is in however cased, a name that is not one folder's, or beside another change", () => {
    expect(refusal(() => planStructure(decodePresentation(song), [{ kind: "movePresentation", library: "Archive" }], {}))).toBe("noFile");
    expect(refusal(() => move("Archive", [], { name: "Bridge Song", extension: ".pro" }))).toBe("noLibrary");
    expect(refusal(() => move("default"))).toBe("sameLibrary");
    for (const library of ["", " ", "a/b", "a\\b", "..", "."]) expect(refusal(() => move(library)), library).toBe("badLibrary");
    expect(refusal(() => move("Archive", [{ kind: "removeSlide", slideIndex: 1 }]))).toBe("moveAlone");
    expect(refusal(() => move("Archive", [{ kind: "movePresentation", library: "Other" }]))).toBe("duplicate");
  });

  it("writes the file as it was, the name inside and every field kept", () => {
    const written = applyFixes(song, move("Archive"));
    expect(decodePresentation(written)).toEqual(decodePresentation(song));
    expect(readPresentation(decodePresentation(written)).name).toBe(readPresentation(decodePresentation(song)).name);
  });

  it("refuses anything changed at all, the name inside included, since its footprint is none", () => {
    const changes = move("Archive");
    expect(kindOf(changes[0]).footprint(changes[0], {} as never)).toEqual([]);
    tamper.next = (doc) => (doc.name = "Something else");
    expect(refusal(() => applyFixes(song, changes))).toBe("verifyFailed");
    tamper.next = (doc) => (doc.cues[0].completion_time = 4);
    expect(refusal(() => applyFixes(song, changes))).toBe("verifyFailed");
  });

  it("is written alone: never with a line of text", () => {
    const line = planLineEdits(readPresentation(decodePresentation(song)), [{ boxIndex: 0, lineIndex: 0, text: "A changed line" }]);
    expect(refusal(() => applyFixes(song, [...line, ...move("Archive")]))).toBe("moveAlone");
  });

  it("is never written into a ProPresenter 22 document, and is on no slide", () => {
    const [change] = move("Archive");
    expect(kindOf(change).slides(change)).toEqual([]);
    expect(refusal(() => kindOf(change).toLoro(change, {} as never))).toBe("moveInDatabase");
  });
});
