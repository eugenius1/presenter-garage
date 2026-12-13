import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { LoroDoc, LoroMap, LoroMovableList, LoroTree } from "loro-crdt/base64";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { decodeGroupsDocument, decodeMacrosDocument, readGroups, readMacros } from "@presenter-garage/core/lib/configuration";
import { FixError, planLineEdits } from "@presenter-garage/core/lib/fixes";
import { decodePresentation, openPresentation, readPresentation } from "@presenter-garage/core/lib/presentation";
import { readStructure, type StructureChange, type StructureRequest } from "@presenter-garage/core/lib/structure";
import { planStructure } from "@presenter-garage/core/lib/structure-plan";
import { syntheticBridgeSong, syntheticGroupsFile, syntheticMacrosFile } from "@presenter-garage/core/lib/__tests__/synthetic";
import { workspacePresentation } from "@presenter-garage/core/lib/__tests__/database-fixtures";
import { openRoots } from "../workspace";
import { databaseAt, type Database } from "../database";
import { readKinds, typedSpelling } from "../loro-kinds";
import { readForPlanning, rehearseDatabaseEdit, writeDatabaseEdits, type DatabaseReplacement } from "../database-write";
import { openBackupDir } from "../write";
import { sqlite, storeOf } from "./database-db";
import { createWritableWorkspace, putPresentation } from "./database-writable";

/**
 * Slides moved, copied and removed, a macro added and a group dropped in a
 * ProPresenter 22 workspace built as a real one was seen to be: the tree of
 * groups and slides, a map for every message but those kept as one value, a
 * list for every list, and every number Loro's integer or its double as its
 * field is one or the other. The edit is made on the Loro document itself
 * and read back three times by the write path; these tests read it once
 * more, their own way.
 */

type Json = any;

const config = {
  groups: readGroups(decodeGroupsDocument(syntheticGroupsFile())),
  macros: readMacros(decodeMacrosDocument(syntheticMacrosFile())),
};

let tmp: string;
let root: string;
let ws: Database;

const snapshotOf = (name: string) => {
  const db = new sqlite!.DatabaseSync(storeOf(root), { readOnly: true });
  const row = db.prepare("SELECT snapshot FROM workspace_streams WHERE core_path = ?").get(`Default/${name}`) as { snapshot: Uint8Array };
  db.close();
  return row.snapshot;
};

/** A replacement whose edits are all structural, kept apart as `changes` for the assertions. */
type Planned = DatabaseReplacement & { changes: StructureChange[] };
const withChanges = (changes: StructureChange[]) => ({ edits: changes, changes });

async function plan(name: string, requests: StructureRequest[], pick = (c: StructureChange[]) => c): Promise<Planned> {
  const document = (await ws.find(path.join(root, "Libraries", "Default", `${name}.pro`)))!;
  const planned = await readForPlanning(ws, document);
  const { raw } = openPresentation(planned.bytes) as { raw: Json };
  return { path: document.path, documentId: document.id, sha256: planned.sha256, cloud: planned.cloud, ...withChanges(pick(planStructure(raw, requests, config))) };
}

async function read(name: string) {
  const document = (await ws.find(path.join(root, "Libraries", "Default", `${name}.pro`)))!;
  return decodePresentation((await readForPlanning(ws, document)).bytes);
}

const write = async (edits: DatabaseReplacement[]) =>
  writeDatabaseEdits(ws, [root], await openBackupDir(path.join(tmp, "Backups"), [root]), edits);

/** Each slide as `group: cue name`, and its text. */
const slides = (raw: Json) => {
  const doc = readPresentation(raw);
  return doc.slides.map((s, i) => [`${s.groupName}: ${s.cueName}`, doc.textBoxes.filter((b) => b.slideIndex === i).flatMap((b) => b.lines.map((l) => l.text))]);
};

const REQUESTS: StructureRequest[] = [
  { kind: "moveSlide", slideIndex: 1, beforeSlide: 4 },
  { kind: "removeSlide", slideIndex: 5 },
  { kind: "moveSlide", slideIndex: 7, toGroup: 1 },
  { kind: "dropGroup", groupIndex: 2 },
];

