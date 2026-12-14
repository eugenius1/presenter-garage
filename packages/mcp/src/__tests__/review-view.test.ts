import { describe, expect, it } from "vitest";
import type { LineFix } from "@presenter-garage/core/lib/fixes";
import type { Review } from "@presenter-garage/node/review";
import type { PlannedFile } from "@presenter-garage/node/edits";
import { saidAsText, wordsFor } from "@presenter-garage/core/lib/change-words";
import type { ViewChange } from "@presenter-garage/core/lib/review-data";
import { reviewData } from "../review-view";
import { osLanguage } from "../wording";
import { confirmationRequest } from "../edits";
import { detectLanguage } from "@presenter-garage/core/i18n/core";

/** A change as the page says it, in English. */
const en = wordsFor("en");
const said = (change: ViewChange) => (change.kind === "line" ? en.lineSaid(change) : saidAsText(en.describeChange(change)));
const where = (change: ViewChange) => (change.kind === "line" ? en.lineWhere(change) : en.changeWhere(change));

/** A line fix as far as the page reads one. */
const fix = (slideIndex: number, boxIndex: number, lineIndex: number, before: string, after: string | null, insert?: "before" | "after") =>
  ({ kind: "line", slideIndex, boxIndex, lineIndex, before, after, insert, cueName: "", kinds: [], edits: [], source: "" }) as LineFix;

const slide = (slideIndex: number, lines: string[], groupName = "Verse") => ({
  slideIndex,
  groupName,
  macros: [],
  lines: lines.map((text, lineIndex) => ({ boxIndex: slideIndex, lineIndex, text })),
});

function review(file: Partial<PlannedFile>, shown?: Review["plan"]["shown"]): Review {
  const planned: PlannedFile = { path: "/library/Song.pro", name: "Song", sha256: "", edits: [], ...file };
  const ns = planned.edits.map(({ n }) => n);
  return {
    folder: "/out/review",
    hash: "h",
    root: "/library",
    backupDir: "/backups",
    plan: { id: "p", created: 0, files: [planned], ...(shown && { shown }) },
    choices: { plan: "h", changes: Object.fromEntries(ns.map((n) => [n, { ticked: true }])) },
    runs: [],
  };
}

