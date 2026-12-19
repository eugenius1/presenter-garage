import { createHash } from "node:crypto";
import { LoroDoc } from "loro-crdt/base64";
import { ROOT, type PlaylistChange } from "@presenter-garage/core/lib/playlist-change";
import { playlistKind, type Made } from "@presenter-garage/core/lib/playlist-kinds";
import { checkPlaylistDocument, TREE, treeOf as nodesOf, type LoroStage, type MediaBinEntry, type PlaylistLoroContext } from "@presenter-garage/core/lib/playlist-database";
import { uuidsIn } from "@presenter-garage/core/lib/playlists";
import { checkCopies, checkValues, editDocument, treeOf, type CommitOptions } from "./loro-edit";
import { readKinds, scoped, track, typedSpelling, type TypedNode } from "./loro-kinds";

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

/** A media bin's entries a plan's media entries are put in from, by uuid upper-cased, as `mediaBinEntries()` reads them. */
export type MediaBin = ReadonlyMap<string, MediaBinEntry>;

/** The media bin entries the changes put in a playlist, by uuid as planned: what is read from the workspace's `PlaylistMedia` document. */
export const mediaWanted = (changes: readonly PlaylistChange[]): string[] => changes.flatMap((change) => (change.kind === "addEntry" && change.media ? [change.media.uuid] : []));

/**
 * The entries `uuids` name of a `PlaylistMedia` snapshot, each as the
 * document holds it: its map's JSON, the map with every container and
 * number of its kind (`readKinds()`), and that typed map's hash. One the
 * document does not hold is left out, which makes the change putting it in
 * `stale`.
 */
export function mediaBinEntries(snapshot: Uint8Array, uuids: readonly string[]): Map<string, MediaBinEntry> {
  const doc = new LoroDoc();
  try {
    doc.import(snapshot);
    const root = (doc.toJSON() as { root?: unknown }).root;
    const { byUuid } = nodesOf(root);
    const held = uuidsIn(root);
    const out = new Map<string, MediaBinEntry>();
    for (const uuid of uuids) {
      const node = uuid.toUpperCase() === ROOT ? undefined : byUuid.get(up(uuid));
      if (!node) continue;
      const typed = scoped(() => readKinds(doc, [track(treeOf(doc, TREE).node(node.id).data)])[0]);
      out.set(up(uuid), { meta: node.meta, typed, hash: createHash("sha256").update(typedSpelling(typed)).digest("hex"), uuids: held });
    }
    return out;
  } finally {
    doc.free();
  }
}

/**
 * The changes with each media entry's `hash` that of its media bin entry as
 * `bin` holds it, read when the plan is made: what `prepare()` holds the
 * entry read again inside the lock to. One `bin` lacks is left without, and
 * is refused as `stale`.
 */
export function withMediaHashes(changes: readonly PlaylistChange[], bin: MediaBin): PlaylistChange[] {
  return changes.map((change) => {
    const hash = change.kind === "addEntry" && change.media ? bin.get(up(change.media.uuid))?.hash : undefined;
    return change.kind === "addEntry" && change.media && hash ? { ...change, media: { ...change.media, hash } } : change;
  });
}

/**
 * The changes with each header's `templateHash` that of its template as the
 * library `snapshot` holds it, read when the plan is made: what the write
 * holds the node it copies to, inside the lock. One the library lacks is
 * left without, and is refused as `stale`.
 */
export function withTemplateHashes(changes: readonly PlaylistChange[], snapshot: Uint8Array): PlaylistChange[] {
  if (!changes.some((change) => change.kind === "addEntry" && change.template)) return [...changes];
  const doc = new LoroDoc();
  try {
    doc.import(snapshot);
    const { byUuid } = nodesOf((doc.toJSON() as { root?: unknown }).root);
    return changes.map((change) => {
      const node = change.kind === "addEntry" && change.template ? byUuid.get(up(change.template)) : undefined;
      if (!node || change.kind !== "addEntry") return change;
      const typed = scoped(() => readKinds(doc, [track(treeOf(doc, TREE).node(node.id).data)])[0]);
      return { ...change, templateHash: createHash("sha256").update(typedSpelling(typed)).digest("hex") };
    });
  } finally {
    doc.free();
  }
}

/** The changes made in `doc`, in order, each committed. Throws `FixError` for one the document cannot take. */
export function editPlaylists(doc: LoroDoc, changes: readonly PlaylistChange[], commit: CommitOptions, media?: MediaBin): PlaylistEdited {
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
      typedHash(id) {
        return createHash("sha256").update(typedSpelling(this.typed(id)!)).digest("hex");
      },
      media: (uuid) => media?.get(up(uuid)),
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
export function rehearsePlaylists(snapshot: Uint8Array, before: unknown, changes: readonly PlaylistChange[], media?: MediaBin): void {
  const doc = new LoroDoc();
  const again = new LoroDoc();
  try {
    doc.import(snapshot);
    const edited = editPlaylists(doc, changes, {}, media);
    again.import(doc.export({ mode: "snapshot" }));
    checkPlaylistWrite(again, before, changes, edited);
  } finally {
    doc.free();
    again.free();
  }
}
