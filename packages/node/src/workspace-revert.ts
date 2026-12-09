import { FixError, type LineFix } from "@presenter-garage/core/lib/fixes";
import { createI18n } from "@presenter-garage/core/i18n/core";
import { revertEdits, type RevertGap, type RevertSide, type RevertSlide } from "@presenter-garage/core/lib/revert";
import { readStructure, sameStructure, type StructureChange } from "@presenter-garage/core/lib/structure";
import { structureChanges, type StructureDifference } from "@presenter-garage/core/lib/structure-diff";
import { LibraryError, resolveInRoots } from "./library";
import { planFiles, type RequestedChange, type RequestedEdit } from "./planning";
import type { PlannedFile } from "./plans";
import { open } from "./presentations";
import { convertRoot, convertSnapshot } from "./workspace";
import { presentationBytesAt, presentationSnapshot, revisionIn, type Revision } from "./workspace-revisions";
import { rulesConfiguration } from "./rules";
import { rehearseWorkspaceEdit } from "./workspace-write";

/**
 * Putting a ProPresenter 22 presentation back as it read at one of its
 * revisions, as ordinary slide edits.
 *
 * A snapshot holds the document's whole history, so the presentation as it
 * stood at any revision can be read (`workspace-revisions.ts`). A revert is
 * worked out as the line edits and structural changes that make it read
 * that way again (`revertEdits()`), and planned through the same
 * `planFiles()` as any edit a model asks for: the person ticks each change,
 * and only `applyPlan()` writes it, through `stageWorkspaceEdits()` and its
 * four guards (AGENTS.md). It is written as a new change on top, so history
 * is never rewritten, and other computers receive it as an ordinary edit.
 * Loro's own `revertTo()` is not used: it makes whatever ops it needs,
 * containers included, which no guard here checks.
 *
 * All or nothing at planning: whatever the edits cannot put back -- a slide
 * deleted since, macros taken off -- refuses the revert with every such
 * difference said, rather than a plan that would quietly leave the
 * presentation reading as neither version. And once planned, the plan is
 * made in memory on the document itself, every change at once, and the
 * result must read as the revision: every line of every box and the whole
 * structure, as guard 4 compares them. The person can still untick any
 * change, as with any plan; what they leave ticked is written and checked
 * as promised.
 *
 * What is compared is what the history view compares: the words, and the
 * structure (groups, slide order, macros, arrangements). Anything else that
 * changed since -- a font, a box moved, a cue's media -- is neither
 * compared nor put back.
 */

const refusals = createI18n("en").t.tools.presentations.refusals;

/** A revert planned: the plan, and the revision it puts back. */
export interface PlannedRevert {
  file: PlannedFile;
  revision: Revision;
}

/** Where a slide is, in words. */
const slideWords = ({ slide, group }: RevertSlide) => `slide ${slide}${group ? ` (“${group}”)` : ""}`;

/** A slide of the revision, which may stand elsewhere now. */
const revisionSlide = (at: RevertSlide) => `${slideWords(at)} of that revision`;

/** What cannot be put back, in a sentence: the MCP server's English, as `planSync()`'s reasons are. */
export function gapSentence(gap: RevertGap): string {
  switch (gap.kind) {
    case "slideGone":
      return `${revisionSlide(gap.at)} was deleted since; putting it back would make a new slide`;
    case "groupGone":
      return `the group “${gap.name}” was deleted since; putting it back would make a new group`;
    case "groupsReordered":
      return "the groups come in another order now, and no edit moves a group";
    case "noUuid":
      return "a slide or a group has no uuid to match it by";
    case "unplaced":
      return `${revisionSlide(gap.at)} was in no group then and is in one now, or the other way round`;
    case "boxes":
      return `${revisionSlide(gap.at)} has other text boxes now than it had, or two that cannot be told apart`;
    case "macros":
      return (
        `${revisionSlide(gap.at)} was given a macro since, or its macros were reordered or switched on or off, ` +
        "or more than one taken off, which no edit undoes"
      );
    case "blankLine":
      return `${revisionSlide(gap.at)} had a blank line since taken out, and a line added back needs words`;
  }
}

