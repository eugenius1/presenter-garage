import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { LoroMap, type LoroDoc } from "loro-crdt/base64";
import { FixError } from "@presenter-garage/core/lib/fixes";
import type { RawDoc } from "@presenter-garage/core/lib/decode";
import type { StructureOp, ValueEdit } from "@presenter-garage/core/lib/database-structure";
import { followedLocal } from "@presenter-garage/core/lib/playlist-kinds/follow-song";
import { checkCopies, checkValues, containerAt } from "./loro-edit";
import { readKinds, unmarked, type TypedNode } from "./loro-kinds";
import { entriesPlaying, playlistTree } from "./playlists";

/**
 * A presentation of a ProPresenter 22 workspace renamed, or moved to
 * another library: what changes
 * besides its document, which does not (docs/propresenter-22-workspaces.md,
 * "A presentation's path"). Its row's path, `core_path` and its key; the
 * library list's item for it (`LibraryData`); and every playlist entry
 * playing it, which `followSong` changes make through the playlist
 * library's own write. Used by `stageDatabaseEdits()` alone, inside its
 * lock, which keeps the four guards: each is checked here as the store
 * holds it in that lock, and written in the same transaction as the rest
 * of the run, or not at all.
 */

type Sqlite = import("node:sqlite").DatabaseSync;

/** A path change of one row: its `core_path` as it is and as it would be, and the playlist entries, by uuid, that follow it in the same run. */
export interface PathChange {
  from: string;
  to: string;
  follows: string[];
}

/** One item of the library list whose path changes, by its row's path as it is and as it would be. */
export interface LibraryItemChange {
  from: string;
  to: string;
}

/** Why a path change was refused inside the lock, as the run reports it. */
export class PathRefused extends Error {
  readonly reason: "stale" | "nameTaken" | "inPlaylist";
  readonly detail?: string;

  constructor(reason: PathRefused["reason"], detail?: string) {
    super(detail ?? reason);
    this.reason = reason;
    this.detail = detail;
  }
}

/** A row's `core_path_key`, as ProPresenter keeps one: its path composed and in lower case, as every row of a real store holds it. */
export const pathKey = (corePath: string) => corePath.normalize("NFC").toLowerCase();

/** A presentation's row path, `<library>/<name>`, from its old-layout path in the workspace at `root`. */
export function corePathOf(root: string, file: string): string {
  return path.relative(path.join(root, "Libraries"), file).replace(/\.pro$/i, "").split(path.sep).join("/");
}

/** The old-layout path of a presentation's row, relative to ProPresenter's folder, as its library item and playlist entries name it. */
export const shownPath = (corePath: string) => `Libraries/${corePath}.pro`;

/**
 * Throws `PathRefused` unless the row at `id` is still at `change.from`,
 * no other row of the store holds `change.to` however cased or composed,
 * and no entry of the workspace's playlists plays it but those following it
 * in the same run. `playlists` are the playlist library's rows, decoded as
 * the lock holds them.
 */
export function checkPathChange(db: Sqlite, id: Uint8Array, corePath: unknown, change: PathChange, playlists: readonly RawDoc[]): void {
  if (corePath !== change.from) throw new PathRefused("stale");
  const key = pathKey(change.to);
  const rows = db.prepare("SELECT document_id, core_path, core_path_key FROM workspace_streams WHERE scope = 0").all();
  const taken = rows.find(
    (row) =>
      !Buffer.from(row.document_id as Uint8Array).equals(Buffer.from(id)) &&
      (row.core_path_key === key || (typeof row.core_path === "string" && pathKey(row.core_path) === key))
  );
  // The path the workspace holds, as a path alone: the reason's sentence is each surface's own.
  if (taken) throw new PathRefused("nameTaken", String(taken.core_path));

  const following = new Set(change.follows.map((uuid) => uuid.toUpperCase()));
  const names = new Set<string>();
  for (const decoded of playlists) {
    const tree = playlistTree((decoded as { root_node?: unknown }).root_node, undefined);
    for (const entry of entriesPlaying(decoded, tree, shownPath(change.from))) if (!following.has(entry.entry.toUpperCase())) names.add(entry.path);
  }
  // Named as the folder of `.pro` files' check names them (`notPlayed()`).
  if (names.size > 0) throw new PathRefused("inPlaylist", [...names].map((name) => `“${name}”`).join(", "));
  // An entry already naming the new path, however cased or composed, would come to play the song: refused as planning
  // refuses it, each entry named, as the folder of `.pro` files' apply names one (`notFollowed()`).
  const destined: string[] = [];
  for (const decoded of playlists) {
    const tree = playlistTree((decoded as { root_node?: unknown }).root_node, undefined);
    for (const entry of entriesPlaying(decoded, tree, shownPath(change.to), true)) {
      if (!following.has(entry.entry.toUpperCase())) destined.push(`“${entry.path}: ${entry.name} (${entry.at + 1})”`);
    }
  }
  if (destined.length > 0) throw new PathRefused("stale", destined.join(", "));
}

