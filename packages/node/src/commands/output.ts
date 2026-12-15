import path from "node:path";
import type { I18n } from "@presenter-garage/core/i18n/core";
import { UserError } from "../workspace";
import { playlistUses, readPresentationPlaylists } from "../playlists";
import type { LoadedRules } from "../rules";
import { checkResult, checkText, notes, rulesMeta } from "../operations/check";
import { inRoot, lean } from "../operations/lean";
import { baseOf, compareSongs, offersText, type OtherCopy, type Pair } from "./compare";
import { summarise, type Summary } from "./compare-summary";
import { wordChangesOf, wordCounts, type GroupWords } from "./word-changes";
import { duplicatesText, findDuplicates, markersOf, MIN_SIMILARITY, type DuplicatesSummary } from "./duplicates";
import { dice, shinglesOf, songWords } from "./words";
import { writeOut } from "./out-folder";
import { reportHtml } from "./report";
import { songMeta, songText, type Song } from "./song";
import { countByTier } from "@presenter-garage/core/lib/rules";
import { failuresText, sourceCounts, sourceMeta, type Source, type SourceCounts } from "./source";

/**
 * What each read-only command leaves on disk, for the command line and the
 * MCP server alike, and the short answer each gives: counts and the paths it
 * wrote, never a lyric. Everything goes through `writeOut()`, which makes
 * each run a new folder of its own inside the one it is given.
 *
 * `workspaces` is every workspace the run read or knows of, beyond the sources
 * it is handed: a folder inside one is refused.
 */

/** A name as a file system that ignores case and accent composition compares it. */
export const labelKey = (name: string) => name.normalize("NFC").toLowerCase();

/** A song's own path without `.pro`, which names its files. */
const stem = (file: string) => file.replace(/\.pro$/i, "");

/** Hands out names the file system will keep apart: one that would take a name already used gets a number. */
function claimer(): (wanted: string) => string {
  const used = new Set<string>();
  return (wanted) => {
    let name = wanted;
    for (let n = 2; used.has(labelKey(name)); n++) name = `${wanted} (${n})`;
    used.add(labelKey(name));
    return name;
  };
}

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

/** Notes, where there are any: an answer leaves out a list that holds nothing. */
const said = (notes: string[]) => (notes.length > 0 ? { notes } : {});

/** Every workspace a source was read from: the `.pro` folder a database was made from, read for its older edit dates, is one too. */
const readFrom = (...sources: Source[]) => sources.flatMap((s) => [s.root, ...(s.legacy ? [s.legacy] : [])]);

export interface DumpWritten {
  out: string;
  files: { index: string; songs: string };
  source: SourceCounts;
}

/** One JSON and one text file per song, laid out as the workspace is, and an index without lyrics. */
export async function writeDump(out: string, source: Source, workspaces: readonly string[] = []): Promise<DumpWritten> {
  return writeOut(out, "dump", [...readFrom(source), ...workspaces], async (folder) => {
    const claim = claimer();
    const entries = [];
    for (const song of source.songs) {
      const name = claim(stem(song.file));
      const files = { json: `songs/${name}.json`, text: `songs/${name}.txt` };
      await folder.put(files.json, json(song));
      await folder.put(files.text, songText(song));
      entries.push({ ...songMeta(song), ...files });
    }
    const index = await folder.put(
      "index.json",
      json({ format: "presenter-garage/dump", version: 1, created: new Date().toISOString(), source: sourceMeta(source), songs: entries })
    );
    return { out: folder.dir, files: { index, songs: path.join(folder.dir, "songs") }, source: sourceCounts(source) };
  });
}

export interface CompareWritten {
  out: string;
  files: { json: string; report: string; words: string; offers: string; text: { a: string; b: string } };
  summary: Summary;
  rules: ReturnType<typeof rulesMeta>;
  a: SourceCounts;
  b: SourceCounts;
  /** What a reader must know before trusting the result; absent when there is nothing. */
  notes?: string[];
}

