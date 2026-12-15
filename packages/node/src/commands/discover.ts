import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  folderWorkspaces,
  folderWorkspacesDir,
  registeredWorkspaces,
  workspacesDir,
  type RegisteredWorkspace,
} from "../database";
import { olderActive, recordedWorkspaces, type RecordedWorkspace } from "../recorded-workspaces";

/**
 * The ProPresenter workspaces on this computer, found where ProPresenter keeps
 * them: the workspaces ProPresenter 22 has registered, the folder workspaces
 * ProPresenter 20 and 21 made and their own record of which is open, and
 * `Documents/ProPresenter`, where every version before 20 keeps its workspace.
 */

export interface Found {
  /** Where ProPresenter 22's registry is looked for. */
  registry: string;
  /** Each list below is left out where it holds none. */
  workspaces?: (RegisteredWorkspace & { present: boolean })[];
  /** ProPresenter 20 and 21's workspaces, each a folder of `.pro` files. */
  folders?: string[];
  /**
   * The workspaces ProPresenter 20 or 21 records, the one it has open marked:
   * stale once ProPresenter 22 has registered any, since the upgrade leaves
   * it naming the old folder.
   */
  recorded?: (RecordedWorkspace & { present: boolean })[];
  /** `Documents/ProPresenter`, if it is there. */
  documents?: string;
  /**
   * The workspace the source `active` opens, if there is one: ProPresenter
   * 22's, or where it has registered none, the one ProPresenter 20 or 21
   * records (`olderActive()`).
   */
  active?: string;
}

const isDir = (p: string) => fs.stat(p).then((s) => s.isDirectory(), () => false);

export async function discover(
  dirs: { workspaces?: string; folders?: string; documents?: string; recorded?: readonly RecordedWorkspace[] } = {}
): Promise<Found> {
  const registry = dirs.workspaces ?? workspacesDir();
  const registered = await registeredWorkspaces(registry);
  const workspaces = await Promise.all(registered.map(async (w) => ({ ...w, present: await isDir(w.root) })));
  const documents = dirs.documents ?? path.join(os.homedir(), "Documents", "ProPresenter");
  const recorded = dirs.recorded ?? (await recordedWorkspaces());
  const folders = await folderWorkspaces(dirs.folders ?? folderWorkspacesDir());
  const active = registered.find((w) => w.active)?.root ?? (await olderActive(registered, recorded));
  return {
    registry,
    ...(workspaces.length > 0 && { workspaces }),
    ...(folders.length > 0 && { folders }),
    ...(recorded.length > 0 && { recorded: await Promise.all(recorded.map(async (w) => ({ ...w, present: await isDir(w.path) }))) }),
    ...((await isDir(documents)) && { documents }),
    ...(active && { active }),
  };
}

export function foundText(found: Found): string {
  const out: string[] = [];
  out.push(`ProPresenter 22 workspaces (${found.registry}):`);
  const { workspaces = [], folders = [], recorded = [] } = found;
  if (workspaces.length === 0) out.push("  none");
  for (const w of workspaces) {
    const notes = [w.cloud ? "Cloud" : "local", `schema ${w.schemaVersion}`, w.active ? "active" : "", w.present ? "" : "missing"];
    out.push(`  ${w.active ? "*" : " "} ${w.name}: ${w.root} (${notes.filter(Boolean).join(", ")})`);
    if (w.copiedFrom) out.push(`      made from ${w.copiedFrom}`);
  }
  out.push("ProPresenter 20 and 21 workspaces:");
  out.push(...(folders.length ? folders.map((f) => `    ${f}`) : ["  none"]));
  if (recorded.length) {
    const stale = workspaces.length ? ", from before the upgrade to 22 and no longer read" : "";
    out.push(`Recorded by ProPresenter 20 or 21 (* open${stale}):`);
    for (const w of recorded) out.push(`  ${w.active ? "*" : " "} ${w.name}: ${w.path}${w.present ? "" : " (missing)"}`);
  }
  out.push(`Documents/ProPresenter: ${found.documents ?? "none"}`);
  out.push(found.active ? `Active: ${found.active} (use it as the source "active")` : "Active: none");
  return out.join("\n");
}
