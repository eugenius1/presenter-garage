import fs from "node:fs/promises";
import { LibraryError } from "../library";
import type { MatchedBy } from "./compare";
import type { Side } from "./items";
import type { Source } from "./source";

/**
 * What a plan from decisions reads: a comparison's `compare.json` and the
 * `decisions.json` a person saved from its report, each checked to be what
 * it says rather than trusted as typed, since either can be edited by hand.
 */

/** What a comparison's `compare.json` holds that a plan needs. */
export interface CompareFile {
  format: "presenter-garage/compare";
  created: string;
  a: { label: string; root: string; kind: Source["kind"]; legacy?: string };
  b: { label: string; root: string; kind: Source["kind"]; legacy?: string };
  base: Side;
  pairs: ComparedPair[];
}

/** A pair as compare.json keeps it: which file on each side, and how they were matched. */
export interface ComparedPair {
  id: string;
  fingerprint: string;
  bucket: string;
  matchedBy?: MatchedBy;
  similarity?: number;
  a?: { file: string };
  b?: { file: string };
}

export type Choice = Side | "skip";

/** One song's decision as `decisions.json` keeps it: the song's pick, and in version 2 each item's. */
export interface Decision {
  id: string;
  name?: string;
  /** For the whole song; `mixed` where its items were taken from both. */
  pick: Choice | "mixed";
  /** The pair's fingerprint when it was decided. */
  fingerprint?: string;
  items?: Record<string, Choice>;
}

export interface DecisionsFile {
  format: "presenter-garage/decisions";
  version: 1 | 2;
  compare: { a: { label: string; root: string }; b: { label: string; root: string } };
  decisions: Decision[];
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function isComparedPair(p: unknown): p is ComparedPair {
  const side = (s: unknown) => s === undefined || (isObject(s) && typeof s.file === "string");
  return (
    isObject(p) &&
    typeof p.id === "string" &&
    typeof p.fingerprint === "string" &&
    typeof p.bucket === "string" &&
    (p.matchedBy === undefined || p.matchedBy === "id" || p.matchedBy === "name" || p.matchedBy === "words") &&
    (p.a !== undefined || p.b !== undefined) &&
    side(p.a) &&
    side(p.b)
  );
}
const CHOICES: readonly unknown[] = ["a", "b", "skip"];

/** A decision as `decisions.json` keeps one: an id, a pick, and in version 2 each item's pick and the pair's fingerprint. */
function isDecision(d: unknown, version: 1 | 2): d is Decision {
  if (!isObject(d) || typeof d.id !== "string") return false;
  if (d.name !== undefined && typeof d.name !== "string") return false;
  if (!CHOICES.includes(d.pick) && !(version === 2 && d.pick === "mixed")) return false;
  if (d.fingerprint !== undefined && typeof d.fingerprint !== "string") return false;
  if (d.items === undefined) return true;
  return version === 2 && isObject(d.items) && Object.values(d.items).every((c) => CHOICES.includes(c));
}

export interface SyncInput {
  compare: CompareFile;
  decisions: DecisionsFile;
}

async function readJsonFile(file: string, what: string): Promise<unknown> {
  let text: string;
  try {
    text = await fs.readFile(file, "utf8");
  } catch (e) {
    throw new LibraryError(`Could not read ${what} at ${file}: ${(e as NodeJS.ErrnoException).code ?? (e as Error).message}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new LibraryError(`${file} is not JSON, so it is not ${what}.`);
  }
}

/**
 * The comparison and the decisions made on it, each checked to be what it
 * says, and the decisions to be about this comparison's two libraries the
 * same way round: a pick is "a" or "b", so the other way round it would
 * take every change from the wrong side.
 */
export async function readSyncInput(compareFile: string, decisionsFile: string): Promise<SyncInput> {
  const compare = (await readJsonFile(compareFile, "a compare.json")) as CompareFile;
  const isSide = (s: unknown) => isObject(s) && typeof s.label === "string" && typeof s.root === "string";
  if (
    compare?.format !== "presenter-garage/compare" ||
    !isSide(compare.a) ||
    !isSide(compare.b) ||
    !Array.isArray(compare.pairs) ||
    !compare.pairs.every(isComparedPair)
  ) {
    throw new LibraryError(`${compareFile} is not a compare.json, or was made by an older version: compare the libraries again.`);
  }
  if (compare.base !== "a" && compare.base !== "b") {
    throw new LibraryError(`${compareFile} does not say which library is the base: it was made by an older version. Compare the libraries again.`);
  }
  const decisions = (await readJsonFile(decisionsFile, "a decisions.json")) as DecisionsFile;
  if (decisions?.format !== "presenter-garage/decisions" || !Array.isArray(decisions.decisions)) {
    throw new LibraryError(`${decisionsFile} is not a decisions.json.`);
  }
  if (decisions.version !== 1 && decisions.version !== 2) {
    throw new LibraryError(`${decisionsFile} is version ${decisions.version} of decisions.json, which this version does not read.`);
  }
  // Checked here rather than trusted: a hand-edited file must not take a change from a side nobody chose.
  const bad = decisions.decisions.findIndex((d) => !isDecision(d, decisions.version));
  if (bad >= 0) throw new LibraryError(`${decisionsFile}: decision ${bad + 1} is not one this version reads, so nothing was planned.`);
  const same = (x: { label: string; root: string } | undefined, y: { label: string; root: string }) => x?.label === y.label && x?.root === y.root;
  const c = decisions.compare;
  if (!same(c?.a, compare.a) || !same(c?.b, compare.b)) {
    const swapped = same(c?.a, compare.b) && same(c?.b, compare.a);
    throw new LibraryError(
      swapped
        ? `${decisionsFile} was made with ${compare.b.label} and ${compare.a.label} the other way round, so nothing was planned.`
        : `${decisionsFile} is about another comparison (${c?.a?.label} against ${c?.b?.label}), so nothing was planned.`
    );
  }
  return { compare, decisions };
}
