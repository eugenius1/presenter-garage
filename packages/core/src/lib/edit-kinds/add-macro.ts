import { FixError } from "../fixes";
import { cueKey, locate, valueAt, type LoroKey } from "../database-structure";
import { copySets, checkUuids } from "../database-copy";
import { isObject } from "../database";
import { inGroup } from "../planned-change";
import { caseLike, ownUuids, renamedBy, sameUuid, sameUuids, StaleChange, StructureError, uuidOf, type MacroAdd } from "../structure";
import type { StructureKind } from "../edit";
import { collectionFor, configuredMacro, copyHolds, copyMessage, cueIn, fits, MACRO_FIELDS, renameUuids, renaming, setMacro, shapeOf } from "./shared";

/**
 * The fields the copy sets itself rather than take from its template: its name, switch and macro, and the macro's
 * collection only where the change records one (`setMacro()`, `toLoro()`); one recording none keeps the template's.
 */
const setByCopy = (collection: boolean) => (collection ? MACRO_FIELDS : MACRO_FIELDS.filter((path) => !path.includes("parent_collection")));

/**
 * What of the template the copy takes: every field but those it sets itself, so a macro swapped on the template in
 * the same run, which changes only those, leaves the copy as planned, and anything else changed since is refused.
 */
const shapeTaken = (action: unknown, collection: boolean) => shapeOf("rv.data.Action", action, setByCopy(collection));

/** Whether the template is still what it was planned on, everywhere the copy takes from it: a copy of anything else is not the one chosen. */
const asPlanned = (template: unknown, change: MacroAdd) => !!template && shapeTaken(template, !!change.macro.collection) === change.template.shape;

