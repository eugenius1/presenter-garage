import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DecodeError, enumLabel, type RawDoc } from "@presenter-garage/core/lib/decode";
import { LOCAL_ROOT, rawChildren, rawItems } from "@presenter-garage/core/lib/model";
import { followedPath } from "@presenter-garage/core/lib/playlist-kinds/follow-song";
import { decodePlaylistsDocument } from "@presenter-garage/core/lib/playlists";
import { documentAt } from "./database";
import { findPlaylists, isInside, readWorkspaceFile, UserError } from "./workspace";

/**
 * ProPresenter's presentation playlists, the services built from songs,
 * headers and media, read into a flat list of playlists and their entries.
 * The MCP server's `read_playlists` answers with this, and the duplicate
 * finder reads it to say which playlists use each copy of a song.
 */

/** One entry of a presentation playlist, cut down to what says what it plays. */
export interface PlaylistEntry {
  kind: "presentation" | "header" | "media" | "cue" | "placeholder" | "planningCenter" | "other";
  /** Absent for a presentation that is missing: its stored name is then only `lastKnownName`. */
  name?: string;
  /** Absolute where the entry says where it is; else as stored. */
  file?: string;
  /** The arrangement a presentation entry plays, when it names one. */
  arrangement?: string;
  /**
   * A presentation entry whose presentation is gone: it names no file, or a
   * file inside the workspace that is no longer there. ProPresenter shows
   * one as an empty presentation named `/`, with no library.
   */
  missing?: true;
  /** The name a missing presentation's entry still carries, which is no presentation's now. */
  lastKnownName?: string;
}

export interface Playlist {
  /** Folders and the playlist's own name, joined by ` / `. */
  path: string;
  /** The playlist's own uuid, which tells apart two of the same name. */
  uuid?: string;
  items: PlaylistEntry[];
}

/**
 * The path a URL's `absolute_string` names: a Mac's file URL decoded, a
 * Windows path as it is. Nothing for a URL that does not parse, so the
 * stored relative path is used instead.
 */
function absolutePathOf(url: any): string | undefined {
  const absolute: string | undefined = url?.absolute_string || undefined;
  if (!absolute?.startsWith("file:")) return absolute;
  try {
    return fileURLToPath(absolute);
  } catch {
    return undefined;
  }
}

/**
 * One entry, its file made a path `read_presentation` can open.
 *
 * A path relative to the show folder is joined to it when that folder is
 * known. Any other entry, or one read from a playlists file whose show folder
 * is not, gives the absolute path ProPresenter recorded beside it: a path
 * relative to Documents, say, would otherwise be looked up under the workspace
 * folders and miss, or find another file of the same name.
 */
export function playlistEntry(item: any, showFolder: string | undefined): PlaylistEntry {
  const name: string = item.name ?? "";
  const fileOf = (url: any): string | undefined => {
    const local = url?.local;
    if (showFolder && local?.path && enumLabel(LOCAL_ROOT, local.root) === "SHOW") {
      return path.join(showFolder, local.path);
    }
    return absolutePathOf(url) ?? (local?.path || undefined);
  };
  if (item.presentation) {
    const file = fileOf(item.presentation.document_path);
    const arrangement = item.presentation.arrangement_name || undefined;
    // A presentation deleted elsewhere and synced here leaves its entry
    // behind with no path at all, still under the song's old name.
    if (!file) return { kind: "presentation", missing: true, lastKnownName: name || undefined, arrangement };
    return { kind: "presentation", name, file, arrangement };
  }
  if (item.header) return { kind: "header", name };
  if (item.cue) {
    // A media action makes the entry media whether or not the file's path
    // survives: a ProPresenter 22 workspace can know a file by its asset id
    // alone, and such a cue read as a blank cue before.
    const action = item.cue.actions?.find((a: any) => a.media?.element);
    if (!action) return { kind: "cue", name };
    const file = action.media.element.url ? fileOf(action.media.element.url) : undefined;
    return { kind: "media", name: name || item.cue.name || action.name || (file ? path.basename(file) : ""), file };
  }
  if (item.placeholder) return { kind: "placeholder", name };
  if (item.planning_center) return { kind: "planningCenter", name };
  return { kind: "other", name };
}

