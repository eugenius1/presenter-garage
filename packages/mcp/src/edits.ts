import type { McpServer, RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { createI18n } from "@presenter-garage/core/i18n/core";
import {
  applyPlan as applyShared,
  changesOf,
  linesOf,
  MAX_PLAN_LINES,
  MAX_REVIEW_LINES,
  planSlideEdits,
  PlanStore,
  planView,
  type AppliedFile,
  type Plan,
  type PlannedFile,
  type RequestedChange,
} from "@presenter-garage/node/edits";
import { CONTEXT_SLIDES, macroNames, slideHeading, type ContextSlide } from "@presenter-garage/core/lib/slide-context";
import type { SlidePlace } from "@presenter-garage/core/lib/structure";
import { editSlides, isLine } from "@presenter-garage/core/lib/edit";
import { UserError } from "@presenter-garage/node/workspace";
import { thisComputerPeer } from "@presenter-garage/node/database-peer";
import { planRevert } from "@presenter-garage/node/database-revert";
import { answer, CONFIRM_TIMEOUT_MS } from "./answer";
import { refuseUnlessOpen, type WorkspaceHolder, type OpenWorkspace } from "./workspace-holder";
import { registerReviewTools, type ReviewApplyResult, type ReviewOptions } from "./review-tools";
import { registerSyncTool } from "./sync-tools";
import { beforeWriting, changeWhere, count, describeChange, lineSaid, lineWhere } from "./wording";

export { describeChange } from "./wording";

export { MAX_PLAN_LINES, planSlideEdits, PlanStore, type Plan } from "@presenter-garage/node/edits";

/**
 * The MCP server's half of editing slide text: its two tools, the
 * confirmation it asks the person through elicitation, and the outcome in a
 * model's words. Planning
 * and applying are `packages/node/src/edits.ts`, shared with the desktop
 * app, so there is one write path. See AGENTS.md for the four guards and
 * where each is kept on this surface.
 */

const { t } = createI18n("en");
const refusals = t.tools.presentations.refusals;

/** A confirmation form: one tick box per change, all ticked, each saying what it changes and showing the slides around it. */
export function confirmationRequest(plan: Plan, backupDir: string) {
  const properties: Record<string, { type: "boolean"; title: string; description: string; default: boolean }> = {};
  for (const file of plan.files) {
    const around = contextOf(file);
    for (const { edit: fix, n, styling } of file.edits) {
      if (!isLine(fix)) continue;
      properties[`line${n}`] = {
        type: "boolean",
        title: `${n}. ${file.name} (${lineWhere(fix)})`,
        description: lineSaid(fix, styling) + (around.get(n) ?? ""),
        default: true,
      };
    }
    for (const { change, n } of changesOf(file)) {
      properties[`change${n}`] = {
        type: "boolean",
        title: `${n}. ${file.name} (${changeWhere(change)})`,
        description: describeChange(change) + (around.get(n) ?? ""),
        default: true,
      };
    }
  }
  const lines = plan.files.reduce((sum, f) => sum + linesOf(f).length, 0);
  const changes = plan.files.reduce((sum, f) => sum + changesOf(f).length, 0);
  const what = [lines && count(lines, "line"), changes && count(changes, "other change")].filter(Boolean).join(" and ");
  const { cloud, closed } = beforeWriting(plan.files);
  return {
    message:
      cloud +
      `Make ${what} in ${count(plan.files.length, "presentation")}? ` +
      `Untick any change to leave that as it is. Each presentation is backed up to ${backupDir} before it is changed. ` +
      closed +
      ` Under each change are the ${CONTEXT_SLIDES} slides either side of it as they read now, to read it by: ` +
      "⏎ between lines, ‖ between text boxes, ∅ for a blank line or a slide with no text. " +
      "Nothing there changes but the line marked ⟦n: …⟧, which change n changes, and ⟦n: added⟧, where change n adds a line; " +
      "a group name or macro marked ⟦n: …⟧ is the one change n renames or swaps, ⟦n: + …⟧ a macro change n adds, " +
      "and a mark after a slide's heading says what change n does to that slide, or puts beside it. " +
      "A > marks a slide holding a change.",
    requestedSchema: { type: "object" as const, properties },
  };
}

/**
 * The slides around a file's changes, as text to put under each change:
 * the whole run under the first change in it, and a pointer to that under
 * the others, so changes close together share their context instead of
 * repeating it. Compact, since a client's form is no reading pane. Display
 * only: nothing here is a field, so nothing here can be ticked or written.
 */
function contextOf(file: PlannedFile): Map<number, string> {
  const out = new Map<number, string>();
  const everything = file.edits.map(({ n, edit }) => ({ n, slides: editSlides(edit) })).sort((a, b) => a.n - b.n);
  for (const run of runs(file.context ?? [])) {
    const first = run[0].slideIndex;
    const last = run.at(-1)!.slideIndex;
    const inRun = everything.filter(({ slides }) => slides.some((i) => i >= first && i <= last));
    if (inRun.length === 0) continue;
    const span = first === last ? `Slide ${first + 1}` : `Slides ${first + 1}–${last + 1}`;
    out.set(inRun[0].n, `\n\n${span}:\n${run.map((slide) => slideText(slide, file)).join("\n")}`);
    for (const { n } of inRun.slice(1)) if (!out.has(n)) out.set(n, `\n\n${span}: shown under change ${inRun[0].n}.`);
  }
  return out;
}

/** Slides that follow one another, each run one stretch of context. */
function runs(slides: readonly ContextSlide[]): ContextSlide[][] {
  const out: ContextSlide[][] = [];
  for (const slide of slides) {
    const run = out.at(-1);
    if (run && run.at(-1)!.slideIndex === slide.slideIndex - 1) run.push(slide);
    else out.push([slide]);
  }
  return out;
}

/**
 * One slide on one line: number, group and macros, then its lines, each
 * change on it marked where it falls. The marks and separators are ones
 * lyrics do not use: French sets its quotes in « », and a line can hold a
 * slash, or read "(blank)".
 */
function slideText(slide: ContextSlide, file: PlannedFile): string {
  const here = linesOf(file).filter(({ fix }) => fix.slideIndex === slide.slideIndex);
  const added = (side: "before" | "after", at: typeof here) => at.filter(({ fix }) => fix.insert === side).map(({ n }) => `⟦${n}: added⟧`);
  const boxes: string[][] = [];
  let box: number | undefined;
  for (const line of slide.lines) {
    if (line.boxIndex !== box) boxes.push([]);
    box = line.boxIndex;
    const at = here.filter(({ fix }) => fix.boxIndex === line.boxIndex && fix.lineIndex === line.lineIndex);
    const text = line.text === "" ? "∅" : line.text;
    const changed = at.find(({ fix }) => !fix.insert);
    boxes.at(-1)!.push(...added("before", at), changed ? `⟦${changed.n}: ${text}⟧` : text, ...added("after", at));
  }
  // A group renamed, or a macro swapped or added, marked where the heading names it; a slide moved, copied or removed, after it.
  let group = slide.groupName ?? "";
  const macros = macroNames(slide.macros);
  const notes: string[] = [];
  const at = slide.slideIndex;
  /** Where a slide moved or copied goes, said on the slide it goes beside. */
  const lands = (n: number, what: string, to: SlidePlace) => {
    if (to.beforeSlide === at) notes.push(`⟦${n}: ${what} goes before this⟧`);
    else if (to.afterCue !== undefined && to.afterSlide === at) notes.push(`⟦${n}: ${what} goes right after this⟧`);
    else if (to.beforeSlide === undefined && to.afterSlide === at) notes.push(`⟦${n}: ${what} goes at the end of “${to.groupName}”⟧`);
  };
  for (const { n, change } of changesOf(file)) {
    switch (change.kind) {
      case "renameGroup":
        if (change.slides.includes(at)) group = `⟦${n}: ${group}⟧`;
        break;
      case "swapMacro":
        if (change.slideIndex === at && macros[change.macroIndex] !== undefined) macros[change.macroIndex] = `⟦${n}: ${macros[change.macroIndex]}⟧`;
        break;
      case "addMacro":
        if (change.slideIndex === at) macros.push(`⟦${n}: + ${change.macro.name}⟧`);
        break;
      case "moveSlide":
        if (change.slideIndex === at) notes.push(`⟦${n}: moves to “${change.to.groupName}”⟧`);
        lands(n, `slide ${change.slideIndex + 1}`, change.to);
        break;
      case "duplicateSlide":
        if (change.slideIndex === at) notes.push(`⟦${n}: copied⟧`);
        lands(n, `a copy of slide ${change.slideIndex + 1}`, change.to);
        break;
      case "addSlide":
        lands(n, `a new slide: ${change.lines.join(" ⏎ ")}`, change.to);
        break;
      case "removeSlide":
        if (change.slideIndex === at) notes.push(`⟦${n}: removed⟧`);
        break;
      case "dropGroup":
        if (change.slides.includes(at)) notes.push(`⟦${n}: its group dropped⟧`);
        break;
    }
  }
  const structural = notes.length > 0 || group !== (slide.groupName ?? "") || macros.some((m, i) => m !== macroNames(slide.macros)[i]) || macros.length > slide.macros.length;
  const head = slideHeading(slide.slideIndex, group, macros, here.length > 0 || structural) + (notes.length ? ` ${notes.join(" ")}` : "");
  return `${head}: ${boxes.length ? boxes.map((lines) => lines.join(" ⏎ ")).join(" ‖ ") : "∅"}`;
}

export interface ApplyResult {
  /** What the person answered. Nothing is written unless they accepted. */
  answer: "accept" | "decline" | "cancel";
  backupFolder?: string;
  files: Omit<AppliedFile, "rangeReason">[];
}

/** Apply what the person left ticked in the one workspace open, each refusal said in the app's own English sentence. */
export async function applyPlan(
  root: string,
  plan: Plan,
  ticked: ReadonlySet<number>,
  backupDir: string,
  signal?: AbortSignal
): Promise<Omit<ApplyResult, "answer">> {
  const run = await applyShared([root], plan, ticked, backupDir, signal);
  return {
    backupFolder: run.backupFolder,
    files: run.files.map((file) =>
      file.reason ? { ...file, detail: [refusals[file.reason], file.detail].filter(Boolean).join(": ") } : file
    ),
  };
}

/** How many plans' workspaces are remembered: more than the plan store keeps. */
const MAX_REMEMBERED_PLANS = 50;

/**
 * The tools that edit, returned so the server can offer them only while
 * the workspace open can be backed up. Kept apart so a read-only server never
 * registers them, and so the person's answer is fetched here -- by the
 * server, from the client -- where the model cannot supply it. A plan made
 * with `out` is chosen on a review page instead: `review-tools.ts`.
 */
export function registerEditTools(server: McpServer, workspace: WorkspaceHolder, options: ReviewOptions = {}): RegisteredTool[] {
  const plans = new PlanStore();
  const reviews = registerReviewTools(server, workspace, applyPlan, options);
  /** The workspace each plan was made in: applied anywhere else, its paths and backups would be another workspace's. */
  const madeIn = new Map<string, OpenWorkspace & { backupDir: string }>();

  /** The workspace open now, if slide text can be edited in it. */
  const editable = async () => {
    const open = await workspace.get();
    if (!open.backupDir) throw new UserError(`Slide text cannot be edited in ${open.root}: ${open.notes.join(" ")}`);
    return open as OpenWorkspace & { backupDir: string };
  };

  const plan = server.registerTool(
    "plan_slide_edits",
    {
      title: "Plan slide edits",
      description:
        "Work out changes to slides, writing nothing: their text (`edits`), and their structure -- a group renamed " +
        "(`renameGroups`), a macro on a slide swapped for another (`swapMacros`) or added to it (`addMacros`), a slide moved " +
        "(`moveSlides`), copied (`duplicateSlides`) or removed (`removeSlides`), a new slide added with its own words " +
        "(`addSlides`), a group left empty dropped (`dropGroups`). " +
        "Each text edit names a line by the `path`, " +
        "`boxIndex` and `lineIndex` read_presentation or search_text gave it, and the whole text the line " +
        "should read afterwards, or null to remove the line. Only what differs is touched, so formatting " +
        "elsewhere on the line is kept. With `insert`, the edit adds `text` as a new line after (or before) " +
        "that line instead, leaving it as it is; the new line takes its All Caps, and several added on one " +
        "side of one line read in the order given. Line indexes always name lines as they read now, before " +
        "any edit. A group is named by its `groupIndex` in read_presentation's `groups`, and renamed to exactly " +
        "the name given (a non-breaking space is a different name); a name in ProPresenter's configured groups " +
        "(read_groups_and_macros) brings that group's colour with it. A macro is named on its slide by name or uuid, " +
        "and swapped for a configured macro, named the same way; an added macro goes after the slide's other actions, stored " +
        "as a macro on another slide of the presentation is (with none, it cannot be added). A slide and the slide it goes " +
        "before are named by `slideIndex`, a group by `groupIndex`, all as read now: a slide moved or copied goes into " +
        "`toGroup`, before `beforeSlide` (a slide of that group) or at the group's end; a copy with neither goes right after " +
        "its slide. A new slide is made from slide `like`, its look, macros and other boxes kept and the first of its text " +
        "boxes holding words reading `lines`, and goes where a copy of `like` would. " +
        "A group is dropped only when the plan's other changes leave it empty, and from every arrangement too. " +
        "No change may need a slide another moves or removes. Returns a `planId`, every line as it is and as " +
        "it would read (an added line with `before` null), and every structural change as it is and as it would " +
        "be; a line's `styling` says what the change does to formatting ranges on it (All Caps, say), which the " +
        "person sees too. If any edit cannot be made, nothing is planned and the error says which. " +
        `Then call apply_slide_edits with the planId: the person is asked there, by their app, to confirm. At most ${MAX_PLAN_LINES} changes. ` +
        `With \`out\`, for a bigger cleanup (up to ${MAX_REVIEW_LINES} changes), or a client that cannot ask its user: the plan is ` +
        "kept in a new review folder inside `out` and shown to the person on a page of its own, where they untick what they do " +
        "not want and leave notes, and can come back to it later (open_review). The answer is counts and the folder, not the " +
        "lines. When they say they are done, call apply_slide_edits with `review`. Never choose for them. " +
        "With `revert` alone instead of any edit, in a ProPresenter 22 workspace: the changes that put a presentation back " +
        "as it read at the end of one of its revisions (list_revisions), worked out by the server as the same edits -- lines " +
        "replaced, removed or added, groups renamed or dropped, macros swapped or added, slides moved or removed -- and " +
        "planned as above, one tick box each, then checked: made all together, they must make it read as the revision, " +
        "every line and the whole structure. Written as a new change on top, so the history is kept. A revert that needs " +
        "anything these edits cannot make (a slide or group deleted since, a macro taken off) is refused with every such " +
        "difference said, and nothing is planned. Formatting and anything else beyond the words and the structure is " +
        "neither compared nor put back.",
      inputSchema: {
        edits: z
          .array(
            z.object({
              path: z.string().describe("The .pro file."),
              boxIndex: z.number().int().min(0),
              lineIndex: z.number().int().min(0),
              text: z
                .string()
                .nullable()
                .describe("The line's whole new text, on one line; null removes the line. With `insert`, the added line's text."),
              insert: z
                .enum(["after", "before"])
                .optional()
                .describe("Add `text` as a new line on this side of the line, instead of changing the line."),
            })
          )
          .max(MAX_REVIEW_LINES)
          .optional(),
        renameGroups: z
          .array(
            z.object({
              path: z.string().describe("The .pro file."),
              groupIndex: z.number().int().min(0).describe("The group's `groupIndex` in read_presentation's `groups`."),
              name: z.string().describe("The group's whole new name."),
            })
          )
          .max(MAX_REVIEW_LINES)
          .optional(),
        swapMacros: z
          .array(
            z.object({
              path: z.string().describe("The .pro file."),
              slideIndex: z.number().int().min(0),
              from: z.string().describe("The macro on the slide to replace, by name or uuid."),
              to: z.string().describe("The configured macro to put in its place, by name or uuid."),
            })
          )
          .max(MAX_REVIEW_LINES)
          .optional(),
        addMacros: z
          .array(
            z.object({
              path: z.string().describe("The .pro file."),
              slideIndex: z.number().int().min(0),
              macro: z.string().describe("The configured macro to add, by name or uuid."),
            })
          )
          .max(MAX_REVIEW_LINES)
          .optional(),
        moveSlides: z
          .array(
            z.object({
              path: z.string().describe("The .pro file."),
              slideIndex: z.number().int().min(0),
              toGroup: z.number().int().min(0).optional().describe("The group's `groupIndex`; the slide goes at its end unless `beforeSlide` is given."),
              beforeSlide: z.number().int().min(0).optional().describe("The slide, in that group, to put it before."),
            })
          )
          .max(MAX_REVIEW_LINES)
          .optional(),
        addSlides: z
          .array(
            z.object({
              path: z.string().describe("The .pro file."),
              like: z.number().int().min(0).describe("The slide it is made from: its look, macros and other text boxes."),
              lines: z.array(z.string()).min(1).describe("What the first of its text boxes holding words reads, one line each."),
              toGroup: z.number().int().min(0).optional().describe("The group it goes into, at its end unless `beforeSlide` is given."),
              beforeSlide: z.number().int().min(0).optional().describe("The slide to put it before. With neither, right after `like`."),
            })
          )
          .max(MAX_REVIEW_LINES)
          .optional(),
        duplicateSlides: z
          .array(
            z.object({
              path: z.string().describe("The .pro file."),
              slideIndex: z.number().int().min(0),
              toGroup: z.number().int().min(0).optional().describe("The group the copy goes into, at its end unless `beforeSlide` is given."),
              beforeSlide: z.number().int().min(0).optional().describe("The slide to put the copy before. With neither, right after the slide."),
            })
          )
          .max(MAX_REVIEW_LINES)
          .optional(),
        removeSlides: z
          .array(z.object({ path: z.string().describe("The .pro file."), slideIndex: z.number().int().min(0) }))
          .max(MAX_REVIEW_LINES)
          .optional(),
        dropGroups: z
          .array(
            z.object({
              path: z.string().describe("The .pro file."),
              groupIndex: z.number().int().min(0).describe("A group the plan's other changes leave empty, or one that is empty."),
            })
          )
          .max(MAX_REVIEW_LINES)
          .optional(),
        revert: z
          .object({
            path: z.string().describe("The presentation, in a ProPresenter 22 workspace."),
            revision: z.string().describe("The revision's `id`, from list_revisions."),
          })
          .optional()
          .describe("Put the presentation back as it read at the end of this revision, instead of any edit given here."),
        out: z
          .string()
          .optional()
          .describe(
            "An absolute folder, outside the workspace, to keep the plan in for the person to review on a page: a new folder " +
              "is made inside it, and nothing already there is touched."
          ),
      },
      // With `out` it writes a review folder, though never a ProPresenter file; each call makes a new one.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    (
      { edits = [], renameGroups = [], swapMacros = [], addMacros = [], moveSlides = [], duplicateSlides = [], addSlides = [], removeSlides = [], dropGroups = [], revert, out },
      { signal }
    ) =>
      answer(async () => {
        const open = await editable();
        const remember = (planId: string) => {
          madeIn.set(planId, open);
          while (madeIn.size > MAX_REMEMBERED_PLANS) madeIn.delete(madeIn.keys().next().value!);
        };
        if (revert !== undefined) {
          const given = [edits, renameGroups, swapMacros, addMacros, moveSlides, duplicateSlides, addSlides, removeSlides, dropGroups];
          if (given.some((list) => list.length > 0)) throw new UserError("Give `revert` alone: a revert is planned whole, from the revision, with no other edit beside it.");
          const max = out !== undefined ? MAX_REVIEW_LINES : MAX_PLAN_LINES;
          const { file, revision } = await planRevert([open.root], revert.path, revert.revision, max, await thisComputerPeer());
          const reverting = { id: revision.id, by: revision.by, ...(revision.to && { at: revision.to.toISOString() }) };
          if (out !== undefined) return { revert: reverting, ...(await reviews.planned(open, [file], out, signal)) };
          const made = plans.add([file]);
          remember(made.id);
          return { planId: made.id, revert: reverting, files: planView(made) };
        }
        const structural: RequestedChange[] = [
          ...renameGroups.map((r) => ({ kind: "renameGroup" as const, ...r })),
          ...swapMacros.map((r) => ({ kind: "swapMacro" as const, ...r })),
          ...addMacros.map((r) => ({ kind: "addMacro" as const, ...r })),
          ...moveSlides.map((r) => ({ kind: "moveSlide" as const, ...r })),
          ...duplicateSlides.map((r) => ({ kind: "duplicateSlide" as const, ...r })),
          ...addSlides.map((r) => ({ kind: "addSlide" as const, ...r })),
          ...removeSlides.map((r) => ({ kind: "removeSlide" as const, ...r })),
          ...dropGroups.map((r) => ({ kind: "dropGroup" as const, ...r })),
        ];
        if (out !== undefined) return reviews.plan(open, edits, structural, out, signal);
        const planned = await planSlideEdits([open.root], plans, edits, structural);
        remember(planned.planId);
        return planned;
      })
  );

  const apply = server.registerTool(
    "apply_slide_edits",
    {
      title: "Apply planned slide edits",
      description:
        "Apply a plan from plan_slide_edits, once the person confirms it. Their app shows them every change " +
        "as it is and as it would be, and they can untick any; only ticked changes are written. Each file is " +
        "backed up outside the workspace first, checked, and read back once written; a file that changed " +
        "since the plan was made is left alone. A plan is used once, whatever the answer. Needs an MCP " +
        "client that can ask its user a question (elicitation); with one that cannot, nothing is written. " +
        "With `review` instead, applies what the person left ticked on a review's page, once they say they are done: " +
        "where their client can ask, they confirm the chosen set once; where it cannot, their saved choices are taken " +
        "as theirs, so never change them. Only changes not written by an earlier apply are written, a file changed " +
        "since the plan is skipped while the rest are written, and the answer carries the person's notes.",
      inputSchema: {
        planId: z.string().optional().describe("The planId plan_slide_edits returned."),
        review: z.string().optional().describe("Instead of planId: the review folder plan_slide_edits made with `out`."),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    ({ planId, review }, { signal }) =>
      answer(async (): Promise<ApplyResult | ReviewApplyResult> => {
        if ((planId === undefined) === (review === undefined)) throw new UserError("Give either planId or review.");
        if (review !== undefined) return reviews.apply(review, signal);
        const plan = plans.take(planId!);
        const made = madeIn.get(planId!);
        madeIn.delete(planId!);
        if (!plan || !made) throw new UserError("No such plan, or it was already used or has expired. Plan the edits again.");
        // Refused before the person is asked anything when another workspace is open already.
        refuseUnlessOpen(made, await workspace.get().catch(() => undefined));

        // A form, specifically: a client offering only URL elicitation cannot show tick boxes.
        if (!server.server.getClientCapabilities()?.elicitation?.form) {
          throw new UserError(
            "This MCP client cannot ask its user to confirm a change, so nothing was written. Edit in a client " +
              "that supports elicitation, or with the Presenter Garage web app."
          );
        }
        let reply;
        try {
          // The SDK's default is a minute, which is not long enough to read a song's worth of lines.
          // The call's own signal too: a client that gives up on the tool call
          // must not have the file changed behind it by a late answer.
          reply = await server.server.elicitInput(confirmationRequest(plan, made.backupDir), {
            timeout: CONFIRM_TIMEOUT_MS,
            signal,
          });
        } catch (e) {
          throw new UserError(
            `No answer came back from the confirmation (${(e as Error).message}), so nothing was written. Plan the edits again.`
          );
        }
        if (reply.action !== "accept") return { answer: reply.action, files: [] };
        if (signal.aborted) throw new UserError("The call was cancelled before the answer came back, so nothing was written.");

        // Only a line the person left ticked counts; one their client did not send back does not.
        const ticked = new Set(
          Object.entries(reply.content ?? {})
            .filter(([, value]) => value === true)
            .map(([key]) => Number(key.replace(/^(line|change)/, "")))
        );
        // Asked again once this apply's turn comes -- another workspace can have been opened while the person
        // read the lines, or while this waited behind another apply -- and no switch lands while it writes.
        return {
          answer: "accept",
          ...(await workspace.whileOpen(made, () => applyPlan(made.root, plan, ticked, made.backupDir, signal))),
        };
      })
  );
  const sync = registerSyncTool(server, reviews, editable, workspace);
  return [plan, apply, sync, ...reviews.tools];
}
