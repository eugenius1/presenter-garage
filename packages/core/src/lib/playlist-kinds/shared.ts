import { messageType, type RawDoc } from "../decode";
import { FixError } from "../fixes";
import { rawItems, walkNodes } from "../model";
import { hasLineControl } from "../rtf-edit";
import { linkedAbove, ownFields, type ModelEntry, type ModelNode, type PlaylistModel } from "../playlist-model";
import { encodeEntry, PlaylistError, ROOT, type PlannedEntry, type PlaylistRequest, type SongRef } from "../playlist-change";
import { presentationEntry, type ShowLocation } from "../playlists";
import type { PlaylistLoroContext, TreeJson } from "../playlist-database";

/** What the playlist kinds share: finding what a change names, and checking what a request asks for. */

const Playlist = messageType("rv.data.Playlist");

export const up = (uuid: string) => uuid.toUpperCase();

/** Two names alike as a person reads them: case and how accents are composed aside. */
export const sameName = (a: string, b: string) => a.normalize("NFC").toLowerCase() === b.normalize("NFC").toLowerCase();

/** A name a playlist or a header can have: some text, on one line. */
export function checkName(name: string, request: PlaylistRequest): void {
  if (name.trim() === "" || hasLineControl(name) || /[\r\n]/.test(name)) throw new PlaylistError("badName", request);
}

/** A node that holds entries, or nothing yet: not a folder. */
export function playlistOnly(node: ModelNode, model: PlaylistModel, request: PlaylistRequest): ModelNode {
  if (node.children || node.uuid === ROOT) throw new PlaylistError("notAPlaylist", request);
  if (linkedAbove(model, node.uuid)) throw new PlaylistError("linked", request);
  return node;
}

/** A playlist's own fields with another name. */
export function withName(own: string, name: string): string {
  return ownFields(Playlist.fromObject({ ...JSON.parse(own), name }));
}

/** A playlist node of a decoded document by uuid, any case; the top node for `ROOT`. */
export function rawNode(doc: RawDoc, uuid: string): any {
  const top = (doc as any).root_node;
  if (uuid === ROOT) return top;
  const node = walkNodes(top).find((n: any) => typeof n.uuid?.string === "string" && up(n.uuid.string) === up(uuid));
  if (!node) throw new FixError("stale");
  return node;
}

/** An entry's place in a decoded playlist, by uuid, any case; -1 for none. */
export const placeIn = (playlist: any, uuid: string): number => rawItems(playlist).findIndex((item: any) => typeof item.uuid?.string === "string" && up(item.uuid.string) === up(uuid));

/** A model's node by uuid, any case, or a refusal as stale. */
export function modelNode(model: PlaylistModel, uuid: string): ModelNode {
  const node = model.nodes.get(uuid === ROOT ? ROOT : up(uuid));
  if (!node) throw new FixError("stale");
  return node;
}

/** Put an entry in a model's playlist, before another or at its end. */
export function insertInModel(playlist: ModelNode, entry: ModelEntry, before: string | undefined): void {
  const items = (playlist.items ??= []);
  const at = before === undefined ? items.length : items.findIndex((item) => item.uuid === up(before));
  if (at < 0) throw new FixError("stale");
  items.splice(at, 0, entry);
}

/** Take an entry out of a model's playlist. */
export function takeFromModel(playlist: ModelNode, uuid: string): ModelEntry {
  const at = (playlist.items ?? []).findIndex((item) => item.uuid === up(uuid));
  if (at < 0) throw new FixError("stale");
  return playlist.items!.splice(at, 1)[0];
}

/** A node of the document's tree by uuid, or a refusal: the document no longer holds what the change names. */
export function loroNode(at: PlaylistLoroContext, uuid: string): TreeJson {
  const node = at.node(uuid);
  if (!node) throw new FixError("documentShape");
  return node;
}

/** An entry as a plan carries it, said for a person beside its bytes. */
export function plannedEntry(item: any, kind: PlannedEntry["kind"], song?: SongRef, arrangement?: string): PlannedEntry {
  return { kind, name: String(item.name ?? ""), ...(song ? { song: song.file } : {}), ...(song?.at !== undefined && { songAt: song.at }), ...(song && { songUuid: song.uuid }), ...(arrangement !== undefined ? { arrangement } : {}), bytes: encodeEntry(item) };
}

