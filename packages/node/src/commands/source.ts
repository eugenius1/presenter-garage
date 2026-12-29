import fs from "node:fs/promises";
import path from "node:path";
import { openPresentation } from "@presenter-garage/core/lib/presentation";
import { findPresentations, isFile, UserError, openRoots, readFoundFile } from "../workspace";
import { explain } from "../presentations";
import { documentAt, isEdit, databaseAt } from "../database";
import { readRegistry } from "../registry";
import { olderActive, type RecordedWorkspace } from "../recorded-workspaces";
import { unknownMacros, type RuleSet } from "@presenter-garage/core/lib/rules";
import { libraryOf, rulesConfiguration, runnableRules, unusableStyles } from "../rules";
import { sha256 } from "../hash";
import { fileEdited, nameKey, songOf, type Edited, type Song, type SongRules } from "./song";

/**
 * Where songs come from: a folder of `.pro` files, a ProPresenter 22
 * workspace, or `active`, the workspace ProPresenter has open. Each is read
 * through `packages/node`, the code the MCP server and the desktop app read
 * with, so a database is opened only by `openDatabase()` and never written.
 */

export interface SourceSpec {
  label: string;
  /** As given; `active` until it is resolved. */
  path: string;
}

/**
 * `annex=private/machines/annex`, or a path or `active` with no label,
 * which takes `unlabelled`: its letter among the sources, `a` then `b`, as
 * a folder's own name may be a uuid, or the same as the other's.
 */
export function parseSource(arg: string, unlabelled: string): SourceSpec {
  const at = arg.indexOf("=");
  // A Windows drive letter is not a label: `C:\…` has no `=` anyway, and a
  // label must be a plain word so it can name a folder and a column.
  if (at > 0 && LABEL.test(arg.slice(0, at))) return { label: arg.slice(0, at), path: arg.slice(at + 1) };
  return { label: unlabelled, path: arg };
}

/** The label a source with none takes: its letter, by its place among the sources named, `a` for the first. */
export const sourceLetter = (index: number) => String.fromCharCode(0x61 + index);

/** A label names a folder of text views and a column of the report, so it is a plain word that cannot climb out of one. */
const LABEL = /^[\p{L}\p{N}][\p{L}\p{N}_.-]*$/u;

/** Whether a name can be a source's label. */
export const isLabel = (name: string) => LABEL.test(name);

/** A workspace's label, which names its folder of text views: its folder's name where that can be one. */
export const labelOf = (root: string, fallback = "workspace") => (isLabel(path.basename(root)) ? path.basename(root) : fallback);

export interface SongFailure {
  file: string;
  reason: string;
}

export interface Source {
  label: string;
  /** The folder read, resolved. */
  root: string;
  kind: "database" | "folder";
  /** Every song is under `Libraries/`, which each song's `file` leaves out. */
  libraries: boolean;
  songs: Song[];
  /** Files that would not read; reported, never fatal. */
  failures: SongFailure[];
  /** The walk stopped at its limit before reading everything. */
  truncated: boolean;
  /** For a ProPresenter 22 workspace: when ProPresenter 22 made it, from the earliest change any document carries. */
  upgradedAt?: string;
  /** The folder of `.pro` files the workspace was made from, when edit dates before the upgrade came from it. */
  legacy?: string;
  /** Why the registry could not be read to find that folder, so the songs nobody has edited since the upgrade are undated. */
  registryProblem?: string;
  /** What kept the rules from being checked in full here: a configured list that could not be read. */
  ruleNotes: string[];
  /**
   * The rules noted rather than run here, by id: a `slide-style` rule whose
   * theme style this workspace lacks. Each finds nothing here, so a
   * comparison ranks neither side by it.
   */
  notRun?: string[];
  /** Each song's hash, by its `file`, when `hashes` asked for them. */
  hashes?: Map<string, string>;
}

/** Rules naming a macro ProPresenter's list lacks: the whole read's problem, not one song's. */
class RulesUnusable extends UserError {}

/**
 * The workspace ProPresenter has open, or an error saying there is none:
 * ProPresenter 22's active one, or where it has registered none, the one
 * ProPresenter 20 or 21 records (`olderActive()`); or an error saying why
 * ProPresenter 22's registry could not be read to tell. A test gives its own
 * registry folder and record.
 */
