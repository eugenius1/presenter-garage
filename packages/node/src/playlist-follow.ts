import { FixError } from "@presenter-garage/core/lib/fixes";
import type { RawDoc } from "@presenter-garage/core/lib/decode";
import { rawItems } from "@presenter-garage/core/lib/model";
import { applyPlaylistChanges } from "@presenter-garage/core/lib/playlist-plan";
import type { PlaylistChange } from "@presenter-garage/core/lib/playlist-change";
import type { AppliedFile } from "./apply";
import type { PlannedPlaylists } from "./plans";
import { entryRule, entrySaid } from "./entry-rule";
import { playlistNodes, readPresentationPlaylists, type Playlist } from "./playlists";
import { hashed } from "./playlist-write";
import { isInside } from "./workspace";
import type { Replacement } from "./write";
import type { Edit } from "@presenter-garage/core/lib/edit";
import { sha256 } from "./hash";
import type { Journal } from "./journal";

/**
 * The playlist entries of a folder of `.pro` files that follow a song
 * renamed or moved in the same plan (#176): which they are as left ticked,
 * which the playlists hold now that do not, and the playlists as written
 * once the presentations are, with only the entries whose song's path did
 * change. Used by `applyPlan()` alone, which keeps the four guards.
 */

/** The playlist changes of a run, as ticked, each with the rename or move it follows, if any. */
export interface PlaylistWrite {
  replacement: Replacement;
  changes: PlaylistChange[];
  follows: (number | undefined)[];
}

/**
 * The entries of the plan's playlists document that follow the songs it
 * renames or moves: the document, and for each song, by its path, the
 * entries following it, by uuid upper-cased, as left ticked.
 */
export interface Followed {
  document: string;
  entries: Map<string, Set<string>>;
  /** Set by `notFollowed()`: by song, its destination and the paths its follows of its own file name once followed, to be read back. */
  lands?: Map<string, { to: string; entries: { said: string; lands: string }[] }>;
}

/**
 * How `follow`'s document, as it reads now, holds the entries each song's
 * rename or move touches, by the rule (`entryRule()`), against those
 * following it: by song, the playlists holding an entry the rule follows
 * that is not among them (`unfollowed`: one put there since the plan was
 * made, say, or a song whose entries were left out with it), each playlist
 * once; and the entries following it the rule no longer follows, and those
 * it refuses (`gone`: one whose own path has come to name another file
 * since, a link to the song, or one naming where it goes, say), each by its
 * playlist and name. Each follow of the song's own file is kept in
 * `follow.lands`, to be read back once the song is written
 * (`astrayAfter()`).
 */
export async function notFollowed(
  roots: readonly string[],
  follow: Followed,
  songs: readonly { path: string; to: string }[]
): Promise<{ unfollowed: Map<string, string[]>; gone: Map<string, string[]> }> {
  const root = roots.find((r) => isInside(r, follow.document));
  // Which entries follow, by their place and path: no arrangement named, as this is read under the playlists' lock.
  const read = root === undefined ? undefined : await readPresentationPlaylists(root, follow.document, { names: false });
  if (!read) throw new Error(`${follow.document} could not be read`);
  const rule = entryRule(read, root!);
  const unfollowed = new Map<string, string[]>();
  const gone = new Map<string, string[]>();
  follow.lands = new Map();
  for (const { path: file, to } of songs) {
    const following = follow.entries.get(file) ?? new Set<string>();
    const classed = await rule({ file, to });
    const follows = classed.filter((entry) => entry.verdict === "follow");
    const left = follows.filter((entry) => !following.has(entry.entry.toUpperCase()));
    if (left.length > 0) unfollowed.set(file, [...new Set(left.map((entry) => entry.path))]);
    const still = new Set(follows.map((entry) => entry.entry.toUpperCase()));
    const lost = [...following].filter((uuid) => !still.has(uuid)).map((uuid) => entryNamed(read.decoded, read.playlists, uuid));
    const refused = classed.filter((entry) => entry.verdict === "refuse" && !following.has(entry.entry.toUpperCase())).map(entrySaid);
    if (lost.length + refused.length > 0) gone.set(file, [...lost, ...refused]);
    const lands = follows.flatMap((entry) => (entry.lands !== undefined && following.has(entry.entry.toUpperCase()) ? [{ said: entrySaid(entry), lands: entry.lands }] : []));
    if (lands.length > 0) follow.lands.set(file, { to, entries: lands });
  }
  return { unfollowed, gone };
}

/** An entry by its uuid, as a person finds it: its playlist and its name; its uuid where the document no longer holds it. */
function entryNamed(decoded: RawDoc, playlists: readonly Playlist[], uuid: string): string {
  const nodes = playlistNodes(decoded);
  for (let i = 0; i < nodes.length; i++) {
    const at = rawItems(nodes[i].node).findIndex((item: any) => String(item.uuid?.string ?? "").toUpperCase() === uuid);
    if (at >= 0) return `${playlists[i]?.path ?? nodes[i].path}: ${String(rawItems(nodes[i].node)[at].name ?? "")} (${at + 1})`;
  }
  return uuid;
}

/** The entries `playlists` makes follow each song renamed or moved, as left ticked, by the song's path. */
export function followedBy(planned: PlannedPlaylists, ticked: { changes: readonly PlaylistChange[]; follows: readonly (number | undefined)[] }, pathChangeOf: ReadonlyMap<string, number>): Followed {
  const byNumber = new Map([...pathChangeOf].map(([p, n]) => [n, p]));
  const entries = new Map<string, Set<string>>([...pathChangeOf.keys()].map((p) => [p, new Set<string>()]));
  ticked.changes.forEach((change, i) => {
    const song = ticked.follows[i] === undefined ? undefined : byNumber.get(ticked.follows[i]!);
    if (song !== undefined && change.kind === "followSong") entries.get(song)!.add(change.entry.toUpperCase());
  });
  return { document: planned.path, entries };
}

