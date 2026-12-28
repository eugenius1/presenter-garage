import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { LANGUAGES, type Lang } from "@presenter-garage/core/i18n/core";
import { paragraphs } from "@presenter-garage/core/lib/paragraphs";
import { MAX_CONTEXT_SLIDES } from "@presenter-garage/core/lib/change-view";
import {
  FORM_CONTEXT_SLIDES,
  MAX_PLAN_LINES,
  MAX_REVIEW_LINES,
  newPlan,
  PAGE_CONTEXT_SLIDES,
  planFiles,
  planView,
  type PlannedFile,
  type PlanShown,
  type RequestedChange,
} from "../edits";
import { absoluteFolder } from "../commands/out-folder";
import { planSync, readSyncInput, writeSync } from "../commands/sync";
import { thisComputerPeer } from "../database-peer";
import { planRevert } from "../database-revert";
import { createReview, type Review } from "../review";
import type { OpenedWorkspace } from "../session";
import { UserError, openRoots } from "../workspace";
import { openBackupDir } from "../backup-dir";
import { defineOperation, readWhole, whole, type OperationContext } from "./operation";
import { reviewSummary } from "./review-ops";
import { absolutePath, doubtAbout } from "./out-ops";
import { restylesOf } from "../style-source";
import { APPLY_STYLE, APPLY_STYLES_SAID } from "./styles";
import { bySlide, groupsNamed, inFiles, RENAME_GROUPS_NAMED, SLIDES } from "./plan-requests";
import { inRoot } from "./lean";
import { duplicatesMarked, MARK_DUPLICATES, withExceptions } from "./mark-duplicates";
import { askedCount, followsPlayed, pathsChanged, planPlaylists, playlistsView, type PlaylistAsks } from "../playlist-planning";
import { readPresentationPlaylists } from "../playlists";
import { nextNumber, type PlannedPlaylists } from "../plans";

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

/** A review just made, put in front of the person where the surface can, and said in counts. */
async function presented(ctx: OperationContext, review: Review) {
  const page = ctx.present ? await ctx.present(review) : undefined;
  return {
    ...reviewSummary(review),
    ...(page ?? { next: "The review is made: the person chooses on its page, which open_review shows them." }),
  };
}

/** Files planned, kept in a new review folder inside `folder`, and shown to the person. */
async function reviewed(ctx: OperationContext, open: EditableWorkspace, files: PlannedFile[], folder: string, shown?: PlanShown, playlists?: PlannedPlaylists) {
  const made = { root: open.root, name: open.name, backupDir: open.backupDir };
  const review = await createReview(absoluteFolder(folder, "the review"), [open.root], newPlan(files, shown, Date.now(), playlists), made, ctx.reviewsDir);
  return presented(ctx, review);
}

const CONTEXT_SLIDES = z
  .number()
  .int()
  .min(0)
  .max(MAX_CONTEXT_SLIDES)
  .optional()
  .describe(
    "How many slides either side of each change the person is shown, on the form and the review page (default 1)."
  );

const LANG = z
  .enum(LANGUAGES as [Lang, ...Lang[]])
  .optional()
  .describe(
    "The person's language, if one of these: the form speaks it (by default, this computer's). The review page " +
      "always speaks the browser's. Only how changes read."
  );