/** Every playlist under `node`, folders flattened into ` / ` paths as the media bin's are. */
export function playlistTree(node: any, showFolder: string | undefined, ancestry: string[] = [], out: Playlist[] = []): Playlist[] {
  for (const child of rawChildren(node)) {
    const trail = [...ancestry, child.name ?? ""];
    // A folder holds playlists, not entries; an empty playlist is still listed.
    if (rawChildren(child).length === 0 || rawItems(child).length > 0) {
      out.push({
        path: trail.join(" / "),
        uuid: child.uuid?.string || undefined,
        items: rawItems(child).map((item) => playlistEntry(item, showFolder)),
      });
    }
    playlistTree(child, showFolder, trail, out);
  }
  return out;
}

/**
 * ProPresenter's presentation playlists, found where it keeps them unless
 * the caller names a file, and decoded.
 *
 * ProPresenter stores a presentation entry's file relative to its own
 * folder, the one holding `Playlists/Library`. That is resolved here, so an
 * entry's `file` can be handed straight back to `read_presentation` wherever
 * the reader was pointed: at the ProPresenter folder, or at the folder above
 * it. The show folder is known when the file was found where ProPresenter
 * keeps it, or a file the caller named sits in a `Playlists` folder. A copy
 * kept anywhere else says nothing about where the show folder is, and its
 * entries give the absolute paths ProPresenter recorded instead.
 *
 * `bytes` is handed back as well, for a fidelity check made on the file as
 * it was read. Undefined when no file is named and none is where
 * ProPresenter keeps it.
 */
export async function readPresentationPlaylists(root: string, file?: string) {
  const target = file ?? (await findPlaylists([root]));
  if (!target) return undefined;
  const { path: real, bytes, converted } = await readWorkspaceFile([root], target);
  let decoded: RawDoc;
  try {
    decoded = decodePlaylistsDocument(bytes);
  } catch (e) {
    if (e instanceof DecodeError) throw new UserError(`${target}: not ProPresenter's presentation playlists (${e.code}).`);
    throw e;
  }
  // Found, `target` is `<show folder>/Playlists/Library` as built from a root.
  const showFolder =
    file === undefined
      ? path.dirname(path.dirname(target))
      : path.basename(path.dirname(real)) === "Playlists"
        ? path.dirname(path.dirname(real))
        : undefined;
  const playlists = playlistTree(decoded.root_node, showFolder);
  await markMissing(root, playlists);
  return { path: real, bytes, converted, decoded, playlists };
}

/**
 * Gone only when the folder says there is no such file: a check that fails
 * for another reason, such as a folder it may not look in, says nothing
 * either way, and the entry is left as it is.
 */
export const absent = (e: NodeJS.ErrnoException) => e.code === "ENOENT" || e.code === "ENOTDIR";

/**
 * The file whose absence makes a presentation entry missing: one inside the
 * workspace, by an absolute path. A path as stored rather than absolute --
 * another computer's, or one the entry gives only relative to a root --
 * would be resolved against wherever this runs, and says nothing about this
 * workspace, nor does one outside it.
 */
export function fileToFind(root: string, entry: PlaylistEntry): string | undefined {
  return entry.kind === "presentation" && entry.file && path.isAbsolute(entry.file) && isInside(root, entry.file) ? entry.file : undefined;
}

/**
 * Mark each presentation entry whose file should be inside the workspace and
 * is not. An entry outside it is left alone: a copy of a playlists file from
 * another computer names that computer's paths, and those say nothing about
 * whether the song is gone.
 */
