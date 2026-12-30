// Kept whole: one thing, a review folder over its life -- written, read,
// chosen in, claimed for one apply and settled -- each step guarding the
// next, so they are read together.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { absoluteFolder, madeOutside, writeOut } from "./commands/out-folder";
import { UserError } from "./workspace";
import { MAX_NOTE, type Choice } from "@presenter-garage/core/lib/review-data";
import type { AppliedFile } from "./apply";
import { everyChange, type Plan } from "./plans";
import { appDataDir, sha256 } from "./write";
import { syncDir } from "./backup-dir";
import { lockFile, lockFolder, lockFolderNeeds } from "./file-lock";
import { bytesReplacer as replacer, bytesReviver as reviver } from "./json-bytes";
import type { RecoveryChoice } from "./recovery";

/**
 * A review folder: a plan kept on disk, beside the person's choices about
 * it, so they can choose on a page of its own, come back after a break, and
 * have exactly what they chose applied. See docs/design/guard3-review-file.md.
 *
 * The folder is made inside an `out` folder by `writeOut()`, so it is never
 * inside, nor holding, a workspace. Unlike the rest of `out`, three of its
 * files are replaced as the review goes on -- `choices.json`, `runs.json`
 * and the snapshot `review.html` -- each written whole beside itself and
 * renamed over the last, so a reader never finds half of one, and each read, changed and
 * written in one turn of the review's queue, and under the folder's lock
 * (`lockFile()`), so no two saves, of this server or another, ever build on
 * the same old copy. Nothing else in the folder, or outside it, is ever
 * replaced.
 *
 * `plan.json` is written once. Its hash is recorded at plan time in the
 * server's own `Reviews` folder, outside `out`, with the folder it was
 * written into, so a plan changed since -- by hand, by a tool, by mistake --
 * or one copied into another review is refused whole: what is applied must
 * be what the page showed. That is not proof against somebody determined;
 * the design note says why that was weighed and accepted.
 */

/** What `plan.json` holds: the plan, and the workspace it was made in, which `refuseUnlessOpen()` compares. */
/**
 * Version 16: `choices.json` may hold the person's choices, song by song, for a run stopped between its songs and its playlists, which the page showed them (`Choices.recovery`), which an earlier server would ignore, applying the review's ticked changes over a workspace half done.
 * Version 15: in a ProPresenter 22 workspace, an arrangement given to a playlist entry is its uuid alone, in upper case, a name beside it that Presenter Garage wrote made "" and one held as null left null, and one taken off is null set over its uuid (`arrangedAs()`, `ValueEdit.clears`), which an earlier server would write as a lower-case uuid with its name, or refuse as `newContainer`.
 * Version 14: a presentation moved to another library in a ProPresenter 22 workspace, its row, its library list and its entries following it written together (`LibraryData`), which an earlier server would refuse while still writing the entries following it, so they would name a library the song never reached.
 * Version 13: a rename or move of a song a playlist plays, its entries following it (`followSong` changes, `PlannedPlaylistChange.follows`), which an earlier server would offer apart, with tick boxes of their own, or not know.
 * Version 12: a song an entry plays carries the uuid it held when planned (`PlannedEntry.songUuid`), which an earlier server would not hold the song read at apply time to, writing an entry for whatever presentation is at its path.
 * Version 11: a header's template carries its fingerprint (`EntryAdd.templateHash`), which an earlier server would not hold the node to, and a playlist change's view says a song by its library and arrangement and a header by what it copies, which an earlier page would not show.
 * Version 10: a media entry added holds new uuids at every depth, and a header added is a copy of one the document holds (`EntryAdd.template`), which an earlier server would write as the media bin's uuids, or as a header with no actions and part of a colour.
 * Version 9: an apply saved in `runs.json` as pending before it writes (`ReviewRun.pending`), which an earlier server would take for a finished run that wrote nothing, and apply the review again.
 * Version 8: a ProPresenter 22 media entry added holds its media bin entry's hash as planned (`EntryAdd.media.hash`), which a version 7 one lacks and would be refused for as `stale` when written.
 * Version 7: changes to the presentation playlists (`Plan.playlists`), which an earlier server would neither show nor write, writing the presentations alone.
 * Version 6: a presentation moved to another library (`movePresentation` edits), which an earlier server would fail on as version 5 says.
 * Version 5: a presentation renamed (`renamePresentation` edits), each mark with the duplicate set it was planned from (`set`), which an earlier server would fail on only partway through drawing the page or applying.
 * Version 4: the workspace's name (`PlanFile.name`), which the page and the confirmation say a write goes into.
 * Version 3: a line's styling as notes rather than English sentences, and how the plan is shown (`Plan.shown`).
 * Version 2 put each file's edits in one list (`PlannedFile.edits`), a line among them by `kind`.
 */
