import { checkFidelity, decodeDocument, encodeDocument, type RawDoc } from "./decode";
import { FixError } from "./fixes";
import { rawItems } from "./model";
import { OperationError } from "./operations";
import { PlaylistError, ROOT, type PlaylistChange, type PlaylistRequest } from "./playlist-change";
import { playlistKind, requestKind, type PlaylistResolveContext } from "./playlist-kinds";
import { cloneModel, fingerprint, linkedAbove, modelDifference, playlistModel, type ModelNode, type PlaylistModel } from "./playlist-model";
import { expectPlaylists } from "./playlist-database";
import { rawNode, sameName, up } from "./playlist-kinds/shared";
import type { ShowLocation } from "./playlists";

/**
 * Playlist changes planned against a document, and, in a `.pro` workspace,
 * written into it. Each request is resolved by its kind against the
 * document as the requests before it leave it, every playlist and entry
 * named by uuid from then on; a request that cannot be planned refuses the
 * plan. docs/adr/0006-playlist-edits.md.
 */

export interface PlaylistPlanInput {
  /** Where ProPresenter's own folder is: a song's entry is refused without it. */
  location?: ShowLocation;
  /** The entries, by uuid upper-cased, whose song is gone. */
  missing: ReadonlySet<string>;
  /**
   * The playlists are a ProPresenter 22 workspace's, which keeps an entry's
   * arrangement by its uuid alone, its name "", as ProPresenter 22.0.1 writes
   * it: an entry is planned so (`arrangedAs()`).
   */
  workspace?: true;
}

/** What an entry may be named by, as `read_playlists` names it. */
export function entryNames(item: any): string[] {
  const action = item?.cue?.actions?.[0];
  const url: string = action?.media?.element?.url?.absolute_string ?? action?.media?.element?.url?.local?.path ?? "";
  const file = decoded(url.split(/[\\/]/).pop() ?? "");
  return [item?.name, item?.cue?.name, action?.name, file].filter((n): n is string => typeof n === "string" && n !== "");
}

/**
 * Whether an entry goes by `name`, as a person or a model would type it: a
 * Mac writes a name in the file name's decomposed form (`e` and an accent),
 * which reads the same as, and is rarely echoed back as, the composed one.
 */
export const entryNamed = (item: any, name: string): boolean => entryNames(item).some((n) => n.normalize("NFC") === name.normalize("NFC"));

