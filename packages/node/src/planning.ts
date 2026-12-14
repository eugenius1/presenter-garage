// Kept whole: a plan as made and as shown. Planning each file's edits and
// saying them as the plan reports them (`plannedChange`) are read together by
// both surfaces that plan; split, a new kind of change could be planned and not shown.

import path from "node:path";
import { createI18n } from "@presenter-garage/core/i18n/core";
import type { ChosenFile } from "@presenter-garage/core/lib/desktop";
import type { FileRefusal } from "@presenter-garage/core/lib/outcomes";
import { isPresentationFile } from "@presenter-garage/core/lib/folder";
import {
  applyFixes,
  changeSite,
  EditError,
  FixError,
  fixKey,
  planFixes,
  planLineEdits,
  type LineChange,
  type LineFix,
} from "@presenter-garage/core/lib/fixes";
import type { PresentationDoc } from "@presenter-garage/core/lib/presentation";
import { checkPresentationFidelity } from "@presenter-garage/core/lib/presentation";
import { examine } from "@presenter-garage/core/lib/examine";
import { AttributeRangeError } from "@presenter-garage/core/lib/ranges";
import { CONTEXT_SLIDES, contextSlides } from "@presenter-garage/core/lib/slide-context";
import { wordsFor, type ChangeSaid } from "@presenter-garage/core/lib/change-words";
import { StructureError, type StructureChange, type StructureConfiguration, type StructureRequest } from "@presenter-garage/core/lib/structure";
import { editSlides, isLine, kindOf, type Edit } from "@presenter-garage/core/lib/edit";
import type { PlannedChange } from "@presenter-garage/core/lib/planned-change";

export type { PlannedChange, PlannedGroup, PlannedPlace } from "@presenter-garage/core/lib/planned-change";
import { planStructure } from "@presenter-garage/core/lib/structure-plan";
import { macroSource, macroUuidOf, sameAsShown, shownAs } from "@presenter-garage/core/lib/macro-fixes";
import type { AppliedFile } from "./apply";
import { UserError, readFoundFile, resolveInRoots } from "./workspace";
import { LossyFile, UnsyncedDocument, DatabaseRefused } from "./paths";
import { MAX_PLAN_LINES, newPlan, type Plan, type PlannedFile, type PlanShown, type PlanStore } from "./plans";
import type { StylingNote } from "@presenter-garage/core/lib/change-view";
import { open, presentationName } from "./presentations";
import { rulesConfiguration } from "./rules";
import { planStyling } from "./styling";
import { documentAt, isInDatabase } from "./database";
import { readForPlanning, rehearseDatabaseEdit } from "./database-write";
import { sha256 } from "./write";

/**
 * Making a plan, which writes nothing: from a model's edits for the MCP
 * server, or from the lines a person ticked for the desktop app, each file
 * read now and every change worked out again from what it holds.
 */

/** One line of a plan, as the model and the person both see it. */
export interface PlannedLine {
  /** Position in the plan, which is how the confirmation names it. */
  n: number;
  slideIndex: number;
  label: string;
  group?: string;
  boxIndex: number;
  /** The line changed, or for an added line, the line it is added beside. */
  lineIndex: number;
  /** Set for an added line: which side of line `lineIndex` it goes. */
  insert?: "before" | "after";
  /** Null for an added line, which was not there before. */
  before: string | null;
  /** Null when the line is removed. */
  after: string | null;
  /** What the change does to the formatting ranges on the line, when it touches any; for an added line, the formatting it takes. */
  styling?: string[];
}

export interface PlanResult {
  planId: string;
  /** Each structural change with what it does in a line, and the rest where there is more, said in English as every answer is. */
  files: { path: string; name: string; lines: PlannedLine[]; changes: (PlannedChange & ChangeSaid)[] }[];
}

export interface RequestedEdit extends LineChange {
  path: string;
}

/** A structural change asked for in one presentation. */
export type RequestedChange = StructureRequest & { path: string };

