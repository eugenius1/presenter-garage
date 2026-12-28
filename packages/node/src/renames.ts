import fs from "node:fs/promises";
import path from "node:path";
import { createI18n } from "@presenter-garage/core/i18n/core";
import type { Edit, PresentationFile } from "@presenter-garage/core/lib/edit";
import { fileNameKey } from "@presenter-garage/core/lib/edit-kinds/rename-presentation";
import type { LineChange } from "@presenter-garage/core/lib/fixes";
import type { StructureRequest } from "@presenter-garage/core/lib/structure";
import type { PlannedFile } from "./plans";
import { nameTakenBy, pathAfter } from "./path-change";
import { entryRule, usesOf } from "./entry-rule";
import { playlistUses, readPresentationPlaylists, type PlaylistUse } from "./playlists";
import { keptChange } from "./write";
import { errorDetail } from "./new-file";
import { isInside, showFileIn, UserError } from "./workspace";
import { databaseOf, documentAt, isInDatabase, type Database } from "./database";
import { corePathOf, type LibraryItemChange } from "./database-path";
import { checkLibraryForPlanning, librariesForPlanning } from "./database-library";
import { libraryPlace, showsAbove } from "./library-place";

/**
 * What a plan renaming presentations, or moving them to another library, is
 * refused for, beyond what the kinds themselves refuse (`renamePresentation`
 * and `movePresentation` in core's `edit-kinds/`): a rename or a move in a
 * ProPresenter 22 workspace only where it is not a Cloud one, never beside
 * another change to the same song, a move only
 * into a library already beside its own, never to a name the library it
 * would be in holds or another change of the plan gives, and never a song a
 * playlist plays but where the plan's playlist entries follow it, since
 * ProPresenter finds a playlist's songs by their path. Each refuses the
 * whole plan before anybody is asked.
 */

const { t } = createI18n("en");
const structureRefusals = t.tools.presentations.structureRefusals;

/**
 * The file a rename starts from, where the requests for `real` rename it;
 * undefined where they do not. Refuses a rename in a ProPresenter 22 Cloud
 * workspace, whose other computers' way of learning a new name has not been
 * seen, and one asked for with any other change to the same file.
 */
export function renaming(
  real: string,
  wanted: { lines: readonly LineChange[]; structure: readonly StructureRequest[] },
  database: { cloud: boolean; pathForm?: "NFC" | "NFD" } | undefined
): PresentationFile | undefined {
  if (!wanted.structure.some((request) => request.kind === "renamePresentation")) return undefined;
  if (database?.cloud) throw new UserError(`${real}, its name: ${t.tools.presentations.refusals.renameInCloud}. Nothing was planned.`);
  if (wanted.lines.length === 0 && wanted.structure.every((request) => request.kind === "renamePresentation") && wanted.structure.length > 1) {
    throw new UserError(`${real}, its name: a presentation is renamed once in a plan, to one name. Nothing was planned.`);
  }
  if (wanted.lines.length > 0 || wanted.structure.length > 1) throw new UserError(`${real}, its name: ${structureRefusals.renameAlone}. Nothing was planned.`);
  const extension = path.extname(real);
  return {
    name: path.basename(real, extension),
    extension,
    ...(database
      ? { database: true as const, ...(database.pathForm && { pathForm: database.pathForm }) }
      : process.platform === "darwin" && { fileNameForm: "NFD" as const }),
  };
}

/**
 * The Unicode form a ProPresenter 22 workspace keeps the paths of its
 * presentations in: the one its paths show, where they show one alone;
 * else, on a Mac, decomposed, as ProPresenter 22 on a Mac keeps them; else
 * none, so a name whose form matters is refused until a store of that
 * platform is seen.
 */
export async function pathFormOf(real: string, platform: NodeJS.Platform = process.platform): Promise<"NFC" | "NFD" | undefined> {
  const found = await documentAt(real);
  const shown = found && (await found.database.pathsForm());
  return shown ?? (platform === "darwin" ? "NFD" : undefined);
}

/**
 * The file a move starts from, its library included where it is straight
 * inside one, and the move as asked with the library named as its folder is
 * spelled, where the requests for `real` move it; undefined where they do
 * not. Refuses a move in a ProPresenter 22 Cloud workspace, one asked for
 * with any other change to the same file, and one into a library that is
 * not already beside its own inside the roots: a folder of `.pro` files',
 * or in a ProPresenter 22 workspace one its library list holds, which keeps
 * a library with no presentation in it too. A library is never made here.
 * One it is not straight inside a library of is left to the kind to refuse
 * (`noLibrary`).
 */
