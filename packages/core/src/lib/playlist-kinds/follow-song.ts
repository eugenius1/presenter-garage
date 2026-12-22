import { enumLabel } from "../decode";
import { PlaylistError, type EntryReplace, type PlannedEntry, type PlaylistRequest } from "../playlist-change";
import type { PlaylistKind } from "../playlist-kinds";
import { encodeEntry } from "../playlist-change";
import { replaced } from "./replace-entry";
import { playingArrangement, playlistOnly } from "./shared";

/**
 * An entry that follows its song to a new path: the song renamed in its
 * library, or moved to another library, by a change of the same plan
 * (`renamePresentation`, `movePresentation`). ProPresenter finds a
 * playlist's songs by path alone, in 7 and in 22, so a song's path changed
 * without its entries leaves them naming nothing (#171). Never asked for by
 * itself: the planner makes one for every entry playing a song the plan
 * renames or moves, written only with that change (`follows` on the plan's
 * playlist change), so it has no tick box of its own.
 *
 * Only the entry's path changes, the segments the rename or move changes
 * and nothing else, each written in the escaping the entry already uses,
 * and on a Mac in the Unicode form it uses (on Windows, as the file is
 * named): its arrangement and every other field stay, and its name too, as
 * ProPresenter 22 leaves it when it renames a song itself; but for a rename
 * in a folder of `.pro` files (`entryName`), whose entry named as the
 * song's old file name ProPresenter 7 renames with it, a name the person
 * gave it kept.
 * In a `.pro` file it is written as every entry replaced is
 * (`replace-entry.ts`), there and in a ProPresenter 22 workspace: in the
 * latter only the leaves of its URL the follow changes are set
 * (`changedLeaves()`), so every field of that URL the conversion does not
 * read stays as it is, and the read-back holds the rest to the node as read.
 */

type FollowRequest = Extract<PlaylistRequest, { kind: "followSong" }>;

/** Path segments compared as a disk ignoring case and composition reads them, as a playlist entry is matched to its song. */
const key = (segment: string) => segment.normalize("NFC").toLowerCase();

/**
 * The Unicode form a new segment is written in on a Mac: the form its old one
 * shows, else ProPresenter's own, a Mac's disks reading either form as the
 * file. None on Windows, whose disks tell the forms apart: there the segment
 * is the file's own name, as given.
 */
function formFor(old: string, mac: boolean): "NFC" | "NFD" | undefined {
  if (!mac) return undefined;
  if (old !== old.normalize("NFC")) return "NFD";
  if (old !== old.normalize("NFD")) return "NFC";
  // As `presentationEntry()` writes one on a Mac: decomposed.
  return "NFD";
}

/**
 * `segments` with its last ones, which must read as `from`'s, given as
 * `to`'s where the two differ; every other segment kept as written. Each
 * changed segment is written by `write` in the form its old one shows.
 * Undefined where the tail does not read as `from`.
 */
function followed(segments: readonly string[], from: readonly string[], to: readonly string[], read: (s: string) => string | undefined, write: (s: string) => string, mac: boolean): string[] | undefined {
  if (segments.length < from.length) return undefined;
  const out = [...segments];
  const start = segments.length - from.length;
  for (let i = 0; i < from.length; i++) {
    const old = read(segments[start + i]);
    if (old === undefined || key(old) !== key(from[i])) return undefined;
    if (from[i] === to[i]) continue;
    const form = formFor(old, mac);
    out[start + i] = write(form ? to[i].normalize(form) : to[i]);
  }
  return out;
}

/**
 * An entry's name once its song is renamed (`entryName`): the new name,
 * written in the form the old shows on a Mac, where the entry's reads as
 * the song's old file name in either form; undefined, the name kept,
 * otherwise.
 */
export function entryNamed(name: string, rename: { from: string; to: string } | undefined, mac: boolean): string | undefined {
  if (!rename || name.normalize("NFC") !== rename.from.normalize("NFC")) return undefined;
  const form = formFor(name, mac);
  const to = form ? rename.to.normalize(form) : rename.to;
  return to === name ? undefined : to;
}

