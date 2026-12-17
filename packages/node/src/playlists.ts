import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DecodeError, enumLabel, type RawDoc } from "@presenter-garage/core/lib/decode";
import { LOCAL_ROOT, rawChildren, rawItems } from "@presenter-garage/core/lib/model";
import { decodePlaylistsDocument } from "@presenter-garage/core/lib/playlists";
import { documentAt } from "./database";
import { findEveryPlaylists, findPlaylists, isInside, readWorkspaceFile, UserError } from "./workspace";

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
function playlistEntry(item: any, showFolder: string | undefined): PlaylistEntry {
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
 * The presentation playlists of every ProPresenter folder in `root`, the
 * root's and its `ProPresenter` folder's, as one list: for a check that must
 * miss none (`playedNow()`), where only the first would otherwise be read.
 * Throws where any cannot be looked at or read.
 */
export async function readEveryPresentationPlaylists(root: string): Promise<Playlist[]> {
  const playlists: Playlist[] = [];
  for (const file of await findEveryPlaylists([root])) playlists.push(...((await readPresentationPlaylists(root, file))?.playlists ?? []));
  return playlists;
}

/**
 * Mark each presentation entry whose file should be inside the workspace and
 * is not. An entry outside it is left alone: a copy of a playlists file from
 * another computer names that computer's paths, and those say nothing about
 * whether the song is gone.
 */
async function markMissing(root: string, playlists: Playlist[]): Promise<void> {
  const known = new Map<string, Promise<boolean>>();
  // Gone only when the folder says there is no such file: a check that
  // fails for another reason, such as a folder it may not look in, says
  // nothing either way, and the entry is left as it is.
  const gone = async (file: string) => {
    if (await documentAt(file)) return false;
    return fs.lstat(file).then(
      () => false,
      (e: NodeJS.ErrnoException) => e.code === "ENOENT" || e.code === "ENOTDIR"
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
        // A path as stored rather than absolute -- another computer's, or one
        // the entry gives only relative to a root -- would be resolved against
        // wherever this runs, and say nothing about this workspace either.
        if (entry.kind !== "presentation" || !entry.file || !path.isAbsolute(entry.file) || !isInside(root, entry.file)) return entry;
        if (await exists(entry.file)) return entry;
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
  // As written first; then however it is cased or composed, but only where
  // that names one song, so two paths a case-sensitive disk keeps apart never
  // take each other's entries.
  const exactKey = (p: string) => p.normalize("NFC").replaceAll("\\", "/");
  const exact = new Map(files.map((file) => [exactKey(file), file]));
  const loose = new Map<string, string | null>();
  for (const file of files) loose.set(pathKey(file), loose.has(pathKey(file)) ? null : file);
  const lookup = (tail: string) => exact.get(exactKey(tail)) ?? loose.get(pathKey(tail)) ?? undefined;
  const uses = new Map<string, PlaylistUse[]>();
  for (const playlist of playlists) {
    for (const entry of playlist.items) {
      if (entry.kind !== "presentation" || !entry.file || entry.missing) continue;
      const segments = entry.file.replaceAll("\\", "/").split("/").filter(Boolean);
      let file: string | undefined;
      for (let i = 0; i < segments.length && !file; i++) file = lookup(segments.slice(i).join("/"));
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
