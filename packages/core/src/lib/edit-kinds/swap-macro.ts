import { FixError } from "../fixes";
import { cueKey, locate, valueAt, valueSetter, type LoroKey, type ValueEdit } from "../database-structure";
import { inGroup } from "../planned-change";
import { canonical, caseLike, sameUuid, StructureError, type MacroSwap } from "../structure";
import type { StructureKind } from "../edit";
import { collectionFor, configuredMacro, cueIn, fits, MACRO_FIELDS, setMacro } from "./shared";

/** One macro on a slide swapped for a configured one: the slide records the new macro's uuid and name. */
export const swapMacro: StructureKind<MacroSwap> = {
  phase: 0,

  resolve(request, { config, cueOf, once, slideOf, groupName }) {
    const slide = slideOf(request);
    // By the name a slide's macros are listed under, which falls back to the action's own as `readPresentation` does.
    const matching = slide.macros.filter((m) => (m.name || m.actionName) === request.from || sameUuid(m.uuid, request.from));
    if (matching.length === 0) throw new StructureError("noSuchMacro", request);
    if (matching.length > 1) throw new StructureError("ambiguousMacro", request);
    const old = matching[0];
    if (!cueOf(slide.cueUuid)?.actions?.[old.actionIndex]?.macro?.identification) throw new StructureError("noIdentification", request);
    once(`macro:${request.slideIndex}:${old.actionIndex}`, request);
    const target = configuredMacro(request, request.to, config.macros);
    if (sameUuid(target.uuid, old.uuid) && target.name === old.name) throw new StructureError("unchanged", request);
    const collection = old.collection && collectionFor(request, target, old.collection.uuid);
    const { actionIndex, enabled: _enabled, ...before } = old;
    return {
      kind: "swapMacro",
      slideIndex: request.slideIndex,
      cueUuid: slide.cueUuid,
      actionIndex,
      macroIndex: slide.macros.indexOf(old),
      groupName: groupName(slide),
      before,
      after: {
        uuid: caseLike(old.uuid, target.uuid!),
        name: target.name,
        ...(collection && { collection }),
        // ProPresenter names a macro's action after the macro; one renamed by hand keeps its own name.
        actionName: old.actionName === old.name ? target.name : old.actionName,
      },
    };
  },

  stale(structure, change) {
    const slide = structure.slides[change.slideIndex];
    const macro = slide?.cueUuid === change.cueUuid ? slide.macros.find((m) => m.actionIndex === change.actionIndex) : undefined;
    if (!macro) return "stale";
    const { actionIndex: _actionIndex, enabled: _enabled, ...ref } = macro;
    return fits(canonical(ref) === canonical(change.before));
  },

  expect(out, change) {
    const macros = out.slides[change.slideIndex].macros;
    const at = macros.findIndex((m) => m.actionIndex === change.actionIndex);
    macros[at] = { actionIndex: change.actionIndex, ...structuredClone(change.after), enabled: macros[at].enabled };
  },

  toMessage(raw, change) {
    const action = cueIn(raw, change.cueUuid).actions[change.actionIndex];
    setMacro(action, change.after);
    action.name = change.after.actionName;
  },

  toLoro(change, { root }) {
    const values: ValueEdit[] = [];
    const set = valueSetter(root, values);
    const key = cueKey(root, change.cueUuid);
    const actionPath: LoroKey[] = ["cues", key ?? "", "actions", change.actionIndex];
    const action = valueAt(root, actionPath);
    const toId = key !== undefined && locate(action, ["macro", "identification"]);
    if (!toId) throw new FixError("documentShape");
    const id = [...actionPath, ...toId];
    set(id, "parameter_uuid", change.before.uuid, change.after.uuid ?? null);
    set(id, "parameter_name", change.before.name, change.after.name);
    if (change.after.collection) {
      const parent = [...id, "parent_collection"];
      set(parent, "parameter_uuid", change.before.collection?.uuid, change.after.collection.uuid ?? null);
      set(parent, "parameter_name", change.before.collection?.name, change.after.collection.name);
    }
    set(actionPath, "name", change.before.actionName, change.after.actionName);
    return { values, ops: [] };
  },

  view(n, { slideIndex, groupName, before, after }) {
    return {
      n,
      kind: "swapMacro",
      slideIndex,
      ...inGroup(groupName),
      before: before.name,
      after: after.name,
      ...(after.collection && { collection: { before: before.collection?.name, after: after.collection.name } }),
    };
  },

  slides: (change) => [change.slideIndex],

  // Its name and what its macro records; switched on or off is not a swap's, so `isEnabled` stays compared.
  footprint: (change, at) =>
    MACRO_FIELDS.filter(([field]) => field !== "isEnabled").map((path) => [...at.cue(change.cueUuid), "actions", change.actionIndex, ...path]),
};
