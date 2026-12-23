import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { databaseAt } from "../database";
import { checkLibraryForPlanning } from "../database-library";
import { sqlite, storeOf } from "./database-db";
import { createWritableWorkspace, putLibraryData } from "./database-writable";

/**
 * A ProPresenter 22 rename's library list, checked as it is planned: the
 * item each rename changes found in it exactly once and changed in a
 * rehearsal, before anybody is asked to choose the rename.
 */
describe.skipIf(!sqlite)("a workspace's library list, as a rename is planned", () => {
  let tmp: string;
  let root: string;

  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pg-library-plan-")));
    root = createWritableWorkspace(tmp);
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const check = async (from: string) => checkLibraryForPlanning((await databaseAt(root))!, [{ from, to: "Default/Renamed" }]);

  it("takes a rename of an item it lists", async () => {
    putLibraryData(root, { Default: ["Default/Song"] });
    await expect(check("Default/Song")).resolves.toBeUndefined();
  });

  it("refuses a rename of an item it does not list, naming the song", async () => {
    putLibraryData(root, { Default: ["Default/Song"] });
    await expect(check("Default/Other")).rejects.toThrow(/^Default\/Other: the workspace's library list .*Nothing was planned\.$/);
  });

  it("refuses a move into a library the list spells otherwise than asked, naming it as the list spells it", async () => {
    putLibraryData(root, { Default: ["Default/Song"], CHANTS: [] });
    await expect(checkLibraryForPlanning((await databaseAt(root))!, [{ from: "Default/Song", to: "Chants/Song" }])).rejects.toThrow(
      /^Default\/Song: the workspace's library list spells the library it would go to Libraries\/CHANTS, .*Nothing was planned\.$/
    );
  });

  it("refuses a workspace with no library list", async () => {
    await expect(check("Default/Song")).rejects.toThrow(/library list does not hold it exactly once.*Nothing was planned/);
  });

  it("refuses a store reached through a symlink", async () => {
    putLibraryData(root, { Default: ["Default/Song"] });
    const database = (await databaseAt(root))!;
    const store = storeOf(root);
    fs.renameSync(store, `${store}.real`);
    fs.symlinkSync(`${store}.real`, store);
    await expect(checkLibraryForPlanning(database, [{ from: "Default/Song", to: "Default/Renamed" }])).rejects.toThrow(/reached through a symlink/);
  });
});
