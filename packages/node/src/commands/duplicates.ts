import { markerPattern, type RuleSet } from "@presenter-garage/core/lib/rules";
import type { PlaylistUse } from "../playlists";
import { laterOf } from "./compare";
import { lcs } from "./diff";
import type { Edited, Song } from "./song";

/**
 * The songs in one library that are the same song saved more than once,
 * found by their words rather than their names: copies made under another
 * name, and versions that drifted apart (a verse added, the groups put in
 * another order, a line reworded). Read-only: it says which copies there
 * are and how each differs, and a person decides which to keep.
 *
 * Words are compared as a person singing them would: accents, case,
 * punctuation, `_` written for `'`, spacing, where a line or slide breaks,
 * and the team's line markers (`x2`, `(bis)`) all set aside. Similarity is
 * the share of three-word runs two copies have in common (Dice), so one
 * line two different songs share is a handful of runs among a hundred, and
 * a copy with an extra verse still shares nearly all of its own.
 */

/** How alike two copies must be, from 0 to 1, to be reported as one song: one of two verses missing still is. */
export const MIN_SIMILARITY = 0.5;

/**
 * How a copy compares with the set's reference.
 *
 * - `identical`: everything on screen is the same, group names and macros included.
 * - `sameWords`: the same words in the same order once normalised; `differs` says what is not the same.
 * - `reordered`: the same groups, word for word, in another order.
 * - `variant`: alike enough to be one song, but the words differ; `groups` says where.
 */
export type Likeness = "identical" | "sameWords" | "reordered" | "variant";

/** What two copies with the same words differ in. */
export type Layout = "spelling" | "lineBreaks" | "slides" | "groupBreaks" | "groupNames" | "macros";

/** Where two copies' groups differ, each group by its name. */
export interface GroupDifferences {
  /** Groups this copy has that the reference has nothing like. */
  extra: string[];
  /** The reference's groups this copy has nothing like. */
  missing: string[];
  /** Groups both have under one name, whose words differ. */
  changed: string[];
  /** The groups both have, word for word, come in another order. */
  order: boolean;
}

export interface Copy {
  name: string;
  /** Inside the library, as `readSource` gives it. */
  file: string;
  /** The presentation's uuid: what names it in a ProPresenter 22 workspace. */
  id?: string;
  edited: Edited;
  groups: number;
  slides: number;
  /** The playlists that play it; empty for none. */
  playlists: PlaylistUse[];
  /** `reference` for the copy the others are described against, which is not a recommendation to keep it. */
  likeness: "reference" | Likeness;
  /**
   * Against the reference, 0 to 1: 1 for the reference itself and for the
   * same words. Below the minimum for a copy joined to the set through
   * another copy it is alike enough.
   */
  similarity: number;
  /** For `sameWords`. */
  differs?: Layout[];
  /** For `reordered` and `variant`. */
  groupDifferences?: GroupDifferences;
  /**
   * For a `variant`: the lines (as written) this copy has and the reference
   * has not, and the other way round, normalised as the comparison reads
   * them, up to 20 on each side. Lyrics: for the report's files, never an answer.
   */
  lines?: { extra: string[]; missing: string[] };
}

export interface DuplicateSet {
  /** The reference's name. */
  name: string;
  /** `exact` when every copy has the reference's words in its order; `variants` when one differs. */
  kind: "exact" | "variants";
  /** The reference first, then the others, most alike first. */
  copies: Copy[];
}

export interface DuplicatesSummary {
  songs: number;
  /** Songs with no words to compare, left out. */
  withoutWords: number;
  sets: number;
  exact: number;
  variants: number;
  /** Songs in a set, every set's copies counted. */
  copies: number;
}

export interface DuplicatesOptions {
  minSimilarity?: number;
  /** The team's line markers, from `markersOf()`, removed before words are compared. */
  markers?: readonly RegExp[];
  /** Which playlists play each song, by its `file`. */
  uses?: ReadonlyMap<string, PlaylistUse[]>;
}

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

interface ReadGroup {
  name: string;
  /** The group's words, joined. */
  key: string;
}

/** A song as the comparison reads it. */
interface Read {
  song: Song;
  /** Every word, in ProPresenter's stored order, joined. */
  key: string;
  shingles: Set<string>;
  groups: ReadGroup[];
  /** Each slide's line keys. */
  slides: string[][];
  /** Each line key, with the line as first written. */
  lines: Map<string, string>;
}

const RUN = 3;

