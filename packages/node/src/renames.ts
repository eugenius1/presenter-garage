import fs from "node:fs/promises";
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
import { libraryPlace, showsAbove } from "./library-place";

/**
 * What a plan renaming presentations, or moving them to another library, is
 * refused for, beyond what the kinds themselves refuse (`renamePresentation`
 * and `movePresentation` in core's `edit-kinds/`): only in a folder of `.pro`
 * files, never beside another change to the same song, a move only into a
 * library already beside its own, never to a name the library it would be in
 * holds or another change of the plan gives, and never a song a playlist
 * plays, since ProPresenter finds a playlist's songs by their path. Each
 * refuses the whole plan before anybody is asked.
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
 * The file a move starts from, its library included where it is straight
 * inside one, and the move as asked with the library named as its folder is
 * spelled, where the requests for `real` move it; undefined where they do
 * not. Refuses a move in a ProPresenter 22 workspace, one asked for with any
 * other change to the same file, and one into a library that is not already
 * a folder beside its own inside the roots: a library is never made here.
 * One it is not straight inside a library folder of is left to the kind to
 * refuse (`noLibrary`).
 */
export async function moving(
  roots: readonly string[],
  real: string,
  wanted: { lines: readonly LineChange[]; structure: readonly StructureRequest[] },
  inDatabase: boolean
): Promise<{ file: PresentationFile; request: StructureRequest } | undefined> {
  const moves = wanted.structure.filter((request) => request.kind === "movePresentation");
  if (moves.length === 0) return undefined;
  const site = `${real}, its library`;
  if (inDatabase) throw new UserError(`${site}: ${t.tools.presentations.refusals.moveInDatabase}. Nothing was planned.`);
  if (wanted.lines.length === 0 && moves.length === wanted.structure.length && moves.length > 1) {
    throw new UserError(`${site}: a presentation is moved once in a plan, to one library. Nothing was planned.`);
  }
  if (wanted.lines.length > 0 || wanted.structure.length > 1) throw new UserError(`${site}: ${structureRefusals.moveAlone}. Nothing was planned.`);
  const [request] = moves;
  const extension = path.extname(real);
  const file: PresentationFile = { name: path.basename(real, extension), extension };
  const own = path.dirname(real);
  // The library as `check_presentations` tells it (`libraryOf()` in rules.ts), so the move says the one its rules use.
  if ((await libraryPlace(real))?.library !== own) return { file, request };
  const libraries = path.dirname(own);

  let entries;
  try {
    entries = await fs.readdir(libraries, { withFileTypes: true });
  } catch (e) {
    throw new UserError(`${site}: its libraries could not be listed (${(e as NodeJS.ErrnoException).code ?? (e as Error).message}). Nothing was planned.`);
  }
  // Folders only, never a link to one, which the writer would refuse to write through.
  const folders = entries.filter((entry) => entry.isDirectory() && !entry.name.startsWith(".")).map((entry) => entry.name);
  const named = folders.filter((name) => fileNameKey(name) === fileNameKey(request.library));
  // As spelled, or the one folder a disk ignoring case and composition reads it as.
  const library = named.includes(request.library) ? request.library : named.length === 1 ? named[0] : undefined;
  if (library === undefined && named.length > 1) {
    throw new UserError(`${site}: more than one library reads as “${request.library}” (${quoted(named)}); give one as it is spelled. Nothing was planned.`);
  }
  if (library === undefined) {
    const others = folders.filter((name) => name !== path.basename(own)).sort((a, b) => a.localeCompare(b));
    throw new UserError(
      `${site}: no library beside its own is named “${request.library}” (${others.length > 0 ? `there are ${quoted(others)}` : "there is no other"}), ` +
        "and a library is never made here: make it in ProPresenter first. Nothing was planned."
    );
  }
  if (!roots.some((root) => isInside(root, path.join(libraries, library)))) {
    throw new UserError(`${site}: the library “${library}” is outside the folder given; give the ProPresenter folder itself. Nothing was planned.`);
  }
  return { file: { ...file, library: path.basename(own) }, request: { ...request, library } };
}

/** Where a path changes: a rename's new name, or a move's library, as a refusal names it. */
const changing = (edits: readonly Edit[]) => (edits.some((edit) => edit.kind === "movePresentation") ? { site: "its library", doing: "moving" } : { site: "its name", doing: "renaming" });

/**
 * Refuses a plan that would rename or move a presentation to a name the
 * folder it would be in holds now (as a disk ignoring case and composition
 * reads it), give two of them one path, or rename or move one a playlist
 * plays, naming the playlists (`playedNow()`). The playlists are read only
 * for a plan changing a path.
 */