/**
 * Match two sources song by song, and write `compare.json`, `report.html`,
 * `words.json` (where two versions' words differ, `word-changes.ts`: the
 * one file of the comparison's data holding lyrics, so that `compare.json`
 * holds none) and a text view of every song.
 *
 * A pair's two text views share one name, the first side's, under each
 * side's label, so `git diff --no-index --word-diff text/annex text/main`
 * sets each song against its match. A song only one side has keeps its own
 * name, and one that would take a name already used gets a number.
 */
export async function writeCompare(
  out: string,
  a: Source,
  b: Source,
  options: { prefer: string; rules: LoadedRules; offers?: boolean; view?: "words" | "all" },
  workspaces: readonly string[] = []
): Promise<CompareWritten> {
  if (labelKey(a.label) === labelKey(b.label)) {
    throw new UserError(`The sources are labelled ${a.label} and ${b.label}, one folder to the file system: give them different labels.`);
  }
  const markers = markersOf(options.rules.set);
  // A rule one side could not run finds nothing there: ranked on the other side alone, it would favour the side that never ran it.
  const leftOut = new Set([...(a.notRun ?? []), ...(b.notRun ?? [])]);
  const ranked = (source: Source) => (leftOut.size ? source.songs.map((song) => withoutRules(song, leftOut)) : source.songs);
  const pairs = compareSongs(ranked(a), ranked(b), { labels: { a: a.label, b: b.label }, prefer: options.prefer, markers });
  const count = (s: Source) => ({ label: s.label, songs: s.songs.length, failures: s.failures.length });
  const labels = { a: a.label, b: b.label };
  const base = baseOf({ labels, prefer: options.prefer });
  // Each side's songs saved more than once, as the duplicate finder groups them: flagged on every pair holding one.
  const within = { a: copiesWithin(a, markers), b: copiesWithin(b, markers) };
  for (const pair of pairs) {
    const copies = { a: pair.a && within.a.byFile.get(pair.a.file), b: pair.b && within.b.byFile.get(pair.b.file) };
    if (copies.a || copies.b) pair.copies = { ...(copies.a && { a: copies.a }), ...(copies.b && { b: copies.b }) };
  }
  // Each pair's words compared on their own, ignoring layout: only where both sides have the song and it reads otherwise.
  const words = new Map<Pair, GroupWords[]>();
  // A pair whose words already compare the same, spacing or group names apart, has none to show, however its groups line up by name.
  for (const pair of pairs) if (pair.a && pair.b && pair.content === "different") words.set(pair, wordChangesOf(pair.a, pair.b, base, markers));
  const summary = {
    ...summarise(pairs, count(a), count(b), base),
    duplicates: { a: within.a.counts, b: within.b.counts },
    words: wordCounts([...words.values()]),
  };
  return writeOut(out, "compare", [...readFrom(a, b), ...workspaces], async (folder) => {
    const claim = claimer();
    const textOf = new Map<Pair, { a?: string; b?: string }>();
    for (const pair of pairs) {
      // One name for both sides, taken on both even where one is absent, so
      // it is free on each side and the pair's two files always share it.
      const name = claim(stem((pair.a ?? pair.b)!.file));
      const files: { a?: string; b?: string } = {};
      for (const side of ["a", "b"] as const) {
        const song = pair[side];
        if (!song) continue;
        files[side] = `text/${side === "a" ? a.label : b.label}/${name}.txt`;
        await folder.put(files[side], songText(song));
      }
      textOf.set(pair, files);
    }
    // Both, even where a side has no songs, so `git diff` has two folders to compare.
    const text = { a: path.join(folder.dir, "text", a.label), b: path.join(folder.dir, "text", b.label) };
    for (const label of [a.label, b.label]) await folder.mkdir(`text/${label}`);

    const created = new Date().toISOString();
    const document = {
      format: "presenter-garage/compare",
      version: 1,
      created,
      a: sourceMeta(a),
      b: sourceMeta(b),
      /** The workspace a plan made from this comparison writes into. */
      base,
      summary,
      pairs: pairs.map((pair) => ({
        id: pair.id,
        bucket: pair.bucket,
        matchedBy: pair.matchedBy,
        content: pair.content,
        later: pair.later,
        proposed: pair.proposed,
        differences: pair.differences,
        fingerprint: pair.fingerprint,
        ...(pair.similarity !== undefined && { similarity: pair.similarity }),
        ...(pair.copies && { copies: pair.copies }),
        text: textOf.get(pair),
        a: pair.a && songMeta(pair.a),
        b: pair.b && songMeta(pair.b),
      })),
    };
    const written = await folder.put("compare.json", json(document));
    const wordsFile = await folder.put(
      "words.json",
      json({
        format: "presenter-garage/words",
        version: 1,
        created,
        labels,
        base,
        // Nothing that holds nothing (ADR 0004): a change that only adds has no `removed`, one at a group's start no `before`.
        pairs: pairs.flatMap((pair) => {
          const groups = words.get(pair);
          return groups?.length ? [lean({ id: pair.id, a: { name: pair.a!.name, file: pair.a!.file }, b: { name: pair.b!.name, file: pair.b!.file }, groups })] : [];
        }),
      })
    );
    const report = await folder.put(
      "report.html",
      reportHtml({ created, a, b, pairs, summary, prefer: options.prefer, offers: options.offers, view: options.view, words })
    );
    const nothing = `${labels[base === "a" ? "b" : "a"]} has nothing the ranking prefers.`;
    const offers = await folder.put("offers.txt", `${offersText(pairs, labels, base) || nothing}\n`);
    return {
      out: folder.dir,
      files: { json: written, report, words: wordsFile, offers, text },
      summary,
      rules: rulesMeta(options.rules),
      a: sourceCounts(a),
      b: sourceCounts(b),
      ...said([
        ...notes(a, options.rules),
        ...b.ruleNotes.map((note) => `${b.label}: ${note}`),
        ...[...leftOut].map((id) => `${id}: one workspace could not run it, so neither is ranked by it.`),
      ]),
    };
  });
}