/** Where the library list keeps its libraries, as ProPresenter 22.0.1 holds it. */
const LIBRARIES = ["rootLibrary", "ChildType", "libraryChildren", "libraries"] as const;
/** Where a library keeps its items, from the library. */
const ITEMS = ["ChildType", "libraryItems", "items"] as const;

const at = (value: unknown, keys: readonly (string | number)[]): unknown =>
  keys.reduce<unknown>((v, key) => (v && typeof v === "object" ? (v as Record<string | number, unknown>)[key] : undefined), value);

/** What changes in the library list: each item renamed, a value set; each moved, an op taking it out and one putting it in. */
export interface LibraryEdit {
  values: ValueEdit[];
  ops: StructureOp[];
  /** The list's `root` as the edit leaves it, for the read-back. */
  expected: unknown;
  /** Each value set, where it is once the ops have run: an item moved out of a library before it moves it up. `values` says where it was. */
  readBack: ValueEdit[];
}

/** The old-layout path of a library, as its own `url` in the library list names it: `Libraries/<library>`, with no extension. */
const libraryPath = (library: string) => `Libraries/${library}`;
/** Where a library's own path is, or an item's: in its `url`, a plain value. */
const URL_PATH = ["url", "RelativeFilePath", "local", "path"];

/** Whether an item's change takes it to another library, its row path's first segment, read as a key reads it. */
export const isMove = ({ from, to }: LibraryItemChange) => pathKey(from.split("/")[0]) !== pathKey(to.split("/")[0]);

/**
 * The libraries the library list `root` holds, by name as each library's
 * own `url` spells it (`Libraries/<library>`), in the list's order. Throws
 * `FixError("documentShape")` where the list, or a library's path, is not
 * as ProPresenter 22.0.1 keeps it.
 */
export function librariesListed(root: unknown): string[] {
  const libraries = at(root, LIBRARIES);
  if (!Array.isArray(libraries)) throw new FixError("documentShape");
  return libraries.map((library) => {
    const own = at(library, URL_PATH);
    const parts = typeof own === "string" ? own.split("/") : [];
    if (parts.length !== 2 || parts[0] !== "Libraries" || parts[1] === "") throw new FixError("documentShape");
    return parts[1];
  });
}


/**
 * The library list `doc` (its `root` as read, `root`) changed to give each
 * item its new path. An item renamed keeps its place: its `url` is set
 * whole with only `RelativeFilePath.local.path` changed, the segments that
 * change in the form the old ones show (`followedLocal()`). An item moved
 * to another library is taken out of its own (`deleteHolding`) and a new
 * map holding only its `url`, so changed, put at the end of the other's
 * `items` (`put`, through Loro's JSON form, every number of the kind the old
 * one held), as ProPresenter 22.0.1 moves one: its path that library's own,
 * spelled as the library spells it, as the row's path takes it
 * (`librariesListed()`), then its file name as it was. Throws `FixError("stale")`
 * where an item is not exactly one of the list's, read as a key reads it,
 * or is not in the library its path names, or the library it goes to is
 * not exactly one of the list's; `PathRefused("stale")`, naming it, where
 * that library is no longer spelled as the move's path spells it; `PathRefused("nameTaken")`, naming it,
 * where the library it would be in already holds an item at its new path,
 * or another change of `items` gives one that path, read as a key reads it, which no row's check sees where its song's row
 * has gone; and `documentShape` where the list, a library it names or the
 * item is not as ProPresenter 22.0.1 keeps it, a library keeping no `items`.
 */
