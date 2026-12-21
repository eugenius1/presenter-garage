import fs from "node:fs/promises";
import path from "node:path";
import { databaseOf } from "./database";
import { isInside } from "./paths";

/**
 * Which library a song is in, and which ProPresenter folder holds it, told
 * from the workspace on disk rather than from folder names (#178): what the
 * team's rules (`libraryOf()` in rules.ts), a move (`moving()`) and the
 * playlists a rename is checked against (`showReadable()`, which asks
 * `showsAbove()` too) all ask.
 */

/** Where a file is in a workspace: its ProPresenter folder, and the library folder holding it at any depth, none for a file straight inside `Libraries`. */
export interface LibraryPlace {
  show: string;
  library?: string;
}

/** Folders ProPresenter keeps beside `Libraries`, which no folder a person files songs in is likely to hold together with one. */
const SHOW_FOLDERS = ["Playlists", "Configuration", "Themes"];

/**
 * The ProPresenter folder `file` is in and its library: the folder directly
 * under that ProPresenter folder's `Libraries` holding it, however deep, and
 * whatever either is named. Told from the workspace, never from the folder
 * read, so a file gets one answer whichever folder holds it: a ProPresenter
 * 22 workspace's own root, or else the nearest folder above the file that
 * holds the `Libraries` it is under beside one of ProPresenter's own folders
 * (`SHOW_FOLDERS`). Folder names alone cannot tell `X/Libraries/Libraries`,
 * a library named Libraries, from a workspace's `Libraries` folder, nor
 * `Songs/Libraries` from a ProPresenter folder named Songs. Where no folder
 * above it is one, as in a copy of `Libraries` alone, the nearest
 * `Libraries` above it is taken for the workspace's, since nothing else says
 * which; undefined where there is none. Asks the disk above the folder
 * read, but only whether a few folders of fixed names are there; `seen`
 * keeps those answers across the files of one read.
 */
export async function libraryPlace(file: string, seen = new Map<string, Promise<boolean>>()): Promise<LibraryPlace | undefined> {
  const real = path.resolve(file);
  const database = await databaseOf(real);
  if (database) {
    const libraries = path.join(database.root, "Libraries");
    if (!isInside(libraries, real)) return undefined;
    const [first, ...rest] = path.relative(libraries, real).split(path.sep);
    return { show: database.root, ...(rest.length > 0 && { library: path.join(libraries, first) }) };
  }
  const found = librariesAbove(real);
  for (const place of found) if (await isShowFolder(place.show, seen)) return place;
  return found[0];
}

/**
 * Every ProPresenter folder above `file` that holds a `Libraries` it is
 * under, nearest first: each of `librariesAbove()`'s shows that holds one of
 * ProPresenter's own folders (`SHOW_FOLDERS`). A playlist in any of them can
 * play the song, not only in the one `libraryPlace()` picks: a folder a
 * person made inside a library, named Themes, is taken for the nearest, and
 * must never hide the real one above it. None for a file of a ProPresenter
 * 22 workspace, whose root is the only one. `seen` as `libraryPlace()`
 * takes it.
 */
export async function showsAbove(file: string, seen = new Map<string, Promise<boolean>>()): Promise<string[]> {
  const real = path.resolve(file);
  if (await databaseOf(real)) return [];
  const shows: string[] = [];
  for (const { show } of librariesAbove(real)) if (await isShowFolder(show, seen)) shows.push(show);
  return shows;
}

/**
 * Every folder above an absolute path that is a `Libraries`, nearest first,
 * as the place it would give: the folder holding it, and the folder under it
 * on the way to the file. The root is looked at too, as a share named
 * Libraries (`\\server\Libraries`) is one; the folder holding a root is
 * itself. `p` is the path flavour, for a test of another system's paths.
 */
export function librariesAbove(file: string, p: path.PlatformPath = path): LibraryPlace[] {
  const found: LibraryPlace[] = [];
  let below: string | undefined;
  for (let dir = p.dirname(file); ; below = dir, dir = p.dirname(dir)) {
    if (p.basename(dir).toLowerCase() === "libraries") found.push({ show: p.dirname(dir), ...(below !== undefined && { library: below }) });
    if (p.dirname(dir) === dir) return found;
  }
}

/** Whether a folder holds one of ProPresenter's own folders. */
function isShowFolder(dir: string, seen: Map<string, Promise<boolean>>): Promise<boolean> {
  let found = seen.get(dir);
  if (!found) {
    found = Promise.all(SHOW_FOLDERS.map((name) => fs.stat(path.join(dir, name)).then((s) => s.isDirectory(), () => false))).then((held) => held.some(Boolean));
    seen.set(dir, found);
  }
  return found;
}
