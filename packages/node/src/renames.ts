import path from "node:path";
import { createI18n } from "@presenter-garage/core/i18n/core";
import type { Edit, PresentationFile } from "@presenter-garage/core/lib/edit";
import { fileNameKey } from "@presenter-garage/core/lib/edit-kinds/rename-presentation";
import type { LineChange } from "@presenter-garage/core/lib/fixes";
import type { StructureRequest } from "@presenter-garage/core/lib/structure";
import type { PlannedFile } from "./plans";
import { nameTakenBy, pathAfter } from "./path-change";
import { playlistUses, readPresentationPlaylists, type PlaylistUse } from "./playlists";
import { keptChange } from "./write";
import { isInside, showFileIn, UserError } from "./workspace";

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
 * them one name, or rename one a playlist plays, naming the playlists
 * (`playedNow()`). The playlists are read only for a plan renaming.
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

  // A copy kept by a marking is never changed in the same plan: renamed, the set would be left with no unmarked copy, and
  // edited, its duplicates would be marked as copies of what it no longer says.
  const kept = new Set(files.flatMap((file) => file.edits.flatMap(({ edit }) => (edit.kind === "renamePresentation" && edit.keep ? [edit.keep.path] : []))));
  for (const file of files) {
    if (kept.has(file.path) && file.edits.length > 0) {
      throw new UserError(`${file.path}: it is the copy kept of a duplicate set this plan marks, so it is not changed in the same plan. Nothing was planned.`);
    }
  }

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

  let playing;
  try {
    playing = await playedNow(roots, renamed.map(({ file }) => file));
  } catch (e) {
    throw new UserError(
      `${renamed[0].file}, its name: the playlists could not be read (${(e as Error).message}), so whether one plays it cannot be told. Nothing was planned.`
    );
  }
  for (const { file } of renamed) {
    const names = playing.get(file);
    if (!names) continue;
    throw new UserError(
      `${file}, its name: ${names.length === 1 ? "a playlist plays" : "playlists play"} it (${quoted(names)}), and ProPresenter finds a playlist's ` +
        "songs by their path, so renaming it would leave those entries naming nothing; it is not renamed while a playlist plays it. Nothing was planned."
    );
  }
}

/**
 * The ProPresenter folder whose playlists could play `file`, the show of
 * the nearest library above it (`…/Libraries/<library>/`), or undefined for
 * a song in no library, a loose folder of `.pro` files. Throws where that
 * show is not where playlists are read from, the root or its `ProPresenter`
 * folder, as when the root is the library folder itself: that show is never
 * read, since only the roots are, so whether a playlist plays the song
 * cannot be told, and the rename is refused rather than taken as unplayed.
 */
export function showReadable(root: string, file: string): string | undefined {
  // The nearest library above it, a folder of any subfolder, so a song filed deeper is not taken as loose.
  let library = path.dirname(file);
  while (path.basename(path.dirname(library)).toLowerCase() !== "libraries") {
    if (path.dirname(library) === library) return undefined;
    library = path.dirname(library);
  }
  const show = path.dirname(path.dirname(library));
  if (show === root || show === path.join(root, "ProPresenter")) return show;
  throw new UserError(
    `${path.relative(root, file) || path.basename(file)} is in a library whose ProPresenter folder, holding its playlists, is not the folder given ` +
      "(or its ProPresenter folder inside), so its playlists cannot be read; give the ProPresenter folder itself"
  );
}

/**
 * Which playlists play each of `files`, by its path, read from its own
 * show's `Playlists/Library` (`showReadable()`), never another's, its path
 * taken from that show as its entries name it; a song in no library from
 * every ProPresenter folder of the root, its path from the root. Throws
 * where a song's show is not one read, or its playlists cannot be looked at
 * or read.
 */
export async function playlistUsesByShow(root: string, files: readonly string[]): Promise<Map<string, PlaylistUse[]>> {
  const shows = new Map<string, { file: string; relative: string }[]>();
  const add = (show: string, file: string, relative: string) => {
    let songs = shows.get(show);
    if (!songs) shows.set(show, (songs = []));
    songs.push({ file, relative });
  };
  for (const file of files) {
    const show = showReadable(root, file);
    if (show !== undefined) add(show, file, path.relative(show, file));
    else for (const folder of [root, path.join(root, "ProPresenter")]) add(folder, file, path.relative(root, file));
  }
  const uses = new Map<string, PlaylistUse[]>();
  for (const [show, songs] of shows) {
    const at = await showFileIn(show, "Playlists", "Library");
    if (at === undefined) continue;
    const found = playlistUses((await readPresentationPlaylists(root, at))?.playlists ?? [], songs.map((song) => song.relative));
    for (const { file, relative } of songs) {
      const playing = found.get(relative);
      if (!playing?.length) continue;
      const all = uses.get(file);
      if (all) all.push(...playing);
      else uses.set(file, [...playing]);
    }
  }
  return uses;
}

/**
 * Why a rename that marks a duplicate may not be written now, or undefined
 * if it may: the copy kept, as its set was shown (`keep`), is no longer as
 * it was (`keptChange()`). Asked just before the backups, and again by the
 * writer just before the old file goes.
 */
export async function keptStill(edits: readonly Edit[]): Promise<string | undefined> {
  for (const edit of edits) {
    if (edit.kind !== "renamePresentation" || !edit.keep) continue;
    const changed = await keptChange(edit.keep);
    if (changed !== undefined) return changed;
  }
  return undefined;
}

/** Playlist names as said: each quoted, joined with commas. */
export const quoted = (names: readonly string[]) => names.map((name) => `“${name}”`).join(", ");

/**
 * The playlists that play each of `files` as their workspaces read now, by
 * name, each once, for those any plays; each song's against its own
 * show's (`playlistUsesByShow()`), even where the root holds playlists of
 * its own as well.
 * Asked when a rename is planned and again just before it is written
 * (`applyPlan()`), since ProPresenter 7 saves its playlists when it quits.
 * Throws where a workspace's playlists cannot be read.
 */
export async function playedNow(roots: readonly string[], files: readonly string[]): Promise<Map<string, string[]>> {
  const played = new Map<string, string[]>();
  for (const root of roots) {
    const inRoot = files.filter((file) => isInside(root, file));
    if (inRoot.length === 0) continue;
    const uses = await playlistUsesByShow(root, inRoot);
    for (const file of inRoot) {
      const playing = uses.get(file);
      if (playing?.length) played.set(file, [...new Set(playing.map((use) => use.playlist))]);
    }
  }
  return played;
}