export function libraryEdit(doc: LoroDoc, root: unknown, items: readonly LibraryItemChange[]): LibraryEdit {
  const libraries = at(root, LIBRARIES);
  if (!Array.isArray(libraries)) throw new FixError("documentShape");
  const expected = structuredClone(root);
  const listed = (json: unknown, library: number) => at(json, [...LIBRARIES, library, ...ITEMS]) as unknown[];
  // The one library of the list at `name`'s path, read as a key reads it, and only then its `items`: two libraries of
  // one name are refused whether or not either keeps a list, and the one found keeping none is not as ProPresenter keeps it.
  const libraryAt = (name: string) => {
    const want = pathKey(libraryPath(name));
    const found = libraries.flatMap((library, i) => {
      const own = at(library, URL_PATH);
      return typeof own === "string" && pathKey(own) === want ? [i] : [];
    });
    if (found.length !== 1) throw new FixError("stale");
    if (!Array.isArray(at(libraries[found[0]], ITEMS))) throw new FixError("documentShape");
    return found[0];
  };
  // An item of a library already at `path`, read as a key reads it, but `except`: one left by a song whose row has gone
  // (deleted, or synced away) is seen by no row's check, and a second item at the path lists the song twice.
  // And none another change of the same edit gives already, which the list as read cannot show: two songs of one name
  // moved into one library. Planning refuses that across the plan (`checkRenames()`); this holds it in the lock too.
  const given = new Map<string, string>();
  const holding = (library: number, path: string, except?: number) => {
    const taken = listed(root, library).find((item, j) => j !== except && typeof at(item, URL_PATH) === "string" && pathKey(at(item, URL_PATH) as string) === pathKey(path));
    if (taken) throw new PathRefused("nameTaken", at(taken, URL_PATH) as string);
    const before = given.get(pathKey(path));
    if (before !== undefined) throw new PathRefused("nameTaken", before);
    given.set(pathKey(path), path);
  };

  const values: ValueEdit[] = [];
  const moves: { library: number; item: number; local: string; into: number; url: TypedNode }[] = [];
  for (const { from, to } of items) {
    const want = pathKey(shownPath(from));
    const found: { library: number; item: number; url: any }[] = [];
    libraries.forEach((library, i) => {
      const inIt = at(library, ITEMS);
      if (!Array.isArray(inIt)) return;
      inIt.forEach((item, j) => {
        const local = at(item, URL_PATH);
        if (typeof local === "string" && pathKey(local) === want) found.push({ library: i, item: j, url: (item as { url: unknown }).url });
      });
    });
    if (found.length !== 1) throw new FixError("stale");
    const [{ library, item, url }] = found;
    // Paths ProPresenter 22 writes are joined with slashes on either system: a backslash is part of a name.
    const local = followedLocal(url.RelativeFilePath.local.path, shownPath(from), shownPath(to), false);
    if (local === undefined) throw new FixError("stale");
    const [fromLibrary, ...fromName] = from.split("/");
    const [toLibrary, ...toName] = to.split("/");
    if (!isMove({ from, to })) {
      holding(library, local, item);
      const value = structuredClone(url);
      value.RelativeFilePath.local.path = local;
      values.push({ path: [...LIBRARIES, library, ...ITEMS, item], key: "url", value });
      continue;
    }
    // A move: straight inside a library, under the same name, from the library the item is in.
    if (fromName.length !== 1 || toName.length !== 1 || fromName[0] !== toName[0]) throw new FixError("documentShape");
    if (libraryAt(fromLibrary) !== library) throw new FixError("stale");
    // A map holding its `url` alone, as ProPresenter keeps every item and puts in a moved one: anything else it held would be lost.
    const map = containerAt(doc, [...LIBRARIES, library, ...ITEMS, item]);
    if (!(map instanceof LoroMap) || !isDeepStrictEqual(Object.keys(listed(root, library)[item] as object), ["url"])) throw new FixError("documentShape");
    const [kinds] = readKinds(doc, [map]);
    const urlNode = kinds.type === "Map" ? (kinds.value as Record<string, TypedNode>).url : undefined;
    if (urlNode?.type !== "Value") throw new FixError("documentShape");
    const into = libraryAt(toLibrary);
    // The row's new path takes the library as the plan read it spelled: one spelled otherwise since would leave the row
    // and the item apart, so the plan no longer says what is there.
    const spelled = at(libraries[into], URL_PATH) as string;
    if (spelled !== libraryPath(toLibrary)) throw new PathRefused("stale", spelled);
    const value = structuredClone(urlNode.value) as any;
    // Under the library's own path as it spells it, as the row's path takes it: the old library's form says nothing of the new one's.
    value.RelativeFilePath.local.path = `${libraryPath(toLibrary)}/${url.RelativeFilePath.local.path.split("/").at(-1)}`;
    holding(into, value.RelativeFilePath.local.path);
    moves.push({ library, item, local: url.RelativeFilePath.local.path, into, url: { type: "Value", value } });
  }

  // The values first, as `editDocument()` sets them, at the places the items have before any is taken out.
  for (const { path: p, value } of values) (at(expected, p as (string | number)[]) as { url: unknown }).url = value;
  const gone = moves.map(({ library, item }) => listed(expected, library)[item]);
  const ops: StructureOp[] = moves.map(({ library, local }) => ({
    op: "deleteHolding",
    path: [...LIBRARIES, library, ...ITEMS.slice(0, -1)],
    key: ITEMS[ITEMS.length - 1],
    holding: URL_PATH,
    value: local,
  }));
  moves.forEach(({ library }, i) => {
    const list = listed(expected, library);
    list.splice(list.indexOf(gone[i]), 1);
  });
  for (const { into, url } of moves) {
    const list = listed(expected, into);
    ops.push({ op: "put", path: [...LIBRARIES, into, ...ITEMS], key: list.length, node: { type: "Map", value: { url } } });
    list.push({ url: unmarked(url.value as never) });
  }
  // Each value set read back where its item is now.
  const readBack = values.map((v) => {
    const library = v.path[LIBRARIES.length] as number;
    const item = v.path[v.path.length - 1] as number;
    const before = moves.filter((m) => m.library === library && m.item < item).length;
    return { ...v, path: [...v.path.slice(0, -1), item - before] };
  });
  return { values, ops, expected, readBack };
}

