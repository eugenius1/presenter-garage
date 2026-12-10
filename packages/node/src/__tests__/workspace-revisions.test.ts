import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { LoroDoc } from "loro-crdt/base64";
import { workspacePresentation } from "@presenter-garage/core/lib/__tests__/workspace-fixtures";
import {
  compareRevisions,
  groupRevisions,
  revisionHistory,
  revisionIn,
  revisionSlides,
  revisionsOf,
  rootAt,
  SITTING_GAP_SECONDS,
} from "../workspace-revisions";
import type { DocumentChange } from "../workspace-history";
import { workspaceAt } from "../workspace";
import { proFile, rtf } from "./songs";
import { createWorkspace, putDocument, sqlite } from "./workspace-db";

/**
 * A presentation's revisions, and the presentation at any of them, from a
 * history built as a real one was seen to be (docs/propresenter-22-workspaces.md):
 * the upgrade's import with no time, a migration that names itself, a
 * person's sittings at ProPresenter of several saves each, a song only
 * opened, and a write of ours.
 */

const T = (iso: string) => Date.parse(iso) / 1000;
const OTHER = "1531970598674994332";
const ME = "8605992135545059269";

type Json = Record<string, any>;

/** The song as the upgrade imported it. */
const original = () =>
  workspacePresentation(
    proFile({
      name: "Gloire",
      groups: [
        { name: "Couplet", slides: [["Gloire à Dieu"], ["Paix sur la terre"]] },
        { name: "Refrain", slides: [{ lines: ["Alléluia"], macros: ["Fondu"] }] },
      ],
    })
  ) as Json;

/** The uuid of the `n`th slide of a group, as its placement holds it. */
const cueOf = (root: Json, group: number, n: number): string => root.cue_group_placements[group].children[n].meta.uuid;

/** The root with one slide's text replaced. */
function withText(root: Json, group: number, n: number, lines: string[]): Json {
  const next = structuredClone(root);
  const cue = next.cues[cueOf(root, group, n)];
  cue.actions[0].ActionTypeData.slide.Slide.presentation.base_slide.elements[0].element.text.rtf_data = rtf(lines);
  return next;
}

/** Commit what `edit` sets as one change by `peer`, at `at` (none for the import), with `message` if any. */
function commit(doc: LoroDoc, peer: string, at: number | undefined, edit: (root: Json) => Json, message?: string) {
  const map = doc.getMap("root");
  const before = map.toJSON() as Json;
  const after = edit(before);
  doc.setPeerId(peer as `${number}`);
  for (const [key, value] of Object.entries(after)) {
    if (JSON.stringify(before[key]) !== JSON.stringify(value)) map.set(key, value as never);
  }
  doc.commit({ ...(at !== undefined && { timestamp: at }), ...(message && { message }) });
}

function history(): Uint8Array {
  const doc = new LoroDoc();
  // ProPresenter's saves were each seen as a change of their own, seconds apart; Loro would merge them by default.
  doc.setChangeMergeInterval(0);
  const song = original();
  commit(doc, "1", undefined, () => song);
  commit(doc, "77", T("2026-11-07T16:50:47Z"), (r) => ({ ...r, value_array_migration_version: "2" }), "ProCore media identity migration");
  // One sitting on another computer: two saves a minute apart.
  commit(doc, OTHER, T("2026-11-10T12:00:00Z"), (r) => withText(r, 0, 0, ["Gloire à notre Dieu"]));
  commit(doc, OTHER, T("2026-11-10T12:01:00Z"), (r) => withText(r, 1, 0, ["Alléluia, amen"]));
  // Opened two days later, and nothing changed but the arrangement it opened on.
  commit(doc, OTHER, T("2026-11-12T09:00:00Z"), (r) => ({ ...r, selected_arrangement: { string: "A" } }));
  // On this computer: the first group renamed and its two slides swapped.
  commit(doc, ME, T("2026-11-20T18:00:00Z"), (r) => {
    const next = structuredClone(r);
    next.cue_group_placements[0].meta.Kind.group.name = "Verset";
    next.cue_group_placements[0].children.reverse();
    return next;
  });
  commit(doc, "99", T("2026-11-21T08:00:00Z"), (r) => withText(r, 0, 0, ["Paix sur la terre !"]), "Presenter Garage: slide edits");
  const bytes = doc.export({ mode: "snapshot" });
  doc.free();
  return bytes;
}

