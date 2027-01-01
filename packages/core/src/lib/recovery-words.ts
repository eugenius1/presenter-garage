import { createI18n, type Lang } from "../i18n/core";
import { playlistWords } from "./playlist-words";
import type { PlaylistChangeView } from "./playlist-view";
import { visibleWhitespace } from "./whitespace";

/**
 * A run stopped between renaming or moving songs and updating the playlist
 * entries following them (#189), as the MCP server's form and the review
 * page both say it: in short lines, grouped as `paragraphs()` joins them, a
 * file on a line of its own, each song named once, by its path as it is,
 * and only what it becomes said of it: its new name, or its new library.
 */

/** A song the run renamed or moved, its paths relative to the workspace, with the entries finishing would update. */
export interface RecoverySong {
  n: number;
  from: string;
  to: string;
  /** Each with its playlist's uuid: two playlists can share a path. */
  entries: readonly { playlist: string; view: PlaylistChangeView }[];
}

export type MismatchHow = "changed" | "gone" | "both";

/** A path's segments, whichever separator it was given with. */
const segments = (file: string) => file.split(/[\\/]/);
/** A file's name without its `.pro`. */
const nameOf = (file: string) => segments(file).at(-1)!.replace(/\.pro$/i, "");
/** Its folder relative to the workspace, as a path. */
const folderOf = (file: string) => segments(file).slice(0, -1).join("/");
/** The folder it is in, by its own name: under `Libraries`, its library. */
const libraryOf = (file: string) => segments(file).at(-2) ?? ".";

export function recoveryWords(lang: Lang) {
  const { t, f, plural } = createI18n(lang);
  const r = t.recovery;
  const c = t.change;
  const q = (text: string) => `${c.quoteOpen}${text}${c.quoteClose}`;
  const follows = playlistWords(lang);

  /** What stopped and what each choice does, then any of its playlist changes never made: one array a paragraph. */
  const stopped = (songs: number, others: number): string[][] => [
    [plural(r.stopped, songs, { n: songs }), plural(r.stoppedWhy, songs)],
    [r.choose, r.finishIs, r.putBackIs],
    ...(others > 0 ? [[plural(r.others, others, { n: others })]] : []),
  ];

  /**
   * Each song by its path as it is, on a line of its own, and only what it
   * becomes: its new name, its new library, or both, then the entries
   * finishing it would update.
   */
  const songs = (all: readonly RecoverySong[]): { title: string; description: string[] }[] =>
    all.map((song) => {
      const now = nameOf(song.to);
      const renamed = nameOf(song.from).normalize("NFC") !== now.normalize("NFC");
      const moved = folderOf(song.from) !== folderOf(song.to);
      const entries = follows.followedIn(song.entries);
      return {
        title: song.from,
        description: [
          ...(renamed || !moved ? [f(r.renamedTo, { after: q(visibleWhitespace(now)) })] : []),
          ...(moved ? [f(r.movedTo, { after: q(libraryOf(song.to)) })] : []),
          ...(entries.length > 0 ? [r.writes, ...entries] : []),
        ],
      };
    });

  /** Why a run can no longer be recovered, each file on a line of its own, then where its backups are. */
  const mismatch = (why: readonly { path: string; how: MismatchHow }[], backup: string): string[][] => [
    [r.mismatch, ...why.map(({ path, how }) => f(r[how], { path }))],
    [r.backupIn, backup],
  ];

  return { stopped, songs, mismatch };
}
