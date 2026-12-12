import { createHash } from "node:crypto";
import { alignGroups } from "./diff";
import { itemsOf, type Item } from "./items";
import { wordMatches } from "./words";
import { nameKey, type Edited, type Group, type Song } from "./song";

/**
 * Two workspaces, song by song: which songs are the same song, how far apart
 * each pair is, and which version to keep, with the reason.
 */

/**
 * How a pair differs, least first. A pair is put in the first bucket that
 * holds it, so `spacing` means nothing but spacing changed.
 *
 * - `spacing`: the words are the same once spaces of every kind are folded,
 *   blank lines are dropped and `.,;:` at the end of a line is ignored; the
 *   group names are exactly the same.
 * - `groups`: the words are the same in that sense, and only group names
 *   differ, a non-breaking space where the other has a space included. That
 *   is a different group to ProPresenter, which matches names exactly.
 * - `renamed`: the same song (by uuid) under another name, however the words
 *   compare; `content` says how.
 */
export type Content = "identical" | "spacing" | "groups" | "different";
export type Bucket = Content | "renamed" | "onlyA" | "onlyB";
export const BUCKETS: readonly Bucket[] = ["identical", "spacing", "groups", "different", "renamed", "onlyA", "onlyB"];

export type Later = "a" | "b" | "same" | "unknown";

export interface Proposal {
  pick: "a" | "b";
  reason: string;
  /** A group only one side has is kept, and a person decides whether it goes: no pick here is to be taken without them. */
  decide?: true;
}

/**
 * One place the two versions differ: a pair of groups as the side-by-side
 * view lines them up, `row` being its place there. The rule breaks counted
 * are those in that group on each side, by tier. Tier 1 is compared first,
 * then 2, then 3, so tier 3 (the last cleanup, often broken on nearly every
 * slide) decides only where the others tie.
 */
/**
 * What settled a difference, in the ranking's order: fewer rule breaks of a
 * tier, the later edit date (and where that date came from), or the base
 * because nothing else told the two apart. `kept` is a group only one side
 * has, which nothing ranks: it is kept and left to a person. Spelling and
 * grammar are not judged here; a person or an agent reading the two does.
 */
export type DecidedBy =
  | { by: "rules"; tier: 1 | 2 | 3 }
  | { by: "date"; source: Edited["source"] }
  | { by: "base" }
  | { by: "kept" };

export interface Difference extends Proposal {
  row: number;
  group: string;
  decidedBy: DecidedBy;
  breaks: { a: [number, number, number]; b: [number, number, number] };
  /** What the difference breaks into, each a choice of its own. */
  items: Item[];
}

export interface Pair {
  /** Stable across runs of the same two workspaces: what a decision is filed under. */
  id: string;
  bucket: Bucket;
  /**
   * `words`: neither uuid nor name matched, but the words are alike enough
   * to be one song, `similarity` saying how alike. A person confirms it: two
   * songs can share most of their words and still be two.
   */
  matchedBy?: MatchedBy;
  similarity?: number;
  content?: Content;
  a?: Song;
  b?: Song;
  later?: Later;
  /** Absent for an identical pair, where there is nothing to choose. */
  proposed?: Proposal;
  /** For a pair whose words differ: each place they differ, with the version proposed there. */
  differences?: Difference[];
  /**
   * Of both versions' words, groups and macros: a plan made from decisions
   * about this pair refuses it once either version reads otherwise.
   */
  fingerprint: string;
  /** The other songs on each side that are this side's song saved again, by their words (`findDuplicates()`). */
  copies?: { a?: OtherCopy[]; b?: OtherCopy[] };
}

/** Another song of the same workspace with the same song's words. */
export interface OtherCopy {
  name: string;
  file: string;
  /** How alike its words are to this song's, 0 to 1. */
  similarity: number;
}

export type MatchedBy = "id" | "name" | "words";

export interface CompareOptions {
  labels: { a: string; b: string };
  /** The label whose version wins when nothing else tells two apart: the main workspace. */
  prefer?: string;
  /** The team's line markers, from `markersOf()`, set aside as words are matched. */
  markers?: readonly RegExp[];
  /** How alike two songs' words must be to be matched by them; `MIN_SIMILARITY` by default. */
  minSimilarity?: number;
}