describe("a presentation's revisions", () => {
  it("are runs of one computer's saves, each put down to who made it, in the order they were made", () => {
    const revisions = revisionsOf(history(), "Gloire.pro", ME);
    expect(revisions.map((r) => [r.by, r.changes, r.message ?? null, r.openedOnly])).toEqual([
      ["upgrade", 1, null, false],
      ["propresenter", 1, "ProCore media identity migration", false],
      ["otherComputer", 2, null, false],
      ["otherComputer", 1, null, true],
      ["thisComputer", 1, null, false],
      ["presenterGarage", 1, "Presenter Garage: slide edits", false],
    ]);
    expect(revisions[0]).not.toHaveProperty("from");
    expect(revisions[2]).toMatchObject({ peer: OTHER, from: new Date("2026-11-10T12:00:00Z"), to: new Date("2026-11-10T12:01:00Z") });
    // Every id is different, and names the revision's last op.
    expect(new Set(revisions.map((r) => r.id)).size).toBe(revisions.length);
    expect(revisions[2].id).toMatch(new RegExp(`^${OTHER}@\\d+$`));
  });

  it("does not know this computer without its peer, and calls its sittings another computer's", () => {
    expect(revisionsOf(history(), "Gloire.pro").map((r) => r.by)).toContain("otherComputer");
    expect(revisionsOf(history(), "Gloire.pro").map((r) => r.by)).not.toContain("thisComputer");
  });

  it("finds a revision by its id saying who made it as the history does, this computer's included", () => {
    const listed = revisionsOf(history(), "Gloire.pro", ME);
    for (const revision of listed) {
      expect(revisionIn(history(), revision.id, "Gloire.pro", ME)).toMatchObject({ id: revision.id, by: revision.by, version: revision.version });
    }
    expect(listed.map((r) => r.by)).toContain("thisComputer");
  });

  it("puts a timed change by the upgrade's peer down to another computer, claiming nothing more of it", () => {
    // Peer 1 was seen only importing (no time) and running migrations (a message): nothing marks one like this as anything else.
    const doc = new LoroDoc();
    commit(doc, "1", T("2026-11-27T00:04:36Z"), () => original());
    const bytes = doc.export({ mode: "snapshot" });
    doc.free();
    expect(revisionsOf(bytes, "New.pro", ME).map((r) => r.by)).toEqual(["otherComputer"]);
  });

  it("checks a copy out at any revision, as the document stood then", () => {
    const snapshot = history();
    const revisions = revisionsOf(snapshot, "Gloire.pro");
    expect(rootAt(snapshot, revisions[0].version, "Gloire.pro")).toMatchObject({ value_array_migration_version: "1", selected_arrangement: null });
    expect((rootAt(snapshot, revisions[1].version, "Gloire.pro") as Json).value_array_migration_version).toBe("2");
    expect((rootAt(snapshot, revisions[3].version, "Gloire.pro") as Json).selected_arrangement).toEqual({ string: "A" });
  });

  it("says which file it could not read", () => {
    expect(() => revisionsOf(new Uint8Array([1, 2, 3]), "Gloire.pro")).toThrow("Could not read Gloire.pro");
    expect(() => rootAt(new Uint8Array([1, 2, 3]), {}, "Gloire.pro")).toThrow("Could not read Gloire.pro");
  });
});

