import { constants as fsConstants } from "node:fs";
import fs, { type FileHandle } from "node:fs/promises";
import path from "node:path";
import { isPresentationFile } from "@presenter-garage/core/lib/folder";
import { isInside, UserError, type FoundFile, type FoundTheme } from "./paths";
import { documentAt, databaseAt, databaseOf, workspacesIn } from "./database";

export { isInside, UserError, type FoundFile, type FoundTheme };

/**
 * The folders the server may read, and nothing outside them.
 *
 * Paths arrive from a model, which will happily ask for `../../.ssh/id_rsa` if
 * a prompt talks it into it. So every path is resolved to its real location --
 * symlinks followed -- before it is compared with the roots, and the roots
 * themselves are resolved once at start-up for the same reason.
 *
 * Read-only by construction: nothing in this module opens a file for writing.
 * Writing is `write.ts`, which keeps the guards AGENTS.md lists and leans on
 * the checks here to know a path is still the one it was given.
 *
 * A root can also be a ProPresenter 22 workspace, which keeps its documents
 * in a database instead of files. `database.ts` gives each document the path
 * its file used to have, and every function here asks it before asking the
 * disk, so a caller never has to know which kind of workspace it is reading.
 */

/** Larger than any real workspace file by a wide margin, small enough to refuse a disk image. */
export const MAX_FILE_BYTES = 64 * 1024 * 1024;

/** Enough for a big church's workspace several times over; a stop for a root pointed at `/`. */
export const MAX_WALK_FILES = 20_000;

/** The same stop for a root with few presentations under a huge tree, which never reaches the file count. */
export const MAX_WALK_DIRS = 50_000;

/** Resolve the configured roots, refusing any that is not a readable folder. */
export async function openRoots(dirs: readonly string[]): Promise<string[]> {
  if (dirs.length === 0) throw new UserError("No workspace configured.");
  const roots: string[] = [];
  for (const dir of dirs) {
    let real: string;
    try {
      real = await fs.realpath(dir);
    } catch {
      throw new UserError(`Workspace not found: ${dir}`);
    }
    if (!(await fs.stat(real)).isDirectory()) {
      throw new UserError(`Not a folder: ${dir}`);
    }
    roots.push(real);
    // Recognised now, so a path handed out later is known to be a document's.
    if (await databaseAt(real)) continue;
    // The folder of workspaces is not one, and would read as an empty workspace
    // with nothing to say the folder inside it was meant.
    const inside = await workspacesIn(real);
    if (inside.length > 0) {
      throw new UserError(
        `${dir} holds ProPresenter's workspaces and is not one itself. Give the workspace to read: ${inside.join(", ")}`
      );
    }
  }
  return roots;
}

/**
 * Turn a path from a tool call into a real path inside one of the roots.
 *
 * A relative path is tried against each root in order, so a model can pass
 * back exactly what a listing showed it. Containment is checked after
 * `realpath`, never before: checking the string first is what lets a symlink
 * inside the workspace point somewhere it should not.
 */
export async function resolveInRoots(roots: readonly string[], p: string): Promise<string> {
  const candidates = path.isAbsolute(p) ? [p] : roots.map((root) => path.join(root, p));
  let outside = false;
  for (const candidate of candidates) {
    const found = await resolveCandidate(roots, candidate);
    if (found === OUTSIDE) {
      // Another root may still hold the same relative path legitimately.
      outside = true;
      continue;
    }
    if (found !== undefined) return found;
  }
  if (!outside && !path.isAbsolute(p)) {
    const inLibraries = await resolveInLibraries(roots, p);
    if (inLibraries) return inLibraries;
  }
  throw new UserError(
    outside ? `Outside the configured workspaces: ${p}` : `Not found in the configured workspaces: ${p}`
  );
}

const OUTSIDE = Symbol("outside");

/** One candidate path, as its real path inside a root; `OUTSIDE` for one that leads out of every root. */
async function resolveCandidate(roots: readonly string[], candidate: string): Promise<string | typeof OUTSIDE | undefined> {
  const inDatabase = await resolveInDatabase(roots, path.resolve(candidate));
  if (inDatabase) return inDatabase;
  let real: string;
  try {
    real = await fs.realpath(candidate);
  } catch {
    return undefined;
  }
  return roots.some((root) => isInside(root, real)) ? real : OUTSIDE;
}

/**
 * A relative path that names nothing, found under `Libraries` instead: as a
 * person says `Prédication/Song.pro` for `Libraries/Prédication/Song.pro`,
 * or `Song.pro` for the one library holding it. Several holding it are
 * named, for the caller to choose; a path leading out is never taken.
 */
