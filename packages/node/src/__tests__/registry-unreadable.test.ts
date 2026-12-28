import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { discover } from "../commands/discover";
import { readSource, sourceCounts } from "../commands/source";
import { sqlite } from "./database-db";
import { describeFolder } from "../folder-reads";
import { WorkspaceSession } from "../session";
import { createWritableWorkspace, presentationRoot, putPresentation } from "./database-writable";
import { writeRegistry } from "./songs";

/**
 * ProPresenter 22's registry when it cannot be read at once, or at all
 * (#194): locked by another process, as the first of several servers to read
 * it does while it rebuilds the log's index, or damaged. Either was taken for
 * there being no workspaces.
 */

const suite = it.skipIf(!sqlite);

let tmp: string;
let registry: string;
beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pg-locked-")));
  registry = path.join(tmp, "Workspaces");
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** Another process that locks the registry, says so, and lets go after `ms`. */
const HOLD = `
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(process.argv[1]);
db.exec("PRAGMA journal_mode = WAL; PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE; INSERT INTO meta VALUES ('held', '1')");
console.log("locked");
setTimeout(() => { db.exec("COMMIT"); db.close(); }, Number(process.argv[2]));
`;

suite("waits for another process to let go of it, rather than find no workspaces", async () => {
  const root = path.join(registry, "ebcb5c83-0000-4000-8000-000000000000");
  writeRegistry(registry, root);
  const holder = spawn(process.execPath, ["--no-warnings", "-e", HOLD, path.join(registry, "registry-v1.sqlite3"), "300"], { stdio: ["ignore", "pipe", "inherit"] });
  const exited = once(holder, "exit");
  try {
    await once(holder.stdout, "data");
    const found = await discover({ workspaces: registry, folders: path.join(tmp, "none"), documents: path.join(tmp, "none"), recorded: [] });
    expect(found.registryProblem).toBeUndefined();
    expect(found.active).toBe(root);
  } finally {
    await exited;
  }
});

suite("still opens a ProPresenter 22 workspace beside a damaged one, saying what is then not known of it", async () => {
  const root = createWritableWorkspace(tmp);
  putPresentation(root, "Checked Song", presentationRoot(() => []));
  fs.writeFileSync(path.join(path.dirname(root), "registry-v1.sqlite3"), "not a database");
  const problem = expect.stringMatching(/^ProPresenter 22's list of workspaces could not be read: Could not read .*: file is not a database\.$/);

  expect(await describeFolder(root)).toMatchObject({ registryProblem: problem, folder: { name: path.basename(root) } });
  // Said once, though this computer's registry is the same one and says it too.
  const session = new WorkspaceSession({ workspaceReadOnly: true, registered: async () => ({ workspaces: [], problem: "Not this." }) });
  const { notes } = await session.open(root, "approved");
  expect(notes).toEqual([expect.stringMatching(/file is not a database\. This workspace's name, and whether it is a ProPresenter Cloud workspace, may be missing here\.$/)]);

  // The folder it was made from, which dates the songs not edited since, is not found: said, never passed off as there being none.
  const source = await readSource({ label: "main", path: root }, { history: false });
  expect(source.legacy).toBeUndefined();
  expect(sourceCounts(source)).toMatchObject({ songs: 1, registryProblem: problem });
  expect(sourceCounts(await readSource({ label: "main", path: root }, { history: false, undated: true }))).not.toHaveProperty("registryProblem");
});
