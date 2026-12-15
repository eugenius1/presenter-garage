import { describe, expect, it } from "vitest";
import { diffText, lineDiff, lineMarks, sharesWords, sideOf, stretches, visibleParts } from "../word-diff";
import { visibleWhitespace } from "../whitespace";

const said = (before: string, after: string) => diffText(visibleParts(lineDiff(before, after)));

describe("a changed line as a word diff", () => {
  it("marks only the word that changed", () => {
    expect(said("Je n'ai plus rien a craindre", "Je n'ai plus rien à craindre")).toBe("Je n'ai plus rien [-a-]{+à+} craindre");
    expect(said("Ta main me conduit sur le chemin", "Ta main me guide sur le chemin")).toBe("Ta main me [-conduit-]{+guide+} sur le chemin");
  });

  it("marks only the characters inside a word where it keeps at least half of them", () => {
    expect(said("seigneur, tu es bon", "Seigneur, tu es bon")).toBe("[-s-]{+S+}eigneur, tu es bon");
    expect(said("n'oublie pas", "n’oublie pas")).toBe("n[-'-]{+’+}oublie pas");
    expect(said("Car tu es avec moi,", "Car tu es avec moi")).toBe("Car tu es avec moi[-,-]");
    // An accent and its letter are one character to a reader, even decomposed.
    expect(said("église", "eglise")).toBe("[-é-]{+e+}glise");
  });

  it("marks a whole run of words added, removed or rewritten", () => {
    expect(said("x a y", "x y")).toBe("x [-a -]y");
    expect(said("Gloire à Dieu", "Gloire à Dieu au plus haut")).toBe("Gloire à Dieu{+ au plus haut+}");
    expect(said("un deux trois", "quatre cinq")).toBe("[-un deux trois-]{+quatre cinq+}");
  });

  it("never folds whitespace away: a doubled, non-breaking, leading or trailing space is marked and shown", () => {
    expect(said("Gloire  à Dieu ", "Gloire à Dieu")).toBe("Gloire[-··-]{+ +}à Dieu[-·-]");
    expect(said(" Gloire", "Gloire")).toBe("[-·-]Gloire");
    expect(said("Gloire à Dieu", "Gloire à Dieu")).toBe("Gloire[-·-]{+ +}à Dieu");
  });

  it("splits a long run of spaces at once, never backtracking over it", () => {
    const start = performance.now();
    expect(said(`${" ".repeat(5000)}x`, "x")).toBe(`[-${"·".repeat(5000)}-]x`);
    expect(performance.now() - start).toBeLessThan(500);
  });

  it("is nothing to mark where the lines are the same", () => {
    expect(lineDiff("Même ligne", "Même ligne")).toEqual([{ kind: "same", text: "Même ligne" }]);
    expect(lineDiff("", "")).toEqual([]);
  });

  it("says whether two lines share a word, spaces alone being nothing shared", () => {
    expect(sharesWords(lineDiff("Gloire à Dieu", "Gloire au Roi"))).toBe(true);
    expect(sharesWords(lineDiff("un deux", "trois quatre"))).toBe(false);
  });

  it("always spells both lines whole, whatever it marks", () => {
    // Every pair of a handful of lines that differ in words, characters and spaces.
    const lines = ["", " ", "a", "a b", "a  b", "b a", " a b ", "Gloire à Dieu", "gloire à dieu", "Gloire à Dieu.", "à é", "a\tb c"];
    for (const before of lines) {
      for (const after of lines) {
        const parts = lineDiff(before, after);
        expect(sideOf(parts, "before").map((m) => m.text).join(""), `${before} → ${after}`).toBe(before);
        expect(sideOf(parts, "after").map((m) => m.text).join(""), `${before} → ${after}`).toBe(after);
        const marks = lineMarks(before, after);
        expect(marks.before.map((m) => m.text).join("")).toBe(visibleWhitespace(before));
        expect(marks.after.map((m) => m.text).join("")).toBe(visibleWhitespace(after));
        // Something differs, so something is marked.
        if (before !== after) expect([...marks.before, ...marks.after].some((m) => m.changed), `${before} → ${after}`).toBe(true);
      }
    }
  });
});

describe("stretches", () => {
  it("lines two lists up as the items they share and the gaps between", () => {
    expect(stretches(["a", "b", "c"], ["a", "x", "c", "d"])).toEqual([
      { kind: "same", a: 0, b: 0 },
      { kind: "gap", a: [1, 2], b: [1, 2] },
      { kind: "same", a: 2, b: 2 },
      { kind: "gap", a: [3, 3], b: [3, 4] },
    ]);
    expect(stretches([], [])).toEqual([]);
  });

  it("matches the ends two long lists share before weighing their size, so lists alike are never one gap", () => {
    const long = Array.from({ length: 6000 }, (_, i) => `w${i}`);
    expect(stretches(long, long).every((s) => s.kind === "same")).toBe(true);
    const changed = [...long.slice(0, 3000), "x", ...long.slice(3001)];
    expect(stretches(long, changed).filter((s) => s.kind === "gap")).toEqual([{ kind: "gap", a: [3000, 3001], b: [3000, 3001] }]);
  });
});
