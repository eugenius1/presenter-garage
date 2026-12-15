import { describe, expect, it } from "vitest";
import { markersOf } from "../commands/words";
import { wordChangesOf, wordCounts } from "../commands/word-changes";
import type { Group, Song } from "../commands/song";

/** A song of plain groups, each slide its lines, nothing found in it. */
function song(groups: [name: string, slides: string[][]][]): Song {
  const built: Group[] = groups.map(([name, slides]) => ({ name, slides: slides.map((lines) => ({ lines, macros: [] })) }));
  return { name: "Ta grâce", file: "Chants/Ta grâce.pro", groups: built, edited: { source: "none" }, findings: [], breaks: [0, 0, 0] };
}

describe("two versions' words compared on their own", () => {
  it("is no change where a verse is split across slides and lines another way, spaced or punctuated otherwise", () => {
    const a = song([["Couplet 1", [["Je n'ai plus rien à craindre", "Car tu es avec moi,"], ["Ta main me guide", "Sur le chemin de la vie."]]]]);
    const b = song([["Couplet 1", [["Je n'ai plus rien à craindre"], ["Car tu es  avec moi Ta main me guide", "Sur le chemin de la vie"]]]]);
    expect(wordChangesOf(a, b, "a")).toEqual([]);
  });

  it("is one small change where a word changed, as written, with three words of the base around it", () => {
    const a = song([["Couplet 1", [["Je n'ai plus rien a craindre", "Car tu es avec moi"]]]]);
    const b = song([["Couplet 1", [["Je n'ai plus rien à craindre"], ["car tu es avec moi"]]]]);
    expect(wordChangesOf(a, b, "a")).toEqual([
      {
        row: 0,
        group: { a: "Couplet 1", b: "Couplet 1" },
        changes: [
          { size: "small", removed: ["a"], added: ["à"], before: ["n'ai", "plus", "rien"], after: ["craindre", "Car", "tu"] },
          { size: "small", caseOnly: true, removed: ["Car"], added: ["car"], before: ["rien", "a", "craindre"], after: ["tu", "es", "avec"] },
        ],
      },
    ]);
    // The words around a change are the base's.
    expect(wordChangesOf(a, b, "b")[0].changes[0].after).toEqual(["craindre", "car", "tu"]);
  });

  it("counts case, and says where a change is case alone, with the group as it reads once case is set aside", () => {
    const a = song([["Refrain", [["SEIGNEUR, TU ES BON", "TON AMOUR DEMEURE"]]]]);
    const b = song([["Refrain", [["Seigneur, tu es bon,"], ["ton amour demeure."]]]]);
    const [group] = wordChangesOf(a, b, "a");
    expect(group.changes).toEqual([
      {
        size: "large",
        caseOnly: true,
        removed: ["SEIGNEUR,", "TU", "ES", "BON", "TON", "AMOUR", "DEMEURE"],
        added: ["Seigneur,", "tu", "es", "bon,", "ton", "amour", "demeure."],
        before: [],
        after: [],
      },
    ]);
    // Nothing left once case is set aside, which is the case-only changes left out: no second list needed.
    expect(group).not.toHaveProperty("ignoringCase");
  });

  it("gives the group as it reads once case is set aside, where a change mixes case with a real one", () => {
    const a = song([["Refrain", [["SEIGNEUR TU ES BON"]]]]);
    const b = song([["Refrain", [["Seigneur tu es grand"]]]]);
    const [group] = wordChangesOf(a, b, "a");
    expect(group.changes).toEqual([{ size: "large", removed: ["SEIGNEUR", "TU", "ES", "BON"], added: ["Seigneur", "tu", "es", "grand"], before: [], after: [] }]);
    expect(group.ignoringCase).toEqual([{ size: "small", removed: ["BON"], added: ["grand"], before: ["SEIGNEUR", "TU", "ES"], after: [] }]);
  });

  it("is a large change where a line only one side has, and where a group only one side has, however short", () => {
    const a = song([["Pont", [["Gloire à Dieu"]]]]);
    const b = song([["Pont", [["Gloire à Dieu", "Je chanterai ton nom à jamais"]]], ["Fin", [["Amen"]]]]);
    expect(wordChangesOf(a, b, "a")).toEqual([
      { row: 0, group: { a: "Pont", b: "Pont" }, changes: [{ size: "large", removed: [], added: ["Je", "chanterai", "ton", "nom", "à", "jamais"], before: ["Gloire", "à", "Dieu"], after: [] }] },
      { row: 1, group: { b: "Fin" }, changes: [{ size: "large", removed: [], added: ["Amen"], before: [], after: [] }] },
    ]);
  });

  it("lists small changes first, each size in the order the song reads", () => {
    const a = song([["Couplet", [["un deux trois quatre cinq six sept huit neuf dix onze"]]]]);
    const b = song([["Couplet", [["UN deux trois quatre cinq six sept huit neuf dix onze douze treize quatorze quinze"]]]]);
    const sizes = wordChangesOf(a, b, "a")[0].changes.map((c) => [c.size, c.added.join(" ")]);
    expect(sizes).toEqual([
      ["small", "UN"],
      ["large", "douze treize quatorze quinze"],
    ]);
  });

  it("sets the team's line markers aside", () => {
    const markers = markersOf({ version: 1, rules: [{ id: "repeat", check: "line-marker", tier: 2, markers: ["({n}x)", "bis"], at: "end" }], exceptions: [] });
    const a = song([["Refrain", [["Alléluia (2x)"]]]]);
    const b = song([["Refrain", [["Alléluia bis"]]]]);
    expect(wordChangesOf(a, b, "a", markers)).toEqual([]);
    // Without the rule, they are words like any other.
    expect(wordChangesOf(a, b, "a")).toHaveLength(1);
  });

  it("counts the songs whose words differ and their changes by size, with no words", () => {
    const a = song([["Pont", [["Gloire à Dieu"]]]]);
    const b = song([["Pont", [["Gloire au Roi des rois et Seigneur"]]]]);
    const c = song([["Pont", [["Gloire a Dieu"]]]]);
    expect(wordCounts([wordChangesOf(a, b, "a"), wordChangesOf(a, c, "a"), wordChangesOf(a, a, "a")])).toEqual({ songs: 2, small: 1, large: 1 });
  });
});
