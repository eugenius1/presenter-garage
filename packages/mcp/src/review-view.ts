import { showChanges } from "@presenter-garage/core/lib/change-view";
import { visibleWhitespace } from "@presenter-garage/core/lib/whitespace";
import { lineMarks } from "@presenter-garage/core/lib/word-diff";
import { PAGE_CONTEXT_SLIDES, type PlannedFile } from "@presenter-garage/node/edits";
import { applyingNow, followsOutcome, lockHolder, needNewPlan, planWrites, unreadIn, writtenIn, type Review } from "@presenter-garage/node/review";
import type { ReviewData, ViewChange, ViewFile } from "@presenter-garage/core/lib/review-data";
import { destinations, shownChanges, writingTo, writtenFiles } from "./wording";
import type { FoundJournal } from "@presenter-garage/node/journal";
import { recoveryView } from "./recovery";

/**
 * A review as its page draws it: every change, each among the slides around
 * it as they read when the plan was made, with the person's choices and
 * what earlier applies did. The page and its read-only snapshot draw the
 * same data.
 *
 * Built here rather than in the page, so the page only says and draws:
 * every change is placed by core's `showChanges()`, as the confirmation
 * form places it, and said by core's `change-words.ts` in the browser's
 * language. The shape is `packages/core/src/lib/review-data.ts`, which the
 * page (`packages/ui/src/review/`) reads.
 */

function viewFile(file: PlannedFile, radius: number): ViewFile {
  const shown = shownChanges(file);
  const changes = shown.map(({ change }): ViewChange =>
    change.kind === "line"
      ? {
          ...change,
          before: visibleWhitespace(change.before),
          after: change.after === null ? null : visibleWhitespace(change.after),
          // What changes within the line, marked: never for a line added beside another or removed, which is all change.
          ...(change.after !== null && !change.insert && { marks: lineMarks(change.before, change.after) }),
        }
      : change
  );
  return { name: file.name, changes, ...showChanges(shown, file.context ?? [], radius) };
}

/**
 * What the page is sent, or the snapshot holds. `portable` for the
 * snapshot, which is for sending to someone: an outcome is said in the
 * app's own sentence alone, without the system's words after it, which can
 * name a backup's path, and with it the workspace's and the person's; and a
 * folder of `.pro` files written to is named by its last segment alone.
 */
export function reviewData(review: Review, { portable = false, recovery }: { portable?: boolean; recovery?: FoundJournal } = {}): ReviewData {
  // A run stopped half done in the workspace, which only the served page offers.
  const stopped = recovery && !portable ? recoveryView(recovery, review.root, review.choices.recovery) : undefined;
  const radius = review.plan.shown?.contextSlides ?? PAGE_CONTEXT_SLIDES;
  // An entry following a song renamed or moved, said by its own outcome: its rename written does not make it so.
  const follows = followsOutcome(review);
  const unread = unreadIn(review);
  return {
    files: review.plan.files.map((file) => viewFile(file, radius)),
    ...(stopped && { recovery: stopped }),
    ...(review.plan.playlists && { playlists: { changes: review.plan.playlists.changes.map(({ view }) => view) } }),
    // Said on the page as in the form: where the client cannot ask, the page is all the person sees before a write.
    writing: {
      to: destinations(writtenFiles(review.plan), review, { portable }),
      ...writingTo(writtenFiles(review.plan)),
      ...(review.plan.playlists && { playlists: true }),
    },
    choices: review.choices.changes,
    written: [...writtenIn(review), ...follows.written],
    needNewPlan: [...needNewPlan(review), ...follows.needNewPlan],
    ...(unread.length > 0 && { unread }),
    runs: review.runs.map((run) => ({
      at: run.at,
      ...(run.pending && pendingOf(review)),
      files: run.files.map(({ name, written, reason, detail, entriesBroken }) => ({ name, written, reason, ...(entriesBroken && { entriesBroken }), ...(!portable && detail && { detail }) })),
    })),
  };
}

/** A pending run as the page says it: under way here, in another server whose lock is there, or its outcome lost, and then what it may have written. */
function pendingOf(review: Review): Pick<ReviewData["runs"][number], "pending" | "lock" | "writes"> {
  if (applyingNow(review.folder)) return { pending: "running" };
  const lock = lockHolder(review.folder);
  return lock ? { pending: "elsewhere", lock } : { pending: "unsaved", writes: planWrites(review.plan) };
}