const PLAN_VERSION = 16;

interface PlanFile {
  version: typeof PLAN_VERSION;
  root: string;
  name: string;
  backupDir: string;
  plan: Plan;
}

export type { Choice };

/** What `choices.json` holds, bound to the plan it is about by that plan's hash. */
export interface Choices {
  plan: string;
  /** When the page first showed the review: nothing is applied from a review nobody has opened. */
  shown?: string;
  changes: Record<string, Choice>;
  /**
   * A run stopped between its songs and its playlists in the review's
   * workspace (#189), as the page showed it: its journal's hash, when it was
   * shown, and what the person chose for each song there, by its change's
   * number. Taken by an apply only for that very journal.
   */
  /** `state`: what the page last showed of it, choices or that it can no longer be recovered; only the latter closes it. */
  recovery?: { journal: string; shown: string; state: "open" | "mismatch"; seen?: string; songs?: Record<string, RecoveryChoice>; claimed?: string };
}

/** One apply of the review, as `runs.json` keeps it. */
export interface ReviewRun {
  at: string;
  /**
   * Saved before the apply writes, with nothing written, and replaced by its
   * outcome once it has: a run still pending is an apply whose outcome was
   * never saved, so what it wrote is unknown.
   */
  pending?: true;
  /** The changes this run wrote, by number. */
  written: number[];
  files: Omit<AppliedFile, "rangeReason">[];
}

export interface Review {
  /** The review folder, as its real path. */
  folder: string;
  /** Of `plan.json`'s bytes, as recorded when it was written. */
  hash: string;
  root: string;
  /** The workspace's name, as the page says what a write goes into: ProPresenter's for a ProPresenter 22 workspace, the folder's otherwise. */
  name: string;
  backupDir: string;
  plan: Plan;
  choices: Choices;
  runs: ReviewRun[];
}

const PLAN = "plan.json";
const CHOICES = "choices.json";
const RUNS = "runs.json";
/** A read-only page of the review as it stands, to open from the disk. */
export const SNAPSHOT = "review.html";
/** Held while an apply of the review is under way, by any server: see `claimApply()`. */
const APPLY_LOCK = ".apply.lock";
/** The only files a review ever replaces. */
type ReplacedFile = typeof CHOICES | typeof RUNS | typeof SNAPSHOT;

/** Where plans' hashes are recorded when nobody says: the app's own data folder, beside its backups. */
export const defaultReviewsDir = () => appDataDir("Reviews");

/** Every change a plan names, by number. */
export const changeNumbers = (plan: Plan) => everyChange(plan).map(({ n }) => n);

/**
 * Make a review folder for `plan` inside `out`, every change ticked, and
 * record the plan's hash in `reviewsDir`. Returns the folder. `extra` is
 * more files to put beside the plan, by name, written once like it: what a
 * plan made from decisions could not take, say.
 */
export async function createReview(
  out: string,
  roots: readonly string[],
  plan: Plan,
  made: { root: string; name: string; backupDir: string },
  reviewsDir: string,
  extra: Readonly<Record<string, string>> = {}
): Promise<Review> {
  const recorded = await openReviewsDir(reviewsDir, roots);
  const body: PlanFile = { version: PLAN_VERSION, root: made.root, name: made.name, backupDir: made.backupDir, plan };
  const bytes = JSON.stringify(body, replacer, 1);
  const hash = sha256(new TextEncoder().encode(bytes));
  const choices: Choices = { plan: hash, changes: Object.fromEntries(changeNumbers(plan).map((n) => [n, { ticked: true }])) };
  return writeOut(out, "review", roots, async (folder) => {
    // Before any of the review is in it: an apply's start needs its folder flushed (`savePending()`), so a disk that cannot is refused now, not then.
    await syncDir(folder.dir).catch(async (e: NodeJS.ErrnoException) => {
      // Empty, and made a moment ago by this plan: `rmdir` removes nothing else.
      await fs.rmdir(folder.dir).catch(() => undefined);
      throw new UserError(
        `The disk of ${folder.dir} cannot flush a folder (${e.code ?? e.message}), which a review needs before it writes, so no review was made. ` +
          "Plan again with `review` set to a folder on a local disk."
      );
    });
    await folder.put(PLAN, bytes);
    await folder.put(CHOICES, JSON.stringify(choices));
    await folder.put(RUNS, "[]");
    for (const [name, text] of Object.entries(extra)) {
      if ([PLAN, CHOICES, RUNS, SNAPSHOT, APPLY_LOCK].includes(name)) throw new Error(`${name} is a review's own file.`);
      await folder.put(name, text);
    }
    const real = await fs.realpath(folder.dir);
    // Last, so a hash is never recorded for a folder that was not finished.
    await fs.writeFile(path.join(recorded, hash), JSON.stringify({ folder: real }), { flag: "wx", mode: 0o600 });
    return { folder: real, hash, root: made.root, name: made.name, backupDir: made.backupDir, plan, choices, runs: [] };
  });
}

