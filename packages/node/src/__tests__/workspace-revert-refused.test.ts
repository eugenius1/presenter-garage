import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decodeGroupsDocument, decodeMacrosDocument } from "@presenter-garage/core/lib/configuration";
import { FixError } from "@presenter-garage/core/lib/fixes";
import type { StructureRequest } from "@presenter-garage/core/lib/structure";
import { createI18n } from "@presenter-garage/core/i18n/core";
import { syntheticBridgeSong, syntheticGroupsFile, syntheticMacrosFile } from "@presenter-garage/core/lib/__tests__/synthetic";
import { workspaceDocument, workspacePresentation } from "@presenter-garage/core/lib/__tests__/workspace-fixtures";
import { applyPlan } from "../apply";
import { openRoots } from "../library";
import { planSlideEdits, type RequestedChange } from "../planning";
import { everyLine, MAX_REVIEW_LINES, PlanStore } from "../plans";
import { openBackupDir } from "../write";
import { planRevert } from "../workspace-revert";
import { revisionHistory } from "../workspace-revisions";
import { sqlite } from "./workspace-db";
import { createWritableWorkspace, putConfiguration, putPresentation } from "./workspace-writable";

/**
 * Two refusals no real history reaches easily, each made to happen once: a
 * revision that differs only in what no edit changes, though the edits
 * found none to make, and a plan the document itself refuses when made in
 * memory. Either way nothing is planned, and the refusal says why.
 */

const once = vi.hoisted(() => ({ noEdits: false, refuse: false, unchanged: false }));

vi.mock("@presenter-garage/core/lib/revert", async (original) => {
  const actual = await original<typeof import("@presenter-garage/core/lib/revert")>();
  return {
    ...actual,
    revertEdits: (...args: Parameters<typeof actual.revertEdits>) => {
      if (!once.noEdits) return actual.revertEdits(...args);
      once.noEdits = false;
      return { lines: [], structure: [], gaps: [] };
    },
  };
});

vi.mock("../workspace-write", async (original) => {
  const actual = await original<typeof import("../workspace-write")>();
  return {
    ...actual,
    rehearseWorkspaceEdit: (...args: Parameters<typeof actual.rehearseWorkspaceEdit>) => {
      // Each group renamed keeping the colour it has: a plan whose result would still differ from the revision.
      if (once.unchanged) {
        const kept = args[2].map((c) => (c.kind === "renameGroup" ? { ...c, after: { ...c.after, color: c.before.color } } : c));
        return actual.rehearseWorkspaceEdit(args[0], args[1], kept);
      }
      if (!once.refuse) return actual.rehearseWorkspaceEdit(...args);
      once.refuse = false;
      throw new FixError("lossy");
    },
  };
});

let tmp: string;
let root: string;
let file: string;

/** Write a change as a person would, through `planSlideEdits()` and `applyPlan()`. */
async function write(edits: { boxIndex: number; lineIndex: number; text: string }[], changes: StructureRequest[] = []) {
  const store = new PlanStore();
  const { planId } = await planSlideEdits(
    [root],
    store,
    edits.map((e) => ({ path: file, ...e })),
    changes.map((c) => ({ path: file, ...c }) as RequestedChange)
  );
  const plan = store.take(planId)!;
  const run = await applyPlan([root], plan, everyLine(plan), await openBackupDir(path.join(tmp, "Backups"), [root]));
  expect(run.files[0].written).toBe(true);
}

describe.skipIf(!sqlite)("a revert refused once worked out", () => {
  beforeEach(async () => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-workspace-revert-refused-")));
    root = createWritableWorkspace(tmp);
    putPresentation(root, "Song", workspacePresentation(syntheticBridgeSong()));
    putConfiguration(root, "Groups", workspaceDocument("rv.data.ProGroupsDocument", decodeGroupsDocument(syntheticGroupsFile())));
    putConfiguration(root, "Macros", workspaceDocument("rv.data.MacrosDocument", decodeMacrosDocument(syntheticMacrosFile())));
    [root] = await openRoots([root]);
    file = path.join(root, "Libraries", "Default", "Song.pro");
  });
  afterEach(() => {
    once.noEdits = once.refuse = once.unchanged = false;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("says what differs where there is no edit to make and yet the presentation differs", async () => {
    const [original] = (await revisionHistory(file)).revisions;
    await write([], [{ kind: "renameGroup", groupIndex: 2, name: "Pont" }]);
    once.noEdits = true;
    await expect(planRevert([root], file, original.id, MAX_REVIEW_LINES)).rejects.toThrow(
      /cannot be put back as it read at revision .*: it differs only in what no edit can change, having the group “Bridge” named “Pont”\. Nothing was planned\./
    );
  });

  it("says why where the document refuses the plan made in memory", async () => {
    const [original] = (await revisionHistory(file)).revisions;
    // Words alone: planning makes no structural change in memory, so the revert's own check is the first to.
    await write([{ boxIndex: 0, lineIndex: 0, text: "Changed" }]);
    once.refuse = true;
    await expect(planRevert([root], file, original.id, MAX_REVIEW_LINES)).rejects.toThrow(
      `Song.pro: ${createI18n("en").t.tools.presentations.refusals.lossy}. Nothing was planned.`
    );
    expect(once.refuse).toBe(false);
  });

  it("says, in words, a group's colour that would still differ, and what to do about it", async () => {
    const [original] = (await revisionHistory(file)).revisions;
    // Renamed to a configured group, it took that group's colour.
    await write([], [{ kind: "renameGroup", groupIndex: 2, name: "Refrain" }]);
    once.unchanged = true;
    await expect(planRevert([root], file, original.id, MAX_REVIEW_LINES)).rejects.toThrow(
      /would not make it read as it did at revision .*\. Made, they would leave it with the group “Bridge” coloured rgba\(255,69,0,0\.5\) where the revision has no colour\. ProPresenter changes a group's colour and its configured group when it renames it\. Set those back by hand in ProPresenter, and the rest can be reverted then\. Nothing was planned\./
    );
  });
});
