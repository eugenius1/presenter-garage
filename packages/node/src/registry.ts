import fs from "node:fs/promises";
import path from "node:path";
import { withDatabase, workspacesDir } from "./database";
import { UserError } from "./paths";

/**
 * ProPresenter 22's registry: the workspaces it has on this computer, which
 * one it has open, and what they say of a folder about to be read. Read only.
 */

export const REGISTRY = "registry-v1.sqlite3";

/**
 * How long a read of the registry waits for a lock, in milliseconds.
 *
 * With a log and nothing else holding the registry open, the first
 * connection to read it rebuilds the `-shm` index and locks out every other
 * meanwhile, so of several servers starting at once most were told "database
 * is locked" (SQLITE_BUSY_RECOVERY). That takes milliseconds. The wait holds
 * up everything else this process does, so it is kept to the registry, which
 * nothing here ever locks: a store is, by our own writes, which a wait in the
 * same process would only hold up.
 */
export const REGISTRY_WAIT = 2000;

/** What ProPresenter 22's registry says of the workspaces on this computer. */
export interface Registry {
  /** The workspaces it lists, the active one first. Empty where there is no registry, or it could not be read. */
  workspaces: RegisteredWorkspace[];
  /**
   * Why a registry that is there could not be read, as a sentence. Which
   * workspaces ProPresenter 22 has, and which is open, is then not known:
   * never the same as it having none.
   */
  problem?: string;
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

/** What to know of a workspace opened while the registry could not be read, `problem` saying why. */
export const registryNote = (problem: string, database: boolean): string =>
  problem +
  (database
    ? " This workspace's name, and whether it is a ProPresenter Cloud workspace, may be missing here."
    : " Whether this is the workspace ProPresenter has open, or an old one ProPresenter 22 has replaced, is not known.");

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
 *
 * With a registry that could not be read (`problem`), none of these: any of
 * them could be the folder the upgrade left behind, so that is an error too.
 */
export function defaultWorkspace(found: {
  registered: readonly RegisteredWorkspace[];
  /** Why the registry could not be read (`Registry.problem`). */
  problem?: string;
  /** The folder ProPresenter 20 or 21 records as active, found still there (`recordedActive()`). */
  recorded?: string;
  documents: string;
  documentsExists: boolean;
  folders: readonly string[];
}): string {
  if (found.problem !== undefined) {
    throw new UserError(`${found.problem} Which workspace ProPresenter has open is not known, so none was opened: name the one to read.`);
  }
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
 * The workspaces ProPresenter 22 knows of on this computer. None, and no
 * `problem`, where there is no registry: before version 22, or on a computer
 * ProPresenter has never run on. One that is there and cannot be read never
 * throws, since a folder of `.pro` files is read without it, but always says
 * so: taken for none, an older workspace was opened in place of the one in
 * use, without a word (#194).
 */
export async function readRegistry(dir: string = workspacesDir()): Promise<Registry> {
  const registry = path.join(dir, REGISTRY);
  const unread = (e: unknown): Registry => ({
    workspaces: [],
    problem: `ProPresenter 22's list of workspaces could not be read: ${(e as Error).message.replace(/\.?$/, ".")}`,
  });
  try {
    await fs.stat(registry);
  } catch (e) {
    return ["ENOENT", "ENOTDIR"].includes((e as NodeJS.ErrnoException).code ?? "") ? { workspaces: [] } : unread(e);
  }
  try {
    const workspaces = await withDatabase(registry, (db) => {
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
    }, { wait: REGISTRY_WAIT });
    return { workspaces };
  } catch (e) {
    return unread(e);
  }
}
