import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decodeGroupsDocument, decodeMacrosDocument } from "@presenter-garage/core/lib/configuration";
import { syntheticBridgeSong, syntheticGroupsFile, syntheticMacrosFile } from "@presenter-garage/core/lib/__tests__/synthetic";
import { workspaceDocument, workspacePresentation } from "@presenter-garage/core/lib/__tests__/workspace-fixtures";
import { openRoots } from "../library";
import { applyPlan } from "../apply";
import { planSlideEdits } from "../planning";
import { everyLine, MAX_REVIEW_LINES, PlanStore } from "../plans";
import { openBackupDir } from "../write";
import { planRevert } from "../workspace-revert";
import { revisionHistory } from "../workspace-revisions";
import { sqlite } from "./workspace-db";
import { createWritableWorkspace, putConfiguration, putPresentation } from "./workspace-writable";

/**
 * A presentation that changes between the read a revert is worked out from
 * and the read it is planned from: the plan would name lines and slides of
 * another version, so nothing is planned. The second read is made to see
 * another row, as a save by ProPresenter in between would.
 */

vi.mock("../planning", async (original) => {
  const actual = await original<typeof import("../planning")>();
  return {
    ...actual,
    planFiles: async (...args: Parameters<typeof actual.planFiles>) =>
      (await actual.planFiles(...args)).map((file) => ({ ...file, sha256: "another read" })),
  };
});

let tmp: string;

describe.skipIf(!sqlite)("a presentation changed while its revert is planned", () => {
  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-workspace-revert-changed-")));
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it("is refused, and nothing is planned", async () => {
    let root = createWritableWorkspace(tmp);
    putPresentation(root, "Song", workspacePresentation(syntheticBridgeSong()));
    putConfiguration(root, "Groups", workspaceDocument("rv.data.ProGroupsDocument", decodeGroupsDocument(syntheticGroupsFile())));
    putConfiguration(root, "Macros", workspaceDocument("rv.data.MacrosDocument", decodeMacrosDocument(syntheticMacrosFile())));
    [root] = await openRoots([root]);
    const file = path.join(root, "Libraries", "Default", "Song.pro");
    const [original] = (await revisionHistory(file)).revisions;
    // An edit written as any is, through `planSlideEdits()`, whose own `planFiles()` is the real one.
    const store = new PlanStore();
    const { planId } = await planSlideEdits([root], store, [{ path: file, boxIndex: 0, lineIndex: 0, text: "Changed" }]);
    const plan = store.take(planId)!;
    const run = await applyPlan([root], plan, everyLine(plan), await openBackupDir(path.join(tmp, "Backups"), [root]));
    expect(run.files[0].written).toBe(true);

    await expect(planRevert([root], file, original.id, MAX_REVIEW_LINES)).rejects.toThrow(
      /changed while the revert was being planned\. Plan it again\. Nothing was planned\./
    );
  });
});