async function markMissing(root: string, playlists: Playlist[]): Promise<void> {
  const known = new Map<string, Promise<boolean>>();
  const gone = async (file: string) => {
    if (await documentAt(file)) return false;
    return fs.lstat(file).then(
      () => false,
      (e: NodeJS.ErrnoException) => absent(e)
    );
  };
  const exists = (file: string) => {
    let found = known.get(file);
    if (!found) known.set(file, (found = gone(file).then((g) => !g)));
    return found;
  };
  for (const playlist of playlists) {
    playlist.items = await Promise.all(
      playlist.items.map(async (entry) => {
        const file = fileToFind(root, entry);
        if (!file) return entry;
        if (await exists(file)) return entry;
        const { name, ...rest } = entry;
        return { ...rest, missing: true as const, lastKnownName: name || undefined };
      })
    );
  }
}

/** Where a song is used: one playlist, and how often and with which arrangements it plays the song there. */
export interface PlaylistUse {
  playlist: string;
  entries: number;
  arrangements?: string[];
}

/** One spelling for a path however it was composed, cased or separated. */
const pathKey = (p: string) => p.normalize("NFC").toLowerCase().replaceAll("\\", "/");

/**
 * Which playlists play each song, keyed by the song's path inside the
 * workspace (`file`, as `readSource` gives it).
 *
 * An entry is matched by the longest tail of its path that is a song's: a
 * workspace moves between computers and its playlists keep the absolute paths
 * of the one they were made on, while the path inside the workspace stays the
 * same (see *Compare on relative paths* in CONTRIBUTING.md). An entry no
 * song's path ends it plays something outside the workspace, and is left out.
 */
export function playlistUses(playlists: readonly Playlist[], files: readonly string[]): Map<string, PlaylistUse[]> {
  const songOf = entryMatcher(files);
  const uses = new Map<string, PlaylistUse[]>();
  for (const playlist of playlists) {
    for (const entry of playlist.items) {
      const file = songOf(entry);
      if (!file) continue;
      const list = uses.get(file) ?? [];
      let use = list.find((u) => u.playlist === playlist.path);
      if (!use) list.push((use = { playlist: playlist.path, entries: 0 }));
      use.entries++;
      if (entry.arrangement && !use.arrangements?.includes(entry.arrangement)) use.arrangements = [...(use.arrangements ?? []), entry.arrangement];
      uses.set(file, list);
    }
  }
  return uses;
}

/** The song of `files` an entry plays, the tail of its path naming it, and whether that tail is spelled as the song's path is. */
interface EntryMatch {
  file: string;
  tail: string;
  exact: boolean;
}

/**
 * The song of `files` an entry plays, by the longest tail of its path that
 * is a song's (`playlistUses()`), or undefined: spelled exactly as written
 * first, then however it is cased or composed, but only where that names
 * one song, so two paths a disk keeps apart, by case or by composition,
 * never take each other's entries. A missing entry plays none.
 */
function entryMatch(files: readonly string[]): (entry: PlaylistEntry) => EntryMatch | undefined {
  // Spelled as written, but for the separator: NFC and NFD can be two files where a disk keeps them apart.
  const exactKey = (p: string) => p.replaceAll("\\", "/");
  const exact = new Map(files.map((file) => [exactKey(file), file]));
  const loose = new Map<string, string | null>();
  for (const file of files) loose.set(pathKey(file), loose.has(pathKey(file)) ? null : file);
  return (entry) => {
    if (entry.kind !== "presentation" || !entry.file || entry.missing) return undefined;
    const segments = entry.file.replaceAll("\\", "/").split("/").filter(Boolean);
    for (let i = 0; i < segments.length; i++) {
      const tail = segments.slice(i).join("/");
      const named = exact.get(tail);
      if (named) return { file: named, tail, exact: true };
      const alike = loose.get(pathKey(tail));
      if (alike) return { file: alike, tail, exact: false };
    }
    return undefined;
  };
}

/** The song of `files` an entry plays, as `entryMatch()` finds it. */
export function entryMatcher(files: readonly string[]): (entry: PlaylistEntry) => string | undefined {
  const match = entryMatch(files);
  return (entry) => match(entry)?.file;
}