export function compareSongs(as: readonly Song[], bs: readonly Song[], options: CompareOptions): Pair[] {
  const pairs: Pair[] = [];
  const usedB = new Set<Song>();
  const unmatched: Song[] = [];

  // By uuid first. A workspace can hold two copies of one song, copied in
  // ProPresenter and so sharing a uuid; among several, the one with the same
  // name is the match, and with no such one the uuid alone decides nothing.
  const byIdB = groupBy(bs, (s) => s.id);
  const idCountA = countBy(as, (s) => s.id);
  for (const a of as) {
    const candidates = (a.id ? byIdB.get(a.id) : undefined)?.filter((b) => !usedB.has(b)) ?? [];
    const b =
      candidates.find((c) => nameKey(c.name) === nameKey(a.name)) ??
      (candidates.length === 1 && idCountA.get(a.id) === 1 ? candidates[0] : undefined);
    if (b) {
      usedB.add(b);
      pairs.push(pairOf(a, b, "id", options));
    } else {
      unmatched.push(a);
    }
  }

  // Then by name: every match in the same folder first, so a song matched
  // across folders never takes the one another song has in its own folder.
  const byNameB = groupBy(
    bs.filter((b) => !usedB.has(b)),
    (s) => nameKey(s.name)
  );
  const free = (a: Song) => byNameB.get(nameKey(a.name))?.filter((b) => !usedB.has(b)) ?? [];
  const matched = new Map<Song, Song>();
  for (const pass of [(a: Song, b: Song) => folderKey(b) === folderKey(a), () => true]) {
    for (const a of unmatched) {
      if (matched.has(a)) continue;
      const b = free(a).find((c) => pass(a, c));
      if (b) {
        usedB.add(b);
        matched.set(a, b);
      }
    }
  }
  const left: Song[] = [];
  for (const a of unmatched) {
    const b = matched.get(a);
    if (b) pairs.push(pairOf(a, b, "name", options));
    else left.push(a);
  }

  // Then by words, among what is left: a song saved under another name, or a version that drifted.
  const byWords = new Map<Song, { b: Song; similarity: number }>();
  for (const { a, b, similarity } of wordMatches(left, bs.filter((b) => !usedB.has(b)), options)) {
    byWords.set(a, { b, similarity });
    usedB.add(b);
  }
  for (const a of left) {
    const match = byWords.get(a);
    pairs.push(match ? pairOf(a, match.b, "words", options, match.similarity) : alone(a, "a", options));
  }
  for (const b of bs) if (!usedB.has(b)) pairs.push(alone(b, "b", options));

  const first = (p: Pair) => (p.a ?? p.b)!;
  return pairs.sort((x, y) => first(x).name.localeCompare(first(y).name, "fr") || first(x).file.localeCompare(first(y).file));
}

/** A song only one side has. */
export function alone(song: Song, side: "a" | "b", options: CompareOptions): Pair {
  return {
    id: `${side}:${song.file}`,
    bucket: side === "a" ? "onlyA" : "onlyB",
    [side]: song,
    proposed: { pick: side, reason: `only in ${options.labels[side]}` },
    fingerprint: side === "a" ? fingerprintOf(song) : fingerprintOf(undefined, song),
  };
}

/** Two songs set against each other, matched by `matchedBy`. */
export function pairOf(a: Song, b: Song, matchedBy: MatchedBy, options: CompareOptions, similarity?: number): Pair {
  const content = contentOf(a.groups, b.groups);
  const renamed = nameKey(a.name) !== nameKey(b.name);
  const later = laterOf(a.edited, b.edited);
  const differences = content === "identical" ? undefined : differencesOf(a, b, later, options);
  return {
    id: `a:${a.file}|b:${b.file}`,
    bucket: renamed ? "renamed" : content,
    matchedBy,
    ...(similarity !== undefined && { similarity }),
    content,
    a,
    b,
    later,
    proposed: differences && propose(differences, options),
    differences,
    fingerprint: fingerprintOf(a, b),
  };
}

/** What `Pair.fingerprint` is: both versions' groups, hashed, short enough to read. */
export function fingerprintOf(a?: Song, b?: Song): string {
  return createHash("sha256")
    .update(JSON.stringify([a?.groups ?? null, b?.groups ?? null]))
    .digest("hex")
    .slice(0, 16);
}

const SPACES = /[\s   ]+/g;

/** A line as `spacing` compares it: spaces folded and end punctuation dropped. */
export function looseLine(line: string): string {
  return line
    .replace(SPACES, " ")
    .trim()
    .replace(/[\s.,;:]+$/, "");
}

export function contentOf(a: readonly Group[], b: readonly Group[]): Content {
  const words = (groups: readonly Group[]) =>
    JSON.stringify(groups.map((g) => g.slides.map((s) => [s.macros, s.lines.map(looseLine).filter(Boolean)])));
  const names = (groups: readonly Group[]) => JSON.stringify(groups.map((g) => g.name));
  if (JSON.stringify(a) === JSON.stringify(b)) return "identical";
  if (words(a) !== words(b)) return "different";
  return names(a) === names(b) ? "spacing" : "groups";
}

