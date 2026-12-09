import { describe, expect, it } from "vitest";
import type { RevertGap } from "@presenter-garage/core/lib/revert";
import type { StructureDifference } from "@presenter-garage/core/lib/structure-diff";
import { syntheticBridgeSong } from "@presenter-garage/core/lib/__tests__/synthetic";
import { open } from "../presentations";
import { differenceSentence, differences, gapSentence } from "../workspace-revert";

/**
 * What a refused revert says: one sentence for each thing no edit can put
 * back, and one for each way the presentation would still differ from the
 * revision, said from the revision's side.
 */

const at = { slide: 4, group: "Chorus" };

describe("a revert refused", () => {
  it("says each thing no edit can put back", () => {
    const said: [RevertGap, string][] = [
      [{ kind: "slideGone", at }, "slide 4 (“Chorus”) of that revision was deleted since; putting it back would make a new slide"],
      [{ kind: "groupGone", name: "Bridge" }, "the group “Bridge” was deleted since; putting it back would make a new group"],
      [{ kind: "groupsReordered" }, "the groups come in another order now, and no edit moves a group"],
      [{ kind: "noUuid" }, "a slide or a group has no uuid to match it by"],
      [{ kind: "unplaced", at: { slide: 8, group: "" } }, "slide 8 of that revision was in no group then and is in one now, or the other way round"],
      [{ kind: "boxes", at }, "slide 4 (“Chorus”) of that revision has other text boxes now than it had, or two that cannot be told apart"],
      [
        { kind: "macros", at },
        "slide 4 (“Chorus”) of that revision was given a macro since, or its macros were reordered or switched on or off, or more than one taken off, which no edit undoes",
      ],
      [{ kind: "blankLine", at }, "slide 4 (“Chorus”) of that revision had a blank line since taken out, and a line added back needs words"],
    ];
    for (const [gap, sentence] of said) expect(gapSentence(gap)).toBe(sentence);
  });

  it("says each way it would still differ, from the revision's side", () => {
    const said: [StructureDifference, string][] = [
      [{ kind: "groupAdded", name: "Tag" }, "a group “Tag” the revision does not have"],
      [{ kind: "groupRemoved", name: "Tag" }, "no group “Tag”, which the revision has"],
      [{ kind: "groupRenamed", from: "Chorus", to: "Refrain" }, "the group “Chorus” named “Refrain”"],
      [{ kind: "groupRecoloured", name: "Chorus", from: "none", to: "red" }, "the group “Chorus” coloured red where the revision has no colour"],
      [{ kind: "groupRecoloured", name: "Chorus", from: "red", to: "none" }, "the group “Chorus” with no colour where the revision has red"],
      [{ kind: "groupRelinked", name: "Chorus", from: "", to: "Refrain" }, "the group “Chorus” tied to the configured group “Refrain” where the revision has it tied to no configured group"],
      [{ kind: "groupRelinked", name: "Chorus", from: "Refrain", to: "" }, "the group “Chorus” tied to no configured group where the revision has it tied to the configured group “Refrain”"],
      [{ kind: "groupsReordered", from: ["A", "B"], to: ["B", "A"] }, "the groups in another order"],
      [{ kind: "slideAdded", at }, "a slide 4 (“Chorus”) the revision does not have"],
      [{ kind: "slideRemoved", at }, "no slide 4 (“Chorus”), which the revision has"],
      [{ kind: "slideMoved", from: at, to: { slide: 8, group: "Bridge" } }, "slide 4 (“Chorus”) of the revision at slide 8 (“Bridge”)"],
      [{ kind: "macroAdded", at, macro: "Louange" }, "the macro “Louange” on slide 4 (“Chorus”), which the revision does not have there"],
      [{ kind: "macroRemoved", at, macro: "Louange" }, "no macro “Louange” on slide 4 (“Chorus”), which the revision has there"],
      [{ kind: "macroSwitched", at, macro: "Louange", on: true }, "the macro “Louange” on slide 4 (“Chorus”) switched on"],
      [{ kind: "macroSwitched", at, macro: "Louange", on: false }, "the macro “Louange” on slide 4 (“Chorus”) switched off"],
      [{ kind: "macrosReordered", at, from: ["A", "B"], to: ["B", "A"] }, "the macros on slide 4 (“Chorus”) in another order"],
      [{ kind: "arrangementAdded", name: "Long" }, "an arrangement “Long” the revision does not have"],
      [{ kind: "arrangementRemoved", name: "Long" }, "no arrangement “Long”, which the revision has"],
      [{ kind: "arrangementRenamed", from: "Long", to: "Full" }, "the arrangement “Long” named “Full”"],
      [{ kind: "arrangementChanged", name: "Short", from: ["Chorus"], to: ["Chorus", "Bridge"] }, "the arrangement “Short” as Chorus, Bridge where the revision has Chorus"],
    ];
    for (const [difference, sentence] of said) expect(differenceSentence(difference)).toBe(sentence);
    // A tie by uuid alone, named from ProPresenter's list, never shown as a uuid.
    const uuid = "6FC89D62-FFB6-40C9-8CF9-460347E2CA50";
    const names = (u: string) => (u.toLowerCase() === uuid.toLowerCase() ? "Groupe" : undefined);
    expect(differenceSentence({ kind: "groupRelinked", name: "Groupe", from: uuid, to: "0C9ECDC2-6BCC-4198-A05D-1DB44D05B748" }, names)).toBe(
      "the group “Groupe” tied to a configured group ProPresenter no longer lists where the revision has it tied to the configured group “Groupe”"
    );
  });
});

describe("what still differs from a revision", () => {
  const song = (edit?: (doc: any) => void) => open("Song.pro", syntheticBridgeSong(edit));
  const cue = (doc: any, name: string) => doc.cues.find((c: any) => c.name === name);
  const words = (doc: any, name: string, text: string) => {
    const element = cue(doc, name).actions[0].slide.presentation.base_slide.elements[0].element;
    element.text.rtf_data = new TextEncoder().encode(`{\\rtf1\\ansi ${text}}`);
  };

  it("counts the text boxes whose words differ", () => {
    expect(differences(song((doc) => words(doc, "Leading", "Other")), song())).toEqual(["other words than the revision's in 1 text box"]);
    expect(
      differences(
        song((doc) => {
          words(doc, "Leading", "Other");
          words(doc, "Clean", "Others");
        }),
        song()
      )
    ).toEqual(["other words than the revision's in 2 text boxes"]);
  });

  it("says, without naming it, a macro recorded under another name than the revision has", () => {
    const renamed = song((doc) => {
      cue(doc, "Leading").actions[1].macro.identification.parameter_name = "Other";
    });
    expect(differences(renamed, song())).toEqual(["a group or a macro recorded otherwise than the revision has it (a name, a collection or a tie)"]);
  });
});