export async function checkRenames(roots: readonly string[], files: readonly PlannedFile[]): Promise<void> {
  const renamed = files.flatMap((file) => {
    const edits = file.edits.map(({ edit }) => edit);
    const to = pathAfter(file.path, edits);
    return to === undefined ? [] : [{ file: file.path, to, ...changing(edits) }];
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
  for (const { file, to, site } of renamed) {
    const key = fileNameKey(to);
    const other = targets.get(key);
    if (other !== undefined) throw new UserError(`${file}, ${site}: ${other} would be given the same name in the same library. Nothing was planned.`);
    targets.set(key, file);
    let taken;
    try {
      taken = await nameTakenBy(to);
    } catch (e) {
      throw new UserError(
        `${file}, ${site}: the folder it would be in could not be listed (${(e as NodeJS.ErrnoException).code ?? (e as Error).message}), so whether the name is free cannot be told. Nothing was planned.`
      );
    }
    if (taken !== undefined) {
      throw new UserError(`${file}, ${site}: ${taken} is already in the library it would be in, however it is cased or composed. Nothing was planned.`);
    }
  }

  let playing;
  try {
    playing = await playedNow(roots, renamed.map(({ file }) => file));
  } catch (e) {
    throw new UserError(
      `${renamed[0].file}, ${renamed[0].site}: the playlists could not be read (${(e as Error).message}), so whether one plays it cannot be told. Nothing was planned.`
    );
  }
  for (const { file, site, doing } of renamed) {
    const names = playing.get(file);
    if (!names) continue;
    throw new UserError(
      `${file}, ${site}: ${names.length === 1 ? "a playlist plays" : "playlists play"} it (${quoted(names)}), and ProPresenter finds a playlist's ` +
        `songs by their path, so ${doing} it would leave those entries naming nothing; its path is not changed while a playlist plays it. Nothing was planned.`
    );
  }
}

/**
 * The ProPresenter folder whose playlists could play `file`, the one
 * holding the `Libraries` it is under, as `libraryPlace()` tells it from the
 * workspace; or undefined for a song in no library, whether under no
 * `Libraries` (a loose folder of `.pro` files) or straight inside one whose
 * folder is the root or its `ProPresenter` folder: its playlists are then
 * read from every ProPresenter folder of its root, as for any song whose
 * show cannot be told. Throws where the folder holding its `Libraries` is
 * not where playlists are read from, the root or its `ProPresenter` folder,
 * as when the root is the library folder itself, or the `Libraries` folder;
 * and where any other ProPresenter folder above it (`showsAbove()`) is not,
 * as when a folder a person made inside the library given looks like one:
 * that show is never read, since only the roots are, so whether a playlist
 * plays the song cannot be told, and the rename is refused rather than
 * taken as unplayed. `seen` as `libraryPlace()` takes it.
 */
export async function showReadable(root: string, file: string, seen = new Map<string, Promise<boolean>>()): Promise<string | undefined> {
  const place = await libraryPlace(file, seen);
  if (place === undefined) return undefined;
  const { show, library } = place;
  const read = (folder: string) => folder === root || folder === path.join(root, "ProPresenter");
  const named = path.relative(root, file) || path.basename(file);
  if (!read(show)) {
    throw new UserError(
      `${named} is ${library === undefined ? "under a Libraries folder" : "in a library"} whose ProPresenter folder, holding its playlists, is not the folder given ` +
        "(or its ProPresenter folder inside), so its playlists cannot be read; give the ProPresenter folder itself"
    );
  }
  const unread = (await showsAbove(file, seen)).find((folder) => !read(folder));
  if (unread !== undefined) {
    throw new UserError(
      `${named} is under ${isInside(root, unread) ? path.relative(root, unread) : unread}, a ProPresenter folder whose playlists could play it and are not read from ` +
        "the folder given (or its ProPresenter folder inside); give the ProPresenter folder itself"
    );
  }
  return library === undefined ? undefined : show;
}

/**
 * The playlist documents `playlistUsesByShow()` reads for each of `files`,
 * by its path: its own show's `Playlists/Library`, or for a song in no
 * library, each ProPresenter folder of its root's. A file whose show is not
 * one read has none: whether a playlist plays it cannot be told, and its
 * rename is refused for that (`playedNow()`). Locked by a run that renames
 * or moves them (`applyPlan()`), whether or not each is there. `seen` holds
 * which folders were taken for ProPresenter's (`libraryPlace()`): the run
 * passes the same map to `playedNow()`, so the playlists it checks are the
 * ones locked here even if a folder appears or goes in between.
 */
export async function playlistLibraries(roots: readonly string[], files: readonly string[], seen = new Map<string, Promise<boolean>>()): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  for (const file of files) {
    const shows: string[] = [];
    // Every root it is in, as `playedNow()` reads each.
    for (const root of roots.filter((root) => isInside(root, file))) {
      let show: string | undefined;
      try {
        show = await showReadable(root, file, seen);
      } catch {
        continue;
      }
      shows.push(...(show !== undefined ? [show] : [root, path.join(root, "ProPresenter")]));
    }
    out.set(file, [...new Set(shows.map((folder) => path.join(folder, "Playlists", "Library")))]);
  }
  return out;
}

/**
 * Which playlists play each of `files`, by its path, read from its own
 * show's `Playlists/Library` (`showReadable()`), never another's, its path
 * taken from that show as its entries name it; a song in no library from
 * every ProPresenter folder of the root, its path from the root. Throws
 * where a song's show is not one read, or its playlists cannot be looked at
 * or read.
 */
export async function playlistUsesByShow(root: string, files: readonly string[], seen = new Map<string, Promise<boolean>>()): Promise<Map<string, PlaylistUse[]>> {
  const shows = new Map<string, { file: string; relative: string }[]>();
  const add = (show: string, file: string, relative: string) => {
    let songs = shows.get(show);
    if (!songs) shows.set(show, (songs = []));
    songs.push({ file, relative });
  };
  for (const file of files) {
    const show = await showReadable(root, file, seen);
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
 * Throws where a workspace's playlists cannot be read. `seen` as
 * `playlistLibraries()` takes it.
 */
export async function playedNow(roots: readonly string[], files: readonly string[], seen = new Map<string, Promise<boolean>>()): Promise<Map<string, string[]>> {
  const played = new Map<string, string[]>();
  for (const root of roots) {
    const inRoot = files.filter((file) => isInside(root, file));
    if (inRoot.length === 0) continue;
    const uses = await playlistUsesByShow(root, inRoot, seen);
    for (const file of inRoot) {
      const playing = uses.get(file);
      if (playing?.length) played.set(file, [...new Set(playing.map((use) => use.playlist))]);
    }
  }
  return played;
}
