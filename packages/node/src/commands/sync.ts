import fs from "node:fs/promises";
import path from "node:path";
import { openPresentation } from "@presenter-garage/core/lib/presentation";
import { LibraryError } from "../library";
import { WorkspaceRefused } from "../paths";
import { planFiles, readWithHash, type RequestedChange, type RequestedEdit } from "../planning";
import { MAX_REVIEW_LINES, newPlan, type PlannedFile } from "../plans";
import { createReview, type Review } from "../review";
import { compareSongs } from "./compare";
import { alignGroups } from "./diff";
import { writeOut } from "./out-folder";
import { macroSteps, type Item, type Side } from "./items";
import { songPlaces, type Group, type GroupPlace, type Song } from "./song";
import { songPath, type Source } from "./source";

/**
 * A plan from a person's decisions on a comparison: every item they took
 * from the library being brought in, turned into changes to the base
 * library, as `plan_slide_edits` would plan them -- lines replaced, removed
 * or added, a group renamed or dropped, a macro swapped or added, a slide
 * removed.
 *
 * Nothing here writes a library. The decisions are a proposal: the plan
 * goes to a review page, where the person ticks each change as it is and as
 * it would be, and only `apply_slide_edits` writes, through `applyPlan()`
 * and its four guards (AGENTS.md). What cannot be planned -- a slide or a
 * group only the other library has, a change the file refuses -- is listed
 * with the reason, never dropped in silence.
 */