describe.skipIf(!sqlite)("slides moved, copied and removed in a database", () => {
  beforeEach(async () => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-database-slides-")));
    root = createWritableWorkspace(tmp);
    putPresentation(root, "Song", workspacePresentation(syntheticBridgeSong()));
    putPresentation(root, "Other", workspacePresentation(syntheticBridgeSong()));
    [root] = await openRoots([root]);
    ws = (await databaseAt(root))!;
  });

  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it("writes every kind at once, the slides in their new order with their text, the other song untouched", async () => {
    const before = await read("Song");
    const other = snapshotOf("Other");
    const edit = await plan("Song", REQUESTS);
    const run = await write([edit]);
    expect(run.outcomes.map((o) => [o.written, o.reason, o.detail])).toEqual([[true, undefined, undefined]]);

    const after = await read("Song");
    const was = Object.fromEntries(slides(before).map(([name, text]) => [String(name).split(": ")[1], text]));
    const couplet = "Couplet\u00a01";
    expect(slides(after)).toEqual([
      [`${couplet}: Clean`, was.Clean],
      ["Chorus: Trailing", was.Trailing],
      ["Chorus: Gap", was.Gap],
      ["Chorus: Leading", was.Leading],
      ["Chorus: Doubled", was.Doubled],
      ["Chorus: Comma", was.Comma],
      ["Chorus: Punctuation", was.Punctuation],
    ]);
    const structure = readStructure(after);
    expect(structure.groups.map((g) => g.name)).toEqual([couplet, "Chorus"]);
    expect(structure.arrangements.map((a) => a.groups.length)).toEqual([3, 1]);
    expect(Buffer.from(snapshotOf("Other")).equals(Buffer.from(other))).toBe(true);

    // The tree is still a tree, the removed cue gone from it and from the cues.
    const doc = new LoroDoc();
    doc.import(snapshotOf("Song"));
    const rootMap = doc.getMap("root");
    expect(rootMap.get("cue_group_placements")).toBeInstanceOf(LoroTree);
    expect(Object.keys((rootMap.get("cues") as LoroMap).toJSON())).toHaveLength(7);
    // The arrangement's list is still the list it was, with the group's entries taken out.
    const arrangement = (rootMap.get("arrangements") as LoroMovableList).get(0) as LoroMap;
    expect(arrangement.get("group_identifiers")).toBeInstanceOf(LoroMovableList);
    doc.free();
  });

  it("takes two groups out of one arrangement", async () => {
    const edit = await plan("Song", [
      { kind: "moveSlide", slideIndex: 0, toGroup: 1 },
      { kind: "moveSlide", slideIndex: 1, toGroup: 1 },
      { kind: "moveSlide", slideIndex: 7, toGroup: 1 },
      { kind: "dropGroup", groupIndex: 0 },
      { kind: "dropGroup", groupIndex: 2 },
    ]);
    expect(() => rehearseDatabaseEdit(snapshotOf("Song"), edit.changes!)).not.toThrow();
    const run = await write([edit]);
    expect(run.outcomes.map((o) => [o.written, o.reason])).toEqual([[true, undefined]]);
    const structure = readStructure(await read("Song"));
    expect(structure.groups.map((g) => g.name)).toEqual(["Chorus"]);
    expect(structure.arrangements.map((a) => a.groups)).toEqual([[structure.groups[0].uuid, structure.groups[0].uuid], [structure.groups[0].uuid]]);
  });

  it("copies slides and adds a macro, each a new map holding what its original holds, every number of the same kind", async () => {
    const before = await read("Song");
    const other = snapshotOf("Other");
    const edit = await plan("Song", [
      { kind: "duplicateSlide", slideIndex: 3 },
      { kind: "duplicateSlide", slideIndex: 0, toGroup: 1, beforeSlide: 4 },
      { kind: "addMacro", slideIndex: 5, macro: "Bienvenue" },
    ]);
    expect(() => rehearseDatabaseEdit(snapshotOf("Song"), edit.changes!)).not.toThrow();
    const run = await write([edit]);
    expect(run.outcomes.map((o) => [o.written, o.reason, o.detail])).toEqual([[true, undefined, undefined]]);

    const after = await read("Song");
    const was = slides(before);
    const now = slides(after);
    // Each copy where it was put, with its original's text; everything else as it was.
    expect(now).toEqual([was[0], was[1], was[2], was[3], was[3], ["Chorus: Clean", was[0][1]], ...was.slice(4)]);
    const structure = readStructure(after);
    const copies = edit.changes!.flatMap((c) => (c.kind === "duplicateSlide" ? [c.uuids[0][1]] : []));
    expect(copies.map((uuid) => structure.slides.findIndex((s) => s.cueUuid === uuid))).toEqual([4, 5]);
    expect(structure.slides[7].macros.map((m) => m.name)).toEqual([...readStructure(before).slides[5].macros.map((m) => m.name), "Bienvenue"]);
    expect(Buffer.from(snapshotOf("Other")).equals(Buffer.from(other))).toBe(true);

    const doc = new LoroDoc();
    doc.import(snapshotOf("Song"));
    const cues = doc.getMap("root").get("cues") as LoroMap;
    const original = edit.changes!.find((c) => c.kind === "duplicateSlide")!;
    const copy = cues.get(copies[0]) as LoroMap;
    expect(copy).toBeInstanceOf(LoroMap);
    // The copy holds its original's every value, whole doubles still doubles, bar the uuids it owns.
    const rename = (spelling: string) => original.uuids.reduce((s, [old, now]) => s.split(old).join(now), spelling);
    const kinds = typedSpelling(readKinds(doc, [copy])[0]);
    expect(kinds).toBe(rename(typedSpelling(readKinds(doc, [cues.get(original.cueUuid) as LoroMap])[0])));
    expect(kinds).toMatch(/"double:0"/);
    expect(kinds).toMatch(/"int:\d+"/);
    doc.free();
  });

  it("writes a copy beside moves, a removal, a drop and a rename, every op going through Loro's JSON form", async () => {
    const before = await read("Song");
    const edit = await plan("Song", [...REQUESTS, { kind: "duplicateSlide", slideIndex: 2 }, { kind: "renameGroup", groupIndex: 1, name: "Refrain" }]);
    const run = await write([edit]);
    expect(run.outcomes.map((o) => [o.written, o.reason, o.detail])).toEqual([[true, undefined, undefined]]);
    const was = Object.fromEntries(slides(before).map(([name, text]) => [String(name).split(": ")[1], text]));
    const couplet = "Couplet\u00a01";
    expect(slides(await read("Song"))).toEqual([
      [`${couplet}: Clean`, was.Clean],
      ["Refrain: Trailing", was.Trailing],
      ["Refrain: Trailing", was.Trailing],
      ["Refrain: Gap", was.Gap],
      ["Refrain: Leading", was.Leading],
      ["Refrain: Doubled", was.Doubled],
      ["Refrain: Comma", was.Comma],
      ["Refrain: Punctuation", was.Punctuation],
    ]);
  });

  it("copies a slide with a line edited on it in the same plan, the copy holding the edited line", async () => {
    const edit = await plan("Song", [{ kind: "duplicateSlide", slideIndex: 3 }]);
    const document = (await ws.find(path.join(root, "Libraries", "Default", "Song.pro")))!;
    const doc = readPresentation(decodePresentation((await readForPlanning(ws, document)).bytes));
    const box = doc.textBoxes.find((b) => b.slideIndex === 3)!;
    const fixes = planLineEdits(doc, [{ boxIndex: box.boxIndex, lineIndex: 0, text: "Edited before copying" }]);
    const run = await write([{ ...edit, edits: [...fixes, ...edit.changes] }]);
    expect(run.outcomes.map((o) => [o.written, o.reason, o.detail])).toEqual([[true, undefined, undefined]]);
    const after = slides(await read("Song"));
    expect(after[3][1]).toEqual(after[4][1]);
    expect((after[4][1] as string[])[0]).toBe("Edited before copying");
  });

  it("adds a slide with its own words, made from another, every number of the kind its template's is", async () => {
    const before = await read("Song");
    const edit = await plan("Song", [
      { kind: "addSlide", like: 3, lines: ["Brand new", "Words here", "And more"] },
      { kind: "addSlide", like: 0, lines: ["Fewer"], beforeSlide: 7 },
    ]);
    expect(() => rehearseDatabaseEdit(snapshotOf("Song"), edit.changes!)).not.toThrow();
    const run = await write([edit]);
    expect(run.outcomes.map((o) => [o.written, o.reason, o.detail])).toEqual([[true, undefined, undefined]]);
    const was = slides(before);
    const now = slides(await read("Song"));
    expect(now).toEqual([...was.slice(0, 4), ["Chorus: Gap", ["Brand new", "Words here", "And more"]], ...was.slice(4, 7), ["Bridge: Clean", ["Fewer"]], was[7]]);

    // Every number but the ranges the words move of the kind its template holds it, whole doubles still doubles.
    const doc = new LoroDoc();
    doc.import(snapshotOf("Song"));
    const cues = doc.getMap("root").get("cues") as LoroMap;
    const add = edit.changes![0] as Extract<StructureChange, { kind: "addSlide" }>;
    const [copy, template] = readKinds(doc, [cues.get(add.uuids[0][1]) as LoroMap, cues.get(add.template.cueUuid) as LoroMap]);
    const strip = (spelling: string) => spelling.replace(/"rtf_data":\{[^}]*\}/g, "").replace(/"range":\{[^}]*\{[^}]*\}[^}]*\}/g, "");
    const rename = (spelling: string) => add.uuids.reduce((t, [old, now]) => t.split(old).join(now), spelling);
    expect(strip(typedSpelling(copy))).toBe(rename(strip(typedSpelling(template))));
    expect(typedSpelling(copy)).toMatch(/"double:0"/);
    doc.free();
  });

  it("refuses a copy placed before a slide another change removes, and each alone plans", async () => {
    await expect(plan("Song", [{ kind: "duplicateSlide", slideIndex: 0, beforeSlide: 2 }, { kind: "removeSlide", slideIndex: 2 }])).rejects.toThrow(/conflict/);
    const edit = await plan("Song", [{ kind: "duplicateSlide", slideIndex: 1 }, { kind: "addMacro", slideIndex: 6, macro: "Bienvenue" }]);
    for (const change of edit.changes!) expect(() => rehearseDatabaseEdit(snapshotOf("Song"), [change]), change.kind).not.toThrow();
  });

  it("rehearses at plan time, every change on its own as well as together", async () => {
    const edit = await plan("Song", REQUESTS);
    const snapshot = snapshotOf("Song");
    expect(() => rehearseDatabaseEdit(snapshot, edit.changes!)).not.toThrow();
    for (const change of edit.changes!) {
      if (change.kind === "dropGroup") continue;
      expect(() => rehearseDatabaseEdit(snapshot, [change]), change.kind).not.toThrow();
    }
    // The drop alone waits on the move that empties its group.
    expect(() => rehearseDatabaseEdit(snapshot, [edit.changes!.at(-1)!])).toThrow(new FixError("needsChange"));
  });

  it("writes nothing when a group is dropped without the move that empties it", async () => {
    const before = snapshotOf("Song");
    const edit = await plan("Song", REQUESTS, (changes) => changes.filter((c) => !(c.kind === "moveSlide" && c.slideIndex === 7)));
    const run = await write([edit]);
    expect(run.outcomes.map((o) => [o.written, o.reason])).toEqual([[false, "needsChange"]]);
    expect(Buffer.from(snapshotOf("Song")).equals(Buffer.from(before))).toBe(true);
  });

  it("refuses at the lock a move the document no longer allows, and writes nothing", async () => {
    const edit = await plan("Song", [{ kind: "moveSlide", slideIndex: 1, beforeSlide: 4 }]);
    // The slide it goes before is gone since: removed, as ProPresenter might have.
    await write([await plan("Song", [{ kind: "removeSlide", slideIndex: 4 }])]);
    const run = await write([edit]);
    expect(run.outcomes.map((o) => [o.written, o.reason])).toEqual([[false, "stale"]]);
  });
});

