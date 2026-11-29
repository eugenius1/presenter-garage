import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { LoroDoc, LoroMap, LoroMovableList, LoroTree } from "loro-crdt/base64";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { decodeGroupsDocument, decodeMacrosDocument, readGroups, readMacros } from "@presenter-garage/core/lib/configuration";
import { FixError } from "@presenter-garage/core/lib/fixes";
import { decodePresentation, openPresentation, readPresentation } from "@presenter-garage/core/lib/presentation";
import { readStructure, type StructureChange, type StructureRequest } from "@presenter-garage/core/lib/structure";
import { planStructure } from "@presenter-garage/core/lib/structure-plan";
import { syntheticBridgeSong, syntheticGroupsFile, syntheticMacrosFile } from "@presenter-garage/core/lib/__tests__/synthetic";
import { workspacePresentation } from "@presenter-garage/core/lib/__tests__/workspace-fixtures";
import { openRoots } from "../library";
import { workspaceAt, type Workspace } from "../workspace";
import { readForPlanning, rehearseWorkspaceEdit, writeWorkspaceEdits, type WorkspaceReplacement } from "../workspace-write";
import { openBackupDir } from "../write";
import { sqlite, storeOf } from "./workspace-db";
import { createWritableWorkspace, putPresentation } from "./workspace-writable";

/**
 * Slides moved and removed and a group dropped in a ProPresenter 22
 * workspace built as a real one was seen to be: the tree of groups and
 * slides, a map for every message, a list for every list. The edit is made
 * on the Loro document itself and read back three times by the write path;
 * these tests read it once more, their own way. A slide copied or a macro
 * added is refused there, not made.
 */

type Json = any;

const config = {
  groups: readGroups(decodeGroupsDocument(syntheticGroupsFile())),
  macros: readMacros(decodeMacrosDocument(syntheticMacrosFile())),
};

let tmp: string;
let root: string;
let ws: Workspace;

const snapshotOf = (name: string) => {
  const db = new sqlite!.DatabaseSync(storeOf(root), { readOnly: true });
  const row = db.prepare("SELECT snapshot FROM workspace_streams WHERE core_path = ?").get(`Default/${name}`) as { snapshot: Uint8Array };
  db.close();
  return row.snapshot;
};

async function plan(name: string, requests: StructureRequest[], pick = (c: StructureChange[]) => c): Promise<WorkspaceReplacement> {
  const document = (await ws.find(path.join(root, "Libraries", "Default", `${name}.pro`)))!;
  const planned = await readForPlanning(ws, document);
  const { raw } = openPresentation(planned.bytes) as { raw: Json };
  return { path: document.path, documentId: document.id, sha256: planned.sha256, cloud: planned.cloud, fixes: [], changes: pick(planStructure(raw, requests, config)) };
}

async function read(name: string) {
  const document = (await ws.find(path.join(root, "Libraries", "Default", `${name}.pro`)))!;
  return decodePresentation((await readForPlanning(ws, document)).bytes);
}

const write = async (edits: WorkspaceReplacement[]) =>
  writeWorkspaceEdits(ws, [root], await openBackupDir(path.join(tmp, "Backups"), [root]), edits);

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

describe.skipIf(!sqlite)("slides moved, copied and removed in a workspace", () => {
  beforeEach(async () => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-workspace-slides-")));
    root = createWritableWorkspace(tmp);
    putPresentation(root, "Song", workspacePresentation(syntheticBridgeSong()));
    putPresentation(root, "Other", workspacePresentation(syntheticBridgeSong()));
    [root] = await openRoots([root]);
    ws = (await workspaceAt(root))!;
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
    expect(() => rehearseWorkspaceEdit(snapshotOf("Song"), [], edit.changes!)).not.toThrow();
    const run = await write([edit]);
    expect(run.outcomes.map((o) => [o.written, o.reason])).toEqual([[true, undefined]]);
    const structure = readStructure(await read("Song"));
    expect(structure.groups.map((g) => g.name)).toEqual(["Chorus"]);
    expect(structure.arrangements.map((a) => a.groups)).toEqual([[structure.groups[0].uuid, structure.groups[0].uuid], [structure.groups[0].uuid]]);
  });

  it("refuses to copy a slide or add a macro, which would make new maps", async () => {
    const snapshot = snapshotOf("Song");
    for (const request of [{ kind: "duplicateSlide", slideIndex: 3 }, { kind: "addMacro", slideIndex: 5, macro: "Louange" }] as StructureRequest[]) {
      const edit = await plan("Song", [request]);
      expect(() => rehearseWorkspaceEdit(snapshot, [], edit.changes!), request.kind).toThrow(new FixError("newContainer"));
    }
  });

  it("rehearses at plan time, every change on its own as well as together", async () => {
    const edit = await plan("Song", REQUESTS);
    const snapshot = snapshotOf("Song");
    expect(() => rehearseWorkspaceEdit(snapshot, [], edit.changes!)).not.toThrow();
    for (const change of edit.changes!) {
      if (change.kind === "dropGroup") continue;
      expect(() => rehearseWorkspaceEdit(snapshot, [], [change]), change.kind).not.toThrow();
    }
    // The drop alone waits on the move that empties its group.
    expect(() => rehearseWorkspaceEdit(snapshot, [], [edit.changes!.at(-1)!])).toThrow(new FixError("needsChange"));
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