/** What a comparison's `compare.json` holds that a plan needs. */
export interface CompareFile {
  format: "presenter-garage/compare";
  created: string;
  a: { label: string; root: string; kind: Source["kind"]; legacy?: string };
  b: { label: string; root: string; kind: Source["kind"]; legacy?: string };
  base: Side;
  pairs: { id: string; fingerprint: string }[];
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
    !compare.pairs.every((p) => isObject(p) && typeof p.id === "string" && typeof p.fingerprint === "string")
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

/** One item, or one song with no items, the plan took or left. */
export interface SyncEntry {
  pair: string;
  song: string;
  /** The item's id, absent for a song taken or left whole. */
  item?: string;
  label: string;
}

export interface SyncResult {
  /** Every change planned, numbered through the whole plan as one review shows them. */
  files: PlannedFile[];
  planned: SyncEntry[];
  notPlanned: (SyncEntry & { reason: string })[];
  /** Items and songs kept as the base has them or skipped: nothing to change. */
  kept: number;
  /** Items no decision covers, a song with none counting as one. */
  undecided: number;
}

/** A piece of the plan: one item taken from the other side, as the requests that make it. */
interface Unit extends SyncEntry {
  edits: RequestedEdit[];
  changes: RequestedChange[];
}

/**
 * Plan every item the decisions take from the side that is not the base.
 * `a` and `b` are the two libraries read now, labelled as in the comparison.
 */
export async function planSync({ compare, decisions }: SyncInput, a: Source, b: Source): Promise<SyncResult> {
  const base = compare.base;
  const other: Side = base === "a" ? "b" : "a";
  const sources = { a, b };
  const labels = { a: a.label, b: b.label };
  const fresh = new Map(compareSongs(a.songs, b.songs, { labels, prefer: labels[base] }).map((p) => [p.id, p]));
  const compared = new Map(compare.pairs.map((p) => [p.id, p]));
  const result: SyncResult = { files: [], planned: [], notPlanned: [], kept: 0, undecided: 0 };
  const units = new Map<string, Unit[]>();
  // The hash of each file as its places were found, which every plan of it must have been made from.
  const hashes = new Map<string, string>();

  for (const decision of decisions.decisions) {
    const pair = fresh.get(decision.id);
    const song = decision.name ?? decision.id;
    const refuse = (reason: string, item?: Item) =>
      result.notPlanned.push({ pair: decision.id, song, ...(item ? { item: item.id, label: item.label } : { label: "the whole song" }), reason });
    const known = compared.get(decision.id);
    if (!known) {
      refuse("this comparison has no such song");
      continue;
    }
    if (decision.fingerprint !== undefined && decision.fingerprint !== known.fingerprint) {
      refuse("it was decided on another comparison, whose versions of the song differ from this one's");
      continue;
    }
    if (!pair || pair.fingerprint !== known.fingerprint) {
      refuse("it has changed since the comparison: compare the libraries again");
      continue;
    }
    const items = (pair.differences ?? []).flatMap((d) => d.items);
    if (items.length === 0) {
      // A song only one side has, or nothing to choose: decided whole.
      if (decision.pick === other && !pair[base]) refuse(`only ${labels[other]} has this song: a new presentation cannot be made; copy the file in`);
      else if (pair.bucket !== "identical") result.kept++;
      continue;
    }
    const choiceOf = (item: Item): Choice | undefined =>
      decisions.version === 1 ? (decision.pick === "mixed" ? undefined : decision.pick) : decision.items?.[item.id];
    const taken: Item[] = [];
    for (const item of items) {
      const choice = choiceOf(item);
      if (choice === undefined) result.undecided++;
      else if (choice !== other) result.kept++;
      else if (item.cannot) refuse(item.cannot, item);
      else taken.push(item);
    }
    if (taken.length === 0) continue;

    const target = pair[base]!;
    const file = songPath(sources[base], target);
    let places: GroupPlace[];
    try {
      let sha256: string;
      ({ places, sha256 } = await placesNow(file, target));
      if (hashes.has(file) && hashes.get(file) !== sha256) throw new LibraryError(CHANGED);
      hashes.set(file, sha256);
    } catch (e) {
      if (!(e instanceof LibraryError)) throw e;
      for (const item of taken) refuse(e.message, item);
      continue;
    }
    const rows = alignGroups(pair.a!.groups, pair.b!.groups);
    const list = units.get(file) ?? [];
    for (const item of taken) {
      const row = rows[Number(item.id.split(".")[0])];
      const groups = { a: row[0], b: row[1] };
      const place = groups[base] && places[target.groups.indexOf(groups[base])];
      const made = requestsFor(item, groups, place, base, file);
      if (typeof made === "string") refuse(made, item);
      else list.push({ pair: decision.id, song, item: item.id, label: item.label, ...made });
    }
    if (list.length) units.set(file, list);
  }

  // A song nobody decided on is undecided whole: every item of it, or the song where it has none.
  const decidedIds = new Set(decisions.decisions.map((d) => d.id));
  for (const pair of fresh.values()) {
    if (pair.bucket === "identical" || decidedIds.has(pair.id)) continue;
    result.undecided += Math.max(1, (pair.differences ?? []).reduce((sum, d) => sum + d.items.length, 0));
  }

  const roots = [sources[base].root];
  let n = 0;
  for (const [songFile, list] of units) {
    const { file, refused } = await planSong(roots, list, hashes.get(songFile)!).catch((e) => {
      if (!(e instanceof Changed)) throw e;
      return { file: undefined, refused: new Map(list.map((unit) => [unit, CHANGED])) };
    });
    for (const [unit, reason] of refused) result.notPlanned.push({ pair: unit.pair, song: unit.song, item: unit.item, label: unit.label, reason });
    for (const unit of list) if (!refused.has(unit)) result.planned.push({ pair: unit.pair, song: unit.song, item: unit.item, label: unit.label });
    if (!file) continue;
    result.files.push(renumbered(file, n));
    n += file.lines.length + file.changes.length;
  }
  if (n > MAX_REVIEW_LINES) {
    throw new LibraryError(`These decisions take ${n} changes, more than the ${MAX_REVIEW_LINES} one review holds: decide fewer songs at a time.`);
  }
  return result;
}

const CHANGED = "it has changed since it was read: compare the libraries again";

/** A file that no longer reads as it did when its places were found: every item of it refused. */
class Changed extends Error {}

/**
 * Where each piece of the song is in its file as it reads now, refused
 * unless it reads, word for word, as the song the items were worked out
 * from: a place found in a file changed since would name another line.
 * With the hash of that read, which a plan made from a later read must
 * match, or the places would be put on another version of the file.
 */
async function placesNow(file: string, song: Song): Promise<{ places: GroupPlace[]; sha256: string }> {
  const { bytes, sha256 } = await readWithHash(file);
  const opened = openPresentation(bytes);
  if (opened.problem) throw new LibraryError("it no longer opens: compare the libraries again");
  const { groups, places } = songPlaces(opened.raw, opened.doc);
  if (JSON.stringify(groups) !== JSON.stringify(song.groups)) throw new LibraryError(CHANGED);
  return { places, sha256 };
}

/**
 * The requests that make the base's group read as the other side's in one
 * item, or why there are none.
 */
export function requestsFor(
  item: Item,
  groups: { a?: Group; b?: Group },
  place: GroupPlace | undefined,
  base: Side,
  path: string
): { edits: RequestedEdit[]; changes: RequestedChange[] } | string {
  const other: Side = base === "a" ? "b" : "a";
  const edits: RequestedEdit[] = [];
  const changes: RequestedChange[] = [];
  const x = groups[base];
  const y = groups[other];
  switch (item.kind) {
    case "group":
      if (item.side !== base || !place) return "only the other library has this group";
      for (const slide of place.slides) changes.push({ path, kind: "removeSlide", slideIndex: slide.slideIndex });
      for (const groupIndex of place.groupIndexes) changes.push({ path, kind: "dropGroup", groupIndex });
      break;
    case "name":
      if (!place || !y || place.groupIndexes.length === 0) return "these slides are in no group, so there is no group to rename";
      for (const groupIndex of place.groupIndexes) changes.push({ path, kind: "renameGroup", groupIndex, name: y.name });
      break;
    case "slide":
      if (item.side !== base || !place) return "only the other library has this slide";
      changes.push({ path, kind: "removeSlide", slideIndex: place.slides[item.slide].slideIndex });
      break;
    case "macros": {
      if (!place || !x || !y) return "the slide is not in both libraries";
      const steps = macroSteps(x.slides[item.slides[base]].macros, y.slides[item.slides[other]].macros);
      if (typeof steps === "string") return steps;
      const slideIndex = place.slides[item.slides[base]].slideIndex;
      for (const [from, to] of steps.swaps) changes.push({ path, kind: "swapMacro", slideIndex, from, to });
      for (const macro of steps.adds) changes.push({ path, kind: "addMacro", slideIndex, macro });
      break;
    }
    case "lines": {
      if (!place || !x || !y) return "the slide is not in both libraries";
      const at = place.slides[item.slides[base]].lines;
      const mine = x.slides[item.slides[base]].lines;
      const theirs = y.slides[item.slides[other]].lines;
      const [xf, xt] = item.lines[base];
      const [yf, yt] = item.lines[other];
      const both = Math.min(xt - xf, yt - yf);
      // Lines the base has more of go from the start of the run, the rest taking the other's words: a run
      // that ends a box would otherwise remove its last line, which has no break to go with it.
      const extra = xt - xf - both;
      for (let k = 0; k < extra; k++) edits.push({ path, ...at[xf + k], text: null });
      for (let k = 0; k < both; k++) {
        if (mine[xf + extra + k] !== theirs[yf + k]) edits.push({ path, ...at[xf + extra + k], text: theirs[yf + k] });
      }
      if (yt - yf > both) {
        // Added after the last line of the run, or the line before it, or else before the line after it.
        const after = xf + both - 1 >= 0 ? at[xf + both - 1] : undefined;
        const before = at[xt];
        if (!after && !before) return "the slide has no line to put the words beside";
        for (let k = yf + both; k < yt; k++) {
          edits.push({ path, ...(after ?? before)!, text: theirs[k], insert: after ? "after" : "before" });
        }
      }
      break;
    }
  }
  return { edits, changes };
}

/**
 * One song's units planned together, as `planFiles` plans a file: all of
 * them if it can, and otherwise each on its own, then those that can be
 * made added one by one while the set still plans, and each left out listed
 * with why. Every plan must be of the file as it read when the units'
 * places were found (`sha256`): a file changed in between refuses them all.
 */
async function planSong(
  roots: readonly string[],
  units: readonly Unit[],
  sha256: string
): Promise<{ file?: PlannedFile; refused: Map<Unit, string> }> {
  const refused = new Map<Unit, string>();
  const attempt = async (some: readonly Unit[]): Promise<PlannedFile | string> => {
    let file: PlannedFile;
    try {
      [file] = await planFiles(roots, some.flatMap((u) => u.edits), some.flatMap((u) => u.changes), MAX_REVIEW_LINES);
    } catch (e) {
      // A workspace that cannot be written at all refuses the whole run, as it would any plan.
      if (!(e instanceof LibraryError) || e instanceof WorkspaceRefused) throw e;
      return reasonOf(e.message);
    }
    if (file.sha256 !== sha256) throw new Changed();
    return file;
  };
  const all = await attempt(units);
  if (typeof all !== "string") return { file: all, refused };
  if (units.length === 1) return { refused: new Map([[units[0], all]]) };
  const good: Unit[] = [];
  for (const unit of units) {
    const alone = await attempt([unit]);
    if (typeof alone === "string") refused.set(unit, alone);
    else good.push(unit);
  }
  if (good.length === 0) return { refused };
  const together = await attempt(good);
  if (typeof together !== "string") return { file: together, refused };
  // Some cannot go together: each kept in turn while the set still plans, so one clash refuses only the item that clashes.
  const kept: Unit[] = [];
  let file: PlannedFile | undefined;
  for (const unit of good) {
    const tried = await attempt([...kept, unit]);
    if (typeof tried === "string") refused.set(unit, `it can be made on its own, but not with the song's other changes: ${tried}`);
    else {
      kept.push(unit);
      file = tried;
    }
  }
  return { file, refused };
}

/** A planning error as a reason for one item: the file's path, which the entry already names, and the closing sentence left out. */
function reasonOf(message: string): string {
  return message
    .replace(/^.*?\.pro(?:, |: )/s, "")
    .replace(/\s*Nothing was planned\.$/, "")
    .trim();
}

/** A file planned on its own, numbered from 1, numbered on from `offset` instead. */
function renumbered(file: PlannedFile, offset: number): PlannedFile {
  return {
    ...file,
    lines: file.lines.map((line) => ({ ...line, n: line.n + offset })),
    changes: file.changes.map((change) => ({ ...change, n: change.n + offset })),
  };
}

/** What a sync plan says without lyrics: counts, and each entry by song, item and reason. */
export function syncReport(result: SyncResult) {
  const changes = result.files.reduce((sum, f) => sum + f.lines.length + f.changes.length, 0);
  return {
    format: "presenter-garage/sync-plan",
    version: 1,
    summary: {
      presentations: result.files.length,
      changes,
      planned: result.planned.length,
      notPlanned: result.notPlanned.length,
      kept: result.kept,
      undecided: result.undecided,
    },
    planned: result.planned,
    notPlanned: result.notPlanned,
  };
}

/** The same as a person reads it at a terminal. */
export function syncText(result: SyncResult): string {
  const { summary } = syncReport(result);
  const lines = [
    `Planned ${summary.planned} choices as ${summary.changes} changes in ${summary.presentations} presentations; ` +
      `${summary.notPlanned} could not be planned, ${summary.kept} keep the base or were skipped, ${summary.undecided} are undecided.`,
  ];
  if (result.notPlanned.length) {
    lines.push("", "Not planned:");
    for (const entry of result.notPlanned) lines.push(`  ${entry.song}, ${entry.label}: ${entry.reason}`);
  }
  return lines.join("\n");
}

export interface SyncWritten {
  /** The review folder, or where there is nothing to review, a folder holding only the report. */
  out: string;
  review?: Review;
  files: { json: string; text: string };
  summary: ReturnType<typeof syncReport>["summary"];
}

/**
 * Keep a sync plan for the person: a review folder inside `out`, as
 * `plan_slide_edits` makes one, with `sync.json` and `sync.txt` beside the
 * plan saying what each choice came to; or, where nothing could be
 * planned, a folder with those two alone. `libraries` is every library
 * the run read, which the folder is kept out of.
 */
export async function writeSync(
  out: string,
  result: SyncResult,
  libraries: readonly string[],
  made: { root: string; backupDir: string },
  reviewsDir: string
): Promise<SyncWritten> {
  const report = syncReport(result);
  const extra = { "sync.json": `${JSON.stringify(report, null, 2)}\n`, "sync.txt": `${syncText(result)}\n` };
  const files = (dir: string) => ({ json: path.join(dir, "sync.json"), text: path.join(dir, "sync.txt") });
  if (result.files.length > 0) {
    const review = await createReview(out, libraries, newPlan(result.files), made, reviewsDir, extra);
    return { out: review.folder, review, files: files(review.folder), summary: report.summary };
  }
  return writeOut(out, "sync", libraries, async (folder) => {
    for (const [name, text] of Object.entries(extra)) await folder.put(name, text);
    return { out: folder.dir, files: files(folder.dir), summary: report.summary };
  });
}