/** A song as ranked without the findings of `rules`, its breaks counted again. */
function withoutRules(song: Song, rules: ReadonlySet<string>): Song {
  const findings = song.findings.filter((finding) => !rules.has(finding.rule));
  return { ...song, findings, breaks: countByTier(findings) };
}

/**
 * The songs of one source saved more than once, by their words: for each
 * song in a set, the set's other songs, each with how alike its words are to
 * that song's, and how many sets and songs there are.
 */
function copiesWithin(source: Source, markers: readonly RegExp[]): { byFile: Map<string, OtherCopy[]>; counts: { sets: number; songs: number } } {
  const { sets, summary } = findDuplicates(source.songs, { markers });
  const byFile = new Map<string, OtherCopy[]>();
  const songs = new Map(source.songs.map((s) => [s.file, s]));
  const shingles = (file: string) => shinglesOf(songWords(songs.get(file)!, markers));
  for (const set of sets) {
    const runs = new Map(set.copies.map((c) => [c.file, shingles(c.file)]));
    for (const copy of set.copies) {
      byFile.set(
        copy.file,
        set.copies
          .filter((other) => other !== copy)
          .map((other) => ({ name: other.name, file: other.file, similarity: Math.round(dice(runs.get(copy.file)!, runs.get(other.file)!) * 1000) / 1000 }))
      );
    }
  }
  return { byFile, counts: { sets: summary.sets, songs: summary.copies } };
}

export interface CheckWritten {
  out: string;
  files: { json: string; text: string };
  source: SourceCounts;
  rules: ReturnType<typeof rulesMeta>;
  /** Rule breaks, leaving out what a person excepted, and how many were excepted. */
  breaks: { total: number; byTier: [number, number, number]; songs: number; excepted: number };
  notes?: string[];
}

/**
 * Every rule break: `check.json`, where each is and what it says with the
 * line it is on, and `check.txt`, each with two slides either side.
 */