function readSong(song: Song, markers: readonly RegExp[]): Read {
  const words: string[] = [];
  const groups: ReadGroup[] = [];
  const slides: string[][] = [];
  const keyed = new Map<string, string>();
  for (const group of song.groups) {
    const own: string[] = [];
    for (const slide of group.slides) {
      const lines: string[] = [];
      for (const line of slide.lines) {
        const lw = lyricWords(line, markers);
        if (lw.length) {
          lines.push(lw.join(" "));
          if (!keyed.has(lw.join(" "))) keyed.set(lw.join(" "), line);
        }
        own.push(...lw);
      }
      slides.push(lines);
    }
    words.push(...own);
    groups.push({ name: group.name, key: own.join(" ") });
  }
  const shingles = new Set<string>();
  if (words.length > 0 && words.length < RUN) shingles.add(words.join(" "));
  for (let i = 0; i + RUN <= words.length; i++) shingles.add(words.slice(i, i + RUN).join(" "));
  return { song, key: words.join(" "), shingles, groups, slides, lines: keyed };
}

function dice(a: Set<string>, b: Set<string>): number {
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
 * short they are; it takes a library of hundreds of songs all holding one
 * line for that to matter.
 */
const COMMON_RUN = 300;

/**
 * Every set of songs that are one song. Songs with the same words are one
 * set however alike their other copies are; sets are then joined wherever
 * one song in each is alike enough, so a chain of versions stays together.
 */
export function findDuplicates(songs: readonly Song[], options: DuplicatesOptions = {}): { sets: DuplicateSet[]; summary: DuplicatesSummary } {
  const min = options.minSimilarity ?? MIN_SIMILARITY;
  const reads = songs.map((song) => readSong(song, options.markers ?? []));
  const worded = reads.filter((r) => r.key);

  const byKey = new Map<string, Read[]>();
  for (const r of worded) push(byKey, r.key, r);
  const buckets = [...byKey.values()];
  const parent = buckets.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));

  // Pairs worth comparing: those sharing a run few songs have, gathered one
  // song at a time so a large library never holds every pair at once.
  const postings = new Map<string, number[]>();
  buckets.forEach((bucket, i) => {
    for (const s of bucket[0].shingles) push(postings, s, i);
  });
  buckets.forEach((bucket, i) => {
    const a = bucket[0].shingles;
    const others = new Set<number>();
    for (const s of a) {
      const list = postings.get(s)!;
      if (list.length > COMMON_RUN) continue;
      for (const j of list) if (j > i) others.add(j);
    }
    for (const j of others) {
      if (find(i) === find(j)) continue;
      const b = buckets[j][0].shingles;
      // Dice can be no more than this, whatever they share.
      if ((2 * Math.min(a.size, b.size)) / (a.size + b.size) < min) continue;
      if (dice(a, b) >= min) parent[find(i)] = find(j);
    }
  });

  const clusters = new Map<number, Read[]>();
  buckets.forEach((bucket, i) => push(clusters, find(i), ...bucket));
  const sets = [...clusters.values()]
    .filter((members) => members.length > 1)
    .map((members) => setOf(members, options.uses ?? new Map()))
    .sort((x, y) => x.name.localeCompare(y.name, "fr") || x.copies[0].file.localeCompare(y.copies[0].file));
  const exact = sets.filter((s) => s.kind === "exact").length;
  return {
    sets,
    summary: {
      songs: songs.length,
      withoutWords: reads.length - worded.length,
      sets: sets.length,
      exact,
      variants: sets.length - exact,
      copies: sets.reduce((n, s) => n + s.copies.length, 0),
    },
  };
}

const entries = (uses: readonly PlaylistUse[] | undefined) => (uses ?? []).reduce((n, u) => n + u.entries, 0);

/**
 * One set, described against its reference: the copy most like the others
 * (so the differences listed are the fewest), then the one most playlists
 * play, then the one edited last, then the first by path.
 */
function setOf(members: Read[], uses: ReadonlyMap<string, PlaylistUse[]>): DuplicateSet {
  const total = members.map((m) => members.reduce((sum, o) => sum + (o === m ? 0 : dice(m.shingles, o.shingles)), 0));
  const order = members
    .map((m, i) => ({ m, total: total[i] }))
    .sort(
      (x, y) =>
        y.total - x.total ||
        entries(uses.get(y.m.song.file)) - entries(uses.get(x.m.song.file)) ||
        later(x.m.song.edited, y.m.song.edited) ||
        x.m.song.file.localeCompare(y.m.song.file)
    );
  const reference = order[0].m;
  const copies = members.map((m) => copyOf(m, reference, uses.get(m.song.file) ?? []));
  const [first, ...rest] = [copies[members.indexOf(reference)], ...copies.filter((_, i) => members[i] !== reference)];
  rest.sort((x, y) => y.similarity - x.similarity || x.file.localeCompare(y.file));
  const kind = rest.every((c) => c.likeness === "identical" || c.likeness === "sameWords") ? "exact" : "variants";
  return { name: reference.song.name, kind, copies: [first, ...rest] };
}

