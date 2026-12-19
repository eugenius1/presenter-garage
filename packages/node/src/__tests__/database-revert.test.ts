import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { LoroDoc, LoroMap, LoroTree } from "loro-crdt/base64";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { decodeGroupsDocument, decodeMacrosDocument } from "@presenter-garage/core/lib/configuration";
import { revertEdits } from "@presenter-garage/core/lib/revert";
import { readStructure, sameStructure, type StructureRequest } from "@presenter-garage/core/lib/structure";
import { MACROS, syntheticBridgeSong, syntheticGroupsFile, syntheticMacrosFile } from "@presenter-garage/core/lib/__tests__/synthetic";
import { workspaceDocument, workspacePresentation } from "@presenter-garage/core/lib/__tests__/database-fixtures";
import { applyPlan } from "../apply";
import { openRoots } from "../workspace";
import { planFiles, readWithHash, type RequestedChange, type RequestedEdit } from "../planning";
import { changesOf, everyLine, linesOf, MAX_REVIEW_LINES, newPlan, type Plan } from "../plans";
import { open } from "../presentations";
import { differences, planRevert } from "../database-revert";
import { presentationBytesAt, presentationSnapshot, revisionHistory, revisionIn } from "../database-revisions";
import { openBackupDir } from "../write";
import { sqlite } from "./database-db";
import { createWritableWorkspace, editStored, putConfiguration, putPresentation } from "./database-writable";

/**
 * A presentation in a ProPresenter 22 workspace put back as it read at an
 * earlier revision, end to end: its history made by writes through the
 * write path, the revert planned from it as ordinary edits, written through
 * `applyPlan()` as any plan is, and read back as the revision.
 */

let tmp: string;
let root: string;
let file: string;
let backups: string;

const write = async (plan: Plan, ticked = everyLine(plan)) => {
  const run = await applyPlan([root], plan, ticked, backups);
  expect(run.files.map((f) => [f.written, f.reason, f.detail])).toEqual([[true, undefined, undefined]]);
  return run;
};

/** Write edits as a person would, each run a revision of its own. */
const edit = async (edits: Omit<RequestedEdit, "path">[], changes: StructureRequest[] = []) =>
  write(
    newPlan(
      await planFiles(
        [root],
        edits.map((e) => ({ path: file, ...e })),
        changes.map((c) => ({ path: file, ...c }) as RequestedChange)
      )
    )
  );

const revisions = async () => (await revisionHistory(file)).revisions;

/** The configured group "Refrain", by its uuid. */
const REFRAIN = "143b5f28-0000-4000-8000-000000000003";

/** A group's own map in a stored document, by its place among the groups. */
const groupMap = (doc: LoroDoc, index: number) =>
  ((doc.getMap("root").get("cue_group_placements") as LoroTree).roots()[index].data.get("Kind") as LoroMap).get("group") as LoroMap;

/** The presentation now, and as it read at a revision, decoded. */
const now = async () => open(file, (await readWithHash(file)).bytes);
const at = async (id: string) => {
  const { snapshot } = await presentationSnapshot(file);
  return open(file, presentationBytesAt(snapshot, revisionIn(snapshot, id, file), file));
};

