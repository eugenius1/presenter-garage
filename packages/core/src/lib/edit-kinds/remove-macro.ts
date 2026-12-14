import { FixError } from "../fixes";
import { cueKey, locate, mentions, valueAt } from "../database-structure";
import { isObject } from "../database";
import { inGroup } from "../planned-change";
import { canonical, referencedElsewhere, sameUuid, StaleChange, StructureError, uuidOf, type MacroRef, type MacroRemoval, type SlideMacroAction } from "../structure";
import type { StructureKind } from "../edit";
import { cueIn, fits } from "./shared";

/** A macro as recorded, without where it sits or whether it is on: what a removal is planned on, and finds again. */
const refOf = ({ actionIndex: _actionIndex, enabled: _enabled, ...ref }: SlideMacroAction): MacroRef => ref;

/** The slide's macro that is the one planned: exactly one, recorded as it was. */
const plannedMacro = (macros: readonly SlideMacroAction[], change: MacroRemoval) => {
  const found = macros.filter((m) => canonical(refOf(m)) === canonical(change.macro));
  return found.length === 1 ? found[0] : undefined;
};

/** The action the removal takes out, in a decoded message: by its own uuid, and still triggering the macro planned. */
function actionIn(cue: any, change: MacroRemoval): number {
  const actions: any[] = cue?.actions ?? [];
  const at = actions.flatMap((action, i) => (uuidOf(action?.uuid) === change.actionUuid ? [i] : []));
  const id = at.length === 1 ? actions[at[0]]?.macro?.identification : undefined;
  if (!id || !recordedAs(uuidOf(id.parameter_uuid), id.parameter_name, change.macro)) throw new StaleChange("stale");
  return at[0];
}

/** Whether an action's macro identification records `macro`: its uuid, or none where the plan read none, and its name. */
function recordedAs(uuid: unknown, name: unknown, macro: MacroRef): boolean {
  const sameId = typeof uuid === "string" && uuid !== "" ? sameUuid(uuid, macro.uuid) : !macro.uuid;
  return sameId && (typeof name === "string" ? name : "") === macro.name;
}

/**
 * A macro taken off a slide: its action taken out of the cue, the slide's
 * other actions left as they are. Made after the changes naming a slide's
 * actions by their place (phase 1), and finding its own by uuid, so that a
 * macro added or swapped on the same slide in the same run still finds its
 * action where it was planned.
 */
export const removeMacro: StructureKind<MacroRemoval> = {
  phase: 1,

  resolve(request, { raw, cueOf, once, slideOf, groupName }) {
    const slide = slideOf(request);
    // By the name a slide's macros are listed under, as a swap finds one.
    const matching = slide.macros.filter((m) => (m.name || m.actionName) === request.macro || sameUuid(m.uuid, request.macro));
    if (matching.length === 0) throw new StructureError("noSuchMacro", request);
    if (matching.length > 1) throw new StructureError("ambiguousMacro", request);
    const macro = matching[0];
    // One change to one macro: swapped or taken off, never both.
    once(`macro:${request.slideIndex}:${macro.actionIndex}`, request);
    const cue = cueOf(slide.cueUuid);
    const action = cue?.actions?.[macro.actionIndex];
    // What says which macro it triggers, read again when it is taken off: an action with none cannot be told apart.
    if (!action?.macro?.identification) throw new StructureError("noIdentification", request);
    const actionUuid = uuidOf(action?.uuid);
    // Found again by its uuid when made: it must be the action's own.
    if (!actionUuid || (cue.actions as any[]).filter((a) => uuidOf(a?.uuid)?.toLowerCase() === actionUuid.toLowerCase()).length !== 1) {
      throw new StructureError("noUuid", request);
    }
    // Something else naming the action would be left naming nothing.
    if (referencedElsewhere(raw, actionUuid, [action])) throw new StructureError("referenced", request);
    return {
      kind: "removeMacro",
      slideIndex: request.slideIndex,
      cueUuid: slide.cueUuid,
      groupName: groupName(slide),
      actionIndex: macro.actionIndex,
      macroIndex: slide.macros.indexOf(macro),
      actionUuid,
      macro: refOf(macro),
    };
  },

  stale(structure, change) {
    const slide = structure.slides.find((s) => s.cueUuid === change.cueUuid);
    return fits(!!slide && plannedMacro(slide.macros, change) !== undefined);
  },

  expect(out, change) {
    const slide = out.slides.find((s) => s.cueUuid === change.cueUuid)!;
    const gone = plannedMacro(slide.macros, change)!;
    // Every action after it moves up one.
    slide.macros = slide.macros.filter((m) => m !== gone).map((m) => (m.actionIndex > gone.actionIndex ? { ...m, actionIndex: m.actionIndex - 1 } : m));
  },

  toMessage(raw, change) {
    const cue = cueIn(raw, change.cueUuid);
    const at = actionIn(cue, change);
    // Checked again on the message as it is now: something may have come to name it since the plan.
    if (referencedElsewhere(raw, change.actionUuid, [cue.actions[at]])) throw new StaleChange("stale");
    cue.actions.splice(at, 1);
  },

  toLoro(change, { root }) {
    const key = cueKey(root, change.cueUuid);
    const actions = key === undefined ? undefined : root.cues[key]?.actions;
    if (!Array.isArray(actions)) throw new FixError("documentShape");
    const found = actions.filter((a) => isObject(a) && typeof a.uuid === "string" && sameUuid(a.uuid, change.actionUuid));
    if (found.length !== 1) throw new FixError("stale");
    const toId = locate(found[0], ["macro", "identification"]);
    const recorded = toId && valueAt(found[0], toId);
    if (!isObject(recorded) || !recordedAs(recorded.parameter_uuid, recorded.parameter_name, change.macro)) {
      throw new FixError("stale");
    }
    // Named anywhere but by itself, even in what the conversion leaves out: taken out, it would leave that naming nothing.
    const without = { ...root, cues: { ...root.cues, [key!]: { ...root.cues[key!], actions: actions.filter((a) => a !== found[0]) } } };
    if (mentions(without, change.actionUuid)) throw new FixError("lossy");
    return { values: [], ops: [{ op: "deleteItem", path: ["cues", key!], key: "actions", uuid: change.actionUuid }] };
  },

  view: (n, change) => ({
    n,
    kind: "removeMacro",
    slideIndex: change.slideIndex,
    macroIndex: change.macroIndex,
    ...inGroup(change.groupName),
    // By the name the slide's macros are listed under, as the request found it: the recorded reference stays as read, for the checks.
    macro: change.macro.name || change.macro.actionName || "",
  }),

  slides: (change) => [change.slideIndex],

  // The action, by its own uuid: the slide's other actions keep theirs, and are compared as they were.
  footprint: (change, at) => [at.action(change.cueUuid, { uuid: change.actionUuid })],

  // The footprint lets the action change; the structure would read one left in place with its macro emptied as taken
  // off. Taken off means gone: no action of the slide keeps its uuid.
  check(_before, after, change) {
    const actions = cueIn(after, change.cueUuid)?.actions;
    return Array.isArray(actions) && !actions.some((action: any) => sameUuid(uuidOf(action?.uuid), change.actionUuid));
  },
};
