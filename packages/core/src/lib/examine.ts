import { checkPresentation, openPresentation, unreadableReport, type PresentationDoc, type PresentationReport, type ReadProblem } from "./presentation";
import { contextSlides, type ContextSlide } from "./slide-context";
import type { Finding } from "./rules";
import { missingMacroFixes, type MacroFix } from "./macro-fixes";
import type { StructureConfiguration } from "./structure";

/**
 * Reading a file for the presentations tool: its report, and the little of it
 * a fix would need. Only reads; writing is `applyFixes()` in `./fixes`.
 */

export interface Examined {
  report: PresentationReport;
  /**
   * Just the text boxes carrying findings.
   *
   * Enough to plan any fix, and a fraction of the memory: a real workspace of
   * 880 presentations holds ten megabytes of RTF, of which the boxes with
   * something wrong in them are two. Keeping those means the reader can switch
   * a check on or off, or press a filter, and see the fixes change instantly
   * rather than waiting for the folder to be read again.
   */
  fixable: PresentationDoc;
  /**
   * The slides around every finding, for showing each fix among its
   * neighbours. Kept here for the same reason as `findings`: `fixable` has
   * only the boxes with a problem, and the neighbours are mostly others.
   */
  context: ContextSlide[];
  /**
   * What a team's rules found, when `examine` was given them. Worked out here
   * rather than later because `fixable` keeps only the boxes with a text
   * problem, and the rules look at every slide, group and macro.
   */
  findings?: Finding[];
  /**
   * Each macro the rules found a slide lacks, with the change adding it
   * where one can be planned: worked out here, where the decoded message is
   * to hand, for the same reason as `findings`.
   */
  macroFixes?: MacroFix[];
}

/** A file that will not open: reported, with nothing to fix. */
export function unreadable(filename: string, problem: ReadProblem, detail?: string): Examined {
  return {
    report: unreadableReport(filename, problem, detail),
    fixable: { name: filename, slideCount: 0, slides: [], textBoxes: [] },
    context: [],
  };
}

/**
 * Read a file, report on it, and keep what a fix would need. `macros` is
 * ProPresenter's configured list a missing macro is added from, where it
 * could be read (`macroSource()` says what is used where it could not).
 */
export function examine(
  filename: string,
  bytes: Uint8Array,
  rules?: (doc: PresentationDoc) => Finding[],
  macros: StructureConfiguration = {}
): Examined {
  const opened = openPresentation(bytes);
  if (opened.problem) return unreadable(filename, opened.problem, opened.detail);

  const { doc, raw } = opened;
  let report: PresentationReport;
  let findings: Finding[] | undefined;
  let macroFixes: MacroFix[] = [];
  try {
    report = checkPresentation(filename, doc);
    findings = rules?.(doc);
  } catch (e) {
    // A check tripping over one file's text marks that file, not the scan.
    return unreadable(filename, "unreadable", (e as Error).message);
  }
  try {
    if (findings) macroFixes = missingMacroFixes(raw, findings, macros);
  } catch {
    // Nor does planning a macro trip the file's text fixes: what the rules found is still listed, with no fix offered.
  }
  const wanted = new Set(report.issues.map((issue) => issue.boxIndex));
  return {
    report,
    fixable: { ...doc, textBoxes: doc.textBoxes.filter((box) => wanted.has(box.boxIndex)) },
    context: contextSlides(doc, [...report.issues, ...macroFixes.map(({ slideIndex }) => ({ slideIndex }))]),
    ...(findings ? { findings } : {}),
    ...(macroFixes.length > 0 ? { macroFixes } : {}),
  };
}
