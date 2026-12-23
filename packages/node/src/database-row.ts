import { randomBytes } from "node:crypto";
import { LoroDoc } from "loro-crdt/base64";
import { createI18n } from "@presenter-garage/core/i18n/core";
import { FixError } from "@presenter-garage/core/lib/fixes";
import { encodePresentation } from "@presenter-garage/core/lib/presentation";
import { presentationFromDatabase } from "@presenter-garage/core/lib/database";
import { coversVersion, decodeVersionVector, encodeVersionVector, stableJson } from "@presenter-garage/core/lib/database-edit";
import { UserError, LossyFile, UnsyncedDocument, DatabaseRefused } from "./paths";
import { same, sha256 } from "./write";
import { hex, isOwnPath, openDatabase, type StoredDocument, type Database } from "./database";
import { checkWritableDatabase, unverified, VERIFIED_USER_VERSION } from "./database-check";
import { historyOf, isEdit, NOT_EDITS } from "./database-history";

/**
 * A ProPresenter 22 workspace's rows as the write path reads them: the
 * fidelity gate on one (`gate()`), Cloud's confirmation of it
 * (`syncedWithCloud()`), and a plan's reading of it, refused as the apply
 * would refuse it. `database-write.ts` writes, inside its lock, what these
 * read; they are apart only to keep that file whole.
 */

type Sqlite = import("node:sqlite").DatabaseSync;

const refusals = createI18n("en").t.tools.presentations.refusals;

/** A row of `workspace_streams`, as the write path reads it. */
export interface Row {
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


/** A document's frontiers in one spelling, in order. */
const heads = (doc: LoroDoc) =>
  doc
    .frontiers()
    .map(({ peer, counter }) => `${peer}@${counter}`)
    .sort()
    .join(",");

export const SELECT_ROW = "SELECT * FROM workspace_streams WHERE document_id = ? AND scope = 0";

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
export function checkStoreVersion(db: Sqlite): void {
  const version = Number((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version);
  if (version !== VERIFIED_USER_VERSION) {
    throw new DatabaseRefused(unverified(`document store is version ${version}, not ${VERIFIED_USER_VERSION}`), "unverifiedWorkspace");
  }
}

/** A peer id nobody has used in this document: random, and never one already in its version vector. */
export function newPeer(version: Map<string, number>): bigint {
  for (;;) {
    // 63 bits: Loro reserves the top of the range.
    const peer = randomBytes(8).readBigUInt64LE() >> 1n;
    if (peer > 0n && !version.has(String(peer))) return peer;
  }
}
