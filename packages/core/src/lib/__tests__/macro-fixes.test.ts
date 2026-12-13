import { describe, expect, it } from "vitest";
import { decodeMacrosDocument, readMacros } from "../configuration";
import { examine } from "../examine";
import { applyFixes } from "../fixes";
import { decodePresentation, encodePresentation, openPresentation, type PresentationDoc } from "../presentation";
import { checkRules, type Rule, type RuleSet } from "../rules";
import { readStructure } from "../structure";
import { macroSource, missingMacroFixes, sameAsShown, shownAs } from "../macro-fixes";
import { MACROS, syntheticMacroSong, syntheticMacrosFile, syntheticTextPresentation } from "./synthetic";

/*
 * The macro song's slides: 0 Clean (Bienvenue), 1 Leading, 2 Trailing,
 * 3 Gap (Louange, and Lumières switched off), 4 Doubled, 6 Comma (Louange
 * each), 5 Empty and 7 Punctuation (none). With no "first" rule, "rest" is
 * every slide.
 */

const configured = { macros: readMacros(decodeMacrosDocument(syntheticMacrosFile())) };
const rules = (...list: Rule[]): RuleSet => ({ version: 1, rules: list, exceptions: [] });
const opened = (bytes: Uint8Array) => {
  const one = openPresentation(bytes);
  if (one.problem) throw new Error(one.problem);
  return one;
};
const findings = (doc: PresentationDoc, set: RuleSet) => checkRules(doc, set, { song: "Macro Song" }, configured);

describe("the macros a team's rules find missing", () => {
  const { doc, raw } = opened(syntheticMacroSong());

  it("plans adding each to its slide from ProPresenter's list, and nothing else the rule found", () => {
    const set = rules({ id: "praise", check: "slide-macros", tier: 3, where: "rest", required: ["Louange"], max: 1 });
    const fixes = missingMacroFixes(raw, findings(doc, set), configured);

    // Slide 3 has one macro too many and gets no fix for it: only what is missing is offered.
    expect(fixes.map((fix) => [fix.slideIndex, fix.macro, fix.change?.kind])).toEqual([
      [0, "Louange", "addMacro"],
      [5, "Louange", "addMacro"],
      [7, "Louange", "addMacro"],
    ]);
    expect(fixes[1].change).toMatchObject({ slideIndex: 5, macro: { name: "Louange", uuid: MACROS.louange.uuid } });
  });

  it("offers one fix for a macro two rules find missing on one slide, and none for a finding excepted", () => {
    const two = rules(
      { id: "a", check: "slide-macros", tier: 3, where: "rest", required: ["Louange"] },
      { id: "b", check: "slide-macros", tier: 2, where: "rest", required: ["Louange"] }
    );
    expect(missingMacroFixes(raw, findings(doc, two), configured).map((fix) => fix.slideIndex)).toEqual([0, 5, 7]);

    const excepted = { ...rules({ id: "a", check: "slide-macros", tier: 3, where: "rest", required: ["Louange"] }), exceptions: [{ rule: "a", song: "Macro Song", reason: "read" }] };
    expect(missingMacroFixes(raw, findings(doc, excepted), configured)).toEqual([]);
  });

  it("offers a macro once on a slide, though the rules name it twice", () => {
    // ProPresenter's list knows Louange by a second name too, as after a rename.
    const twice = { macros: [...configured.macros, { name: "Praise", uuid: MACROS.louange.uuid, collections: [] }] };
    const set = rules({ id: "a", check: "slide-macros", tier: 3, where: "rest", required: ["Louange", "Praise"] });
    const found = checkRules(doc, set, { song: "Macro Song" }, twice);
    expect(missingMacroFixes(raw, found, twice).map((fix) => [fix.slideIndex, fix.macro])).toEqual([
      [0, "Louange"],
      [5, "Louange"],
      [7, "Louange"],
    ]);
  });

  it("offers a macro whatever it is named, a name spelling its own uuid included", () => {
    const odd = { name: "uuid:00000000-0000-4000-8000-000000000001", uuid: "00000000-0000-4000-8000-000000000001", collections: [] };
    const listed = { macros: [...configured.macros, odd] };
    const set = rules({ id: "a", check: "slide-macros", tier: 3, where: "rest", required: [odd.name] });
    const fixes = missingMacroFixes(raw, checkRules(doc, set, { song: "Macro Song" }, listed), listed);
    expect(fixes.map((fix) => [fix.slideIndex, fix.change?.macro.uuid])).toEqual([0, 1, 2, 3, 4, 5, 6, 7].map((slide) => [slide, odd.uuid]));
  });

  it("offers no second copy of a macro on its slide but switched off", () => {
    const set = rules({ id: "a", check: "slide-macros", tier: 3, where: "rest", required: ["Lumières"] });
    const gap = missingMacroFixes(raw, findings(doc, set), configured).find((fix) => fix.slideIndex === 3);
    expect(gap).toMatchObject({ macro: "Lumières", refusal: "unchanged" });
    expect(gap?.change).toBeUndefined();
  });

  it("says why, rather than offering a change, when a macro cannot be added", () => {
    const set = rules({ id: "x", check: "slide-macros", tier: 3, where: "rest", required: ["Nowhere"] });
    const fixes = missingMacroFixes(raw, findings(doc, set), configured);
    expect(fixes.length).toBeGreaterThan(0);
    for (const fix of fixes) expect([fix.change, fix.refusal]).toEqual([undefined, "unknownMacro"]);
  });

  it("adds a macro planned this way through applyFixes, as any other", () => {
    const set = rules({ id: "praise", check: "slide-macros", tier: 3, where: "rest", required: ["Louange"] });
    const changes = missingMacroFixes(raw, findings(doc, set), configured).map((fix) => fix.change!);
    const after = applyFixes(syntheticMacroSong(), changes);
    const slides = readStructure(opened(after).raw).slides;
    expect(slides[5].macros.map((m) => m.name)).toEqual(["Louange"]);
    expect(slides[7].macros.map((m) => m.name)).toEqual(["Louange"]);
  });

  it("tells a change as shown from another, whatever number either was given", () => {
    const set = rules({ id: "praise", check: "slide-macros", tier: 3, where: "rest", required: ["Louange"] });
    const [, five, seven] = missingMacroFixes(raw, findings(doc, set), configured).map((fix) => shownAs(fix.change!));
    expect(sameAsShown(five, { ...five, n: 4 })).toBe(true);
    expect(sameAsShown(five, seven)).toBe(false);
  });
});

