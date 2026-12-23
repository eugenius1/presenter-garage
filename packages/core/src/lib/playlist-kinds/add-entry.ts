import { messageType, wireCopy } from "../decode";
import { FixError } from "../fixes";
import { applyOperationsInPlace } from "../operations";
import { decodeEntry, PlaylistError, type EntryAdd, type PlaylistRequest } from "../playlist-change";
import { copiedFrom, entryJson, entryMeta, itemType, kindTag, TREE, type PlaylistLoroContext } from "../playlist-database";
import { playlistNodeMessage } from "../database";
import type { StructureOp } from "../database-structure";
import type { PlaylistKind } from "../playlist-kinds";
import { entryOwners, headerEntry, headerLike, mediaEntry, ownedInMap } from "../playlists";
import { rawItems, walkNodes } from "../model";
import { beforeNode, checkName, insertInModel, loroNode, modelNode, placeIn, plannedEntry, playlistOnly, rawNode, songEntry, up } from "./shared";

/**
 * An entry put in a playlist, before the one at a place or at its end: a
 * song, playing one of its arrangements or its own; a header; or media,
 * copied whole from the media bin. In ProPresenter 22 it is a copy of an
 * entry of the same kind the document holds, made to hold the new one.
 */

type Request = Extract<PlaylistRequest, { kind: "addEntry" }>;

/** The uuids an entry owns, in the order met, at every depth: what `mediaEntry()` and `headerLike()` give new ones (`entryOwners()`). */
const ownedUuids = (item: unknown): string[] => entryOwners(item).map((owner) => owner.uuid.string);

/**
 * A ProPresenter 22 media entry: the media bin's entry as the workspace's own
 * `PlaylistMedia` document holds it, never as a `.pro` file or the
 * conversion has it, which leave out its file's url and its `provider`. It
 * must still be the one planned, by the hash of the whole entry as the plan
 * read it, its file's url included, and its name and everything the
 * conversion reads of it unchanged (`stale` otherwise), and it is put in
 * whole, the uuids it owns given the plan's new ones, none of which the
 * media bin holds anywhere.
 */
function fromMediaBin(change: EntryAdd, at: PlaylistLoroContext): StructureOp {
  const found = at.media?.(change.media!.uuid);
  if (!found || !change.media!.hash || found.hash !== change.media!.hash || String(found.meta?.name ?? "") !== change.media!.name || kindTag(found.meta) !== "item" || itemType(found.meta) !== TAG.media) throw new FixError("stale");
  const renames = ownRenames(playlistNodeMessage(found.meta), found.meta, decodeEntry(change.entry));
  if (renames.some(([, now]) => found.uuids?.has(now))) throw new FixError("stale");
  const before = beforeNode(at, change.before);
  return { op: "putNode", tree: TREE, parent: loroNode(at, change.playlist).id, ...(before ? { before } : {}), node: found.typed, renames };
}

/**
 * A ProPresenter 22 header: the header the plan copied, that very node of
 * the document, put in whole under the plan's new uuids and name, as a media
 * entry is. It must still be a header holding what the plan read
 * (`stale`), and one no other change of the plan takes away or changes.
 */
function fromTemplate(change: EntryAdd, at: PlaylistLoroContext): StructureOp {
  const node = at.node(change.template!);
  if (!node || kindTag(node.meta) !== "item" || itemType(node.meta) !== TAG.header) throw new FixError("stale");
  if (at.avoid.has(up(change.template!))) throw new FixError("newContainer");
  // Copied whole as the library holds it now: it must still be the header the plan read, in anything at all.
  if (!change.templateHash || at.typedHash(node.id) !== change.templateHash) throw new FixError("stale");
  const planned = decodeEntry(change.entry) as any;
  const renames = ownRenames(playlistNodeMessage(node.meta), node.meta, planned);
  // The template's own name, as the document holds it, made the plan's: nothing else is set.
  const sets = node.meta?.name === planned.name ? [] : [{ path: [], key: "name", value: String(planned.name ?? "") }];
  const before = beforeNode(at, change.before);
  const typed = at.typed(node.id) ?? fail("stale");
  return { op: "putNode", tree: TREE, parent: loroNode(at, change.playlist).id, ...(before ? { before } : {}), node: typed, renames, ...(sets.length > 0 && { sets }) };
}

/**
 * The renames that give a copy of `source`, an entry decoded from the map
 * `meta`, the uuids `planned` owns: one new uuid for each old one, as
 * `mediaEntry()` and `headerLike()` give them, so two that held the same
 * hold the same new one. `stale` unless `planned` is `source` with those
 * uuids and its own name and nothing else; `lossy` where `meta` holds a uuid
 * the entry neither owns nor names something by (`ENTRY_REFERENCES`), or
 * names by such a field one it owns, which the renaming would change.
 */
