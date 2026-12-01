import { describe, expect, it } from "vitest";
import { plannedChange } from "../planning";

/** A structural change as a plan shows it to the model and the person. */
describe("a planned group rename", () => {
  const rename = (before: object, after: object) =>
    plannedChange(1, { kind: "renameGroup", groupIndex: 0, groupUuid: "g", slides: [0], before: { name: "A", ...before }, after: { name: "B", ...after } });

  it("says a tie the same way on both sides, though the file keeps only its uuid", () => {
    const uuid = "143B5F28-EE09-47B3-AB92-825B1DEF1841";
    const planned = rename({ link: { uuid } }, { link: { uuid, name: "Refrain" } });
    expect(planned.kind === "renameGroup" && [planned.before.linkedTo, planned.after.linkedTo]).toEqual([uuid, `Refrain (${uuid})`]);
    // A name kept without a uuid, and no tie at all.
    const nameOnly = rename({ link: { name: "Refrain" } }, {});
    expect(nameOnly.kind === "renameGroup" && [nameOnly.before.linkedTo, nameOnly.after.linkedTo]).toEqual(["Refrain", undefined]);
    // A tie that keeps neither still says there is one.
    const neither = rename({ link: {} }, {});
    expect(neither.kind === "renameGroup" && neither.before.linkedTo).toBe("");
  });
});