export async function writeCheck(
  out: string,
  source: Source,
  rules: LoadedRules,
  i18n: I18n,
  workspaces: readonly string[] = [],
  /** Where the rules were looked for, said when none were found. */
  searched?: readonly string[]
): Promise<CheckWritten> {
  const { dir, ...files } = await writeOut(out, "check", [...readFrom(source), ...workspaces], async (folder) => ({
    dir: folder.dir,
    json: await folder.put("check.json", json(checkResult(source, rules, i18n, searched))),
    text: await folder.put("check.txt", `${checkText(source, rules, i18n)}${failuresText(source)}\n`),
  }));
  const byTier: [number, number, number] = [0, 0, 0];
  let excepted = 0;
  for (const song of source.songs) {
    song.breaks.forEach((n, tier) => (byTier[tier] += n));
    excepted += song.findings.filter((f) => f.excepted !== undefined).length;
  }
  return {
    out: dir,
    files,
    source: sourceCounts(source),
    rules: rulesMeta(rules, searched),
    breaks: {
      total: byTier[0] + byTier[1] + byTier[2],
      byTier,
      songs: source.songs.filter((song) => song.findings.some((f) => f.excepted === undefined)).length,
      excepted,
    },
    ...said(notes(source, rules, searched)),
  };
}

export interface DuplicatesWritten {
  out: string;
  files: { json: string; text: string };
  source: SourceCounts;
  summary: DuplicatesSummary;
  /** The presentation playlists read for which copies they play, and how many playlists they hold. */
  playlists: { file?: string; count: number };
  notes?: string[];
}

/**
 * The songs of one workspace saved more than once, by their words:
 * `duplicates.json`, every set with each copy's playlists and how it
 * differs, the differing lines of a variant included, and `duplicates.txt`,
 * the same without lyrics. The team's line markers, from `rules`, are set
 * aside as the words are compared.
 */
export async function writeDuplicates(
  out: string,
  source: Source,
  options: { rules?: LoadedRules; minSimilarity?: number } = {},
  workspaces: readonly string[] = []
): Promise<DuplicatesWritten> {
  const notes: string[] = [];
  let read: Awaited<ReturnType<typeof readPresentationPlaylists>>;
  try {
    read = await readPresentationPlaylists(source.root);
  } catch (e) {
    // A file that will not open is the playlists' problem, not the copies': they are still listed.
    const errno = e as NodeJS.ErrnoException;
    if (!(e instanceof UserError) && !(typeof errno.code === "string" && errno.syscall)) throw e;
    notes.push(`The playlists could not be read, so no copy lists any: ${errno.message}`);
  }
  if (!read && !notes.length) notes.push("No presentation playlists found in this workspace, so no copy lists any.");
  const playlists = read?.playlists ?? [];
  const uses = playlistUses(playlists, source.songs.map((s) => s.file));
  const minSimilarity = options.minSimilarity;
  const { sets, summary } = findDuplicates(source.songs, { minSimilarity, markers: markersOf(options.rules?.set), uses });
  return writeOut(out, "duplicates", [...readFrom(source), ...workspaces], async (folder) => {
    const document = {
      format: "presenter-garage/duplicates",
      version: 1,
      created: new Date().toISOString(),
      source: sourceMeta(source),
      ...(options.rules ? { rules: rulesMeta(options.rules) } : {}),
      minSimilarity: minSimilarity ?? MIN_SIMILARITY,
      playlists: { file: read?.path, count: playlists.length },
      summary,
      sets,
    };
    return {
      out: folder.dir,
      files: {
        json: await folder.put("duplicates.json", json(document)),
        text: await folder.put("duplicates.txt", `${duplicatesText(sets, summary, source.kind === "database")}${failuresText(source)}\n`),
      },
      source: sourceCounts(source),
      summary,
      playlists: { ...(read ? { file: inRoot(source.root, read.path) } : {}), count: playlists.length },
      ...said(notes),
    };
  });
}