export async function activeWorkspace(registry?: string, recorded?: readonly RecordedWorkspace[]): Promise<string> {
  const read = await readRegistry(registry);
  if (read.problem !== undefined) {
    throw new UserError(`${read.problem} Which workspace ProPresenter has open is not known: name its folder instead of "active".`);
  }
  const active = read.workspaces.find((w) => w.active)?.root ?? (await olderActive(read, recorded));
  if (active) return active;
  throw new UserError(
    read.workspaces.length > 0
      ? "ProPresenter 22 has no active workspace on this computer."
      : "ProPresenter has no active workspace on this computer: ProPresenter 22 has registered none, and " +
          "ProPresenter 20 or 21 records none whose folder is still there."
  );
}

export interface ReadOptions {
  /** The folder of `.pro` files a workspace was made from, for edit dates before the upgrade. */
  legacy?: string;
  /**
   * What a `slide-style` rule naming a style this workspace has none of
   * does: `refuse` the read, for a check, where a rule left out would read
   * as every slide having the look; or `note` it and leave the rule out,
   * for a comparison, whose other workspace need not hold the team's themes.
   */
  unusableStyles?: "refuse" | "note";
  /**
   * Leave the songs nobody has edited since the upgrade undated rather than
   * read that folder for their dates: for a caller that needs the words
   * alone, which would otherwise read a whole workspace more.
   */
  undated?: boolean;
  /**
   * In a database, read no song's history either, so every song is left
   * undated: for a check, which says nothing of when a song was edited and
   * would otherwise decode every song's history for nothing.
   */
  history?: false;
  /** Told each file as it is read, for a progress line. */
  progress?: (done: number, total: number) => void;
  /** The rules to check each song against; the default text checks when absent. */
  rules?: RuleSet;
  /**
   * Read only this file or folder inside the source, resolved, as the MCP
   * server's `check_presentations` takes one: each song still checked
   * against its whole workspace's configured lists.
   */
  within?: string;
  /**
   * Keep the SHA-256 of the bytes each song was read from, by its `file`,
   * as `readWithHash()` gives it: for a caller that must later tell
   * whether a file still holds what it compared (`duplicatesMarked()`).
   */
  hashes?: true;
}