describe.skipIf(!sqlite)("a presentation put back as it read at a revision", () => {
  beforeEach(async () => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-database-revert-")));
    root = createWritableWorkspace(tmp);
    putPresentation(root, "Song", workspacePresentation(syntheticBridgeSong()));
    putConfiguration(root, "Groups", workspaceDocument("rv.data.ProGroupsDocument", decodeGroupsDocument(syntheticGroupsFile())));
    putConfiguration(root, "Macros", workspaceDocument("rv.data.MacrosDocument", decodeMacrosDocument(syntheticMacrosFile())));
    [root] = await openRoots([root]);
    file = path.join(root, "Libraries", "Default", "Song.pro");
    backups = await openBackupDir(path.join(tmp, "Backups"), [root]);
  });

  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it("plans every difference as an ordinary change, writes it on top, and reads back as the revision", async () => {
    const [original] = await revisions();
    // Since: words changed and a line added, a group renamed, a macro swapped, a slide moved and one copied.
    await edit(
      [
        { boxIndex: 0, lineIndex: 0, text: "A tidier line" },
        { boxIndex: 6, lineIndex: 2, text: "amen", insert: "after" },
      ],
      [
        { kind: "renameGroup", groupIndex: 2, name: "Pont" },
        { kind: "swapMacro", slideIndex: 1, from: MACROS.louange.name, to: MACROS.bienvenue.name },
      ]
    );
    await edit([], [
      { kind: "moveSlide", slideIndex: 2, toGroup: 0 },
      { kind: "duplicateSlide", slideIndex: 4 },
    ]);
    const before = (await revisions()).length;

    const { file: planned, revision } = await planRevert([root], file, original.id, MAX_REVIEW_LINES);
    expect(revision.id).toBe(original.id);
    expect(linesOf(planned).map(({ fix }) => [fix.boxIndex, fix.lineIndex, fix.before, fix.after, fix.insert ?? null])).toEqual([
      [0, 0, "A tidier line", "A tidy line", null],
      [7, 3, "amen", null, null],
    ]);
    expect(changesOf(planned).map(({ change }) => change.kind).sort()).toEqual(["moveSlide", "removeSlide", "renameGroup", "swapMacro"]);

    await write(newPlan([planned]));
    const after = await now();
    const then = await at(original.id);
    expect(revertEdits(after, then)).toEqual({ lines: [], structure: [], gaps: [] });
    expect(sameStructure(readStructure(after.raw), readStructure(then.raw))).toBe(true);
    // A new revision on top, of ours; the history before it is all still there.
    const history = await revisions();
    expect(history).toHaveLength(before + 1);
    expect(history.at(-1)!.by).toBe("presenterGarage");
    expect(history[0].id).toBe(original.id);
  });

  it("takes away lines added at the end of a box, which cannot go with the line before them", async () => {
    const [original] = await revisions();
    await edit([
      { boxIndex: 0, lineIndex: 1, text: "Third", insert: "after" },
      { boxIndex: 0, lineIndex: 1, text: "Fourth", insert: "after" },
    ]);
    const { file: planned } = await planRevert([root], file, original.id, MAX_REVIEW_LINES);
    await write(newPlan([planned]));
    expect((await now()).doc.textBoxes[0].lines.map((l) => l.text)).toEqual(["A tidy line", "And another"]);
  });

  it("refuses, saying what, a revision that differs only in what no edit changes", () => {
    const song = (edit?: (doc: any) => void) => open(file, syntheticBridgeSong(edit));
    // Since: the arrangement "Short" sings the Bridge too.
    const changed = song((doc) => doc.arrangements[1].group_identifiers.push(doc.cue_groups[2].group.uuid));
    expect(revertEdits(changed, song())).toEqual({ lines: [], structure: [], gaps: [] });
    expect(differences(changed, song())).toEqual(["the arrangement “Short” as Chorus, Bridge where the revision has Chorus"]);
    expect(differences(song(), song())).toEqual([]);
  });

  it("writes only what the person left ticked", async () => {
    const [original] = await revisions();
    await edit([
      { boxIndex: 0, lineIndex: 0, text: "One" },
      { boxIndex: 1, lineIndex: 0, text: "Two" },
    ]);
    const { file: planned } = await planRevert([root], file, original.id, MAX_REVIEW_LINES);
    expect(linesOf(planned)).toHaveLength(2);
    await write(newPlan([planned]), new Set([linesOf(planned)[1].n]));
    const lines = (await now()).doc.textBoxes.slice(0, 2).map((b) => b.lines[0].text);
    expect(lines).toEqual(["One", "Fine here"]);
  });

  it("refuses, saying so, what no edit can put back, and plans nothing", async () => {
    const [original] = await revisions();
    await edit([], [
      { kind: "removeSlide", slideIndex: 3 },
      { kind: "swapMacro", slideIndex: 0, from: MACROS.bienvenue.name, to: MACROS.louange.name },
    ]);
    await expect(planRevert([root], file, original.id, MAX_REVIEW_LINES)).rejects.toThrow(
      /cannot be put back as it read at revision .*: slide 4 \(“Chorus”\) of that revision was deleted since; putting it back would make a new slide\. Nothing was planned\./
    );
  });

  it("refuses, naming it, a blank line taken out since, which the planner would not add back", async () => {
    putPresentation(
      root,
      "Blank",
      workspacePresentation(
        syntheticBridgeSong((doc) => {
          const leading = doc.cues.find((c: any) => c.name === "Leading");
          leading.actions[0].slide.presentation.base_slide.elements[0].element.text.rtf_data = new TextEncoder().encode("{\\rtf1\\ansi a\\par \\par b}");
        })
      )
    );
    const blank = path.join(root, "Libraries", "Default", "Blank.pro");
    const [original] = (await revisionHistory(blank)).revisions;
    await write(newPlan(await planFiles([root], [{ path: blank, boxIndex: 1, lineIndex: 1, text: null }], [])));
    await expect(planRevert([root], blank, original.id, MAX_REVIEW_LINES)).rejects.toThrow(
      /cannot be put back .*: slide 2 \(“Couplet\u00a01”\) of that revision had a blank line since taken out, and a line added back needs words\. Nothing was planned\./
    );
  });

  it("puts a group's colour back with its name, as the revision has it", async () => {
    // Renamed to a configured group, it took that group's colour; the revert takes it away again.
    const [original] = await revisions();
    await edit([], [{ kind: "renameGroup", groupIndex: 2, name: "Refrain" }]);
    const { file: planned } = await planRevert([root], file, original.id, MAX_REVIEW_LINES);
    const [{ change }] = changesOf(planned);
    expect(change).toMatchObject({ kind: "renameGroup", restored: true, before: { name: "Refrain" }, after: { name: "Bridge" } });
    expect(change.kind === "renameGroup" && [change.before.color !== undefined, change.after.color]).toEqual([true, undefined]);
    await write(newPlan([planned]));
    expect(readStructure((await now()).raw).groups[2]).toEqual(readStructure((await at(original.id)).raw).groups[2]);
  });

  it("puts back a group ProPresenter renamed, with the colour and the configured group its rename changed", async () => {
    // Tied to "Refrain" by its uuid alone, and with no colour, as ProPresenter keeps many groups.
    putPresentation(
      root,
      "Gloire",
      workspacePresentation(syntheticBridgeSong((doc) => (doc.cue_groups[2].group.application_group_identifier = { string: REFRAIN })))
    );
    const gloire = path.join(root, "Libraries", "Default", "Gloire.pro");
    const [original] = (await revisionHistory(gloire)).revisions;
    // ProPresenter's own rename (Group > Edit…): a new name, black, and tied to a new configured group.
    editStored(root, "Gloire", (doc) => {
      const group = groupMap(doc, 2);
      group.set("name", "Pont REV3");
      group.set("color", { red: 0, green: 0, blue: 0, alpha: 1 });
      group.set("application_group_identifier", "0C9ECDC2-6BCC-4198-A05D-1DB44D05B748");
    });
    const renamed = readStructure(open(gloire, (await readWithHash(gloire)).bytes).raw).groups[2];
    expect([renamed.name, renamed.color !== undefined, renamed.link?.uuid]).toEqual(["Pont REV3", true, "0C9ECDC2-6BCC-4198-A05D-1DB44D05B748"]);

    const { file: planned } = await planRevert([root], gloire, original.id, MAX_REVIEW_LINES);
    expect(changesOf(planned).map(({ change }) => change)).toEqual([
      expect.objectContaining({
        kind: "renameGroup",
        restored: true,
        after: { name: "Bridge", link: { uuid: REFRAIN } },
        configured: { after: "Refrain" },
      }),
    ]);
    await write(newPlan([planned]));
    const after = open(gloire, (await readWithHash(gloire)).bytes);
    const then = open(gloire, presentationBytesAt((await presentationSnapshot(gloire)).snapshot, original, gloire));
    expect(revertEdits(after, then)).toEqual({ lines: [], structure: [], gaps: [] });
    expect(sameStructure(readStructure(after.raw), readStructure(then.raw))).toBe(true);
    // No colour, kept as ProPresenter keeps none.
    const stored = new LoroDoc();
    stored.import((await presentationSnapshot(gloire)).snapshot);
    expect(groupMap(stored, 2).get("color")).toBeNull();
    stored.free();
  });

  it("unties a group ProPresenter tied to a configured group, as ProPresenter keeps an untied one: a null identifier", async () => {
    putPresentation(root, "Gloire", workspacePresentation(syntheticBridgeSong()));
    const gloire = path.join(root, "Libraries", "Default", "Gloire.pro");
    const [original] = (await revisionHistory(gloire)).revisions;
    const held = new LoroDoc();
    held.import((await presentationSnapshot(gloire)).snapshot);
    expect(groupMap(held, 2).get("application_group_identifier") ?? null).toBeNull();
    const name = groupMap(held, 2).get("application_group_name");
    held.free();
    editStored(root, "Gloire", (doc) => groupMap(doc, 2).set("application_group_identifier", REFRAIN));

    const { file: planned } = await planRevert([root], gloire, original.id, MAX_REVIEW_LINES);
    expect(changesOf(planned).map(({ change }) => change)).toEqual([expect.objectContaining({ kind: "renameGroup", after: expect.not.objectContaining({ link: expect.anything() }) })]);
    await write(newPlan([planned]));
    const stored = new LoroDoc();
    stored.import((await presentationSnapshot(gloire)).snapshot);
    expect(groupMap(stored, 2).get("application_group_identifier")).toBeNull();
    // Its name, if any, left as it was.
    expect(groupMap(stored, 2).get("application_group_name")).toBe(name);
    stored.free();
  });

  it("refuses a revision that reads as the presentation does now, and one it does not have", async () => {
    await edit([{ boxIndex: 0, lineIndex: 0, text: "One" }]);
    const latest = (await revisions()).at(-1)!;
    await expect(planRevert([root], file, latest.id, MAX_REVIEW_LINES)).rejects.toThrow(/already reads as it did at revision/);
    await expect(planRevert([root], file, "42@7", MAX_REVIEW_LINES)).rejects.toThrow(/no revision 42@7/);
  });
});