/** A segment of a Mac file URL, escaped as ProPresenter escapes one (`macFileUrl()` in `playlists.ts`). */
const urlSegment = (segment: string) => encodeURI(segment).replace(/[?#]/g, encodeURIComponent);

const decoded = (segment: string): string | undefined => {
  try {
    return decodeURIComponent(segment);
  } catch {
    return undefined;
  }
};

/**
 * A path relative to a root (`Libraries/<library>/<name>.pro`) once its song
 * has moved from `from` to `to`, its last segments changed as they read and
 * every other kept, with its separators: a playlist entry's `local.path`, or
 * a ProPresenter 22 library item's. Undefined where it does not end in
 * `from`.
 */
export function followedLocal(local: string, from: string, to: string, windows: boolean): string | undefined {
  const fromParts = from.split("/");
  const toParts = to.split("/");
  if (fromParts.length !== toParts.length) return undefined;
  // A backslash separates only on Windows; on a Mac it is part of a name.
  const separator = windows && local.includes("\\") ? "\\" : "/";
  const same = (s: string) => s;
  return followed(local.split(windows ? /[\\/]/ : "/"), fromParts, toParts, same, same, !windows)?.join(separator);
}

/**
 * A song entry's `document_path` once its song has moved from `from` to
 * `to`, both relative to ProPresenter's folder (`Libraries/<library>/<name>.pro`):
 * the path relative to its root, and the absolute one where there is one,
 * each with the same segments changed. Undefined where either part, where
 * it is there, does not end in `from`: that entry is not followed, so its
 * song is not renamed or moved.
 */
export function followedPath(url: any, from: string, to: string): any | undefined {
  const fromParts = from.split("/");
  const toParts = to.split("/");
  if (fromParts.length !== toParts.length) return undefined;
  const windows = enumLabel("rv.data.URL.Platform", url?.platform) === "WIN32";
  const mac = !windows;
  const same = (s: string) => s;
  const out = structuredClone(url);
  const local: string | undefined = url?.local?.path || undefined;
  const absolute: string | undefined = url?.absolute_string || undefined;
  if (!local && !absolute) return undefined;
  if (local) {
    const followedTo = followedLocal(local, from, to, windows);
    if (followedTo === undefined) return undefined;
    out.local.path = followedTo;
  }
  if (absolute) {
    if (windows) {
      const parts = followed(absolute.split(/[\\/]/), fromParts, toParts, same, same, mac);
      if (!parts) return undefined;
      out.absolute_string = parts.join(absolute.includes("\\") ? "\\" : "/");
    } else {
      const parts = followed(absolute.split("/"), fromParts, toParts, decoded, urlSegment, mac);
      if (!parts) return undefined;
      out.absolute_string = parts.join("/");
    }
  }
  return out;
}

/** An entry as a plan carries it, for a song by its path inside the workspace; never with `songAt`, since the song is at neither path while the plan is written. */
const entryOf = (item: any, song: string, arrangement: string | undefined): PlannedEntry => ({
  kind: "presentation",
  name: String(item.name ?? ""),
  song,
  ...(arrangement !== undefined && { arrangement }),
  bytes: encodeEntry(item),
});

export const followSong: PlaylistKind<EntryReplace, FollowRequest> = {
  ...replaced,
  resolve(request, ctx) {
    const playlist = playlistOnly(ctx.playlist(request.playlist, request), ctx.now, request);
    const { item } = ctx.entry(playlist, request.at, request.name, request);
    if (!item.presentation) throw new PlaylistError("notASong", request);
    const path = followedPath(item.presentation.document_path, request.from.path, request.to.path);
    if (!path) throw new PlaylistError("notFollowed", request);
    const after = structuredClone(item);
    after.presentation.document_path = path;
    const name = entryNamed(item.name ?? "", request.entryName, enumLabel("rv.data.URL.Platform", item.presentation.document_path?.platform) !== "WIN32");
    if (name !== undefined) after.name = name;
    const arrangement = playingArrangement(item);
    return {
      kind: "followSong",
      playlist: playlist.id,
      entry: item.uuid.string,
      before: entryOf(item, request.from.file, arrangement),
      after: entryOf(after, request.to.file, arrangement),
    };
  },
};
