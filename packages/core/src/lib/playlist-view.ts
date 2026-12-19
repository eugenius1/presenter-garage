import { decodeEntry, ROOT, type PlaylistChange, type PlaylistChangeKind } from "./playlist-change";
import { playlistKind } from "./playlist-kinds";
import { cloneModel, type ModelNode, type PlaylistModel } from "./playlist-model";
import { pathOf } from "./playlist-plan";

/**
 * A planned playlist change as a person is shown it: what it does, in
 * facts a surface says in the reader's language (`playlistSaid()` in
 * `change-words.ts`), and the playlist it changes as it is and as it would
 * be, worked out at plan time from the document as read, each change after
 * the ones planned before it. Display only, never written.
 */
export interface PlaylistChangeView {
  n: number;
  kind: PlaylistChangeKind;
  /** The playlist changed, by its path; for a playlist made, the folder it is made in, empty for the top. */
  where: string;
  /** A playlist's new name, made or given. */
  name?: string;
  /** A playlist's name before a rename. */
  from?: string;
  /** The entry's name, as it is, or as added. */
  entry?: string;
  /** Its place in its playlist, from 1, as read: the place the request named, which tells apart two entries of one name whatever is left ticked before it. */
  place?: number;
  /** What the entry plays, as is and as it would be: an arrangement's name, a song's path. */
  was?: string;
  becomes?: string;
  /** For a move into another playlist, its path. */
  to?: string;
  /** The playlist's entries, or a folder's playlists, by name: as they are, and as they would be. */
  before: string[];
  after: string[];
  /** For a move into another playlist, that one's, as are and would be. */
  toBefore?: string[];
  toAfter?: string[];
}

const nameOf = (json: string): string => String(JSON.parse(json).name ?? "");

/** A playlist's entries, or a folder's playlists, by name. */
function listed(model: PlaylistModel, node: ModelNode | undefined): string[] {
  if (!node) return [];
  if (node.children) return node.children.map((child) => model.nodes.get(child)?.name ?? "");
  return (node.items ?? []).map((item) => nameOf(item.json));
}

const at = (model: PlaylistModel, uuid: string) => model.nodes.get(uuid === ROOT ? ROOT : uuid.toUpperCase());

/** Every change of a plan as shown, numbered from `first`, against the document's model as read. */
export function viewPlaylistChanges(read: PlaylistModel, changes: readonly PlaylistChange[], first: number): PlaylistChangeView[] {
  const model = cloneModel(read);
  return changes.map((change, i) => {
    const where = change.kind === "createPlaylist" ? (change.parent ?? ROOT) : change.playlist;
    const target = at(model, where);
    const path = target && target.uuid !== ROOT ? pathOf(model, target) : "";
    const before = listed(model, target);
    const into = change.kind === "moveEntry" && change.to.toUpperCase() !== change.playlist.toUpperCase() ? at(model, change.to) : undefined;
    const toBefore = into ? listed(model, into) : undefined;
    const facts: Partial<PlaylistChangeView> = {};
    // An entry already there, by its place as read, as the request named it: an earlier change left unticked must not renumber it.
    if (change.kind === "removeEntry" || change.kind === "moveEntry" || change.kind === "setArrangement" || change.kind === "pointEntry") {
      const i = (at(read, change.playlist)?.items ?? []).findIndex((item) => item.uuid === change.entry.toUpperCase());
      if (i >= 0) facts.place = i + 1;
    }
    switch (change.kind) {
      case "createPlaylist":
        facts.name = change.name;
        break;
      case "renamePlaylist":
        Object.assign(facts, { from: change.from, name: change.to });
        break;
      case "addEntry":
        Object.assign(facts, { entry: change.entry.name, becomes: change.entry.arrangement ?? change.entry.song });
        break;
      case "removeEntry":
        facts.entry = change.name;
        break;
      case "moveEntry":
        facts.entry = change.name;
        if (into) facts.to = pathOf(model, into);
        break;
      case "setArrangement":
        Object.assign(facts, { entry: change.before.name, was: change.before.arrangement, becomes: change.after.arrangement });
        break;
      case "pointEntry":
        Object.assign(facts, { entry: change.before.name || String(decodeEntry(change.before).name ?? ""), becomes: change.after.song });
        break;
    }
    playlistKind(change).expect(model, change, { own: new Map() });
    return {
      n: first + i,
      kind: change.kind,
      where: path,
      ...facts,
      before,
      after: listed(model, at(model, where)),
      ...(into && { toBefore, toAfter: listed(model, at(model, change.kind === "moveEntry" ? change.to : where)) }),
    } as PlaylistChangeView;
  });
}
