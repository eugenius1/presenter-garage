// Kept whole: one job, a ProPresenter 22 workspace read as the folder of files
// it replaced. Finding the store, giving each document its old path and
// converting it back are steps of that one read, and nothing else uses them.

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { LoroDoc } from "loro-crdt/base64";
import {
  groupsFromDatabase,
  macrosFromDatabase,
  playlistDocumentFromDatabase,
  presentationFromDatabase,
  themeFromDatabase,
  type Converted,
} from "@presenter-garage/core/lib/database";
import { isInside, UserError, type FoundFile, type FoundTheme } from "./paths";
import { formShown } from "@presenter-garage/core/lib/edit-kinds/rename-presentation";
import { historyOf, type DocumentChange } from "./database-history";

/**
 * A ProPresenter 22 workspace on disk, read as though it were the folder of
 * files it replaced.
 *
 * From version 22 a workspace has no `.pro` files and no `Playlists/Library`:
 * every document is a row of `DocumentStore/workspace-v1.sqlite3`, holding a
 * Loro CRDT snapshot. docs/propresenter-22-workspaces.md has the layout.
 *
 * Rather than teach every tool a second way to read, each document is given
 * the path its file had in the old layout -- `Libraries/<library>/<name>.pro`,
 * `Playlists/Media`, `Themes/<name>/Theme`, `Configuration/Groups` -- and read
 * by converting its snapshot back into the bytes that file would have held. The paths are the
 * ones ProPresenter's own playlists still record for their entries, so a
 * playlist's entry opens the presentation it names with nothing translated.
 * No such file exists; `workspace.ts` asks here before it asks the disk.
 *
 * Read-only, and not only by omission: nothing here opens the database for
 * writing, and `write.ts` refuses a path inside a database outright. The
 * bytes handed out are a conversion, so writing them anywhere would not be
 * writing the document back; slide text is written into the document itself,
 * by `database-write.ts` alone. ProPresenter keeps the database open while it
 * runs; a read-only connection in WAL mode reads beside it without blocking.
 */

const STORE = path.join("DocumentStore", "workspace-v1.sqlite3");
export const REGISTRY = "registry-v1.sqlite3";

/** What the database holds for one document, without its snapshot. */
export interface StoredDocument {
  /** Absolute, in the old layout. Not a file on disk. */
  path: string;
  kind: string;
  id: Uint8Array;
  /** Of the snapshot; what a conversion is cached under. */
  sha256: string;
  /** Of the snapshot as stored. The file it stands for would be another size, known only by making it. */
  size: number;
  modified: Date;
  /** False for a document of a Cloud workspace that has not been downloaded to this computer. */
  available: boolean;
}

export { isEdit, type DocumentChange } from "./database-history";

/**
 * One spelling for a path however it was composed, cased or separated. The
 * database's own key is lower-case too, and a playlist written on Windows
 * records its entries with backslashes wherever it is read.
 */
const keyOf = (p: string) => p.normalize("NFC").toLowerCase().replaceAll("\\", "/");

/**
 * How much converted content a database keeps to hand. Enough for the whole
 * of a large workspace, whose conversions come to a third or so of its
 * snapshots, so a second search does not convert it again; a stop for one
 * that would otherwise sit in an idle server's memory without limit.
 */
const MAX_CONVERTED_BYTES = 128 * 1024 * 1024;

const FIXED_PATHS: Record<string, string> = {
  PlaylistLibrary: path.join("Playlists", "Library"),
  PlaylistMedia: path.join("Playlists", "Media"),
  PlaylistAudio: path.join("Playlists", "Audio"),
  Groups: path.join("Configuration", "Groups"),
  Macros: path.join("Configuration", "Macros"),
};

/**
 * Where a document's file was in the old layout, or nothing for a kind no
 * tool reads.
 *
 * Nothing, too, for a path that is not plainly a name inside a folder. The
 * path is a string out of a database, and one reading `../../private/Secret`
 * would otherwise be handed out as a file beside the database: a listing
 * would name it, nothing in the database would answer to it, and the read
 * would fall through to whatever is on disk there.
 */
