// Kept whole: one transaction. Every step of a database write runs inside the
// same exclusive lock, in the order AGENTS.md's guards need; split, the
// lock's start and its end would sit in different files.

import { randomBytes } from "node:crypto";
import { LoroDoc } from "loro-crdt/base64";
import { createI18n } from "@presenter-garage/core/i18n/core";
import { FixError, type FixRefusal } from "@presenter-garage/core/lib/fixes";
import type { Edit } from "@presenter-garage/core/lib/edit";
import { encodePresentation } from "@presenter-garage/core/lib/presentation";
import { playlistDocumentFromDatabase, presentationFromDatabase } from "@presenter-garage/core/lib/database";
import { encodeDocument } from "@presenter-garage/core/lib/decode";
import type { PlaylistChange } from "@presenter-garage/core/lib/playlist-change";
import { playlistModel } from "@presenter-garage/core/lib/playlist-model";
import { stillSeen } from "@presenter-garage/core/lib/playlist-plan";
import { AttributeRangeError } from "@presenter-garage/core/lib/ranges";
import {
  coversVersion,
  decodeVersionVector,
  encodeVersionVector,
  onlyPeerAdded,
  planDatabaseEdit,
  stableJson,
  type DatabaseEdit,
} from "@presenter-garage/core/lib/database-edit";
import { checkEdited, COMMIT, editDocument } from "./loro-edit";
import { checkPlaylistWrite, editPlaylists, mediaBinEntries, mediaWanted, rehearsePlaylists, type MediaBin, type PlaylistEdited } from "./playlist-loro";
import { hashed, restoredSince, showFolderOf, songChange, type SongDocument } from "./playlist-write";
import { UserError, LossyFile, UnsyncedDocument, DatabaseRefused } from "./paths";
import { backupPath, errorDetail, runFolder, same, sha256, writeBackups, type WriteOutcome } from "./write";
import { documentIdAt, hex, isOwnPath, openDatabase, type StoredDocument, type Database } from "./database";
import { checkWritableDatabase, unverified, VERIFIED_USER_VERSION } from "./database-check";
import { historyOf, isEdit, NOT_EDITS } from "./database-history";

/**
 * Writing slide text into a ProPresenter 22 workspace.
 *
 * The disk half of the database write path, as `write.ts` is for `.pro`
 * files: `database-edit.ts` in core says what each edit is in the Loro
 * document's terms and checks the result, and this takes the lock, makes
 * the backup, edits the document and replaces its row. What was found out
 * on the way, and why each step is here, is docs/propresenter-22-writing.md.
 *
 * In short, for every presentation of a run, in one transaction on one
 * connection that holds the store exclusively:
 *
 * 1. the row is still the one the plan was made from, by its `sha256`;
 * 2. the document passes the fidelity gate as it is now (`gate`);
 * 3. every row about to change is backed up, read back, and flushed;
 * 4. the document is edited as itself, by a new peer, in one commit;
 * 5. the new snapshot is decoded afresh and checked against the plan;
 * 6. the row is replaced, read back on the same connection and checked again.
 *
 * Anything wrong in 4 to 6 rolls the whole run back. Then the store is
 * reopened read-only and every row checked once more.
 */

const refusals = createI18n("en").t.tools.presentations.refusals;

/** A playlist change's commit, as a slide edit's says whose it is. */
const PLAYLIST_COMMIT = { ...COMMIT, message: "Presenter Garage: playlist edits" };

export const PROPRESENTER_OPEN =
  "ProPresenter has this workspace open, so nothing in it was written: a change made under it is lost the next " +
  "time it saves the presentation. Quit ProPresenter, then plan and apply the edits again.";

// The database-level half of guard 1 is `database-check.ts`.
export { checkWritableDatabase, VERIFIED_SCHEMA_VERSION } from "./database-check";

/** A row of `workspace_streams`, as the write path reads it. */
interface Row {
  snapshot: Uint8Array;
  sha256: Uint8Array;
  version_vector: Uint8Array;
  last_shared_version_vector: Uint8Array | null;
  /** Named as ProPresenter names it: docs/propresenter-22-workspaces.md lists every column. */
  last_shared_version_vector_absence_reason: number | null;
  [column: string]: unknown;
}

