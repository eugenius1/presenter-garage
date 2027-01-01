import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { isInside, UserError } from "./workspace";

/**
 * The folder backups go in, apart from the write path (`write.ts`) so an
 * operation can check where a review's backups would go without importing
 * anything that writes a presentation.
 */

/** Backups hold somebody's songs: readable by them alone, whatever the folder above allows. */
export const PRIVATE_DIR = 0o700;

/**
 * Where backups go when nobody says: the platform's own place for an
 * application's data, which is never inside a ProPresenter folder and which
 * no sync or cleanup tool treats as disposable.
 */
export function defaultBackupDir(): string {
  return appDataDir("Backups");
}

/** A folder of the app's own in the platform's place for an application's data: `Backups`, `Reviews` or `Journals`. */
export function appDataDir(name: "Backups" | "Reviews" | "Journals"): string {
  return appDataUnder(os.homedir(), name, { appData: process.env.APPDATA, xdgData: process.env.XDG_DATA_HOME });
}

/**
 * A folder of the app's own in the platform's place for an application's
 * data, under `home`, where `places` (the environment's `APPDATA` and
 * `XDG_DATA_HOME`, when given) do not move it.
 */
export function appDataUnder(home: string, name: "Backups" | "Reviews" | "Journals" | "Locks", places: { appData?: string; xdgData?: string } = {}): string {
  const app = "Presenter Garage";
  if (process.platform === "darwin") return path.join(home, "Library", "Application Support", app, name);
  if (process.platform === "win32") return path.join(places.appData ?? path.join(home, "AppData", "Roaming"), app, name);
  return path.join(places.xdgData ?? path.join(home, ".local", "share"), "presenter-garage", name.toLowerCase());
}

/**
 * The backup folder, created if need be, refusing one inside a workspace.
 *
 * Inside a root, every backed-up song would turn up again in listings and
 * searches as a second copy of itself -- and a backup that ProPresenter can
 * see is one it can edit.
 */
export async function openBackupDir(dir: string, roots: readonly string[]): Promise<string> {
  const refuseInside = (real: string) => {
    if (roots.some((root) => root === real || isInside(root, real))) {
      throw new UserError(`The backup folder ${real} is inside a workspace. Choose one outside it with --backup-dir.`);
    }
  };
  // Checked before anything is created, so a refused folder is not left
  // behind in the workspace: the nearest folder that exists, resolved, with
  // the rest of the path on top.
  let existing = path.resolve(dir);
  while (!(await fs.stat(existing).catch(() => undefined)) && path.dirname(existing) !== existing) {
    existing = path.dirname(existing);
  }
  refuseInside(path.join(await fs.realpath(existing), path.relative(existing, path.resolve(dir))));

  try {
    await fs.mkdir(dir, { recursive: true, mode: PRIVATE_DIR });
    // Every folder's entry in its parent flushed, all the way up, so the
    // backup folder survives a power cut: a backup in a folder that vanishes
    // with it is no backup. The whole chain every time, not only what this
    // call made -- a start that made the folders and then failed to flush
    // them leaves them existing for the next, which must flush them still.
    // Strict for every folder this user owns, which is every folder this
    // server could have made, on this start or an earlier one. Best effort
    // for the rest -- `/Users`, `/` -- which are another account's, have long
    // been on disk, and on macOS may sit on a read-only system volume.
    const me = process.getuid?.();
    for (let child = path.resolve(dir); path.dirname(child) !== child; child = path.dirname(child)) {
      const mine = me === undefined || (await fs.stat(child)).uid === me;
      if (mine) await syncDir(path.dirname(child));
      else await syncDir(path.dirname(child)).catch(() => undefined);
    }
  } catch (e) {
    throw new UserError(`Could not create the backup folder ${dir}: ${(e as NodeJS.ErrnoException).code ?? e}`);
  }
  const real = await fs.realpath(dir);
  refuseInside(real);
  return real;
}

/**
 * Flush a folder's entries, so a file just created or renamed in it survives
 * a power cut and not only its contents. Windows cannot open a folder for
 * this and journals its entries anyway, so there it is skipped.
 */
export async function syncDir(dir: string): Promise<void> {
  if (process.platform === "win32") return;
  const handle = await fs.open(dir, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}