/** The folder plans' hashes are recorded in, made if need be, refused inside a workspace: there it would be a write to it. */
async function openReviewsDir(dir: string, roots: readonly string[]): Promise<string> {
  return madeOutside(dir, roots, (real) => new UserError(`The folder reviews are recorded in, ${real}, is inside a workspace.`));
}

/** A review folder named by a model or a person, as its real path. */
async function reviewFolder(given: string): Promise<string> {
  try {
    return await fs.realpath(absoluteFolder(given, "the review"));
  } catch (e) {
    if (e instanceof UserError) throw e;
    throw new UserError(`There is no review folder at ${given}.`);
  }
}

async function readJson(file: string, what: string): Promise<{ bytes: Uint8Array; value: unknown }> {
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await fs.readFile(file));
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") throw new UserError(`${path.dirname(file)} is not a review folder: it has no ${what}.`);
    throw e;
  }
  try {
    return { bytes, value: JSON.parse(new TextDecoder().decode(bytes), reviver) };
  } catch {
    throw new UserError(`${file} is not JSON, so the review cannot be read. Plan the edits again.`);
  }
}

/**
 * Read a review folder once every write to it already asked for has landed,
 * refusing a `plan.json` whose hash this server did not record when it
 * wrote it into this very folder, and a `choices.json` about any other plan.
 */
export async function readReview(given: string, reviewsDir: string): Promise<Review> {
  const folder = await reviewFolder(given);
  return inTurn(folder, () => readNow(folder, reviewsDir));
}

/** The read itself, for a caller already in the folder's turn. */
async function readNow(folder: string, reviewsDir: string): Promise<Review> {
  const planned = await readJson(path.join(folder, PLAN), PLAN);
  const hash = sha256(planned.bytes);
  const record = await fs.readFile(path.join(reviewsDir, hash), "utf8").then(
    (text) => (JSON.parse(text) as { folder?: unknown }).folder,
    () => undefined
  );
  if (record !== folder) {
    throw new UserError(
      `${path.join(folder, PLAN)} is not a plan this server wrote into this folder: it has changed since, was moved or ` +
        "copied here from another review, or was made on another computer. " +
        "Nothing was read from it. Plan the edits again."
    );
  }
  const body = planned.value as PlanFile;
  if (body?.version !== PLAN_VERSION) {
    throw new UserError(`${path.join(folder, PLAN)} was made by another version of this server, so nothing was read from it. Plan the edits again.`);
  }
  const choices = (await readJson(path.join(folder, CHOICES), CHOICES)).value as Choices;
  if (!choices || typeof choices !== "object" || choices.plan !== hash || !choices.changes || typeof choices.changes !== "object") {
    throw new UserError(`${path.join(folder, CHOICES)} is not about the plan beside it, so nothing was read from it.`);
  }
  const runs = (await readJson(path.join(folder, RUNS), RUNS)).value;
  if (!Array.isArray(runs)) throw new UserError(`${path.join(folder, RUNS)} is not a list of runs, so the review cannot be read.`);
  return { folder, hash, root: body.root, name: body.name, backupDir: body.backupDir, plan: body.plan, choices, runs: runs as ReviewRun[] };
}

/** Every change a run of this review has written. */
export const writtenIn = (review: Pick<Review, "runs">) => new Set(review.runs.flatMap((run) => run.written));

/**
 * The presentations a run of this review has written. The rest of their
 * changes cannot be applied from it: the file's hash changed when it was
 * written, so they need a new plan.
 */
export const closedIn = (review: Pick<Review, "runs">) =>
  new Set(review.runs.flatMap((run) => run.files.filter((file) => file.written).map((file) => file.path)));

/** Each change's number, with the presentation it is in. */
const changesByFile = everyChange;

/** The changes an apply would write now: left ticked, in a presentation no earlier run wrote. */
export function chosenNow(review: Review): Set<number> {
  const closed = closedIn(review);
  return new Set(changesByFile(review.plan).filter(({ n, path: p }) => review.choices.changes[n]?.ticked === true && !closed.has(p)).map(({ n }) => n));
}

