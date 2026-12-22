import fs from "node:fs";
import path from "node:path";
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
import { isInside, readFoundFile } from "./workspace";
import { documentAt } from "./database";
import { absent, fileToFind, playlistEntry } from "./playlists";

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
 * change only ever needs one before it. An entry following a song renamed
 * or moved is chosen when the change it follows is, and is said in
 * `follows`, by that change's number, beside it.
 */
export function tickedPlaylistChanges(
  planned: PlannedPlaylists,
  ticked: ReadonlySet<number>
): { changes: PlaylistChange[]; follows: (number | undefined)[]; dropped: number[]; why: string[] } {
  const kept = new Set<number>();
  const changes: PlaylistChange[] = [];
  const follows: (number | undefined)[] = [];
  const dropped: number[] = [];
  const why: string[] = [];
  for (const { n, change, needs, follows: with_ } of planned.changes) {
    if (!ticked.has(with_ ?? n)) continue;
    const missing = (needs ?? []).filter((m) => !kept.has(m));
    if (missing.length === 0) {
      kept.add(n);
      changes.push(change);
      follows.push(with_);
      continue;
    }
    dropped.push(n);
    why.push(`change ${n} not written: it needs ${missing.map((m) => `change ${m}, ${ticked.has(m) ? "left out" : "left unticked"}`).join(", and ")}`);
  }
  return { changes, follows, dropped, why };
}

/** Every song the changes play: where it is, the arrangement the entry plays, by uuid, and the song's own uuid as planned. */
export function songsPlayed(changes: readonly PlaylistChange[]): PlayedSong[] {
  return changes.flatMap((change) => {
    const entry = change.kind === "addEntry" ? change.entry : change.kind === "setArrangement" || change.kind === "pointEntry" ? change.after : undefined;
    if (entry?.songAt === undefined) return [];
    const arrangement = (decodeEntry(entry) as any).presentation?.arrangement?.string;
    return [{ at: entry.songAt, ...(arrangement && { arrangement: String(arrangement) }), ...(entry.songUuid !== undefined && { uuid: entry.songUuid }) }];
  });
}

export interface PlayedSong {
  at: string;
  arrangement?: string;
  /** The song's uuid when planned; never none in a plan this server made, and a run with none is `stale`. */
  uuid?: string;
}

/** Whether a song, as read now, still holds the arrangement an entry is to play: one taken out since the plan makes it `stale`. */
export const stillPlays = (presentation: RawDoc, arrangement: string | undefined): boolean =>
  arrangement === undefined || ((presentation as any).arrangements ?? []).some((a: any) => String(a.uuid?.string ?? "").toUpperCase() === arrangement.toUpperCase());

/**
 * Whether the presentation read now is the song planned: the same uuid, in
 * any case. Another put at its path since, even one with the same
 * arrangements, makes the run `stale`; so does a song planned with no uuid,
 * which could not be told from another.
 */
export function sameSong(presentation: RawDoc, uuid: string | undefined): boolean {
  const now = (presentation as any).uuid?.string ? String((presentation as any).uuid.string) : undefined;
  return uuid !== undefined && now !== undefined && now.toUpperCase() === uuid.toUpperCase();
}

/** Why a song an entry is to play no longer is the one planned, as it reads now, or undefined while it still is. */
export function songChange(song: PlayedSong, presentation: RawDoc | undefined): string | undefined {
  if (!presentation) return "no longer there to read";
  if (!sameSong(presentation, song.uuid)) return "another presentation is at that path now";
  if (!stillPlays(presentation, song.arrangement)) return "the arrangement planned is no longer in it";
  return undefined;
}

/** Whether a file is there as `read_playlists` tells: anything but a folder saying there is no such file counts. */
function onDisk(file: string): boolean {
  try {
    fs.lstatSync(file);
    return true;
  } catch (e) {
    return !absent(e as NodeJS.ErrnoException);
  }
}