/** A macro put on a slide: a new action after its last, a copy of a macro action the presentation already has. */
export const addMacro: StructureKind<MacroAdd> = {
  phase: 0,

  resolve(request, { structure, config, cueOf, once, slideOf, groupName }) {
    const slide = slideOf(request);
    const target = configuredMacro(request, request.macro, config.macros);
    once(`add:${request.slideIndex}:${target.uuid!.toLowerCase()}`, request);
    if (slide.macros.some((m) => sameUuid(m.uuid, target.uuid))) throw new StructureError("unchanged", request);
    // The shape to copy: an action triggering this macro already, or else the first macro action there is.
    const candidates = structure.slides.flatMap((s, slideIndex) =>
      s.macros.filter((m) => cueOf(s.cueUuid ?? "")?.actions?.[m.actionIndex]?.macro?.identification).map((m) => ({ slideIndex, cueUuid: s.cueUuid!, m }))
    );
    const template = candidates.find(({ m }) => sameUuid(m.uuid, target.uuid)) ?? candidates[0];
    if (!template) throw new StructureError("noTemplate", request);
    const templateAction = cueOf(template.cueUuid).actions[template.m.actionIndex];
    const own = uuidOf(templateAction.uuid);
    if (!own) throw new StructureError("noUuid", request);
    const collection = template.m.collection && collectionFor(request, target, template.m.collection.uuid);
    return {
      kind: "addMacro",
      slideIndex: request.slideIndex,
      cueUuid: slide.cueUuid,
      groupName: groupName(slide),
      actionIndex: cueOf(slide.cueUuid)?.actions?.length ?? 0,
      uuids: renaming(own, ownUuids(templateAction)),
      macro: {
        uuid: caseLike(template.m.uuid, target.uuid!),
        name: target.name,
        ...(collection && { collection }),
        actionName: target.name,
      },
      template: { slideIndex: template.slideIndex, cueUuid: template.cueUuid, actionIndex: template.m.actionIndex, shape: shapeTaken(templateAction, !!collection) },
    };
  },

  stale(structure, change) {
    const slide = structure.slides[change.slideIndex];
    return fits(slide?.cueUuid === change.cueUuid && !slide.macros.some((m) => sameUuid(m.uuid, change.macro.uuid) || m.actionIndex >= change.actionIndex));
  },

  expect(out, change) {
    out.slides[change.slideIndex].macros.push({ actionIndex: change.actionIndex, ...structuredClone(change.macro), enabled: true });
  },

  toMessage(raw, change) {
    const cue = cueIn(raw, change.cueUuid);
    const template = cueIn(raw, change.template.cueUuid)?.actions?.[change.template.actionIndex];
    if ((cue.actions?.length ?? 0) !== change.actionIndex || !template?.macro?.identification) throw new StaleChange("stale");
    if (!sameUuids(ownUuids(template), change.uuids) || !asPlanned(template, change)) throw new StaleChange("stale");
    const action = copyMessage("rv.data.Action", template);
    renameUuids(action, renamedBy(change.uuids));
    action.name = change.macro.actionName;
    action.isEnabled = true;
    setMacro(action, change.macro);
    (cue.actions ??= []).push(action);
  },

  toLoro(change, { root, message }) {
    const key = cueKey(root, change.cueUuid);
    if (key === undefined) throw new FixError("documentShape");
    // After the slide's last action, as the plan read them, and any added before it: the ops are made in order.
    const actions = root.cues[key]?.actions;
    if (!Array.isArray(actions)) throw new FixError("documentShape");
    if (actions.length !== change.actionIndex - (change.addedBefore ?? 0)) throw new FixError("stale");
    const templateKey = cueKey(root, change.template.cueUuid);
    const from: LoroKey[] = ["cues", templateKey ?? "", "actions", change.template.actionIndex];
    const template = valueAt(root, from);
    const toId = templateKey !== undefined && isObject(template) && locate(template, ["macro", "identification"]);
    if (!toId) throw new FixError("documentShape");
    const read = cueIn(message, change.template.cueUuid)?.actions?.[change.template.actionIndex];
    if (!asPlanned(read, change)) throw new FixError("stale");
    checkUuids(read, change.uuids, template);

    // As `toMessage()` makes one: the action enabled, named after its macro, and triggering it.
    const { macro } = change;
    const ops = [
      {
        op: "copyMap" as const,
        from,
        to: ["cues", key, "actions"],
        key: change.actionIndex,
        renames: change.uuids,
        sets: [
          // `isEnabled` as the action spells it: the snapshots use `is_enabled` too.
          ...copySets(template, [], { name: macro.actionName, [template.is_enabled !== undefined ? "is_enabled" : "isEnabled"]: true }),
          ...copySets(template, toId, { parameter_uuid: macro.uuid ?? null, parameter_name: macro.name }),
          ...(macro.collection
            ? copySets(template, [...toId, "parent_collection"], { parameter_uuid: macro.collection.uuid ?? null, parameter_name: macro.collection.name })
            : []),
        ],
      },
    ];
    return { values: [], ops };
  },

  view(n, change) {
    return {
      n,
      kind: "addMacro",
      slideIndex: change.slideIndex,
      ...inGroup(change.groupName),
      macro: change.macro.name,
      ...(change.macro.collection && { collection: change.macro.collection.name }),
      like: change.template.slideIndex,
    };
  },

  slides: (change) => [change.slideIndex],

  // By its own uuid: a macro taken off the slide after it is added moves it.
  footprint: (change, at) => [at.action(change.cueUuid, { uuid: change.uuids[0][1] })],

  // The new action is its template, renamed, everywhere the structure does not read: its delay, its label, anything else it carries.
  check(before, after, change) {
    const template = cueIn(before, change.template.cueUuid)?.actions?.[change.template.actionIndex];
    const added = cueIn(after, change.cueUuid)?.actions?.find((action: any) => uuidOf(action?.uuid) === change.uuids[0][1]);
    return copyHolds("rv.data.Action", template, added, change.uuids, setByCopy(!!change.macro.collection));
  },
};