/**
 * Guard 1 on one document, as stored: the hash beside the snapshot is its
 * hash; the snapshot imports, exports and imports again to the same JSON,
 * version vector and frontiers, so nothing in it is lost on the way through
 * our Loro; and our encoding of its version vector is byte for byte the
 * stored one, which shows the row's bookkeeping is understood. Returns the
 * document's `root` and version vector, or throws `FixError("lossy")`.
 */
export function gate(row: Row): { root: unknown; version: Map<string, number> } {
  const doc = new LoroDoc();
  const again = new LoroDoc();
  try {
    if (!row.snapshot || sha256(row.snapshot) !== hex(row.sha256)) throw new FixError("lossy");
    doc.import(row.snapshot);
    again.import(doc.export({ mode: "snapshot" }));
    const json = doc.toJSON() as { root?: unknown };
    const version = doc.version().toJSON();
    // Compared encoded, which puts the peers in order: a Map gives them in
    // whatever order it holds them, which differs between two imports.
    const encoded = encodeVersionVector(version);
    const roundTrips =
      stableJson(json) === stableJson(again.toJSON()) &&
      same(encoded, encodeVersionVector(again.version().toJSON())) &&
      heads(doc) === heads(again) &&
      same(encoded, row.version_vector ?? new Uint8Array());
    if (!roundTrips) throw new FixError("lossy");
    return { root: json.root, version };
  } catch (e) {
    throw e instanceof FixError ? e : new FixError("lossy");
  } finally {
    doc.free();
    again.free();
  }
}

/**
 * Guard 1 for a document of a ProPresenter Cloud workspace: Cloud has
 * confirmed every change in it. Its `last_shared_version_vector` is what
 * was last sent and acknowledged, and lags the version vector while a
 * change is still to go up -- seen with sync paused, where a local edit
 * leaves it behind until sync resumes. Written over then, the change not
 * yet sent would be folded into ours and sent as one, so it is refused, as
 * a row with no shared vector or with a reason it has none is. Throws
 * `FixError("unsynced")`.
 */
export function syncedWithCloud(row: Row, version: ReadonlyMap<string, number>): void {
  const shared = row.last_shared_version_vector;
  const decoded = ArrayBuffer.isView(shared) ? decodeVersionVector(shared as Uint8Array) : undefined;
  if (row.last_shared_version_vector_absence_reason !== null || !decoded || !coversVersion(decoded, version)) throw new FixError("unsynced");
}

/**
 * What a Cloud document's changes Cloud has not confirmed are, in a
 * sentence for the person `syncedWithCloud()` refused, or nothing when it
 * cannot be told. Opening a song in ProPresenter records the arrangement it
 * opened on, a change like any other, held back with the rest while sync is
 * paused; told apart from an edit by `isEdit()`'s rule. Only says: it
 * refuses nothing, and lets nothing through.
 */
export function unsentChanges(row: Row, file: string): string {
  const shared = ArrayBuffer.isView(row.last_shared_version_vector) ? decodeVersionVector(row.last_shared_version_vector) : undefined;
  if (row.last_shared_version_vector_absence_reason !== null || !shared) return "";
  let history;
  try {
    history = historyOf(row.snapshot, file);
  } catch {
    // A history that will not read must not turn the refusal into another.
    return "";
  }
  const unsent = history.filter((change) => change.counter + change.length > (shared.get(change.peer) ?? 0));
  const edits = unsent.filter(isEdit);
  const last = edits.at(-1)?.at;
  if (edits.length > 0) {
    return `The change not sent yet is an edit${last ? `, the last made ${last.toISOString()}` : ""}.`;
  }
  if (unsent.length > 0 && unsent.every((change) => change.at && !change.message && change.fields.length > 0 && change.fields.every((f) => NOT_EDITS.has(f)))) {
    return "The change not sent yet only records the arrangement the song was opened on, which ProPresenter writes whenever a song is opened.";
  }
  return "";
}

type Sqlite = import("node:sqlite").DatabaseSync;

/** A document's frontiers in one spelling, in order. */
const heads = (doc: LoroDoc) =>
  doc
    .frontiers()
    .map(({ peer, counter }) => `${peer}@${counter}`)
    .sort()
    .join(",");

const SELECT_ROW = "SELECT * FROM workspace_streams WHERE document_id = ? AND scope = 0";