/** Negative when `a` was edited later, so a sort puts it first. */
function later(a: Edited, b: Edited): number {
  const which = laterOf(a, b);
  return which === "a" ? -1 : which === "b" ? 1 : 0;
}

function copyOf(read: Read, reference: Read, playlists: PlaylistUse[]): Copy {
  const { song } = read;
  const base = {
    name: song.name,
    file: song.file,
    ...(song.id ? { id: song.id } : {}),
    edited: song.edited,
    groups: song.groups.length,
    slides: song.groups.reduce((n, g) => n + g.slides.length, 0),
    playlists,
  };
  if (read === reference) return { ...base, likeness: "reference", similarity: 1 };
  if (read.key === reference.key) {
    const differs = layoutDifferences(read, reference);
    return differs.length ? { ...base, likeness: "sameWords", similarity: 1, differs } : { ...base, likeness: "identical", similarity: 1 };
  }
  const similarity = Math.round(dice(read.shingles, reference.shingles) * 1000) / 1000;
  const groupDifferences = groupDifferencesOf(read.groups, reference.groups);
  const reordered = !groupDifferences.extra.length && !groupDifferences.missing.length && !groupDifferences.changed.length;
  if (reordered) return { ...base, likeness: "reordered", similarity, groupDifferences };
  return { ...base, likeness: "variant", similarity, groupDifferences, lines: lineDifferences(read, reference) };
}

/** What two songs with the same words differ in, from what the eye sees first to last. */
function layoutDifferences(a: Read, b: Read): Layout[] {
  const out: Layout[] = [];
  const same = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y);
  const flat = (song: Song) => song.groups.flatMap((g) => g.slides.flatMap((s) => s.lines));
  const text = (song: Song) => flat(song).join(" ").replace(/\s+/g, " ").trim();
  if (text(a.song) !== text(b.song)) out.push("spelling");
  const slideWords = (r: Read) => r.slides.map((lines) => lines.join(" "));
  if (!same(slideWords(a), slideWords(b))) out.push("slides");
  else if (!same(a.slides, b.slides)) out.push("lineBreaks");
  // The same slides can be split between the groups differently: a slide in the verse in one, the chorus in the other.
  if (!same(a.song.groups.map((g) => g.slides.length), b.song.groups.map((g) => g.slides.length))) out.push("groupBreaks");
  if (!same(a.song.groups.map((g) => g.name), b.song.groups.map((g) => g.name))) out.push("groupNames");
  const macros = (song: Song) => song.groups.flatMap((g) => g.slides.map((s) => s.macros));
  if (!same(macros(a.song), macros(b.song))) out.push("macros");
  return out;
}

/** A group name as two copies would agree on it: case and spacing aside. */
const nameOf = (name: string) => name.replace(/\s+/gu, " ").trim().toLocaleLowerCase("fr");

/**
 * Which groups one copy has that the other has nothing like, by their words;
 * those left on both sides under one name are the same group reworded.
 */
function groupDifferencesOf(mine: readonly ReadGroup[], theirs: readonly ReadGroup[]): GroupDifferences {
  const a = mine.filter((g) => g.key);
  const b = theirs.filter((g) => g.key);
  // The longest run of groups both have in the same order, so a chorus sung
  // twice and dropped once is a group missing, not the rest moved.
  const pairs = lcs(a.map((g) => g.key), b.map((g) => g.key));
  const takenA = new Set(pairs.map(([i]) => i));
  const takenB = new Set(pairs.map(([, j]) => j));
  // What that run leaves out but the other side has word for word was moved.
  let order = false;
  a.forEach((group, i) => {
    if (takenA.has(i)) return;
    const j = b.findIndex((t, k) => !takenB.has(k) && t.key === group.key);
    if (j < 0) return;
    takenA.add(i);
    takenB.add(j);
    order = true;
  });
  const extra = a.filter((_, i) => !takenA.has(i));
  const missing = b.filter((_, j) => !takenB.has(j));
  const changed: string[] = [];
  for (const group of [...extra]) {
    const twin = missing.findIndex((m) => nameOf(m.name) === nameOf(group.name));
    if (twin < 0) continue;
    changed.push(group.name);
    extra.splice(extra.indexOf(group), 1);
    missing.splice(twin, 1);
  }
  return { extra: extra.map((g) => g.name), missing: missing.map((g) => g.name), changed, order };
}

