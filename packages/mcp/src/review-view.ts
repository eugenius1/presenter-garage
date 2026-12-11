import { macroNames, placeAmongSlides, shownGroupName } from "@presenter-garage/core/lib/slide-context";
import { editSlides, isLine } from "@presenter-garage/core/lib/edit";
import { visibleWhitespace } from "@presenter-garage/core/lib/whitespace";
import type { PlannedFile } from "@presenter-garage/node/edits";
import { needNewPlan, writtenIn, type Review } from "@presenter-garage/node/review";
import { createI18n } from "@presenter-garage/core/i18n/core";
import type { ReviewData, ViewChange, ViewFile, ViewSlide } from "@presenter-garage/core/lib/review-data";
import { beforeWriting, changeWhere, describeChange, lineWhere } from "./wording";

const refusals = createI18n("en").t.tools.presentations.refusals;

/**
 * A review as its page draws it: every change in words, each among the
 * slides around it as they read when the plan was made, with the person's
 * choices and what earlier applies did. The page and its read-only snapshot
 * draw the same data.
 *
 * Built here rather than in the page, so the page only draws, and every
 * word it shows of a change comes from the code the confirmation form uses.
 * The shape is `packages/core/src/lib/review-data.ts`, which the page
 * (`packages/ui/src/review/`) reads.
 */

function changesOf(file: PlannedFile): ViewChange[] {
  return file.edits.map(({ n, edit: fix, styling }): ViewChange =>
    isLine(fix)
      ? {
          n,
          kind: "line",
          where: lineWhere(fix),
          before: fix.insert ? null : visibleWhitespace(fix.before),
          after: fix.after === null ? null : visibleWhitespace(fix.after),
          ...(fix.insert && { insert: fix.insert, beside: visibleWhitespace(fix.before) }),
          ...(styling && { styling }),
        }
      : { n, kind: "structure", where: changeWhere(fix), said: describeChange(fix) }
  );
}

/**
 * Each change among the slides around it, by core's rules, as the web app
 * places a finding: a changed line in the line's place, an added line on its
 * side of the line it goes beside, a structural change at the top of the
 * slide it is on, a group renamed marking every slide it holds.
 */
function placed(file: PlannedFile): Pick<ViewFile, "runs" | "stray"> {
  type Item = { n: number; slideIndex: number; boxIndex?: number; lineIndex?: number; insert?: "before" | "after"; slides?: number[] };
  const items = file.edits.map(({ n, edit }): Item => {
    if (isLine(edit)) return { n, slideIndex: edit.slideIndex, boxIndex: edit.boxIndex, lineIndex: edit.lineIndex, insert: edit.insert };
    const slides = editSlides(edit);
    return { n, slideIndex: slides[0] ?? -1, slides };
  });
  const holding = (item: Item) => item.slides ?? [item.slideIndex];
  // The plan does not keep the slide count; the context it does keep was cut by the same windows.
  const { runs, stray } = placeAmongSlides(items, file.context ?? [], Number.MAX_SAFE_INTEGER, holding);
  return {
    runs: runs.map((run) =>
      run.map((slide): ViewSlide => ({
        slideIndex: slide.slideIndex,
        group: shownGroupName(slide.groupName ?? ""),
        macros: macroNames(slide.macros),
        holds: slide.holds,
        entries: slide.items.map((entry) => ("item" in entry ? { n: entry.item.n } : { text: entry.line.text })),
      }))
    ),
    stray: stray.map(({ n }) => n),
  };
}

/**
 * What the page is sent, or the snapshot holds. `portable` for the
 * snapshot, which is for sending to someone: an outcome is said in the
 * app's own sentence alone, without the system's words after it, which can
 * name a backup's path, and with it the workspace's and the person's.
 */
export function reviewData(review: Review, { portable = false } = {}): ReviewData {
  return {
    title: `Review: ${review.plan.files.length === 1 ? review.plan.files[0].name : `${review.plan.files.length} presentations`}`,
    files: review.plan.files.map((file): ViewFile => ({ name: file.name, changes: changesOf(file), ...placed(file) })),
    // Said on the page as in the form: where the client cannot ask, the page is all the person sees before a write.
    warning: Object.values(beforeWriting(review.plan.files)).join("").trim(),
    choices: review.choices.changes,
    written: [...writtenIn(review)],
    needNewPlan: needNewPlan(review),
    runs: review.runs.map((run) => ({
      at: run.at,
      files: run.files.map(({ name, written, reason, detail }) => ({
        name,
        written,
        reason,
        detail: portable ? reason && refusals[reason] : detail,
      })),
    })),
  };
}
