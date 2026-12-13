import { describe, expect, it } from "vitest";
import { openPresentation } from "@presenter-garage/core/lib/presentation";
import { compareSongs, contentOf, decidedByText, laterOf, looseLine, offered, offersText, summarise, summaryText, type Pair } from "../commands/compare";
import { alignGroups, BREAK, sideBySide, type Run } from "../commands/diff";
import { styleKey, type RuleSet } from "@presenter-garage/core/lib/rules";
import { messageType } from "@presenter-garage/core/lib/decode";
import { nameKey, songOf, songText, type Edited, type Group, type Song } from "../commands/song";
import { legacyMatcher } from "../commands/source";
import { proFile, type SongSpec } from "./songs";

const NBSP = " ";

function song(spec: SongSpec, file = `Chants/${spec.name}.pro`, edited: Edited = { source: "none" }): Song {
  const opened = openPresentation(proFile(spec));
  if (opened.problem) throw new Error(opened.problem);
  return songOf(file, opened.raw, opened.doc, edited);
}

const VERSE = { name: "Couplet 1", slides: [["Que ton nom", "soit glorifié"], ["Pour toujours"]] };
const CHORUS = { name: "Refrain", slides: [{ lines: ["Gloire à toi"], macros: ["Louange"] }] };
/** Words no other song here shares, so nothing matches it by them. */
const OTHER = { name: "Couplet", slides: [["Une tout autre chanson", "avec ses propres mots"]] };

describe("a song", () => {
  it("is its groups in order, each slide's shown lines and macros, its uuid and its findings", () => {
    const s = song({
      name: "Gloire",
      uuid: "ABCDEF00-0000-4000-8000-000000000001",
      groups: [VERSE, { name: "Refrain", slides: [{ lines: ["", "Gloire à toi, ", ""], macros: ["Louange"] }] }],
    });
    expect(s.name).toBe("Gloire");
    expect(s.id).toBe("abcdef00-0000-4000-8000-000000000001");
    expect(s.groups).toEqual([
      { name: "Couplet 1", slides: [{ lines: ["Que ton nom", "soit glorifié"], macros: [] }, { lines: ["Pour toujours"], macros: [] }] },
      // The blank lines around the words are padding, not part of them.
      { name: "Refrain", slides: [{ lines: ["Gloire à toi, "], macros: ["Louange"] }] },
    ]);
    // Shown or not, the padding is still found: a team that pads on purpose
    // says so with the rule's ignorePadding.
    expect(s.findings.map((f) => [f.rule, f.group, f.lineIndex])).toEqual([
      ["blank-line", 1, 0],
      ["leading-trailing-space", 1, 1],
      ["trailing-comma", 1, 1],
      ["blank-line", 1, 2],
    ]);
    expect(s.breaks).toEqual([4, 0, 0]);
  });

  it("reads as [Group] headers, then each slide's lines", () => {
    expect(songText(song({ name: "S", groups: [VERSE, CHORUS] }))).toBe(
      "[Couplet 1]\nQue ton nom\nsoit glorifié\n\nPour toujours\n\n[Refrain]\n(macro: Louange)\nGloire à toi\n"
    );
  });

  it("is matched by name with _ for ', curly apostrophes, either accent composition, case and spacing folded", () => {
    expect(nameKey("Gloire a l_Agneau")).toBe(nameKey("gloire a l'agneau"));
    expect(nameKey("Gloire a l’Agneau")).toBe(nameKey("Gloire a l'Agneau"));
    expect(nameKey("Célébrez")).toBe(nameKey("Célébrez"));
    expect(nameKey("  Two   spaces ")).toBe("two spaces");
    expect(nameKey("Gloire")).not.toBe(nameKey("Gloria"));
  });
});