/** A name with its URL escapes undone, or as it is where they do not parse: a local path may hold a plain `%`. */
function decoded(name: string): string {
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

/** Every node's ` / ` path, the top node's own name left out, as `read_playlists` gives it. */
export function pathOf(model: PlaylistModel, node: ModelNode): string {
  const names: string[] = [];
  for (let at: ModelNode | undefined = node; at && at.uuid !== ROOT; at = at.parent !== undefined ? model.nodes.get(at.parent) : undefined) names.unshift(at.name);
  return names.join(" / ");
}

/**
 * A playlist or folder by its uuid, or by its ` / ` path as read, exactly
 * or else alike as a person reads it (case, composed or not), which a
 * rename earlier in the plan does not change; one made here, by the path
 * it is made at. Refused when there is none, or two.
 */
export function findPlaylist(read: PlaylistModel, now: PlaylistModel, ref: string, request: PlaylistRequest): ModelNode {
  const byUuid = ref !== ROOT ? now.nodes.get(up(ref)) : undefined;
  if (byUuid) return byUuid;
  const among = (model: PlaylistModel, nodes: ModelNode[]) => {
    const exact = nodes.filter((node) => pathOf(model, node) === ref);
    return exact.length > 0 ? exact : nodes.filter((node) => sameName(pathOf(model, node), ref));
  };
  let found = among(read, [...read.nodes.values()].filter((node) => node.uuid !== ROOT && now.nodes.has(node.uuid)));
  if (found.length === 0) found = among(now, [...now.nodes.values()].filter((node) => !read.nodes.has(node.uuid)));
  found = found.map((node) => now.nodes.get(node.uuid)!);
  if (found.length === 0) throw new PlaylistError("noPlaylist", request);
  if (found.length > 1) throw new PlaylistError("twoPlaylists", request);
  return found[0];
}

/** The changes a document's playlists would take for these requests: each refused one throws `PlaylistError`. */
export function planPlaylistChanges(doc: RawDoc, requests: readonly PlaylistRequest[], input: PlaylistPlanInput): PlaylistChange[] {
  const read = playlistModel(doc);
  const now = cloneModel(read);
  // An entry changed by one request, or one that a new or moved entry goes before, is named by no other.
  const changed = new Set<string>();
  const anchors = new Set<string>();

  const ctx: PlaylistResolveContext = {
    doc,
    read,
    now,
    location: input.location,
    missing: input.missing,
    ...(input.workspace && { workspace: true as const }),
    changed,
    playlist: (ref, request) => findPlaylist(read, now, ref, request),
    entry(playlist, at, name, request) {
      const was = read.nodes.get(playlist.uuid);
      if (!was) throw new PlaylistError("createdHere", request);
      const items = rawItems(rawNode(doc, playlist.uuid));
      if (!Number.isInteger(at) || at < 0 || at >= items.length) throw new PlaylistError("noEntry", request);
      const item = items[at];
      if (!entryNamed(item, name) && !(name === "" && entryNames(item).length === 0)) throw new PlaylistError("entryChanged", request);
      const uuid = up(String(item.uuid?.string ?? ""));
      if (uuid === "" || changed.has(uuid) || anchors.has(uuid)) throw new PlaylistError("twice", request);
      // Still where it was in the plan so far: not taken out by an earlier request.
      if (!(now.nodes.get(playlist.uuid)?.items ?? []).some((entry) => entry.uuid === uuid)) throw new PlaylistError("twice", request);
      changed.add(uuid);
      return { uuid: item.uuid.string, item };
    },
    before(playlist, at, request) {
      if (at === undefined) return undefined;
      const was = read.nodes.get(playlist.uuid);
      const items = was ? rawItems(rawNode(doc, playlist.uuid)) : [];
      if (!Number.isInteger(at) || at < 0 || at > items.length) throw new PlaylistError("noEntry", request);
      if (at === items.length) return undefined;
      const uuid = up(String(items[at].uuid?.string ?? ""));
      if (uuid === "" || changed.has(uuid)) throw new PlaylistError("twice", request);
      anchors.add(uuid);
      return items[at].uuid.string;
    },
  };

  // Playlists are made first, so a request can name one by the path it is made at.
  const ordered = [...requests.filter((r) => r.kind === "createPlaylist"), ...requests.filter((r) => r.kind !== "createPlaylist")];
  const changes: PlaylistChange[] = [];
  for (const request of ordered) {
    const change = requestKind(request).resolve(request, ctx);
    playlistKind(change).expect(now, change, { own: new Map() });
    changes.push(change);
  }
  return changes;
}

/** The playlists, by uuid upper-cased, that a change touches and the document held when it was planned. */
export function touchedAsRead(changes: readonly PlaylistChange[], read: PlaylistModel): string[] {
  const out = new Set<string>();
  for (const change of changes) for (const uuid of playlistKind(change).touches(change)) if (read.nodes.has(uuid === ROOT ? ROOT : up(uuid))) out.add(uuid === ROOT ? ROOT : up(uuid));
  return [...out];
}

/** What the person saw of each playlist the changes touch, hashed: what must still hold when they are written. */
export function seenOf(model: PlaylistModel, changes: readonly PlaylistChange[], hash: (text: string) => string): Record<string, string> {
  return Object.fromEntries(touchedAsRead(changes, model).map((uuid) => [uuid, hash(fingerprint(model, uuid)!)]));
}

/** The name a change gives a playlist, and the folder it is given in, by uuid or `ROOT`. */
function named(change: PlaylistChange): { folder: string; name: string } | undefined {
  if (change.kind === "createPlaylist") return { folder: change.parent === undefined ? ROOT : up(change.parent), name: change.name };
  if (change.kind === "renamePlaylist") return { folder: change.folder === ROOT ? ROOT : up(change.folder), name: change.to };
  return undefined;
}

/**
 * For each change, by its place in the list, the places of the earlier
 * changes it cannot be written without: the creation of the playlist it
 * goes into, and every rename that frees the name it gives a playlist
 * beside it (A to C, then B to A). A change one of whose needs is left
 * unticked, or left out itself, is left out too (`needsChange`) by
 * whoever knows the whole plan.
 */
export function playlistNeeds(changes: readonly PlaylistChange[]): Map<number, number[]> {
  const creates = new Map<string, number>();
  changes.forEach((change, i) => {
    if (change.kind === "createPlaylist") creates.set(up(change.uuid), i);
  });
  const out = new Map<number, number[]>();
  changes.forEach((change, i) => {
    const needs = new Set<number>();
    for (const uuid of playlistKind(change).touches(change)) {
      const create = creates.get(up(uuid));
      if (create !== undefined && create !== i) needs.add(create);
    }
    const name = named(change);
    if (name) {
      changes.slice(0, i).forEach((earlier, j) => {
        if (earlier.kind === "renamePlaylist" && named(earlier)!.folder === name.folder && sameName(earlier.from, name.name)) needs.add(j);
      });
    }
    if (needs.size > 0) out.set(i, [...needs].sort((a, b) => a - b));
  });
  return out;
}

/**
 * Whether every playlist a change touches still reads as the person saw it,
 * and none of them, nor a folder above one, has since been linked to a
 * Planning Center plan or made a smart folder: a change is never written
 * into one, however it was planned.
 */
export function stillSeen(model: PlaylistModel, changes: readonly PlaylistChange[], seen: Readonly<Record<string, string>>, hash: (text: string) => string): boolean {
  for (const change of changes) {
    for (const touched of playlistKind(change).touches(change)) {
      const uuid = touched === ROOT ? ROOT : up(touched);
      if (linkedAbove(model, uuid)) return false;
      if (!(uuid in seen)) continue;
      const now = fingerprint(model, uuid);
      if (now === undefined || hash(now) !== seen[uuid]) return false;
    }
  }
  return true;
}

/**
 * A `.pro` workspace's playlist document with the ticked changes written,
 * or a refusal (`FixError`): the four guards' first and last on the bytes
 * themselves. The document must pass the fidelity gate as read; every
 * playlist a change touches must read as the person saw it (`stale`); each
 * change is made through `operations.ts`; and the result, decoded afresh,
 * must pass the gate again and hold exactly what the changes promise, every
 * other playlist and entry and every field outside the tree as read
 * (`verifyFailed`).
 */
export function applyPlaylistChanges(bytes: Uint8Array, changes: readonly PlaylistChange[], seen: Readonly<Record<string, string>>, hash: (text: string) => string): Uint8Array {
  if (!checkFidelity(bytes).exportSafe) throw new FixError("lossy");
  const doc = decodeDocument(bytes, "presentation");
  const read = playlistModel(doc);
  if (!stillSeen(read, changes, seen, hash)) throw new FixError("stale");
  try {
    for (const change of changes) playlistKind(change).toMessage(doc, change);
  } catch (e) {
    if (e instanceof OperationError) throw new FixError("stale");
    throw e;
  }
  const out = encodeDocument(doc);
  if (!checkFidelity(out).exportSafe) throw new FixError("lossy");
  const expected = expectPlaylists(read, changes, { own: new Map() }).model;
  if (modelDifference(expected, playlistModel(decodeDocument(out, "presentation"))) !== undefined) throw new FixError("verifyFailed");
  return out;
}