export async function moving(
  roots: readonly string[],
  real: string,
  wanted: { lines: readonly LineChange[]; structure: readonly StructureRequest[] },
  database: { cloud: boolean } | undefined
): Promise<{ file: PresentationFile; request: StructureRequest } | undefined> {
  const moves = wanted.structure.filter((request) => request.kind === "movePresentation");
  if (moves.length === 0) return undefined;
  const site = `${real}, its library`;
  if (database?.cloud) throw new UserError(`${site}: ${t.tools.presentations.refusals.moveInCloud}. Nothing was planned.`);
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
  const folders = await librariesBeside(real, libraries, site);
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

/**
 * The libraries a song at `real` could be moved into, by name as spelled:
 * in a ProPresenter 22 workspace those its library list holds
 * (`librariesForPlanning()`), its own among them; else the folders beside
 * its library's, never a link to one, which the writer would refuse to
 * write through, nor a hidden one.
 */
async function librariesBeside(real: string, libraries: string, site: string): Promise<string[]> {
  const database = await databaseOf(real);
  if (database) return librariesForPlanning(database);
  let entries;
  try {
    entries = await fs.readdir(libraries, { withFileTypes: true });
  } catch (e) {
    throw new UserError(`${site}: its libraries could not be listed (${(e as NodeJS.ErrnoException).code ?? (e as Error).message}). Nothing was planned.`);
  }
  return entries.filter((entry) => entry.isDirectory() && !entry.name.startsWith(".")).map((entry) => entry.name);
}

/** Where a path changes: a rename's new name, or a move's library, as a refusal names it. */
const changing = (edits: readonly Edit[]) => (edits.some((edit) => edit.kind === "movePresentation") ? { site: "its library", doing: "moving" } : { site: "its name", doing: "renaming" });

/**
 * Refuses a plan that would rename or move a presentation to a name the
 * folder it would be in holds now (as a disk ignoring case and composition
 * reads it), give two of them one path, or rename or move one a playlist
 * plays, naming the playlists (`playedNow()`), but for a playlist of
 * `followIn`, the playlists document whose entries the plan makes follow
 * the song (`planPlaylists()`). The playlists are read only for a plan
 * changing a path.
 */
export async function checkRenames(roots: readonly string[], files: readonly PlannedFile[], followIn?: string): Promise<void> {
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
      // In a ProPresenter 22 workspace, a path its store holds, of any kind, however cased or composed, as `core_path_key` reads it.
      taken = (await isInDatabase(to)) ? (await documentAt(to))?.document.path : await nameTakenBy(to);
    } catch (e) {
      throw new UserError(
        `${file}, ${site}: the folder it would be in could not be listed (${(e as NodeJS.ErrnoException).code ?? (e as Error).message}), so whether the name is free cannot be told. Nothing was planned.`
      );
    }
    if (taken !== undefined) {
      throw new UserError(`${file}, ${site}: ${taken} is already in the library it would be in, however it is cased or composed. Nothing was planned.`);
    }
  }

  // A workspace's library list, holding each song it renames once and taking its new path, as the write will make it.
  const byDatabase = new Map<string, { database: Database; items: LibraryItemChange[] }>();
  for (const { file, to } of renamed) {
    const database = await databaseOf(file);
    if (!database) continue;
    const held = byDatabase.get(database.root) ?? { database, items: [] };
    held.items.push({ from: corePathOf(database.root, file), to: corePathOf(database.root, to) });
    byDatabase.set(database.root, held);
  }
  for (const { database, items } of byDatabase.values()) await checkLibraryForPlanning(database, items);

  let playing;
  try {
    playing = await playedNow(
      roots,
      renamed.map(({ file }) => file),
      undefined,
      followIn,
      new Map(renamed.map(({ file, to }) => [file, to]))
    );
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
        `songs by their path, so ${doing} it would leave those entries naming nothing. ` +
        (followIn === undefined
          ? "Its path is not changed while a playlist plays it. Nothing was planned."
          : `Only the entries of ${followIn} follow a song renamed or moved, and these are in another playlists file. Nothing was planned.`)
    );
  }
}

/** A folder whose `Playlists/Library` could play a song, and the song's path as looked up there. */
export interface ShowToRead {
  folder: string;
  relative: string;
}