/** An entry playing a song: its playlist, by uuid and path, its place there as read, from 0, its own uuid and its name. */
export interface EntryPlaying {
  playlist: string;
  path: string;
  at: number;
  entry: string;
  name: string;
}

/**
 * Every entry of a decoded playlists document playing the song at
 * `relative`, its path from ProPresenter's folder, matched alone as
 * `playlistUses()` matches one, with the path its entry names (`file`) and
 * the tail of it that names the song where that tail is spelled otherwise
 * (`loose`); `playlists` is the document read
 * (`readPresentationPlaylists()`), in `playlistNodes()`' order. In a folder
 * of `.pro` files, `entriesPlayingOnDisk()`, which holds every match to the
 * disk.
 */
export function entriesPlaying(decoded: RawDoc, playlists: readonly Playlist[], relative: string): (EntryPlaying & { file: string; loose?: string })[] {
  const match = entryMatch([relative]);
  const out: (EntryPlaying & { file: string; loose?: string })[] = [];
  playlistNodes(decoded).forEach(({ node }, i) => {
    const playlist = playlists[i];
    rawItems(node).forEach((item: any, at: number) => {
      const entry = playlist?.items[at];
      const found = entry && match(entry);
      if (!found) return;
      out.push({
        playlist: String(node.uuid?.string ?? ""),
        path: playlist.path,
        at,
        entry: String(item.uuid?.string ?? ""),
        name: String(item.name ?? ""),
        file: entry.file!,
        ...(!found.exact && { loose: found.tail }),
      });
    });
  });
  return out;
}

/** A file's disk and inode, or undefined where nothing is at its path. Throws where whether anything is cannot be told. */
async function identity(file: string): Promise<{ dev: number; ino: number } | undefined> {
  try {
    const { dev, ino } = await fs.stat(file);
    return { dev, ino };
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw e;
  }
}

/**
 * The entries of a decoded playlists document playing the song `file`, from
 * ProPresenter's folder `show`, as `entriesPlaying()` finds them, each held
 * to the disk: an entry is the song's only where the file it names, as this
 * computer resolves it, is the song's own or nothing. So an entry naming,
 * by its absolute path, a song of another ProPresenter folder on this
 * computer with the same `Libraries/<library>/<name>.pro` tail is that
 * song's and never follows this one; nor does one whose path names the
 * song only however cased or composed, resolved in `show`, where a disk
 * keeping such names apart holds another song there (`Libraries/default`).
 * One naming a path not on this computer, as another computer's, keeps its
 * match. With no song on disk to tell another by, as a ProPresenter 22
 * workspace's rows, every match is kept.
 */
export async function entriesPlayingOnDisk(decoded: RawDoc, playlists: readonly Playlist[], show: string, file: string): Promise<EntryPlaying[]> {
  const found = entriesPlaying(decoded, playlists, path.relative(show, file).split(path.sep).join("/"));
  const own = found.length > 0 ? await identity(file) : undefined;
  // Whether `p` is the song's own file, another, or nothing (undefined).
  const isOwn = async (p: string) => {
    const named = await identity(p);
    return named && named.dev === own!.dev && named.ino === own!.ino;
  };
  const out: EntryPlaying[] = [];
  for (const { loose, file: named, ...entry } of found) {
    if (own) {
      const atNamed = path.isAbsolute(named) ? await isOwn(named) : undefined;
      if (atNamed === false) continue;
      // A path that is the song itself, a link to it say, needs no other proof; a missing one is held to its spelling in show.
      if (atNamed !== true && loose !== undefined && (await isOwn(path.join(show, ...loose.split("/")))) === false) continue;
    }
    out.push(entry);
  }
  return out;
}