function legacyPath(kind: string, corePath: string | null): string | undefined {
  if (FIXED_PATHS[kind]) return FIXED_PATHS[kind];
  if (!corePath) return undefined;
  const segments = corePath.split("/");
  if (segments.some((s) => s === "" || s === "." || s === ".." || s.includes("\\") || s.includes("\0"))) return undefined;
  if (kind === "Presentation") return `${path.join("Libraries", ...segments)}.pro`;
  if (kind === "Theme") return path.join("Themes", ...segments);
  return undefined;
}

/**
 * The id of the document the store open as `db` holds at an old-layout
 * path, of any kind and availability, as `find()` would tell it: for a write
 * to ask on its own connection, inside its lock, where `find()` would open
 * another. The store is read once, at the first question.
 */
export function documentIdAt(db: Sqlite, root: string): (file: string) => Uint8Array | undefined {
  let ids: Map<string, Uint8Array> | undefined;
  return (file) => {
    if (!ids) {
      ids = new Map();
      for (const row of db.prepare("SELECT document_id, kind, core_path FROM workspace_streams WHERE scope = 0").all()) {
        const relative = legacyPath(String(row.kind), row.core_path as string | null);
        if (relative === undefined) continue;
        const full = path.join(root, relative);
        // Held to the root, and the last row for a path kept, as `readList()` does.
        if (isInside(root, full) && full !== root) ids.set(keyOf(full), row.document_id as Uint8Array);
      }
    }
    return ids.get(keyOf(file));
  };
}

const CONVERT: Record<string, (root: unknown) => Converted> = {
  Presentation: presentationFromDatabase,
  Theme: themeFromDatabase,
  PlaylistLibrary: playlistDocumentFromDatabase,
  PlaylistMedia: playlistDocumentFromDatabase,
  PlaylistAudio: playlistDocumentFromDatabase,
  Groups: groupsFromDatabase,
  Macros: macrosFromDatabase,
};

type Sqlite = import("node:sqlite").DatabaseSync;

/**
 * Open a database for reading only.
 *
 * `node:sqlite` is loaded when first needed, not imported: it does not exist
 * before Node 22.5 and needs a flag until 22.13, which is the version asked
 * for, and a server started on an older Node must still read a folder of
 * `.pro` files.
 *
 * Read-only is not enough to leave the folder alone. The databases are in
 * WAL mode, and SQLite opening one read-only still creates the `-shm` and
 * `-wal` files beside it if they are not there, which on Windows they are
 * not once ProPresenter has quit: found by reading a copy and seeing two new
 * files in it. So with no write-ahead log the database is opened
 * `immutable`, which creates nothing and takes no lock, and is correct
 * because without a log the file is the whole database.
 *
 * With a log the database is not whole without it, so it has to be read:
 * ProPresenter is running, or is the macOS one, which leaves megabytes in
 * the log when it quits. An ordinary read-only connection reads beside it.
 * If nothing else has the database open that connection rebuilds the `-shm`
 * index, the one file this ever changes; it holds nothing of the workspace
 * and whatever opens the database next rebuilds it again.
 *
 * ProPresenter starting between the check and the open could give
 * an immutable reader a page mid-change; that surfaces as an error or is put
 * right by the next read, since the list is refreshed when the log appears.
 */
export async function openDatabase(file: string): Promise<Sqlite> {
  let sqlite: typeof import("node:sqlite");
  try {
    sqlite = await import("node:sqlite");
  } catch {
    throw new UserError(
      `Reading a ProPresenter 22 workspace needs Node 22.13 or later; this is ${process.version}.`
    );
  }
  try {
    if (await fs.stat(`${file}-wal`).catch(() => undefined)) return new sqlite.DatabaseSync(file, { readOnly: true });
    const url = pathToFileURL(file);
    url.searchParams.set("immutable", "1");
    try {
      return new sqlite.DatabaseSync(url, { readOnly: true });
    } catch {
      // Node takes a URL here only from 22.15. Before that the choice is
      // between leaving two empty files beside the database and not reading
      // the database at all, and a workspace that will not open helps nobody.
      return new sqlite.DatabaseSync(file, { readOnly: true });
    }
  } catch (e) {
    throw new UserError(`Could not open ${file}: ${(e as Error).message}`);
  }
}

async function withDatabase<T>(file: string, fn: (db: Sqlite) => T): Promise<T> {
  const db = await openDatabase(file);
  try {
    return fn(db);
  } catch (e) {
    if (e instanceof UserError) throw e;
    throw new UserError(`Could not read ${file}: ${(e as Error).message}`);
  } finally {
    db.close();
  }
}

