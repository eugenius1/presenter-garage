import { messageType, type RawDoc } from "./decode";

/**
 * A change to ProPresenter's presentation playlists, as a plan holds it:
 * one tick box each, every playlist and entry named by its uuid, never by
 * where it is, so one change does not shift under another. The kinds sit
 * behind their own seam (`playlist-kinds.ts`), beside the presentation's
 * edit kinds rather than among them: a playlist document is no
 * presentation, and its writer is its own (docs/adr/0006-playlist-edits.md).
 *
 * Pure data, written to a review folder's `plan.json` as it is: an entry
 * is carried encoded, so what is written is exactly what was planned.
 */

/** An entry a change puts in a playlist, or makes of one: what it plays, said for a person, and the entry itself. */
export interface PlannedEntry {
  kind: "presentation" | "header" | "media";
  /** The name the playlist shows. */
  name: string;
  /** A song's path inside the workspace, as `read_presentation` takes it. */
  song?: string;
  /** Where the song is, as the workspace's tools name it: read again, inside the write, before the entry is written. */
  songAt?: string;
  /**
   * The uuid the song held when planned, as it held it. Another presentation
   * put at `songAt` since is not the song chosen, whatever its arrangements,
   * so the run is `stale`; so is an entry with a song and none.
   */
  songUuid?: string;
  /** The arrangement a song's entry plays, where it names one. */
  arrangement?: string;
  /** `arrangement` is the uuid the entry holds, which names none of its song's arrangements (`arrangementUnknown()`). */
  arrangementUnknown?: true;
  /** The `rv.data.PlaylistItem`, encoded, in base64. */
  bytes: string;
}

/** A playlist made empty, in a folder or at the top: never a folder, which is out of reach (#90). */
export interface PlaylistCreate {
  kind: "createPlaylist";
  uuid: string;
  name: string;
  /** The folder it goes in, by uuid; the top of the tree when unset. */
  parent?: string;
}

export interface PlaylistRename {
  kind: "renamePlaylist";
  playlist: string;
  /** The folder holding it, by uuid, or `ROOT`: touched too, so a playlist named the same there since makes the change stale. */
  folder: string;
  from: string;
  to: string;
}

/** An entry put in a playlist, before an entry it holds, or at its end. */
export interface EntryAdd {
  kind: "addEntry";
  playlist: string;
  before?: string;
  entry: PlannedEntry;
  /** The entry's own uuid, which the plan gives it. */
  uuid: string;
  /**
   * For media: the media bin entry it is copied from, by its uuid and name.
   * In ProPresenter 22 it is taken again from the media bin's own document,
   * inside the store's lock, which must still hold it so, and `hash` is
   * that entry's as it was read when the plan was made (`MediaBinEntry`):
   * an entry changed since in anything, its file's url included, is not the
   * one planned.
   */
  media?: { uuid: string; name: string; hash?: string };
  /**
   * For a header: the header of the document it is a copy of, by its uuid,
   * where the document holds one. The copy keeps its whole colour and its
   * actions, under new uuids; in ProPresenter 22 it is that very node
   * copied, which must still hold what the plan read.
   */
  template?: string;
  /**
   * In ProPresenter 22, the SHA-256 of that header's map as the library held
   * it when the plan was made, every container and number of its kind
   * (`typedSpelling()`), as `media.hash` is its media bin entry's: the node
   * is copied whole at apply time, so one changed since in anything is not
   * the one planned, and is refused as `stale`.
   */
  templateHash?: string;
}

export interface EntryRemove {
  kind: "removeEntry";
  playlist: string;
  entry: string;
  name: string;
}

/** An entry moved within its playlist, or into another, before an entry there or at its end. */
export interface EntryMove {
  kind: "moveEntry";
  playlist: string;
  entry: string;
  name: string;
  to: string;
  before?: string;
}

/**
 * An entry replaced by itself with one thing changed: a song's arrangement
 * (`setArrangement`), a missing song's entry pointed at a song
 * (`pointEntry`), or an entry following its song to the path a rename or
 * move of the same plan gives it (`followSong`). Its uuid and place stay;
 * `after` is the whole entry as it would be, and `before` as it was read.
 */
export interface EntryReplace {
  kind: "setArrangement" | "pointEntry" | "followSong";
  playlist: string;
  entry: string;
  before: PlannedEntry;
  after: PlannedEntry;
}

