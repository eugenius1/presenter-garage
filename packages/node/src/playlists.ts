import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DecodeError, enumLabel, type RawDoc } from "@presenter-garage/core/lib/decode";
import { LOCAL_ROOT, rawChildren, rawItems } from "@presenter-garage/core/lib/model";
import { decodePlaylistsDocument } from "@presenter-garage/core/lib/playlists";
import { arrangementNamed } from "@presenter-garage/core/lib/playlist-kinds/shared";
import { decodePresentation } from "@presenter-garage/core/lib/presentation";
import { documentAt } from "./database";
import { findPlaylists, isInside, readWorkspaceFile, UserError } from "./workspace";
import { mapLimit } from "./map-limit";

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
  /**
   * The arrangement a presentation entry plays, when it names one: by the
   * name the entry holds, or, where it holds only the arrangement's uuid, as
   * ProPresenter 22 does, the name the song gives that uuid
   * (`nameArrangements()`).
   */
  arrangement?: string;
  /**
   * `arrangement` is the uuid the entry holds, which names none of its song's
   * arrangements, or whose song could not be read: an entry that plays an
   * arrangement is never said to play the song's own.
   */
  unknownArrangement?: true;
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
    // ProPresenter 22 keeps an arrangement by its uuid alone, its name ""; named from the song once read.
    const uuid: string | undefined = item.presentation.arrangement?.string || undefined;
    const named: string | undefined = item.presentation.arrangement_name || undefined;
    const arrangement = named ? { arrangement: named } : uuid ? { arrangement: uuid, unknownArrangement: true as const } : {};
    // A presentation deleted elsewhere and synced here leaves its entry
    // behind with no path at all, still under the song's old name.
    if (!file) return { kind: "presentation", missing: true, lastKnownName: name || undefined, ...arrangement };
    return { kind: "presentation", name, file, ...arrangement };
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
 * Whether to name the arrangements entries hold by uuid alone, reading their
 * songs (`nameArrangements()`), and at most how many songs to read for it.
 */
export interface PlaylistReadOptions {
  /** False where nothing reads an entry's arrangement by name, as when planning playlist changes. */
  names?: boolean;
  maxSongs?: number;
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
export async function readPresentationPlaylists(root: string, file?: string, options: PlaylistReadOptions = {}) {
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
  if (options.names !== false) await nameArrangements(root, playlists, options.maxSongs);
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

/** How many songs naming arrangements reads at once: a playlist library can name hundreds. */
const READ_CONCURRENCY = 4;

/** How many songs one read of the playlists opens at most to name arrangements; the entries of any beyond keep their uuid. */
export const MAX_SONGS_NAMED = 200;

/**
 * Name each arrangement an entry holds by its uuid alone, as ProPresenter 22
 * holds every one it gives (#188), from its song's own arrangements, the
 * uuid in any case; each song read once, at most `READ_CONCURRENCY` at a
 * time, and no more than `maxSongs` songs, the first the playlists name.
 * One whose song is missing, named by a path left relative, cannot be read,
 * is beyond that count, or has no arrangement of that uuid keeps the uuid,
 * marked `unknownArrangement`; the playlists are read either way.
 */
async function nameArrangements(root: string, playlists: Playlist[], maxSongs = MAX_SONGS_NAMED): Promise<void> {
  // Only a song found where the entry says: a path left relative to a root not known here could open another song holding that uuid.
  const named = (entry: PlaylistEntry) => entry.kind === "presentation" && entry.unknownArrangement && !entry.missing && entry.file && path.isAbsolute(entry.file);
  const files = [...new Set(playlists.flatMap((playlist) => playlist.items.filter(named).map((entry) => entry.file!)))].slice(0, Math.max(0, maxSongs));
  const read = await mapLimit(files, READ_CONCURRENCY, (file) =>
    readWorkspaceFile([root], file)
      .then(({ bytes }): { uuid: string; name: string }[] =>
        ((decodePresentation(bytes) as any).arrangements ?? [])
          .filter((a: any) => typeof a.uuid?.string === "string")
          .map((a: any) => ({ uuid: String(a.uuid.string), name: String(a.name ?? "") }))
      )
      // A song that cannot be read, or read as a presentation, names nothing: its entries keep the uuid.
      .catch(() => undefined)
  );
  const songs = new Map(files.map((file, i) => [file, read[i]]));
  for (const playlist of playlists) {
    playlist.items = playlist.items.map((entry) => {
      if (!named(entry)) return entry;
      const arrangements = songs.get(entry.file!);
      const name = arrangements && arrangementNamed(arrangements, entry.arrangement!);
      if (name === undefined) return entry;
      const { unknownArrangement: _, ...rest } = entry;
      return { ...rest, arrangement: name };
    });
  }
}

/** Where a song is used: one playlist, and how often and with which arrangements it plays the song there. */
export interface PlaylistUse {
  playlist: string;
  entries: number;
  arrangements?: string[];
}

/** One spelling for a path however it was composed, cased or separated. */
export const pathKey = (p: string) => p.normalize("NFC").toLowerCase().replaceAll("\\", "/");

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
      // A uuid its song does not name is no arrangement to list: the entry is counted, its arrangement left out.
      if (entry.arrangement && !entry.unknownArrangement && !use.arrangements?.includes(entry.arrangement)) use.arrangements = [...(use.arrangements ?? []), entry.arrangement];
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
function entryMatch(files: readonly string[], missing = false): (entry: PlaylistEntry) => EntryMatch | undefined {
  // Spelled as written, but for the separator: NFC and NFD can be two files where a disk keeps them apart.
  const exactKey = (p: string) => p.replaceAll("\\", "/");
  const exact = new Map(files.map((file) => [exactKey(file), file]));
  const loose = new Map<string, string | null>();
  for (const file of files) loose.set(pathKey(file), loose.has(pathKey(file)) ? null : file);
  return (entry) => {
    if (entry.kind !== "presentation" || !entry.file || (entry.missing && !missing)) return undefined;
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
 * (`readPresentationPlaylists()`), in `playlistNodes()`' order: as a
 * ProPresenter 22 workspace's playlists are matched. A folder of `.pro`
 * files' are classed by `entryRule()` instead. With `missing`, an entry
 * naming a song the workspace does not hold counts too: one naming where a
 * rename takes a song, which it would come to play.
 */
export function entriesPlaying(decoded: RawDoc, playlists: readonly Playlist[], relative: string, missing = false): (EntryPlaying & { file: string; loose?: string })[] {
  const match = entryMatch([relative], missing);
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
