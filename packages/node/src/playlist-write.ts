import { FixError } from "@presenter-garage/core/lib/fixes";
import { applyPlaylistChanges } from "@presenter-garage/core/lib/playlist-plan";
import type { PlaylistChange } from "@presenter-garage/core/lib/playlist-change";
import type { AppliedFile } from "./apply";
import { sha256 } from "./hash";
import type { PlannedPlaylists } from "./plans";
import { propresenterRunning } from "./propresenter-running";
import type { Replacement } from "./write";
import { readFoundFile } from "./workspace";

/**
 * Writing a plan's playlist changes: the ones left ticked, refused whole
 * when one needs a playlist's creation that was left unticked. In a folder
 * of `.pro` files they become one more replacement of the run, backed up
 * and written beside the presentations (`write.ts`); in a ProPresenter 22
 * workspace, one more row of its store's run (`database-write.ts`).
 * docs/adr/0006-playlist-edits.md.
 */

export const hashed = (text: string) => sha256(new TextEncoder().encode(text));

/** The ticked changes, in plan order, or why none can be written. */
export function tickedPlaylistChanges(planned: PlannedPlaylists, ticked: ReadonlySet<number>): { changes: PlaylistChange[]; refused?: "needsChange" } {
  const chosen = planned.changes.filter(({ n }) => ticked.has(n));
  if (chosen.some(({ needs }) => needs !== undefined && !ticked.has(needs))) return { changes: [], refused: "needsChange" };
  return { changes: chosen.map(({ change }) => change) };
}

/** The outcome a playlist document starts with: its changes chosen, counted as structural, nothing yet written. */
export const playlistOutcome = (planned: PlannedPlaylists, chosen: number): AppliedFile => ({
  path: planned.path,
  name: "Playlists",
  lines: 0,
  ...(chosen > 0 && { structural: chosen }),
  written: false,
});

/**
 * A folder of `.pro` files' playlist document, with the ticked changes
 * written into it and checked (`applyPlaylistChanges()`), as a replacement
 * for the run to back up and write; or the outcome saying why not.
 * Refused while ProPresenter runs, or when that cannot be told.
 */
export async function playlistReplacement(planned: PlannedPlaylists, changes: readonly PlaylistChange[], outcome: AppliedFile): Promise<Replacement | undefined> {
  let running: boolean;
  try {
    running = await propresenterRunning();
  } catch (e) {
    Object.assign(outcome, { reason: "propresenterRunning", detail: `whether it runs could not be told: ${(e as Error).message}` });
    return undefined;
  }
  if (running) {
    outcome.reason = "propresenterRunning";
    return undefined;
  }
  let original: Uint8Array;
  try {
    ({ bytes: original } = await readFoundFile(planned.path));
  } catch (e) {
    Object.assign(outcome, { reason: "unreadable", detail: (e as Error).message });
    return undefined;
  }
  try {
    return { path: planned.path, original, updated: applyPlaylistChanges(original, changes, planned.seen, hashed) };
  } catch (e) {
    if (!(e instanceof FixError)) throw e;
    outcome.reason = e.reason;
    return undefined;
  }
}