/** How many lines each side of a variant lists, so one copy of a long song does not fill the report; the README says so. */
const MAX_LINES = 20;

/** The lines, as first written, whose words one copy has and the other has not. */
function lineDifferences(mine: Read, theirs: Read): { extra: string[]; missing: string[] } {
  const only = (x: Map<string, string>, y: Map<string, string>) =>
    [...x].filter(([key]) => !y.has(key)).map(([, line]) => line).slice(0, MAX_LINES);
  return { extra: only(mine.lines, theirs.lines), missing: only(theirs.lines, mine.lines) };
}

function push<K, V>(map: Map<K, V[]>, key: K, ...values: V[]): void {
  const list = map.get(key);
  if (list) list.push(...values);
  else map.set(key, values);
}

const LIKENESS: Record<Copy["likeness"], string> = {
  reference: "reference",
  identical: "identical",
  sameWords: "same words",
  reordered: "reordered",
  variant: "variant",
};

const LAYOUT: Record<Layout, string> = {
  spelling: "spelling or punctuation",
  lineBreaks: "line breaks",
  slides: "slide breaks",
  groupBreaks: "which slides each group holds",
  groupNames: "group names",
  macros: "macros",
};

/** When a copy was last edited, as a date, or what is known instead. */
function editedText(edited: Edited): string {
  if (edited.at) return `edited ${edited.at.slice(0, 10)}`;
  return edited.notAfter ? `edited not after ${edited.notAfter.slice(0, 10)}` : "no edit date";
}

/**
 * The sets as a person reads them: each copy's path (and uuid in a
 * workspace), when it was edited, its size, the playlists that play it, and
 * how it differs from the reference by group name. No lyrics: those are in
 * the JSON beside it.
 */
export function duplicatesText(sets: readonly DuplicateSet[], summary: DuplicatesSummary, workspace: boolean): string {
  const out = [summaryLine(summary)];
  for (const set of sets) {
    out.push("", `${set.name}: ${set.copies.length} ${set.kind === "exact" ? "exact copies" : "copies, with variants"}`);
    for (const copy of set.copies) {
      const percent = copy.likeness === "reordered" || copy.likeness === "variant" ? ` ${Math.round(copy.similarity * 100)}%` : "";
      const differs = copy.differs ? ` (${copy.differs.map((d) => LAYOUT[d]).join(", ")})` : "";
      const playlists = copy.playlists.length
        ? copy.playlists.map((p) => `${p.playlist}${p.entries > 1 ? ` (×${p.entries})` : ""}`).join(", ")
        : "none";
      out.push(
        `  ${LIKENESS[copy.likeness]}${percent}${differs}: ${copy.file}${workspace && copy.id ? ` [${copy.id}]` : ""}`,
        `      ${editedText(copy.edited)} · ${count(copy.groups, "group")}, ${count(copy.slides, "slide")} · playlists: ${playlists}`
      );
      const g = copy.groupDifferences;
      if (g) {
        const parts = [
          g.extra.length ? `only here: ${nameList(g.extra)}` : "",
          g.missing.length ? `missing: ${nameList(g.missing)}` : "",
          g.changed.length ? `reworded: ${nameList(g.changed)}` : "",
          g.order ? "groups in another order" : "",
        ].filter(Boolean);
        if (parts.length) out.push(`      ${parts.join(" · ")}`);
      }
    }
  }
  return out.join("\n");
}

/** Group names, each once, with how often one stands in the song more than once: `Refrain (×3)`. */
function nameList(names: readonly string[]): string {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return [...counts].map(([name, n]) => (n > 1 ? `${name} (×${n})` : name)).join(", ");
}

const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;

/** The counts, in one line. */
export function summaryLine(s: DuplicatesSummary): string {
  const sets = s.sets === 1 ? "1 song saved more than once" : `${s.sets} songs saved more than once`;
  const detail = s.sets ? ` (${s.exact} exact, ${s.variants} with variants; ${s.copies} copies in all)` : "";
  const empty = s.withoutWords ? `; ${s.withoutWords} with no words left out` : "";
  return `${s.songs} songs: ${sets}${detail}${empty}`;
}
