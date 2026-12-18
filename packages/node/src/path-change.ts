import fs from "node:fs/promises";
import path from "node:path";
import type { Edit } from "@presenter-garage/core/lib/edit";
import { fileNameKey } from "@presenter-garage/core/lib/edit-kinds/rename-presentation";

/**
 * A presentation's path changing: renamed in its library, or moved to
 * another library of the same ProPresenter folder. Which path a file's edits give it, and whether that path's
 * name is free, are worked out here, once, for the planner that refuses a
 * taken name before anybody is asked and for the writer that checks it again
 * just before it makes the file (`relocateOne()` in `write.ts`). A kind of
 * edit that changes the path is one more case of `pathAfter()`; the write
 * is the same. docs/adr/0005-path-changes.md says how, and why in that order.
 */

/**
 * The path `file` would have once `edits` are made, or undefined when they
 * leave it where it is: renamed, beside itself; moved, under the same name in
 * the library folder beside its own. Throws for a move of a file no longer in
 * the library it was planned from, which no plan holds.
 */
export function pathAfter(file: string, edits: readonly Edit[]): string | undefined {
  for (const edit of edits) {
    if (edit.kind === "renamePresentation") return path.join(path.dirname(file), `${edit.after}${path.extname(file)}`);
    if (edit.kind === "movePresentation") {
      const library = path.dirname(file);
      if (fileNameKey(path.basename(library)) !== fileNameKey(edit.before)) throw new Error(`${file} is not in the library ${edit.before} it was planned to move from`);
      return path.join(path.dirname(library), edit.after, path.basename(file));
    }
  }
  return undefined;
}

/**
 * The file or folder already in the folder `target` would go in that has
 * its name, or one a disk ignoring case and how accents are composed reads
 * as it, as macOS's and Windows's both do by default; undefined when the
 * name is free. Throws where the folder cannot be listed: nothing can be
 * said to be free there.
 */
export async function nameTakenBy(target: string): Promise<string | undefined> {
  const dir = path.dirname(target);
  const key = fileNameKey(path.basename(target));
  const entries = await fs.readdir(dir);
  const taken = entries.find((entry) => fileNameKey(entry) === key);
  return taken === undefined ? undefined : path.join(dir, taken);
}