export async function readSource(spec: SourceSpec, options: ReadOptions = {}): Promise<Source> {
  const given = spec.path === "active" ? await activeWorkspace() : spec.path;
  const [root] = await openRoots([given]);
  const database = await databaseAt(root);
  const { files, truncated } = options.within
    ? (await isFile(options.within))
      ? { files: [options.within], truncated: false }
      : await findPresentations([options.within])
    : await findPresentations([root]);
  const { problems: ruleNotes, styleProblems, ...config } = options.rules
    ? await rulesConfiguration([root], options.rules)
    : { problems: [], styleProblems: new Map<string, string>() };
  // A macro name the list does not hold would make its rule find nothing, or
  // everything, and so would a theme style that is not there; asked of each song's library once a song there opens, since a
  // rule kept to one library needs its macros only where it runs, and a file
  // that will not open is reported like any other rather than stopping the rest.
  const askedLibraries = new Set<string | undefined>();
  const askRules = (library: string | undefined) => {
    if (!options.rules || askedLibraries.has(library)) return;
    askedLibraries.add(library);
    // A rule noted rather than run asks nothing of the macro list.
    const asked = options.unusableStyles === "note" ? runnableRules(options.rules, styleProblems) : options.rules;
    const unknown = unknownMacros(asked, config, { library });
    if (unknown.length) {
      throw new RulesUnusable(`${spec.label}: the rules name macros ProPresenter's list does not have: ${unknown.join(", ")}`);
    }
    const styles = unusableStyles(options.rules, styleProblems, { library });
    if (!styles.length) return;
    if (options.unusableStyles !== "note") {
      throw new RulesUnusable(`${spec.label}: the rules name theme styles that cannot be compared with: ${styles.join("; ")}`);
    }
    for (const problem of styles) {
      const note = `${problem} The rule was not run on this workspace.`;
      if (!ruleNotes.includes(note)) ruleNotes.push(note);
    }
  };
  const songs: Song[] = [];
  const hashes = options.hashes ? new Map<string, string>() : undefined;
  const failures: SongFailure[] = [];
  let upgradedAt: string | undefined;
  const undated: Song[] = [];
  // Whether each folder above the songs is a ProPresenter folder, asked once for them all (`libraryPlace()`).
  const shows = new Map<string, Promise<boolean>>();
  const paths = files.map((file) => path.relative(root, file).split(path.sep).join("/"));
  // `Libraries/` is left out only where every song is under it, as in a
  // ProPresenter 7 folder or a database, so no two songs can end up one path.
  const strip = paths.length > 0 && paths.every((p) => p.startsWith("Libraries/"));

  for (const [i, file] of files.entries()) {
    options.progress?.(i, files.length);
    const relative = strip ? paths[i].slice("Libraries/".length) : paths[i];
    try {
      // In a database the song and its history come from one read of its snapshot.
      const stored = database ? await documentAt(file) : undefined;
      const found = stored
        ? options.history === false
          ? { ...(await stored.database.read(stored.document)), history: [] }
          : await stored.database.readWithHistory(stored.document)
        : { ...(await readFoundFile(file)), history: [] };
      const opened = openPresentation(found.bytes);
      if (opened.problem) {
        failures.push({ file: relative, reason: explain(opened.problem, opened.detail) });
        continue;
      }
      let edited: Edited;
      if (database) {
        const { history } = found;
        for (const change of history) {
          const at = change.at?.toISOString();
          if (at && (!upgradedAt || at < upgradedAt)) upgradedAt = at;
        }
        const last = history.filter(isEdit).at(-1);
        edited = last ? { at: last.at!.toISOString(), source: "history", peer: last.peer } : { source: "none" };
      } else {
        edited = fileEdited(opened.raw, found.modified);
      }
      const library = await libraryOf(root, file, shows);
      askRules(library);
      const rules: SongRules | undefined = options.rules && { set: options.rules, config, library };
      const song = songOf(relative, opened.raw, opened.doc, edited, rules);
      songs.push(song);
      // Of the very bytes the song was made from: a hash taken after would describe whatever was saved since.
      if (hashes) hashes.set(song.file, found.converted ? (found.sha256 ?? "") : sha256(found.bytes));
      if (edited.source === "none") undated.push(song);
    } catch (e) {
      // Rules that name a macro the list lacks, or a style there is none of, are wrong for every song, not one: the whole read stops.
      if (!(e instanceof UserError) || e instanceof RulesUnusable) throw e;
      failures.push({ file: relative, reason: e.message });
    }
  }
  options.progress?.(files.length, files.length);

  const { legacy, registryProblem } = database ? (options.legacy ? { legacy: options.legacy } : await madeFrom(root)) : {};
  if (legacy && undated.length && !options.undated) await dateFromLegacy(undated, legacy, upgradedAt);
  // Dated from its old file or not, nobody has edited it since the upgrade: that is what ranks it.
  if (upgradedAt) for (const song of undated) song.edited.notAfter = upgradedAt;

  return {
    label: spec.label,
    root,
    kind: database ? "database" : "folder",
    libraries: strip,
    songs,
    failures,
    truncated,
    upgradedAt,
    legacy,
    ...(registryProblem !== undefined && undated.length > 0 && !options.undated && { registryProblem }),
    ruleNotes,
    ...(hashes && { hashes }),
    ...(options.rules && options.unusableStyles === "note" && { notRun: notRunHere(options.rules, styleProblems) }),
  };
}

/** The `slide-style` rules of `set` a workspace with these style problems notes rather than runs, by id. */
function notRunHere(set: RuleSet, styleProblems: ReadonlyMap<string, string>): string[] {
  const runs = new Set(runnableRules(set, styleProblems).rules);
  return set.rules.filter((rule) => !runs.has(rule)).map((rule) => rule.id);
}

/**
 * The folder ProPresenter 22 made this workspace from, if its registry says
 * so and the folder is still on this computer. The registry is the one
 * beside the database, so a copy of the `Workspaces` folder brings its own;
 * a database is told from the others by its folder's name, which is its
 * uuid, because a copy's recorded root is the computer it came from. One
 * that could not be read says why: no folder is then not the same as none.
 */