async function resolveInLibraries(roots: readonly string[], p: string): Promise<string | undefined> {
  if (p.split(/[\\/]/)[0] === "Libraries") return undefined;
  const found = new Set<string>();
  for (const root of roots) {
    const libraries = path.join(root, "Libraries");
    for (const dir of [libraries, ...(await libraryFolders(libraries))]) {
      const real = await resolveCandidate(roots, path.join(dir, p));
      if (typeof real === "string") found.add(real);
    }
  }
  if (found.size <= 1) return [...found][0];
  throw new UserError(
    `${p} is in more than one library: ${[...found].sort((a, b) => a.localeCompare(b)).join(", ")}. Give the one meant, with its library.`
  );
}

/** A library of a workspace: its folder, and how many presentations are straight inside it, where it could be read. */
export interface Library {
  folder: string;
  presentations?: number;
}

/** Folders a listing shows, as ProPresenter does: never a hidden one, which a move is never made into either. */
const shown = (folders: string[]) => folders.filter((folder) => !path.basename(folder).startsWith("."));

/**
 * The libraries of the workspace at `root`, each by its folder: those under
 * its `Libraries` folder, and under its `ProPresenter` folder's, as a folder
 * holding a ProPresenter folder is read too; from the database where it has
 * one. A library whose presentations cannot be counted is still listed;
 * one reached through a link is not, nor anything under a `Libraries` or
 * `ProPresenter` folder that is one.
 */
export async function librariesIn(root: string): Promise<Library[]> {
  const found: Library[] = [];
  for (const show of [root, path.join(root, "ProPresenter")]) {
    const libraries = path.join(show, "Libraries");
    const database = await databaseOf(libraries);
    if (database) {
      const parts = (await database.list("Presentation", libraries)).map((file) => path.relative(libraries, file).split(path.sep));
      for (const folder of shown(await libraryFolders(libraries))) {
        found.push({ folder, presentations: parts.filter((p) => p.length === 2 && p[0] === path.basename(folder)).length });
      }
      continue;
    }
    // Never through a link, of the folder, the ProPresenter folder above it or a library: what it leads to is outside the workspace.
    if (!(await isUnmoved(libraries))) continue;
    for (const folder of shown(await libraryFolders(libraries))) {
      if (!(await isUnmoved(folder))) continue;
      const entries = await fs.readdir(folder, { withFileTypes: true }).catch(() => undefined);
      found.push({ folder, ...(entries && { presentations: entries.filter((entry) => entry.isFile() && isPresentationFile(entry.name)).length }) });
    }
  }
  return found.sort((a, b) => a.folder.localeCompare(b.folder));
}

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
    if (!isInside(libraries, real) || real === libraries) return undefined;
    const [first, ...rest] = path.relative(libraries, real).split(path.sep);
    return { show: database.root, ...(rest.length > 0 && { library: path.join(libraries, first) }) };
  }
  // Every folder above the file that is a `Libraries`, nearest first, with the folder under it on the way to the file.
  const found: LibraryPlace[] = [];
  let below: string | undefined;
  for (let dir = path.dirname(real); path.dirname(dir) !== dir; below = dir, dir = path.dirname(dir)) {
    if (path.basename(dir).toLowerCase() === "libraries") found.push({ show: path.dirname(dir), ...(below !== undefined && { library: below }) });
  }
  for (const place of found) if (await isShowFolder(place.show, seen)) return place;
  return found[0];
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

/** The libraries under a workspace's `Libraries` folder, from its database where it has one. */
async function libraryFolders(libraries: string): Promise<string[]> {
  const database = await databaseOf(libraries);
  if (database) {
    // A library is the first folder of a path with more than one part: a name
    // ending in .pro can be a library too (Archive.pro/Song.pro), and a lone
    // file directly under Libraries belongs to none.
    const parts = (await database.list("Presentation", libraries)).map((file) => path.relative(libraries, file).split(path.sep));
    const names = parts.filter((p) => p.length > 1).map((p) => p[0]);
    return [...new Set(names)].map((name) => path.join(libraries, name));
  }
  const entries = await fs.readdir(libraries, { withFileTypes: true }).catch(() => []);
  return entries.filter((entry) => entry.isDirectory()).map((entry) => path.join(libraries, entry.name));
}

/**
 * A document of a database, or a folder of them, by the path it had in the
 * old layout. There is no file to `realpath`, and nothing to follow out of
 * the root either: the path is only ever a key into the database's own list.
 * Only a database that is one of the roots answers.
 */
async function resolveInDatabase(roots: readonly string[], p: string): Promise<string | undefined> {
  const database = await databaseOf(p);
  if (!database || !roots.includes(database.root)) return undefined;
  // The document's own spelling, since a path arrives in whatever case and
  // accent composition the caller had.
  return (await database.find(p))?.path ?? ((await database.hasFolder(p)) ? p : undefined);
}