export type PlaylistChange = PlaylistCreate | PlaylistRename | EntryAdd | EntryRemove | EntryMove | EntryReplace;
export type PlaylistChangeKind = PlaylistChange["kind"];

/** A song, as a request names it once the server has found it in the workspace. */
export interface SongRef {
  /** Relative to the ProPresenter folder, as a playlist entry stores it: `Libraries/<library>/<name>.pro`. */
  path: string;
  /** Inside the workspace, as `read_presentation` takes it back. */
  file: string;
  /** The name the presentation holds, or its file's. */
  name: string;
  arrangements: { uuid: string; name: string }[];
  /** Where it is, as the workspace's tools name it: a file, or a ProPresenter 22 document. */
  at?: string;
  /** The presentation's own uuid: the song itself, whatever path it is at. A presentation with none is refused at plan time. */
  uuid: string;
}

/** Where a new entry comes from. */
export type EntrySource =
  | { song: SongRef; arrangement?: string }
  | { header: string }
  /** The media bin's entry, copied whole (`mediaEntry()`). */
  | { media: unknown; name: string };

/**
 * A change as `plan_edits` asks for it, before it is resolved against the
 * document: a playlist by its uuid or its ` / ` path as `read_playlists`
 * gives them (a playlist this plan creates, by the path it is created at),
 * and an entry by its place in that playlist as read, from 0, with the name
 * it had.
 */
export type PlaylistRequest =
  | { kind: "createPlaylist"; playlist: string }
  | { kind: "renamePlaylist"; playlist: string; name: string }
  | { kind: "addEntry"; playlist: string; at?: number; source: EntrySource }
  | { kind: "removeEntry"; playlist: string; at: number; name: string }
  | { kind: "moveEntry"; playlist: string; at: number; name: string; to: string; toAt?: number }
  | { kind: "setArrangement"; playlist: string; at: number; name: string; arrangement: string | null; song: SongRef }
  | { kind: "pointEntry"; playlist: string; at: number; name: string; song: SongRef; arrangement?: string }
  /**
   * Made by the planner, never asked for: the entry at `at` follows its song
   * from `from` to `to`, a rename's or move's paths, each relative to
   * ProPresenter's folder as an entry holds it (`path`) and inside the
   * workspace (`file`). With `entryName`, a rename in a folder of `.pro`
   * files: the entry's own name, where it still reads as the song's old
   * file name, `from`, in either Unicode form, becomes `to`, as
   * ProPresenter 7 renames it; a name the person gave it stays.
   */
  | { kind: "followSong"; playlist: string; at: number; name: string; from: FollowedPath; to: FollowedPath; entryName?: { from: string; to: string } };

/** A song's path, as a playlist entry holds it (`Libraries/<library>/<name>.pro`) and as the workspace's tools name it. */
export interface FollowedPath {
  path: string;
  file: string;
}

/**
 * Why a playlist change cannot be planned. Every one has a sentence under
 * `playlistChange.refusals` in the dictionaries.
 */
export type PlaylistRefusal =
  | "noPlaylist"
  | "twoPlaylists"
  | "notAFolder"
  | "notAPlaylist"
  | "linked"
  | "nameTaken"
  | "badName"
  | "unchanged"
  | "noEntry"
  | "entryChanged"
  | "notASong"
  | "notAMedia"
  | "notMissing"
  | "noArrangement"
  | "ambiguousArrangement"
  | "noLocation"
  | "twice"
  | "createdHere"
  | "notFollowed";

export class PlaylistError extends Error {
  readonly reason: PlaylistRefusal;
  readonly request: PlaylistRequest;

  constructor(reason: PlaylistRefusal, request: PlaylistRequest) {
    super(reason);
    this.name = "PlaylistError";
    this.reason = reason;
    this.request = request;
  }
}

const Item = messageType("rv.data.PlaylistItem");

/** An entry as a plan carries it, from the message. */
export function encodeEntry(item: unknown): string {
  return toBase64(Item.encode(item as never).finish());
}

/** A planned entry's message, decoded afresh. */
export function decodeEntry(entry: Pick<PlannedEntry, "bytes">): RawDoc {
  return Item.decode(fromBase64(entry.bytes)) as RawDoc;
}

function toBase64(bytes: Uint8Array): string {
  let text = "";
  for (const b of bytes) text += String.fromCharCode(b);
  return btoa(text);
}

function fromBase64(text: string): Uint8Array {
  const raw = atob(text);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** How the top of the tree is named where a uuid would be: a playlist at the top level is in it. */
export const ROOT = "#ROOT";