describe("how two versions differ", () => {
  const groups = (spec: SongSpec["groups"]): Group[] => song({ name: "x", groups: spec }).groups;

  it("is identical only when everything on screen is", () => {
    expect(contentOf(groups([VERSE, CHORUS]), groups([VERSE, CHORUS]))).toBe("identical");
  });

  it("is spacing when only spaces, blank lines or end punctuation differ", () => {
    const loose = { name: "Couplet 1", slides: [["Que  ton nom,", "", "soit glorifié."], ["Pour" + NBSP + "toujours ;"]] };
    expect(contentOf(groups([VERSE]), groups([loose]))).toBe("spacing");
    expect(looseLine(" Pour toujours ; ")).toBe("Pour toujours");
    // A question mark is a different line, not punctuation to fold.
    expect(contentOf(groups([VERSE]), groups([{ name: "Couplet 1", slides: [["Que ton nom ?", "soit glorifié"], ["Pour toujours"]] }]))).toBe(
      "different"
    );
  });

  it("is group names when only they differ, a non-breaking space against a space included", () => {
    expect(contentOf(groups([VERSE]), groups([{ ...VERSE, name: `Couplet${NBSP}1` }]))).toBe("groups");
    expect(contentOf(groups([VERSE]), groups([{ ...VERSE, name: "Verse 1", slides: [["Que ton nom,", "soit glorifié"], ["Pour toujours"]] }]))).toBe(
      "groups"
    );
  });

  it("is different when a word, a slide break or a macro is", () => {
    expect(contentOf(groups([VERSE]), groups([{ name: "Couplet 1", slides: [["Que ton nom", "soit glorifie"], ["Pour toujours"]] }]))).toBe("different");
    expect(contentOf(groups([VERSE]), groups([{ name: "Couplet 1", slides: [["Que ton nom", "soit glorifié", "Pour toujours"]] }]))).toBe("different");
    expect(contentOf(groups([CHORUS]), groups([{ name: "Refrain", slides: [{ lines: ["Gloire à toi"], macros: ["Bienvenue"] }] }]))).toBe(
      "different"
    );
  });
});

describe("which side was edited later", () => {
  it("compares dates where both have one from a database's history", () => {
    const edit = (at: string): Edited => ({ at, source: "history", peer: "42" });
    expect(laterOf(edit("2026-11-12T00:00:00.000Z"), edit("2026-11-11T00:00:00.000Z"))).toBe("a");
    expect(laterOf(edit("2026-11-11T00:00:00.000Z"), edit("2026-11-12T00:00:00.000Z"))).toBe("b");
    expect(laterOf(edit("2026-11-11T00:00:00.000Z"), edit("2026-11-11T00:00:00.000Z"))).toBe("same");
  });

  it("never ranks by a .pro file's date, which moves whenever the song is shown", () => {
    for (const source of ["file", "modified", "beforeUpgrade"] as const) {
      expect(laterOf({ at: "2026-11-20T00:00:00.000Z", source }, { at: "2026-11-10T00:00:00.000Z", source: "history" })).toBe("unknown");
      expect(laterOf({ at: "2026-01-02T00:00:00.000Z", source }, { at: "2026-01-01T00:00:00.000Z", source })).toBe("unknown");
    }
  });

  it("knows a ProPresenter 22 song nobody edited since the upgrade is older than an edit after it, and nothing more", () => {
    const untouched: Edited = { source: "none", notAfter: "2026-11-07T16:50:47.000Z" };
    const dated: Edited = { at: "2026-01-01T00:00:00.000Z", source: "beforeUpgrade", notAfter: "2026-11-07T16:50:47.000Z" };
    const since: Edited = { at: "2026-11-10T00:00:00.000Z", source: "history" };
    expect(laterOf(since, untouched)).toBe("a");
    expect(laterOf(dated, since)).toBe("b");
    expect(laterOf({ at: "2026-11-10T00:00:00.000Z", source: "file" }, untouched)).toBe("unknown");
    expect(laterOf({ source: "none" }, { source: "none" })).toBe("unknown");
  });
});

