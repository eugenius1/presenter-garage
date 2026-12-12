import { randomUUID } from "node:crypto";
import { isLine, isStructural, type Edit } from "@presenter-garage/core/lib/edit";
import type { LineFix } from "@presenter-garage/core/lib/fixes";
import type { StructureChange } from "@presenter-garage/core/lib/structure";
import type { ContextSlide } from "@presenter-garage/core/lib/slide-context";
import type { StylingNote } from "@presenter-garage/core/lib/change-view";
import type { Lang } from "@presenter-garage/core/i18n/core";

/**
 * A plan of slide-text edits, between being made and being applied: what
 * each surface hands from `planning.ts` to `apply.ts`, and keeps in between.
 */

/** Enough changes for a whole song's worth of corrections; a stop for a model asking to rewrite a workspace at once. */
export const MAX_PLAN_LINES = 200;

/** A review page shows every change on a page of its own, and keeps the lyrics on disk: room for a cleanup across a workspace. */
export const MAX_REVIEW_LINES = 2000;

/** Slides shown either side of a change in the confirmation form, which has less room than the review page; a plan can set it. */
export const FORM_CONTEXT_SLIDES = 1;

/** Slides shown either side of a change on the review page; a plan can set it. */
export const PAGE_CONTEXT_SLIDES = 1;

/** A plan nobody applied within this long is forgotten: the files have probably moved on. */
const PLAN_TTL_MS = 60 * 60 * 1000;

const MAX_PLANS = 20;

export interface PlannedFile {
  path: string;
  name: string;
  /** Of the file, or for a document of a ProPresenter 22 workspace, of its row's snapshot. */
  sha256: string;
  /**
   * Set for a document of a ProPresenter 22 workspace, which is written into
   * its database rather than over a file. `cloud` for a ProPresenter Cloud
   * workspace's: the person is told so before they choose.
   */
  database?: { root: string; documentId: Uint8Array; cloud?: true };
  /**
   * Every edit, one tick box to each: lines of text, then structural
   * changes -- a group renamed, a macro swapped -- each with its number in
   * the whole plan, which is how the confirmation names it, and for a line,
   * what it does to the styling on it.
   */
  edits: PlannedEdit[];
  /**
   * The slides around the changes as the file read when planned, for a
   * surface that shows them to the person approving; display only, never
   * written. Unset where the person saw them before the plan was made.
   */
  context?: ContextSlide[];
}

/** One edit of a plan, numbered. */
export interface PlannedEdit {
  n: number;
  edit: Edit;
  /** What a line's change does to the styling on it, where it changes any; unset otherwise, and for a structural change. */
  styling?: StylingNote[];
}

/**
 * How a plan is shown to the person choosing: the language its confirmation
 * form speaks, and how many slides either side of a change are shown. How
 * each change reads, never which changes are offered or chosen.
 */
export interface PlanShown {
  lang?: Lang;
  contextSlides?: number;
}

export interface Plan {
  id: string;
  created: number;
  files: PlannedFile[];
  shown?: PlanShown;
}

/** Plans by id, for this server's lifetime only. */
export class PlanStore {
  private readonly plans = new Map<string, Plan>();

  add(files: PlannedFile[], shown?: PlanShown, now = Date.now()): Plan {
    for (const [id, plan] of this.plans) if (now - plan.created > PLAN_TTL_MS) this.plans.delete(id);
    // Oldest first, as a Map iterates.
    while (this.plans.size >= MAX_PLANS) this.plans.delete(this.plans.keys().next().value!);
    const plan = newPlan(files, shown, now);
    this.plans.set(plan.id, plan);
    return plan;
  }

  /** The plan, removed: one plan is applied, or turned down, once. */
  take(id: string, now = Date.now()): Plan | undefined {
    const plan = this.plans.get(id);
    this.plans.delete(id);
    return plan && now - plan.created <= PLAN_TTL_MS ? plan : undefined;
  }
}


export const newPlan = (files: PlannedFile[], shown?: PlanShown, now = Date.now()): Plan => ({
  id: randomUUID(),
  created: now,
  files,
  ...(shown && Object.keys(shown).length > 0 && { shown }),
});

/** Every change of a plan, for a surface where the person ticked them before it was made. */
export const everyLine = (plan: Plan) => new Set(plan.files.flatMap((file) => file.edits.map(({ n }) => n)));

/** The edits of a file the person left ticked, in plan order. */
export const tickedEdits = (file: PlannedFile, ticked: ReadonlySet<number>): Edit[] => file.edits.filter(({ n }) => ticked.has(n)).map(({ edit }) => edit);

/** The line edits of a file, each with its tick number, in plan order. */
export const linesOf = (file: PlannedFile): { n: number; fix: LineFix }[] => file.edits.flatMap(({ n, edit }) => (isLine(edit) ? [{ n, fix: edit }] : []));

/** The structural changes of a file, each with its tick number, in plan order. */
export const changesOf = (file: PlannedFile): { n: number; change: StructureChange }[] =>
  file.edits.flatMap(({ n, edit }) => (isStructural(edit) ? [{ n, change: edit }] : []));