/**
 * The song an entry the changes repoint names, where that song is there
 * again: each entry as planned, which `stillSeen()` holds the document's to,
 * read as `read_playlists` reads one (`markMissing()`) under `root`, the
 * workspace. Repointing is planned only for an entry whose song is missing,
 * and the person chose the substitute for that reason, so one restored since
 * makes the run `stale`. `held` says whether a ProPresenter 22 store holds a
 * document at a path; a folder of `.pro` files holds none.
 */
export function restoredSince(changes: readonly PlaylistChange[], root: string, show: string, held: (file: string) => boolean = () => false): string | undefined {
  for (const change of changes) {
    if (change.kind !== "pointEntry") continue;
    const entry = playlistEntry(decodeEntry(change.before), show);
    if (entry.missing) continue;
    const file = fileToFind(root, entry);
    if (!file || held(file) || onDisk(file)) return entry.file ?? entry.name ?? "";
  }
  return undefined;
}

/** ProPresenter's own folder, the one holding `Playlists/Library`, which an entry's song is found from. */
export const showFolderOf = (planned: Pick<PlannedPlaylists, "path">) => path.dirname(path.dirname(planned.path));

/** In a ProPresenter 22 workspace, the document of each song the changes play, found now and read inside the store's lock; none for one gone. */
export async function songDocuments(changes: readonly PlaylistChange[]): Promise<SongDocument[]> {
  return Promise.all(songsPlayed(changes).map(async (song) => ({ ...song, id: (await documentAt(song.at))?.document.id })));
}

export interface SongDocument extends PlayedSong {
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
 * Why a folder of `.pro` files' playlist changes can no longer be written:
 * a song an entry is to play, read now, gone, another presentation, or
 * without the arrangement planned; or a missing song an entry is pointed
 * away from there again. Undefined while every one is as planned.
 */
async function songsChanged(roots: readonly string[], planned: PlannedPlaylists, changes: readonly PlaylistChange[]): Promise<{ reason: "stale"; detail: string } | undefined> {
  for (const song of songsPlayed(changes)) {
    let read: RawDoc | undefined;
    try {
      read = decodePresentation((await readFoundFile(song.at)).bytes);
    } catch {
      read = undefined;
    }
    const why = songChange(song, read);
    if (why !== undefined) return { reason: "stale", detail: `${song.at}: ${why}` };
  }
  // The workspace the plan read the playlists in, as markMissing() bounds a missing song to it.
  const show = showFolderOf(planned);
  const restored = restoredSince(changes, roots.find((root) => isInside(root, planned.path)) ?? show, show);
  if (restored !== undefined) return { reason: "stale", detail: `${restored}: no longer missing, so its entry is not pointed at another song` };
  return undefined;
}

/**
 * A folder of `.pro` files' playlist document, with the ticked changes
 * written into it and checked (`applyPlaylistChanges()`), as a replacement
 * for the run to back up and write; or the outcome saying why not.
 * Refused if ProPresenter is running as the run starts, or when that cannot
 * be told; a file has no lock ProPresenter honours, so the person is told to keep it closed until
 * the run finishes.
 */
export async function playlistReplacement(
  roots: readonly string[],
  planned: PlannedPlaylists,
  changes: readonly PlaylistChange[],
  outcome: AppliedFile,
  lockHeld = false
): Promise<Replacement | undefined> {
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
  // Checked now, so a stale run fails before anything is backed up, and again by the writer inside the file's lock.
  const changed = await songsChanged(roots, planned, changes);
  if (changed) {
    Object.assign(outcome, changed);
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
    return {
      path: planned.path,
      original,
      updated: applyPlaylistChanges(original, changes, planned.seen, hashed),
      // Inside the playlists' lock, after its last check and just before the rename: a rename or move another
      // Presenter Garage made since the check above, holding that same lock, is seen here (`lockFile()`).
      check: () => songsChanged(roots, planned, changes),
      // A song's path may already have changed by now: playlists lost to a power cut would leave its entries on its old one.
      flushSaid: true,
      ...(lockHeld && { lockHeld }),
    };
  } catch (e) {
    if (!(e instanceof FixError)) throw e;
    outcome.reason = e.reason;
    return undefined;
  }
}