/**
 * Whether a path is still its own real path: no component of it, the last
 * included, is a symlink now. Every path this module hands out was built from
 * resolved roots without following a link, so one that fails this has had a
 * folder or file swapped for a symlink since.
 */
export async function isUnmoved(p: string): Promise<boolean> {
  return (await fs.realpath(p).catch(() => undefined)) === p;
}

/** Compared as BigInts: an inode past 2^53 loses precision as a number, and two files could then match. */
async function isSameFile(file: string, handle: FileHandle): Promise<boolean> {
  const opened = await handle.stat({ bigint: true });
  const now = await fs.stat(file, { bigint: true }).catch(() => undefined);
  return now !== undefined && now.dev === opened.dev && now.ino === opened.ino;
}

/**
 * Read a file inside the roots, refusing anything absurdly large.
 *
 * The path must be one this module produced: from the walk below, or resolved
 * by `readWorkspaceFile`. Opened with `O_NOFOLLOW` so a file swapped for a
 * symlink is refused rather than followed, and sized from the open handle so
 * the cap is checked before anything is read.
 *
 * `O_NOFOLLOW` covers only the last component, so a folder above the file
 * swapped for a symlink between finding the path and opening it would still
 * be followed out of the roots. Node has no `openat` to anchor the open to the
 * root, so the path is checked once the file is open instead: it must still
 * be its own real path, and still lead to the very file the handle holds,
 * which catches a link swapped in for the open and back out before the check.
 * What is left is a swap timed separately around each of those calls.
 *
 * Every failure comes back as a `UserError`, because to a caller scanning
 * a workspace one unreadable file is a finding about that file, not a crash.
 */
export async function readFoundFile(file: string): Promise<FoundFile> {
  const stored = await documentAt(file);
  if (stored) return stored.database.read(stored.document);
  let handle;
  try {
    handle = await fs.open(file, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
    const stat = await handle.stat();
    if (!(await isUnmoved(file))) throw new UserError(`Could not read ${file}: it is reached through a symlink`);
    if (!(await isSameFile(file, handle))) throw new UserError(`Could not read ${file}: it changed while being opened`);
    if (!stat.isFile()) throw new UserError(`Not a file: ${file}`);
    if (stat.size > MAX_FILE_BYTES) throw new UserError(`Too large to be a ProPresenter file: ${file}`);
    return { bytes: await handle.readFile(), size: stat.size, modified: stat.mtime };
  } catch (e) {
    if (e instanceof UserError) throw e;
    throw new UserError(`Could not read ${file}: ${(e as NodeJS.ErrnoException).code ?? (e as Error).message}`);
  } finally {
    await handle?.close();
  }
}

/**
 * The size and date of a file the walk found, without reading it, or nothing
 * if it is no longer a plain file there: ProPresenter saves by replacing the
 * file, and one caught mid-save is left out. Not followed if it has become a
 * symlink since the walk.
 */
export async function statFoundFile(file: string): Promise<{ size: number; modified: Date } | undefined> {
  const stored = await documentAt(file);
  if (stored) return stored.database.stat(stored.document);
  const stat = await fs.lstat(file).catch(() => undefined);
  return stat?.isFile() ? { size: stat.size, modified: stat.mtime } : undefined;
}

/** Whether a path `resolveInRoots` returned is a file rather than a folder. */
export async function isFile(real: string): Promise<boolean> {
  const database = await databaseOf(real);
  if (database) {
    if (await database.find(real)) return true;
    if (await database.hasFolder(real)) return false;
  }
  return (await fs.stat(real)).isFile();
}

/** Read one file from inside the roots, refusing anything absurdly large. */
export async function readWorkspaceFile(roots: readonly string[], p: string): Promise<FoundFile & { path: string }> {
  const real = await resolveInRoots(roots, p);
  return { path: real, ...(await readFoundFile(real)) };
}

/** A folder inside the roots, for tools that take one. */
export async function resolveFolder(roots: readonly string[], p: string): Promise<string> {
  const real = await resolveInRoots(roots, p);
  if (await (await databaseOf(real))?.hasFolder(real)) return real;
  const stat = await fs.stat(real).catch(() => undefined);
  if (!stat?.isDirectory()) throw new UserError(`Not a folder: ${p}`);
  return real;
}

/**
 * Every presentation under the given folders, in a stable order.
 *
 * Symlinked folders are not followed. A workspace has no reason to contain one,
 * and following them is how a walk escapes its root or loops forever. Which
 * files count is `isPresentationFile`, the rule the browser's folder scan uses.
 *
 * A queued folder is checked again just before it is listed, not trusted from
 * the listing that queued it: one swapped for a symlink in between would take
 * the walk outside its root.
 */
export async function findPresentations(
  dirs: readonly string[],
  maxDirs = MAX_WALK_DIRS
): Promise<{ files: string[]; truncated: boolean }> {
  const files: string[] = [];
  const pending: string[] = [];
  for (const dir of dirs) {
    // A database has no presentation files to walk to: its list is the answer.
    const database = await databaseOf(dir);
    if (!database) pending.push(dir);
    else files.push(...(await database.list("Presentation", dir)));
  }
  if (files.length >= MAX_WALK_FILES) return { files: files.slice(0, MAX_WALK_FILES), truncated: true };

  // An index rather than `shift()`, which copies the queue for every folder.
  for (let next = 0; next < pending.length; next++) {
    if (next === maxDirs) return { files, truncated: true };
    const dir = pending[next];
    let entries;
    try {
      if (!(await isUnmoved(dir))) continue;
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory() && !entry.name.startsWith(".")) {
        pending.push(full);
      } else if (entry.isFile() && isPresentationFile(entry.name)) {
        files.push(full);
        if (files.length >= MAX_WALK_FILES) return { files, truncated: true };
      }
    }
  }

  return { files, truncated: false };
}