async function madeFrom(root: string): Promise<Pick<Source, "legacy" | "registryProblem">> {
  const name = path.basename(root);
  const { workspaces, problem } = await readRegistry(path.dirname(root));
  if (problem !== undefined) return { registryProblem: problem };
  const from = workspaces.find((w) => w.root.split(/[\\/]/).filter(Boolean).at(-1) === name)?.copiedFrom;
  if (!from) return {};
  return (await fs.stat(from).catch(() => undefined))?.isDirectory() ? { legacy: from } : {};
}

/**
 * Date the songs nobody has edited since the upgrade by the `.pro` files the
 * workspace was made from.
 */
async function dateFromLegacy(songs: Song[], legacy: string, upgradedAt?: string): Promise<void> {
  const match = legacyMatcher((await readSource({ label: "legacy", path: legacy })).songs);
  for (const song of songs) {
    const at = match(song)?.edited.at;
    if (at && (!upgradedAt || at <= upgradedAt)) song.edited = { at, source: "beforeUpgrade" };
  }
}

/**
 * Finds the file a ProPresenter 22 song was made from, or nothing where that is
 * not certain. Matched by uuid, since the upgrade keeps it, and by path only
 * where one side carries none: two songs whose uuids differ are not one song,
 * wherever they sit. Copies made in ProPresenter share a uuid, so among
 * several the one at the same path is the song, or else the only one of the
 * same name. A path is the same as the file system would have it, case and
 * accent composition aside, and the exact spelling decides only where a
 * case-sensitive one holds two such files.
 */
export function legacyMatcher(before: readonly Song[]): (song: Song) => Song | undefined {
  const key = (file: string) => file.normalize("NFC").toLowerCase();
  const byId = new Map<string, Song[]>();
  const byKey = new Map<string, Song[]>();
  for (const s of before) {
    if (s.id) byId.set(s.id, [...(byId.get(s.id) ?? []), s]);
    byKey.set(key(s.file), [...(byKey.get(key(s.file)) ?? []), s]);
  }
  return (song) => {
    const near = byKey.get(key(song.file)) ?? [];
    const atPath = near.find((s) => s.file.normalize("NFC") === song.file.normalize("NFC")) ?? only(near);
    const sharing = (song.id && byId.get(song.id)) || [];
    if (sharing.length === 1) return sharing[0];
    if (sharing.length > 1) {
      return (atPath && sharing.includes(atPath) ? atPath : undefined) ?? only(sharing.filter((s) => nameKey(s.name) === nameKey(song.name)));
    }
    return song.id && atPath?.id ? undefined : atPath;
  };
}

/** Where a song of the source is: the path the workspace code reads it by. */
export const songPath = (source: Pick<Source, "root" | "libraries">, song: Pick<Song, "file">) =>
  path.join(source.root, ...(source.libraries ? ["Libraries"] : []), ...song.file.split("/"));

/** A source without its songs' words: what JSON an agent reads says about it. */
export function sourceMeta(source: Source) {
  const { songs, ...meta } = source;
  return { ...meta, songs: songs.length };
}

/** A source as counts and paths alone: what an answer says about it, the files it could not read left to what was written. */
export interface SourceCounts {
  label: string;
  root: string;
  kind: Source["kind"];
  songs: number;
  notRead: number;
  truncated: boolean;
  upgradedAt?: string;
  legacy?: string;
  registryProblem?: string;
}

export function sourceCounts(source: Source): SourceCounts {
  return {
    label: source.label,
    root: source.root,
    kind: source.kind,
    songs: source.songs.length,
    notRead: source.failures.length,
    truncated: source.truncated,
    ...(source.upgradedAt ? { upgradedAt: source.upgradedAt } : {}),
    ...(source.legacy ? { legacy: source.legacy } : {}),
    ...(source.registryProblem !== undefined ? { registryProblem: source.registryProblem } : {}),
  };
}

/** The files that would not read, as a few lines to follow a summary: nothing when every file read. */
export function failuresText(source: Source): string {
  if (!source.failures.length && !source.truncated) return "";
  const lines = source.failures.map((f) => `  ${f.file}: ${f.reason}`);
  if (source.truncated) lines.push("  (stopped at the walk's limit: not every file was read)");
  return `\n${source.label}: ${source.failures.length} not read\n${lines.join("\n")}`;
}

const only = <T>(list: readonly T[]): T | undefined => (list.length === 1 ? list[0] : undefined);
