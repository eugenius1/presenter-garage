import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { LoroDoc } from "loro-crdt/base64";
import { FixError } from "@presenter-garage/core/lib/fixes";
import type { RawDoc } from "@presenter-garage/core/lib/decode";
import type { ValueEdit } from "@presenter-garage/core/lib/database-structure";
import { followedLocal } from "@presenter-garage/core/lib/playlist-kinds/follow-song";
import { checkValues } from "./loro-edit";
import { entriesPlaying, playlistTree } from "./playlists";

/**
 * A presentation of a ProPresenter 22 workspace renamed: what changes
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

/**
 * The values that give each item of the library list `root` its new path,
 * each its `url` set whole with only `RelativeFilePath.local.path` changed,
 * the segments that change in the form the old ones show
 * (`followedLocal()`), and the list's `root` as they leave it. Throws
 * `FixError("stale")` where an item is not exactly one of the list's, read
 * as a key reads it, and `documentShape` where the list is not as
 * ProPresenter 22.0.1 keeps it.
 */
export function libraryValues(root: unknown, items: readonly LibraryItemChange[]): { values: ValueEdit[]; expected: unknown } {
  const libraries = at(root, LIBRARIES);
  if (!Array.isArray(libraries)) throw new FixError("documentShape");
  const expected = structuredClone(root);
  const values: ValueEdit[] = [];
  for (const { from, to } of items) {
    const want = pathKey(shownPath(from));
    const found: { library: number; item: number; url: any }[] = [];
    libraries.forEach((library, i) => {
      const listed = at(library, ITEMS);
      if (!Array.isArray(listed)) return;
      listed.forEach((item, j) => {
        const local = at(item, ["url", "RelativeFilePath", "local", "path"]);
        if (typeof local === "string" && pathKey(local) === want) found.push({ library: i, item: j, url: (item as { url: unknown }).url });
      });
    });
    if (found.length !== 1) throw new FixError("stale");
    const [{ library, item, url }] = found;
    // Paths ProPresenter 22 writes are joined with slashes on either system: a backslash is part of a name.
    const local = followedLocal(url.RelativeFilePath.local.path, shownPath(from), shownPath(to), false);
    if (local === undefined) throw new FixError("stale");
    const value = structuredClone(url);
    value.RelativeFilePath.local.path = local;
    const path = [...LIBRARIES, library, ...ITEMS, item];
    values.push({ path, key: "url", value });
    (at(expected, path) as { url: unknown }).url = value;
  }
  return { values, expected };
}

/**
 * Guard 4 for the library list: decoded afresh, it is the list as read with
 * exactly the planned paths set, every other item and library as it was,
 * and each value set a plain value of the kinds it replaced (`checkValues()`).
 * Throws `FixError("verifyFailed")` otherwise.
 */
export function checkLibrary(doc: LoroDoc, values: readonly ValueEdit[], expected: unknown): void {
  if (!isDeepStrictEqual((doc.toJSON() as { root?: unknown }).root, expected)) throw new FixError("verifyFailed");
  checkValues(doc, values);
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