describe("where the page draws each change", () => {
  it("puts a changed line in its place and added lines on their side, several on one side in the order written", () => {
    const data = reviewData(
      review({ edits: [
          { n: 1, edit: fix(1, 1, 0, "one", "One") },
          { n: 2, edit: fix(1, 1, 1, "two", "first", "after") },
          { n: 3, edit: fix(1, 1, 1, "two", "second", "after") },
          { n: 4, edit: fix(1, 1, 0, "one", "above", "before") },
        ],
        context: [slide(0, ["a"]), slide(1, ["one", "two"]), slide(2, ["b"])],
      })
    );
    const [file] = data.files;
    expect(file.runs[0].map((s) => [s.slideIndex, s.holds, s.entries])).toEqual([
      [0, false, [{ text: "a", boxIndex: 0 }]],
      [1, true, [{ n: 4 }, { n: 1 }, { text: "two", boxIndex: 1 }, { n: 2 }, { n: 3 }]],
      [2, false, [{ text: "b", boxIndex: 2 }]],
    ]);
    expect(file.stray).toEqual([]);
    expect(file).not.toHaveProperty("path");
  });

  it("puts a group renamed at the top of its first slide, marking every slide it holds", () => {
    const rename = {
      kind: "renameGroup" as const,
      groupIndex: 0,
      slides: [0, 3],
      before: { name: "Verse" },
      after: { name: "Couplet" },
    };
    const data = reviewData(
      review({ edits: [{ n: 1, edit: rename }], context: [slide(0, ["a"]), slide(1, ["b"]), slide(3, ["c"]), slide(4, ["d"])] })
    );
    const slides = data.files[0].runs.flat();
    expect(slides.filter((s) => s.holds).map((s) => s.slideIndex)).toEqual([0, 3]);
    expect(slides[0].entries).toEqual([{ n: 1 }, { text: "a", boxIndex: 0 }]);
    expect(slides.filter((s) => s.marks.length > 0).map((s) => s.slideIndex)).toEqual([0, 3]);
    expect(data.files[0].changes[0]).toMatchObject({ n: 1, kind: "renameGroup", before: { name: "Verse" }, after: { name: "Couplet" } });
    expect(said(data.files[0].changes[0])).toContain("“Verse” → “Couplet”");
  });

  it("puts a slide moved on the slide and on the one it goes before, and says both places", () => {
    const move = {
      kind: "moveSlide" as const,
      slideIndex: 0,
      cueUuid: "c0",
      from: { groupIndex: 0, groupUuid: "g0", groupName: "Verse", beforeSlide: 1, beforeCue: "c1" },
      to: { groupIndex: 1, groupUuid: "g1", groupName: "Chorus", beforeSlide: 3, beforeCue: "c3" },
    };
    const data = reviewData(review({ edits: [{ n: 1, edit: move }], context: [slide(0, ["a"]), slide(1, ["b"]), slide(3, ["c"], "Chorus")] }));
    const slides = data.files[0].runs.flat();
    expect(slides.filter((s) => s.holds).map((s) => s.slideIndex)).toEqual([0, 3]);
    const [change] = data.files[0].changes;
    expect(where(change)).toBe("slide 1, Verse → Chorus");
    expect(said(change)).toBe(
      "Slide moved: group “Verse”, before slide 2 → group “Chorus”, before slide 4. Its text, macros and everything else on it go with it."
    );
    expect(slides.find((s) => s.slideIndex === 3)!.marks).toEqual([{ n: 1, kind: "lands", what: { kind: "moved", slideIndex: 0 }, side: "before", group: "Chorus" }]);
  });

  it("never says a slide moved into an empty group is its only slide, which another change could make untrue", () => {
    const move = {
      kind: "moveSlide" as const,
      slideIndex: 0,
      cueUuid: "c0",
      from: { groupIndex: 0, groupUuid: "g0", groupName: "Verse" },
      to: { groupIndex: 1, groupUuid: "g1", groupName: "Bridge" },
    };
    const [change] = reviewData(review({ edits: [{ n: 1, edit: move }] })).files[0].changes;
    expect(said(change)).toContain("→ group “Bridge”, at its end; it holds no slides now.");
  });

  it("shows on its own a change with no slide around it, and makes the whitespace that matters visible", () => {
    const data = reviewData(review({ edits: [{ n: 1, edit: fix(5, 5, 0, " lead", "lead") }] }));
    expect(data.files[0].runs).toEqual([]);
    expect(data.files[0].stray).toEqual([1]);
    expect(data.files[0].changes[0]).toMatchObject({ before: "·lead", after: "lead" });
  });

  it("shows one slide either side by default, and as many as the plan asks for", () => {
    const context = [0, 1, 2, 3, 4, 5, 6].map((i) => slide(i, [`l${i}`]));
    const shownAround = (shown?: Review["plan"]["shown"]) =>
      reviewData(review({ edits: [{ n: 1, edit: fix(3, 3, 0, "l3", "L3") }], context }, shown)).files[0].runs.flat().map((s) => s.slideIndex);
    expect(shownAround()).toEqual([2, 3, 4]);
    expect(shownAround({ contextSlides: 0 })).toEqual([3]);
    expect(shownAround({ contextSlides: 3 })).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it("keeps a line's styling as notes, for the page to say in its own language", () => {
    const data = reviewData(
      review({ edits: [{ n: 1, edit: fix(0, 0, 0, "a b", "a"), styling: [{ kind: "moves", attribute: "All Caps", before: "a b", after: "a" }] }] })
    );
    const [change] = data.files[0].changes;
    expect(said(change)).toBe("“a b” → “a”. Styling: All Caps on “a b” → on “a”.");
    expect(change.kind === "line" && wordsFor("fr").lineSaid(change)).toBe(
      "«\u202fa b\u202f» → «\u202fa\u202f». Mise en forme\u202f: All Caps sur «\u202fa b\u202f» → sur «\u202fa\u202f»."
    );
  });
});

describe("what the snapshot says of an apply", () => {
  it("gives the app's sentence for an outcome alone, never the system's words with their paths", () => {
    const written = review({ edits: [{ n: 1, edit: fix(0, 0, 0, "a", "b") }] });
    written.runs = [
      {
        at: "2026-11-28T00:00:00Z",
        written: [1],
        files: [{ path: "/library/Song.pro", name: "Song", lines: 1, written: true, reason: "readBackFailed", detail: "read back wrong: /Users/someone/Backups/Song.pro" }],
      },
    ];
    const [served] = reviewData(written).runs[0].files;
    const [portable] = reviewData(written, { portable: true }).runs[0].files;
    expect(served.detail).toContain("/Users/someone");
    // The page says the app's sentence for the reason itself, in its own language.
    expect(portable).toEqual({ name: "Song", written: true, reason: "readBackFailed" });
  });
});

describe("the language a form speaks where the plan names none", () => {
  it("is this computer's, from its locale, and English where that is neither", () => {
    expect(osLanguage({ LANG: "fr_FR.UTF-8" })).toBe("fr");
    expect(osLanguage({ LC_ALL: "fr_CH", LANG: "en_GB.UTF-8" })).toBe("fr");
    expect(osLanguage({ LANG: "fr_FR.UTF-8@euro" })).toBe("fr");
    // The first set decides, as for any program: a German locale over a French LANG is not French.
    expect(osLanguage({ LC_ALL: "de_DE.UTF-8", LANG: "fr_FR.UTF-8" })).toBe("en");
    expect(osLanguage({ LC_ALL: "C", LANG: "fr_FR.UTF-8" })).toBe("en");
    expect(osLanguage({})).toBe(detectLanguage([Intl.DateTimeFormat().resolvedOptions().locale]));
  });
});

describe("the confirmation form", () => {
  it("promises no slides under the changes when none of them has any to show", () => {
    const file = { path: "/w/Song.pro", name: "Song", sha256: "", edits: [{ n: 1, edit: fix(3, 0, 0, "a", "b") }], context: [] } as PlannedFile;
    const { message, requestedSchema } = confirmationRequest({ id: "p", created: 0, files: [file], shown: { lang: "en" } }, "/backups");
    expect(requestedSchema.properties.line1.description).toBe("“a” → “b”");
    expect(message).not.toMatch(/Under each change/);
    expect(message).toBe(
      "Make 1 line in 1 presentation? Untick any change to leave that as it is. Each presentation is backed up to /backups before it is changed. " +
        "If ProPresenter has one of these open, close it first: ProPresenter may save its own copy over the change."
    );
  });
});