describe("where ProPresenter's list cannot be read", () => {
  const { raw } = opened(syntheticMacroSong());

  it("adds from the macros the presentation's own slides trigger, by the uuid they record", () => {
    const { macros } = macroSource({}, raw);
    expect(macros?.map((m) => [m.name, m.uuid])).toEqual([
      ["Bienvenue", MACROS.bienvenue.uuid],
      ["Louange", MACROS.louange.uuid],
      ["Lumières", MACROS.lumieres.uuid],
    ]);
    // A list there is the truth, and nothing is taken from the slides.
    expect(macroSource(configured, raw)).toBe(configured);
  });

  it("keeps each collection the slides record a macro in, once", () => {
    const doc = decodePresentation(syntheticMacroSong()) as any;
    const louanges = doc.cues.flatMap((cue: any) => (cue.actions ?? []).filter((a: any) => a.macro?.identification?.parameter_name === "Louange"));
    expect(louanges.length).toBeGreaterThan(2);
    const collection = (name: string, uuid: string) => ({ parameter_name: name, parameter_uuid: { string: uuid } });
    louanges.forEach((action: any, i: number) => {
      action.macro.identification.parent_collection = i === 0 ? collection("Culte", "c0000000-0000-4000-8000-000000000002") : collection("Default", "C0000000-0000-4000-8000-000000000001");
    });
    const louange = macroSource({}, opened(encodePresentation(doc)).raw).macros?.find((m) => m.name === "Louange");
    expect(louange?.collections).toEqual(["Culte", "Default"]);
    expect(louange?.collectionRefs?.map((c) => c.uuid?.toLowerCase())).toEqual(["c0000000-0000-4000-8000-000000000002", "c0000000-0000-4000-8000-000000000001"]);
  });

  it("leaves out a name the slides record with two uuids, since which macro it means cannot be told", () => {
    const doc = decodePresentation(syntheticMacroSong()) as any;
    const comma = doc.cues.find((cue: any) => cue.name === "Comma");
    comma.actions.find((a: any) => a.macro).macro.identification.parameter_uuid.string = "0badc0de-0000-4000-8000-000000000009";
    const bytes = encodePresentation(doc);
    expect(macroSource({}, opened(bytes).raw).macros?.map((m) => m.name)).toEqual(["Bienvenue", "Lumières"]);
  });

  it("offers each missing macro in examine, among the slides around it", () => {
    const set = rules({ id: "praise", check: "slide-macros", tier: 3, where: "rest", required: ["Bienvenue"] });
    const one = examine("Macro Song.pro", syntheticMacroSong(), (doc) => checkRules(doc, set, { song: "Macro Song" }));
    expect(one.macroFixes?.map((fix) => [fix.slideIndex, fix.change?.macro.uuid])).toEqual(
      [1, 2, 3, 4, 5, 6, 7].map((slide) => [slide, MACROS.bienvenue.uuid])
    );
    expect(one.context.map((slide) => slide.slideIndex)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it("offers none, saying why, in a presentation no slide of which triggers a macro", () => {
    const set = rules({ id: "praise", check: "slide-macros", tier: 3, where: "rest", required: ["Louange"] });
    const one = examine("Song.pro", syntheticTextPresentation("Song"), (doc) => checkRules(doc, set, { song: "Song" }));
    expect(one.macroFixes?.length).toBeGreaterThan(0);
    expect(new Set(one.macroFixes?.map((fix) => fix.refusal))).toEqual(new Set(["noMacroList"]));
  });
});