/**
 * The name of the arrangement an entry plays, "" for one with no name; nothing
 * where it plays the song's own, which only an arrangement uuid tells: an
 * empty `arrangement` message is none, whatever name is beside it.
 *
 * The name is the one the entry holds; where it holds none, as ProPresenter 22
 * leaves every entry it gives an arrangement (#188), the song's arrangement of
 * that uuid, in any case, names it, when the song is given; and where the
 * song has none of that uuid, the uuid itself, so an entry that plays an
 * arrangement is never said as one that plays none (`arrangementUnknown()`
 * tells that case, whatever the arrangements are named).
 */
export function playingArrangement(item: any, song?: Pick<SongRef, "arrangements">): string | undefined {
  const uuid = item.presentation?.arrangement?.string;
  if (!uuid) return undefined;
  const name = String(item.presentation.arrangement_name ?? "");
  return name || !song ? name : (arrangementNamed(song.arrangements, uuid) ?? uuid);
}

/** Whether `playingArrangement()` says an entry's arrangement by its uuid because its song has none of that uuid: it holds no name, and the lookup found nothing. */
export function arrangementUnknown(item: any, song: Pick<SongRef, "arrangements">): boolean {
  const uuid = item.presentation?.arrangement?.string;
  return !!uuid && !item.presentation.arrangement_name && arrangementNamed(song.arrangements, uuid) === undefined;
}

/** The name of a song's arrangement by its uuid, in any case; nothing where the song has none of that uuid. */
export const arrangementNamed = (arrangements: readonly { uuid: string; name: string }[], uuid: string): string | undefined =>
  arrangements.find((a) => up(a.uuid) === up(uuid))?.name;

/**
 * A song's arrangement by name: the one named exactly; else the one alike as
 * a person reads it, in any case or Unicode form (`sameName`), when exactly
 * one is. Refused when none is, and when two are named exactly so, or several
 * alike and none exactly ("Long" and "LONG" asked for as "long"): which was
 * meant is not a guess to make.
 */
export function arrangementOf(song: SongRef, name: string, request: PlaylistRequest): { uuid: string; name: string } {
  const exact = song.arrangements.filter((a) => a.name === name);
  const found = exact.length > 0 ? exact : song.arrangements.filter((a) => sameName(a.name, name));
  if (found.length > 1) throw new PlaylistError("ambiguousArrangement", request);
  if (found.length === 0) throw new PlaylistError("noArrangement", request);
  return found[0];
}

/**
 * An entry that plays a song, written as ProPresenter writes one (both its
 * paths, `presentationEntry()`), playing the arrangement named or, with
 * none, the song's own. Refused where ProPresenter's folder is not known:
 * the entry's absolute path would be a guess.
 */
export function songEntry(
  song: SongRef,
  arrangement: string | undefined,
  location: ShowLocation | undefined,
  request: PlaylistRequest,
  workspace?: boolean
): { item: any; arrangement?: string } {
  if (!location) throw new PlaylistError("noLocation", request);
  const item: any = presentationEntry({ path: song.path, location });
  if (arrangement === undefined) return { item };
  const chosen = arrangementOf(song, arrangement, request);
  arrangedAs(item.presentation, chosen, workspace);
  return { item, arrangement: chosen.name };
}

/**
 * An entry's song given an arrangement as its playlists keep one: in a
 * ProPresenter 7 library its uuid and its name, as ProPresenter 7 writes
 * them; in a ProPresenter 22 workspace its uuid alone, its name "", as
 * ProPresenter 22.0.1 writes it (the uuid written in upper case by
 * `replaced.toLoro()` and `entryMeta()`), so a name Presenter Garage wrote
 * before is taken off with it.
 */
export function arrangedAs(presentation: any, chosen: { uuid: string; name: string }, workspace?: boolean): void {
  presentation.arrangement = { string: chosen.uuid };
  presentation.arrangement_name = workspace ? "" : chosen.name;
}

/** Where a new or moved node goes in the document's tree: before the node of an entry, or at its playlist's end. */
export const beforeNode = (at: PlaylistLoroContext, before: string | undefined): string | undefined => (before === undefined ? undefined : loroNode(at, before).id);