/**
 * What a plan needs of a document: its row's hash, and the bytes of the
 * `.pro` file it converts to, which is what the person is shown. Refused
 * here, before anybody reads a line, for anything the apply would refuse
 * for the document as it stands.
 */
export async function readForPlanning(
  database: Database,
  document: StoredDocument
): Promise<{ bytes: Uint8Array; sha256: string; root: unknown; snapshot: Uint8Array; cloud: boolean }> {
  if (document.kind !== "Presentation") throw new UserError(`Not a presentation: ${document.path}`);
  const read = await readRowForPlanning(database, document);
  const { message } = presentationFromDatabase(read.root);
  return { bytes: encodePresentation(message), ...read };
}

/**
 * A document's row as a plan is made from it, of any kind the write path
 * takes: its hash, its `root` and its snapshot, refused as the apply would
 * refuse it -- a store not checked, a document that fails the gate, or a
 * Cloud one Cloud has not confirmed.
 */
export async function readRowForPlanning(
  database: Database,
  document: StoredDocument,
  /** A row only read, never written (the media bin a media entry is taken from): Cloud need not have confirmed it. */
  { onlyRead = false } = {}
): Promise<{ sha256: string; root: unknown; snapshot: Uint8Array; cloud: boolean }> {
  const { cloud } = await checkWritableDatabase(database);
  if (!(await isOwnPath(database.store))) {
    throw new UserError(`Could not read ${database.store}: it is reached through a symlink`);
  }
  const db = await openDatabase(database.store);
  let row: Row | undefined;
  try {
    checkStoreVersion(db);
    row = db.prepare(SELECT_ROW).get(document.id) as Row | undefined;
  } finally {
    db.close();
  }
  // And again once read, as `Database.withStore` does: SQLite opens by path
  // and gives nothing back to check, so a store swapped for a link in between
  // is caught on this side.
  if (!(await isOwnPath(database.store))) {
    throw new UserError(`Could not read ${database.store}: it is reached through a symlink`);
  }
  if (!row?.snapshot) throw new UserError(`Could not read ${document.path}: it is no longer in the workspace`);
  let root, version;
  try {
    ({ root, version } = gate(row));
  } catch {
    throw new LossyFile(
      `${document.path}: this document does not come back exactly as it was through a read and a rewrite, ` +
        "so it is not written to. Nothing was planned."
    );
  }
  if (cloud && !onlyRead) {
    try {
      syncedWithCloud(row, version);
    } catch {
      const what = unsentChanges(row, document.path);
      throw new UnsyncedDocument(`${document.path}: ${refusals.unsynced}.${what ? ` ${what}` : ""} Nothing was planned.`);
    }
  }
  return { sha256: hex(row.sha256), root, snapshot: row.snapshot, cloud };
}

