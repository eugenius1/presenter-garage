import { markerPattern, type RuleSet } from "@presenter-garage/core/lib/rules";
import type { Song } from "./song";

/**
 * A song's words as a person singing them would compare them, and how alike
 * two songs' words are: what the duplicate finder (`duplicates.ts`) groups
 * one workspace's songs by, and what `compare` matches two workspaces' songs
 * by when neither their uuid nor their name does.
 *
 * Accents, case, punctuation, `_` written for `'`, spacing, where a line or
 * slide breaks, and the team's line markers (`x2`, `(bis)`) are all set
 * aside. Similarity is the share of three-word runs two songs have in
 * common (Dice), so one line two different songs share is a handful of runs
 * among a hundred, and a copy with an extra verse still shares nearly all
 * of its own.
 */

/** How alike two songs must be, from 0 to 1, to be one song: one of two verses missing still is. */
export const MIN_SIMILARITY = 0.5;

/** The line markers in a team's rules, each as an expression that removes every one from a line. */
export function markersOf(set: RuleSet | undefined): RegExp[] {
  return (set?.rules ?? []).flatMap((rule) => {
    if (rule.check !== "line-marker" || !rule.markers.length) return [];
    const pattern = markerPattern(rule.markers, rule.at ?? "end");
    return [new RegExp(pattern.source, `${pattern.flags}g`)];
  });
}

/** A line's words as the comparison reads them. */
export function lyricWords(line: string, markers: readonly RegExp[] = []): string[] {
  let text = line.normalize("NFC");
  for (const marker of markers) text = text.replace(marker, " ");
  return text
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .replace(/[_’‘ʼ`´]/g, "'")
    .toLocaleLowerCase("fr")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

const RUN = 3;

/** Every run of three words, or the words themselves for a song of fewer. */
export function shinglesOf(words: readonly string[]): Set<string> {
  const shingles = new Set<string>();
  if (words.length > 0 && words.length < RUN) shingles.add(words.join(" "));
  for (let i = 0; i + RUN <= words.length; i++) shingles.add(words.slice(i, i + RUN).join(" "));
  return shingles;
}

/** Every word of a song, in ProPresenter's order, as the comparison reads it. */
export const songWords = (song: Song, markers: readonly RegExp[] = []): string[] =>
  song.groups.flatMap((g) => g.slides.flatMap((s) => s.lines.flatMap((line) => lyricWords(line, markers))));

/** The share of runs two sets have in common, 0 to 1. */
export function dice(a: Set<string>, b: Set<string>): number {
  if (!a.size && !b.size) return 1;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let shared = 0;
  for (const s of small) if (large.has(s)) shared++;
  return (2 * shared) / (a.size + b.size);
}

/**
 * A run shared by more songs than this is a phrase, not a song: it does not
 * suggest pairs, though it still counts once a pair is compared. So two songs
 * whose only runs in common are such phrases are never compared, however
 * short they are; it takes a workspace of hundreds of songs all holding one
 * line for that to matter.
 */
export const COMMON_RUN = 300;

/**
 * Pairs of `as` and `bs` whose words are alike enough to be one song, each
 * song in one pair at most, the most alike taken first. Only songs sharing a
 * run few others share are compared, so two large workspaces are not set
 * against each other song by song. A song with no words is never matched.
 */
export function wordMatches(
  as: readonly Song[],
  bs: readonly Song[],
  options: { markers?: readonly RegExp[]; minSimilarity?: number } = {}
): { a: Song; b: Song; similarity: number }[] {
  const min = options.minSimilarity ?? MIN_SIMILARITY;
  const read = (songs: readonly Song[]) => songs.map((song) => ({ song, shingles: shinglesOf(songWords(song, options.markers)) })).filter((r) => r.shingles.size);
  const ra = read(as);
  const rb = read(bs);
  const postings = new Map<string, number[]>();
  rb.forEach((r, j) => {
    for (const s of r.shingles) {
      const list = postings.get(s);
      if (list) list.push(j);
      else postings.set(s, [j]);
    }
  });
  const candidates: { i: number; j: number; similarity: number }[] = [];
  ra.forEach((r, i) => {
    const others = new Set<number>();
    for (const s of r.shingles) {
      const list = postings.get(s);
      if (list && list.length <= COMMON_RUN) for (const j of list) others.add(j);
    }
    for (const j of others) {
      const b = rb[j].shingles;
      // Dice can be no more than this, whatever they share.
      if ((2 * Math.min(r.shingles.size, b.size)) / (r.shingles.size + b.size) < min) continue;
      const similarity = dice(r.shingles, b);
      if (similarity >= min) candidates.push({ i, j, similarity });
    }
  });
  // Most alike first, then by path, so the same workspaces always pair the same way.
  candidates.sort((x, y) => y.similarity - x.similarity || ra[x.i].song.file.localeCompare(ra[y.i].song.file) || rb[x.j].song.file.localeCompare(rb[y.j].song.file));
  const usedA = new Set<number>();
  const usedB = new Set<number>();
  const pairs: { a: Song; b: Song; similarity: number }[] = [];
  for (const { i, j, similarity } of candidates) {
    if (usedA.has(i) || usedB.has(j)) continue;
    usedA.add(i);
    usedB.add(j);
    pairs.push({ a: ra[i].song, b: rb[j].song, similarity: Math.round(similarity * 1000) / 1000 });
  }
  return pairs;
}
