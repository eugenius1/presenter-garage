import { describe, expect, it } from "vitest";
import { decodeMacrosDocument, readMacros } from "../configuration";
import { openPresentation } from "../presentation";
import { boxEdits, revertEdits, type RevertSide } from "../revert";
import { readStructure, type PresentationStructure } from "../structure";
import { expectStructure } from "../structure-apply";
import { planStructure } from "../structure-plan";
import { MACROS, syntheticBridgeSong, syntheticMacrosFile } from "./synthetic";

/**
 * A revert worked out as ordinary edits: every difference between a
 * presentation now and as it read then that an edit can make, made as one,
 * and every one it cannot said as a gap. Both versions are the synthetic
 * bridge song, one of them changed, so their uuids are the same: Couplet 1
 * holds slides 1-2, Chorus 3-7 and Bridge 8.
 */

type Json = any;

const side = (bytes: Uint8Array): RevertSide => {
  const opened = openPresentation(bytes);
  if (opened.problem) throw new Error(opened.problem);
  return { raw: opened.raw, doc: opened.doc };
};

const song = (edit?: (doc: Json) => void) => side(syntheticBridgeSong(edit));

/** Each group with its slides by cue uuid, and the arrangements, as a revert must leave them. */
const shape = (s: PresentationStructure) => ({
  groups: s.groups.map((g) => [g.name, g.cues]),
  arrangements: s.arrangements.map((a) => [a.name, a.groups]),
  macros: s.slides.map((slide) => slide.macros.map((m) => [m.uuid, m.enabled])),
});

/** The structure `now` would have once the revert's structural changes are made. */
function reverted(now: RevertSide, then: RevertSide) {
  const { structure, gaps } = revertEdits(now, then);
  expect(gaps).toEqual([]);
  return expectStructure(readStructure(now.raw), planStructure(now.raw, structure, { macros: readMacros(decodeMacrosDocument(syntheticMacrosFile())) }));
}

/** A cue, by its name. */
const cue = (doc: Json, name: string) => doc.cues.find((c: Json) => c.name === name);

/** Take a cue out of its group, and out of the presentation unless `keep`. */
function drop(doc: Json, name: string, keep = false) {
  const id = cue(doc, name).uuid.string;
  for (const g of doc.cue_groups) g.cue_identifiers = g.cue_identifiers.filter((c: Json) => c.string !== id);
  if (!keep) doc.cues = doc.cues.filter((c: Json) => c.uuid.string !== id);
}

