import { FixError } from "@presenter-garage/core/lib/fixes";
import { applyPlaylistChanges } from "@presenter-garage/core/lib/playlist-plan";
import { decodeEntry, type PlaylistChange } from "@presenter-garage/core/lib/playlist-change";
import { decodePresentation } from "@presenter-garage/core/lib/presentation";
import type { RawDoc } from "@presenter-garage/core/lib/decode";
import type { AppliedFile } from "./apply";
import { sha256 } from "./hash";
import type { PlannedPlaylists } from "./plans";
import { propresenterRunning } from "./propresenter-running";
import type { Replacement } from "./write";
import { readFoundFile } from "./workspace";
import { documentAt } from "./database";

/**
 * Writing a plan's playlist changes: the ones left ticked, but for any that
 * goes into a playlist whose creation was left unticked, which alone is
 * left unwritten. In a folder
 * of `.pro` files they become one more replacement of the run, backed up
 * and written beside the presentations (`write.ts`); in a ProPresenter 22
 * workspace, one more row of its store's run (`database-write.ts`).
 * docs/adr/0006-playlist-edits.md.
 */

export const hashed = (text: string) => sha256(new TextEncoder().encode(text));

/**
 * The ticked changes, in plan order, and the numbers of those left out
 * because a change they need was left unticked, or was left out itself: a
 * change only ever needs one before it.
 */
export function tickedPlaylistChanges(planned: PlannedPlaylists, ticked: ReadonlySet<number>): { changes: PlaylistChange[]; dropped: number[]; why: string[] } {
  const kept = new Set<number>();
  const changes: PlaylistChange[] = [];
  const dropped: number[] = [];
  const why: string[] = [];
  for (const { n, change, needs } of planned.changes) {
    if (!ticked.has(n)) continue;
    const missing = (needs ?? []).filter((m) => !kept.has(m));
    if (missing.length === 0) {
      kept.add(n);
      changes.push(change);
      continue;
    }
    dropped.push(n);
    why.push(`change ${n} not written: it needs ${missing.map((m) => `change ${m}, ${ticked.has(m) ? "left out" : "left unticked"}`).join(", and ")}`);
  }
  return { changes, dropped, why };
}

/** Every song the changes play: where it is, and the arrangement the entry plays, by uuid. */
export function songsPlayed(changes: readonly PlaylistChange[]): { at: string; arrangement?: string }[] {
  return changes.flatMap((change) => {
    const entry = change.kind === "addEntry" ? change.entry : change.kind === "setArrangement" || change.kind === "pointEntry" ? change.after : undefined;
    if (entry?.songAt === undefined) return [];
    const arrangement = (decodeEntry(entry) as any).presentation?.arrangement?.string;
    return [{ at: entry.songAt, ...(arrangement && { arrangement: String(arrangement) }) }];
  });
}

/** Whether a song, as read now, still holds the arrangement an entry is to play: one taken out since the plan makes it `stale`. */
export const stillPlays = (presentation: RawDoc, arrangement: string | undefined): boolean =>
  arrangement === undefined || ((presentation as any).arrangements ?? []).some((a: any) => String(a.uuid?.string ?? "").toUpperCase() === arrangement.toUpperCase());

/** In a ProPresenter 22 workspace, the document of each song the changes play, found now and read inside the store's lock; none for one gone. */
export async function songDocuments(changes: readonly PlaylistChange[]): Promise<SongDocument[]> {
  return Promise.all(songsPlayed(changes).map(async (song) => ({ ...song, id: (await documentAt(song.at))?.document.id })));
}

export interface SongDocument {
  at: string;
  arrangement?: string;
  id?: Uint8Array;
}

/** What a run says of ticked changes it left out, beside the ones it wrote. */
export const droppedDetail = (why: readonly string[]) => why.join("; ");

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
 * Refused if ProPresenter is running as the run starts, or when that cannot
 * be told; a file has no lock, so the person is told to keep it closed until
 * the run finishes.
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
  // Each song an entry is to play, read again now: gone, or without the arrangement planned, the run is stale.
  for (const { at, arrangement } of songsPlayed(changes)) {
    let song: RawDoc | undefined;
    try {
      song = decodePresentation((await readFoundFile(at)).bytes);
    } catch {
      song = undefined;
    }
    if (!song || !stillPlays(song, arrangement)) {
      Object.assign(outcome, { reason: "stale", detail: `${at}: ${song ? "the arrangement planned is no longer in it" : "no longer there to read"}` });
      return undefined;
    }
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