/** Changes not written, in a presentation a run wrote: the ones only a new plan can make. */
export function needNewPlan(review: Review): number[] {
  const closed = closedIn(review);
  const written = writtenIn(review);
  return changesByFile(review.plan).filter(({ n, path: p }) => closed.has(p) && !written.has(n)).map(({ n }) => n);
}

/**
 * The changes a run wrote into a presentation, or the playlists, that did
 * not read back as written (`readBackFailed`, as a ProPresenter 22 row
 * committed but read wrong from a fresh connection), and every entry
 * following a rename among them: each is said beside its row as written
 * but not as promised, never as plainly written, and stays closed, its
 * backup the way back.
 */
export function unreadIn(review: Pick<Review, "runs" | "plan">): number[] {
  const failed = new Set(review.runs.flatMap((run) => run.files.filter((file) => file.written && file.reason === "readBackFailed").map((file) => file.path)));
  if (failed.size === 0) return [];
  const written = writtenIn(review);
  const own = everyChange(review.plan).filter(({ n, path: p }) => written.has(n) && failed.has(p)).map(({ n }) => n);
  const ownSet = new Set(own);
  const playlistsFailed = review.plan.playlists !== undefined && failed.has(review.plan.playlists.path);
  const { written: followed } = followsOutcome(review);
  const followsOf = new Map(review.plan.playlists?.changes.map(({ n, follows }) => [n, follows]) ?? []);
  return [...own, ...followed.filter((n) => playlistsFailed || ownSet.has(followsOf.get(n)!))];
}

/**
 * The entries following a song renamed or moved, which have no tick box and
 * no number in a run's `written`, as the page shows each: `written` where a
 * run wrote its rename and the playlists both, `needNewPlan` where its
 * rename's presentation was written without it, as when the playlists could
 * not be, so only a new plan can make it follow.
 */
export function followsOutcome(review: Pick<Review, "runs" | "plan">): { written: number[]; needNewPlan: number[] } {
  const playlists = review.plan.playlists;
  const follows = playlists?.changes.filter((change) => change.follows !== undefined) ?? [];
  if (!playlists || follows.length === 0) return { written: [], needNewPlan: [] };
  const done = new Set(
    review.runs.flatMap((run) =>
      run.files.some((file) => file.written && file.path === playlists.path) ? follows.filter(({ follows: of }) => run.written.includes(of!)).map(({ n }) => n) : []
    )
  );
  const closed = closedIn(review);
  const pathOf = new Map(changesByFile(review.plan).map(({ n, path: p }) => [n, p]));
  return {
    written: [...done],
    needNewPlan: follows.filter(({ n, follows: of }) => !done.has(n) && closed.has(pathOf.get(of!) ?? "")).map(({ n }) => n),
  };
}

/**
 * The person's choices as the page sent them, checked against the plan:
 * every change named is one the plan has, every tick a boolean, every note
 * one line of text. A change left out keeps its last choice, and a change
 * sent with only its tick, or only its note, keeps the other as it was.
 */
export function mergeChoices(review: Review, sent: unknown): Choices {
  const changes = (sent as { changes?: unknown } | null)?.changes;
  if (!changes || typeof changes !== "object" || Array.isArray(changes)) throw new UserError("No choices were sent.");
  const known = new Set(changeNumbers(review.plan).map(String));
  const merged: Record<string, Choice> = { ...review.choices.changes };
  for (const [key, value] of Object.entries(changes)) {
    if (!known.has(key)) throw new UserError(`The plan has no change ${key}.`);
    // Field by field: a tab that changed only a note must not send back its stale tick, nor one that ticked a stale note.
    const { ticked, note } = (value ?? {}) as { ticked?: unknown; note?: unknown };
    if (ticked === undefined && note === undefined) throw new UserError(`Nothing was sent for change ${key}.`);
    if (ticked !== undefined && typeof ticked !== "boolean") throw new UserError(`Change ${key} is neither ticked nor unticked.`);
    if (note !== undefined && typeof note !== "string") throw new UserError(`Change ${key}'s note is not text.`);
    const before = merged[key] ?? { ticked: true };
    const line = note === undefined ? before.note : note.replace(/[\r\n\u2028\u2029]+/g, " ").trim().slice(0, MAX_NOTE);
    merged[key] = { ticked: ticked ?? before.ticked, ...(line ? { note: line } : {}) };
  }
  return { ...review.choices, changes: merged, ...mergeRecovery(review, (sent as { recovery?: unknown }).recovery) };
}