/** When the database last changed: its own file, or the write-ahead log ProPresenter appends to first. */
async function stampOf(store: string): Promise<string> {
  const stats = await Promise.all([store, `${store}-wal`].map((f) => fs.stat(f).catch(() => undefined)));
  return stats.map((s) => (s ? `${s.mtimeMs}:${s.size}` : "-")).join("|");
}

export class Database {
  private documents = new Map<string, StoredDocument>();
  private folders = new Set<string>();
  private stamp = "";
  private pathForm: "NFC" | "NFD" | undefined;
  private refreshing: Promise<void> | undefined;
  /**
   * Converted bytes by snapshot hash, least recently read first, so a search
   * does not convert a document twice. Bounded by `MAX_CONVERTED_BYTES`.
   */
  private converted = new Map<string, Uint8Array>();
  private convertedBytes = 0;

  readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  /** The document database. */
  get store(): string {
    return path.join(this.root, STORE);
  }

  /**
   * Read from the document database, having checked it is the workspace's own.
   *
   * A root is the limit of what may be read, and a `DocumentStore` that is a
   * symlink would make another workspace's songs appear under this root's
   * paths. SQLite opens by path and hands back nothing to check afterwards,
   * as `readFoundFile` checks its handle, so the path is checked on both
   * sides of the read: what is left is a link swapped in and out again
   * around each of those calls.
   */
  private async withStore<T>(fn: (db: Sqlite) => T): Promise<T> {
    const refuse = async () => {
      if (!(await isOwnPath(this.store))) {
        throw new UserError(`Could not read ${this.store}: it is reached through a symlink`);
      }
    };
    await refuse();
    const result = await withDatabase(this.store, fn);
    await refuse();
    return result;
  }

  /**
   * Read the list of documents again if the database changed since it was
   * last read. ProPresenter saves as it goes, and a server that listed the
   * workspace once at start-up would answer from this morning's.
   *
   * Callers arriving while one read is under way share it: a listing asks
   * about two hundred documents at once, and each would otherwise find the
   * list out of date and read it again.
   */
  private refresh(): Promise<void> {
    this.refreshing ??= this.readList().finally(() => (this.refreshing = undefined));
    return this.refreshing;
  }

  private async readList(): Promise<void> {
    const stamp = await stampOf(this.store);
    if (stamp === this.stamp) return;
    const rows = await this.withStore((db) =>
      db
        .prepare(
          "SELECT document_id, kind, core_path, sha256, byte_count, availability, updated_at_ms " +
            "FROM workspace_streams WHERE scope = 0"
        )
        .all()
    );
    const documents = new Map<string, StoredDocument>();
    const folders = new Set<string>([keyOf(this.root)]);
    for (const row of rows) {
      const relative = legacyPath(String(row.kind), row.core_path as string | null);
      if (!relative) continue;
      const full = path.join(this.root, relative);
      // Held to the root here as well, whatever the check above let through.
      if (!isInside(this.root, full) || full === this.root) continue;
      documents.set(keyOf(full), {
        path: full,
        kind: String(row.kind),
        id: row.document_id as Uint8Array,
        sha256: hex(row.sha256),
        size: Number(row.byte_count),
        modified: new Date(Number(row.updated_at_ms)),
        available: Number(row.availability) === 0,
      });
      for (let dir = path.dirname(full); isInside(this.root, dir) && dir !== this.root; dir = path.dirname(dir)) {
        folders.add(keyOf(dir));
      }
    }
    this.documents = documents;
    this.folders = folders;
    const forms = new Set(rows.map((row) => (typeof row.core_path === "string" ? formShown(row.core_path) : undefined)).filter((form) => form !== undefined));
    this.pathForm = forms.size === 1 && !forms.has("mixed") ? ([...forms][0] as "NFC" | "NFD") : undefined;
    this.stamp = stamp;
  }

  /**
   * The Unicode form every path of the store that shows one is in, as last
   * listed; undefined where none shows one, or they differ.
   */
  async pathsForm(): Promise<"NFC" | "NFD" | undefined> {
    await this.refresh();
    return this.pathForm;
  }

  /** The document whose old-layout path this is, if there is one. */
  async find(file: string): Promise<StoredDocument | undefined> {
    await this.refresh();
    return this.documents.get(keyOf(file));
  }

