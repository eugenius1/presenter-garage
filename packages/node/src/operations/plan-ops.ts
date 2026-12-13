import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { createI18n, LANGUAGES, type Lang } from "@presenter-garage/core/i18n/core";
import { isLine } from "@presenter-garage/core/lib/edit";
import { MAX_CONTEXT_SLIDES } from "@presenter-garage/core/lib/change-view";
import {
  FORM_CONTEXT_SLIDES,
  MAX_PLAN_LINES,
  MAX_REVIEW_LINES,
  newPlan,
  PAGE_CONTEXT_SLIDES,
  planFiles,
  planView,
  type AppliedFile,
  type PlannedFile,
  type PlanShown,
  type RequestedChange,
} from "../edits";
import { absoluteFolder } from "../commands/out-folder";
import { planSync, readSyncInput, writeSync } from "../commands/sync";
import { thisComputerPeer } from "../database-peer";
import { planRevert } from "../database-revert";
import { changeNumbers, chosenNow, createReview, needNewPlan, readReview, writtenIn, type Review } from "../review";
import type { OpenedWorkspace } from "../session";
import { UserError, openRoots } from "../workspace";
import { openBackupDir } from "../write";
import { defineOperation, readIn, readWhole, writeWhole, type OperationContext } from "./operation";
import { absolutePath, doubtAbout } from "./out-ops";
import { restylesOf } from "../style-source";
import { APPLY_STYLES, APPLY_STYLES_SAID } from "./styles";

/**
 * Planning slide edits, and the review folders a person chooses them in.
 * Nothing here writes a presentation: a plan is applied by `apply_edits`,
 * which is a surface's own, since it asks the person (AGENTS.md's guard 3),
 * and writes through `applyPlan()`.
 */

/** The workspace open now, where slide text can be edited. */
export type EditableWorkspace = OpenedWorkspace & { backupDir: string };

/** The workspace open now, if slide text can be edited in it. */
export async function editable(ctx: Pick<OperationContext, "session">): Promise<EditableWorkspace> {
  const open = await ctx.session.get();
  if (!open.backupDir) throw new UserError(`Slide text cannot be edited in ${open.root}: ${open.notes.join(" ")}`);
  return open as EditableWorkspace;
}

/** An outcome for the model: each refusal said in the app's own English sentence, the system's words after it. */
export function sayRefusals<R extends { files: Pick<AppliedFile, "reason" | "detail">[] }>(run: R): R {
  const refusals = createI18n("en").t.tools.presentations.refusals;
  return { ...run, files: run.files.map((file) => (file.reason ? { ...file, detail: [refusals[file.reason], file.detail].filter(Boolean).join(": ") } : file)) };
}