function ownRenames(source: unknown, meta: unknown, planned: any): [string, string][] {
  const from = ownedUuids(source);
  const to = ownedUuids(planned);
  if (from.length !== to.length || from.length === 0) throw new FixError("stale");
  const renamed = new Map<string, string>();
  for (const [i, uuid] of from.entries()) {
    const was = renamed.get(up(uuid));
    if (was !== undefined && up(was) !== up(to[i])) throw new FixError("stale");
    renamed.set(up(uuid), to[i].toLowerCase());
  }
  if (new Set([...renamed.values()].map(up)).size !== renamed.size || [...renamed.values()].some((u) => renamed.has(up(u)))) throw new FixError("stale");
  // The entry as the plan was made from it, with the plan's uuids and name: anything else changed since is stale.
  if (entryJson(entryWith(source, to, String(planned.name ?? ""))) !== entryJson(planned)) throw new FixError("stale");
  const references = new Set<string>();
  for (const uuid of ownedInMap(meta, new Set(), references)) if (!renamed.has(up(uuid))) throw new FixError("lossy");
  for (const uuid of references) if (renamed.has(up(uuid))) throw new FixError("lossy");
  return [...renamed.entries()].map(([was, now]): [string, string] => [was.toLowerCase(), now]);
}

const fail = (reason: "stale"): never => {
  throw new FixError(reason);
};

/** An entry, decoded, with the uuids it owns set to `uuids`, in `ownedUuids()`' order, and named `name`. */
function entryWith(source: unknown, uuids: string[], name: string): unknown {
  // Copied through the wire, so each message keeps the type `entryOwners()` knows it by.
  const copy = wireCopy(messageType("rv.data.PlaylistItem"), source);
  entryOwners(copy).forEach((owner, i) => (owner.uuid = { string: uuids[i] }));
  copy.name = name;
  return copy;
}

/** The member of `ItemType` each kind of entry is, as a snapshot tags it. */
const TAG = { presentation: "presentation", header: "header", media: "cue" } as const;

export const addEntry: PlaylistKind<EntryAdd, Request> = {
  resolve(request, ctx) {
    const node = playlistOnly(ctx.playlist(request.playlist, request), ctx.now, request);
    const before = ctx.before(node, request.at, request);
    const source = request.source;
    let entry;
    let media: EntryAdd["media"];
    let template: any;
    if ("song" in source) {
      const { item, arrangement } = songEntry(source.song, source.arrangement, ctx.location, request, ctx.workspace);
      entry = plannedEntry(item, "presentation", source.song, arrangement);
    } else if ("header" in source) {
      checkName(source.header, request);
      // A copy of a header the document holds, its colour and actions whole, as ProPresenter keeps them, and none an earlier request
      // changes or takes out; a new one only where it holds none, in a ProPresenter 7 library alone (a ProPresenter 22 one refuses it as `noTemplate`).
      template = walkNodes(ctx.doc.root_node)
        .flatMap(rawItems)
        .find((item: any) => item?.header && item.uuid?.string && !ctx.changed.has(String(item.uuid.string).toUpperCase()));
      entry = plannedEntry(template ? headerLike(template, source.header) : headerEntry(source.header), "header");
    } else {
      let item;
      try {
        item = mediaEntry(source.media);
      } catch {
        throw new PlaylistError("notAMedia", request);
      }
      entry = { ...plannedEntry(item, "media"), name: String(item.name || source.name) };
      const bin = source.media as any;
      media = { uuid: String(bin?.uuid?.string ?? ""), name: String(bin?.name ?? "") };
    }
    return { kind: "addEntry", playlist: node.id, ...(before !== undefined ? { before } : {}), entry, uuid: decodeEntry(entry).uuid.string, ...(media && { media }), ...(template && { template: String(template.uuid.string) }) };
  },

  touches: (change) => [change.playlist],
  owns: (change) => [change.uuid],

  toMessage(doc, change) {
    const playlist = rawNode(doc, change.playlist);
    const index = change.before === undefined ? undefined : placeIn(playlist, change.before);
    if (index !== undefined && index < 0) throw new FixError("stale");
    applyOperationsInPlace(doc, [{ kind: "insertItem", playlistUuid: playlist.uuid.string, itemName: change.entry.name, entry: decodeEntry(change.entry), ...(index !== undefined ? { index } : {}) }]);
  },

  expect(model, change) {
    insertInModel(modelNode(model, change.playlist), { uuid: up(change.uuid), id: change.uuid, json: entryJson(decodeEntry(change.entry)) }, change.before);
  },

  toLoro(change, at) {
    if (change.entry.kind === "media" && change.media) return { values: [], ops: [fromMediaBin(change, at)] };
    if (change.entry.kind === "header" && change.template) return { values: [], ops: [fromTemplate(change, at)] };
    const item = decodeEntry(change.entry);
    const tag = TAG[change.entry.kind];
    const { node, sets } = copiedFrom(
      at,
      (meta) => kindTag(meta) === "item" && itemType(meta) === tag,
      (meta) => entryMeta(item, meta)
    );
    const before = beforeNode(at, change.before);
    return {
      values: [],
      ops: [{ op: "copyNode", tree: TREE, node: node.id, parent: loroNode(at, change.playlist).id, ...(before ? { before } : {}), renames: [[node.meta.uuid, change.uuid.toLowerCase()]], sets }],
    };
  },
};