/** A structural change as a plan reports it, by its kind. */
export const plannedChange = (n: number, change: StructureChange): PlannedChange => kindOf(change).view(n, change);

/** The app's own sentences for why a file was left alone, so the two surfaces never describe one file differently. */
const { t } = createI18n("en");
const refusals = t.tools.presentations.refusals;
const rangeRefusals = t.tools.presentations.rangeRefusals;

/**
 * A presentation inside the roots, as a real path, or a refusal: only a
 * presentation, since a playlist, media bin or theme in the same folders is
 * not something this path was built to write.
 */
async function resolvePresentation(roots: readonly string[], p: string): Promise<string> {
  const real = await resolveInRoots(roots, p);
  if (!isPresentationFile(path.basename(real))) throw new UserError(`Not a presentation (.pro) file: ${p}`);
  return real;
}

/** What a structural request names, in words, for a refusal. */
function requestSite(request: StructureRequest): string {
  switch (request.kind) {
    case "renameGroup":
    case "dropGroup":
      return `group ${request.groupIndex}`;
    case "swapMacro":
      return `slide ${request.slideIndex}, macro “${request.from}”`;
    case "addMacro":
    case "removeMacro":
      return `slide ${request.slideIndex}, macro “${request.macro}”`;
    case "addSlide":
      return `a new slide like slide ${request.like}`;
    default:
      return `slide ${request.slideIndex}`;
  }
}

export async function planSlideEdits(
  roots: readonly string[],
  store: PlanStore,
  edits: readonly RequestedEdit[],
  requested: readonly RequestedChange[] = [],
  shown: PlanShown = {},
  radius?: number
): Promise<PlanResult> {
  const plan = store.add(await planFiles(roots, edits, requested, MAX_PLAN_LINES, radius), shown);
  return { planId: plan.id, files: planView(plan) };
}

/**
 * Every file's changes worked out, each file read now, writing nothing:
 * `planSlideEdits` without the store, for a plan kept somewhere else -- a
 * review folder, which takes more changes than a form in a chat can show.
 * The slides around the changes are kept `radius` either side, or as many
 * as any surface shows by default.
 */
