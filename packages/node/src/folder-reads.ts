import path from "node:path";
import type { DesktopBridge, NativeFolder } from "@presenter-garage/core/lib/desktop";
import { readWithHash } from "./planning";
import { findPresentations, UserError, openRoots, resolveInRoots } from "./workspace";
import { findRules, loadRules, rulesConfiguration, rulesSearchDirs } from "./rules";
import { hasCloudImprint, databaseAt } from "./database";
import { realRoots, registeredAt, readRegistry } from "./registry";
import { thisComputerPeer } from "./database-peer";
import { compareRevisions, revisionHistory, revisionSlides } from "./database-revisions";

/**
 * The calls of `DesktopBridge` that only read, answered from a folder that
 * is open, for the two surfaces that serve the web app a workspace: the
 * desktop app's shell and the MCP server's loopback page. Neither has
 * anything here that writes; each keeps what it writes, if anything, to
 * itself.
 *
 * The page names files only by the paths `describeFolder` handed it, and
 * every one is resolved again inside the folder that is open before
 * anything is read: `resolveInRoots` follows symlinks first, so a path that
 * climbs out of the folder, or a link inside it that points out, is refused.
 */

/**
 * A folder as it was opened, kept as one value and replaced whole: a call
 * takes it once, before its first wait, so a folder opened or closed
 * meanwhile is never half of what it works with.
 */
export interface OpenFolder {
  /** As `openRoots` resolved it. Nothing outside it can be read. */
  roots: string[];
  /** The presentations its walk listed: the only paths `read` answers for. */
  listed: Set<string>;
  /** Whether the page was told it is a Cloud workspace. */
  cloud: boolean;
}

export const NOTHING_OPEN: OpenFolder = { roots: [], listed: new Set(), cloud: false };

/**
 * Open `dir` and walk it: what the page is told of it, and what the read
 * calls check against. Not walked, with `walk` false: what it is, with no
 * presentations listed. `registryProblem` says why the registry beside a
 * database could not be read for its name and whether it is a Cloud one.
 */
export async function describeFolder(dir: string, walk = true): Promise<{ folder: NativeFolder; open: OpenFolder; registryProblem?: string }> {
  const opened = await openRoots([dir]);
  const root = opened[0];
  const database = await databaseAt(root);
  // The registry is the one ProPresenter keeps in the folder above a database, its paths matched as real ones, as the session's are.
  const registry = database ? await readRegistry(path.dirname(root)) : { workspaces: [] };
  const registered = registeredAt(root, await realRoots(registry.workspaces));
  // Either says Cloud, as the write path's own check (`checkWritableDatabase`) takes either.
  const cloud = registered?.cloud === true || (await hasCloudImprint(root));
  const { files, truncated } = walk ? await findPresentations(opened) : { files: [], truncated: false };
  return {
    ...(registry.problem !== undefined && { registryProblem: registry.problem }),
    open: { roots: opened, listed: new Set(files), cloud: Boolean(database) && cloud },
    folder: {
      root,
      name: registered?.name ?? path.basename(root),
      ...(database && { database: { name: registered?.name, cloud } }),
      files: files.map((file) => ({
        path: file,
        relative: path.relative(root, file).split(path.sep).join("/"),
        name: path.basename(file),
      })),
      truncated,
    },
  };
}

export type FolderReads = Pick<DesktopBridge, "read" | "loadTeamRules" | "readConfiguration" | "history" | "revision" | "compareRevisions">;

export interface FolderReadsDeps {
  /** Where the team's rules are looked for; where the MCP server and the command line look by default, when unset. */
  rulesDirs?: readonly string[];
  /** This computer's ProPresenter peer, which a revision of its own is told apart by; `thisComputerPeer()` by default. */
  thisPeer?: () => Promise<string | undefined>;
}

/**
 * The read calls, against whatever `current` answers when each is made. An
 * async `current` may refuse, as the MCP server's does once its workspace has
 * changed under a page still showing the one before.
 */
export function folderReads(current: () => OpenFolder | Promise<OpenFolder>, deps: FolderReadsDeps = {}): FolderReads {
  /** This computer's ProPresenter peer, looked up once, when a history is first asked for. */
  let peer: Promise<string | undefined> | undefined;

  /**
   * A presentation the open folder's walk listed, as its real path. Only
   * those: the open folder may hold other files that are none of the page's
   * business. Checked again once links are followed: a listed file since
   * replaced by a link to another file is not that file.
   */
  async function listedFile(p: unknown): Promise<string> {
    if (typeof p !== "string") throw new UserError("No file named.");
    const { roots, listed } = await current();
    const real = listed.has(p) ? await resolveInRoots(roots, p) : undefined;
    if (real === undefined || !listed.has(real)) throw new UserError(`Not a presentation in the open folder: ${p}`);
    return real;
  }

  return {
    async read(p: string) {
      return readWithHash(await listedFile(p));
    },

    async loadTeamRules() {
      // Read only: `loadRules` opens `RULES.md` and `rules.json` and nothing else.
      const { set, stale, defaulted, markdown, json } = await loadRules(await findRules(undefined, deps.rulesDirs ?? rulesSearchDirs()));
      return { set, stale, defaulted, ...(markdown && { markdown }), ...(json && { json }) };
    },

    async readConfiguration() {
      // Read only, and only from the folder open: `rulesConfiguration` reads through the roots, as every read here does.
      const { roots } = await current();
      if (!roots.length) return { problems: [] };
      // No theme styles: the page reads none (TeamRules.tsx says which rules that leaves out).
      const { groups, macros, problems } = await rulesConfiguration(roots);
      return { ...(groups ? { groups } : {}), ...(macros ? { macros } : {}), problems };
    },

    // The history calls read the snapshot as `read` does and work on a copy
    // in memory (`database-revisions.ts`); none of them writes anything.
    async history(p: string) {
      const file = await listedFile(p);
      // Shared while it is asked and kept once found; not found is asked again next time.
      peer ??= (deps.thisPeer ?? thisComputerPeer)()
        .catch(() => undefined)
        .then((found) => {
          if (found === undefined) peer = undefined;
          return found;
        });
      const { revisions } = await revisionHistory(file, await peer);
      return {
        revisions: revisions.map(({ id, from, to, by, peer: who, message, changes, openedOnly }) => ({
          id,
          ...(from && { from: from.toISOString() }),
          ...(to && { to: to.toISOString() }),
          by,
          peer: who,
          ...(message !== undefined && { message }),
          changes,
          openedOnly,
        })),
      };
    },

    async revision(p: string, id: string) {
      if (typeof id !== "string") throw new UserError("No revision named.");
      const { groups } = await revisionSlides(await listedFile(p), id);
      return { groups };
    },

    async compareRevisions(p: string, from: string, to: string) {
      if (typeof from !== "string" || typeof to !== "string") throw new UserError("No revisions named.");
      return compareRevisions(await listedFile(p), from, to);
    },
  };
}
