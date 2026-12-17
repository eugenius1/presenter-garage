import path from "node:path";
import { createI18n } from "@presenter-garage/core/i18n/core";
import type { PresentationFile } from "@presenter-garage/core/lib/edit";
import { fileNameKey } from "@presenter-garage/core/lib/edit-kinds/rename-presentation";
import type { LineChange } from "@presenter-garage/core/lib/fixes";
import type { StructureRequest } from "@presenter-garage/core/lib/structure";
import type { PlannedFile } from "./plans";
import { nameTakenBy, pathAfter } from "./path-change";
import { playlistUses, readPresentationPlaylists } from "./playlists";
import { isInside, UserError } from "./workspace";

/**
 * What a plan renaming presentations is refused for, beyond what the kind
 * itself refuses (`renamePresentation` in core's `edit-kinds/`): only in a
 * folder of `.pro` files, never beside another change to the same song, never
 * to a name its library holds or another rename of the plan gives, and never
 * a song a playlist plays, since ProPresenter finds a playlist's songs by
 * their path. Each refuses the whole plan before anybody is asked.
 */

const { t } = createI18n("en");
const structureRefusals = t.tools.presentations.structureRefusals;

/**
 * The file a rename starts from, where the requests for `real` rename it;
 * undefined where they do not. Refuses a rename in a ProPresenter 22
 * workspace, and one asked for with any other change to the same file.
 */
export function renaming(real: string, wanted: { lines: readonly LineChange[]; structure: readonly StructureRequest[] }, inDatabase: boolean): PresentationFile | undefined {
  if (!wanted.structure.some((request) => request.kind === "renamePresentation")) return undefined;
  if (inDatabase) throw new UserError(`${real}, its name: ${t.tools.presentations.refusals.renameInDatabase}. Nothing was planned.`);
  if (wanted.lines.length === 0 && wanted.structure.every((request) => request.kind === "renamePresentation") && wanted.structure.length > 1) {
    throw new UserError(`${real}, its name: a presentation is renamed once in a plan, to one name. Nothing was planned.`);
  }
  if (wanted.lines.length > 0 || wanted.structure.length > 1) throw new UserError(`${real}, its name: ${structureRefusals.renameAlone}. Nothing was planned.`);
  const extension = path.extname(real);
  return { name: path.basename(real, extension), extension };
}

/**
 * Refuses a plan that would rename a presentation to a name its folder
 * holds now (as a disk ignoring case and composition reads it), give two of
 * them one name, or rename one a playlist plays, naming the playlists. The
 * playlists of each workspace are read once, and only for a plan renaming.
 */
export async function checkRenames(roots: readonly string[], files: readonly PlannedFile[]): Promise<void> {
  const renamed = files.flatMap((file) => {
    const to = pathAfter(
      file.path,
      file.edits.map(({ edit }) => edit)
    );
    return to === undefined ? [] : [{ file: file.path, to }];
  });
  if (renamed.length === 0) return;

  const targets = new Map<string, string>();
  for (const { file, to } of renamed) {
    const key = fileNameKey(to);
    const other = targets.get(key);
    if (other !== undefined) throw new UserError(`${file}, its name: ${other} would be renamed to the same name. Nothing was planned.`);
    targets.set(key, file);
    let taken;
    try {
      taken = await nameTakenBy(to);
    } catch (e) {
      throw new UserError(`${file}, its name: its folder could not be listed (${(e as NodeJS.ErrnoException).code ?? (e as Error).message}), so whether the name is free cannot be told. Nothing was planned.`);
    }
    if (taken !== undefined) {
      throw new UserError(`${file}, its name: ${taken} is already in its library, however it is cased or composed. Nothing was planned.`);
    }
  }

  for (const root of roots) {
    const inRoot = renamed.filter(({ file }) => isInside(root, file));
    if (inRoot.length === 0) continue;
    let read;
    try {
      read = await readPresentationPlaylists(root);
    } catch (e) {
      throw new UserError(
        `${inRoot[0].file}, its name: the playlists could not be read (${(e as Error).message}), so whether one plays it cannot be told. Nothing was planned.`
      );
    }
    if (!read) continue;
    const relative = inRoot.map(({ file }) => path.relative(root, file));
    const uses = playlistUses(read.playlists, relative);
    for (const [i, { file }] of inRoot.entries()) {
      const playing = uses.get(relative[i]);
      if (!playing?.length) continue;
      const names = playing.map((use) => `“${use.playlist}”`).join(", ");
      throw new UserError(
        `${file}, its name: ${playing.length === 1 ? "a playlist plays" : "playlists play"} it (${names}), and ProPresenter finds a playlist's ` +
          "songs by their path, so renaming it would leave those entries naming nothing; it is not renamed while a playlist plays it. Nothing was planned."
      );
    }
  }
}
