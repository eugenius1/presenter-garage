import type { ConfiguredMacro } from "./configuration";
import type { RawDoc } from "./decode";
import { kindOf } from "./edit";
import type { PlannedChange } from "./planned-change";
import type { Finding } from "./rules";
import { planStructure } from "./structure-plan";
import { canonical, readStructure, StructureError, type MacroAdd, type StructureConfiguration, type StructureRefusal } from "./structure";

/**
 * The one fix the web and desktop apps offer for a team's rules: a macro a
 * `slide-macros` rule requires and a slide lacks, added to that slide. Never
 * a macro taken off or swapped, whatever else the rule says is wrong with
 * the slide: a macro too many may be there on purpose, and only a person
 * can tell. Each is an ordinary `addMacro` change, planned as the MCP server
 * plans one, so it is written through `applyFixes()` or `applyPlan()` under
 * the same four guards.
 */

/** A macro a slide lacks, and the change adding it, or why there is none. */
export interface MacroFix {
  slideIndex: number;
  groupName?: string;
  /** As the rule names it. */
  macro: string;
  /** What the rule found, said beside the fix. */
  finding: Finding;
  /** Planned on the file as read; absent where it cannot be. */
  change?: MacroAdd;
  refusal?: StructureRefusal;
}

/** What a page asks for, and the desktop app plans again on the file as read when it is saved. */
export interface MacroFixRequest {
  kind: "addMacro";
  slideIndex: number;
  macro: string;
}

export const macroFixRequest = ({ slideIndex, macro }: Pick<MacroFix, "slideIndex" | "macro">): MacroFixRequest => ({ kind: "addMacro", slideIndex, macro });

/** The macro a change adds, by uuid, which its words do not say: sent with them, and matched as they are. */
export const macroUuidOf = (change: MacroAdd) => change.macro.uuid?.toLowerCase() ?? null;

/** A change as a person is shown it, numbered or not: what a page sends back, and what planning again must give. */
export const shownAs = (change: MacroAdd): PlannedChange => kindOf(change).view(0, change);

/** Whether two changes as shown say the same, whatever number either was given. */
export const sameAsShown = (a: PlannedChange, b: PlannedChange) => canonical({ ...a, n: 0 }) === canonical({ ...b, n: 0 });

/**
 * The macros a macro is added from: ProPresenter's configured list where
 * there is one, which is the truth about every macro; where there is none
 * -- a browser, which cannot reach it, or a folder that is not a workspace
 * -- the macros the presentation's own slides already trigger, by the name
 * and uuid they record, a name recorded with two uuids left out, since
 * which macro it means cannot be told.
 */
export function macroSource(config: StructureConfiguration, raw: RawDoc): StructureConfiguration {
  if (config.macros?.length) return config;
  const byName = new Map<string, { uuids: Set<string>; macro: ConfiguredMacro }>();
  for (const slide of readStructure(raw).slides) {
    for (const m of slide.macros) {
      if (!m.uuid || !m.name) continue;
      let entry = byName.get(m.name);
      if (!entry) byName.set(m.name, (entry = { uuids: new Set(), macro: { name: m.name, uuid: m.uuid, collections: [], collectionRefs: [] } }));
      entry.uuids.add(m.uuid.toLowerCase());
      const refs = entry.macro.collectionRefs!;
      if (m.collection && !refs.some((c) => c.name === m.collection!.name && c.uuid?.toLowerCase() === m.collection!.uuid?.toLowerCase())) {
        refs.push(m.collection);
        entry.macro.collections.push(m.collection.name);
      }
    }
  }
  const macros = [...byName.values()].filter(({ uuids }) => uuids.size === 1).map(({ macro }) => macro);
  return { ...config, macros };
}

/**
 * Every macro the rules found a slide lacks, each planned alone on the file
 * as read: a fix for each that can be added, and why not for the rest. A
 * finding a person has said is fine offers none, and a macro is offered
 * once a slide, however many rules, or names for it, find it missing there:
 * the changes are written together, and two adding one macro would add it
 * twice.
 */
export function missingMacroFixes(raw: RawDoc, findings: readonly Finding[], config: StructureConfiguration): MacroFix[] {
  const source = macroSource(config, raw);
  // Names asked for and macros found kept apart: a name can look like anything, a uuid included.
  const first = (seen: Set<string>, slideIndex: number, macro: string) => {
    const key = JSON.stringify([slideIndex, macro]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  };
  const names = new Set<string>();
  const uuids = new Set<string>();
  return findings.flatMap((finding) => {
    if (finding.detail.kind !== "slideMacros" || finding.excepted !== undefined) return [];
    return finding.detail.missing.flatMap((macro): MacroFix[] => {
      if (!first(names, finding.slideIndex, macro)) return [];
      const fix = { slideIndex: finding.slideIndex, ...(finding.groupName !== undefined && { groupName: finding.groupName }), macro, finding };
      try {
        const [change] = planStructure(raw, [macroFixRequest(fix)], source) as MacroAdd[];
        return first(uuids, finding.slideIndex, change.macro.uuid?.toLowerCase() ?? "") ? [{ ...fix, change }] : [];
      } catch (e) {
        if (!(e instanceof StructureError)) throw e;
        return [{ ...fix, refusal: e.reason }];
      }
    });
  });
}
