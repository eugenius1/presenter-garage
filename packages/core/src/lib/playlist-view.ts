import { messageType } from "./decode";
import { decodeEntry, ROOT, type PlaylistChange, type PlaylistChangeKind } from "./playlist-change";
import { playlistKind } from "./playlist-kinds";
import { cloneModel, type ModelNode, type PlaylistModel } from "./playlist-model";
import { pathOf } from "./playlist-plan";

/**
 * A planned playlist change as a person is shown it: what it does, in
 * facts a surface says in the reader's language (`playlistWords()`), and the playlist it changes as it is and as it would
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
  /** What the entry plays, as is and as it would be: an arrangement's name. */
  was?: string;
  becomes?: string;
  /** `was` is the uuid the entry holds, which names none of the song's arrangements (`arrangementUnknown()`). */
  wasUnknown?: true;
  /**
   * For a song added or an entry pointed at one: the song by its library and
   * name, which tells two songs of one name apart, and the arrangement it
   * plays, none for the song's own.
   */
  song?: { library?: string; name: string; arrangement?: string };
  /** For an entry following its song to a new path: the song as it is, by its library and name; `song` is as it would be. */
  songWas?: { library?: string; name: string };
  /** For an entry following its song renamed, where the entry is renamed with it: its name as it would be; `entry` is as it is. */
  named?: string;
  /**
   * For a header added: the header it is a copy of, by name, where the
   * document holds one, and what the copy takes from it, as written: its
   * colour, `#RRGGBB`, with its opacity where it is not whole, and its
   * actions' kinds.
   */
  header?: { template?: string; colour: string; opacity?: number; actions: string[] };
  /** For an entry following a song renamed or moved: the number of that change, with which it is chosen, having no tick box of its own. */
  follows?: number;
  /** For a move into another playlist, its path. */
  to?: string;
  /** The playlist's entries, or a folder's playlists, by name: as they are, and as they would be. */
  before: string[];
  after: string[];
  /**
   * Where the entry changed is in `before`, and in `after` (or `toAfter`), from 0: by its uuid, since two entries can
   * share a name, so that the lists can say what of it changes where its name does not.
   */
  at?: { before?: number; after?: number };
  /**
   * For an entry added or moved, the entry it goes before, by its name and its place from 1, as read: true whichever of
   * the plan's other changes are left ticked, since none changes that entry. None where it goes at the end.
   */
  goesBefore?: { entry: string; place: number };
  /** For a move into another playlist, that one's, as are and would be. */
  toBefore?: string[];
  toAfter?: string[];
}

const nameOf = (json: string): string => String(JSON.parse(json).name ?? "");

/** A song by its library and name, from its path inside the workspace: `Libraries/<library>/<name>.pro`. */
function songOf(file: string, arrangement?: string): NonNullable<PlaylistChangeView["song"]> {
  const parts = file.split("/");
  const name = parts.at(-1)!.replace(/\.pro$/i, "");
  const library = parts.length >= 3 && parts.at(-3) === "Libraries" ? parts.at(-2) : parts.length >= 2 ? parts.slice(0, -1).join("/") : undefined;
  return { ...(library ? { library } : {}), name, ...(arrangement !== undefined ? { arrangement } : {}) };
}

/** Every kind an action can be: the fields of ProPresenter's `ActionTypeData`, as an action decodes, one at most set. */
export const ACTION_KINDS: readonly string[] = (messageType("rv.data.Action") as unknown as { oneofs: Record<string, { oneof: string[] }> }).oneofs.ActionTypeData.oneof;