/**
 * The replacements left once every rename or move whose song's entries were
 * to follow it, and cannot, is taken out: the playlists could not be
 * written, so its path is not changed either, and its outcome says why,
 * the system's words of the playlists' own outcome, if any, in its detail:
 * their reason is said beside them in each surface's language.
 */
export function withoutFollowed(
  replacements: readonly Replacement[],
  pathChangeOf: ReadonlyMap<string, number>,
  follows: readonly (number | undefined)[],
  files: AppliedFile[],
  playlistFile: AppliedFile
): Replacement[] {
  const followed = new Set(follows.filter((n): n is number => n !== undefined));
  const refused = new Set(replacements.filter((r) => followed.has(pathChangeOf.get(r.path) ?? -1)).map((r) => r.path));
  for (const p of refused) Object.assign(files.find((file) => file.path === p)!, { reason: "playlistsUnwritten", detail: playlistFile.detail });
  return replacements.filter((r) => !refused.has(r.path));
}

/**
 * The playlists as they are written once the presentations are: as
 * planned where every song their entries follow was renamed or moved, or
 * made again with only the entries following those that were; nothing,
 * said in the outcome, where none was. Made through the same
 * `applyPlaylistChanges()`, gate and read-back, as the first.
 */
export function playlistsAfter(
  write: PlaylistWrite,
  outcomes: readonly { path: string; written: boolean; renamedTo?: string }[],
  pathChangeOf: ReadonlyMap<string, number>,
  planned: PlannedPlaylists,
  outcome: AppliedFile
): Replacement | undefined {
  const moved = new Set(outcomes.filter((o) => o.written && o.renamedTo !== undefined && pathChangeOf.has(o.path)).map((o) => pathChangeOf.get(o.path)!));
  const keep = write.follows.map((n) => n === undefined || moved.has(n));
  if (keep.every(Boolean)) return write.replacement;
  const changes = write.changes.filter((_, i) => keep[i]);
  if (changes.length === 0) {
    delete outcome.structural;
    Object.assign(outcome, { reason: "noneFollowed" });
    return undefined;
  }
  outcome.structural = changes.length;
  try {
    return { ...write.replacement, updated: applyPlaylistChanges(write.replacement.original, changes, planned.seen, hashed), check: write.replacement.check };
  } catch (e) {
    if (!(e instanceof FixError)) throw e;
    outcome.reason = e.reason;
    return undefined;
  }
}

/**
 * Said beside each song renamed or moved whose playlist entries were to
 * follow it and were not written after all: they still name its old path,
 * so ProPresenter opens nothing from them, and the backup of the playlists
 * is beside the outcome.
 */
export function brokenEntries(
  write: Pick<PlaylistWrite, "follows">,
  outcomes: readonly { path: string; written: boolean; renamedTo?: string }[],
  pathChangeOf: ReadonlyMap<string, number>,
  playlistFile: AppliedFile,
  files: AppliedFile[]
): void {
  if (playlistFile.written) return;
  const followed = new Set(write.follows.filter((n): n is number => n !== undefined));
  for (const o of outcomes) {
    if (!o.written || o.renamedTo === undefined || !followed.has(pathChangeOf.get(o.path) ?? -1)) continue;
    // A state beside its own reason, never over it: a rename written but not flushed still says so.
    files.find((f) => f.path === o.path)!.entriesBroken = true;
  }
}

/**
 * The journal of a run whose songs' entries follow them (#189), or nothing
 * where no song replaced is followed: each song so followed, with its
 * change and its bytes' hashes before and as written, and the playlists
 * as backed up, with every change following one of those songs. A song
 * renamed with no entry following it is not half done when the run stops,
 * so it is left out.
 */
export function journalFor(
  roots: readonly string[],
  replacements: readonly Replacement[],
  pathChangeOf: ReadonlyMap<string, number>,
  write: PlaylistWrite,
  planned: PlannedPlaylists,
  follow: Followed | undefined,
  editsOf: (file: string) => readonly Edit[],
  backup: string
): Journal | undefined {
  const followed = new Set(write.follows.filter((n): n is number => n !== undefined));
  const songs = replacements.flatMap((r) => {
    const n = pathChangeOf.get(r.path);
    if (r.to === undefined || n === undefined || !followed.has(n)) return [];
    const edit = editsOf(r.path).find((e) => e.kind === "renamePresentation" || e.kind === "movePresentation");
    if (!edit || (edit.kind !== "renamePresentation" && edit.kind !== "movePresentation")) return [];
    return [{ n, from: r.path, to: r.to, edit: { kind: edit.kind, before: edit.before, after: edit.after }, original: sha256(r.original), written: sha256(r.updated) }];
  });
  if (songs.length === 0) return undefined;
  const numbers = new Set(songs.map((s) => s.n));
  const root = roots.find((r) => isInside(r, planned.path)) ?? roots[0];
  return {
    version: 1,
    root,
    at: new Date().toISOString(),
    songs,
    playlists: {
      path: planned.path,
      sha256: sha256(write.replacement.original),
      backup,
      seen: planned.seen,
      changes: planned.changes.flatMap(({ n, follows, change, view }) => (follows !== undefined && numbers.has(follows) ? [{ n, follows, change, view }] : [])),
      others: write.follows.filter((n) => n === undefined || !numbers.has(n)).length,
    },
    lands: songs.flatMap(({ from }) => {
      const lands = follow?.lands?.get(from);
      return lands ? [{ song: from, ...lands }] : [];
    }),
  };
}
