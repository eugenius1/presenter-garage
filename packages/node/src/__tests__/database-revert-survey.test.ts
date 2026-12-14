import { LoroDoc } from "loro-crdt/base64";
import { describe, expect, it } from "vitest";
import { readGroups, readMacros } from "@presenter-garage/core/lib/configuration";
import { EditError, FixError, planLineEdits } from "@presenter-garage/core/lib/fixes";
import { revertEdits, type RevertSide } from "@presenter-garage/core/lib/revert";
import { StructureError } from "@presenter-garage/core/lib/structure";
import { planStructure } from "@presenter-garage/core/lib/structure-plan";
import { groupsFromDatabase, macrosFromDatabase } from "@presenter-garage/core/lib/database";
import { UserError } from "../workspace";
import { open } from "../presentations";
import { convertSnapshot, openDatabase } from "../database";
import { differences, differencesAfter } from "../database-revert";
import { presentationBytesAt, revisionsOf } from "../database-revisions";
import { storeOf } from "./database-db";

/**
 * How many of a real workspace's revisions a presentation can be put back
 * to with today's edits, and why the rest cannot: every revision of every
 * presentation but its last, worked out as a revert (`revertEdits()`),
 * planned as a plan is, made in memory as the write path makes it and
 * compared with the revision (`differencesAfter()`). Read-only: the store
 * is opened through `openDatabase()`, and every edit is made on a document
 * in memory. Prints the tally on stderr.
 *
 * PP_WORKSPACE_DIR=/path/to/Workspaces/<uuid> npm test -- database-revert-survey
 */

const REAL_WORKSPACE = process.env.PP_WORKSPACE_DIR;

const rootOf = (snapshot: Uint8Array): unknown => {
  const doc = new LoroDoc();
  try {
    doc.import(snapshot);
    return (doc.toJSON() as { root: unknown }).root;
  } finally {
    doc.free();
  }
};

const side = (bytes: Uint8Array): RevertSide => {
  const { raw, doc } = open("survey", bytes);
  return { raw, doc };
};

describe.skipIf(!REAL_WORKSPACE)("reverts in a real workspace", () => {
  it("put every presentation back to each of its revisions, or say why not", { timeout: 3_600_000 }, async () => {
    const db = await openDatabase(storeOf(REAL_WORKSPACE!));
    const rows = db.prepare("SELECT snapshot FROM workspace_streams WHERE kind = 'Presentation' AND scope = 0 AND snapshot IS NOT NULL").all();
    const config = (kind: string) => db.prepare("SELECT snapshot FROM workspace_streams WHERE kind = ? AND scope = 0").get(kind) as { snapshot: Uint8Array } | undefined;
    const [macrosRow, groupsRow] = [config("Macros"), config("Groups")];
    db.close();
    const macros = macrosRow ? readMacros(macrosFromDatabase(rootOf(macrosRow.snapshot)).message) : [];
    const groups = groupsRow ? readGroups(groupsFromDatabase(rootOf(groupsRow.snapshot)).message) : [];

    const tally = { presentations: rows.length, revisions: 0, same: 0, planned: 0, gaps: 0, refused: 0, differs: 0 };
    const reasons: Record<string, number> = {};
    const count = (what: string) => (reasons[what] = (reasons[what] ?? 0) + 1);

    for (const row of rows) {
      const snapshot = row.snapshot as Uint8Array;
      const now = side(convertSnapshot("Presentation", snapshot, "survey"));
      for (const revision of revisionsOf(snapshot, "survey").slice(0, -1)) {
        tally.revisions++;
        const then = side(presentationBytesAt(snapshot, revision, "survey"));
        const { lines, structure, gaps } = revertEdits(now, then);
        if (gaps.length > 0) {
          tally.gaps++;
          for (const kind of new Set(gaps.map((g) => g.kind))) count(`gap ${kind}`);
          continue;
        }
        if (lines.length === 0 && structure.length === 0) {
          // Nothing to edit, and still another structure (an arrangement, say): refused, as `planRevert()` refuses it.
          const left = differences(now, then);
          if (left.length === 0) tally.same++;
          else {
            tally.gaps++;
            for (const said of left) count(`only ${said.replace(/“[^”]*”/g, "“…”").replace(/\d+/g, "n")}`);
          }
          continue;
        }
        try {
          const fixes = lines.length > 0 ? planLineEdits(now.doc, lines, "database") : [];
          const changes = structure.length > 0 ? planStructure(now.raw, structure, { macros, groups }) : [];
          const left = differencesAfter(snapshot, [...fixes, ...changes], then, "survey");
          if (left.length === 0) tally.planned++;
          else {
            tally.differs++;
            for (const said of left) count(`differs ${said.replace(/“[^”]*”/g, "“…”").replace(/\d+/g, "n")}`);
          }
        } catch (e) {
          if (!(e instanceof EditError || e instanceof StructureError || e instanceof UserError || e instanceof FixError)) throw e;
          tally.refused++;
          count(`refused ${e instanceof EditError || e instanceof StructureError ? e.reason : e.message.replace(/^survey: /, "")}`);
        }
      }
    }
    process.stderr.write(`${JSON.stringify({ tally, reasons }, null, 2)}\n`);
    // Every revision is accounted for, and none planned that would read otherwise than its revision.
    expect(tally.same + tally.planned + tally.gaps + tally.refused + tally.differs).toBe(tally.revisions);
  });
});
