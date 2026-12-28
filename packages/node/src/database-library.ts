import { LoroDoc } from "loro-crdt/base64";
import { createI18n } from "@presenter-garage/core/i18n/core";
import { FixError } from "@presenter-garage/core/lib/fixes";
import { onlyPeerAdded } from "@presenter-garage/core/lib/database-edit";
import { COMMIT, editDocument } from "./loro-edit";
import { checkLibrary, isMove, libraryEdit, librariesListed, PathRefused, type LibraryEdit, type LibraryItemChange } from "./database-path";
import { UserError } from "./paths";
import { isOwnPath, openDatabase, type Database } from "./database";
import { checkStoreVersion, gate, newPeer, type Row } from "./database-row";

/**
 * A ProPresenter 22 workspace's library list (`LibraryData`), as a rename
 * or a move reads it: its one row, its change made on a copy in memory and
 * read back as the writer will make it (`rehearseLibrary()`), at plan time
 * and inside the lock, and the libraries it holds. `database-write.ts`
 * writes it, inside its lock; these are apart only to keep that file whole.
 */

type Sqlite = import("node:sqlite").DatabaseSync;

const refusals = createI18n("en").t.tools.presentations.refusals;

/** The library list's commit, as a slide edit's says whose it is. */
export const LIBRARY_COMMIT = { ...COMMIT, message: "Presenter Garage: presentations renamed or moved" };

/** The workspace's one library list, on this computer; `stale` where there is not exactly one. */
export function libraryRow(db: Sqlite): Row {
  const rows = db.prepare("SELECT * FROM workspace_streams WHERE kind = 'LibraryData' AND scope = 0").all() as Row[];
  if (rows.length !== 1 || !rows[0].snapshot || Number(rows[0].availability) !== 0) throw new FixError("stale");
  return rows[0];
}

/**
 * The library list's change made on a copy in memory, as `commit()` will
 * make it, and checked as it will be: the list passing the gate, holding
 * each item once, and reading back as planned. Throws `FixError`.
 */
export function rehearseLibrary(row: Row, items: readonly LibraryItemChange[]): { root: unknown; version: Map<string, number>; library: LibraryEdit } {
  const { root, version } = gate(row);
  const doc = new LoroDoc();
  const after = new LoroDoc();
  let library: LibraryEdit;
  try {
    doc.import(row.snapshot);
    library = libraryEdit(doc, root, items);
    doc.setPeerId(newPeer(version));
    editDocument(doc, { boxes: [], values: library.values, ops: library.ops }, LIBRARY_COMMIT);
    after.import(doc.export({ mode: "snapshot" }));
    if (!onlyPeerAdded(version, after.version().toJSON(), String(doc.peerId))) throw new FixError("verifyFailed");
    checkLibrary(after, library);
  } finally {
    doc.free();
    after.free();
  }
  return { root, version, library };
}

/**
 * For a plan renaming presentations of a workspace or moving them to
 * another library: its library list, as stored now, takes each item's new
 * path (`rehearseLibrary()`), so a change it would refuse is refused before
 * anybody is asked, one onto a path an item there holds already included.
 * Throws `UserError`.
 */
export async function checkLibraryForPlanning(database: Database, items: readonly LibraryItemChange[]): Promise<void> {
  const row = await libraryRowForPlanning(database, (e) => libraryRefused(items, e));
  try {
    rehearseLibrary(row, items);
  } catch (e) {
    if (e instanceof PathRefused && e.reason === "stale") {
      throw new UserError(
        `${items.map(({ from }) => from).join(", ")}: the workspace's library list spells the library it would go to ${e.detail}, not as the move names it: ask for it as list_libraries gives it. Nothing was planned.`
      );
    }
    if (e instanceof PathRefused) {
      throw new UserError(
        `${items.map(({ from }) => from).join(", ")}: the workspace's library list already holds ${e.detail} where it would go, however it is cased or composed, though no presentation is there, so its path is not changed. Nothing was planned.`
      );
    }
    throw e instanceof FixError ? libraryRefused(items, e) : e;
  }
}

/**
 * The libraries a workspace's library list holds, by name as it spells
 * them (`librariesListed()`): those a presentation may be moved into, an
 * empty one included. Throws `UserError` where the list cannot be read as
 * ProPresenter 22.0.1 keeps it.
 */
export async function librariesForPlanning(database: Database): Promise<string[]> {
  const refused = (e: FixError) => new UserError(`The workspace's library list ${e.reason === "stale" ? "is not there exactly once" : refusals[e.reason]}. Nothing was planned.`);
  const row = await libraryRowForPlanning(database, refused);
  try {
    return librariesListed(gate(row).root);
  } catch (e) {
    throw e instanceof FixError ? refused(e) : e;
  }
}

/** The library list's row as a plan reads it, from a store of the version checked, never through a symlink. */
async function libraryRowForPlanning(database: Database, refused: (e: FixError) => UserError): Promise<Row> {
  const symlinked = () => new UserError(`Could not read ${database.store}: it is reached through a symlink`);
  if (!(await isOwnPath(database.store))) throw symlinked();
  const db = await openDatabase(database.store);
  let row: Row;
  try {
    checkStoreVersion(db);
    row = libraryRow(db);
  } catch (e) {
    throw e instanceof FixError ? refused(e) : e;
  } finally {
    db.close();
  }
  // And again once read, as `readRowForPlanning()` does: SQLite opens by path, so a store swapped for a link in between is caught here.
  if (!(await isOwnPath(database.store))) throw symlinked();
  return row;
}

/** Why the library list refuses a plan's renames or moves, in its words. */
function libraryRefused(items: readonly LibraryItemChange[], e: FixError): UserError {
  const moves = items.some(isMove);
  const why =
    e.reason === "stale" ? `does not hold it exactly once${moves ? ", in its library, or the library it would go to" : ""}, as ProPresenter keeps them` : refusals[e.reason];
  return new UserError(
    `${items.map(({ from }) => from).join(", ")}: the workspace's library list ${why}, so its ${moves ? "path" : "name"} cannot be changed there. Nothing was planned.`
  );
}
