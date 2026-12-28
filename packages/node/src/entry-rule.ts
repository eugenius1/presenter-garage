import fs from "node:fs/promises";
import path from "node:path";
import type { RawDoc } from "@presenter-garage/core/lib/decode";
import { rawItems } from "@presenter-garage/core/lib/model";
import { followedPath } from "@presenter-garage/core/lib/playlist-kinds/follow-song";
import { pathKey, playlistEntry, playlistNodes, type EntryPlaying, type Playlist, type PlaylistUse } from "./playlists";
import { isInside } from "./workspace";

/**
 * Which presentation entries of a folder of `.pro` files' playlists a song's
 * rename or move touches, by one rule (docs/adr/0005-path-changes.md),
 * read by planning and by the apply alike: `planPlaylists()` and
 * `followsPlayed()`, `notFollowed()`, and `playlistUsesByShow()`, so
 * `playedNow()` and the duplicate marker. A ProPresenter 22 workspace's
 * playlists, whose paths are rows, are matched by their tails instead
 * (`entriesPlaying()`).
 *
 * P is an entry's path as `playlistEntry()` resolves it, S the song's file,
 * D where its rename or move takes it.
 *
 * 1. P is there (stat):
 *    a. the song's own file, by device and inode, by its own name in its own
 *       folder: P's folder is S's by device and inode, P itself no symbolic
 *       link (lstat), and its name S's however cased or composed. FOLLOW,
 *       where its followed path P' names D: P''s folder D's by device and
 *       inode, and its name D's as written (on a Mac, whose disks read
 *       either Unicode form as one file, in either form, as the follow
 *       writes a new name in the form its old one shows). REFUSE otherwise.
 *    b. the song's file by any other way: a symbolic link, a hard link in
 *       another folder or under another name. REFUSE.
 *    c. another file. LEAVE.
 * 2. P is not there (ENOENT, ENOTDIR). Wherever it is, REFUSE where P names
 *    D by identity: P's folder is there and is D's by device and inode (a
 *    folder alias, a link to D's folder, reaches it too), and P's name is
 *    D's however cased or composed; the change would make it play the song.
 *    Otherwise:
 *    a. inside the workspace: already naming nothing, which the change does
 *       not make worse. LEAVE, but REFUSE where P names D as written, or
 *       however cased or composed.
 *    b. outside the workspace, or not absolute (another computer's path,
 *       another root's): REFUSE where a tail of it is S's path from the
 *       ProPresenter folder, as written or however cased or composed, or
 *       names D's: its new path cannot be checked on this computer, and
 *       nothing follows that is not. LEAVE otherwise.
 * 3. P cannot be looked up any other way. REFUSE, for every song.
 *
 * So only 1a follows: an entry follows only where its new path is checked
 * on this computer.
 *
 * A song's rename or move is written only where every entry the rule
 * follows for it is ticked and none refuses it. Each path is looked up once
 * a read (`entryRule()`).
 */

/** What a song's rename or move does to an entry: follow it, or refuse the change. An entry left alone is not listed. */
export type EntryVerdict = "follow" | "refuse";

/** A song as the rule looks it up. */
export interface SongLookup {
  /** The song's file. */
  file: string;
  /** Its path from the folder the playlists are read in, as an entry's tail names it; from ProPresenter's folder by default. */
  relative?: string;
  /** Where its rename or move takes it, if any. */
  to?: string;
}

/** An entry a song's change touches, as the rule says, and which case of it. */
export interface ClassedEntry extends EntryPlaying {
  verdict: EntryVerdict;
  rule: "1a" | "1b" | "2a" | "2b" | "3";
  arrangement?: string;
  /** For a follow of the song's own file (1a) with a destination: the path the followed entry names, to open the song at once it is written. */
  lands?: string;
}

type Id = { dev: number; ino: number };
/** A path looked up: a file by its device and inode, nothing there, or a lookup that failed otherwise. */
type Looked = Id | "absent" | { error: string };