  /** Whether documents sit under this folder of the old layout. */
  async hasFolder(dir: string): Promise<boolean> {
    await this.refresh();
    return this.folders.has(keyOf(dir));
  }

  /** The old-layout paths of every document of a kind at or under `dir`, in a stable order. */
  async list(kind: string, dir: string = this.root): Promise<string[]> {
    await this.refresh();
    // Compared as keys, as the folder was when it was resolved: it arrives in
    // whatever case and accent composition the caller typed.
    const under = `${keyOf(dir)}/`;
    const all = keyOf(dir) === keyOf(this.root);
    return [...this.documents.values()]
      .filter((d) => d.kind === kind && (all || keyOf(d.path).startsWith(under)))
      .map((d) => d.path)
      .sort((a, b) => a.localeCompare(b));
  }

  async themes(): Promise<FoundTheme[]> {
    // `Themes/<name>/Theme`, where a name can itself hold folders.
    return (await this.list("Theme")).map((file) => ({
      name: path.relative(path.join(this.root, "Themes"), path.dirname(file)).split(path.sep).join("/"),
      file,
    }));
  }

  /**
   * A document's size and date without reading it. The size is the stored
   * snapshot's: a listing of two hundred songs must not convert two hundred
   * songs to say how big each is. One not downloaded yet has no size but is
   * still a song the workspace holds, so it is listed, and reading it says
   * why it cannot be read.
   */
  stat(document: StoredDocument): { size: number; modified: Date } {
    return { size: document.size, modified: document.modified };
  }

  /**
   * The bytes the document's file would have held in the old layout.
   *
   * Cached under the hash stored beside the snapshot that was converted, not
   * the one the list was read with, so a document ProPresenter saved in
   * between is never kept under the hash of its earlier self.
   */
  async read(document: StoredDocument): Promise<FoundFile> {
    const file = document.path;
    if (!document.available) {
      throw new UserError(`${file}: not downloaded to this computer yet. Open the workspace in ProPresenter to sync it.`);
    }
    let bytes = document.sha256 ? this.recall(document.sha256) : undefined;
    let digest = document.sha256;
    if (!bytes) {
      const row = await this.withStore((db) =>
        db.prepare("SELECT snapshot, sha256 FROM workspace_streams WHERE document_id = ? AND scope = 0").get(document.id)
      );
      if (!row?.snapshot) throw new UserError(`Could not read ${file}: it is no longer in the workspace`);
      const sha = hex(row.sha256);
      // ProPresenter may have saved since `document` was looked up: these bytes are this row's.
      digest = sha;
      // A snapshot stored with no hash has nothing to be remembered under:
      // one entry would answer for every such document.
      const convert = () => convertSnapshot(document.kind, row.snapshot as Uint8Array, file);
      bytes = sha ? (this.recall(sha) ?? this.remember(sha, convert())) : convert();
    }
    return { bytes, size: bytes.length, modified: document.modified, converted: true, sha256: digest };
  }

  /**
   * The document as `read` gives it, with its change history: who changed
   * it and when, oldest first. Both come from one read of the snapshot, so
   * the history is that of the very song converted, not of one ProPresenter
   * saved in between.
   *
   * ProPresenter 22 keeps no edit date of its own, and the presentation it
   * converted from carries none either, so this is the only record of when a
   * song was last edited after the upgrade. Each Loro change carries the
   * peer that made it, one per computer and run, and a timestamp in seconds.
   */
  async readWithHistory(document: StoredDocument): Promise<FoundFile & { history: DocumentChange[] }> {
    const file = document.path;
    const { snapshot, sha256: sha } = await this.snapshot(document);
    const convert = () => convertSnapshot(document.kind, snapshot, file);
    const bytes = sha ? (this.recall(sha) ?? this.remember(sha, convert())) : convert();
    return { bytes, size: bytes.length, modified: document.modified, converted: true, sha256: sha, history: historyOf(snapshot, file) };
  }