describe("comparing two workspaces", () => {
  const labels = { a: "office", b: "stage" };
  const run = (as: Song[], bs: Song[], prefer = "stage") => compareSongs(as, bs, { labels, prefer });
  const only = (pairs: Pair[]) => {
    expect(pairs).toHaveLength(1);
    return pairs[0];
  };

  it("matches by uuid before name, and calls a different name under one uuid a rename", () => {
    const id = "11111111-0000-4000-8000-000000000001";
    const pair = only(run([song({ name: "Old name", uuid: id, groups: [VERSE] })], [song({ name: "New name", uuid: id.toUpperCase(), groups: [VERSE] })]));
    expect(pair).toMatchObject({ bucket: "renamed", matchedBy: "id", content: "identical" });
    expect(pair.proposed).toBeUndefined();
  });

  it("matches by normalised name where the uuids differ", () => {
    const pair = only(run([song({ name: "Gloire a l_Agneau", groups: [VERSE] })], [song({ name: "Gloire a l’agneau", groups: [VERSE] })]));
    expect(pair).toMatchObject({ bucket: "identical", matchedBy: "name" });
  });

  it("pairs copies sharing a uuid by name, and leaves an ambiguous uuid to the name", () => {
    const id = "22222222-0000-4000-8000-000000000002";
    const pairs = run(
      [song({ name: "Copy", uuid: id, groups: [VERSE] }), song({ name: "Original", uuid: id, groups: [VERSE] })],
      [song({ name: "Original", uuid: id, groups: [VERSE] }), song({ name: "Copy", uuid: id, groups: [CHORUS] })]
    );
    expect(pairs.map((p) => [p.a?.name, p.b?.name, p.matchedBy, p.bucket])).toEqual([
      ["Copy", "Copy", "id", "different"],
      ["Original", "Original", "id", "identical"],
    ]);
  });

  it("prefers the same folder when one name is in several", () => {
    const pair = run(
      [song({ name: "Psaume", groups: [VERSE] }, "DPS/Psaume.pro")],
      [song({ name: "Psaume", groups: [CHORUS] }, "Chants/Psaume.pro"), song({ name: "Psaume", groups: [VERSE] }, "DPS/Psaume.pro")]
    );
    // Songs of one name in order of their paths.
    expect(pair.map((p) => [p.a?.file, p.b?.file, p.bucket])).toEqual([
      [undefined, "Chants/Psaume.pro", "onlyB"],
      ["DPS/Psaume.pro", "DPS/Psaume.pro", "identical"],
    ]);
  });

  it("matches every song in its own folder before any across folders", () => {
    // Kept in workspace order, the song with no counterpart in its folder would
    // otherwise take DPS's before DPS's own song is reached.
    const pairs = run(
      [song({ name: "Psaume", groups: [CHORUS] }, "Autres/Psaume.pro"), song({ name: "Psaume", groups: [VERSE] }, "DPS/Psaume.pro")],
      [song({ name: "Psaume", groups: [VERSE] }, "DPS/Psaume.pro")]
    );
    expect(pairs.map((p) => [p.a?.file, p.b?.file, p.bucket])).toEqual([
      ["Autres/Psaume.pro", undefined, "onlyA"],
      ["DPS/Psaume.pro", "DPS/Psaume.pro", "identical"],
    ]);
  });

  it("then by words, a song under another name, for a person to confirm, the most alike first", () => {
    const long = { name: "Couplet 1", slides: [["Que ton nom soit glorifié", "aux siècles des siècles"], ["Pour toujours et à jamais", "amen"]] };
    const drifted = { ...long, slides: [["Que ton nom soit glorifié", "aux siècles des siècles"], ["Pour toujours et à jamais", "alléluia"]] };
    const pairs = run(
      [song({ name: "Gloire", groups: [long] }), song({ name: "Autre", groups: [OTHER] })],
      [song({ name: "Gloria", groups: [drifted] }), song({ name: "Gloire (2)", groups: [long] })]
    );
    expect(pairs.map((p) => [p.a?.name, p.b?.name, p.matchedBy, p.bucket, p.similarity])).toEqual([
      ["Autre", undefined, undefined, "onlyA", undefined],
      ["Gloire", "Gloire (2)", "words", "renamed", 1],
      [undefined, "Gloria", undefined, "onlyB", undefined],
    ]);
    const summary = summarise(pairs, { label: "office", songs: 2, failures: 0 }, { label: "stage", songs: 2, failures: 0 }, "b");
    expect(summary).toMatchObject({ matched: 1, byWords: 1 });
    expect(summaryText(summary)).toContain("by words 1: check those are one song");
  });

  it("never matches by words what an ID or a name already matched, nor songs with too little in common", () => {
    const pairs = run([song({ name: "S", groups: [VERSE] }), song({ name: "T", groups: [OTHER] })], [song({ name: "S", groups: [VERSE] }), song({ name: "U", groups: [CHORUS] })]);
    expect(pairs.filter((p) => p.matchedBy === "words")).toEqual([]);
  });

  it("lists what only one side has, proposing to keep it", () => {
    const pairs = run([song({ name: "Only here", groups: [VERSE] })], [song({ name: "Only there", groups: [OTHER] })]);
    expect(pairs.map((p) => [p.bucket, p.proposed])).toEqual([
      ["onlyA", { pick: "a", reason: "only in office" }],
      ["onlyB", { pick: "b", reason: "only in stage" }],
    ]);
  });

  describe("proposes", () => {
    const at = (iso: string): Edited => ({ at: iso, source: "history" });
    const clean = (edited: Edited) => song({ name: "S", groups: [VERSE] }, "Chants/S.pro", edited);
    const messy = (edited: Edited) => song({ name: "S", groups: [{ name: "Couplet 1", slides: [["Que ton nom ", "soit glorifié"]] }] }, "Chants/S.pro", edited);

    it("fewer rule breaks first, whatever the dates", () => {
      const pair = only(run([clean(at("2020-01-01T00:00:00Z"))], [messy(at("2026-01-01T00:00:00Z"))]));
      expect(pair.later).toBe("b");
      expect(pair.proposed).toEqual({ pick: "a", reason: "fewer tier 1 rule breaks: office has 0, stage 1" });
      expect(pair.differences?.map(({ items: _items, ...d }) => d)).toEqual([
        {
          row: 0,
          group: "Couplet 1",
          decidedBy: { by: "rules", tier: 1 },
          breaks: { a: [0, 0, 0], b: [1, 0, 0] },
          pick: "a",
          reason: "fewer tier 1 rule breaks: office has 0, stage 1",
        },
      ]);
      // Each a choice of its own: the line that differs, and the slide only office has, which stage, the base, can be given as a new slide.
      expect(pair.differences?.[0].items).toEqual([
        { id: "0.0", kind: "lines", slides: { a: 0, b: 0 }, lines: { a: [0, 1], b: [0, 1] }, label: "slide 1, line 1" },
        { id: "0.1", kind: "slide", side: "a", slide: 1, label: "slide 2, only in office" },
      ]);
    });

    it("counts tier 3 last, before the dates", () => {
      const praise: RuleSet = {
        version: 1,
        rules: [{ id: "praise", check: "slide-macros", tier: 3, where: "rest", required: ["Louange"] }],
        exceptions: [],
      };
      const ruled = (macros: string[], edited: Edited) => {
        const opened = openPresentation(proFile({ name: "S", groups: [{ name: "Couplet 1", slides: [{ lines: ["Que ton nom"], macros }] }] }));
        if (opened.problem) throw new Error(opened.problem);
        return songOf("Chants/S.pro", opened.raw, opened.doc, edited, { set: praise });
      };
      // stage was edited later, but office carries the macro tier 3 asks for.
      const pair = only(run([ruled(["Louange"], at("2020-01-01T00:00:00Z"))], [ruled([], at("2026-01-01T00:00:00Z"))]));
      expect(pair.differences?.map((d) => [d.pick, d.reason, d.breaks])).toEqual([
        ["a", "fewer tier 3 rule breaks: office has 0, stage 1", { a: [0, 0, 0], b: [0, 0, 1] }],
      ]);
    });

    it("counts a slide style break once in each group it names", () => {
      // A style with no text box: every slide of the song differs from it, in both groups, one finding for the song.
      const styled: RuleSet = { version: 1, rules: [{ id: "navy", check: "slide-style", tier: 2, theme: "T", style: "S" }], exceptions: [] };
      const styles = new Map([[styleKey("T", "S"), { name: "S", baseSlide: messageType("rv.data.Slide").fromObject({}) }]]);
      const ruled = (spec: SongSpec, edited: Edited) => {
        const opened = openPresentation(proFile(spec));
        if (opened.problem) throw new Error(opened.problem);
        return songOf("Chants/S.pro", opened.raw, opened.doc, edited, { set: styled, config: { styles } });
      };
      const a = ruled({ name: "S", groups: [VERSE, CHORUS] }, at("2026-01-01T00:00:00Z"));
      expect(a.findings.map((f) => [f.rule, f.group, f.groups])).toEqual([["navy", 0, [0, 1]]]);
      expect(a.breaks).toEqual([0, 1, 0]);
      // Without the rule, b differs from a in both groups and was edited earlier: only the rules can pick b.
      const b = song({ name: "S", groups: [{ ...VERSE, slides: [["Que ton nom"], ["Pour toujours"]] }, { ...CHORUS, name: "Refrain" }] }, "Chants/S.pro", at("2020-01-01T00:00:00Z"));
      b.groups[1].slides[0].lines = ["Gloire à toi !"];
      const pair = only(run([a], [b]));
      expect(pair.differences?.map((d) => [d.group, d.pick, d.breaks])).toEqual([
        ["Couplet 1", "b", { a: [0, 1, 0], b: [0, 0, 0] }],
        ["Refrain", "b", { a: [0, 1, 0], b: [0, 0, 0] }],
      ]);
    });

    it("then the later edit", () => {
      const other = song({ name: "S", groups: [{ name: "Couplet 1", slides: [["Que ton nom", "soit béni"]] }] }, "Chants/S.pro", at("2026-03-04T00:00:00Z"));
      const pair = only(run([other], [clean(at("2025-01-01T00:00:00Z"))]));
      expect(pair.proposed).toEqual({ pick: "a", reason: "office edited later (2026-03-04 against 2025-01-01)" });
      expect(pair.differences?.map((d) => d.decidedBy)).toEqual([{ by: "date", source: "history" }]);
      expect(decidedByText(pair.differences![0].decidedBy, labels, "b")).toBe("edit date (the workspace's history)");
      expect(only(run([clean(at("2025-01-01T00:00:00Z"))], [{ ...other, edited: at("2026-03-04T00:00:00Z") }])).proposed).toEqual({
        pick: "b",
        reason: "stage edited later (2026-03-04 against 2025-01-01)",
      });
      expect(only(run([{ ...other, edited: at("2026-03-04T00:00:00Z") }], [clean(at("2026-03-04T00:00:00Z"))])).proposed).toEqual({
        pick: "b",
        reason: "edited at the same time; stage is the base",
      });

      const since = song({ name: "S", groups: [{ name: "Couplet 1", slides: [["Que ton nom", "soit béni"]] }] }, "Chants/S.pro", at("2026-11-10T00:00:00Z"));
      const untouched = clean({ source: "none", notAfter: "2026-11-07T16:50:47.000Z" });
      expect(only(run([since], [untouched])).proposed).toEqual({ pick: "a", reason: "office edited later (2026-11-10 against not after 2026-11-07)" });
    });

    it("each difference on its own, keeping the base and taking the other's better groups", () => {
      const better = { name: "Refrain", slides: [["Gloire à toi"]] };
      const worse = { name: "Refrain", slides: [["Gloire à toi,"]] };
      const office = song({ name: "S", groups: [VERSE, better] });
      const stage = song({ name: "S", groups: [{ name: "Couplet 1", slides: [["Que ton nom", "soit béni"]] }, worse] });
      const pair = only(run([office], [stage]));
      expect(pair.differences?.map((d) => [d.group, d.pick, d.reason])).toEqual([
        ["Couplet 1", "b", "no edit dates since the upgrade to tell them apart; stage is the base"],
        ["Refrain", "a", "fewer tier 1 rule breaks: office has 0, stage 1"],
      ]);
      expect(pair.proposed).toEqual({ pick: "b", reason: "stage is the base; take office's version at 1 of 2 differences" });
      expect(pair.differences?.map((d) => d.decidedBy)).toEqual([{ by: "base" }, { by: "rules", tier: 1 }]);
      // office, which is not the base, has the better Refrain to offer.
      expect(offered(pair, "b").map((d) => d.group)).toEqual(["Refrain"]);
      expect(offersText([pair], labels, "b")).toBe("S:\n  [Refrain] rule breaks, tier 1");
      // stage's Couplet 1 is kept by default, not ranked: nothing stage has to offer, whichever side is asked about.
      expect(offered(pair, "a")).toEqual([]);
      // Two songs of one name in different folders are told apart by their file.
      const elsewhere = { ...pair, b: { ...pair.b!, file: "Archives/S.pro" } };
      expect(offersText([pair, elsewhere], labels, "b")).toBe(
        "S (Chants/S.pro):\n  [Refrain] rule breaks, tier 1\nS (Archives/S.pro):\n  [Refrain] rule breaks, tier 1"
      );
    });

    it("keeps a group only one side has, whatever its breaks, and leaves it to a person", () => {
      const extra = { name: "Pont", slides: [["Avec une virgule,"]] };
      const pair = only(run([song({ name: "S", groups: [VERSE] })], [song({ name: "S", groups: [VERSE, extra] })]));
      expect(pair.differences?.map((d) => [d.group, d.pick, d.reason])).toEqual([
        ["Pont", "b", "only stage has this group: kept, for you to decide"],
      ]);
      expect(pair.differences?.[0].decide).toBe(true);
      expect(pair.differences?.[0].decidedBy).toEqual({ by: "kept" });
      // Kept, not ranked: not something office, or stage, has to offer.
      expect(offered(pair, "a")).toEqual([]);
    });

    it("keeps a group only the side that is not the base has, too", () => {
      const extra = { name: "Pont", slides: [["Avec une virgule,"]] };
      const pair = only(run([song({ name: "S", groups: [VERSE, extra] })], [song({ name: "S", groups: [VERSE] })]));
      expect(pair.differences?.map((d) => [d.group, d.pick, d.reason])).toEqual([
        ["Pont", "a", "only office has this group: kept, for you to decide"],
      ]);
      expect(pair.proposed).toEqual({ pick: "a", reason: "only office has this group: kept, for you to decide", decide: true });
    });

    it("leaves the whole song to a person when it keeps a group, never calling the kept group better", () => {
      const extra = { name: "Pont", slides: [["Rien d'autre"]] };
      const better = { name: "Refrain", slides: [["Gloire à toi"]] };
      const worse = { name: "Refrain", slides: [["Gloire à toi,"]] };
      const all = only(run([song({ name: "S", groups: [VERSE, better, extra] })], [song({ name: "S", groups: [VERSE, worse] })]));
      expect(all.proposed).toEqual({ pick: "a", reason: "take office's version at all 2 differences; 1 group only one side has, kept for you to decide", decide: true });
      const none = only(run([song({ name: "S", groups: [VERSE, worse] })], [song({ name: "S", groups: [VERSE, better, extra] })]));
      expect(none.proposed).toEqual({ pick: "b", reason: "keep stage's version at all 2 differences; 1 group only one side has, kept for you to decide", decide: true });
      const mixed = only(run([song({ name: "S", groups: [VERSE, better] })], [song({ name: "S", groups: [VERSE, worse, extra] })]));
      expect(mixed.proposed).toEqual({
        pick: "b",
        reason: "stage is the base; take office's version at 1 of 2 differences; 1 group only one side has, kept for you to decide",
        decide: true,
      });
    });

    it("then the base: the main workspace, or the first named when neither is", () => {
      const other = song({ name: "S", groups: [{ name: "Couplet 1", slides: [["Que ton nom", "soit béni"]] }] });
      expect(only(run([other], [clean({ source: "none" })])).proposed).toEqual({
        pick: "b",
        reason: "no edit dates since the upgrade to tell them apart; stage is the base",
      });
      expect(only(run([other], [clean({ source: "none" })], "elsewhere")).proposed).toEqual({
        pick: "a",
        reason: "no edit dates since the upgrade to tell them apart; office is the base",
      });
    });
  });

  it("sums up in counts, without a word of the songs", () => {
    const pairs = run(
      [song({ name: "Same", groups: [VERSE] }), song({ name: "Spaced", groups: [VERSE] }), song({ name: "Gone", groups: [CHORUS] })],
      [song({ name: "Same", groups: [VERSE] }), song({ name: "Spaced", groups: [{ ...VERSE, name: `Couplet${NBSP}1` }] }), song({ name: "New", groups: [OTHER] })]
    );
    const summary = summarise(pairs, { label: "office", songs: 3, failures: 0 }, { label: "stage", songs: 3, failures: 0 }, "b");
    expect(summary).toMatchObject({
      matched: 2,
      byName: 2,
      buckets: { identical: 1, groups: 1, onlyA: 1, onlyB: 1, different: 0 },
      later: { unknown: 1 },
    });
    const text = summaryText(summary);
    expect(text).toContain("Matched 2 songs (by ID 0, by name 2, by words 0)");
    expect(text).toContain("1 group names only");
    expect(text).toContain("Only in office: 1 · only in stage: 1");
    expect(summary.decidedBy).toEqual({ tier1: 0, tier2: 0, tier3: 0, date: 0, base: 1, kept: 0 });
    expect(text).toContain("Differences decided by rule breaks: tier 1 0, tier 2 0, tier 3 0; by edit date 0; stage by default 1; kept for you 0");
    expect(text).toContain("office has something the ranking prefers in 0 songs");
    expect(text).not.toContain("glorifié");
  });
});

