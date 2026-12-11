import type { McpServer, RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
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
  type RequestedChange,
} from "@presenter-garage/node/edits";
import { isLine } from "@presenter-garage/core/lib/edit";
import { MAX_CONTEXT_SLIDES, showChanges } from "@presenter-garage/core/lib/change-view";
import { changesAsText, marksExplained, type Mark } from "@presenter-garage/core/lib/change-text";
import { wordsFor } from "@presenter-garage/core/lib/change-words";
import { LANGUAGES, type Lang } from "@presenter-garage/core/i18n/core";
import { UserError } from "@presenter-garage/node/workspace";
import { thisComputerPeer } from "@presenter-garage/node/database-peer";
import { planRevert } from "@presenter-garage/node/database-revert";
import { answer, CONFIRM_TIMEOUT_MS } from "./answer";
import { refuseUnlessOpen, type WorkspaceHolder, type OpenWorkspace } from "./workspace-holder";
import { registerReviewTools, type ReviewApplyResult, type ReviewOptions } from "./review-tools";
import { registerSyncTool } from "./sync-tools";
import { beforeWriting, osLanguage, sayRefusals, shownChanges } from "./wording";
import { PAGE_CONTEXT_SLIDES } from "./review-view";

export { MAX_PLAN_LINES, planSlideEdits, PlanStore, type Plan } from "@presenter-garage/node/edits";

/**
 * The MCP server's half of editing slide text: its two tools, the
 * confirmation it asks the person through elicitation, and the outcome in a
 * model's words. Planning
 * and applying are `packages/node/src/edits.ts`, shared with the desktop
 * app, so there is one write path. See AGENTS.md for the four guards and
 * where each is kept on this surface.
 */

/** Slides shown either side of a change in the confirmation form, which has less room than the review page; a plan can set it. */
export const FORM_CONTEXT_SLIDES = 1;

/**
 * A confirmation form: one tick box per change, all ticked, each saying
 * what it changes and showing the slides around it, in the person's
 * language. How many slides, and the language, change only how each change
 * reads: every change of the plan is offered, as it is and as it would be.
 */
export function confirmationRequest(plan: Plan, backupDir: string) {
  const lang = plan.shown?.lang ?? osLanguage();
  const words = wordsFor(lang);
  const c = words.t.change;
  const radius = plan.shown?.contextSlides ?? FORM_CONTEXT_SLIDES;
  const used = new Set<Mark>();
  let shownAny = false;
  const properties: Record<string, { type: "boolean"; title: string; description: string; default: boolean }> = {};
  for (const file of plan.files) {
    const changes = shownChanges(file);
    const shown = showChanges(changes, file.context ?? [], radius);
    shownAny ||= shown.runs.length > 0;
    const text = changesAsText(words, { name: file.name, changes: changes.map(({ change }) => change), shown }, used);
    // Lines first, then structural changes, as the person has always been asked them.
    for (const { n, edit } of [...file.edits.filter(({ edit }) => isLine(edit)), ...file.edits.filter(({ edit }) => !isLine(edit))]) {
      const { title, description } = text.get(n)!;
      properties[`${isLine(edit) ? "line" : "change"}${n}`] = { type: "boolean", title, description, default: true };
    }
  }
  const lines = plan.files.reduce((sum, f) => sum + linesOf(f).length, 0);
  const changes = plan.files.reduce((sum, f) => sum + changesOf(f).length, 0);
  const what = words.list([lines && words.plural(c.lines, lines, { n: lines }), changes && words.plural(c.otherChanges, changes, { n: changes })].filter((part): part is string => Boolean(part)));
  const { cloud, closed } = beforeWriting(plan.files, lang);
  const around = radius === 0 ? c.aroundNone : words.plural(c.around, radius, { n: radius });
  return {
    message: [
      cloud + words.f(c.ask, { what, presentations: words.plural(c.presentations, plan.files.length, { n: plan.files.length }) }),
      c.untick,
      words.f(c.backedUp, { dir: backupDir }),
      closed,
      // Only where some change has slides under it to read it by.
      shownAny && around,
      marksExplained(words, used),
    ]
      .filter(Boolean)
      .join(" "),
    requestedSchema: { type: "object" as const, properties },
  };
}