export async function planFiles(
  roots: readonly string[],
  edits: readonly RequestedEdit[],
  requested: readonly RequestedChange[] = [],
  max = MAX_PLAN_LINES,
  radius = CONTEXT_SLIDES
): Promise<PlannedFile[]> {
  if (edits.length === 0 && requested.length === 0) throw new UserError("No edits given.");
  if (edits.length + requested.length > max) {
    throw new UserError(`At most ${max} changes in one plan; split the work into smaller plans.`);
  }

  // By the file each edit resolves to, so two spellings of one path are one
  // file, and each file is read once however many of its lines change.
  const resolved = new Map<string, string>();
  const byFile = new Map<string, { lines: LineChange[]; structure: StructureRequest[] }>();
  const fileOf = async (p: string) => {
    let real = resolved.get(p);
    if (real === undefined) {
      real = await resolvePresentation(roots, p);
      resolved.set(p, real);
    }
    let entry = byFile.get(real);
    if (!entry) byFile.set(real, (entry = { lines: [], structure: [] }));
    return entry;
  };
  for (const { path: p, ...change } of edits) (await fileOf(p)).lines.push(change);
  for (const { path: p, ...request } of requested) (await fileOf(p)).structure.push(request as StructureRequest);

  // ProPresenter's own lists, which a group's colour and a macro's uuid come from.
  let config: StructureConfiguration = {};
  if (requested.length > 0) {
    const { groups, macros } = await rulesConfiguration(roots);
    config = { groups, macros };
  }

  let n = 0;
  const files: PlannedFile[] = [];
  for (const [real, wanted] of byFile) {
    const read = await readForPlan(real);
    const { doc, raw } = open(real, read.bytes);
    let fixes: LineFix[] = [];
    let changes: StructureChange[] = [];
    try {
      // A database's lines added before another take the break above's formatting, as ProPresenter 22 types them.
      if (wanted.lines.length > 0) fixes = planLineEdits(doc, wanted.lines, read.root !== undefined ? "database" : "folder");
      if (wanted.structure.length > 0) changes = planStructure(raw, wanted.structure, config);
    } catch (e) {
      if (e instanceof StructureError) {
        throw new UserError(`${real}, ${requestSite(e.request)}: ${t.tools.presentations.structureRefusals[e.reason]}. Nothing was planned.`);
      }
      if (!(e instanceof EditError)) throw e;
      const { boxIndex, insert } = e.change;
      // "box 0 line 1" as before for a changed line; an added one reads as a clause.
      const where = `${insert ? ", " : " "}${changeSite(e.change)}`;
      throw new UserError(`${real}, box ${boxIndex}${where}: ${t.tools.presentations.editRefusals[e.reason]}. Nothing was planned.`);
    }
    // What each line does to the styling on it, which the person is shown;
    // and what stops it, known now: refused before a person has read and
    // approved every line.
    const edits: Edit[] = [...fixes, ...changes];
    const { styling, refusal } = planStyling(read.root !== undefined ? { root: read.root } : { raw, doc }, edits);
    if (refusal instanceof AttributeRangeError) {
      const where = refusal.lineIndex === undefined ? `box ${refusal.boxIndex}` : `box ${refusal.boxIndex} line ${refusal.lineIndex}`;
      throw new UserError(`${real}, ${where}: ${refusals.attributeRanges}: ${rangeRefusals[refusal.reason]}. Nothing was planned.`);
    }
    if (refusal) throw new UserError(`${real}: ${refusals[refusal.reason]}. Nothing was planned.`);
    // Structural changes made in memory now, as applying will make them --
    // on the decoded file, or on the Loro document itself -- so one that would
    // not read back is refused before anybody is asked rather than after.
    if (changes.length > 0) {
      try {
        // All of them, and each on its own as the person may leave it: any change a group dropped does not wait on.
        const rehearse = (some: readonly StructureChange[]) =>
          read.snapshot ? rehearseDatabaseEdit(read.snapshot, [...fixes, ...some]) : applyFixes(read.bytes, [...fixes, ...some]);
        rehearse(changes);
        if (changes.length > 1) for (const change of changes) if (!(change.kind === "dropGroup" && change.leftBy.length > 0)) rehearse([change]);
      } catch (e) {
        if (!(e instanceof FixError)) throw e;
        throw new UserError(`${real}: ${refusals[e.reason]}. Nothing was planned.`);
      }
    }
    const sites = [...fixes, ...changes.flatMap(editSlides).map((slideIndex) => ({ slideIndex }))];
    files.push({ ...plannedFile(real, doc, read, edits, n, styling), context: contextSlides(doc, sites, radius) });
    n += edits.length;
  }

  return files;
}

/** A plan's every change as the model and the person both see it: each line as it is and as it would read. */
export function planView(plan: Plan): PlanResult["files"] {
  return plan.files.map((file) => ({
    path: file.path,
    name: file.name,
    changes: file.edits.flatMap(({ n, edit }) => {
      if (isLine(edit)) return [];
      const change = plannedChange(n, edit);
      return [{ ...change, ...wordsFor("en").describeChange(change) }];
    }),
    lines: file.edits.flatMap(({ edit: fix, n, styling }) =>
      isLine(fix)
        ? [
            {
              n,
              slideIndex: fix.slideIndex,
              label: fix.cueName,
              group: fix.groupName,
              boxIndex: fix.boxIndex,
              lineIndex: fix.lineIndex,
              ...(fix.insert && { insert: fix.insert }),
              before: fix.insert ? null : fix.before,
              after: fix.after,
              // Said to the model in English, as every answer is.
              ...(styling && { styling: styling.map((note) => wordsFor("en").stylingList([note])) }),
            },
          ]
        : []
    ),
  }));
}