/** The configured group of a uuid, by name, whatever its case; undefined for one ProPresenter's list does not hold. */
export type GroupNames = (uuid: string) => string | undefined;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A group's tie, as `structureChanges()` gives it (the name it records, else the uuid; empty for none), in words: never a bare uuid. */
function tieWords(tie: string, names: GroupNames): string {
  if (!tie) return "no configured group";
  const name = UUID.test(tie) ? names(tie) : tie;
  return name ? `the configured group “${name}”` : "a configured group ProPresenter no longer lists";
}

/** What a group's colour and tie are, and what to do about them: what ProPresenter's own rename changes, which no edit may leave. */
const LOOK_ADVICE =
  "ProPresenter changes a group's colour and its configured group when it renames it. Set those back by hand in ProPresenter, " +
  "and the rest can be reverted then";

/** A structural difference the plan's result would have from the revision (`structureChanges(revision, result)`), in words. */
export function differenceSentence(d: StructureDifference, names: GroupNames = () => undefined): string {
  const at = slideWords;
  switch (d.kind) {
    case "groupAdded":
      return `a group “${d.name}” the revision does not have`;
    case "groupRemoved":
      return `no group “${d.name}”, which the revision has`;
    case "groupRenamed":
      return `the group “${d.from}” named “${d.to}”`;
    case "groupRecoloured":
      return `the group “${d.name}” ${d.to === "none" ? "with no colour" : `coloured ${d.to}`} where the revision has ${d.from === "none" ? "no colour" : d.from}`;
    case "groupRelinked":
      return `the group “${d.name}” tied to ${tieWords(d.to, names)} where the revision has it tied to ${tieWords(d.from, names)}`;
    case "groupsReordered":
      return "the groups in another order";
    case "slideAdded":
      return `a ${at(d.at)} the revision does not have`;
    case "slideRemoved":
      return `no ${at(d.at)}, which the revision has`;
    case "slideMoved":
      return `${at(d.from)} of the revision at ${at(d.to)}`;
    case "macroAdded":
      return `the macro “${d.macro}” on ${at(d.at)}, which the revision does not have there`;
    case "macroRemoved":
      return `no macro “${d.macro}” on ${at(d.at)}, which the revision has there`;
    case "macroSwitched":
      return `the macro “${d.macro}” on ${at(d.at)} switched ${d.on ? "on" : "off"}`;
    case "macrosReordered":
      return `the macros on ${at(d.at)} in another order`;
    case "arrangementAdded":
      return `an arrangement “${d.name}” the revision does not have`;
    case "arrangementRemoved":
      return `no arrangement “${d.name}”, which the revision has`;
    case "arrangementRenamed":
      return `the arrangement “${d.from}” named “${d.to}”`;
    case "arrangementChanged":
      return `the arrangement “${d.name}” as ${d.to.join(", ")} where the revision has ${d.from.join(", ")}`;
  }
}

/**
 * The edits that put `file` back as it read at revision `id`, planned and
 * checked, or a `LibraryError` saying why not. `roots` are the library's,
 * as for any plan; `max` is the most changes the plan may hold; `thisPeer`,
 * this computer's ProPresenter peer, says who made the revision as
 * `revisionHistory()` says it.
 */