describe("the line edits that put a box's words back", () => {
  it("are none for the same lines", () => {
    expect(boxEdits(3, ["a", "b"], ["a", "b"])).toEqual([]);
  });

  it("replace a line one for one", () => {
    expect(boxEdits(3, ["a", "x", "c"], ["a", "b", "c"])).toEqual([{ boxIndex: 3, lineIndex: 1, text: "b" }]);
  });

  it("remove a line added since", () => {
    expect(boxEdits(3, ["a", "x", "b"], ["a", "b"])).toEqual([{ boxIndex: 3, lineIndex: 1, text: null }]);
  });

  it("add a line removed since after the line before it, or before the first", () => {
    expect(boxEdits(3, ["a", "b"], ["a", "n", "b"])).toEqual([{ boxIndex: 3, lineIndex: 0, text: "n", insert: "after" }]);
    expect(boxEdits(3, ["b"], ["m", "n", "b"])).toEqual([
      { boxIndex: 3, lineIndex: 0, text: "m", insert: "before" },
      { boxIndex: 3, lineIndex: 0, text: "n", insert: "before" },
    ]);
  });

  it("replace what both have in a run and add the rest after the last line replaced, never beside a line removed", () => {
    expect(boxEdits(3, ["a", "x", "b"], ["a", "y", "z", "b"])).toEqual([
      { boxIndex: 3, lineIndex: 1, text: "y" },
      { boxIndex: 3, lineIndex: 1, text: "z", insert: "after" },
    ]);
    // More lines now than then: removed from the start of the run, so a box's last line is never removed with the one before it.
    expect(boxEdits(3, ["a", "x", "y"], ["a", "z"])).toEqual([
      { boxIndex: 3, lineIndex: 1, text: null },
      { boxIndex: 3, lineIndex: 2, text: "z" },
    ]);
  });

  it("remove lines added at a box's end with the line kept before them, whose words the last line takes", () => {
    // Removing a box's last line with the one before it is refused (`lastLines`).
    expect(boxEdits(3, ["a", "x", "y"], ["a"])).toEqual([
      { boxIndex: 3, lineIndex: 0, text: null },
      { boxIndex: 3, lineIndex: 1, text: null },
      { boxIndex: 3, lineIndex: 2, text: "a" },
    ]);
    expect(boxEdits(3, ["c", "b", "b", "c"], ["c"])).toEqual([
      { boxIndex: 3, lineIndex: 0, text: null },
      { boxIndex: 3, lineIndex: 1, text: null },
      { boxIndex: 3, lineIndex: 2, text: null },
    ]);
    // A line added before the kept line goes before the last line instead, never beside one removed.
    expect(boxEdits(3, ["k", "a", "b"], ["n", "k"])).toEqual([
      { boxIndex: 3, lineIndex: 2, text: "n", insert: "before" },
      { boxIndex: 3, lineIndex: 0, text: null },
      { boxIndex: 3, lineIndex: 1, text: null },
      { boxIndex: 3, lineIndex: 2, text: "k" },
    ]);
  });

  it("make any box read as any other, within the rules line edits are planned by", () => {
    // A seeded generator, so a failure names the same pair every run.
    let seed = 95;
    const random = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31), seed % n);
    const box = () => Array.from({ length: 1 + random(5) }, () => "abc"[random(3)]);
    for (let run = 0; run < 20_000; run++) {
      const [now, then] = [box(), box()];
      const edits = boxEdits(0, now, then);
      const removed = new Set(edits.filter((e) => !e.insert && e.text === null).map((e) => e.lineIndex));
      const changed = new Set<number>();
      for (const e of edits) {
        const where = `${JSON.stringify(now)} → ${JSON.stringify(then)}`;
        if (e.insert) expect(removed.has(e.lineIndex), `beside a line removed: ${where}`).toBe(false);
        else {
          expect(changed.has(e.lineIndex), `twice: ${where}`).toBe(false);
          changed.add(e.lineIndex);
          expect(e.text, `unchanged: ${where}`).not.toBe(now[e.lineIndex]);
          if (e.text === null && e.lineIndex === now.length - 1) expect(removed.has(e.lineIndex - 1), `lastLines: ${where}`).toBe(false);
        }
      }
      // The box as `planLineEdits` makes it: each line in place, with what is added before and after it.
      const read = now.flatMap((line, k) => {
        const own = edits.find((e) => !e.insert && e.lineIndex === k);
        const beside = (side: "before" | "after") => edits.filter((e) => e.insert === side && e.lineIndex === k).map((e) => e.text!);
        return [...beside("before"), ...(own ? (own.text === null ? [] : [own.text]) : [line]), ...beside("after")];
      });
      expect(read, `${JSON.stringify(now)} → ${JSON.stringify(then)}`).toEqual(then);
    }
  });
});