/**
 * The folders whose playlists could play `file`, each with the song's path
 * as looked up there: every folder from the one holding it up to the root,
 * whether or not it looks like a ProPresenter folder, by the song's path
 * from it, and the root's `ProPresenter` folder, by its path from the root
 * where the song is not inside it. Which of them is the song's ProPresenter
 * folder is never asked: a playlist matches an entry by any tail of its
 * path (`playlistUses()`), so the path from a nearer folder matches every
 * entry a longer one does, and a folder with no `Playlists/Library` is
 * skipped (`showFileIn()`), so reading every one only reads more. Throws
 * where a ProPresenter folder above it (`showsAbove()`) is outside the
 * root, as when the root is the library folder itself, or the `Libraries`
 * folder, or where any folder above the root holds a `Playlists/Library`
 * or cannot be looked into for one: a folder outside the root is never
 * read, since only what is inside the roots is, so whether a playlist
 * plays the song cannot be told, and the rename is refused rather than
 * taken as unplayed. Every playlists file below the root is read, and any
 * one above it refuses. `seen` holds `libraryPlace()`'s answers and, under
 * keys of their own (`playlistsAbove()`), whether each folder above the
 * root holds playlists, so the lock and the check made under it give one
 * answer. A song of a ProPresenter 22 workspace, which has one root and
 * whose songs are never renamed, is read from that root
 * (`databaseShowsToRead()`).
 */
export async function showsToRead(root: string, file: string, seen = new Map<string, Promise<boolean>>()): Promise<ShowToRead[]> {
  if (await databaseOf(path.resolve(file))) return databaseShowsToRead(root, file, seen);
  if ((await showsAbove(file, seen)).some((folder) => !isInside(root, folder))) throw unread(root, file);
  await playlistsAbove(root, file, seen);
  const folders: string[] = [];
  for (let folder = path.dirname(file); isInside(root, folder); folder = path.dirname(folder)) {
    folders.push(folder);
    if (path.relative(root, folder) === "" || path.dirname(folder) === folder) break;
  }
  const own = path.join(root, "ProPresenter");
  if (!folders.includes(own)) folders.push(own);
  return folders.map((folder) => ({ folder, relative: path.relative(isInside(folder, file) ? folder : root, file) }));
}

/** Why a song's playlists cannot be read from `root`: the ProPresenter folder holding them is above it. */
function unread(root: string, file: string): UserError {
  return new UserError(
    `${path.relative(root, file)} is in a ProPresenter folder, holding its playlists, that is not the folder given ` +
      "(or a folder inside it), so its playlists cannot be read; give the ProPresenter folder itself"
  );
}

/**
 * Throws where a folder above `root`, up to the top of its disk or share,
 * holds a `Playlists/Library`, or cannot be looked into for one. Each
 * folder's answer is kept in `seen` under a key of its own, apart from
 * `isShowFolder()`'s.
 */
async function playlistsAbove(root: string, file: string, seen: Map<string, Promise<boolean>>): Promise<void> {
  for (let dir = path.dirname(root), below = root; dir !== below; below = dir, dir = path.dirname(dir)) {
    const key = `${dir}\0playlists`;
    let held = seen.get(key);
    if (!held) seen.set(key, (held = showFileIn(dir, "Playlists", "Library").then((found) => found !== undefined)));
    let found: boolean;
    try {
      found = await held;
    } catch (e) {
      throw new UserError(
        `${path.relative(root, file)}: whether ${dir}, above the folder given, holds playlists that play it could not be looked at ` +
          `(${errorDetail(e)}), so its playlists cannot be read; give the ProPresenter folder itself`
      );
    }
    if (found) throw unread(root, file);
  }
}

/** `showsToRead()` for a song of a ProPresenter 22 workspace: its root's playlists, and the root's too for a song in no library. */
async function databaseShowsToRead(root: string, file: string, seen: Map<string, Promise<boolean>>): Promise<ShowToRead[]> {
  const place = await libraryPlace(file, seen);
  if (place && !isInside(root, place.show)) throw unread(root, file);
  const loose = place?.library === undefined ? [root, path.join(root, "ProPresenter")].map((folder) => ({ folder, relative: path.relative(root, file) })) : [];
  const all = [...loose, ...(place ? [{ folder: place.show, relative: path.relative(place.show, file) }] : [])];
  return all.filter((show, i) => all.findIndex((other) => other.folder === show.folder) === i);
}

/**
 * The playlist documents `playlistUsesByShow()` reads for each of `files`,
 * by its path: the `Playlists/Library` of each folder `showsToRead()`
 * gives it, every folder from the song up to the root and the root's
 * `ProPresenter` folder. A file one of whose ProPresenter folders is
 * outside the root has none: whether a playlist plays it cannot be told,
 * and its rename is refused for that (`playedNow()`). Locked by a run that
 * renames or moves them (`applyPlan()`), whether or not each is there, so
 * a playlist that appears after the lock is still under it. `seen` holds
 * which folders above the root were taken for ProPresenter's
 * (`showsAbove()`): the run passes the same map to `playedNow()`, so a song
 * refused here is refused there too even if such a folder appears or goes
 * in between.
 */
