import { findNode, findParentOf, rawChildren, walkNodes } from "./model";
import { decodeAnyDocument, encodeDocument, messageType, wireCopy, type RawDoc } from "./decode";
import { stamp } from "./download";

/**
 * Edits to a playlist document: the media bin, or the presentation playlists.
 *
 * Both are one `PlaylistDocument` with the same tree, so one set of edits
 * serves both. What goes into a presentation playlist is built in
 * `playlists.ts`.
 *
 * Applied to the raw protobuf message rather than rebuilt from the normalised
 * model. The model is a lossy projection -- it captures what the interface
 * needs, not every field ProPresenter writes -- so regenerating a document from
 * it would quietly discard everything it does not model. Editing the raw
 * message in place touches only what an operation names, and leaves the rest
 * byte-identical.
 *
 * Operations carry data, never sentences: the interface renders them in the
 * reader's language.
 */

export type Operation =
  | { kind: "removeItem"; playlistUuid: string; itemUuid: string; itemName: string }
  | {
      kind: "moveItem";
      itemUuid: string;
      itemName: string;
      fromPlaylistUuid: string;
      toPlaylistUuid: string;
    }
  | {
      kind: "reorderItem";
      playlistUuid: string;
      itemUuid: string;
      itemName: string;
      /** Position within the playlist after the move, zero-based. */
      toIndex: number;
    }
  | { kind: "renameItem"; itemUuid: string; from: string; to: string }
  | { kind: "renamePlaylist"; playlistUuid: string; from: string; to: string }
  | { kind: "removePlaylist"; playlistUuid: string; playlistName: string }
  /**
   * Insert an entry taken from another document.
   *
   * Carries the raw protobuf entry rather than a description of it, because
   * anything less would mean reconstructing the entry from the model -- and the
   * model does not capture every field. The entry is deep-copied on the way in,
   * so the document it came from is not aliased into this one.
   */
  | {
      kind: "insertItem";
      playlistUuid: string;
      itemName: string;
      entry: unknown;
      /** Position to insert at, zero-based; the end when omitted. */
      index?: number;
    }
  /** Replace an entry wholesale with one from another document. */
  | { kind: "replaceItem"; playlistUuid: string; itemUuid: string; itemName: string; entry: unknown }
  /**
   * Create an empty playlist.
   *
   * `uuid` is supplied rather than generated so a merge can recreate the
   * playlist the entries came from, keeping both sides identifiable as the
   * same playlist afterwards. `parentUuid` is omitted to place it at the top
   * level.
   */
  | {
      kind: "createPlaylist";
      uuid: string;
      name: string;
      parentUuid?: string;
      /**
       * Whether this node holds media or other playlists.
       *
       * A node holds one or the other, never both -- they are branches of the
       * same oneof -- so which it will be has to be decided when it is made.
       * Creating a group as a leaf leaves it unable to take children.
       */
      holds?: "items" | "playlists";
    };

export class OperationError extends Error {
  readonly operation: Operation;

  constructor(message: string, operation: Operation) {
    super(message);
    this.name = "OperationError";
    this.operation = operation;
  }
}

/**
 * Deep-copy one entry through the wire format.
 *
 * Entries arriving from another document must not be shared by reference:
 * a later edit to either document would otherwise reach into the other.
 */
function copyEntry(entry: unknown, op: Operation): any {
  try {
    return wireCopy(messageType("rv.data.PlaylistItem"), entry);
  } catch (e) {
    throw new OperationError(`entry could not be copied: ${(e as Error).message}`, op);
  }
}

/**
 * Deep-clone a document by round-tripping it through the wire format.
 *
 * Whatever its kind: the presentation playlists are edited exactly as the
 * media bin is.
 */
function clone(doc: RawDoc): RawDoc {
  return decodeAnyDocument(encodeDocument(doc));
}

function itemsOf(node: any): any[] | undefined {
  return node.items?.items;
}

function findPlaylist(doc: RawDoc, uuid: string, op: Operation): any {
  const found = findNode(doc, uuid);
  if (!found) throw new OperationError(`no playlist with uuid ${uuid}`, op);
  return found;
}

/**
 * The items of a playlist that is about to receive one.
 *
 * A playlist that has never held anything has neither branch of its children
 * oneof set, so there is no list to push onto -- but nothing about it says it
 * is a group either, and the item is going there because it sits in that very
 * playlist on the other side. A group, which has its branch set, still refuses.
 */
function receivingItems(playlist: any, op: Operation): any[] {
  if (!playlist.items && !playlist.playlists) {
    playlist.items = messageType("rv.data.Playlist.PlaylistItems").fromObject({ items: [] });
  }
  const items = itemsOf(playlist);
  if (!items) throw new OperationError(`playlist ${playlist.name} cannot hold items`, op);
  return items;
}

function takeItem(playlist: any, itemUuid: string, op: Operation): any {
  const items = itemsOf(playlist);
  if (!items) throw new OperationError(`playlist ${playlist.name} holds no items`, op);
  const index = items.findIndex((i: any) => i.uuid?.string === itemUuid);
  if (index < 0) {
    throw new OperationError(`no item ${itemUuid} in playlist ${playlist.name}`, op);
  }
  return items.splice(index, 1)[0];
}