  /**
   * The document's stored snapshot, whole history and all, and its hash.
   * Read only, as every read here is: what is done with it is done to a
   * copy in memory (`database-revisions.ts` checks one out at a revision).
   */
  async snapshot(document: StoredDocument): Promise<{ snapshot: Uint8Array; sha256: string }> {
    const file = document.path;
    if (!document.available) {
      throw new UserError(`${file}: not downloaded to this computer yet. Open the workspace in ProPresenter to sync it.`);
    }
    const row = await this.withStore((db) =>
      db.prepare("SELECT snapshot, sha256 FROM workspace_streams WHERE document_id = ? AND scope = 0").get(document.id)
    );
    if (!row?.snapshot) throw new UserError(`Could not read ${file}: it is no longer in the workspace`);
    return { snapshot: row.snapshot as Uint8Array, sha256: hex(row.sha256) };
  }

  private recall(sha: string): Uint8Array | undefined {
    const bytes = this.converted.get(sha);
    if (bytes) {
      // Moved to the end, where the most recently read are.
      this.converted.delete(sha);
      this.converted.set(sha, bytes);
    }
    return bytes;
  }

  private remember(sha: string, bytes: Uint8Array): Uint8Array {
    this.converted.set(sha, bytes);
    this.convertedBytes += bytes.length;
    for (const [oldest, held] of this.converted) {
      if (this.convertedBytes <= MAX_CONVERTED_BYTES || oldest === sha) break;
      this.converted.delete(oldest);
      this.convertedBytes -= held.length;
    }
    return bytes;
  }
}

/** Whether a path is its own real path: no part of it, the last included, is a symlink. */
export const isOwnPath = async (p: string) => (await fs.realpath(p).catch(() => undefined)) === p;

export const hex = (bytes: unknown) => (bytes ? Buffer.from(bytes as Uint8Array).toString("hex") : "");

/** A snapshot, as the bytes of the old file of that kind. */
export function convertSnapshot(kind: string, snapshot: Uint8Array, file: string): Uint8Array {
  const doc = new LoroDoc();
  try {
    doc.import(snapshot);
    return convertRoot(kind, (doc.toJSON() as { root?: unknown }).root, file);
  } catch (e) {
    if (e instanceof UserError) throw e;
    throw new UserError(`Could not read ${file}: ${(e as Error).message}`);
  } finally {
    doc.free();
  }
}

/**
 * A document's `root`, as Loro's JSON gives it, as the bytes of the old file
 * of that kind: the one conversion for the current state and for a state
 * checked out at an earlier revision.
 */
export function convertRoot(kind: string, root: unknown, file: string): Uint8Array {
  const convert = CONVERT[kind];
  if (!convert) throw new UserError(`Could not read ${file}: no reader for a ${kind} document`);
  try {
    const { message } = convert(root);
    return message.$type.encode(message).finish();
  } catch (e) {
    throw new UserError(`Could not read ${file}: ${(e as Error).message}`);
  }
}

const databases = new Map<string, Promise<Database | undefined>>();

/**
 * The ProPresenter 22 workspace at a folder, if it is one: a folder holding
 * the document database. `root` must already be a real path. Answered once
 * per folder; a folder does not become one while the server runs.
 */
export function databaseAt(root: string): Promise<Database | undefined> {
  let found = databases.get(root);
  if (!found) {
    const store = path.join(root, STORE);
    // Not one if its database is reached through a link: see `withStore`.
    found = Promise.all([fs.stat(store), isOwnPath(store)])
      .then(([stat, own]) => (stat.isFile() && own ? new Database(root) : undefined))
      .catch(() => undefined);
    databases.set(root, found);
  }
  return found;
}

/**
 * The workspaces directly inside a folder: what `Workspaces` itself holds.
 * That folder is the one ProPresenter's own paths and this project's README
 * name, and one level above anything that can be read.
 */
export async function workspacesIn(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  const found: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const folder = path.join(dir, entry.name);
    if ((await fs.stat(path.join(folder, STORE)).catch(() => undefined))?.isFile()) found.push(folder);
  }
  return found.sort((a, b) => a.localeCompare(b));
}

/**
 * The database a path is inside, among the folders already recognised as
 * one. A path can only have come from a listing or a lookup that started at
 * a root, and those are what recognise a database.
 */
export async function databaseOf(p: string): Promise<Database | undefined> {
  for (const [root, found] of databases) {
    if (isInside(root, p)) {
      const database = await found;
      if (database) return database;
    }
  }
  return undefined;
}

/** The document a path names in the database it is inside, with that database, if there is one. */
export async function documentAt(p: string): Promise<{ database: Database; document: StoredDocument } | undefined> {
  const database = await databaseOf(p);
  const document = await database?.find(p);
  return database && document ? { database, document } : undefined;
}