export async function playlistLibraries(roots: readonly string[], files: readonly string[], seen = new Map<string, Promise<boolean>>()): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  for (const file of files) {
    const shows: string[] = [];
    // Every root it is in, as `playedNow()` reads each.
    for (const root of roots.filter((root) => isInside(root, file))) {
      try {
        shows.push(...(await showsToRead(root, file, seen)).map(({ folder }) => folder));
      } catch {
        continue;
      }
    }
    out.set(file, [...new Set(shows.map((folder) => path.join(folder, "Playlists", "Library")))]);
  }
  return out;
}

/**
 * Which playlists play each of `files`, by its path, read from the
 * `Playlists/Library` of every folder that could play it
 * (`showsToRead()`), its path taken from each, each song looked up alone,
 * so an entry any of them could be counts for every one: in a folder of
 * `.pro` files, every entry the rule follows or refuses for it
 * (`entryRule()`), with its destination in `to` where it is renamed or
 * moved; in a ProPresenter 22 workspace, every entry a tail of whose path
 * is the song's (`playlistUses()`). Throws where a ProPresenter folder
 * above it is outside the root, or playlists cannot be looked at or read.
 * The document at `except`, whose entries follow the songs, is not read
 * here. With `names` false, no song is read to name the arrangements its
 * entries hold by uuid alone (`nameArrangements()`): for a check that asks
 * only which playlists play a song.
 */
export async function playlistUsesByShow(
  root: string,
  files: readonly string[],
  seen = new Map<string, Promise<boolean>>(),
  except?: string,
  to: ReadonlyMap<string, string> = new Map(),
  names = true
): Promise<Map<string, PlaylistUse[]>> {
  const shows = new Map<string, { file: string; relative: string }[]>();
  const add = (show: string, file: string, relative: string) => {
    let songs = shows.get(show);
    if (!songs) shows.set(show, (songs = []));
    songs.push({ file, relative });
  };
  for (const file of files) for (const { folder, relative } of await showsToRead(root, file, seen)) add(folder, file, relative);
  const uses = new Map<string, PlaylistUse[]>();
  for (const [show, songs] of shows) {
    const at = await showFileIn(show, "Playlists", "Library");
    if (at === undefined || (except !== undefined && (await samePath(at, except)))) continue;
    // Given its file, the reader reads it or throws.
    const read = (await readPresentationPlaylists(root, at, { names }))!;
    const rule = (await documentAt(read.path)) ? undefined : entryRule(read, root);
    for (const { file, relative } of songs) {
      // Each song looked up on its own: an entry that could name two songs counts for both, never taken by the one with the
      // longer path, nor by neither where two differ only in case.
      const playing = rule
        ? usesOf(await rule({ file, relative, ...(to.has(file) && { to: to.get(file)! }) }))
        : playlistUses(read.playlists, [relative]).get(relative);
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

/** Whether two paths name one file: compared real where both resolve, else as given, resolved. */
export async function samePath(a: string, b: string): Promise<boolean> {
  const real = (p: string) => fs.realpath(p).catch(() => path.resolve(p));
  return (await real(a)) === (await real(b));
}

/** Playlist names as said: each quoted, joined with commas. */
export const quoted = (names: readonly string[]) => names.map((name) => `“${name}”`).join(", ");

/**
 * The playlists that play each of `files` as their workspaces read now, by
 * name, each once, for those any plays; each song's against the playlists
 * of every folder from it up to its root (`playlistUsesByShow()`).
 * Asked when a rename is planned and again just before it is written
 * (`applyPlan()`), since ProPresenter 7 saves its playlists when it quits.
 * Throws where a workspace's playlists cannot be read. `seen` as
 * `playlistLibraries()` takes it; `except` and `to` as
 * `playlistUsesByShow()` does.
 */
export async function playedNow(
  roots: readonly string[],
  files: readonly string[],
  seen = new Map<string, Promise<boolean>>(),
  except?: string,
  to: ReadonlyMap<string, string> = new Map()
): Promise<Map<string, string[]>> {
  const played = new Map<string, string[]>();
  for (const root of roots) {
    const inRoot = files.filter((file) => isInside(root, file));
    if (inRoot.length === 0) continue;
    // Which playlists play it, by name, and no arrangement: read just before a rename is written, under the playlists' lock.
    const uses = await playlistUsesByShow(root, inRoot, seen, except, to, false);
    for (const file of inRoot) {
      const playing = uses.get(file);
      if (playing?.length) played.set(file, [...new Set(playing.map((use) => use.playlist))]);
    }
  }
  return played;
}
