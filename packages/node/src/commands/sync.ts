import path from "node:path";
import { openPresentation } from "@presenter-garage/core/lib/presentation";
import { UserError } from "../workspace";
import { DatabaseRefused } from "../paths";
import { planFiles, readWithHash, type RequestedChange, type RequestedEdit } from "../planning";
import { MAX_REVIEW_LINES, newPlan, type PlannedFile } from "../plans";
import { createReview, type Review } from "../review";
import { alone, pairOf, type Pair } from "./compare";
import { alignBy, alignGroups } from "./diff";
import { writeOut } from "./out-folder";
import { macroSteps, slideKey, type Item, type Side } from "./items";
import { songPlaces, type Group, type GroupPlace, type Song } from "./song";
import { songPath, type Source } from "./source";

/**
 * A plan from a person's decisions on a comparison: every item they took
 * from the workspace being brought in, turned into changes to the base
 * workspace, as `plan_slide_edits` would plan them -- lines replaced, removed
 * or added, a group renamed or dropped, a macro swapped or added, a slide
 * removed.
 *
 * Nothing here writes a workspace. The decisions are a proposal: the plan
 * goes to a review page, where the person ticks each change as it is and as
 * it would be, and only `apply_slide_edits` writes, through `applyPlan()`
 * and its four guards (AGENTS.md). What cannot be planned -- a slide or a
 * group only the other workspace has, a change the file refuses -- is listed
 * with the reason, never dropped in silence.
 */

import type { Choice, ComparedPair, SyncInput } from "./sync-input";

export { readSyncInput, type Choice, type ComparedPair, type CompareFile, type Decision, type DecisionsFile, type SyncInput } from "./sync-input";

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
 * `a` and `b` are the two workspaces read now, labelled as in the comparison.
 */
