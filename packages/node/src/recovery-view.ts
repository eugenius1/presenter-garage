import type { RecoverySong } from "@presenter-garage/core/lib/recovery-words";
import type { RecoveryView } from "@presenter-garage/core/lib/review-data";
import type { FoundJournal, JournalState } from "./journal";
import { inRoot } from "./operations/lean";
import type { RecoveryChoice } from "./recovery";

/**
 * A run stopped between its songs and its playlists (#189), as a person is
 * shown it, built the same way for every surface that offers it: the MCP
 * server's form and review page, and the desktop app. Everything said of a
 * song comes from its journal, which its hash pins, so the same hash and the
 * same songs moved is the same thing shown.
 */

export type OpenFound = FoundJournal & { state: Extract<JournalState, { kind: "open" }> };

/** Each song the run moved, its paths inside the workspace, with the entries finishing it would update. */
export const songsOf = (found: OpenFound, root: string): RecoverySong[] =>
  found.state.moved.map((song) => ({
    // The journal's own number, never a place in this list: a choice cannot slide onto another song when the view is made again.
    n: song.n,
    from: inRoot(root, song.from),
    to: inRoot(root, song.to),
    // Each said by itself: a view holds its playlist as the whole run leaves it, which a recovery choosing song by song may not.
    // Every change of a journal taken is an entry following one of its songs (`trusted()`), so none finishing writes is left out here.
    entries: found.journal.playlists.changes
      .filter((c) => c.follows === song.n && c.change.kind === "followSong")
      .map(({ change, view }) => ({ playlist: (change as { playlist: string }).playlist, view })),
  }));

/**
 * A stopped run as a person is offered it, with what they already chose for
 * it, song by song (a review's page's choices; none elsewhere); undefined
 * for one there is nothing to show of.
 */
export function recoveryView(found: FoundJournal, root: string, chosen: Record<string, RecoveryChoice> = {}): RecoveryView | undefined {
  if (found.state.kind === "mismatch") {
    return { kind: "mismatch", journal: found.hash, backup: found.backupFolder, why: found.state.why.map(({ path: p, how }) => ({ path: inRoot(root, p), how })) };
  }
  if (found.state.kind !== "open") return undefined;
  const others = found.journal.playlists.others;
  return { kind: "open", journal: found.hash, songs: songsOf(found as OpenFound, root), ...(others > 0 && { others }), chosen };
}