/** What a header added takes from its template, read from the entry as planned: what is written. */
function headerOf(read: PlaylistModel, change: Extract<PlaylistChange, { kind: "addEntry" }>): NonNullable<PlaylistChangeView["header"]> {
  const header = (decodeEntry(change.entry) as any).header ?? {};
  const channel = (v: unknown) => Math.round(Math.min(1, Math.max(0, Number(v ?? 0))) * 255).toString(16).padStart(2, "0").toUpperCase();
  const color = header.color ?? {};
  const alpha = Number(color.alpha ?? 0);
  const actions = ((header.actions ?? []) as any[]).map((action) => ACTION_KINDS.find((kind) => action[kind] != null) ?? "");
  const template = change.template && [...read.nodes.values()].flatMap((node) => node.items ?? []).find((item) => item.uuid === change.template!.toUpperCase());
  return {
    ...(template ? { template: nameOf(template.json) } : {}),
    colour: `#${channel(color.red)}${channel(color.green)}${channel(color.blue)}`,
    ...(alpha < 1 ? { opacity: Math.round(alpha * 100) } : {}),
    actions,
  };
}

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
    if (change.kind === "removeEntry" || change.kind === "moveEntry" || change.kind === "setArrangement" || change.kind === "pointEntry" || change.kind === "followSong") {
      const i = (at(read, change.playlist)?.items ?? []).findIndex((item) => item.uuid === change.entry.toUpperCase());
      if (i >= 0) facts.place = i + 1;
    }
    if ((change.kind === "addEntry" || change.kind === "moveEntry") && change.before !== undefined) {
      const next = change.before.toUpperCase();
      const items = at(read, change.kind === "moveEntry" ? change.to : change.playlist)?.items ?? [];
      const i = items.findIndex((item) => item.uuid === next);
      if (i >= 0) facts.goesBefore = { entry: nameOf(items[i].json), place: i + 1 };
    }
    switch (change.kind) {
      case "createPlaylist":
        facts.name = change.name;
        break;
      case "renamePlaylist":
        Object.assign(facts, { from: change.from, name: change.to });
        break;
      case "addEntry":
        facts.entry = change.entry.name;
        if (change.entry.kind === "presentation" && change.entry.song) facts.song = songOf(change.entry.song, change.entry.arrangement);
        if (change.entry.kind === "header") facts.header = headerOf(read, change);
        break;
      case "removeEntry":
        facts.entry = change.name;
        break;
      case "moveEntry":
        facts.entry = change.name;
        if (into) facts.to = pathOf(model, into);
        break;
      case "setArrangement":
        // Said as the uuid it holds only where the song has no arrangement of that uuid: an entry that plays one is never said as one that plays none.
        Object.assign(facts, { entry: change.before.name, was: change.before.arrangement, becomes: change.after.arrangement, ...(change.before.arrangementUnknown && { wasUnknown: true }) });
        break;
      case "pointEntry":
        facts.entry = change.before.name || String(decodeEntry(change.before).name ?? "");
        facts.song = songOf(change.after.song ?? "", change.after.arrangement);
        break;
      case "followSong":
        Object.assign(facts, {
          entry: change.before.name,
          songWas: songOf(change.before.song ?? ""),
          song: songOf(change.after.song ?? ""),
          ...(change.after.name !== change.before.name && { named: change.after.name }),
        });
        break;
    }
    const placeIn = (playlist: string): number | undefined => {
      if (!("entry" in change)) return undefined;
      const uuid = (change.kind === "addEntry" ? change.uuid : change.entry).toUpperCase();
      const i = (at(model, playlist)?.items ?? []).findIndex((item) => item.uuid === uuid);
      return i < 0 ? undefined : i;
    };
    const placeBefore = placeIn(where);
    playlistKind(change).expect(model, change, { own: new Map() });
    const placeAfter = placeIn(change.kind === "moveEntry" ? change.to : where);
    const places = { ...(placeBefore !== undefined && { before: placeBefore }), ...(placeAfter !== undefined && { after: placeAfter }) };
    return {
      n: first + i,
      kind: change.kind,
      where: path,
      ...facts,
      ...(Object.keys(places).length > 0 && { at: places }),
      before,
      after: listed(model, at(model, where)),
      ...(into && { toBefore, toAfter: listed(model, at(model, change.kind === "moveEntry" ? change.to : where)) }),
    } as PlaylistChangeView;
  });
}