interface ReadForPlan {
  bytes: Uint8Array;
  sha256: string;
  database?: PlannedFile["database"];
  /** The database document's own content, which its edit is planned against. */
  root?: unknown;
  /** The database document's snapshot as stored, which its edit is rehearsed on. */
  snapshot?: Uint8Array;
}

/**
 * A presentation as a plan is made from it: its bytes, and what applying
 * will check it against. For a document of a database that is its row,
 * and the document passes the checks applying would make, or is refused.
 */
async function readForPlan(real: string): Promise<ReadForPlan> {
  const found = await documentAt(real);
  if (found) {
    const { bytes, sha256: digest, root, snapshot, cloud } = await readForPlanning(found.database, found.document);
    const database = { root: found.database.root, documentId: found.document.id, ...(cloud ? { cloud: true as const } : {}) };
    return { bytes, sha256: digest, root, snapshot, database };
  }
  if (await isInDatabase(real)) throw new UserError(`Not a presentation in the workspace: ${real}`);
  const { bytes } = await readFoundFile(real);
  let fidelity;
  try {
    fidelity = checkPresentationFidelity(bytes);
  } catch (e) {
    // Bytes that will not decode at all are this file's problem, not the run's.
    throw new UserError(`${real}: ${(e as Error).message}`);
  }
  // Refused now rather than after a person has read and approved every line.
  if (!fidelity.exportSafe) {
    throw new LossyFile(`${real}: ${refusals.lossy}. Nothing was planned.`);
  }
  return { bytes, sha256: sha256(bytes) };
}

/**
 * A file the open folder holds, with the hash `planChosenFixes` will check
 * it against: of a file's bytes, or of a database document's stored
 * snapshot. Whoever shows a file to a person reads it here, so the hash it
 * hands back is the one the plan compares.
 */
export async function readWithHash(real: string): Promise<{ bytes: Uint8Array; sha256: string }> {
  // One read for both, so the hash is of the very snapshot the bytes were made from.
  const found = await readFoundFile(real);
  return { bytes: found.bytes, sha256: found.converted ? (found.sha256 ?? "") : sha256(found.bytes) };
}

/** A file's plan, its edits numbered on from `numberedFrom`; `styling` is one per line, in the order of the lines. */
function plannedFile(real: string, doc: PresentationDoc, read: ReadForPlan, edits: readonly Edit[], numberedFrom: number, styling?: StylingNote[][]): PlannedFile {
  let line = 0;
  return {
    path: real,
    name: doc.name || presentationName(real),
    sha256: read.sha256,
    database: read.database,
    edits: edits.map((edit, i) => {
      const said = isLine(edit) ? styling?.[line++] : undefined;
      return { n: numberedFrom + i + 1, edit, ...(said && said.length > 0 && { styling: said }) };
    }),
  };
}

/**
 * Plan the lines and macros a person ticked in the desktop app.
 *
 * The page sends what it showed, never what to write: which lines, and how
 * each read before and after; which macros, and each change adding one as
 * it was said. Each file is read again here, its fixes worked out again
 * from what is on disk now with the same checks the page ran, each macro
 * planned again from ProPresenter's lists as they are now, and a line or a
 * macro goes into the plan only if it comes out exactly as the person saw
 * it. The team's rules are not run again: they only proposed the macro,
 * and the person chose it. A file that changed since the page read it, or
 * a change that would now read otherwise, is left alone (guard 3: what is
 * written is what was seen).
 *
 * A file that cannot be planned is a refusal for that file, not for the run,
 * as the web app reports it. A database that cannot be written at all --
 * open in ProPresenter, a Cloud one, a format not checked -- refuses the run.
 */