/**
 * Whether an entry playing a song names its new path once it follows it:
 * the entry `entry` of a decoded playlists document, its path followed
 * from `from` to `to` (both from ProPresenter's folder `show`, as
 * `followedPath()` takes them), resolved as this reader resolves an entry
 * (`playlistEntry()`), is `destination`, the song's path after its rename
 * or move. On disk, that is a file of that name, in either Unicode form,
 * in the destination's own folder, told by device and inode, so a folder
 * reached by a symbolic link or spelled in another case on a disk ignoring
 * case is the same; with no disk to ask (`disk` false, a ProPresenter 22
 * workspace, whose paths are rows), the same path however cased or
 * composed, as ProPresenter 22 finds one by its key. An entry naming the
 * song by another path, a hard link in another folder say, plays it now
 * but would follow by its tail into a folder the song is not in, and name
 * nothing: no follow is written for it, and its song is not renamed or
 * moved. Asked when the follows are planned (`planPlaylists()`) and again
 * just before they are written (`notFollowed()`).
 */
export async function followNames(
  decoded: RawDoc,
  entry: Pick<EntryPlaying, "playlist" | "at" | "entry">,
  show: string,
  from: string,
  to: string,
  destination: string,
  disk: boolean
): Promise<boolean> {
  const item = playlistNodes(decoded)
    .filter(({ node }) => String(node.uuid?.string ?? "") === entry.playlist)
    .map(({ node }) => rawItems(node)[entry.at])
    .find((item: any) => String(item?.uuid?.string ?? "") === entry.entry);
  const url = item?.presentation && followedPath(item.presentation.document_path, from, to);
  if (!url) return false;
  const named = playlistEntry({ ...item, presentation: { ...item.presentation, document_path: url } }, show).file;
  if (!named || !path.isAbsolute(named)) return false;
  if (!disk) return pathKey(named) === pathKey(destination);
  if (path.basename(named).normalize("NFC") !== path.basename(destination).normalize("NFC")) return false;
  try {
    const [at, own] = await Promise.all([identity(path.dirname(named)), identity(path.dirname(destination))]);
    return at !== undefined && own !== undefined && at.dev === own.dev && at.ino === own.ino;
  } catch {
    return false;
  }
}

/**
 * `playlists` without the entries playing the song `file`, at `relative`
 * from ProPresenter's folder as `playlistUses()` matches it, that are
 * positively another file: one whose path, as this computer resolves it,
 * is there and is not the song, by device and inode, plays another song
 * whatever its tail. Paths are matched first, so only those entries are
 * looked up on disk. Only such a match takes an entry out: one naming
 * nothing, or whose file cannot be told, is kept, so a check counting what
 * plays the song never counts less than it may (`playlistUsesByShow()`).
 */
export async function withoutOtherFiles(playlists: readonly Playlist[], file: string, relative: string): Promise<Playlist[]> {
  const plays = entryMatcher([relative]);
  const candidates = new Set(playlists.flatMap(({ items }) => items).filter((entry) => plays(entry) !== undefined && path.isAbsolute(entry.file!)));
  if (candidates.size === 0) return [...playlists];
  let own;
  try {
    own = await identity(file);
  } catch {
    return [...playlists];
  }
  if (!own) return [...playlists];
  const another = async (entry: PlaylistEntry) => {
    if (!candidates.has(entry)) return false;
    try {
      const named = await identity(entry.file!);
      return named !== undefined && (named.dev !== own.dev || named.ino !== own.ino);
    } catch {
      return false;
    }
  };
  const out: Playlist[] = [];
  for (const playlist of playlists) {
    const items: PlaylistEntry[] = [];
    for (const entry of playlist.items) if (!(await another(entry))) items.push(entry);
    out.push({ ...playlist, items });
  }
  return out;
}

/** Every playlist of a decoded tree, in `playlistTree()`'s order and by its path, with its node. */
export function playlistNodes(doc: RawDoc): { path: string; node: any }[] {
  const out: { path: string; node: any }[] = [];
  const walk = (node: any, trail: string[]) => {
    for (const child of rawChildren(node)) {
      const at = [...trail, child.name ?? ""];
      if (rawChildren(child).length === 0 || rawItems(child).length > 0) out.push({ path: at.join(" / "), node: child });
      walk(child, at);
    }
  };
  walk((doc as any).root_node, []);
  return out;
}