describe("the side-by-side view", () => {
  const groups = (spec: SongSpec["groups"]): Group[] => song({ name: "x", groups: spec }).groups;
  const named = (...names: string[]) => names.map((name) => ({ name, slides: [] }));

  it("lines up groups by name, sets renamed ones beside each other and leaves extras alone", () => {
    const rows = alignGroups(named("Intro", "Couplet 1", "Refrain", "Pause"), named("Intro", "Verse 1", "Refrain", "Pont", `Pause`));
    expect(rows.map(([a, b]) => [a?.name, b?.name])).toEqual([
      ["Intro", "Intro"],
      ["Couplet 1", "Verse 1"],
      ["Refrain", "Refrain"],
      [undefined, "Pont"],
      ["Pause", "Pause"],
    ]);
    expect(alignGroups(named("Couplet 1"), named(`couplet${NBSP}1`)).map(([a, b]) => [a?.name, b?.name])).toEqual([["Couplet 1", `couplet${NBSP}1`]]);
  });

  it("marks the words and macros one side has and the other does not", () => {
    const [row] = sideBySide(
      groups([{ name: "Refrain", slides: [{ lines: ["Gloire à toi Seigneur"], macros: ["Louange"] }] }]),
      groups([{ name: "Refrain", slides: [{ lines: ["Gloire à Toi Seigneur,"], macros: ["Bienvenue"] }] }])
    );
    expect(row.a!.slides[0]).toEqual({ macros: [["Louange"]], lines: [["Gloire à ", ["toi Seigneur"]]] });
    expect(row.b!.slides[0]).toEqual({ macros: [["Bienvenue"]], lines: [["Gloire à ", ["Toi Seigneur,"]]] });
  });

  it("marks a macro run twice on one side and once on the other, and two swapped, in order", () => {
    const slide = (macros: string[]) => groups([{ name: "R", slides: [{ lines: ["Amen"], macros }] }]);
    const [twice] = sideBySide(slide(["Fondu", "Fondu"]), slide(["Fondu"]));
    expect(twice.a!.slides[0].macros).toEqual(["Fondu", ["Fondu"]]);
    expect(twice.b!.slides[0].macros).toEqual(["Fondu"]);
    // One pairing for both sides: the macro kept on the left is the one kept on the right.
    const [swapped] = sideBySide(slide(["Fondu", "Noir"]), slide(["Noir", "Fondu"]));
    const keptOn = (macros: Run[]) => macros.filter((m) => typeof m === "string");
    const markedOn = (macros: Run[]) => macros.filter(Array.isArray).map(([m]) => m);
    expect(keptOn(swapped.a!.slides[0].macros)).toEqual(keptOn(swapped.b!.slides[0].macros));
    expect(markedOn(swapped.a!.slides[0].macros)).toEqual(markedOn(swapped.b!.slides[0].macros));
    expect(keptOn(swapped.a!.slides[0].macros)).toHaveLength(1);
  });

  it("marks a space of another kind, or a doubled one, between words both sides share", () => {
    const [row] = sideBySide(groups([{ name: "R", slides: [["Que ton nom"]] }]), groups([{ name: "R", slides: [["Que\u00a0ton  nom"]] }]));
    expect(row.a!.slides[0].lines[0]).toEqual(["Que", [" "], "ton", [" "], "nom"]);
    expect(row.b!.slides[0].lines[0]).toEqual(["Que", ["\u00a0"], "ton", ["  "], "nom"]);
  });

  it("marks a line or slide break the other side does not have", () => {
    const [row] = sideBySide(
      groups([{ name: "R", slides: [["il est vivant, il est vivant"], ["alors"]] }]),
      groups([{ name: "R", slides: [["il est vivant,", "il est vivant", "alors"]] }])
    );
    expect(row.a!.slides[0].split).toBe(true);
    expect(row.b!.slides[0].lines[0]).toEqual(["il est vivant,", [BREAK]]);
    expect(row.b!.slides[0].split).toBeUndefined();
  });

  it("marks the whole of a group the other side does not have", () => {
    const rows = sideBySide(groups([VERSE]), groups([VERSE, CHORUS]));
    expect(rows[1]).toEqual({ b: { name: ["Refrain"], slides: [{ macros: [["Louange"]], lines: [[["Gloire à toi"]]] }] } });
  });
});

