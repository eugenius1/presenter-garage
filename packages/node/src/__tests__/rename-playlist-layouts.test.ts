import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyPlan, everyChange, newPlan, type PlannedFile } from "../edits";
import { planFiles, type RequestedChange } from "../planning";
import { playedNow } from "../renames";
import { isInside, openRoots } from "../workspace";
import { writeLibrary, writePlaylists, type SongSpec } from "./songs";

/**
 * A song renamed in generated layouts of folders (#178): a song at any depth
 * under folders named as ProPresenter names its own and as a person might,
 * any of them holding playlists, a Themes folder or neither, read from every
 * folder above it. Whichever folder is ProPresenter's, a playlist that plays
 * the song keeps its rename from being planned or written, playlists above
 * the folder read keep it from being planned at all, and where nothing
 * above the folder read looks like ProPresenter's and no playlist plays it,
 * the rename is planned. Synthetic files only.
 */

const SEGMENTS = ["Libraries", "ProPresenter", "L", "X"];
const SONG: SongSpec = { name: "Song", groups: [{ name: "Verse 1", slides: [["Amazing grace"]] }] };
/** Where the entries were recorded: another computer, so only the path from the folder holding the playlists names the song. */
const ELSEWHERE = path.join(path.sep, "elsewhere", "Renamed");

type Mark = "playlists" | "themes" | "none";

interface Layout {
  /** The folders from the case's own folder down to the song. */
  segments: string[];
  /** What each folder from the case's own folder down to the song's holds besides. */
  marks: Mark[];
  /** Which of those folders is read, by its depth. */
  rootDepth: number;
  /** Whether the folder read holds a ProPresenter folder of its own with playlists, the song not inside it. */
  ownPlaylists: boolean;
}

/** The same layouts every run: a small random generator from a fixed seed (mulberry32). */
function generator(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function layouts(count: number, seed: number): Layout[] {
  const random = generator(seed);
  const pick = <T>(of: readonly T[]) => of[Math.floor(random() * of.length)]!;
  const out: Layout[] = [];
  for (let i = 0; i < count; i++) {
    const depth = 1 + Math.floor(random() * 4);
    const segments = Array.from({ length: depth }, () => pick(SEGMENTS));
    const marks = Array.from({ length: depth + 1 }, () => pick<Mark>(["playlists", "themes", "none"]));
    out.push({ segments, marks, rootDepth: Math.floor(random() * (depth + 1)), ownPlaylists: random() < 0.3 });
  }
  return out;
}

let tmp: string;
let backups: string;

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-rename-layouts-")));
  backups = path.join(tmp, "Backups");
  fs.mkdirSync(backups);
});

afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** A layout built in a folder of its own, its playlists written empty or each with an entry for the song. */
function build(layout: Layout, n: number) {
  const base = path.join(tmp, `case-${n}`);
  const folders = [base, ...layout.segments.map((_, i) => path.join(base, ...layout.segments.slice(0, i + 1)))];
  const file = path.join(folders.at(-1)!, "Song.pro");
  const root = folders[layout.rootDepth]!;
  writeLibrary(base, { [[...layout.segments, "Song.pro"].join("/")]: SONG });
  layout.marks.forEach((mark, i) => mark === "themes" && fs.mkdirSync(path.join(folders[i]!, "Themes"), { recursive: true }));
  const holding = folders.filter((_, i) => layout.marks[i] === "playlists");
  const own = path.join(root, "ProPresenter");
  if (layout.ownPlaylists && !isInside(own, file)) holding.push(own);
  const playlists = (entries: boolean) => {
    for (const folder of holding) {
      const relative = path.relative(isInside(folder, file) ? folder : root, file);
      writePlaylists(folder, { Sunday: entries ? [{ path: relative, recordedAt: ELSEWHERE, absoluteOnly: true }] : [] });
    }
  };
  // Marked, holding a Themes folder or playlists, above the folder read.
  const markedAbove = layout.marks.slice(0, layout.rootDepth).some((mark) => mark !== "none");
  // Holding playlists above the folder read, which is never read, so refuses a rename however the folders between are named.
  const playlistsAbove = holding.some((folder) => !isInside(root, folder));
  return { file, root, playlists, holding, markedAbove, playlistsAbove, described: `${layout.segments.join("/")} marks ${layout.marks.join(",")} read from depth ${layout.rootDepth}${layout.ownPlaylists ? ", own ProPresenter playlists" : ""}` };
}

const rename = (root: string, file: string) => [{ path: path.relative(root, file).split(path.sep).join("/"), kind: "renamePresentation", name: "Grace" } as RequestedChange];
const plan = (root: string, file: string) => planFiles([root], [], rename(root, file)).then((files): PlannedFile[] | Error => files, (e: Error) => e);