describe("a revert worked out as ordinary edits", () => {
  it("is nothing for the same presentation", () => {
    expect(revertEdits(song(), song())).toEqual({ lines: [], structure: [], gaps: [] });
  });

  it("puts back a slide's words, naming its lines as they read now", () => {
    // Now: slide 1's box says what slide 2's said.
    const now = song((doc) => {
      cue(doc, "Clean").actions[0].slide = structuredClone(cue(doc, "Leading").actions[0].slide);
      cue(doc, "Clean").actions[0].slide.presentation.base_slide.elements[0].element.uuid = structuredClone(
        song().raw.cues[0].actions[0].slide.presentation.base_slide.elements[0].element.uuid
      );
    });
    const { lines, structure, gaps } = revertEdits(now, song());
    expect(gaps).toEqual([]);
    expect(structure).toEqual([]);
    expect(lines).toEqual([
      { boxIndex: 0, lineIndex: 0, text: "A tidy line" },
      { boxIndex: 0, lineIndex: 1, text: "And another" },
    ]);
  });

  it("renames a group back, by its uuid", () => {
    const now = song((doc) => (doc.cue_groups[2].group.name = "Pont"));
    expect(revertEdits(now, song()).structure).toEqual([{ kind: "renameGroup", groupIndex: 2, name: "Bridge", look: {} }]);
  });

  it("puts back a group's colour and tie where its name is the same, as the revision has them", () => {
    const now = song((doc) => {
      doc.cue_groups[2].group.color = { red: 1, green: 0, blue: 0, alpha: 1 };
      doc.cue_groups[2].group.application_group_identifier = { string: "143b5f28-0000-4000-8000-000000000003" };
    });
    expect(revertEdits(now, song())).toEqual({ lines: [], structure: [{ kind: "renameGroup", groupIndex: 2, name: "Bridge", look: {} }], gaps: [] });
  });

  it.each([
    ["two slides of a group swapped", (doc: Json) => doc.cue_groups[1].cue_identifiers.reverse()],
    ["a slide moved to another group", (doc: Json) => doc.cue_groups[0].cue_identifiers.push(doc.cue_groups[1].cue_identifiers.shift())],
    [
      "slides moved every which way",
      (doc: Json) => {
        const [a, b, c] = doc.cue_groups;
        const moved = b.cue_identifiers.splice(1, 3);
        a.cue_identifiers.unshift(moved[2]);
        c.cue_identifiers.push(moved[0], moved[1]);
        b.cue_identifiers.push(a.cue_identifiers.pop());
      },
    ],
  ])("moves slides back: %s", (_, edit) => {
    const now = song(edit);
    expect(shape(reverted(now, song()))).toEqual(shape(readStructure(song().raw)));
  });

  it("removes a slide added since, and drops a group made since once it is empty, from the arrangements too", () => {
    // Then: no Bridge. Its slide was in the Chorus, and the arrangements named only the Couplet and the Chorus.
    const then = song((doc) => {
      const bridge = doc.cue_groups.pop();
      doc.cue_groups[1].cue_identifiers.push(...bridge.cue_identifiers);
      for (const a of doc.arrangements) a.group_identifiers = a.group_identifiers.filter((g: Json) => g.string !== bridge.group.uuid.string);
      drop(doc, "Doubled");
    });
    const { structure } = revertEdits(song(), then);
    expect(structure.map((r) => r.kind)).toEqual(["moveSlide", "removeSlide", "dropGroup"]);
    expect(shape(reverted(song(), then))).toEqual(shape(readStructure(then.raw)));
  });

  it("swaps a macro back, and adds back one taken off, by uuid", () => {
    const now = song((doc) => {
      const id = cue(doc, "Leading").actions[1].macro.identification;
      id.parameter_uuid = { string: MACROS.bienvenue.uuid };
      id.parameter_name = MACROS.bienvenue.name;
      cue(doc, "Clean").actions.pop();
    });
    const { structure } = revertEdits(now, song());
    expect(structure).toEqual([
      { kind: "addMacro", slideIndex: 0, macro: MACROS.bienvenue.uuid },
      { kind: "swapMacro", slideIndex: 1, from: MACROS.bienvenue.uuid, to: MACROS.louange.uuid },
    ]);
    expect(shape(reverted(now, song())).macros).toEqual(shape(readStructure(song().raw)).macros);
  });

  it("says what no edit can put back, every one of it", () => {
    const now = song((doc) => {
      drop(doc, "Gap");
      doc.cue_groups[1].group.name = "Refrain";
      cue(doc, "Clean").actions.push(structuredClone(cue(doc, "Leading").actions[1]));
      cue(doc, "Leading").actions[1].isEnabled = false;
      const element = cue(doc, "Comma").actions[0].slide.presentation.base_slide.elements;
      element.push({ ...structuredClone(element[0]), element: { ...structuredClone(element[0].element), uuid: { string: "00000000-0000-4000-8000-0000000fffff" } } });
    });
    expect(revertEdits(now, song()).gaps).toEqual([
      { kind: "slideGone", at: { slide: 4, group: "Chorus" } },
      { kind: "macros", at: { slide: 1, group: "Couplet 1" } },
      { kind: "macros", at: { slide: 2, group: "Couplet 1" } },
      { kind: "boxes", at: { slide: 7, group: "Chorus" } },
    ]);
  });

  it("cannot add back a macro taken off where the one kept was swapped too", () => {
    const then = song((doc) => cue(doc, "Leading").actions.push(structuredClone(cue(doc, "Leading").actions[1])));
    const now = song((doc) => {
      const id = cue(doc, "Leading").actions[1].macro.identification;
      id.parameter_uuid = { string: MACROS.bienvenue.uuid };
      id.parameter_name = MACROS.bienvenue.name;
    });
    expect(revertEdits(now, then).gaps).toEqual([{ kind: "macros", at: { slide: 2, group: "Couplet 1" } }]);
  });

  it("says a slide's macros once, however many of them differ", () => {
    const two = (off: boolean) =>
      song((doc) => {
        const actions = cue(doc, "Leading").actions;
        actions.push(structuredClone(actions[1]));
        if (off) for (const action of actions.slice(1)) action.isEnabled = false;
      });
    expect(revertEdits(two(true), two(false)).gaps).toEqual([{ kind: "macros", at: { slide: 2, group: "Couplet 1" } }]);
  });

  it("cannot make a group deleted since, put the groups back in order, or place a slide no group held", () => {
    expect(revertEdits(song((doc) => drop(doc, "Punctuation")), song()).gaps).toContainEqual({ kind: "slideGone", at: { slide: 8, group: "Bridge" } });
    const noBridge = song((doc) => {
      doc.cue_groups[1].cue_identifiers.push(...doc.cue_groups.pop().cue_identifiers);
    });
    expect(revertEdits(noBridge, song()).gaps).toEqual([{ kind: "groupGone", name: "Bridge" }]);
    expect(revertEdits(song((doc) => doc.cue_groups.reverse()), song()).gaps).toEqual([{ kind: "groupsReordered" }]);
    expect(revertEdits(song((doc) => drop(doc, "Punctuation", true)), song()).gaps).toEqual([{ kind: "unplaced", at: { slide: 8, group: "Bridge" } }]);
  });

  it("cannot tell apart two boxes of a slide with one identity, so neither is put back unseen", () => {
    const twice = song((doc) => {
      const elements = cue(doc, "Comma").actions[0].slide.presentation.base_slide.elements;
      elements.push(structuredClone(elements[0]));
    });
    expect(revertEdits(twice, twice).gaps).toEqual([{ kind: "boxes", at: { slide: 7, group: "Chorus" } }]);
  });

  it("finds a slide that was in no group then, and says so", () => {
    expect(revertEdits(song(), song((doc) => drop(doc, "Punctuation", true))).gaps).toEqual([{ kind: "unplaced", at: { slide: 8, group: "" } }]);
  });

  it("matches a text box with no uuid by where it sits, and leaves alone a slide with no text box", () => {
    const words = (text: string) =>
      song((doc) => {
        for (const c of doc.cues) delete c.actions[0].slide.presentation.base_slide.elements[0].element.uuid;
        cue(doc, "Gap").actions[0].slide.presentation.base_slide.elements = [];
        cue(doc, "Leading").actions[0].slide.presentation.base_slide.elements[0].element.text.rtf_data = new TextEncoder().encode(`{\\rtf1\\ansi ${text}}`);
      });
    const { lines, structure, gaps } = revertEdits(words("Now"), words("Then"));
    expect(gaps).toEqual([]);
    expect(structure).toEqual([]);
    expect(lines).toEqual([expect.objectContaining({ lineIndex: 0, text: "Then" })]);
  });

  it("names a macro with no uuid by its name, or failing one by its action's", () => {
    const named = (name: string, actionName: string) =>
      song((doc) => {
        const action = cue(doc, "Leading").actions[1];
        delete action.macro.identification.parameter_uuid;
        action.macro.identification.parameter_name = name;
        action.name = actionName;
      });
    expect(revertEdits(named("Bienvenue", ""), named("Louange", "")).structure).toEqual([{ kind: "swapMacro", slideIndex: 1, from: "Bienvenue", to: "Louange" }]);
    expect(revertEdits(named("", "Bienvenue"), named("", "Louange")).structure).toEqual([{ kind: "swapMacro", slideIndex: 1, from: "Bienvenue", to: "Louange" }]);
  });

  it("cannot add back a blank line taken out since, an added line needing words", () => {
    const box = (text: string) =>
      song((doc) => {
        cue(doc, "Leading").actions[0].slide.presentation.base_slide.elements[0].element.text.rtf_data = new TextEncoder().encode(`{\\rtf1\\ansi ${text}}`);
      });
    const then = box("a\\par \\par b");
    expect(then.doc.textBoxes[1].lines.map((l) => l.text)).toEqual(["a", "", "b"]);
    expect(revertEdits(box("a\\par b"), then)).toMatchObject({ lines: [], gaps: [{ kind: "blankLine", at: { slide: 2, group: "Couplet\u00a01" } }] });
    // A blank line the box still has, given words since, takes its blank back as any line takes its words.
    expect(revertEdits(box("a\\par x\\par b"), then)).toMatchObject({ lines: [{ boxIndex: 1, lineIndex: 1, text: "" }], gaps: [] });
  });

  it("refuses to match anything without uuids", () => {
    expect(revertEdits(song((doc) => delete doc.cue_groups[0].group.uuid), song()).gaps).toEqual([{ kind: "noUuid" }]);
  });
});
