import { LoroDoc } from "loro-crdt/base64";
import { ROOT, type PlaylistChange } from "@presenter-garage/core/lib/playlist-change";
import { playlistKind, type Made } from "@presenter-garage/core/lib/playlist-kinds";
import { checkPlaylistDocument, TREE, treeOf as nodesOf, type LoroStage, type PlaylistLoroContext } from "@presenter-garage/core/lib/playlist-database";
import { checkCopies, checkValues, editDocument, treeOf, type CommitOptions } from "./loro-edit";
import { readKinds, scoped, track, type TypedNode } from "./loro-kinds";

/**
 * Playlist changes made in a ProPresenter 22 workspace's playlist library,
 * one after another, each against the document as the ones before it leave
 * it: a playlist made by one is where a later one puts an entry, and the
 * node Loro gives it is known only once it is made. Each change is its own
 * commit, all by the one peer the write was given. The checks are guard
 * 4's: `checkPlaylistWrite()`. docs/adr/0006-playlist-edits.md.
 */

const up = (uuid: string) => uuid.toUpperCase();

/** What was made: each stage as written, and what the copies hold. */
export interface PlaylistEdited {
  stages: LoroStage[];
  made: Made;
}

/** The changes made in `doc`, in order, each committed. Throws `FixError` for one the document cannot take. */
export function editPlaylists(doc: LoroDoc, changes: readonly PlaylistChange[], commit: CommitOptions): PlaylistEdited {
  // A copy is never taken from a node the plan takes away or changes: it is read back against its original.
  const avoid = new Set(changes.flatMap((change) => playlistKind(change).owns(change)).map(up));
  const made: Made = { own: new Map() };
  const stages: LoroStage[] = [];
  for (const change of changes) {
    const root = (doc.toJSON() as { root?: unknown }).root;
    const tree = nodesOf(root);
    const kinds = new Map<string, TypedNode>();
    const at: PlaylistLoroContext = {
      node: (uuid) => tree.byUuid.get(uuid === ROOT ? ROOT : up(uuid)),
      nodes: tree.nodes,
      typed(id) {
        let typed = kinds.get(id);
        if (!typed) kinds.set(id, (typed = readKinds(doc, [track(treeOf(doc, TREE).node(id).data)])[0]));
        return typed;
      },
      avoid,
    };
    // Every handle the change's kind takes, through `typed()`, freed once its stage is made: the stage holds none.
    const stage = scoped(() => playlistKind(change).toLoro(change, at));
    editDocument(doc, { boxes: [], values: stage.values, ops: stage.ops }, commit);
    if (stage.own) made.own.set(stage.own[0], stage.own[1]);
    stages.push(stage);
  }
  return { stages, made };
}

/**
 * Guard 4 on a playlist library written, decoded afresh: everything the
 * conversion reads holds exactly the changes (`checkPlaylistDocument()`),
 * every node no change names is its map as read, every value set is a
 * plain value, and every copy holds its original's values as planned, of
 * the same kinds. Throws `FixError`.
 */
export function checkPlaylistWrite(doc: LoroDoc, before: unknown, changes: readonly PlaylistChange[], edited: PlaylistEdited): void {
  const after = (doc.toJSON() as { root?: unknown }).root;
  checkPlaylistDocument(before, after, changes, edited.made);
  // In the rehearsal and in the write's read-back alike, every handle the checks take is freed as they end.
  scoped(() => {
    for (const stage of edited.stages) {
      checkValues(doc, stage.values);
      checkCopies(doc, stage.ops);
    }
  });
}


/**
 * The changes made on a copy of a snapshot in memory and checked as the
 * write checks them: for a plan, and again inside the store's lock before
 * the backup, so one the document cannot take is refused before anything
 * is written. Throws `FixError`.
 */
export function rehearsePlaylists(snapshot: Uint8Array, before: unknown, changes: readonly PlaylistChange[]): void {
  const doc = new LoroDoc();
  const again = new LoroDoc();
  try {
    doc.import(snapshot);
    const edited = editPlaylists(doc, changes, {});
    again.import(doc.export({ mode: "snapshot" }));
    checkPlaylistWrite(again, before, changes, edited);
  } finally {
    doc.free();
    again.free();
  }
}