/**
 * When a version was last edited, as far as the ranking trusts it: only a
 * date from a ProPresenter 22 workspace's own history of edits. A `.pro`
 * file's date is never one. ProPresenter 20 and 21 moved it whenever a song
 * was shown -- in 493 of 919 files of one workspace and 367 of 619 of another
 * it equals the date last shown to the minute, and is never earlier -- so it
 * says "edited or shown", which is shown in the report and decides nothing.
 */
export const editedAt = (e: Edited): string | undefined => (e.source === "history" ? e.at : undefined);

/**
 * Which side was edited later, by `editedAt()`. A ProPresenter 22 document
 * no one has edited since the upgrade has no such date, but cannot be later
 * than the upgrade, which is enough against one edited after it.
 */
export function laterOf(a: Edited, b: Edited): Later {
  const [x, y] = [editedAt(a), editedAt(b)];
  if (x && y) return x > y ? "a" : x < y ? "b" : "same";
  if (x && b.notAfter && x > b.notAfter) return "a";
  if (y && a.notAfter && y > a.notAfter) return "b";
  return "unknown";
}

/** Which side is the base, the workspace the merge is made into: the main one, or the first named. */
export function baseOf({ labels, prefer }: CompareOptions): "a" | "b" {
  return prefer === labels.b ? "b" : "a";
}

/**
 * Each place the versions differ, and which to take there, in the order the
 * plan settles a conflict: fewer rule breaks in that group, tier 1, then 2,
 * then 3, then the later edit since the upgrade (`laterOf()`), then the base. A
 * group only one side has is kept and flagged for a person. Spelling is not
 * judged here: that is for a person reading the two.
 */
function differencesOf(a: Song, b: Song, later: Later, options: CompareOptions): Difference[] {
  const { labels } = options;
  const base = baseOf(options);
  const breaksIn = (song: Song, group: Group | undefined): [number, number, number] => {
    const index = group ? song.groups.indexOf(group) : -1;
    const counts: [number, number, number] = [0, 0, 0];
    // A finding about several groups, as a slide style one is, counts once in each.
    for (const f of song.findings) if (f.groups.includes(index) && f.excepted === undefined) counts[f.tier - 1]++;
    return counts;
  };
  const differences: Difference[] = [];
  alignGroups(a.groups, b.groups).forEach(([ga, gb], row) => {
    if (JSON.stringify(ga) === JSON.stringify(gb)) return;
    const breaks = { a: breaksIn(a, ga), b: breaksIn(b, gb) };
    const group = (ga ?? gb)!.name;
    const items = itemsOf(row, ga, gb, base, labels);
    // A group only one side has is never proposed for dropping, by its breaks,
    // its dates or the base: losing a verse is not a tidy-up. It is kept and
    // left for a person to decide.
    if (!ga || !gb) {
      const keep = ga ? "a" : "b";
      differences.push({ row, group, decidedBy: { by: "kept" }, breaks, items, pick: keep, reason: `only ${labels[keep]} has this group: kept, for you to decide`, decide: true });
      return;
    }
    for (const tier of [0, 1, 2] as const) {
      if (breaks.a[tier] !== breaks.b[tier]) {
        const pick = breaks.a[tier] < breaks.b[tier] ? "a" : "b";
        const other = pick === "a" ? "b" : "a";
        differences.push({ row, group, decidedBy: { by: "rules", tier: (tier + 1) as 1 | 2 | 3 }, breaks, items, pick, reason: `fewer tier ${tier + 1} rule breaks: ${labels[pick]} has ${breaks[pick][tier]}, ${labels[other]} ${breaks[other][tier]}` });
        return;
      }
    }
    if (later === "a" || later === "b") {
      const date = (e: Edited) => editedAt(e)?.slice(0, 10) ?? (e.notAfter ? `not after ${e.notAfter.slice(0, 10)}` : "no date");
      differences.push({
        row,
        group,
        decidedBy: { by: "date", source: (later === "a" ? a.edited : b.edited).source },
        breaks,
        items,
        pick: later,
        reason: `${labels[later]} edited later (${date(later === "a" ? a.edited : b.edited)} against ${date(later === "a" ? b.edited : a.edited)})`,
      });
      return;
    }
    const why = later === "same" ? "edited at the same time" : "no edit dates since the upgrade to tell them apart";
    differences.push({ row, group, decidedBy: { by: "base" }, breaks, items, pick: base, reason: `${why}; ${labels[base]} is the base` });
  });
  return differences;
}