describe.skipIf(!sqlite)("macros added and taken off in a database", () => {
  beforeEach(async () => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-database-macros-")));
    root = createWritableWorkspace(tmp);
    putPresentation(root, "Song", workspacePresentation(syntheticBridgeSong()));
    putPresentation(root, "Other", workspacePresentation(syntheticBridgeSong()));
    // Gap's Louange before the slide's own action, so that taking it off moves the slide's.
    const first = syntheticBridgeSong((doc) => {
      const gap = doc.cues.find((c: Json) => c.name === "Gap");
      gap.actions.unshift(gap.actions.splice(1, 1)[0]);
    });
    putPresentation(root, "First", workspacePresentation(first));
    [root] = await openRoots([root]);
    ws = (await databaseAt(root))!;
  });

  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const actionsOf = (name: string, cueUuid: string) => {
    const doc = new LoroDoc();
    doc.import(snapshotOf(name));
    const cue = (doc.getMap("root").get("cues") as LoroMap).get(cueUuid) as LoroMap;
    const actions = (cue.get("actions") as LoroMovableList).toJSON() as Json[];
    doc.free();
    return actions;
  };

  it("takes a macro off, its action's entry gone from the list, the slide's other actions kept", async () => {
    const before = await read("Song");
    const other = snapshotOf("Other");
    const edit = await plan("Song", [{ kind: "removeMacro", slideIndex: 3, macro: "Louange" }]);
    const change = edit.changes[0] as Extract<StructureChange, { kind: "removeMacro" }>;
    const was = actionsOf("Song", change.cueUuid);
    const run = await write([edit]);
    expect(run.outcomes.map((o) => [o.written, o.reason, o.detail])).toEqual([[true, undefined, undefined]]);
    const after = await read("Song");
    expect(readStructure(after).slides[3].macros.map((m) => [m.actionIndex, m.name, m.enabled])).toEqual([[1, "Lumières", false]]);
    expect(slides(after)).toEqual(slides(before));
    expect(actionsOf("Song", change.cueUuid)).toEqual(was.filter((a) => a.uuid !== change.actionUuid));
    expect(Buffer.from(snapshotOf("Other")).equals(Buffer.from(other))).toBe(true);
  });

  it("adds several macros to one slide and takes others off, a macro added beside one taken off, whichever are chosen", async () => {
    const edit = await plan("Song", [
      { kind: "addMacro", slideIndex: 5, macro: "Louange" },
      { kind: "addMacro", slideIndex: 5, macro: "Bienvenue" },
      { kind: "removeMacro", slideIndex: 4, macro: "Louange" },
      { kind: "addMacro", slideIndex: 3, macro: "Bienvenue" },
      { kind: "removeMacro", slideIndex: 3, macro: "Louange" },
    ]);
    const snapshot = snapshotOf("Song");
    for (let mask = 1; mask < 1 << edit.changes.length; mask++) {
      const chosen = edit.changes.filter((_, i) => mask & (1 << i));
      expect(() => rehearseDatabaseEdit(snapshot, chosen), `changes ${mask.toString(2)}`).not.toThrow();
    }
    const run = await write([edit]);
    expect(run.outcomes.map((o) => [o.written, o.reason, o.detail])).toEqual([[true, undefined, undefined]]);
    const macros = readStructure(await read("Song")).slides.map((s) => s.macros.map((m) => m.name));
    expect(macros[3]).toEqual(["Lumières", "Bienvenue"]);
    expect(macros[4]).toEqual([]);
    expect(macros[5]).toEqual(["Louange", "Bienvenue"]);
  });

  it("adds a copy of a template whose macro the same run swaps, whichever are chosen", async () => {
    const edit = await plan("Song", [
      { kind: "swapMacro", slideIndex: 1, from: "Louange", to: "Bienvenue" },
      { kind: "addMacro", slideIndex: 5, macro: "Louange" },
    ]);
    expect(edit.changes.find((c) => c.kind === "addMacro")).toMatchObject({ template: { slideIndex: 1 } });
    const snapshot = snapshotOf("Song");
    for (let mask = 1; mask < 1 << edit.changes.length; mask++) {
      const chosen = edit.changes.filter((_, i) => mask & (1 << i));
      expect(() => rehearseDatabaseEdit(snapshot, chosen), `changes ${mask.toString(2)}`).not.toThrow();
    }
    const run = await write([edit]);
    expect(run.outcomes.map((o) => [o.written, o.reason])).toEqual([[true, undefined]]);
    const macros = readStructure(await read("Song")).slides.map((s) => s.macros.map((m) => m.name));
    expect([macros[1], macros[5]]).toEqual([["Bienvenue"], ["Louange"]]);
  });

  it("takes off a macro before the slide's own action, beside a line edited on that slide", async () => {
    const edit = await plan("First", [{ kind: "removeMacro", slideIndex: 3, macro: "Louange" }]);
    const document = (await ws.find(path.join(root, "Libraries", "Default", "First.pro")))!;
    const doc = readPresentation(decodePresentation((await readForPlanning(ws, document)).bytes));
    const box = doc.textBoxes.find((b) => b.slideIndex === 3)!;
    const fixes = planLineEdits(doc, [{ boxIndex: box.boxIndex, lineIndex: 0, text: "Les mots changés" }]);
    expect(() => rehearseDatabaseEdit(snapshotOf("First"), [...fixes, ...edit.changes])).not.toThrow();
    const run = await write([{ ...edit, edits: [...fixes, ...edit.changes] }]);
    expect(run.outcomes.map((o) => [o.written, o.reason, o.detail])).toEqual([[true, undefined, undefined]]);
    const after = await read("First");
    expect((slides(after)[3][1] as string[])[0]).toBe("Les mots changés");
    expect(readStructure(after).slides[3].macros.map((m) => [m.actionIndex, m.name])).toEqual([[1, "Lumières"]]);
  });

  it("refuses at the lock a macro no longer on its slide, and writes nothing", async () => {
    const edit = await plan("Song", [{ kind: "removeMacro", slideIndex: 1, macro: "Louange" }]);
    await write([await plan("Song", [{ kind: "swapMacro", slideIndex: 1, from: "Louange", to: "Bienvenue" }])]);
    const before = snapshotOf("Song");
    const run = await write([edit]);
    expect(run.outcomes.map((o) => [o.written, o.reason])).toEqual([[false, "stale"]]);
    expect(Buffer.from(snapshotOf("Song")).equals(Buffer.from(before))).toBe(true);
  });
});
