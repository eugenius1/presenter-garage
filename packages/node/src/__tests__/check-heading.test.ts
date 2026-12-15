import { describe, expect, it } from "vitest";
import { createI18n } from "@presenter-garage/core/i18n/core";
import type { SongFinding } from "../commands/song";
import { checkFindingHeading, checkResult, type CheckFinding } from "../operations/check";
import type { Source } from "../commands/source";
import type { LoadedRules } from "../rules";

/**
 * A finding as the command line heads it, from the lean shape every
 * surface answers: a group only where the slide has one, and an exception
 * as `true` where it gives no reason.
 */
describe("a check finding's heading", () => {
  const i18n = createI18n("en");
  const finding: CheckFinding = { rule: "trailing-space", slideIndex: 2, message: "Ends with a space" };

  it("names the slide, and its group where it has one", () => {
    expect(checkFindingHeading(finding, 1, i18n)).toMatch(/^slide 3: Ends with a space \(trailing-space, /);
    expect(checkFindingHeading({ ...finding, groupName: "Refrain" }, 1, i18n)).toMatch(/^slide 3 \[Refrain\]: /);
  });

  it("says an exception, with its reason where it gives one", () => {
    const plain = checkFindingHeading(finding, 2, i18n);
    const excepted = checkFindingHeading({ ...finding, excepted: true }, 2, i18n);
    const reasoned = checkFindingHeading({ ...finding, excepted: "Sung that way" }, 2, i18n);
    expect(excepted).not.toBe(plain);
    expect(reasoned).toContain("Sung that way");
  });
});

/**
 * A slide-style rule says its look differences at its own tier and a text
 * box's own font at tier 3: `totals` gives the rule's tier, and a finding
 * says its own only where it is another.
 */
describe("a rule whose findings are of two tiers", () => {
  const i18n = createI18n("en");
  const about = { kind: "slideStyle", theme: "Chants", style: "Paroles" } as const;
  const look: SongFinding = {
    rule: "look",
    check: "slide-style",
    tier: 2,
    slideIndex: 0,
    detail: { ...about, differences: [{ property: "fill", slides: [0] }] },
    value: "Paroles",
  } as SongFinding;
  const font: SongFinding = {
    ...look,
    tier: 3,
    slideIndex: 1,
    detail: { ...about, differences: [{ property: "text.attributes.font", slides: [1] }], boxFontOnly: true },
  } as SongFinding;
  const source = {
    label: "Songs",
    root: "/Songs",
    kind: "folder",
    libraries: false,
    // The tier-3 note first, so the rule's tier is not taken from whichever finding comes first.
    songs: [{ file: "/Songs/Song.pro", name: "Song", findings: [font, look] }],
    failures: [],
    truncated: false,
    ruleNotes: [],
  } as unknown as Source;
  const loaded = {
    set: { rules: [{ id: "look", check: "slide-style", tier: 2, theme: "Chants", style: "Paroles" }], exceptions: [] },
    stale: false,
    defaulted: false,
  } as unknown as LoadedRules;

  it("gives the rule's tier in totals, and the other tier on the finding of it", () => {
    const result = checkResult(source, loaded, i18n);
    expect(result.totals).toEqual({ look: { tier: 2, breaks: 2 } });
    const [first, second] = result.files![0].findings!;
    expect(first.tier).toBe(3);
    expect(second).not.toHaveProperty("tier");
    expect(checkFindingHeading(first, result.totals.look.tier, i18n)).toContain("tier 3");
    expect(checkFindingHeading(second, result.totals.look.tier, i18n)).toContain("tier 2");
  });
});
