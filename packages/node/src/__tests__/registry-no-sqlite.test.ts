import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { discover, foundText } from "../commands/discover";
import { activeWorkspace } from "../commands/source";
import { readRegistry } from "../registry";
import type { RecordedWorkspace } from "../recorded-workspaces";
import { defaultWorkspaceDir, WorkspaceSession } from "../session";

/**
 * A computer with ProPresenter 22's registry and a Node that cannot read it,
 * as one before 22.13 cannot (#194): the workspace ProPresenter 20 or 21 left
 * behind was opened in place of the one in use, without a word. The registry
 * here need hold nothing, as no Node this stands for could look.
 */

vi.mock("node:sqlite", () => {
  throw new Error("No such built-in module: node:sqlite");
});

const NEEDS = `ProPresenter 22's list of workspaces could not be read: Reading a ProPresenter 22 workspace needs Node 22.13 or later; this is ${process.version}.`;

let tmp: string;
let old: string;
let dirs: { workspaces: string; folders: string; documents: string; recorded: RecordedWorkspace[] };

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pg-registry-")));
  old = path.join(tmp, "UserWorkspaces", "Old");
  dirs = { workspaces: path.join(tmp, "Workspaces"), folders: path.join(tmp, "UserWorkspaces"), documents: path.join(tmp, "Documents"), recorded: [{ name: "Old", path: old, active: true }] };
  for (const dir of [path.join(old, "Libraries"), dirs.workspaces, dirs.documents]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dirs.workspaces, "registry-v1.sqlite3"), "");
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("ProPresenter 22's registry, on a Node that cannot read it", () => {
  it("says so, with the Node version, rather than that there are no workspaces", async () => {
    expect(await readRegistry(dirs.workspaces)).toEqual({ workspaces: [], problem: NEEDS });
  });

  it("opens nothing by default, neither the recorded workspace, nor Documents, nor the only one made elsewhere", async () => {
    await expect(defaultWorkspaceDir(dirs)).rejects.toThrow(`${NEEDS} Which workspace ProPresenter has open is not known, so none was opened: name the one to read.`);
    const session = new WorkspaceSession({ workspaceReadOnly: true, registered: () => readRegistry(dirs.workspaces), findDefault: () => defaultWorkspaceDir(dirs) });
    expect(await session.openDefault()).toEqual({ problem: expect.stringContaining(NEEDS) });
    await expect(session.get()).rejects.toThrow(NEEDS);
  });

  it("still opens a ProPresenter 7 folder that is named, noting what is not known of it", async () => {
    const session = new WorkspaceSession({ workspaceReadOnly: true, registered: () => readRegistry(dirs.workspaces) });
    const opened = await session.open(old, "approved");
    expect(opened).toMatchObject({ root: old, kind: "folder" });
    expect(opened.notes).toEqual([`${NEEDS} Whether this is the workspace ProPresenter has open, or an old one ProPresenter 22 has replaced, is not known.`]);
  });

  it("is said by find_workspaces, which calls no older workspace active", async () => {
    const found = await discover(dirs);
    expect(found).toMatchObject({ registryProblem: NEEDS, folders: [old], recorded: [{ path: old, present: true }] });
    expect(found).not.toHaveProperty("active");
    expect(found).not.toHaveProperty("workspaces");
    const text = foundText(found);
    expect(text).toContain(`  ${NEEDS}\n`);
    expect(text).toContain("(* open, perhaps from before an upgrade to 22)");
    expect(text).toMatch(/Active: not known$/);
  });

  it("refuses the source `active`, which would have been the older workspace", async () => {
    await expect(activeWorkspace(dirs.workspaces, dirs.recorded)).rejects.toThrow(`${NEEDS} Which workspace ProPresenter has open is not known`);
  });

  it("changes nothing where there is no registry at all", async () => {
    fs.rmSync(dirs.workspaces, { recursive: true });
    expect(await readRegistry(dirs.workspaces)).toEqual({ workspaces: [] });
    expect(await defaultWorkspaceDir(dirs)).toBe(old);
    expect(await discover(dirs)).toMatchObject({ active: old });
    expect(await discover(dirs)).not.toHaveProperty("registryProblem");
  });
});