/**
 * The ProPresenter folders under the roots: each root, and `ProPresenter`
 * inside it, so pointing the server at either the ProPresenter folder or the
 * folder above it finds the same files.
 */
function showFolders(roots: readonly string[]): string[] {
  return roots.flatMap((root) => [root, path.join(root, "ProPresenter")]);
}

/** A file ProPresenter keeps at a fixed place in its folder, e.g. `Playlists/Media`. */
async function findShowFile(roots: readonly string[], ...segments: string[]): Promise<string | undefined> {
  for (const folder of showFolders(roots)) {
    const candidate = path.join(folder, ...segments);
    if (await documentAt(candidate)) return candidate;
    const stat = await fs.stat(candidate).catch(() => undefined);
    if (stat?.isFile()) return candidate;
  }
  return undefined;
}

/**
 * The file at `segments` in one ProPresenter folder, or undefined where it
 * holds none: for a check that must read a song's own show and no other.
 * Throws where that cannot be told.
 */
export async function showFileIn(folder: string, ...segments: string[]): Promise<string | undefined> {
  const candidate = path.join(folder, ...segments);
  return (await isShowFile(candidate)) ? candidate : undefined;
}

/** Whether a file, or a database's document, is at `candidate`; throws where that cannot be told. */
async function isShowFile(candidate: string): Promise<boolean> {
  if (await documentAt(candidate)) return true;
  const stat = await fs.stat(candidate).catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT" || e.code === "ENOTDIR") return undefined;
    throw e;
  });
  return stat?.isFile() === true;
}

/** The media bin, `Playlists/Media` inside the ProPresenter folder. */
export function findMediaBin(roots: readonly string[]): Promise<string | undefined> {
  return findShowFile(roots, "Playlists", "Media");
}

/** The presentation playlists, `Playlists/Library` inside the ProPresenter folder. */
export function findPlaylists(roots: readonly string[]): Promise<string | undefined> {
  return findShowFile(roots, "Playlists", "Library");
}

/**
 * ProPresenter's configured groups, `Configuration/Groups` inside the
 * ProPresenter folder, beside `Libraries`; in a ProPresenter 22 workspace,
 * its `Groups` document, which is given that path.
 */
export function findGroups(roots: readonly string[]): Promise<string | undefined> {
  return findShowFile(roots, "Configuration", "Groups");
}

/** ProPresenter's configured macros, `Configuration/Macros`, found as `findGroups` finds the groups. */
export function findMacros(roots: readonly string[]): Promise<string | undefined> {
  return findShowFile(roots, "Configuration", "Macros");
}

/**
 * Every theme under the roots: `Themes/<name>/Theme` in the ProPresenter folder.
 *
 * Symlinks are not followed, for the same reason as `findPresentations`, and
 * each theme is checked to be inside the roots after `realpath`: the walk
 * starts at fixed names, and `Themes`, or the `ProPresenter` folder above it,
 * can itself be a symlink leading out. A theme reached twice is listed once.
 */
export async function findThemes(roots: readonly string[]): Promise<FoundTheme[]> {
  const themes: FoundTheme[] = [];
  const seen = new Set<string>();
  for (const root of roots) themes.push(...((await (await databaseAt(root))?.themes()) ?? []));
  for (const folder of showFolders(roots)) {
    const dir = path.join(folder, "Themes");
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const file = path.join(dir, entry.name, "Theme");
      const stat = await fs.lstat(file).catch(() => undefined);
      if (!stat?.isFile()) continue;
      const real = await fs.realpath(file).catch(() => undefined);
      if (!real || seen.has(real) || !roots.some((root) => isInside(root, real))) continue;
      seen.add(real);
      themes.push({ name: entry.name, file: real });
    }
  }
  return themes;
}