export async function planRevert(roots: readonly string[], file: string, id: string, max: number, thisPeer?: string): Promise<PlannedRevert> {
  const real = await resolveInRoots(roots, file);
  // One read for both versions, so "now" is the state the plan must be made from.
  const { snapshot, sha256 } = await presentationSnapshot(real);
  const revision = revisionIn(snapshot, id, real, thisPeer);
  const side = (bytes: Uint8Array): RevertSide => {
    const { raw, doc } = open(real, bytes);
    return { raw, doc };
  };
  const now = side(convertSnapshot("Presentation", snapshot, real));
  const then = side(presentationBytesAt(snapshot, revision, real));

  const { groups } = await rulesConfiguration(roots);
  const names: GroupNames = (uuid) => groups?.find((g) => g.uuid?.toLowerCase() === uuid.toLowerCase())?.name;

  const { lines, structure, gaps } = revertEdits(now, then);
  if (gaps.length > 0) {
    throw new LibraryError(
      `${real} cannot be put back as it read at revision ${id} with the edits that can be made: ${gaps.map(gapSentence).join("; ")}. Nothing was planned.`
    );
  }
  if (lines.length === 0 && structure.length === 0) {
    // No edit to make, and yet the structure may differ: an arrangement changed, say, which no edit changes back.
    // A group's colour or tie is not among it: a revert puts those back with the group's name.
    const left = differences(now, then, names);
    if (left.length > 0) {
      throw new LibraryError(
        `${real} cannot be put back as it read at revision ${id}: it differs only in what no edit can change, having ` +
          `${left.join("; ")}. Nothing was planned.`
      );
    }
    throw new LibraryError(`${real} already reads as it did at revision ${id}: nothing to change. Nothing was planned.`);
  }

  const edits: RequestedEdit[] = lines.map((line) => ({ path: real, ...line }));
  const changes: RequestedChange[] = structure.map((request) => ({ path: real, ...request }));
  const [planned] = await planFiles(roots, edits, changes, max);
  // Planned from another read than the one the edits were worked out on: the presentation changed in between.
  if (planned.sha256 !== sha256) {
    throw new LibraryError(`${real} changed while the revert was being planned. Plan it again. Nothing was planned.`);
  }

  // The whole plan made in memory on the document, as applying would make it, and read as the revision.
  const made = rehearsed(
    snapshot,
    planned.lines.map(({ fix }) => fix),
    planned.changes.map(({ change }) => change),
    real
  );
  const left = compared(made, then, names);
  if (left.said.length > 0) {
    throw new LibraryError(
      `${real}: the edits that can be made would not make it read as it did at revision ${id}. Made, they would leave ` +
        `it with ${left.said.join("; ")}.${advice(left)} Nothing was planned.`
    );
  }
  return { file: planned, revision };
}

/**
 * What would still differ from `then` once every change of a plan is made:
 * the plan made in memory on the document itself, as applying makes it
 * (`rehearseWorkspaceEdit()`), converted, and compared as a revert compares,
 * the whole structure besides as guard 4 reads it. Empty when it would read
 * as `then`.
 */
export function differencesAfter(
  snapshot: Uint8Array,
  fixes: readonly LineFix[],
  changes: readonly StructureChange[],
  then: RevertSide,
  file: string
): string[] {
  return differences(rehearsed(snapshot, fixes, changes, file), then);
}

/** The presentation once every change of a plan is made, in memory on the document itself, as applying makes it. */
function rehearsed(snapshot: Uint8Array, fixes: readonly LineFix[], changes: readonly StructureChange[], file: string): RevertSide {
  let root: unknown;
  try {
    root = rehearseWorkspaceEdit(snapshot, fixes, changes);
  } catch (e) {
    if (!(e instanceof FixError)) throw e;
    throw new LibraryError(`${file}: ${refusals[e.reason]}. Nothing was planned.`);
  }
  return open(file, convertRoot("Presentation", root, file));
}

/**
 * What still differs between a version of the presentation and the
 * revision, in words: what a revert worked out again would have to do or
 * cannot, and the whole structure as guard 4 reads it. Empty when it reads
 * as the revision.
 */
export function differences(side: RevertSide, then: RevertSide, names?: GroupNames): string[] {
  return compared(side, then, names).said;
}

/** What `differences()` says, and whether a group's colour or tie is among it. */
function compared({ raw, doc }: RevertSide, then: RevertSide, names?: GroupNames): { said: string[]; look: boolean } {
  const left = revertEdits({ raw, doc }, then);
  const [a, b] = [readStructure(raw), readStructure(then.raw)];
  const boxes = new Set(left.lines.map((l) => l.boxIndex)).size;
  const changed = structureChanges(b, a);
  const said = [
    ...(boxes > 0 ? [`other words than the revision's in ${boxes} text box${boxes === 1 ? "" : "es"}`] : []),
    ...changed.map((d) => differenceSentence(d, names)),
    ...left.gaps.map(gapSentence),
  ];
  // What neither names: a macro or a group recorded under another name, collection or tie, say.
  if (said.length === 0 && (left.structure.length > 0 || !sameStructure(a, b))) {
    said.push("a group or a macro recorded otherwise than the revision has it (a name, a collection or a tie)");
  }
  return { said, look: changed.some((d) => d.kind === "groupRecoloured" || d.kind === "groupRelinked") };
}

/** The advice a refusal ends with, when what differs is a group's colour or tie. */
const advice = ({ look }: { look: boolean }) => (look ? ` ${LOOK_ADVICE}.` : "");