/**
 * The person's choices for a stopped run, as the page sent them: only for
 * the run the page was shown (`markRecoveryShown()`), each song by its
 * change's number, finish or put back. A song left out keeps its choice.
 */
function mergeRecovery(review: Review, sent: unknown): Pick<Choices, "recovery"> {
  if (sent === undefined) return {};
  const { journal, songs } = (sent ?? {}) as { journal?: unknown; songs?: unknown };
  const shown = review.choices.recovery;
  if (shown?.claimed && applyUnderWay(review.folder)) throw new UserError("The run stopped half done is being recovered as chosen, so this choice was not saved. Load the page again once it is done.");
  if (!shown || journal !== shown.journal) throw new UserError("The run stopped half done that was chosen for is not the one this page showed, so nothing was saved. Load the page again.");
  if (!songs || typeof songs !== "object" || Array.isArray(songs)) throw new UserError("No choice was sent for the run stopped half done.");
  const merged: Record<string, RecoveryChoice> = { ...shown.songs };
  for (const [key, value] of Object.entries(songs)) {
    if (!/^\d+$/.test(key) || (value !== "finish" && value !== "putBack")) throw new UserError(`Song ${key} of the run stopped half done is given neither finish nor put back.`);
    merged[key] = value;
  }
  // A claim left by an apply no longer under way, one that could not let go of it, holds nothing.
  return { recovery: { ...shown, songs: merged, claimed: undefined } };
}

/** Writes to one review folder, one at a time: two renames racing could land the older last. */
const queues = new Map<string, Promise<unknown>>();

/** Run `work` once everything asked of this folder before it has finished. */
function inTurn<T>(folder: string, work: () => Promise<T>): Promise<T> {
  const run = (queues.get(folder) ?? Promise.resolve()).then(work);
  const settled = run.catch(() => undefined);
  queues.set(folder, settled);
  void settled.then(() => {
    if (queues.get(folder) === settled) queues.delete(folder);
  });
  return run;
}

/**
 * Replace one of the files a review keeps up to date: written whole beside
 * it under a name nothing else uses, then renamed over it, so a reader finds
 * the old file or the new one and never half of either. A rename replaces a
 * link left in the file's place rather than following it. Called in the
 * folder's turn.
 */
async function replace(folder: string, name: ReplacedFile, content: string, flush: "required" | "tried" = "tried"): Promise<void> {
  const temp = path.join(folder, `.${name}.${randomBytes(6).toString("hex")}.tmp`);
  const handle = await fs.open(temp, "wx");
  try {
    try {
      await handle.writeFile(content);
      await handle.sync();
    } finally {
      await handle.close();
    }
    // The folder itself checked again: a folder swapped for a link would put the file elsewhere.
    if ((await fs.realpath(folder)) !== folder) throw new UserError(`${folder} has moved, so the review was not saved.`);
    await fs.rename(temp, path.join(folder, name));
  } catch (e) {
    await fs.rm(temp, { force: true });
    throw e;
  }
  // The rename on disk too, so it survives a power cut. Required only where a write follows (`savePending()`): elsewhere a
  // save on disk is never said to have failed, and one whose folder would not flush is no worse off than the rename alone.
  try {
    await syncDir(folder);
  } catch (e) {
    if (flush === "required") throw new NotFlushed((e as NodeJS.ErrnoException).code ?? (e as Error).message);
  }
}

/** A save renamed into place whose folder could not be flushed after. */
class NotFlushed extends Error {}

/**
 * Save `runs.json` holding an apply's pending run, on disk with its folder
 * before the apply writes, so a power cut cannot keep the write and lose
 * that record. One that cannot be flushed is taken back, best effort, and
 * the apply refused with nothing written; one that cannot be taken back
 * either stands, and the review reads as an apply whose outcome is unknown.
 */
async function savePending(folder: string, text: string): Promise<void> {
  const before = await fs.readFile(path.join(folder, RUNS), "utf8");
  try {
    await replace(folder, RUNS, text, "required");
  } catch (e) {
    if (!(e instanceof NotFlushed)) throw e;
    const back = await replace(folder, RUNS, before).then(
      () => true,
      () => false
    );
    throw new UserError(
      `The disk of the review folder ${folder} could not flush the record that an apply is under way (${e.message}), so nothing was written` +
        `${back ? "" : ", though that record could not be taken back, so the review now reads as an apply whose outcome is unknown"}. ` +
        "Plan again with `review` set to a folder on a local disk."
    );
  }
}

