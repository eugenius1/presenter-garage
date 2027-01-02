import { createI18n } from "@presenter-garage/core/i18n/core";
import { isLine } from "@presenter-garage/core/lib/edit";
import { outcomeWhy } from "@presenter-garage/core/lib/outcomes";
import { z } from "zod";
import { playlistsView } from "../playlist-planning";
import { ownPlaylistChanges, planView, type AppliedFile } from "../edits";
import { changeNumbers, chosenNow, needNewPlan, pendingOutcome, readReview, writtenIn, type Review } from "../review";
import { UserError } from "../workspace";
import type { WorkspaceSession } from "../session";
import { defineOperation, readIn, writeWhole } from "./operation";
import { inRoot, lean } from "./lean";

/**
 * A review folder as the person left it: shown to them again, and read,
 * writing nothing in the workspace. Making one is planning's
 * (`plan-ops.ts`); applying it is the surface's own (`apply_edits`).
 */

/**
 * An outcome for the model: each refusal said in the app's own English
 * sentence, the system's words after it, and with `root`, each file's path
 * relative to the workspace written, which is said once beside them.
 */
export function sayRefusals<R extends { files: (Pick<AppliedFile, "reason" | "detail" | "renamedTo" | "entriesBroken"> & { path?: string })[] }>(
  run: R,
  root?: string
): R & { root?: string } {
  const words = createI18n("en").t.tools.presentations;
  return {
    ...run,
    ...(root !== undefined && { root }),
    files: run.files.map((file) => ({
      ...file,
      ...(root !== undefined && file.path !== undefined && { path: inRoot(root, file.path) }),
      ...(root !== undefined && file.renamedTo !== undefined && { renamedTo: inRoot(root, file.renamedTo) }),
      ...((file.reason || file.entriesBroken) && { detail: outcomeWhy(words, file) }),
    })),
  };
}

/** A review in counts, for a model: never its lines, which stay on disk. */
export function reviewSummary(review: Review) {
  const lines = review.plan.files.reduce((sum, f) => sum + f.edits.filter(({ edit }) => isLine(edit)).length, 0);
  const structural = review.plan.files.reduce((sum, f) => sum + f.edits.filter(({ edit }) => !isLine(edit)).length, 0);
  return {
    review: review.folder,
    presentations: review.plan.files.length,
    changes: { lines, structural, ...(review.plan.playlists && { playlists: ownPlaylistChanges(review.plan.playlists).length }) },
    chosen: chosenNow(review).size,
    written: writtenIn(review).size,
    /** Whether the page has ever shown it to the person; nothing is applied until it has. */
    shown: review.choices.shown !== undefined,
  };
}

/**
 * The changes numbered `wanted`, as plan_edits said them -- a line with the
 * box and line it is at, which a new plan names it by -- each with whether it
 * was left ticked.
 */
function described(review: Review, wanted: ReadonlySet<number>) {
  const ticked = (n: number) => review.choices.changes[n]?.ticked === true;
  const playlists = review.plan.playlists;
  return [
    ...planView(review.plan, review.root, "again").flatMap((file) =>
      [...(file.lines ?? []), ...(file.changes ?? [])].filter(({ n }) => wanted.has(n)).map((change) => ({ path: file.path, ...change, ticked: ticked(change.n) }))
    ),
    // A playlist change as plan_edits answered it, with the document it is in.
    ...(playlistsView(review.plan) ?? []).filter(({ n }) => wanted.has(n)).map((change) => ({ path: inRoot(review.root, playlists!.path), ...change, ticked: ticked(change.n) })),
  ];
}

/** Every change the person left a note on, said briefly, with whether it was left ticked. */
export function reviewNotes(review: Review) {
  const noted = new Set(changeNumbers(review.plan).filter((n) => review.choices.changes[n]?.note));
  return described(review, noted).map((change) => ({ ...change, note: review.choices.changes[change.n].note! }));
}

const FOLDER = z.string().describe("The review folder a plan made with `review`, as an absolute path: the answer's `review`.");