const REVIEW = z
  .string()
  .optional()
  .describe(
    "An absolute folder outside the workspace: the plan goes into a new review folder made inside, the answer's " +
      "`review`, for the person to choose on a page; nothing already there is touched."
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
const index = whole();

/** Each kind of change `plan_edits` takes, as one entry, listed under the file it is in. */
const ENTRY = {
  edits: z.object({
    boxIndex: index,
    lineIndex: index,
    text: z
      .string()
      .nullable()
      .describe("The line's whole new text, on one line; null removes the line. With `insert`, the added line's text."),
    insert: z.enum(["after", "before"]).optional().describe("Add `text` as a new line on this side of the line, instead of changing the line."),
  }),
  renameGroups: z.object({
    groupIndex: index.describe("The group's `groupIndex` in read_presentation's `groups`."),
    name: z.string().describe("The group's whole new name."),
  }),
  swapMacros: z.object({
    slideIndex: index.optional(),
    slides: SLIDES,
    from: z.string().describe("The macro on the slide to replace, by name or uuid."),
    to: z.string().describe("The configured macro to put in its place, by name or uuid."),
  }),
  addMacros: z.object({ slideIndex: index.optional(), slides: SLIDES, macro: z.string().describe("The configured macro to add, by name or uuid.") }),
  removeMacros: z.object({ slideIndex: index.optional(), slides: SLIDES, macro: z.string().describe("The macro on the slide to take off, by name or uuid.") }),
  moveSlides: z.object({
    slideIndex: index,
    toGroup: index.optional().describe("The group's `groupIndex`."),
    beforeSlide: index.optional().describe("The slide to put it before; `toGroup` may then be left out."),
  }),
  addSlides: z.object({
    like: index.describe("The slide it is made from: its look, macros and other text boxes."),
    lines: z.array(z.string()).min(1).describe("What the first of its text boxes holding words reads, one line each."),
    toGroup: index.optional().describe("The group's `groupIndex`."),
    beforeSlide: index.optional().describe("The slide to put it before; `toGroup` may then be left out."),
  }),
  duplicateSlides: z.object({
    slideIndex: index,
    toGroup: index.optional().describe("The group's `groupIndex`."),
    beforeSlide: index.optional().describe("The slide to put it before; `toGroup` may then be left out."),
  }),
  removeSlides: z.object({ slideIndex: index }),
  dropGroups: z.object({ groupIndex: index.describe("A group the plan's other changes leave empty, or one that is empty.") }),
  applyStyles: APPLY_STYLE,
  renamePresentations: z.object({
    name: z.string().describe("The new name, without .pro."),
  }),
  movePresentations: z.object({
    library: z.string().describe("The library to move it into, by the name list_libraries gives."),
  }),
};

/** A list of one kind of entry, as long as a plan may be. */
const listOf = <T extends z.ZodRawShape>(entry: z.ZodObject<T>) => z.array(entry).max(MAX_REVIEW_LINES).optional();

const FILES = z
  .array(
    z.object({
      path: file,
      edits: listOf(ENTRY.edits),
      renameGroups: listOf(ENTRY.renameGroups),
      swapMacros: listOf(ENTRY.swapMacros),
      addMacros: listOf(ENTRY.addMacros),
      removeMacros: listOf(ENTRY.removeMacros),
      moveSlides: listOf(ENTRY.moveSlides),
      addSlides: listOf(ENTRY.addSlides),
      duplicateSlides: listOf(ENTRY.duplicateSlides),
      removeSlides: listOf(ENTRY.removeSlides),
      dropGroups: listOf(ENTRY.dropGroups),
      applyStyles: listOf(ENTRY.applyStyles),
      renamePresentations: listOf(ENTRY.renamePresentations),
      movePresentations: listOf(ENTRY.movePresentations),
    })
  )
  .max(MAX_REVIEW_LINES)
  .optional()
  .describe("The changes, file by file: each presentation's `path`, and the changes to it.");

/**
 * The playlist changes, one list a kind, each field said once, in the
 * list's description, since every field a list repeats would be said again.
 */
const ENTRY_AT = { playlist: z.string(), at: whole(), name: z.string() };
const PLAYLISTS = z
  .object({
    create: listOf(z.object({ playlist: z.string() })),
    rename: listOf(z.object({ playlist: z.string(), name: z.string() })),
    add: listOf(
      z.object({
        playlist: z.string(),
        at: whole().optional(),
        song: z.string().optional(),
        arrangement: z.string().optional(),
        header: z.string().optional(),
        media: z.object(ENTRY_AT).optional(),
      })
    ),
    remove: listOf(z.object(ENTRY_AT)),
    move: listOf(z.object({ ...ENTRY_AT, to: z.string(), toAt: whole().optional() })),
    arrange: listOf(z.object({ ...ENTRY_AT, arrangement: z.string().nullable() })),
    point: listOf(z.object({ ...ENTRY_AT, song: z.string(), arrangement: z.string().optional() })),
  })
  .optional()
  .describe(
    "Playlist changes. `playlist`, `to`: a uuid or ` / ` path from read_playlists (`create`: the new one's path). An " +
      "entry: `at`, its place from 0, and `name`, its name there now. `add` one of `song` (a presentation's path), " +
      "`header` (a name) or `media` (a media bin entry); `at`, `toAt`: the entry to go before, else the end. " +
      "`arrangement` by name as the song writes it (in another case only where one alone matches); in `arrange`, null for the song's own."
  );

export const planEdits = defineOperation({
  name: "plan_edits",
  title: "Plan slide edits",
  description:
    "Plan changes to slides, writing nothing. `files` gives each presentation's `path` and its changes: line text " +
    "(`edits`); groups renamed (`renameGroups`) or, left empty, dropped (`dropGroups`); macros swapped, added or " +
    "taken off (`swapMacros`, `addMacros`, `removeMacros`); slides moved, copied, added or removed (`moveSlides`, " +
    "`duplicateSlides`, `addSlides`, `removeSlides`); slides restyled (`applyStyles`); the presentation renamed " +
    "(`renamePresentations`) or moved to another library (`movePresentations`). Every index names what read_presentation (or a `text` search) reads " +
    "now, before any change. " +
    "An edit gives a line's whole new text, or null to remove it; only what differs is touched, so other formatting " +
    "is kept. With `insert`, `text` is a new line before or after that one, formatted as ProPresenter would; several " +
    "on one side read in the order given. " +
    "A group is renamed to exactly the name given; a configured group's name (read_configuration) brings its colour. " +
    "`renameGroupsNamed`, beside `files`, renames every group named exactly `from` to the configured group `to`, in " +
    "the workspace or the `presentations` listed. " +
    "A macro is named by name or uuid, the slide's other actions left as they are; an added one goes after them, " +
    "stored as on another slide of the presentation (with none, it cannot be added). " +
    "A slide moved, copied or added goes into `toGroup` before `beforeSlide`, or at the group's end; with neither, a " +
    "copy goes right after its slide, and a new slide after `like`, whose look, macros and other boxes it keeps, the " +
    "first of its text boxes with words reading `lines`. A group is dropped only when the plan leaves it empty, and " +
    "from every arrangement too. " +
    APPLY_STYLES_SAID +
    "A rename, alone in its file, renames the file in its library, leaving the name inside as ProPresenter does, " +
    "never in a Cloud workspace; refused for a name taken (case aside), one macOS or Windows refuses, or a case " +
    "change alone. A move, alone in its file too, takes it under the same name into a library list_libraries gives " +
    "beside its own, never in a Cloud workspace; refused for a name taken there, or a library not there (none is made). " +
    "Entries playing the song follow it, shown under its tick box; one that cannot follow (reaching it another way, " +
    "or naming a path not checkable) refuses the change. " +
    "`playlists` makes or renames a playlist; adds, removes or moves an entry, sets its arrangement, or points a " +
    "missing song's entry at a song; never in a plan that renames or moves a presentation. " +
    "`markDuplicates` renames every other copy of each duplicate set (find_duplicates, run again) a `keep` file is in, " +
    "with `prefix` (e.g. `zz delete - `) or `suffix`, but a copy a playlist plays; the person picks the copies kept, never you. " +
    "Each entry is one change and one tick box, as is each slide of `slides` and each group `renameGroupsNamed` " +
    "finds. No change may need a slide another moves or removes; " +
    "if any cannot be made, nothing is planned and the error says which. " +
    "Returns a `planId` and, under the workspace's `root`, each file's `path` with its `lines` and structural " +
    "`changes`, each numbered `n` as the person's confirmation names it: a line by its `slideIndex` and how it reads " +
    "now (`before`), or an added one by `insert` and the `after` it adds; a change by its `kind`, its `slideIndex` " +
    "when it is on one slide, and a one-line `summary`. A line's `styling` says what the change does to its " +
    "formatting (All Caps, say). The person is shown every change as it is and as it would be. " +
    `${NEXT_FORM} At most ${MAX_PLAN_LINES} changes. ${ON_A_PAGE}`,
  input: {
    files: FILES,
    playlists: PLAYLISTS,
    renameGroupsNamed: RENAME_GROUPS_NAMED.describe(
      "Every group of one name renamed, across the workspace or the presentations listed, each its own change."
    ),
    markDuplicates: MARK_DUPLICATES.describe("Each copy of a song but the one kept, renamed with a mark."),
    review: REVIEW,
    contextSlides: CONTEXT_SLIDES,
    lang: LANG,
  },
  touches: "plans",
  editing: true,
  async run(args, ctx) {
    const { files, review, contextSlides, lang } = args;
    const open = await editable(ctx);
    const { shown, radius } = showing({ contextSlides, lang });
    const max = review !== undefined ? MAX_REVIEW_LINES : MAX_PLAN_LINES;
    const asks: PlaylistAsks | undefined = args.playlists;
    if (!files?.length && !args.renameGroupsNamed?.length && !args.markDuplicates && askedCount(asks) === 0) {
      throw new UserError("No edits given: list them under `files`, each presentation's `path` beside the changes to it.");
    }
    for (const entry of files ?? []) {
      if (!Object.keys(ENTRY).some((key) => (entry[key as keyof typeof ENTRY]?.length ?? 0) > 0)) {
        throw new UserError(`${entry.path} is listed in \`files\` with no change to it.`);
      }
    }
    // Every file's entries of each kind as one list, each with its file's path.
    const edits = inFiles(files, "edits");
    // The slides named by range first: refusing one costs nothing, and reading the workspace for groups by name does.
    const swaps = bySlide(inFiles(files, "swapMacros"), max);
    const adds = bySlide(inFiles(files, "addMacros"), max);
    const removals = bySlide(inFiles(files, "removeMacros"), max);
    const named = await groupsNamed([open.root], args.renameGroupsNamed);
    const structural: RequestedChange[] = [
      ...inFiles(files, "renameGroups").map((r) => ({ kind: "renameGroup" as const, ...r })),
      ...named.requests,
      ...swaps.map((r) => ({ kind: "swapMacro" as const, ...r })),
      ...adds.map((r) => ({ kind: "addMacro" as const, ...r })),
      ...removals.map((r) => ({ kind: "removeMacro" as const, ...r })),
      ...inFiles(files, "moveSlides").map((r) => ({ kind: "moveSlide" as const, ...r })),
      ...inFiles(files, "duplicateSlides").map((r) => ({ kind: "duplicateSlide" as const, ...r })),
      ...inFiles(files, "addSlides").map((r) => ({ kind: "addSlide" as const, ...r })),
      ...inFiles(files, "removeSlides").map((r) => ({ kind: "removeSlide" as const, ...r })),
      ...inFiles(files, "dropGroups").map((r) => ({ kind: "dropGroup" as const, ...r })),
      ...inFiles(files, "renamePresentations").map((r) => ({ kind: "renamePresentation" as const, ...r })),
      ...inFiles(files, "movePresentations").map((r) => ({ kind: "movePresentation" as const, ...r })),
    ];
    const marked = args.markDuplicates ? await duplicatesMarked(ctx, open.root, args.markDuplicates) : undefined;
    if (marked) structural.push(...marked.requests);
    // Each presentation's restyles, a change a slide, and the slides left alone, said beside the plan.
    const restyles = [];
    for (const request of inFiles(files, "applyStyles")) {
      const { requests, report } = await restylesOf([open.root], request);
      structural.push(...requests);
      restyles.push({ ...report, path: inRoot(open.root, report.path) });
    }
    // Each rename by name in the order asked, its names not said back.
    const renamedByName = named.reports.map(({ groups, presentations, unreadable }) => ({
      groups,
      presentations,
      ...(unreadable.length > 0 && { unreadable: unreadable.map((file) => inRoot(open.root, file)) }),
    }));
    const said = {
      ...(restyles.length > 0 && { restyles }),
      ...(renamedByName.length > 0 && { renamedByName }),
      ...(marked && { markedDuplicates: marked.report }),
    };
    // A song renamed or moved while a playlist is changed would leave an entry naming its old path (docs/adr/0006-playlist-edits.md).
    const pathChanges = structural.some((r) => r.kind === "renamePresentation" || r.kind === "movePresentation");
    if (askedCount(asks) > 0 && pathChanges) {
      throw new UserError("Playlists cannot be changed in a plan that renames or moves a presentation: plan them apart. Nothing was planned.");
    }
    // The workspace's playlists, whose entries playing a song renamed or moved follow it to its new path.
    // Which entries follow is told by their place and path alone: no arrangement named.
    const followRead = pathChanges ? await readPresentationPlaylists(open.root, undefined, { names: false }) : undefined;
    const followIn = followRead?.path;
    // The team's rules whose exceptions name a renamed or moved song, which the person is told of.
    const requested = await withExceptions(ctx, open.root, structural);
    const limit = review !== undefined ? MAX_REVIEW_LINES : MAX_PLAN_LINES;
    // Playlists alone plan no presentation: `planFiles()` refuses an empty plan.
    const planned = edits.length + requested.length > 0 ? await planFiles([open.root], edits, requested, limit, radius, followIn) : [];
    // Only the songs an entry plays: one no entry plays changes nothing in the playlists, which are then neither planned nor gated.
    const follows = followRead ? await followsPlayed(open.root, followRead, pathsChanged(planned)) : [];
    const playlists =
      askedCount(asks) > 0 || follows.length > 0 ? await planPlaylists([open.root], open.root, asks ?? {}, nextNumber(planned), follows) : undefined;
    const total = planned.reduce((sum, f) => sum + f.edits.length, 0) + (playlists?.changes.length ?? 0);
    if (total > limit) throw new UserError(`${total} changes is more than a plan may hold (${limit}). Nothing was planned.`);
    if (review !== undefined) {
      // The root the reports' paths are relative to, said beside them: a review's answer says none of its own.
      const beside = { ...(Object.keys(said).length > 0 && { root: open.root }), ...said };
      return { ...(await reviewed(ctx, open, planned, review, shown, playlists)), ...beside };
    }
    const made = ctx.session.keep(open, planned, shown, playlists);
    const playlistChanges = playlistsView(made);
    return {
      planId: made.id,
      root: open.root,
      ...(made.files.length > 0 && { files: planView(made, open.root, "asked") }),
      ...(playlistChanges && { playlists: { path: inRoot(open.root, made.playlists!.path), changes: playlistChanges } }),
      ...said,
    };
  },
});

export const planRevertOp = defineOperation({
  name: "plan_revert",
  title: "Plan putting a presentation back as a revision left it",
  description:
    "In a ProPresenter 22 workspace: plan putting a presentation back as it read at the end of one of its " +
    "revisions, as the edits plan_edits makes (lines, group names, groups dropped, macros swapped or added, slides " +
    "moved or removed), one tick box each, checked to make it read as the revision, every line and the whole " +
    "structure. Applied, it is a new change on top, so the history is kept. A revert these edits cannot make (a slide " +
    "or group deleted since, a macro taken off) is refused, every such difference said. Only the words and " +
    "the structure are compared and put back, not formatting. Answers as plan_edits does, each line with what it would read (`after`) or `removed`. " +
    "read_presentation with `revisions` lists a presentation's revisions, oldest first: each with its `id`, `from` " +
    "and `to` (by the clock of the computer that made it), `by` (thisComputer, otherComputer, propresenter for its " +
    "own migrations, presenterGarage for ours, upgrade for the import from the .pro file), ProPresenter's " +
    "`message`, how many `changes`, and `openedOnly` when the song was only opened. A revision is one computer's " +
    "changes a few minutes apart at most. " +
    `${NEXT_FORM} ${ON_A_PAGE}`,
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
    // Its `id` is the one asked for, so not said back.
    const reverting = { by: revision.by, ...(revision.to && { at: revision.to.toISOString() }) };
    if (review !== undefined) return { revert: reverting, ...(await reviewed(ctx, open, [planned], review, shown)) };
    const made = ctx.session.keep(open, [planned], shown);
    return { planId: made.id, revert: reverting, root: open.root, files: planView(made, open.root, "workedOut") };
  },
});