/** How often, and how far apart, a save tries again for a folder another server holds: a save holds it for milliseconds. */
export const FOLDER_LOCK = { tries: 20, waitMs: 25 };

/**
 * Hold the review folder against every other Presenter Garage process of
 * this user (`lockFile()`), trying again for a moment while another holds
 * it. One that cannot be had refuses, `unsaved` saying what that leaves
 * undone: a save is never dropped without a word. Resolves to the release.
 */
async function holdFolder(folder: string, unsaved: string): Promise<() => Promise<void>> {
  for (let tries = 1; ; tries++) {
    let lock;
    try {
      lock = await lockFile(folder);
    } catch (e) {
      throw new UserError(
        `The review's lock could not be taken in ${lockFolder()} (${(e as NodeJS.ErrnoException).code ?? (e as Error).message}), ${unsaved}. ${lockFolderNeeds()}`
      );
    }
    if ("release" in lock) return lock.release;
    if (tries >= FOLDER_LOCK.tries) throw new UserError(`Another server is saving this review (${lock.detail}), ${unsaved}. Try again in a moment.`);
    await new Promise((resolve) => setTimeout(resolve, FOLDER_LOCK.waitMs));
  }
}

/**
 * Read the review, change it, and write what changed, all in one turn and
 * under the folder's lock, so no other save, of this server or another,
 * lands in between: two that read the same choices would each put back the
 * other's old tick, and a change the person unticked could be written.
 */
async function update(
  given: string,
  reviewsDir: string,
  change: (review: Review) => Partial<Pick<Review, "choices" | "runs">>,
  unsaved = "so the review was not saved",
  startsRun = false
): Promise<Review> {
  const folder = await reviewFolder(given);
  return inTurn(folder, async () => {
    const release = await holdFolder(folder, unsaved);
    try {
      const review = await readNow(folder, reviewsDir);
      const { choices, runs } = change(review);
      if (choices) await replace(folder, CHOICES, JSON.stringify(choices));
      if (runs && startsRun) await savePending(folder, JSON.stringify(runs, null, 1));
      else if (runs) await replace(folder, RUNS, JSON.stringify(runs, null, 1));
      return { ...review, ...(choices && { choices }), ...(runs && { runs }) };
    } finally {
      // What was saved stands: a lock whose file would not go is taken over as this process's own left behind.
      await release().catch(() => undefined);
    }
  });
}

/**
 * Save the choices the page sent, checked against the plan as it is on disk
 * now. Refused while an apply is under way, from the moment it read the
 * choices it writes (`startRun()`): a choice saved after would be said saved
 * and not be what was written.
 */
export const saveChoices = (given: string, reviewsDir: string, sent: unknown) =>
  update(given, reviewsDir, (review) => {
    if (unsettled(review)) {
      // What the person chooses for a run stopped half done is still taken: recovering it is what lets the workspace be written again.
      const { changes, recovery } = (sent ?? {}) as { changes?: unknown; recovery?: unknown };
      const none = changes === undefined || (typeof changes === "object" && changes !== null && Object.keys(changes).length === 0);
      if (recovery !== undefined && none) return { choices: { ...review.choices, ...mergeRecovery(review, recovery) } };
      throw new UserError("An apply of this review is under way, or one stopped before saving its outcome, so this choice was not saved.");
    }
    return { choices: mergeChoices(review, sent) };
  });

/** Record that the page has shown the review, the first time it does. */
export const markShown = (given: string, reviewsDir: string) =>
  update(given, reviewsDir, (review) => (review.choices.shown ? {} : { choices: { ...review.choices, shown: new Date().toISOString() } }));

/**
 * Record that the page has shown the person the run stopped half done whose
 * journal hashes to `journal`, and as what (`state`): what they choose there
 * for it is taken by an apply, and nothing chosen for another run; and only
 * a run the page showed as no longer recoverable is closed as seen. A run
 * shown before keeps its choices.
 */
export const markRecoveryShown = (given: string, reviewsDir: string, journal: string, state: "open" | "mismatch", seen?: string) =>
  update(given, reviewsDir, (review) => {
    const before = review.choices.recovery;
    if (before?.journal === journal && before.state === state && before.seen === seen) return {};
    const said = { state, shown: new Date().toISOString(), ...(seen !== undefined && { seen }) };
    // The same run's choices kept; what was shown of it, and when, as now.
    const kept = before?.journal === journal ? { songs: before.songs, ...(applyUnderWay(review.folder) && { claimed: before.claimed }) } : {};
    return { choices: { ...review.choices, recovery: { journal, ...kept, ...said } } };
  });