/** A review in counts, for a model: never its lines, which stay on disk. */
export function reviewSummary(review: Review) {
  const lines = review.plan.files.reduce((sum, f) => sum + f.edits.filter(({ edit }) => isLine(edit)).length, 0);
  const structural = review.plan.files.reduce((sum, f) => sum + f.edits.filter(({ edit }) => !isLine(edit)).length, 0);
  return {
    review: review.folder,
    presentations: review.plan.files.length,
    changes: { lines, structural },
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
  return planView(review.plan).flatMap((file) =>
    [...file.lines, ...file.changes]
      .filter(({ n }) => wanted.has(n))
      .map((change) => ({ path: file.path, presentation: file.name, ...change, ticked: review.choices.changes[change.n]?.ticked === true }))
  );
}

/** Every change the person left a note on, said briefly, with whether it was left ticked. */
export function reviewNotes(review: Review) {
  const noted = new Set(changeNumbers(review.plan).filter((n) => review.choices.changes[n]?.note));
  return described(review, noted).map((change) => ({ ...change, note: review.choices.changes[change.n].note! }));
}

/** A review just made, put in front of the person where the surface can, and said in counts. */
async function presented(ctx: OperationContext, review: Review) {
  const page = ctx.present ? await ctx.present(review) : undefined;
  return {
    ...reviewSummary(review),
    ...(page ?? { next: "The review is made: the person chooses on its page, which open_review shows them." }),
  };
}

/** Files planned, kept in a new review folder inside `folder`, and shown to the person. */
async function reviewed(ctx: OperationContext, open: EditableWorkspace, files: PlannedFile[], folder: string, shown?: PlanShown) {
  const made = { root: open.root, backupDir: open.backupDir };
  const review = await createReview(absoluteFolder(folder, "the review"), [open.root], newPlan(files, shown), made, ctx.reviewsDir);
  return presented(ctx, review);
}

const CONTEXT_SLIDES = z
  .number()
  .int()
  .min(0)
  .max(MAX_CONTEXT_SLIDES)
  .optional()
  .describe(
    "How many slides either side of each change the person is shown, to read it by, in the confirmation form and on " +
      "the review page alike. By default 1 in each."
  );

const LANG = z
  .enum(LANGUAGES as [Lang, ...Lang[]])
  .optional()
  .describe(
    "The language the person writes to you in, if it is one of these: the confirmation form speaks it. Without it, " +
      "the form speaks this computer's language. The review page follows the browser's. Only how changes read."
  );

const REVIEW = z
  .string()
  .optional()
  .describe(
    "An absolute folder, outside the workspace, to make the review in for the person to choose on a page: a new review " +
      "folder is made inside it, and nothing already there is touched. The answer's `review` is that folder."
  );

/** How a plan is shown to the person, kept with it, and how many slides it keeps either side of a change: as many as either surface shows. */
const showing = ({ contextSlides, lang }: { contextSlides?: number; lang?: Lang }) => ({
  shown: { ...(lang && { lang }), ...(contextSlides !== undefined && { contextSlides }) } as PlanShown,
  radius: contextSlides ?? Math.max(FORM_CONTEXT_SLIDES, PAGE_CONTEXT_SLIDES),
});

const NEXT_FORM = "Then call apply_edits with the planId: the person is asked there, by their app, to confirm.";

const ON_A_PAGE =
  `With \`review\` instead -- for a bigger cleanup (up to ${MAX_REVIEW_LINES} changes), or a client that cannot ask its ` +
  "user -- the plan is kept in a new review folder inside it and shown to the person on a page of its own, where they " +
  "untick what they do not want and leave notes, and can come back to it later (open_review). The answer is counts and " +
  "the folder, not the lines. When they say they are done, call apply_edits with `review`. Never choose for them.";

const file = z.string().describe("The .pro file.");
const index = z.number().int().min(0);

export const planEdits = defineOperation({
  name: "plan_edits",
  title: "Plan slide edits",
  description:
    "Work out changes to slides, writing nothing: their text (`edits`), and their structure -- a group renamed " +
    "(`renameGroups`), a macro on a slide swapped for another (`swapMacros`) or added to it (`addMacros`), a slide moved " +
    "(`moveSlides`), copied (`duplicateSlides`) or removed (`removeSlides`), a new slide added with its own words " +
    "(`addSlides`), a group left empty dropped (`dropGroups`), slides given a theme style's or another slide's look " +
    "(`applyStyles`). " +
    "Each text edit names a line by the `path`, `boxIndex` and `lineIndex` read_presentation or list_presentations' " +
    "`text` search gave it, and the whole text the line should read afterwards, or null to remove the line. Only what " +
    "differs is touched, so formatting elsewhere on the line is kept. With `insert`, the edit adds `text` as a new line " +
    "after (or before) that line instead, leaving it as it is; the new line takes its formatting as ProPresenter would " +
    "(in a ProPresenter 22 workspace, a line added before another takes the line above's), and several added on one " +
    "side of one line read in the order given. Line indexes always name lines as they read now, before " +
    "any edit. A group is named by its `groupIndex` in read_presentation's `groups`, and renamed to exactly " +
    "the name given (a non-breaking space is a different name); a name in ProPresenter's configured groups " +
    "(read_configuration) brings that group's colour with it. A macro is named on its slide by name or uuid, " +
    "and swapped for a configured macro, named the same way; an added macro goes after the slide's other actions, stored " +
    "as a macro on another slide of the presentation is (with none, it cannot be added). A slide and the slide it goes " +
    "before are named by `slideIndex`, a group by `groupIndex`, all as read now: a slide moved or copied goes into " +
    "`toGroup`, before `beforeSlide` (a slide of that group) or at the group's end; a copy with neither goes right after " +
    "its slide. A new slide is made from slide `like`, its look, macros and other boxes kept and the first of its text " +
    "boxes holding words reading `lines`, and goes where a copy of `like` would. " +
    "A group is dropped only when the plan's other changes leave it empty, and from every arrangement too. " +
    APPLY_STYLES_SAID +
    "No change may need a slide another moves or removes. Returns a `planId`, every line as it is and as " +
    "it would read (an added line with `before` null), and every structural change as it is and as it would " +
    "be; a line's `styling` says what the change does to formatting ranges on it (All Caps, say), which the " +
    "person sees too. If any edit cannot be made, nothing is planned and the error says which. " +
    `${NEXT_FORM} At most ${MAX_PLAN_LINES} changes. ${ON_A_PAGE}`,
  input: {
    edits: z
      .array(
        z.object({
          path: file,
          boxIndex: index,
          lineIndex: index,
          text: z
            .string()
            .nullable()
            .describe("The line's whole new text, on one line; null removes the line. With `insert`, the added line's text."),
          insert: z.enum(["after", "before"]).optional().describe("Add `text` as a new line on this side of the line, instead of changing the line."),
        })
      )
      .max(MAX_REVIEW_LINES)
      .optional(),
    renameGroups: z
      .array(
        z.object({
          path: file,
          groupIndex: index.describe("The group's `groupIndex` in read_presentation's `groups`."),
          name: z.string().describe("The group's whole new name."),
        })
      )
      .max(MAX_REVIEW_LINES)
      .optional(),
    swapMacros: z
      .array(
        z.object({
          path: file,
          slideIndex: index,
          from: z.string().describe("The macro on the slide to replace, by name or uuid."),
          to: z.string().describe("The configured macro to put in its place, by name or uuid."),
        })
      )
      .max(MAX_REVIEW_LINES)
      .optional(),
    addMacros: z
      .array(z.object({ path: file, slideIndex: index, macro: z.string().describe("The configured macro to add, by name or uuid.") }))
      .max(MAX_REVIEW_LINES)
      .optional(),
    moveSlides: z
      .array(
        z.object({
          path: file,
          slideIndex: index,
          toGroup: index.optional().describe("The group's `groupIndex`; the slide goes at its end unless `beforeSlide` is given."),
          beforeSlide: index.optional().describe("The slide, in that group, to put it before."),
        })
      )
      .max(MAX_REVIEW_LINES)
      .optional(),
    addSlides: z
      .array(
        z.object({
          path: file,
          like: index.describe("The slide it is made from: its look, macros and other text boxes."),
          lines: z.array(z.string()).min(1).describe("What the first of its text boxes holding words reads, one line each."),
          toGroup: index.optional().describe("The group it goes into, at its end unless `beforeSlide` is given."),
          beforeSlide: index.optional().describe("The slide to put it before. With neither, right after `like`."),
        })
      )
      .max(MAX_REVIEW_LINES)
      .optional(),
    duplicateSlides: z
      .array(
        z.object({
          path: file,
          slideIndex: index,
          toGroup: index.optional().describe("The group the copy goes into, at its end unless `beforeSlide` is given."),
          beforeSlide: index.optional().describe("The slide to put the copy before. With neither, right after the slide."),
        })
      )
      .max(MAX_REVIEW_LINES)
      .optional(),
    removeSlides: z.array(z.object({ path: file, slideIndex: index })).max(MAX_REVIEW_LINES).optional(),
    dropGroups: z
      .array(z.object({ path: file, groupIndex: index.describe("A group the plan's other changes leave empty, or one that is empty.") }))
      .max(MAX_REVIEW_LINES)
      .optional(),
    applyStyles: APPLY_STYLES,
    review: REVIEW,
    contextSlides: CONTEXT_SLIDES,
    lang: LANG,
  },
  touches: "plans",
  editing: true,
  async run(args, ctx) {
    const { edits = [], review, contextSlides, lang } = args;
    const open = await editable(ctx);
    const { shown, radius } = showing({ contextSlides, lang });
    const structural: RequestedChange[] = [
      ...(args.renameGroups ?? []).map((r) => ({ kind: "renameGroup" as const, ...r })),
      ...(args.swapMacros ?? []).map((r) => ({ kind: "swapMacro" as const, ...r })),
      ...(args.addMacros ?? []).map((r) => ({ kind: "addMacro" as const, ...r })),
      ...(args.moveSlides ?? []).map((r) => ({ kind: "moveSlide" as const, ...r })),
      ...(args.duplicateSlides ?? []).map((r) => ({ kind: "duplicateSlide" as const, ...r })),
      ...(args.addSlides ?? []).map((r) => ({ kind: "addSlide" as const, ...r })),
      ...(args.removeSlides ?? []).map((r) => ({ kind: "removeSlide" as const, ...r })),
      ...(args.dropGroups ?? []).map((r) => ({ kind: "dropGroup" as const, ...r })),
    ];
    // Each presentation's restyles, a change a slide, and the slides left alone, said beside the plan.
    const restyles = [];
    for (const request of args.applyStyles ?? []) {
      const { requests, report } = await restylesOf([open.root], request);
      structural.push(...requests);
      restyles.push(report);
    }
    const said = restyles.length > 0 ? { restyles } : {};
    if (review !== undefined) {
      return { ...(await reviewed(ctx, open, await planFiles([open.root], edits, structural, MAX_REVIEW_LINES, radius), review, shown)), ...said };
    }
    const made = ctx.session.keep(open, await planFiles([open.root], edits, structural, MAX_PLAN_LINES, radius), shown);
    return { planId: made.id, files: planView(made), ...said };
  },
});

export const planRevertOp = defineOperation({
  name: "plan_revert",
  title: "Plan putting a presentation back as a revision left it",
  description:
    "In a ProPresenter 22 workspace: the changes that put a presentation back as it read at the end of one of its " +
    "revisions (read_presentation with `revisions`), worked out by the server as the same edits plan_edits makes -- lines " +
    "replaced, removed or added, groups renamed or dropped, macros swapped or added, slides moved or removed -- and " +
    "planned as it plans them, one tick box each, then checked: made all together, they must make it read as the " +
    "revision, every line and the whole structure. Written, once applied, as a new change on top, so the history is " +
    "kept. A revert that needs anything these edits cannot make (a slide or group deleted since, a macro taken off) is " +
    "refused with every such difference said, and nothing is planned. Formatting and anything else beyond the words and " +
    `the structure is neither compared nor put back. ${NEXT_FORM} ${ON_A_PAGE}`,
  input: {
    path: z.string().describe("The presentation, in a ProPresenter 22 workspace."),
    revision: z.string().describe("The revision's `id`, from read_presentation with `revisions`."),
    review: REVIEW,
    contextSlides: CONTEXT_SLIDES,
    lang: LANG,
  },
  touches: "plans",
  editing: true,
  async run({ path: given, revision: id, review, contextSlides, lang }, ctx) {
    const open = await editable(ctx);
    const { shown, radius } = showing({ contextSlides, lang });
    const max = review !== undefined ? MAX_REVIEW_LINES : MAX_PLAN_LINES;
    const { file: planned, revision } = await planRevert([open.root], given, id, max, await thisComputerPeer(), radius);
    const reverting = { id: revision.id, by: revision.by, ...(revision.to && { at: revision.to.toISOString() }) };
    if (review !== undefined) return { revert: reverting, ...(await reviewed(ctx, open, [planned], review, shown)) };
    const made = ctx.session.keep(open, [planned], shown);
    return { planId: made.id, revert: reverting, files: planView(made) };
  },
});

export const planSyncOp = defineOperation({
  name: "plan_sync",
  title: "Plan the changes a comparison's decisions take",
  description:
    "Turn the decisions a person made on compare_workspaces' report.html (the decisions.json it downloads) into a " +
    "plan for the workspace open now, which must be the comparison's base: every line, group name, slide, group and " +
    "macro they took from the other workspace becomes a change here -- a line replaced, removed or added, a group " +
    "renamed or dropped, a slide removed, a macro swapped or added -- as plan_edits would plan it. Nothing is " +
    "written: the plan is kept in a new review folder inside `review` and shown to the person on its page, where they " +
    "tick each change, then apply_edits with `review` writes what they left ticked. The person is asked, by " +
    "their app, to let the other workspace be read again. What cannot be planned (a slide or a group only the other " +
    "workspace has, a change the file refuses, a song changed since the comparison) is listed with why in sync.json " +
    "and sync.txt in that folder. Answers with counts and paths, no lyrics. The decisions are a proposal, not the " +
    "person's confirmation: never tick, untick or apply for them.",
  input: {
    compare: z.string().describe("compare.json from compare_workspaces, or the folder holding it, as an absolute path."),
    decisions: z.string().describe("The decisions.json the person saved from report.html, as an absolute path."),
    review: z
      .string()
      .describe("An absolute folder, outside both workspaces, to make the review in: a new folder is made inside it, and nothing already there is touched."),
  },
  touches: "plans",
  editing: true,
  async run({ compare, decisions, review }, ctx) {
    const open = await editable(ctx);
    const dir = absoluteFolder(review, "the review");
    let compareFile = absolutePath(compare, "compare.json");
    if ((await fs.stat(compareFile).catch(() => undefined))?.isDirectory()) compareFile = path.join(compareFile, "compare.json");
    const input = await readSyncInput(compareFile, absolutePath(decisions, "decisions.json"));
    const { base } = input.compare;
    const other = base === "a" ? "b" : "a";
    const [baseRoot] = await openRoots([input.compare[base].root]);
    if (baseRoot !== open.root) {
      throw new UserError(
        `This comparison writes into ${input.compare[base].root}, its base, and the workspace open now is ${open.root}. ` +
          "Open the base with switch_workspace first, so the plan is made where it would be written."
      );
    }
    const [otherRoot] = await openRoots([input.compare[other].root]);
    // Checked against the open workspace when it was opened, and never against this one: a review applied with its
    // backups inside the other workspace would leave copies there that ProPresenter lists, and can edit.
    await openBackupDir(open.backupDir, [open.root, otherRoot]);
    // The other workspace is read only once the person has let it be, as compare_workspaces asks.
    const answer = await ctx.approve({
      message:
        `Read ${await ctx.session.label(otherRoot)} again, to plan the changes your decisions take from it into ` +
        `${await ctx.session.label(open.root)}? Nothing is written: the plan goes to a review page in ${dir}, ` +
        `where you tick each change.${await doubtAbout(otherRoot)}`,
      cannotAsk: "This MCP client cannot ask its user to approve reading another workspace, so nothing was planned.",
      unchanged: "nothing was planned",
    });
    if (answer !== "accept") return { answer };
    if (ctx.signal.aborted) throw new UserError("The call was cancelled before the answer came back, so nothing was planned.");
    const roots = { [base]: open.root, [other]: otherRoot } as Record<"a" | "b", string>;
    // The words alone: no edit dates, so no older workspace read for them.
    const a = await readWhole(ctx, roots.a, { undated: true }, input.compare.a.label);
    const b = await readWhole(ctx, roots.b, { undated: true }, input.compare.b.label);
    const result = await planSync(input, a, b);
    const workspaces = [a.root, b.root, ...[a.legacy, b.legacy].filter((l) => l !== undefined)];
    const written = await writeSync(dir, result, workspaces, { root: open.root, backupDir: open.backupDir }, ctx.reviewsDir);
    const shown = written.review ? await presented(ctx, written.review) : { out: written.out };
    return { answer, ...shown, sync: written.summary, report: written.files };
  },
});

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
    return {
      ...reviewSummary(review),
      // In a presentation an earlier apply wrote: plan these again to make them.
      needNewPlan: needNewPlan(review).length,
      ...(last && {
        lastApply: {
          at: last.at,
          written: last.written.length,
          // Each refusal said as apply_edits says it: the page says its own in the person's language.
          files: sayRefusals({ files: last.files.map(({ name, written, reason, detail }) => ({ name, written, reason, detail })) }).files,
        },
      }),
      notes: reviewNotes(review),
    };
  },
  // Everything, for the person or a later look: every run, and every change that needs a new plan.
  async writeOut({ folder }, ctx, out) {
    // Taken before the review is read: one switched to meanwhile is refused, not missed.
    const read = readIn(ctx.session);
    const review = await readReview(folder, ctx.reviewsDir);
    const whole = {
      ...reviewSummary(review),
      needNewPlan: described(review, new Set(needNewPlan(review))),
      runs: review.runs.map((run) => ({ ...run, files: sayRefusals(run).files })),
      notes: reviewNotes(review),
    };
    // Kept out of the workspace open as well as the review's own, which can be another.
    return writeWhole("read_review", ["needNewPlan", "runs", "notes"], whole, out, read, [review.root]);
  },
});

export const applyEdits = defineOperation({
  name: "apply_edits",
  title: "Apply planned slide edits",
  description:
    "Apply a plan from plan_edits or plan_revert, once the person confirms it. Their app shows them every change " +
    "as it is and as it would be, and they can untick any; only ticked changes are written. Each file is " +
    "backed up outside the workspace first, checked, and read back once written; a file that changed " +
    "since the plan was made is left alone. A plan is used once, whatever the answer. Needs an MCP " +
    "client that can ask its user a question (elicitation); with one that cannot, nothing is written: plan with " +
    "`review` instead, for the person to choose on a page. " +
    "With `review` instead of planId, applies what the person left ticked on a review's page, once they say they are " +
    "done: where their client can ask, they confirm the chosen set once; where it cannot, their saved choices are taken " +
    "as theirs, so never change them. Only changes not written by an earlier apply are written, a file changed " +
    "since the plan is skipped while the rest are written, and the answer carries the person's notes.",
  input: {
    planId: z.string().optional().describe("The planId plan_edits or plan_revert returned."),
    review: z.string().optional().describe("Instead of planId: the review folder a plan made with `review`, as its answer named it."),
  },
  touches: "applies",
  editing: true,
});