export async function planChosenFixes(
  roots: readonly string[],
  chosen: readonly ChosenFile[]
): Promise<{ plan: Plan; refused: Omit<AppliedFile, "name">[] }> {
  const files: PlannedFile[] = [];
  const refused: Omit<AppliedFile, "name">[] = [];
  /** Each presentation once: two entries for one file would back it up, and write it, twice. */
  const seen = new Set<string>();
  /** ProPresenter's lists, read once, and only for a file with a macro to add. */
  let lists: Promise<StructureConfiguration> | undefined;
  const configured = () => (lists ??= rulesConfiguration(roots).then(({ groups, macros }) => ({ ...(groups && { groups }), ...(macros && { macros }) })));
  let n = 0;
  for (const file of chosen) {
    const asked = file.changes ?? [];
    const refuse = (reason: FileRefusal, more: Partial<AppliedFile> = {}) =>
      refused.push({ path: file.path, lines: file.lines.length, ...(asked.length > 0 && { structural: asked.length }), written: false, reason, ...more });

    let real: string;
    let read: ReadForPlan;
    try {
      real = await resolvePresentation(roots, file.path);
      read = await readForPlan(real);
    } catch (e) {
      // A database that cannot be written refuses the run; anything else is this file's.
      if (e instanceof DatabaseRefused || !(e instanceof UserError)) throw e;
      refuse(e instanceof LossyFile ? "lossy" : e instanceof UnsyncedDocument ? "unsynced" : "unreadable", { detail: e.message });
      continue;
    }
    // The page names a file by the path it was listed at, which is where it
    // was found then; a path that now leads elsewhere -- a link put in its
    // place -- names a file nobody was shown, whatever its bytes.
    // The page never sends one file twice either; a second entry, however spelled, describes nothing it showed.
    if (real !== file.path || seen.has(real)) {
      refuse("stale");
      continue;
    }
    seen.add(real);
    if (read.sha256 !== file.sha256) {
      refuse("stale");
      continue;
    }

    const { report, fixable } = examine(real, read.bytes);
    if (report.error) {
      refuse("unreadable");
      continue;
    }
    const kinds = new Set(file.kinds);
    const planned = new Map(planFixes(fixable, report.issues.filter((issue) => kinds.has(issue.kind))).map((fix) => [fixKey(fix), fix]));
    const fixes: LineFix[] = [];
    for (const line of file.lines) {
      const fix = planned.get(fixKey(line));
      // Taken out once used, so a line sent twice is not written twice.
      planned.delete(fixKey(line));
      if (!fix || fix.before !== line.before || fix.after !== line.after) break;
      fixes.push(fix);
    }
    if (fixes.length !== file.lines.length) {
      refuse("stale");
      continue;
    }
    // Every macro planned again, all together as they will be made, each from the lists as they are now; and each said as it was shown.
    let changes: StructureChange[] = [];
    if (asked.length > 0) {
      const { raw } = open(real, read.bytes);
      try {
        changes = planStructure(raw, asked.map(({ request }) => request), macroSource(await configured(), raw));
      } catch (e) {
        if (!(e instanceof StructureError)) throw e;
        refuse("stale");
        continue;
      }
      const asShown = (change: StructureChange, { shown, uuid }: (typeof asked)[number]) =>
        change.kind === "addMacro" && sameAsShown(shownAs(change), shown) && macroUuidOf(change) === uuid?.toLowerCase();
      if (changes.some((change, i) => !asShown(change, asked[i]))) {
        refuse("stale");
        continue;
      }
    }
    if (fixes.length + changes.length === 0) {
      refuse("unchanged");
      continue;
    }

    const edits: Edit[] = [...fixes, ...changes];
    // The same check the MCP server makes, so the two refuse a file alike.
    const { refusal } = planStyling(read.root !== undefined ? { root: read.root } : open(real, read.bytes), edits);
    if (refusal) {
      if (refusal instanceof AttributeRangeError) refuse("attributeRanges", { rangeReason: refusal.reason });
      else refuse(refusal.reason);
      continue;
    }
    files.push(plannedFile(real, fixable, read, edits, n));
    n += edits.length;
  }
  return { plan: newPlan(files), refused };
}