/**
 * Take the person's choices for a stopped run as saved now, under the
 * folder's lock, and hold them (`claimed`, by `at`): until
 * `releaseRecovery()`, a choice for it sent from the page is refused, so
 * what is recovered is what was saved, and none said saved is not what was
 * written. Kept apart from the review's own pending run, so a review whose
 * apply stopped can still recover. A claim an apply left unreleased is taken
 * over by the next, which holds the review's apply lock (`claimApply()`).
 */
export const claimRecovery = async (given: string, reviewsDir: string, at: string) =>
  (
    await update(given, reviewsDir, (review) => {
      const recovery = review.choices.recovery;
      return recovery ? { choices: { ...review.choices, recovery: { ...recovery, claimed: at } } } : {};
    }, "so nothing was written")
  ).choices.recovery;

/** Whether an apply of the review in `folder` is under way, here or in another process: its claim on the page's choices holds only then. */
const applyUnderWay = (folder: string) => applyingNow(folder) || existsSync(path.join(folder, APPLY_LOCK));

/** Let go of the claim `claimRecovery()` made by `at`: the page's choices for the run are taken again. */
export const releaseRecovery = (given: string, reviewsDir: string, at: string) =>
  update(given, reviewsDir, (review) => {
    const recovery = review.choices.recovery;
    return recovery?.claimed === at ? { choices: { ...review.choices, recovery: { ...recovery, claimed: undefined } } } : {};
  });

/** Whether an apply of this review started and its outcome was never saved: nothing more is applied from it. */
export const unsettled = (review: Pick<Review, "runs">) => review.runs.some((run) => run.pending);

/** What a plan writes: its presentations, the presentation playlists, or both. */
export type PlanWrites = "presentations" | "playlists" | "both";
export const planWrites = (plan: Pick<Plan, "files" | "playlists">): PlanWrites =>
  (plan.playlists?.changes.length ?? 0) === 0 ? "presentations" : plan.files.length === 0 ? "playlists" : "both";

/** What an apply whose outcome was lost may have written, and what to look at before planning again. */
const mayHaveWritten: Record<PlanWrites, string> = {
  presentations: "some of its presentations: look at them",
  playlists: "the playlist library, any of the changes it chose: look at the playlists in ProPresenter",
  both: "some of its presentations, and the playlist library, any of the changes it chose: look at both in ProPresenter",
};

/** Why an apply of a review holding a pending run is refused, naming what that run may have written. */
export const unsettledRefusal = (plan: Pick<Plan, "files" | "playlists">) =>
  "An earlier apply of this review never saved its outcome, so this one wrote nothing. " +
  `That apply may have written ${mayHaveWritten[planWrites(plan)]} before making a new plan.`;

/**
 * A pending run as `read_review` says it: no counts, since it saved none,
 * but whether it is still under way in this server or its outcome is lost,
 * and then what it may have written of `plan`.
 */
export function pendingOutcome(folder: string, plan: Pick<Plan, "files" | "playlists">) {
  if (applyingNow(folder)) return { outcome: "under way" as const, next: "An apply of this review is under way: read the review again once it finishes." };
  const lock = lockHolder(folder);
  if (lock) return { outcome: "under way elsewhere" as const, lock, next: `${heldElsewhere(lock)} Read the review again once it finishes; if none is running, make a new plan.` };
  return {
    outcome: "unknown" as const,
    next: `Its outcome was never saved, and nothing more is applied from this review. It may have written ${mayHaveWritten[planWrites(plan)]} before making a new plan.`,
  };
}

/**
 * Who holds a review's apply lock, as its file says, where this process
 * does not: an apply in another server, or one that stopped and left it,
 * which cannot be told apart from here.
 */
export function lockHolder(folder: string): { pid: number; at: string } | undefined {
  if (applyingNow(folder)) return undefined;
  let text: string;
  try {
    text = readFileSync(path.join(folder, APPLY_LOCK), "utf8");
  } catch {
    return undefined;
  }
  const [pid, at] = text.trim().split(/\s+/);
  return { pid: Number.parseInt(pid ?? "", 10) || 0, at: at ?? "" };
}

/** Who may be applying a review whose lock another process holds: that lock's time and process. */
const heldElsewhere = (lock: { pid: number; at: string }) =>
  `An apply of this review may be under way in another server: its lock was taken at ${lock.at || "an unknown time"} by process ${lock.pid || "unknown"}.`;