/**
 * Said where a file write is refused inside a database, so the person is
 * told what to do rather than only that it did not happen.
 */
export const DATABASE_READ_ONLY =
  "This is a ProPresenter 22 workspace, which has no files to write: its documents live in a database. " +
  "Only slide text can be changed in it, with plan_edits and apply_edits; " +
  "make any other change in ProPresenter itself.";

/**
 * Whether a database's folder carries ProPresenter Cloud's marker. The
 * registry says so too, as `cloud_uuid`; this is the half that needs no
 * registry, asked by whatever decides whether a database can be written.
 */
export const hasCloudImprint = (root: string) =>
  fs.stat(path.join(root, "imprint.cloud")).then(
    () => true,
    () => false
  );

/** Whether a path is inside a ProPresenter 22 workspace, and so is not a file that can be written. */
export async function isInDatabase(p: string): Promise<boolean> {
  return (await databaseOf(p)) !== undefined;
}

export interface RegisteredWorkspace {
  root: string;
  name: string;
  /** The one ProPresenter opens. */
  active: boolean;
  /** Synced through ProPresenter Cloud, as opposed to kept on this computer alone. */
  cloud: boolean;
  /** The format's own version, e.g. `22.9.0`, not the application's. */
  schemaVersion: string;
  /** The folder of files this workspace was made from when ProPresenter 22 first ran, which it no longer reads. */
  copiedFrom?: string;
}

/**
 * A registry `root_path` as a folder path compares: resolved, and without
 * the trailing separator ProPresenter writes in some rows (one downloaded
 * from Cloud ends in `/`, older ones do not).
 */
export const registryRoot = (rootPath: string): string => path.resolve(rootPath);

/**
 * Where ProPresenter 22 keeps its workspaces and the registry of them.
 *
 * Seen on both: `~/Library/Application Support` on macOS and `%APPDATA%`
 * (`AppData\Roaming`) on Windows, then `RenewedVision/ProPresenter/Workspaces`.
 */
export function workspacesDir(): string {
  return path.join(supportDir(), "Workspaces");
}

/** ProPresenter's own folder under the user's application support. */
export function supportDir(): string {
  const support =
    process.platform === "win32"
      ? (process.env.APPDATA ?? path.join(os.homedir(), "AppData", "Roaming"))
      : path.join(os.homedir(), "Library", "Application Support");
  return path.join(support, "RenewedVision", "ProPresenter");
}

/**
 * Where ProPresenter 20 and 21 make a new workspace: a folder of the same
 * files as ever, no longer in Documents. Named differently on each system,
 * by Renewed Vision's own note on the move.
 */
export function folderWorkspacesDir(): string {
  return path.join(supportDir(), process.platform === "win32" ? "LocalWorkspaces" : "UserWorkspaces");
}

/**
 * The workspaces ProPresenter 20 or 21 made, each a folder in the old
 * layout. Told from anything else kept there by holding `Libraries` or
 * `Playlists`. Which one ProPresenter has open is in its own record of them,
 * read by `recorded-workspaces.ts`.
 */
export async function folderWorkspaces(dir: string = folderWorkspacesDir()): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  const found: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    const folder = path.join(dir, entry.name);
    const holds = await Promise.all(
      ["Libraries", "Playlists"].map((name) => fs.stat(path.join(folder, name)).then((s) => s.isDirectory(), () => false))
    );
    if (holds.some(Boolean)) found.push(folder);
  }
  return found.sort((a, b) => a.localeCompare(b));
}

/**
 * What to say about a ProPresenter 7 folder that ProPresenter 22 made a
 * workspace from.
 *
 * The upgrade copies the folder and never touches it again, so it goes on
 * reading perfectly as the workspace of the day of the upgrade. Nothing in the
 * folder says so; only the registry does.
 */
export function staleNotes(root: string, registered: readonly RegisteredWorkspace[]): string[] {
  // A root is read as the ProPresenter folder and as the folder above it.
  const read = new Set([root, path.join(root, "ProPresenter")]);
  return registered
    .filter((w) => w.copiedFrom && read.has(path.resolve(w.copiedFrom)))
    .map(
      (w) =>
        `${w.copiedFrom} is the folder ProPresenter 22 made the workspace "${w.name}" from. ` +
        `ProPresenter no longer reads or updates it, so it shows the workspace as it was before the upgrade. ` +
        `The current one is ${w.root}.`
    );
}