describe("the file a ProPresenter 22 song was made from", () => {
  const id = "33333333-0000-4000-8000-000000000003";
  const at = (file: string, name: string, uuid?: string) => song({ name, uuid, groups: [VERSE] }, file);

  it("is the one with its uuid, or among copies sharing it, the one at its path, else the only one of its name", () => {
    const own = at("Chants/A.pro", "A", id);
    const copy = at("Chants/Z.pro", "Z", id);
    const match = legacyMatcher([copy, own]);
    expect(match(at("Chants/A.pro", "A", id))).toBe(own);
    expect(match(at("Ailleurs/A.pro", "A", id))).toBe(own);
    expect(match(at("Ailleurs/B.pro", "B", id))).toBeUndefined();
    expect(legacyMatcher([own])(at("Ailleurs/B.pro", "B", id))).toBe(own);
  });

  it("is never a file at its path whose uuid differs", () => {
    expect(legacyMatcher([at("Chants/A.pro", "A", id)])(at("Chants/A.pro", "A", "44444444-0000-4000-8000-000000000004"))).toBeUndefined();
    // A file that carries no uuid is matched by its path.
    const plain = { ...at("Chants/A.pro", "A"), id: undefined };
    expect(legacyMatcher([plain])(at("Chants/A.pro", "A", id))).toBe(plain);
  });

  it("goes by the exact spelling where a case-sensitive file system holds two paths that differ only in case", () => {
    const upper = at("Chants/A.pro", "A", id);
    const lower = at("Chants/a.pro", "a", id);
    expect(legacyMatcher([lower, upper])(at("Chants/A.pro", "A", id))).toBe(upper);
    expect(legacyMatcher([upper, lower])(at("Chants/a.pro", "a", id))).toBe(lower);
    // Neither spelled as the song is, and their names alike: no date rather than a guess.
    expect(legacyMatcher([upper, lower])(at("chants/A.PRO", "A", id))).toBeUndefined();
  });
});