const failed = (looked: Looked): looked is { error: string } => typeof looked === "object" && "error" in looked;
const isId = (looked: Looked): looked is Id => typeof looked === "object" && "dev" in looked;
const same = (a: Looked, b: Looked) => isId(a) && isId(b) && a.dev === b.dev && a.ino === b.ino;

/** Path segments, whatever separates them. */
const segmentsOf = (p: string) => p.replaceAll("\\", "/").split("/").filter(Boolean);

/** How a tail of `p` reads as `relative`: as written (separators aside), only however cased or composed, or not at all. */
function tailOf(p: string, relative: string): "exact" | "loose" | undefined {
  const segments = segmentsOf(p);
  const wanted = segmentsOf(relative);
  if (segments.length < wanted.length) return undefined;
  const tail = segments.slice(segments.length - wanted.length);
  if (tail.join("/") === wanted.join("/")) return "exact";
  return pathKey(tail.join("/")) === pathKey(wanted.join("/")) ? "loose" : undefined;
}

/** `relative` with its last segments those of `to`: the path from the same folder once the song is at `to`. */
function relativeAfter(relative: string, to: string): string {
  const count = segmentsOf(relative).length;
  return segmentsOf(to).slice(-count).join("/");
}

/** A name as `D` is, as written, or on a Mac in the other Unicode form. */
const sameName = (a: string, b: string) => a === b || (process.platform === "darwin" && a.normalize("NFC") === b.normalize("NFC"));

/**
 * The rule for one read of a folder of `.pro` files' playlists: given a
 * song, every presentation entry its rename or move would follow or is
 * refused by, each path looked up once for the whole read.
 */
export function entryRule(read: { path: string; decoded: RawDoc; playlists: readonly Playlist[] }, root: string): (song: SongLookup) => Promise<ClassedEntry[]> {
  const show = path.dirname(path.dirname(read.path));
  const looks = new Map<string, Promise<Looked>>();
  const look = (p: string, link = false): Promise<Looked> => {
    const key = `${link ? "l" : "s"}\u0000${p}`;
    let found = looks.get(key);
    if (!found) {
      found = (link ? fs.lstat(p) : fs.stat(p)).then(
        (st): Looked => (link && st.isSymbolicLink() ? { dev: -1, ino: -1 } : { dev: st.dev, ino: st.ino }),
        (e: NodeJS.ErrnoException): Looked => (e.code === "ENOENT" || e.code === "ENOTDIR" ? "absent" : { error: e.code ?? e.message })
      );
      looks.set(key, found);
    }
    return found;
  };

  const nodes = playlistNodes(read.decoded);

  return async (song) => {
    const relative = song.relative ?? path.relative(show, song.file).split(path.sep).join("/");
    const toRelative = song.to === undefined ? undefined : relativeAfter(relative, song.to);
    const own = await look(song.file);
    const out: ClassedEntry[] = [];
    for (let i = 0; i < nodes.length; i++) {
      const { node } = nodes[i];
      const playlist = read.playlists[i];
      const items = rawItems(node);
      for (let at = 0; at < items.length; at++) {
        const item: any = items[at];
        const entry = playlist?.items[at];
        if (entry?.kind !== "presentation" || !entry.file || !item?.presentation) continue;
        const add = (verdict: EntryVerdict, rule: ClassedEntry["rule"], lands?: string) =>
          out.push({
            playlist: String(node.uuid?.string ?? ""),
            path: playlist.path,
            at,
            entry: String(item.uuid?.string ?? ""),
            name: String(item.name ?? ""),
            verdict,
            rule,
            // An arrangement named, never a uuid its song does not name (`unknownArrangement`).
            ...(entry.arrangement !== undefined && !entry.unknownArrangement && { arrangement: entry.arrangement }),
            ...(lands !== undefined && { lands }),
          });
        // The path the entry names once followed, as an entry is read.
        const followed = () => {
          const url = followedPath(item.presentation.document_path, relative, toRelative!);
          return url && playlistEntry({ ...item, presentation: { ...item.presentation, document_path: url } }, show).file;
        };
        const p = entry.file;
        if (path.isAbsolute(p)) {
          const at_ = await look(p);
          if (failed(at_)) {
            add("refuse", "3");
            continue;
          }
          if (isId(at_)) {
            if (!same(at_, own)) continue;
            const folder = await look(path.dirname(p));
            const ownFolder = await look(path.dirname(song.file));
            // P itself, its last segment unfollowed: a symbolic link reads as no file of its own.
            const itselfThere = await look(p, true);
            if (failed(folder) || failed(ownFolder) || failed(itselfThere)) {
              add("refuse", "3");
              continue;
            }
            const notALink = isId(itselfThere) && itselfThere.dev !== -1;
            const itself = same(folder, ownFolder) && notALink && pathKey(path.basename(p)) === pathKey(path.basename(song.file));
            if (!itself) {
              add("refuse", "1b");
              continue;
            }
            if (song.to === undefined) {
              add("follow", "1a");
              continue;
            }
            const lands = followed();
            const names = lands !== undefined && path.isAbsolute(lands) && sameName(path.basename(lands), path.basename(song.to)) && same(await look(path.dirname(lands)), await look(path.dirname(song.to)));
            if (names) add("follow", "1a", lands);
            else add("refuse", "1a");
            continue;
          }
          // Not there: one that would name D once the song is there, through whatever folder, comes to play it.
          if (song.to !== undefined && pathKey(path.basename(p)) === pathKey(path.basename(song.to))) {
            const [folder, toFolder] = [await look(path.dirname(p)), await look(path.dirname(song.to))];
            if (failed(folder) || failed(toFolder)) {
              add("refuse", "3");
              continue;
            }
            if (same(folder, toFolder)) {
              add("refuse", "2a");
              continue;
            }
          }
          if (isInside(root, p)) {
            if (song.to !== undefined && (p === song.to || pathKey(p) === pathKey(song.to))) add("refuse", "2a");
            continue;
          }
        }
        // Not on this computer, or not absolute: by its tail, which can play the song or come to, and cannot be checked here.
        if (tailOf(p, relative) !== undefined || (toRelative !== undefined && tailOf(p, toRelative) !== undefined)) add("refuse", "2b");
      }
    }
    return out;
  };
}