/** The registry's rows with each root as its real path, as `openRoots` gives every root: the registry keeps the path ProPresenter was given. */
export const realRoots = (registered: readonly RegisteredWorkspace[]): Promise<RegisteredWorkspace[]> =>
  Promise.all(registered.map(async (w) => ({ ...w, root: await fs.realpath(w.root).catch(() => w.root) })));

/** The registry's row for the workspace at `root`, if it has one: compare real paths (`realRoots`) with a root `openRoots` gave. */
export const registeredAt = (root: string, registered: readonly RegisteredWorkspace[]): RegisteredWorkspace | undefined =>
  registered.find((w) => registryRoot(w.root) === registryRoot(root));

/**
 * A workspace as a person asked about it is shown it: a ProPresenter 22
 * workspace by the name ProPresenter gives it, since its folder ends in a
 * UUID nobody can read, and anything else by its path alone.
 *
 * The path stays under the name, on a line of its own, because two workspaces can share one: a
 * Cloud workspace downloaded again is a second "ProPresenter" beside the
 * first.
 */
export function workspaceLabel(root: string, registered: readonly RegisteredWorkspace[]): string {
  const workspace = registeredAt(root, registered);
  if (!workspace) return root;
  return `${workspace.name} (${workspace.cloud ? "Cloud" : "local"} workspace)\n${root}`;
}

/**
 * The workspace to read when none was named, most certain first.
 *
 * The workspace ProPresenter 22 has open, since its registry says so. Then,
 * where ProPresenter 22 has registered none, the one ProPresenter 20 or 21
 * records as active (`recorded`): it names its own workspaces, wherever they
 * are, but goes on naming the old folder after the upgrade to 22, so it is
 * never weighed against the registry. Then `Documents/ProPresenter`, where
 * every version before 20 keeps its only workspace and later ones keep the
 * first. Then a workspace ProPresenter 20 or 21 made elsewhere, but only when
 * there is one: with several there is no telling which is in use, and reading
 * the wrong church's songs without a word is worse than asking, so that is an
 * error naming them.
 *
 * `documents` comes back even when it does not exist, so the caller's own
 * "folder not found" names the place a person would expect.
 */
export function defaultWorkspace(found: {
  registered: readonly RegisteredWorkspace[];
  /** The folder ProPresenter 20 or 21 records as active, found still there (`recordedActive()`). */
  recorded?: string;
  documents: string;
  documentsExists: boolean;
  folders: readonly string[];
}): string {
  const active = found.registered.find((w) => w.active);
  if (active) return active.root;
  if (found.registered.length === 0 && found.recorded) return found.recorded;
  if (found.documentsExists || found.folders.length === 0) return found.documents;
  if (found.folders.length === 1) return found.folders[0];
  throw new UserError(
    `ProPresenter has ${found.folders.length} workspaces and no folder was named. Pass the one to read: ${found.folders.join(", ")}`
  );
}

/**
 * The workspaces ProPresenter 22 knows of on this computer, the active one
 * first. Empty where there is no registry: before version 22, or on a
 * computer ProPresenter has never run on. Empty too when it cannot be read,
 * since this is only ever asked to choose a default or word a warning.
 */
export async function registeredWorkspaces(dir: string = workspacesDir()): Promise<RegisteredWorkspace[]> {
  const registry = path.join(dir, REGISTRY);
  if (!(await fs.stat(registry).catch(() => undefined))?.isFile()) return [];
  try {
    return await withDatabase(registry, (db) => {
      const meta = new Map(
        db
          .prepare("SELECT key, value FROM meta")
          .all()
          .map((row) => [String(row.key), String(row.value)])
      );
      return db
        .prepare("SELECT local_uuid, root_path, display_name, cloud_uuid, schema_version FROM workspaces")
        .all()
        .map((row) => ({
          root: registryRoot(String(row.root_path)),
          name: String(row.display_name),
          active: meta.get("active_local_uuid") === row.local_uuid,
          cloud: row.cloud_uuid !== null,
          schemaVersion: String(row.schema_version),
          copiedFrom: meta.get(`copied_from:${String(row.local_uuid)}`),
        }))
        .sort((a, b) => Number(b.active) - Number(a.active));
    });
  } catch {
    return [];
  }
}