describe("grouping saves into revisions", () => {
  const change = (peer: string, lamport: number, at?: string, message?: string): DocumentChange => ({
    peer,
    counter: lamport,
    length: 1,
    lamport,
    ...(at && { at: new Date(at) }),
    ...(message && { message }),
    fields: ["cues"],
  });

  it(`starts a new revision after a pause of more than ${SITTING_GAP_SECONDS / 60} minutes`, () => {
    const revisions = groupRevisions([
      change(OTHER, 1, "2026-11-10T12:00:00Z"),
      change(OTHER, 2, "2026-11-10T12:10:00Z"),
      change(OTHER, 3, "2026-11-10T12:20:01Z"),
    ]);
    expect(revisions.map((r) => r.changes)).toEqual([2, 1]);
    expect(revisions[1].version).toEqual({ [OTHER]: 4 });
  });

  it("goes by the order the changes were made in, not by their computers' clocks", () => {
    // Another computer's clock an hour behind: its change still comes after the one it was made on top of.
    const revisions = groupRevisions([change(OTHER, 2, "2026-11-10T11:00:00Z"), change(ME, 1, "2026-11-10T12:00:00Z")], ME);
    expect(revisions.map((r) => r.by)).toEqual(["thisComputer", "otherComputer"]);
    expect(revisions[0].version).toEqual({ [ME]: 2 });
    expect(revisions[1].version).toEqual({ [ME]: 2, [OTHER]: 3 });
  });

  it("starts a new revision where the message changes, even within a sitting", () => {
    const revisions = groupRevisions([
      change("5", 1, "2026-11-10T12:00:00Z", "ImportAndAttachMedia a"),
      change("5", 2, "2026-11-10T12:00:00Z", "ImportAndAttachMedia b"),
    ]);
    expect(revisions.map((r) => r.message)).toEqual(["ImportAndAttachMedia a", "ImportAndAttachMedia b"]);
  });
});

describe.skipIf(!sqlite)("a presentation's revisions in a workspace", () => {
  let tmp: string;
  let file: string;

  beforeAll(async () => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-revisions-")));
    createWorkspace(tmp);
    putDocument(tmp, "Presentation", "Default/Gloire", history());
    // Recognised as a workspace, as opening it in the app does first.
    await workspaceAt(tmp);
    file = path.join(tmp, "Libraries", "Default", "Gloire.pro");
  });
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it("lists them from the snapshot as stored, and leaves the store as it was", async () => {
    const before = fs.readFileSync(path.join(tmp, "DocumentStore", "workspace-v1.sqlite3"));
    const { revisions, sha256 } = await revisionHistory(file, ME);
    expect(revisions).toHaveLength(6);
    expect(sha256).not.toBe("");
    expect(fs.readFileSync(path.join(tmp, "DocumentStore", "workspace-v1.sqlite3"))).toEqual(before);
  });

  it("reads the slides at any revision, converted as the current state is", async () => {
    const { revisions } = await revisionHistory(file);
    const slides = async (i: number) => (await revisionSlides(file, revisions[i].id)).groups;
    expect(await slides(0)).toEqual([
      { name: "Couplet", slides: [{ lines: ["Gloire à Dieu"], macros: [] }, { lines: ["Paix sur la terre"], macros: [] }] },
      { name: "Refrain", slides: [{ lines: ["Alléluia"], macros: ["Fondu"] }] },
    ]);
    expect((await slides(2))[0].slides[0].lines).toEqual(["Gloire à notre Dieu"]);
    expect((await slides(5))[0]).toEqual({
      name: "Verset",
      slides: [{ lines: ["Paix sur la terre !"], macros: [] }, { lines: ["Gloire à notre Dieu"], macros: [] }],
    });
  });

  it("says what changed between two, word by word and in the structure", async () => {
    const { revisions } = await revisionHistory(file);
    const sitting = await compareRevisions(file, revisions[1].id, revisions[2].id);
    expect(sitting.structure).toEqual([]);
    expect(sitting.rows[0].b?.slides[0].lines).toEqual([["Gloire à ", ["notre"], " Dieu"]]);
    // Word by word: "Alléluia," is not the word "Alléluia".
    expect(sitting.rows[1].b?.slides[0].lines).toEqual([[["Alléluia, amen"]]]);

    const renamed = await compareRevisions(file, revisions[3].id, revisions[4].id);
    expect(renamed.structure).toEqual([
      { kind: "groupRenamed", from: "Couplet", to: "Verset" },
      { kind: "slideMoved", from: { slide: 1, group: "Couplet" }, to: { slide: 2, group: "Verset" } },
    ]);
  });

  it("refuses a revision the history does not hold, and a file outside a workspace", async () => {
    await expect(revisionSlides(file, `${OTHER}@999`)).rejects.toThrow(`no revision ${OTHER}@999`);
    await expect(compareRevisions(file, `${OTHER}@999`, `${ME}@0`)).rejects.toThrow("no revision");
    const outside = path.join(tmp, "Elsewhere.pro");
    await expect(revisionHistory(outside)).rejects.toThrow("only a ProPresenter 22 workspace keeps a presentation's history");
  });
});