/**
 * Save that an apply is about to write, before it does, on disk with its
 * folder (`savePending()`), so an outcome that then cannot be saved still
 * closes the review (`unsettled()`). `check` is
 * given the review as it is now, in the same turn, and refuses by throwing,
 * saving nothing; a review already holding a pending run is refused too.
 * Returns the review as `check` saw it, its pending run added.
 */
export const startRun = (given: string, reviewsDir: string, at: string, check: (review: Review) => void) =>
  update(
    given,
    reviewsDir,
    (review) => {
      if (unsettled(review)) throw new UserError(unsettledRefusal(review.plan));
      check(review);
      return { runs: [...review.runs, { at, pending: true, written: [], files: [] }] };
    },
    "so nothing was written",
    true
  );

/**
 * Put an apply's outcome in place of the pending run it started as, so the
 * page can show it and a later apply writes nothing twice; or, with no
 * outcome, take the pending run away, for an apply that threw having
 * written nothing.
 */
export const finishRun = (given: string, reviewsDir: string, at: string, run: ReviewRun | undefined) =>
  update(given, reviewsDir, (review) => ({ runs: review.runs.flatMap((r) => (r.pending && r.at === at ? (run ? [run] : []) : [r])) }));

/** The reviews an apply is under way of in this process, by folder. */
const applying = new Set<string>();

const CLAIMED =
  "Another apply of this review is under way, or one stopped before it finished, so nothing was written. " +
  "If none is running, make a new plan.";

/**
 * Hold a review for one apply, refusing a second while the first runs --
 * while its confirmation waits, say -- since both would read the same
 * presentations as not yet written, and the later save of `runs.json` would
 * drop the other's pending run. Held by a lock file in the review folder,
 * made exclusively, so two servers on one review are refused alike; and by
 * this process's own set, so `applyingNow()` can tell an apply under way
 * here. A server that stops before it releases leaves the lock behind, and
 * the review stays closed: the same cost as a pending run whose outcome was
 * never saved, a new plan, and accepted for the same reason, since what
 * that apply wrote is unknown. Resolves to the release, which never throws.
 */
export async function claimApply(folder: string): Promise<() => Promise<void>> {
  if (applying.has(folder)) throw new UserError(CLAIMED);
  applying.add(folder);
  const lock = path.join(folder, APPLY_LOCK);
  try {
    await makeApplyLock(lock);
  } catch (e) {
    applying.delete(folder);
    if ((e as NodeJS.ErrnoException).code === "EEXIST") {
      const held = lockHolder(folder);
      throw new UserError(held ? `${heldElsewhere(held)} Nothing was written. If none is running, make a new plan.` : CLAIMED);
    }
    throw e;
  }
  const release = async () => {
    await fs.rm(lock, { force: true }).catch(() => undefined);
    applying.delete(folder);
  };
  // The folder itself checked again, as `replace()` does: one swapped for a link would hold the lock elsewhere.
  if ((await fs.realpath(folder).catch(() => undefined)) !== folder) {
    await release();
    throw new UserError(`${folder} has moved, so nothing was written.`);
  }
  return release;
}

/**
 * Make a review's apply lock, exclusively, and write who holds it through
 * that same handle. A lock made and then not written whole is taken away
 * again -- only while it is still the file made here, by inode -- before the
 * error goes on: left, it would refuse every later apply of the review.
 */
async function makeApplyLock(lock: string): Promise<void> {
  const handle = await fs.open(lock, "wx");
  let ino: bigint | undefined;
  try {
    try {
      // By path where the handle cannot say: made exclusively a moment ago, it is still this one but for a hand deleting it.
      ino = (await handle.stat({ bigint: true }).catch(() => fs.stat(lock, { bigint: true }))).ino;
      await handle.writeFile(`${process.pid} ${new Date().toISOString()}\n`);
    } finally {
      await handle.close();
    }
  } catch (e) {
    const now = ino === undefined ? undefined : await fs.stat(lock, { bigint: true }).catch(() => undefined);
    if (now !== undefined && now.ino === ino) await fs.rm(lock, { force: true }).catch(() => undefined);
    throw e;
  }
}

/** Whether an apply of this review is under way in this process. */
export const applyingNow = (folder: string) => applying.has(folder);

/** Write the review's read-only snapshot as `render` draws it from the review as it is now. Returns the file. */
export async function writeSnapshot(given: string, reviewsDir: string, render: (review: Review) => string): Promise<string> {
  const folder = await reviewFolder(given);
  return inTurn(folder, async () => {
    await replace(folder, SNAPSHOT, render(await readNow(folder, reviewsDir)));
    return path.join(folder, SNAPSHOT);
  });
}
