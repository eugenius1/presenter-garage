import fs from "node:fs/promises";
import path from "node:path";
import type { Edit } from "@presenter-garage/core/lib/edit";
import { fileNameKey } from "@presenter-garage/core/lib/edit-kinds/rename-presentation";

/**
 * A presentation's path changing: renamed in its library, and one day moved
 * to another. Which path a file's edits give it, and whether that path's
 * name is free, are worked out here, once, for the planner that refuses a
 * taken name before anybody is asked and for the writer that checks it again
 * just before it makes the file (`relocateOne()` in `write.ts`). A kind of
 * edit that changes the path is one more case of `pathAfter()`; the write
 * is the same. docs/adr/0005-path-changes.md says how, and why in that order.
 */

/** The path `file` would have once `edits` are made, or undefined when they leave it where it is. */
export function pathAfter(file: string, edits: readonly Edit[]): string | undefined {
  const rename = edits.find((edit) => edit.kind === "renamePresentation");
  if (!rename) return undefined;
  return path.join(path.dirname(file), `${rename.after}${path.extname(file)}`);
}

/**
 * The file or folder already in the folder `target` would go in that has
 * its name, or one a disk ignoring case and how accents are composed reads
 * as it, as macOS's and Windows's both do by default; undefined when the
 * name is free. A folder that cannot be listed takes every name: nothing
 * can be said to be free there.
 */
export async function nameTakenBy(target: string): Promise<string | undefined> {
  const dir = path.dirname(target);
  const key = fileNameKey(path.basename(target));
  let entries: string[];
  try {
    entries = await fs.readdir(dir);
  } catch {
    return dir;
  }
  const taken = entries.find((entry) => fileNameKey(entry) === key);
  return taken === undefined ? undefined : path.join(dir, taken);
}
