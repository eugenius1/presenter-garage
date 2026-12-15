import { describe, expect, it } from "vitest";
import { createI18n } from "@presenter-garage/core/i18n/core";
import { checkFindingHeading, type CheckFinding } from "../operations/check";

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