export async function planSync({ compare, decisions }: SyncInput, a: Source, b: Source): Promise<SyncResult> {
  const base = compare.base;
  const other: Side = base === "a" ? "b" : "a";
  const sources = { a, b };
  const labels = { a: a.label, b: b.label };
  // Each pair as compare.json matched it, rebuilt from its files as they read now: matching again,
  // by words or with other rules, could set another song against it.
  const byFile = { a: new Map(a.songs.map((s) => [s.file, s])), b: new Map(b.songs.map((s) => [s.file, s])) };
  const options = { labels, prefer: labels[base] };
  const rebuilt = (known: ComparedPair): Pair | undefined => {
    const sa = known.a && byFile.a.get(known.a.file);
    const sb = known.b && byFile.b.get(known.b.file);
    if ((known.a && !sa) || (known.b && !sb)) return undefined;
    if (sa && sb) return pairOf(sa, sb, known.matchedBy ?? "name", options, known.similarity);
    return sa ? alone(sa, "a", options) : alone(sb!, "b", options);
  };
  const fresh = new Map(compare.pairs.map((p) => [p.id, rebuilt(p)]));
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
    // The id names the files the decision was made on, and the fingerprint hashes only words:
    // a pair whose recorded files are not the ones its id names would plan into another copy.
    if (pair && pair.id !== known.id) {
      refuse("the comparison names other files for it than the ones it was decided on");
      continue;
    }
    if (!pair || pair.fingerprint !== known.fingerprint) {
      refuse("it has changed since the comparison: compare the workspaces again");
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
      if (hashes.has(file) && hashes.get(file) !== sha256) throw new UserError(CHANGED);
      hashes.set(file, sha256);
    } catch (e) {
      if (!(e instanceof UserError)) throw e;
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

  // A song nobody decided on is undecided whole: every item of it, or the song where it has none,
  // as when one of its files is gone since the comparison and its items are no longer known.
  const decidedIds = new Set(decisions.decisions.map((d) => d.id));
  for (const known of compare.pairs) {
    const pair = fresh.get(known.id);
    if ((pair ?? known).bucket === "identical" || decidedIds.has(known.id)) continue;
    result.undecided += Math.max(1, (pair?.differences ?? []).reduce((sum, d) => sum + d.items.length, 0));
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
    throw new UserError(`These decisions take ${n} changes, more than the ${MAX_REVIEW_LINES} one review holds: decide fewer songs at a time.`);
  }
  return result;
}

const CHANGED = "it has changed since it was read: compare the workspaces again";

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
  if (opened.problem) throw new UserError("it no longer opens: compare the workspaces again");
  const { groups, places } = songPlaces(opened.raw, opened.doc);
  if (JSON.stringify(groups) !== JSON.stringify(song.groups)) throw new UserError(CHANGED);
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
      if (item.side !== base || !place) return "only the other workspace has this group";
      for (const slide of place.slides) changes.push({ path, kind: "removeSlide", slideIndex: slide.slideIndex });
      for (const groupIndex of place.groupIndexes) changes.push({ path, kind: "dropGroup", groupIndex });
      break;
    case "name":
      if (!place || !y || place.groupIndexes.length === 0) return "these slides are in no group, so there is no group to rename";
      for (const groupIndex of place.groupIndexes) changes.push({ path, kind: "renameGroup", groupIndex, name: y.name });
      break;
    case "slide": {
      if (!place) return "these slides are in no group in the base workspace";
      if (item.side === base) {
        changes.push({ path, kind: "removeSlide", slideIndex: place.slides[item.slide].slideIndex });
        break;
      }
      const added = addedSlide(item.slide, x, y!, place, base, path);
      if (typeof added === "string") return added;
      changes.push(added);
      break;
    }
    case "macros": {
      if (!place || !x || !y) return "the slide is not in both workspaces";
      const steps = macroSteps(x.slides[item.slides[base]].macros, y.slides[item.slides[other]].macros);
      if (typeof steps === "string") return steps;
      const slideIndex = place.slides[item.slides[base]].slideIndex;
      for (const [from, to] of steps.swaps) changes.push({ path, kind: "swapMacro", slideIndex, from, to });
      for (const macro of steps.adds) changes.push({ path, kind: "addMacro", slideIndex, macro });
      break;
    }
    case "lines": {
      if (!place || !x || !y) return "the slide is not in both workspaces";
      const at = place.slides[item.slides[base]].lines;
      const mine = x.slides[item.slides[base]].lines;
      const theirs = y.slides[item.slides[other]].lines;
      const [xf, xt] = item.lines[base];
      const [yf, yt] = item.lines[other];
      const both = Math.min(xt - xf, yt - yf);
      // Lines the base has more of go from the start of the run, the rest taking the other's words: a run
      // that ends a box would otherwise remove its last line with the one before it, which is refused (`lastLines`).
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
 * A slide only the other side has, as a new slide in the base's group: its
 * words, where the two groups' alignment puts it (before the base's next
 * slide, or at the group's end), made from a slide of the base's group
 * that triggers the same macros -- the nearest one before it, or after,
 * or any -- since a new slide takes its macros with its look, and whose
 * words are all in one text box, which the new words replace. Or why not.
 * The groups are aligned as `itemsOf()` aligns them, side a first: `lcs()`
 * breaks ties by the order it is given, so aligned the other way round a
 * repeated slide could pair differently, and the one found alone there be
 * a copy of one the base already has.
 */
function addedSlide(slide: number, x: Group | undefined, y: Group, place: GroupPlace, base: Side, path: string): RequestedChange | string {
  const theirs = y.slides[slide];
  if (!x || x.slides.length === 0) return "the group has no slide in the base workspace to make a new one from";
  if (theirs.lines.length === 0) return "the slide has no text, and a slide is added by its words";
  const rows = base === "a" ? alignBy(x.slides, y.slides, slideKey) : alignBy(y.slides, x.slides, slideKey).map(([o, b]) => [b, o] as const);
  const at = rows.findIndex(([, b]) => b === theirs);
  const before = rows.slice(0, at).flatMap(([a]) => (a ? [a] : [])).reverse();
  const next = rows.slice(at + 1).find(([a]) => a)?.[0];
  const oneBox = (s: (typeof x.slides)[number]) => new Set(place.slides[x.slides.indexOf(s)].lines.map((l) => l.boxIndex)).size === 1;
  const like = [...new Set([...before, ...(next ? [next] : []), ...x.slides])].find(
    (s) => JSON.stringify(s.macros) === JSON.stringify(theirs.macros) && oneBox(s)
  );
  if (!like) return "no slide of the group in the base workspace triggers the same macros with its words in one text box, to make the new one from";
  return {
    path,
    kind: "addSlide",
    like: place.slides[x.slides.indexOf(like)].slideIndex,
    lines: theirs.lines,
    ...(next ? { beforeSlide: place.slides[x.slides.indexOf(next)].slideIndex } : { toGroup: place.groupIndexes.at(-1) }),
  };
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
      // A database that cannot be written at all refuses the whole run, as it would any plan.
      if (!(e instanceof UserError) || e instanceof DatabaseRefused) throw e;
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
 * planned, a folder with those two alone. `workspaces` is every workspace
 * the run read, which the folder is kept out of.
 */
export async function writeSync(
  out: string,
  result: SyncResult,
  workspaces: readonly string[],
  made: { root: string; backupDir: string },
  reviewsDir: string
): Promise<SyncWritten> {
  const report = syncReport(result);
  const extra = { "sync.json": `${JSON.stringify(report, null, 2)}\n`, "sync.txt": `${syncText(result)}\n` };
  const files = (dir: string) => ({ json: path.join(dir, "sync.json"), text: path.join(dir, "sync.txt") });
  if (result.files.length > 0) {
    const review = await createReview(out, workspaces, newPlan(result.files), made, reviewsDir, extra);
    return { out: review.folder, review, files: files(review.folder), summary: report.summary };
  }
  return writeOut(out, "sync", workspaces, async (folder) => {
    for (const [name, text] of Object.entries(extra)) await folder.put(name, text);
    return { out: folder.dir, files: files(folder.dir), summary: report.summary };
  });
}