/**
 * Guard 4 for the library list: decoded afresh, it is the list as read with
 * exactly the planned paths set, the items moved taken out and put at the
 * end of their new library's, every other item and library as it was; each
 * value set a plain value of the kinds it replaced (`checkValues()`), and
 * each item put in holding its `url` as a plain value of the kinds the old
 * one held (`checkCopies()`). Throws `FixError("verifyFailed")` otherwise.
 */
export function checkLibrary(doc: LoroDoc, edit: LibraryEdit): void {
  if (!isDeepStrictEqual((doc.toJSON() as { root?: unknown }).root, edit.expected)) throw new FixError("verifyFailed");
  // Each read where its item is now, against what it replaced where the item was before.
  checkValues(doc, edit.readBack, edit.values.map(({ path }) => path));
  checkCopies(doc, edit.ops);
}

/**
 * Replace a row's path, `core_path` and its key, and its `updated_at_ms`,
 * as ProPresenter does when it renames a presentation itself, nothing else
 * of it, its snapshot included: only while it is still the row the run
 * read, at its old path. Then read it back on the same connection. Throws
 * `PathRefused("stale")` where it is no longer that row, and returns false
 * where it does not read back as written.
 */
export function writePath(db: Sqlite, id: Uint8Array, sha: Uint8Array, change: PathChange, now: number): boolean {
  const changed = db
    .prepare("UPDATE workspace_streams SET core_path = ?, core_path_key = ?, updated_at_ms = ? WHERE document_id = ? AND scope = 0 AND sha256 = ? AND core_path = ?")
    .run(change.to, pathKey(change.to), now, id, sha, change.from).changes;
  if (Number(changed) !== 1) throw new PathRefused("stale");
  return pathReadsBack(db, id, sha, change);
}

/** Whether the row at `id` holds the new path and its key, and is otherwise the row as read, by its snapshot's hash. */
export function pathReadsBack(db: Sqlite, id: Uint8Array, sha: Uint8Array, change: PathChange): boolean {
  const back = db.prepare("SELECT core_path, core_path_key, sha256 FROM workspace_streams WHERE document_id = ? AND scope = 0").get(id);
  return !!back && back.core_path === change.to && back.core_path_key === pathKey(change.to) && Buffer.from(back.sha256 as Uint8Array).equals(Buffer.from(sha));
}
