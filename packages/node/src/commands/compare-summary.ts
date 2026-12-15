import { BUCKETS, offered, type Bucket, type DecidedBy, type Later, type Pair } from "./compare";
import type { WordCounts } from "./word-changes";

/**
 * A comparison in counts, for the command line's answer, the MCP server's
 * and the report's header: how many songs matched and how, how they
 * differ, what decided each difference, and how many songs' words differ.
 * No lyrics.
 */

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
  /** The songs whose words differ once layout is set aside, and their changes by size (`word-changes.ts`). */
  words?: WordCounts;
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
    ...(s.words
      ? [
          `Words differ in ${s.words.songs} ${s.words.songs === 1 ? "song" : "songs"}, line breaks, spacing and end punctuation aside: ` +
            `${s.words.small} small ${s.words.small === 1 ? "change" : "changes"}, ${s.words.large} large`,
        ]
      : []),
  ].join("\n");
}
