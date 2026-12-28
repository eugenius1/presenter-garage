import { describe, expect, it } from "vitest";
import type { LineFix } from "@presenter-garage/core/lib/fixes";
import type { Review } from "@presenter-garage/node/review";
import type { PlannedFile } from "@presenter-garage/node/edits";
import { saidAsText, wordsFor } from "@presenter-garage/core/lib/change-words";
import type { ViewChange } from "@presenter-garage/core/lib/review-data";
import { reviewData } from "../review-view";
import { destinations, osLanguage } from "../wording";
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
    name: "library",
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

  it("shows a presentation moved to another library on its own, under its file, with no slide", () => {
    const move = { kind: "movePresentation" as const, name: "Song", before: "Default", after: "Archive", exceptions: ["groupes"] };
    const data = reviewData(review({ edits: [{ n: 1, edit: move }], context: [slide(0, ["a"])] }));
    expect(data.files[0].stray).toEqual([1]);
    expect(data.files[0].runs.flat().every((s) => !s.holds && s.marks.length === 0)).toBe(true);
    const [change] = data.files[0].changes;
    expect(where(change)).toBe("its library");
    expect(change.kind === "line" ? undefined : en.describeChange(change)).toEqual({
      summary:
        "Presentation moved: from library “Default” to library “Archive”. Only its file moves, under the same name; nothing it holds changes. " +
        "The team's rules have an exception naming it in “Default” (“groupes”), which will no longer match it.",
    });
  });

  it("shows a presentation renamed on its own, under its file, with no slide", () => {
    const set = {
      copies: [
        { name: "Song 2", library: "Default", likeness: "kept" as const },
        { name: "Song", library: "Default", likeness: "identical" as const, self: true as const },
        { name: "Song old", library: "Archive", likeness: "identical" as const, playlists: ["Sunday"] },
      ],
    };
    const rename = { kind: "renamePresentation" as const, before: "Song", after: "zz Song", set };
    const data = reviewData(review({ edits: [{ n: 1, edit: rename }], context: [slide(0, ["a"])] }));
    expect(data.files[0].stray).toEqual([1]);
    expect(data.files[0].runs.flat().every((s) => !s.holds && s.marks.length === 0)).toBe(true);
    const [change] = data.files[0].changes;
    expect(where(change)).toBe("its name");
    // The summary in its line, the whole set behind the "?".
    expect(change.kind === "line" ? undefined : en.describeChange(change)).toEqual({
      summary:
        "Presentation renamed: “Song” → “zz Song”, its file in the same library. Only its file is renamed: any name it holds inside stays as it is, as ProPresenter leaves it. " +
        "The copy kept is “Song 2” in Default; against it, this one is the same in text, groups and macros (fonts and backgrounds not compared).",
      details: [
        "“Song 2” in Default: kept, not renamed.",
        "“Song” in Default, this one: the same in text, groups and macros (fonts and backgrounds not compared).",
        "“Song old” in Archive: the same in text, groups and macros (fonts and backgrounds not compared); won't be renamed: used in playlist “Sunday”.",
      ],
    });
  });

  it("shows on its own a change with no slide around it, and makes the whitespace that matters visible", () => {
    const data = reviewData(review({ edits: [{ n: 1, edit: fix(5, 5, 0, " lead", "lead") }] }));
    expect(data.files[0].runs).toEqual([]);
    expect(data.files[0].stray).toEqual([1]);
    expect(data.files[0].changes[0]).toMatchObject({ before: "·lead", after: "lead" });
  });

  it("marks what changes within a changed line, the whitespace shown, and nothing in a line added or removed", () => {
    const data = reviewData(
      review({ edits: [{ n: 1, edit: fix(0, 0, 0, " rien a craindre", "rien à craindre") }, { n: 2, edit: fix(0, 0, 1, "x", "y", "after") }, { n: 3, edit: fix(0, 0, 2, "z", null) }] })
    );
    const [changed, added, removed] = data.files[0].changes;
    expect(changed).toMatchObject({
      marks: {
        before: [{ text: "·", changed: true }, { text: "rien ", changed: false }, { text: "a", changed: true }, { text: " craindre", changed: false }],
        after: [{ text: "rien ", changed: false }, { text: "à", changed: true }, { text: " craindre", changed: false }],
      },
    });
    expect(added).not.toHaveProperty("marks");
    expect(removed).not.toHaveProperty("marks");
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

describe("what a write goes into", () => {
  const inDatabase = (root: string, cloud: boolean, name = "Song") =>
    ({ path: `${root}/${name}`, name, sha256: "", edits: [], database: { root, documentId: new Uint8Array(), ...(cloud && { cloud: true }) } }) as PlannedFile;

  it("names a ProPresenter 22 workspace by its name, and says whether it is a Cloud one, on the page and in the snapshot alike", () => {
    const made = { root: "/Workspaces/5c91317e", name: "Sunday Services" };
    for (const portable of [false, true]) {
      expect(destinations([inDatabase(made.root, true), inDatabase(made.root, false, "Other")], made, { portable })).toEqual([
        { name: "Sunday Services", database: true, cloud: true },
      ]);
    }
    expect(en.writingTo({ name: "Sunday Services", database: true, cloud: true })).toBe("Writing to Sunday Services (Cloud workspace)");
    expect(en.writingTo({ name: "Sunday Services", database: true, cloud: false })).toBe("Writing to Sunday Services (local workspace)");
  });

  it("names a folder of .pro files by its path, or its last segment alone where the page is sent to someone", () => {
    const file = { path: "/Users/someone/ProPresenter/Libraries/Default/Song.pro", name: "Song", sha256: "", edits: [] } as PlannedFile;
    const made = { root: "/Users/someone/ProPresenter", name: "ProPresenter" };
    expect(destinations([file], made)).toEqual([{ name: "/Users/someone/ProPresenter", database: false, cloud: false }]);
    expect(destinations([file], made, { portable: true })).toEqual([{ name: "ProPresenter", database: false, cloud: false }]);
    expect(en.writingTo({ name: "ProPresenter", database: false, cloud: false })).toBe("Writing to ProPresenter (folder of .pro files)");
  });

  it("gives one line to each root a plan writes in, in the order the plan first names it", () => {
    const made = { root: "/Workspaces/a", name: "Church" };
    expect(destinations([inDatabase("/Workspaces/b", false), inDatabase(made.root, true), inDatabase("/Workspaces/b", false, "Other")], made)).toEqual([
      { name: "b", database: true, cloud: false },
      { name: "Church", database: true, cloud: true },
    ]);
  });

  it("is said in the page's data with the counts the page shows", () => {
    const data = reviewData(review({ edits: [{ n: 1, edit: fix(0, 0, 0, "a", "b") }] }));
    expect(data.writing).toEqual({ to: [{ name: "/library", database: false, cloud: false }], cloud: false, database: false });
    expect(reviewData(review({}), { portable: true }).writing.to).toEqual([{ name: "library", database: false, cloud: false }]);
    expect(en.changesIn(42, 7)).toBe("42 changes in 7 presentations");
    expect(en.changesIn(1, 1)).toBe("1 change in 1 presentation");
    expect(en.chosenIn({ chosen: 30, changes: 42, chosenPresentations: 5, presentations: 7 })).toBe("30 of 42 changes in 5 of 7 presentations");
    // Every number in the reader's locale, the chosen ones as well as the totals.
    expect(en.chosenIn({ chosen: 1000, changes: 2000, chosenPresentations: 1, presentations: 1 })).toBe("1,000 of 2,000 changes in 1 of 1 presentation");
    expect(en.changesIn(2000, 1)).toBe("2,000 changes in 1 presentation");
    const fr = wordsFor("fr");
    expect(fr.changesIn(42, 7)).toBe("42 modifications dans 7 présentations");
    expect(fr.chosenIn({ chosen: 30, changes: 42, chosenPresentations: 5, presentations: 7 })).toBe("30 sur 42 modifications dans 5 sur 7 présentations");
    expect(fr.chosenIn({ chosen: 1000, changes: 2000, chosenPresentations: 1, presentations: 1 })).toBe(
      `${new Intl.NumberFormat("fr").format(1000)} sur ${new Intl.NumberFormat("fr").format(2000)} modifications dans 1 sur 1 présentation`
    );
    expect(fr.writingTo({ name: "Culte", database: true, cloud: true })).toBe("Écriture dans Culte (espace de travail Cloud)");
  });
});

describe("the confirmation form", () => {
  it("promises no slides under the changes when none of them has any to show", () => {
    const file = { path: "/w/Song.pro", name: "Song", sha256: "", edits: [{ n: 1, edit: fix(3, 0, 0, "a", "b") }], context: [] } as PlannedFile;
    const { message, requestedSchema } = confirmationRequest(
      { id: "p", created: 0, files: [file], shown: { lang: "en" } },
      { root: "/w", name: "w", backupDir: "/backups" }
    );
    expect(requestedSchema.properties.line1.description).toBe("“a” → “b”");
    expect(message).not.toMatch(/Under each change/);
    expect(message).toBe(
      "Writing to /w (folder of .pro files). Make 1 change in 1 presentation? Untick any change to leave that as it is. Each presentation is backed up to /backups before it is changed. " +
        "If ProPresenter has one of these open, close it first: ProPresenter may save its own copy over the change."
    );
  });

  it("names the ProPresenter 22 workspace it writes into, and counts changes in presentations", () => {
    const root = "/Workspaces/5c91317e";
    const file = (name: string, n: number) =>
      ({ path: `${root}/${name}`, name, sha256: "", edits: [{ n, edit: fix(0, 0, 0, "a", "b") }], database: { root, documentId: new Uint8Array(), cloud: true } }) as PlannedFile;
    const { message } = confirmationRequest(
      { id: "p", created: 0, files: [file("Song", 1), file("Other", 2)], shown: { lang: "en" } },
      { root, name: "Sunday Services", backupDir: "/backups" }
    );
    // Cloud said once, in the heading, then what a change made elsewhere costs; every tick box as it was.
    expect(message).toMatch(/^Writing to Sunday Services \(Cloud workspace\)\. If the same text box was changed on another computer.* Make 2 changes in 2 presentations\? /);
    expect(message.match(/Cloud/g)).toHaveLength(1);
    expect(message).not.toContain(root);
  });
});