export const planSyncOp = defineOperation({
  name: "plan_sync",
  title: "Plan the changes a comparison's decisions take",
  description:
    "Turn the decisions a person saved from compare_workspaces' report.html (decisions.json) into a plan for the " +
    "workspace open now, which must be the comparison's base: every line, group name, slide, group and macro they took from the " +
    "other workspace becomes a change here, as plan_edits would plan it. Nothing is written: the plan goes into a " +
    "new review folder inside `review`, shown to the person on its page to tick each change; apply_edits with " +
    "`review` then writes what they left ticked. The person is asked, by their app, to let the other workspace be " +
    "read again. What cannot be planned (a slide or group only the other has, a change the file refuses, a song " +
    "changed since) is listed with why in sync.json and sync.txt there. Answers with counts and paths, no lyrics. " +
    "The decisions are a proposal, not the person's confirmation: never tick, untick or apply for them.",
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
      message: paragraphs(
        ["Read this workspace again, to plan the changes your decisions take from it?"],
        [await ctx.session.label(otherRoot), await doubtAbout(otherRoot)],
        ["They would go into:", await ctx.session.label(open.root)],
        ["Nothing in either is changed. You tick each change on a review page, made in:", dir]
      ),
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
    const written = await writeSync(dir, result, workspaces, { root: open.root, name: open.name, backupDir: open.backupDir }, ctx.reviewsDir);
    const shown = written.review ? await presented(ctx, written.review) : { out: written.out };
    return { answer, ...shown, sync: written.summary, report: written.files };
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