/**
 * The song as a whole: the base, unless every difference is better taken
 * from the other side, in which case that side's version is the song. A song
 * with a group only one side has is left to a person, however it is proposed.
 */
function propose(differences: readonly Difference[], options: CompareOptions): Proposal {
  const { labels } = options;
  const base = baseOf(options);
  const other = base === "a" ? "b" : "a";
  const taken = differences.filter((d) => d.pick === other);
  const kept = differences.filter((d) => d.decide).length;
  const decide = kept > 0 ? ({ decide: true } as const) : {};
  if (differences.length === 1) return { pick: differences[0].pick, reason: differences[0].reason, ...decide };
  // A kept group is not better on the side that has it, only there: say so rather than call it better.
  const keptNote = kept === 0 ? "" : `; ${kept === 1 ? "1 group" : `${kept} groups`} only one side has, kept for you to decide`;
  if (differences.length > 0 && taken.length === differences.length) {
    const why = kept === 0 ? `${labels[other]} is better at all ${differences.length} differences` : `take ${labels[other]}'s version at all ${differences.length} differences`;
    return { pick: other, reason: why + keptNote, ...decide };
  }
  if (taken.length === 0) {
    const why = kept === 0 ? `${labels[base]} is better or as good at all ${differences.length} differences` : `keep ${labels[base]}'s version at all ${differences.length} differences`;
    return { pick: base, reason: why + keptNote, ...decide };
  }
  return { pick: base, reason: `${labels[base]} is the base; take ${labels[other]}'s version at ${taken.length} of ${differences.length} differences${keptNote}`, ...decide };
}

/**
 * The differences where the workspace that is not the base has the version
 * the ranking prefers, by a rule or by an edit date: what it has to offer.
 * A pick by default is not among them, nor a group only it has, since
 * nothing ranked it; that is a person's to decide.
 */
export function offered(pair: Pair, base: "a" | "b"): Difference[] {
  return (pair.differences ?? []).filter((d) => d.pick !== base && (d.decidedBy.by === "rules" || d.decidedBy.by === "date"));
}

/** A decider as a word or two, for the summary and the report. */
export function decidedByText(d: DecidedBy, labels: { a: string; b: string }, base: "a" | "b"): string {
  switch (d.by) {
    case "rules":
      return `rule breaks, tier ${d.tier}`;
    case "date":
      return `edit date (${DATE_SOURCES[d.source]})`;
    case "base":
      return `${labels[base]} by default`;
    case "kept":
      return "nothing: kept for you to decide";
  }
}

/** Where an edit date came from, in words: the report's side panel says it the same way. */
export const DATE_SOURCES: Record<Edited["source"], string> = {
  file: "edited or shown, by the .pro file; never decides",
  modified: "edited or shown, by the file's date on disk; never decides",
  history: "the workspace's history",
  beforeUpgrade: "edited or shown before the upgrade, by the .pro file; never decides",
  none: "unknown",
};

/** Every kind of decider, as the summary counts them. */
export type Decider = "tier1" | "tier2" | "tier3" | "date" | "base" | "kept";
const deciderOf = (d: DecidedBy): Decider => (d.by === "rules" ? `tier${d.tier}` : d.by);

export interface Summary {
  a: { label: string; songs: number; failures: number };
  b: { label: string; songs: number; failures: number };
  matched: number;
  byId: number;
  byName: number;
  /** Matched by their words alone: for a person to confirm. */
  byWords: number;
  /** Songs saved more than once within each side, by their words: sets, and the songs in them. */
  duplicates?: { a: { sets: number; songs: number }; b: { sets: number; songs: number } };
  buckets: Record<Bucket, number>;
  /** The workspace a plan from the decisions writes into. */
  base: "a" | "b";
  /** Over the pairs that differ (not identical, matched): who edited later. */
  later: Record<Later, number>;
  /** Every difference, by what decided it. */
  decidedBy: Record<Decider, number>;
  /** The songs where the workspace that is not the base has a difference the ranking prefers: `offered()`. */
  offers: number;
}