describe("a song renamed in a generated layout of folders", () => {
  it("is never planned nor written while a playlist of any folder above it plays it, and is planned where none does and nothing above the folder read is ProPresenter's", async () => {
    const missed: string[] = [];
    let planned = 0;
    let written = 0;
    for (const [n, layout] of layouts(160, 178).entries()) {
      const { file, root, playlists, holding, markedAbove, playlistsAbove, described } = build(layout, n);
      const [opened] = await openRoots([root]);
      playlists(false);
      const unplayed = await plan(opened!, file);
      if (!markedAbove) expect([described, unplayed instanceof Error ? unplayed.message : "planned"]).toEqual([described, "planned"]);
      else if (unplayed instanceof Error || playlistsAbove) {
        expect([described, unplayed instanceof Error ? unplayed.message : "planned"]).toEqual([described, expect.stringMatching(/the playlists could not be read/)]);
      }
      if (holding.length === 0) continue;

      playlists(true);
      const played = await plan(opened!, file);
      if (!(played instanceof Error)) missed.push(`planned: ${described}`);
      else expect([described, played.message]).toEqual([described, expect.stringMatching(/a playlist plays it \(“Sunday”\)|the playlists could not be read/)]);
      if (unplayed instanceof Error) continue;
      planned++;
      // Planned while nothing played it: checked again just before it is written.
      const made = newPlan(unplayed);
      const run = await applyPlan([opened!], made, new Set(everyChange(made).map(({ n }) => n)), backups);
      if (run.files[0]?.written !== false) missed.push(`written: ${described}`);
      else {
        written++;
        expect([described, run.files[0]!.reason]).toEqual([described, expect.stringMatching(/^(inPlaylist|playlistsUnread)$/)]);
      }
    }
    expect(missed).toEqual([]);
    // The family checked again at apply time is not empty.
    expect([planned, written]).toEqual([expect.any(Number), planned]);
    expect(planned).toBeGreaterThan(10);
  }, 60_000);
});

/**
 * Two or three songs of one root, their paths sharing a tail: the same path
 * in different ProPresenter folders, one song's path a tail of another's,
 * and entries cased otherwise than the songs. Each playlist entry is written
 * in a folder holding its song, or in the root's ProPresenter folder, by the
 * song's path from that folder as recorded on another computer.
 */
function songsLayouts(count: number, seed: number) {
  const random = generator(seed);
  const pick = <T>(of: readonly T[]) => of[Math.floor(random() * of.length)]!;
  const segments = (most: number, least = 0) => Array.from({ length: least + Math.floor(random() * (most - least + 1)) }, () => pick(SEGMENTS));
  return Array.from({ length: count }, () => {
    const tail = [...segments(3, 1), "Song.pro"];
    const songs = new Map<string, string[]>();
    for (let i = 0, n = 2 + Math.floor(random() * 2); i < n; i++) {
      const song = [...segments(2), ...tail];
      songs.set(song.join("/"), song);
    }
    return { songs: [...songs.values()], random };
  });
}

describe("songs of one root checked together", () => {
  it("each find in a batch every playlist they find alone, and every playlist that names them", async () => {
    for (const [n, { songs, random }] of songsLayouts(120, 182).entries()) {
      const base = path.join(tmp, `songs-${n}`);
      writeLibrary(base, Object.fromEntries(songs.map((song) => [song.join("/"), { name: "Song", groups: [{ name: "Verse 1", slides: [["Amazing grace"]] }] }])));
      const [root] = await openRoots([base]);
      const files = songs.map((song) => path.join(root!, ...song));
      // The folders above every song, and the root's ProPresenter folder, each holding playlists or not.
      const folders = [...new Set([...files.flatMap((file) => folderChain(root!, file)), path.join(root!, "ProPresenter")])];
      const naming = new Map<string, string[]>(files.map((file) => [file, []]));
      for (const [f, folder] of folders.entries()) {
        if (random() < 0.5) continue;
        const playlists: Record<string, ReturnType<typeof entryFor>[]> = {};
        for (const [s, file] of files.entries()) {
          if (!isInside(folder, file) && folder !== path.join(root!, "ProPresenter")) continue;
          if (random() < 0.4) continue;
          const name = `P${f}-${s}`;
          const relative = path.relative(isInside(folder, file) ? folder : root!, file);
          playlists[name] = [entryFor(random() < 0.3 ? relative.toLowerCase() : relative)];
          naming.get(file)!.push(name);
        }
        writePlaylists(folder, playlists);
      }
      const described = `${songs.map((song) => song.join("/")).join(" + ")}`;
      const batch = await playedNow([root!], files);
      for (const file of files) {
        const alone = (await playedNow([root!], [file])).get(file) ?? [];
        const together = batch.get(file) ?? [];
        expect([described, file, alone.filter((name) => !together.includes(name))]).toEqual([described, file, []]);
        expect([described, file, naming.get(file)!.filter((name) => !together.includes(name))]).toEqual([described, file, []]);
      }
    }
  }, 60_000);
});

/** Every folder from the one holding `file` up to `root`. */
function folderChain(root: string, file: string): string[] {
  const out: string[] = [];
  for (let folder = path.dirname(file); isInside(root, folder); folder = path.dirname(folder)) {
    out.push(folder);
    if (folder === root) break;
  }
  return out;
}

const entryFor = (relative: string) => ({ path: relative, recordedAt: ELSEWHERE, absoluteOnly: true });