export interface ApplyResult {
  /** What the person answered. Nothing is written unless they accepted. */
  answer: "accept" | "decline" | "cancel";
  backupFolder?: string;
  files: Omit<AppliedFile, "rangeReason">[];
}

/**
 * Apply what the person left ticked in the one workspace open, each
 * refusal with only the system's own words: kept so in a review, whose page
 * says the app's sentence for it in the person's language.
 */
export async function applyUnsaid(
  root: string,
  plan: Plan,
  ticked: ReadonlySet<number>,
  backupDir: string,
  signal?: AbortSignal
): Promise<Omit<ApplyResult, "answer">> {
  const run = await applyShared([root], plan, ticked, backupDir, signal);
  return { backupFolder: run.backupFolder, files: run.files };
}

/** Apply what the person left ticked in the one workspace open, each refusal said in the app's own English sentence. */
export async function applyPlan(
  root: string,
  plan: Plan,
  ticked: ReadonlySet<number>,
  backupDir: string,
  signal?: AbortSignal
): Promise<Omit<ApplyResult, "answer">> {
  return sayRefusals(await applyUnsaid(root, plan, ticked, backupDir, signal));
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
  const reviews = registerReviewTools(server, workspace, applyUnsaid, options);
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
        contextSlides: z
          .number()
          .int()
          .min(0)
          .max(MAX_CONTEXT_SLIDES)
          .optional()
          .describe(
            "How many slides either side of each change the person is shown, to read it by, in the confirmation form and on " +
              "the review page alike. By default 1 in each."
          ),
        lang: z
          .enum(LANGUAGES as [Lang, ...Lang[]])
          .optional()
          .describe(
            "The language the person writes to you in, if it is one of these: the confirmation form speaks it. Without it, " +
              "the form speaks this computer's language. The review page follows the browser's. Only how changes read."
          ),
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
      { edits = [], renameGroups = [], swapMacros = [], addMacros = [], moveSlides = [], duplicateSlides = [], addSlides = [], removeSlides = [], dropGroups = [], revert, out, contextSlides, lang },
      { signal }
    ) =>
      answer(async () => {
        const open = await editable();
        // How the person is shown the plan, kept with it; the slides kept are as many as either surface shows.
        const shown = { ...(lang && { lang }), ...(contextSlides !== undefined && { contextSlides }) };
        const radius = contextSlides ?? Math.max(FORM_CONTEXT_SLIDES, PAGE_CONTEXT_SLIDES);
        const remember = (planId: string) => {
          madeIn.set(planId, open);
          while (madeIn.size > MAX_REMEMBERED_PLANS) madeIn.delete(madeIn.keys().next().value!);
        };
        if (revert !== undefined) {
          const given = [edits, renameGroups, swapMacros, addMacros, moveSlides, duplicateSlides, addSlides, removeSlides, dropGroups];
          if (given.some((list) => list.length > 0)) throw new UserError("Give `revert` alone: a revert is planned whole, from the revision, with no other edit beside it.");
          const max = out !== undefined ? MAX_REVIEW_LINES : MAX_PLAN_LINES;
          const { file, revision } = await planRevert([open.root], revert.path, revert.revision, max, await thisComputerPeer(), radius);
          const reverting = { id: revision.id, by: revision.by, ...(revision.to && { at: revision.to.toISOString() }) };
          if (out !== undefined) return { revert: reverting, ...(await reviews.planned(open, [file], out, signal, shown)) };
          const made = plans.add([file], shown);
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
        if (out !== undefined) return reviews.plan(open, edits, structural, out, signal, shown, radius);
        const planned = await planSlideEdits([open.root], plans, edits, structural, shown, radius);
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