export function summarise(
  pairs: readonly Pair[],
  a: { label: string; songs: number; failures: number },
  b: typeof a,
  base: "a" | "b"
): Summary {
  const buckets = Object.fromEntries(BUCKETS.map((k) => [k, 0])) as Record<Bucket, number>;
  const later: Record<Later, number> = { a: 0, b: 0, same: 0, unknown: 0 };
  const decidedBy: Record<Decider, number> = { tier1: 0, tier2: 0, tier3: 0, date: 0, base: 0, kept: 0 };
  let offers = 0;
  let byId = 0;
  let byName = 0;
  let byWords = 0;
  for (const pair of pairs) {
    buckets[pair.bucket]++;
    if (pair.matchedBy === "id") byId++;
    if (pair.matchedBy === "name") byName++;
    if (pair.matchedBy === "words") byWords++;
    if (pair.later && pair.content !== "identical") later[pair.later]++;
    for (const d of pair.differences ?? []) decidedBy[deciderOf(d.decidedBy)]++;
    if (offered(pair, base).length > 0) offers++;
  }
  return { a, b, base, matched: byId + byName + byWords, byId, byName, byWords, buckets, later, decidedBy, offers };
}

/** The summary as a person reads it at a terminal. No lyrics, only counts. */
export function summaryText(s: Summary): string {
  const pad = (n: number) => String(n).padStart(5);
  const { a, b } = s;
  const d = s.decidedBy;
  const other = s.base === "a" ? "b" : "a";
  const laterText = `${a.label} edited later: ${s.later.a}, ${b.label}: ${s.later.b}, same: ${s.later.same}, no dates: ${s.later.unknown}`;
  return [
    `${a.label}: ${a.songs} songs${a.failures ? `, ${a.failures} unreadable` : ""} · ${b.label}: ${b.songs} songs${b.failures ? `, ${b.failures} unreadable` : ""}`,
    `Matched ${s.matched} songs (by ID ${s.byId}, by name ${s.byName}, by words ${s.byWords}${s.byWords ? ": check those are one song" : ""})`,
    ...(s.duplicates
      ? [
          `Saved more than once, by their words: in ${a.label} ${s.duplicates.a.sets} sets (${s.duplicates.a.songs} songs), ` +
            `in ${b.label} ${s.duplicates.b.sets} sets (${s.duplicates.b.songs} songs)`,
        ]
      : []),
    `${pad(s.buckets.identical)} identical`,
    `${pad(s.buckets.spacing)} spacing or end punctuation only`,
    `${pad(s.buckets.groups)} group names only`,
    `${pad(s.buckets.different)} real differences`,
    `${pad(s.buckets.renamed)} renamed`,
    `      (of the ones that differ, ${laterText})`,
    `Only in ${a.label}: ${s.buckets.onlyA} · only in ${b.label}: ${s.buckets.onlyB}`,
    `Differences decided by rule breaks: tier 1 ${d.tier1}, tier 2 ${d.tier2}, tier 3 ${d.tier3}; by edit date ${d.date}; ` +
      `${s[s.base].label} by default ${d.base}; kept for you ${d.kept}`,
    `${s[other].label} has something the ranking prefers in ${s.offers} ${s.offers === 1 ? "song" : "songs"}`,
  ].join("\n");
}

/**
 * The songs the workspace that is not the base has something to offer in,
 * each difference it is preferred at with what decided it: group names and
 * counts, no lyrics.
 */
export function offersText(pairs: readonly Pair[], labels: { a: string; b: string }, base: "a" | "b"): string {
  const offering = pairs.flatMap((pair) => {
    const offers = offered(pair, base);
    return offers.length ? [{ song: (pair[base] ?? pair.a ?? pair.b)!, offers }] : [];
  });
  // Two songs of one name, in different folders, are told apart by their file.
  const names = countBy(offering, ({ song }) => song.name);
  const lines: string[] = [];
  for (const { song, offers } of offering) {
    lines.push(names.get(song.name)! > 1 ? `${song.name} (${song.file}):` : `${song.name}:`);
    for (const d of offers) lines.push(`  [${d.group}] ${decidedByText(d.decidedBy, labels, base)}`);
  }
  return lines.join("\n");
}

function groupBy<T, K>(items: readonly T[], key: (item: T) => K | undefined): Map<K, T[]> {
  const map = new Map<K, T[]>();
  for (const item of items) {
    const k = key(item);
    if (k === undefined) continue;
    const list = map.get(k);
    if (list) list.push(item);
    else map.set(k, [item]);
  }
  return map;
}

function countBy<T, K>(items: readonly T[], key: (item: T) => K | undefined): Map<K | undefined, number> {
  const map = new Map<K | undefined, number>();
  for (const item of items) map.set(key(item), (map.get(key(item)) ?? 0) + 1);
  return map;
}

const folderKey = (song: Song) => nameKey(song.file.split("/").slice(0, -1).join("/"));