/** An entry as a person finds it: its playlist, its name and its place, from 1. */
export const entrySaid = (entry: Pick<ClassedEntry, "path" | "name" | "at">) => `${entry.path}: ${entry.name} (${entry.at + 1})`;

/** The playlists the entries are in, each once, with how often and with which arrangements each plays the song, as `playlistUses()` says them. */
export function usesOf(entries: readonly ClassedEntry[]): PlaylistUse[] {
  const uses: PlaylistUse[] = [];
  for (const entry of entries) {
    let use = uses.find((u) => u.playlist === entry.path);
    if (!use) uses.push((use = { playlist: entry.path, entries: 0 }));
    use.entries++;
    if (entry.arrangement && !use.arrangements?.includes(entry.arrangement)) use.arrangements = [...(use.arrangements ?? []), entry.arrangement];
  }
  return uses;
}

/**
 * Of the follows of the song's own file (1a) whose songs were written at
 * their new paths, the entries whose followed path does not open the file
 * written, by device and inode: read just after the songs are written and
 * before the playlists are, so a playlist is never written to name nothing.
 * `lands` holds each song's destination and its follows' paths.
 */
export async function astrayAfter(lands: ReadonlyMap<string, { to: string; entries: { said: string; lands: string }[] }>, written: ReadonlySet<string>): Promise<string[]> {
  const astray: string[] = [];
  const id = (p: string) =>
    fs.stat(p).then(
      (st): Looked => ({ dev: st.dev, ino: st.ino }),
      () => "absent" as const
    );
  for (const [song, { to, entries }] of lands) {
    if (!written.has(song)) continue;
    const file = await id(to);
    for (const entry of entries) if (!same(await id(entry.lands), file)) astray.push(entry.said);
  }
  return astray;
}
