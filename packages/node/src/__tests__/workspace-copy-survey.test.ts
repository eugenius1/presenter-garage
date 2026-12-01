import { LoroDoc } from "loro-crdt/base64";
import { describe, expect, it } from "vitest";
import { readMacros } from "@presenter-garage/core/lib/configuration";
import { FixError } from "@presenter-garage/core/lib/fixes";
import { readStructure, StructureError, type StructureRequest } from "@presenter-garage/core/lib/structure";
import { planStructure } from "@presenter-garage/core/lib/structure-plan";
import { macrosFromWorkspace, presentationFromWorkspace } from "@presenter-garage/core/lib/workspace";
import { openDatabase } from "../workspace";
import { rehearseWorkspaceEdit } from "../workspace-write";
import { storeOf } from "./workspace-db";

/**
 * How many of a real workspace's slides can be copied, and how many of its
 * slides can be given a macro, made in memory exactly as the write path
 * makes them and checked as it checks them (`rehearseWorkspaceEdit()`), and
 * why the rest are refused. Read-only: the store is opened through
 * `openDatabase()`, and every copy is made on a document in memory.
 *
 * PP_WORKSPACE_DIR=/path/to/Workspaces/<uuid> npm test -- workspace-copy-survey
 */

const REAL_WORKSPACE = process.env.PP_WORKSPACE_DIR;

type Json = any;

const rootOf = (snapshot: Uint8Array): Json => {
  const doc = new LoroDoc();
  doc.import(snapshot);
  const root = (doc.toJSON() as { root: Json }).root;
  doc.free();
  return root;
};

describe.skipIf(!REAL_WORKSPACE)("copies in a real workspace", () => {
  it("copy every slide and add a macro to one, or are refused for a reason", { timeout: 1_800_000 }, async () => {
    const db = await openDatabase(storeOf(REAL_WORKSPACE!));
    const rows = db.prepare("SELECT snapshot FROM workspace_streams WHERE kind = 'Presentation' AND scope = 0 AND snapshot IS NOT NULL").all();
    const macrosRow = db.prepare("SELECT snapshot FROM workspace_streams WHERE kind = 'Macros' AND scope = 0").get() as { snapshot: Uint8Array } | undefined;
    db.close();
    const macros = macrosRow ? readMacros(macrosFromWorkspace(rootOf(macrosRow.snapshot)).message) : [];

    const tally = { presentations: rows.length, slides: 0, copied: 0, macroTried: 0, macroAdded: 0 };
    const reasons: Record<string, number> = {};
    // A refusal is a document the copy does not fit; anything else, or a copy that came back other than planned, is a bug.
    const refuse = (what: string, e: unknown) => {
      if (!(e instanceof FixError || e instanceof StructureError) || e.reason === "verifyFailed") throw e;
      reasons[`${what} ${e.reason}`] = (reasons[`${what} ${e.reason}`] ?? 0) + 1;
    };

    for (const row of rows) {
      const snapshot = row.snapshot as Uint8Array;
      const { message } = presentationFromWorkspace(rootOf(snapshot));
      const structure = readStructure(message);
      // Every slide copied in one plan, each right after itself; one by one where the whole is refused.
      const requests: StructureRequest[] = structure.slides.map((_, slideIndex) => ({ kind: "duplicateSlide", slideIndex }));
      tally.slides += requests.length;
      const tryOne = (request: StructureRequest): boolean => {
        try {
          rehearseWorkspaceEdit(snapshot, [], planStructure(message, [request], { macros }));
          return true;
        } catch (e) {
          refuse(request.kind, e);
          return false;
        }
      };
      try {
        if (requests.length > 0) rehearseWorkspaceEdit(snapshot, [], planStructure(message, requests, { macros }));
        tally.copied += requests.length;
      } catch (e) {
        // Refused together for a reason one of them has: each alone says which. Never a read-back that failed.
        if (!(e instanceof FixError || e instanceof StructureError) || e.reason === "verifyFailed") throw e;
        for (const request of requests) if (tryOne(request)) tally.copied++;
      }
      // A macro on the last slide that has none of it yet, as the Pause-at-end cleanup would add one.
      const macro = macros.find((m) => m.uuid && !structure.slides.at(-1)?.macros.some((s) => s.uuid?.toLowerCase() === m.uuid!.toLowerCase()));
      if (macro && structure.slides.length > 0) {
        tally.macroTried++;
        if (tryOne({ kind: "addMacro", slideIndex: structure.slides.length - 1, macro: macro.uuid! })) tally.macroAdded++;
      }
    }

    process.stderr.write(`${JSON.stringify({ tally, reasons }, null, 2)}\n`);
    expect(tally.copied).toBeGreaterThan(0);
  });
});
