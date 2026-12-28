import type { RawDoc } from "./decode";
import type { ShowLocation } from "./playlists";
import type { ModelNode, PlaylistModel } from "./playlist-model";
import type { PlaylistChange, PlaylistChangeKind, PlaylistRequest } from "./playlist-change";
import type { LoroStage, PlaylistLoroContext } from "./playlist-database";
import { createPlaylist } from "./playlist-kinds/create-playlist";
import { renamePlaylist } from "./playlist-kinds/rename-playlist";
import { addEntry } from "./playlist-kinds/add-entry";
import { removeEntry } from "./playlist-kinds/remove-entry";
import { moveEntry } from "./playlist-kinds/move-entry";
import { setArrangement, pointEntry } from "./playlist-kinds/replace-entry";
import { followSong } from "./playlist-kinds/follow-song";

/**
 * The seam every kind of playlist change sits behind, as the presentation's
 * edit kinds sit behind `edit.ts`'s: a kind is one module in
 * `playlist-kinds/` and one key in `playlistKinds()` below, and the
 * planner, the two writers and the read-back ask it, never a switch of
 * their own. docs/adr/0006-playlist-edits.md says why the seam is its own.
 */

/** What a kind may ask of the document it is planned against, beyond the request itself. */
export interface PlaylistResolveContext {
  /** The document as read; never changed. */
  doc: RawDoc;
  /** Its model as read: where an entry's place is counted. */
  read: PlaylistModel;
  /** Its model as the plan's earlier changes leave it: where a playlist is found. */
  now: PlaylistModel;
  /** A playlist or folder by its uuid or its ` / ` path, in `now`; refused when there is none, or two. */
  playlist(ref: string, request: PlaylistRequest): ModelNode;
  /** The entry at `at` in a playlist as read, which must still read `name` and not have been changed by an earlier request. */
  entry(playlist: ModelNode, at: number, name: string, request: PlaylistRequest): { uuid: string; item: any };
  /** The entry a new one goes before, from its place as read: nothing for the end. */
  before(playlist: ModelNode, at: number | undefined, request: PlaylistRequest): string | undefined;
  /** Where ProPresenter's own folder is, which a song's entry is written relative to. */
  location?: ShowLocation;
  /** The entries, by uuid, whose song is gone. */
  missing: ReadonlySet<string>;
  /** The playlists are a ProPresenter 22 workspace's (`PlaylistPlanInput.workspace`). */
  workspace?: true;
  /** The entries, by uuid upper-cased, an earlier request changes, moves or takes out. */
  changed: ReadonlySet<string>;
}

/** What a write learnt that the plan could not know: a ProPresenter 22 playlist copied from one of its own has that one's fields. */
export interface Made {
  /** A created playlist's own fields as written, by uuid. */
  own: Map<string, string>;
}

export interface PlaylistKind<C extends PlaylistChange, R extends PlaylistRequest> {
  /** The change, planned from the request against the document as the plan's earlier changes leave it. */
  resolve(request: R, ctx: PlaylistResolveContext): C;
  /**
   * Every playlist it touches, by uuid: what must still read as the person
   * saw it when it is written, and, where this plan creates one, the
   * creation it cannot be written without.
   */
  touches(change: C): string[];
  /**
   * The playlists and entries it makes, takes away or changes the own
   * fields of, by uuid: what the read-back holds to the plan rather than to
   * the document as read, and what no copy is taken from.
   */
  owns(change: C): string[];
  /** The change made on the decoded message, through `operations.ts`. */
  toMessage(doc: RawDoc, change: C): void;
  /** What it does to a model, worked out apart from `toMessage()`: the read-back's promise. */
  expect(model: PlaylistModel, change: C, made: Made): void;
  /** The change in a ProPresenter 22 document's own terms, against the document as the changes before it leave it. */
  toLoro(change: C, at: PlaylistLoroContext): LoroStage;
  /**
   * For a kind that sets only some keys of a node it owns: that node, and its
   * map without them. The read-back holds the rest to the map as read, so a
   * field the conversion does not read is never dropped unseen.
   */
  outside?(change: C): { node: string; without: (meta: any) => unknown };
}

/** A kind's change: the one whose `kind` is or may be `K`, as an entry replaced is either of two. */
type ChangeOf<K extends PlaylistChangeKind> = PlaylistChange extends infer C ? (C extends { kind: infer CK } ? (K extends CK ? C : never) : never) : never;
type KindOf<K extends PlaylistChangeKind> = PlaylistKind<ChangeOf<K>, Extract<PlaylistRequest, { kind: K }>>;

const KINDS: { [K in PlaylistChangeKind]: KindOf<K> } = {
  createPlaylist,
  renamePlaylist,
  addEntry,
  removeEntry,
  moveEntry,
  setArrangement,
  pointEntry,
  followSong,
};

/** A change's kind. */
export const playlistKind = <C extends PlaylistChange>(change: C): PlaylistKind<C, PlaylistRequest> => KINDS[change.kind] as never;

/** A request's kind. */
export const requestKind = <R extends PlaylistRequest>(request: R): PlaylistKind<PlaylistChange, R> => KINDS[request.kind] as never;