/** Refuse a document store of a version this has not been checked against. */
function checkStoreVersion(db: Sqlite): void {
  const version = Number((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version);
  if (version !== VERIFIED_USER_VERSION) {
    throw new DatabaseRefused(unverified(`document store is version ${version}, not ${VERIFIED_USER_VERSION}`), "unverifiedWorkspace");
  }
}

/**
 * Let the store go. Best effort: a close that fails after a COMMIT does not
 * undo it, and one that throws must not keep another database's store from
 * being let go after it.
 */
function closeQuietly(db: Sqlite): void {
  try {
    db.close();
  } catch {
    // Nothing left to do with it.
  }
}

/**
 * Take the store for ourselves, or refuse.
 *
 * `locking_mode = EXCLUSIVE` before anything is read, then a write
 * transaction with no waiting: refused whenever another connection has the
 * store open, which ProPresenter's does for as long as it runs. Seen to be
 * refused every time while it ran and granted once it had quit. While we
 * hold it ProPresenter cannot open the store either.
 */
async function lockStore(store: string): Promise<Sqlite> {
  const { DatabaseSync } = await import("node:sqlite");
  let db: Sqlite | undefined;
  let locked = false;
  try {
    db = new DatabaseSync(store);
    db.exec("PRAGMA busy_timeout = 0");
    db.exec("PRAGMA locking_mode = EXCLUSIVE");
    db.exec("BEGIN IMMEDIATE");
    locked = true;
    checkStoreVersion(db);
    return db;
  } catch (e) {
    // Closed whatever went wrong, so a refused run never keeps the store
    // from ProPresenter; closing also ends the transaction, if one began.
    db?.close();
    if (e instanceof UserError) throw e;
    if (!locked && /locked|busy/i.test((e as Error).message)) throw new DatabaseRefused(PROPRESENTER_OPEN, "propresenterOpen");
    throw new UserError(`Could not open ${store} for writing: ${(e as Error).message}`);
  }
}

/** One presentation to change: the document, the row it was planned against, and the changes chosen. */
export interface DatabaseReplacement {
  /** The document's old-layout path, as the plan named it. */
  path: string;
  documentId: Uint8Array;
  /** Of the row the plan was made from. */
  sha256: string;
  /** The edits chosen: lines of text, and structural changes, a group renamed, a macro swapped. */
  edits: Edit[];
  /**
   * For the workspace's playlist library instead of a presentation: the
   * playlist changes chosen, and what the person saw of each playlist they
   * touch. Its row may have changed elsewhere since the plan; only those
   * playlists must read as they were (docs/adr/0006-playlist-edits.md).
   */
  playlists?: {
    changes: PlaylistChange[];
    seen: Record<string, string>;
    songs?: SongDocument[];
    /** The workspace's `PlaylistMedia` document, by id, where a media entry is added: read, never written, so never backed up. */
    media?: Uint8Array;
  };
  /**
   * Whether the plan read the workspace as a Cloud one, and so whether the
   * person was shown the Cloud warning. One that has become Cloud since, or
   * stopped being, is refused as `stale`: what they chose from is not what
   * would be written to.
   */
  cloud: boolean;
}

/** How many changes a presentation has chosen, lines and structure together. */
const chosen = (r: DatabaseReplacement) => r.edits.length + (r.playlists?.changes.length ?? 0);

/**
 * Why a presentation in a database was not written, beyond the refusals the
 * `.pro` path shares (`attributeRanges` among them: a box's character
 * ranges cannot be moved with its text, or a line added to it, without a
 * guess, as `moveRanges()` in core says):
 *
 * - `rolledBack`: this one was fine, but another in the same database was
 *   not, and a database's run is written whole or not at all.
 */
export type DatabaseRefusal =
  | FixRefusal
  | "rolledBack"
  | "backupFailed"
  | "readBackFailed";

export interface DatabaseOutcome extends Omit<WriteOutcome, "reason"> {
  reason?: DatabaseRefusal;
}

/** Seams for the tests, to make a row read back wrong. Never set in use. */
export interface WriteHooks {
  afterUpdate?: (db: Sqlite, documentId: Uint8Array) => void;
}

/** A presentation that passed its checks and is about to be backed up and written. */
interface Ready {
  index: number;
  replacement: DatabaseReplacement;
  row: Row;
  root: unknown;
  version: Map<string, number>;
  /** A presentation's edit; none for the playlist library, whose changes are made one after another (`editPlaylists()`). */
  edit?: DatabaseEdit;
  /** The playlist library's changes as made, for the read-back. */
  made?: PlaylistEdited;
  /** The media bin entries its media entries are put in from, read inside the lock. */
  media?: MediaBin;
}

/** Why a presentation failed once the transaction had begun, which rolls back the run. */
class WriteFailed extends Error {
  readonly reason: DatabaseRefusal;
  readonly detail?: string;

  constructor(reason: DatabaseRefusal, detail?: string) {
    super(detail ?? reason);
    this.reason = reason;
    this.detail = detail;
  }
}

/** A failure in the steps that edit and write, as the reason it is reported under. */
const failure = (e: unknown, fallback: DatabaseRefusal = "verifyFailed") =>
  e instanceof WriteFailed
    ? e
    : e instanceof FixError
      ? new WriteFailed(e.reason)
      : new WriteFailed(fallback, errorDetail(e));

/**
 * A database run taken and backed up, and not yet written: the store is
 * held exclusively, so the rows backed up are the rows `commit()` replaces.
 * Every way out ends in `commit()` or `release()`, or ProPresenter is kept
 * from its own store.
 */
export interface StagedDatabaseWrite {
  /** The dated folder this run's backups are in, if it got that far. */
  readonly backupFolder?: string;
  /** One per replacement, in the order given; `commit()` fills in the rest. */
  readonly outcomes: DatabaseOutcome[];
  /** Why the backups could not be made, when they could not; nothing is held then, and nothing will be written. */
  readonly backupFailed?: string;
  /** Whether there are rows backed up and waiting, with the store held. */
  readonly pending: boolean;
  /** Write every row waiting, in one transaction, then let the store go and read every row back. */
  commit(hooks?: WriteHooks): Promise<void>;
  /** Let the store go without writing, each row waiting refused for `reason` if one is given. Does nothing once settled. */
  abandon(reason?: DatabaseRefusal, detail?: string): void;
}

/**
 * Take the store and back up every row about to change, writing nothing.
 *
 * `backupDir` must already be open (`openBackupDir`). A presentation refused
 * before the backup -- stale, failing the gate, ranges off its lines -- is
 * left out and the rest go ahead, as a `.pro` file refused would be. Throws,
 * holding nothing, when the database cannot be written at all: ProPresenter
 * has it open, or it is not a format this was checked against.
 *
 * Kept apart from the commit so a call that writes into more than one root
 * can make every backup before any root is written: AGENTS.md's second
 * guard is for the whole run, not for each database by itself.
 */
export async function stageDatabaseEdits(
  database: Database,
  roots: readonly string[],
  backupDir: string,
  replacements: readonly DatabaseReplacement[],
  { now = new Date() }: { now?: Date } = {}
): Promise<StagedDatabaseWrite> {
  // A presentation with no change left ticked has nothing to write, and must
  // not make the run take the lock: with ProPresenter open, that would refuse
  // a call that was never going to change anything.
  const outcomes: DatabaseOutcome[] = replacements.map((r) =>
    chosen(r) === 0 ? { path: r.path, written: false, reason: "unchanged" } : { path: r.path, written: false }
  );
  const nothing = (backupFolder?: string, backupFailed?: string): StagedDatabaseWrite => ({
    backupFolder,
    outcomes,
    backupFailed,
    pending: false,
    commit: async () => undefined,
    abandon: () => undefined,
  });
  if (replacements.every((r) => chosen(r) === 0)) return nothing();

  const { cloud } = await checkWritableDatabase(database);
  if (!(await isOwnPath(database.store))) {
    throw new UserError(`Could not open ${database.store}: it is reached through a symlink`);
  }
  const db = await lockStore(database.store);
  let held = true;
  /** Rolled back however the run ends short of a commit, and closed, which folds the write-ahead log into the database. */
  const release = (commit: boolean) => {
    if (!held) return;
    held = false;
    try {
      db.exec(commit ? "COMMIT" : "ROLLBACK");
    } catch (e) {
      // A failed ROLLBACK leaves nothing to undo, since nothing was
      // committed, and closing discards what was not. A failed COMMIT is
      // the caller's to hear about, once the store is let go.
      if (commit) {
        closeQuietly(db);
        throw e;
      }
    }
    closeQuietly(db);
  };

  let backupFolder: string | undefined;
  const ready: Ready[] = [];
  try {
    // Again now it is open: a store swapped for a link between the check
    // above and the open would have the run write somewhere else. What is
    // left is a link swapped in and out again around the open, the same
    // window `Database.withStore` leaves the read path.
    if (!(await isOwnPath(database.store))) {
      throw new UserError(`Could not open ${database.store}: it is reached through a symlink`);
    }
    for (const [index, replacement] of replacements.entries()) {
      if (chosen(replacement) === 0) continue;
      try {
        ready.push(prepare(db, database.root, index, replacement, cloud));
      } catch (e) {
        Object.assign(outcomes[index], refusalOf(e));
      }
    }
  } catch (e) {
    release(false);
    throw e;
  }
  if (ready.length === 0) {
    release(false);
    return nothing();
  }

  // Guard 2, inside the lock, so these are the rows that get replaced.
  try {
    const folder = (backupFolder = await runFolder(backupDir, now));
    const files = ready.flatMap(({ index, replacement, row, root }) => {
      const copy = backupPath(folder, roots, replacement.path);
      outcomes[index].backup = copy;
      return backupOf(copy, row, root);
    });
    await writeBackups(backupDir, files);
  } catch (e) {
    release(false);
    const detail = errorDetail(e);
    for (const { index } of ready) Object.assign(outcomes[index], { reason: "backupFailed", detail });
    return nothing(backupFolder, detail);
  }

  let settled = false;
  return {
    backupFolder,
    outcomes,
    get pending() {
      return !settled;
    },
    abandon(reason, detail) {
      if (settled) return;
      settled = true;
      release(false);
      if (reason) for (const { index } of ready) Object.assign(outcomes[index], { reason, detail });
    },
    async commit(hooks) {
      if (settled) return;
      settled = true;
      const written: { item: Ready; snapshot: Uint8Array }[] = [];
      let current: Ready | undefined;
      try {
        for (current of ready) written.push({ item: current, snapshot: writeOne(db, current, hooks) });
      } catch (e) {
        release(false);
        const { reason, detail } = failure(e);
        for (const { index } of ready) outcomes[index].reason = "rolledBack";
        Object.assign(outcomes[current!.index], { reason, detail });
        return;
      }
      release(true);
      for (const { index } of ready) outcomes[index].written = true;
      // Once more, from a connection of its own, as the next reader will see it.
      await readBack(database.store, written, outcomes);
    },
  };
}

/**
 * Write each presentation's chosen lines into the database, in one
 * transaction, or none of them: `stageDatabaseEdits`, then `commit()`, for
 * a run in this one database. `applyPlan()` takes the two steps apart, to
 * back up every root of a call first.
 *
 * `backupDir` must already be open (`openBackupDir`). Past the backup, one
 * presentation that fails stops all of them.
 */
export async function writeDatabaseEdits(
  database: Database,
  roots: readonly string[],
  backupDir: string,
  replacements: readonly DatabaseReplacement[],
  { now = new Date(), signal, hooks }: { now?: Date; signal?: AbortSignal; hooks?: WriteHooks } = {}
): Promise<{ backupFolder?: string; outcomes: DatabaseOutcome[] }> {
  const staged = await stageDatabaseEdits(database, roots, backupDir, replacements, { now });
  const { backupFolder, outcomes } = staged;
  if (signal?.aborted && staged.pending) {
    staged.abandon();
    throw new UserError(
      `The call was cancelled before anything in this workspace changed, so nothing in it was written. Its backups are in ${backupFolder}.`
    );
  }
  await staged.commit(hooks);
  return { backupFolder, outcomes };
}

function refusalOf(e: unknown): Pick<DatabaseOutcome, "reason" | "detail"> {
  if (e instanceof FixError) return { reason: e.reason };
  if (e instanceof AttributeRangeError) {
    const where = e.lineIndex === undefined ? `box ${e.boxIndex}` : `box ${e.boxIndex} line ${e.lineIndex}`;
    return { reason: "attributeRanges", detail: `${where}, ${e.reason}` };
  }
  return { reason: "unreadable", detail: (e as Error).message };
}

/**
 * The checks before anything is backed up: the row is the planned one, the
 * document passes the gate, Cloud has confirmed it if it is Cloud's, and it
 * takes the edit.
 */
function prepare(db: Sqlite, workspace: string, index: number, replacement: DatabaseReplacement, cloud: boolean): Ready {
  const row = db.prepare(SELECT_ROW).get(replacement.documentId) as Row | undefined;
  const kind = replacement.playlists ? "PlaylistLibrary" : "Presentation";
  if (!row?.snapshot || row.kind !== kind || Number(row.availability) !== 0) throw new FixError("stale");
  // The playlist library may have changed elsewhere: only the playlists its changes touch are held to the plan, below.
  if (!replacement.playlists && hex(row.sha256) !== replacement.sha256) throw new FixError("stale");
  if (replacement.cloud !== cloud) throw new FixError("stale");
  const { root, version } = gate(row);
  // Inside the lock, on the row about to be replaced: ProPresenter may have run since the plan.
  if (cloud) syncedWithCloud(row, version);
  if (replacement.playlists) {
    const { changes, seen } = replacement.playlists;
    if (!stillSeen(playlistModel(playlistDocumentFromDatabase(root).message), changes, seen, hashed)) throw new FixError("stale");
    const idAt = documentIdAt(db, workspace);
    // Each song an entry is to play, as the store holds it now: gone, at another path, another presentation, or without the arrangement planned, the run is stale.
    for (const song of replacement.playlists.songs ?? []) {
      if (!song.id) throw new FixError("stale");
      const found = db.prepare(SELECT_ROW).get(song.id) as Row | undefined;
      if (!found?.snapshot || found.kind !== "Presentation" || Number(found.availability) !== 0) throw new FixError("stale");
      // The entry plays it by path: renamed, or another document put in its place, that path no longer plays it.
      const named = idAt(song.at);
      if (!named || hex(named) !== hex(song.id)) throw new FixError("stale");
      // The same presentation, not another put at its path with the same arrangements, still holding the one planned.
      if (songChange(song, presentationFromDatabase(gate(found).root).message) !== undefined) throw new FixError("stale");
    }
    // An entry repointed from a missing song whose document is back, in the store as it is now, is stale too.
    if (restoredSince(changes, workspace, showFolderOf(replacement), (file) => idAt(file) !== undefined) !== undefined) throw new FixError("stale");
    const media = mediaBinOf(db, replacement.playlists);
    rehearsePlaylists(row.snapshot, root, changes, media);
    return { index, replacement, row, root, version, media };
  }
  const edit = planDatabaseEdit(root, replacement.edits);
  return { index, replacement, row, root, version, edit };
}

/**
 * The media bin entries a playlist library's media entries are put in from:
 * the workspace's `PlaylistMedia` row, read inside the lock, gated as any
 * row written is, never written itself. One gone, or no longer the media
 * bin, makes the change `stale`; one the row no longer holds is left out,
 * which makes its change `stale` too.
 */
function mediaBinOf(db: Sqlite, playlists: NonNullable<DatabaseReplacement["playlists"]>): MediaBin | undefined {
  const wanted = mediaWanted(playlists.changes);
  if (wanted.length === 0) return undefined;
  const row = playlists.media && (db.prepare(SELECT_ROW).get(playlists.media) as Row | undefined);
  if (!row?.snapshot || row.kind !== "PlaylistMedia" || Number(row.availability) !== 0) throw new FixError("stale");
  // It passed at plan time: one that no longer does has changed since, and is no reason to call the playlists lossy.
  try {
    gate(row);
  } catch {
    throw new FixError("stale");
  }
  return mediaBinEntries(row.snapshot, wanted);
}

/**
 * The backup of one row: the snapshot as stored, the other columns beside it
 * (bytes as hex), and the `.pro` file the conversion gives, for a person to
 * read. Together they are enough to put the row back as it was.
 */
function backupOf(copy: string, row: Row, root: unknown): { path: string; bytes: Uint8Array }[] {
  const columns = Object.fromEntries(
    Object.entries(row)
      .filter(([column]) => column !== "snapshot")
      .map(([column, value]) => [column, ArrayBuffer.isView(value) ? hex(value) : value])
  );
  const bytes = (text: string) => new TextEncoder().encode(text);
  const converted = row.kind === "PlaylistLibrary" ? encodeDocument(playlistDocumentFromDatabase(root).message) : encodePresentation(presentationFromDatabase(root).message);
  return [
    { path: `${copy}.loro`, bytes: row.snapshot },
    { path: `${copy}.row.json`, bytes: bytes(`${JSON.stringify(columns, (_k, v) => (typeof v === "bigint" ? String(v) : v), 2)}\n`) },
    { path: copy, bytes: converted },
  ];
}

/** A peer id nobody has used in this document: random, and never one already in its version vector. */
function newPeer(version: Map<string, number>): bigint {
  for (;;) {
    // 63 bits: Loro reserves the top of the range.
    const peer = randomBytes(8).readBigUInt64LE() >> 1n;
    if (peer > 0n && !version.has(String(peer))) return peer;
  }
}

/** The new snapshot, decoded afresh, is exactly the plan; throws `WriteFailed` if not. */
function checkSnapshot(item: Ready, snapshot: Uint8Array, peer: bigint): Uint8Array {
  const doc = new LoroDoc();
  try {
    doc.import(snapshot);
    const version = doc.version().toJSON();
    if (!onlyPeerAdded(item.version, version, String(peer))) throw new WriteFailed("verifyFailed", "version vector");
    if (item.edit) checkEdited(doc, item.root, item.edit, item.replacement.edits);
    else checkPlaylistWrite(doc, item.root, item.replacement.playlists!.changes, item.made!);
    return encodeVersionVector(version);
  } catch (e) {
    throw failure(e);
  } finally {
    doc.free();
  }
}

/**
 * Make an edit on a copy of a document in memory, as `writeOne` will, and
 * check the result as it will: for planning, so a document not shaped as
 * its JSON suggests -- a map that is not a container, a tree that is not a
 * tree -- is refused before anybody is asked rather than after. Writes
 * nothing. Throws `FixError` or `AttributeRangeError`. Returns the edited
 * document's `root`, as Loro's JSON gives it, for a caller that holds the
 * result to more than the plan (a revert, to the revision it puts back).
 */
export function rehearseDatabaseEdit(snapshot: Uint8Array, edits: readonly Edit[]): unknown {
  const doc = new LoroDoc();
  const after = new LoroDoc();
  try {
    doc.import(snapshot);
    const root = (doc.toJSON() as { root?: unknown }).root;
    const edit = planDatabaseEdit(root, edits);
    const version = doc.version().toJSON();
    const peer = newPeer(version);
    doc.setPeerId(peer);
    editDocument(doc, edit, COMMIT);
    after.import(doc.export({ mode: "snapshot" }));
    if (!onlyPeerAdded(version, after.version().toJSON(), String(peer))) throw new FixError("verifyFailed");
    checkEdited(after, root, edit, edits);
    return (after.toJSON() as { root?: unknown }).root;
  } finally {
    doc.free();
    after.free();
  }
}

/** Edit one document and replace its row, then read the row back. Returns the new snapshot. */
function writeOne(db: Sqlite, item: Ready, hooks: WriteHooks | undefined): Uint8Array {
  const doc = new LoroDoc();
  let snapshot: Uint8Array;
  const peer = newPeer(item.version);
  try {
    doc.import(item.row.snapshot);
    doc.setPeerId(peer);
    // With a time and a message, as ProPresenter's own changes carry them.
    if (item.edit) editDocument(doc, item.edit, COMMIT);
    else item.made = editPlaylists(doc, item.replacement.playlists!.changes, PLAYLIST_COMMIT, item.media);
    snapshot = doc.export({ mode: "snapshot" });
  } catch (e) {
    throw failure(e);
  } finally {
    doc.free();
  }

  const versionVector = checkSnapshot(item, snapshot, peer);
  const digest = Buffer.from(sha256(snapshot), "hex");
  const { documentId } = item.replacement;
  const changed = db
    .prepare(
      "UPDATE workspace_streams SET snapshot = ?, sha256 = ?, byte_count = ?, version_vector = ?, updated_at_ms = ? " +
        "WHERE document_id = ? AND scope = 0 AND sha256 = ?"
    )
    .run(snapshot, digest, snapshot.length, versionVector, Date.now(), documentId, item.row.sha256).changes;
  if (Number(changed) !== 1) throw new WriteFailed("stale");
  hooks?.afterUpdate?.(db, documentId);

  // Read back on the same connection, before anything is committed.
  const back = db.prepare(SELECT_ROW).get(documentId) as Row | undefined;
  const asWritten =
    back &&
    same(back.snapshot, snapshot) &&
    same(back.sha256, digest) &&
    Number(back.byte_count) === snapshot.length &&
    same(back.version_vector, versionVector);
  if (!asWritten) throw new WriteFailed("readBackFailed");
  // And checked again as the row now holds it, as guard 4 says, though the
  // bytes are the ones just checked: cheap beside the cost of being wrong.
  checkSnapshot(item, back.snapshot, peer);
  return snapshot;
}

/**
 * Every written row, from a fresh read-only connection: what was committed is
 * what was checked. One that is not is reported, and its backup has the row
 * as it was; nothing is put back without a person choosing it.
 */
async function readBack(
  store: string,
  written: readonly { item: Ready; snapshot: Uint8Array }[],
  outcomes: DatabaseOutcome[]
): Promise<void> {
  if (written.length === 0) return;
  let db: Sqlite | undefined;
  try {
    db = await openDatabase(store);
    for (const { item, snapshot } of written) {
      const row = db.prepare(SELECT_ROW).get(item.replacement.documentId) as Row | undefined;
      if (!row || !same(row.snapshot, snapshot) || hex(row.sha256) !== sha256(snapshot)) outcomes[item.index].reason = "readBackFailed";
    }
  } catch (e) {
    for (const { item } of written) Object.assign(outcomes[item.index], { reason: "readBackFailed", detail: errorDetail(e) });
  } finally {
    db?.close();
  }
}