function applyOne(doc: RawDoc, op: Operation): void {
  switch (op.kind) {
    case "removeItem": {
      takeItem(findPlaylist(doc, op.playlistUuid, op), op.itemUuid, op);
      break;
    }

    case "moveItem": {
      const from = findPlaylist(doc, op.fromPlaylistUuid, op);
      const target = receivingItems(findPlaylist(doc, op.toPlaylistUuid, op), op);
      target.push(takeItem(from, op.itemUuid, op));
      break;
    }

    case "reorderItem": {
      const playlist = findPlaylist(doc, op.playlistUuid, op);
      const items = itemsOf(playlist);
      if (!items) throw new OperationError(`playlist ${playlist.name} holds no items`, op);
      const item = takeItem(playlist, op.itemUuid, op);
      // Clamp rather than throw: the interface computes indices from a list the
      // reader is looking at, and an off-by-one there should not lose an item.
      const at = Math.max(0, Math.min(op.toIndex, items.length));
      items.splice(at, 0, item);
      break;
    }

    case "renameItem": {
      const item = walkNodes(doc.root_node)
        .flatMap((n: any) => itemsOf(n) ?? [])
        .find((i: any) => i.uuid?.string === op.itemUuid);
      if (!item) throw new OperationError(`no item ${op.itemUuid}`, op);
      item.name = op.to;
      // The cue carries its own copy of the label; ProPresenter keeps them in
      // step, so renaming only the item would leave the file inconsistent.
      if (item.cue) item.cue.name = op.to;
      break;
    }

    case "renamePlaylist": {
      findPlaylist(doc, op.playlistUuid, op).name = op.to;
      break;
    }

    case "insertItem": {
      const items = receivingItems(findPlaylist(doc, op.playlistUuid, op), op);
      // Clamped for the same reason as a reorder.
      const at = Math.max(0, Math.min(op.index ?? items.length, items.length));
      items.splice(at, 0, copyEntry(op.entry, op));
      break;
    }

    case "replaceItem": {
      const playlist = findPlaylist(doc, op.playlistUuid, op);
      const items = itemsOf(playlist);
      if (!items) throw new OperationError(`playlist ${playlist.name} holds no items`, op);
      const index = items.findIndex((i: any) => i.uuid?.string === op.itemUuid);
      if (index < 0) {
        throw new OperationError(`no item ${op.itemUuid} in playlist ${playlist.name}`, op);
      }
      // Replace in place, so the entry keeps its position in the playlist --
      // and keep the target's identity rather than the source's.
      //
      // Entries matched across documents by media path rather than uuid (the
      // same file re-added by hand carries a fresh one) would otherwise take on
      // the source's uuid, which both breaks any later operation naming the
      // original and silently turns the entry into a different item as far as
      // every future diff is concerned.
      const replacement = copyEntry(op.entry, op);
      replacement.uuid = items[index].uuid;
      if (replacement.cue && items[index].cue) {
        replacement.cue.uuid = items[index].cue.uuid;
      }
      items[index] = replacement;
      break;
    }

    case "createPlaylist": {
      const parent = op.parentUuid
        ? findPlaylist(doc, op.parentUuid, op)
        : (doc as any).root_node;

      // A node holds either children or items, never both, so a playlist can
      // only be nested under one that is already a group.
      if (op.parentUuid && !parent.playlists) {
        throw new OperationError(`playlist ${parent.name} cannot contain playlists`, op);
      }
      if (walkNodes((doc as any).root_node).some((n: any) => n.uuid?.string === op.uuid)) {
        throw new OperationError(`a playlist with uuid ${op.uuid} already exists`, op);
      }

      const Playlist = messageType("rv.data.Playlist");
      const created = Playlist.fromObject(
        op.holds === "playlists"
          ? { uuid: { string: op.uuid }, name: op.name, playlists: { playlists: [] } }
          : { uuid: { string: op.uuid }, name: op.name, items: { items: [] } }
      );

      parent.playlists ??= { playlists: [] };
      parent.playlists.playlists.push(created);
      break;
    }

    case "removePlaylist": {
      const parent = findParentOf(doc, op.playlistUuid);
      if (!parent) throw new OperationError(`no playlist with uuid ${op.playlistUuid}`, op);
      const siblings = rawChildren(parent);
      const index = siblings.findIndex((c: any) => c.uuid?.string === op.playlistUuid);
      siblings.splice(index, 1);
      break;
    }
  }
}

/**
 * Apply operations in order, returning a new document.
 *
 * The input is never modified, so a caller can keep the original around to
 * compare against or to fall back to.
 */
export function applyOperations(doc: RawDoc, operations: Operation[]): RawDoc {
  const edited = clone(doc);
  for (const op of operations) applyOne(edited, op);
  return edited;
}

/**
 * Apply operations to a document itself, in order: for a writer that has
 * already made its own copy to edit (the presentation playlists' writer,
 * `playlist-plan.ts`), and checks what it made against a model of its own.
 */
export function applyOperationsInPlace(doc: RawDoc, operations: readonly Operation[]): void {
  for (const op of operations) applyOne(doc, op);
}

/** Apply operations and encode the result, ready to hand to the reader. */
export function exportOperations(doc: RawDoc, operations: Operation[]): Uint8Array {
  return encodeDocument(applyOperations(doc, operations));
}

/**
 * A filename for the exported file.
 *
 * ProPresenter's own file has no extension, and writing back over it is how a
 * media bin gets destroyed. Exports are always a differently-named copy, which
 * the reader moves into place themselves once they are satisfied.
 */
export function exportFilename(original: string, now = new Date()): string {
  // Local time, through the same stamp as every other download, so an export
  // and the backup taken beside it name the same minute.
  return `${original || "Media"}-edited-${stamp(now)}`;
}