export const openReview = defineOperation({
  name: "open_review",
  title: "Open a review of slide edits",
  description:
    "Show the person a review folder's page again -- after a break, or in a new session -- with their choices " +
    "as they left them. Writes no ProPresenter file; the page records in the review that it was shown, and keeps a " +
    "read-only copy of itself, review.html, in the folder, for the person to look at or send. Answers with the page's " +
    "`url`, whether it reached the person, what to do next, and counts. Never tick, untick or note anything for the " +
    "person, and never edit the review folder's files: the choices are theirs.",
  input: { folder: FOLDER },
  touches: "plans",
  editing: true,
  async run({ folder }, ctx) {
    if (!ctx.present) throw new UserError("A review's page can only be shown by the MCP server.");
    const { url, opened, next } = await ctx.present(await readReview(folder, ctx.reviewsDir));
    // Read again: the person may have changed their choices while the page was being put in front of them.
    const review = await readReview(folder, ctx.reviewsDir);
    return {
      url,
      opened,
      next,
      changes: changeNumbers(review.plan).length,
      chosen: chosenNow(review).size,
      written: writtenIn(review).size,
      notes: reviewNotes(review).length,
    };
  },
});

/**
 * A run stopped half done in the review's workspace (#189), said to the
 * model, which chooses nothing: the next `apply_edits` asks the person, or
 * takes what they chose on the review's page.
 */
async function unfinishedRun(session: WorkspaceSession, root: string) {
  const found = await session.unfinished({ root });
  if (!found) return {};
  const { state } = found;
  if (state.kind === "inProgress") return { unfinishedRun: { state: "inProgress" as const, next: `Another apply in this workspace is under way. Wait for it to finish (${state.held}).` } };
  if (state.kind === "mismatch") {
    return {
      unfinishedRun: {
        state: "mismatch" as const,
        backupFolder: state.backup,
        next: "A run stopped half done here can no longer be recovered: its files have changed since. The next apply_edits tells the person, or the review's page does, before anything else is written.",
      },
    };
  }
  return {
    unfinishedRun: {
      state: "open" as const,
      songs: state.moved.length,
      next: "A run stopped half done here. The next apply_edits asks the person to finish it or put each song back, or takes what they chose on the review's page, and writes nothing else in that call. Never choose for them.",
    },
  };
}

export const readReviewOp = defineOperation({
  name: "read_review",
  title: "Read a review's choices and notes",
  description:
    "Read where a review stands, writing nothing: how many changes there are, chosen and written; every change the " +
    "person left a note on, said briefly, with whether they left it ticked; how many changes are in a presentation an " +
    "earlier apply wrote, and so need a new plan; and what the last apply did. Read the notes before planning again: " +
    "they say why a change was unticked, or what else to change, and may say a rule is wrong.",
  input: { folder: FOLDER },
  touches: "reads",
  editing: true,
  grows: { keys: ["notes"], page: 50 },
  async run({ folder }, ctx) {
    const review = await readReview(folder, ctx.reviewsDir);
    const last = review.runs.at(-1);
    // The folder asked about is not said back.
    const { review: _folder, ...summary } = reviewSummary(review);
    return lean({
      root: review.root,
      ...summary,
      // In a presentation an earlier apply wrote: plan these again to make them.
      needNewPlan: needNewPlan(review).length,
      ...(last && {
        // A pending run saved no counts, only that it started: said as under way, or as lost.
        lastApply: last.pending
          ? { at: last.at, ...pendingOutcome(review.folder, review.plan) }
          : {
              at: last.at,
              written: last.written.length,
              // Each refusal said as apply_edits says it: the page says its own in the person's language.
              files: sayRefusals({ files: last.files.map(({ name, written, reason, detail, entriesBroken }) => ({ name, written, reason, detail, entriesBroken })) }).files,
            },
      }),
      notes: reviewNotes(review),
      ...(await unfinishedRun(ctx.session, review.root)),
    });
  },
  // Everything, for the person or a later look: every run, and every change that needs a new plan.
  async writeOut({ folder }, ctx, out) {
    // Taken before the review is read: one switched to meanwhile is refused, not missed.
    const read = readIn(ctx.session);
    const review = await readReview(folder, ctx.reviewsDir);
    const { review: _folder, ...summary } = reviewSummary(review);
    const whole = lean({
      root: review.root,
      ...summary,
      needNewPlan: described(review, new Set(needNewPlan(review))),
      runs: review.runs.map((run) =>
        run.pending ? { at: run.at, ...pendingOutcome(review.folder, review.plan) } : { ...run, files: sayRefusals(run, review.root).files }
      ),
      notes: reviewNotes(review),
      ...(await unfinishedRun(ctx.session, review.root)),
    });
    // Kept out of the workspace open as well as the review's own, which can be another.
    return writeWhole("read_review", ["needNewPlan", "runs", "notes"], whole, out, read, [review.root]);
  },
});
