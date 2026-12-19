import { rgbaOf } from "../configuration";
import { messageType } from "../decode";
import { FixError } from "../fixes";
import { hasLineControl } from "../rtf-edit";
import { CHANNELS, groupNodes, valueAt, valueSetter, type LoroKey, type ValueEdit } from "../database-structure";
import { isObject } from "../database";
import { plannedRename } from "../planned-change";
import { canonical, caseLike, groupSlides, lookOf, sameUuid, StructureError, type GroupLink, type GroupLook, type GroupRename, type StructureConfiguration, type StructureRequest } from "../structure";
import type { StructureKind } from "../edit";
import { fits, sameColor } from "./shared";

/** A group's name, and with it the colour and tie of the configured group of that name. */
export const renameGroup: StructureKind<GroupRename> = {
  phase: 0,

  resolve(request, { raw, structure, config, once }) {
    const doc = raw as any;
    const group = structure.groups[request.groupIndex];
    if (!group || !doc.cue_groups?.[request.groupIndex]?.group) throw new StructureError("noSuchGroup", request);
    once(`group:${request.groupIndex}`, request);
    // Found by its name, and the name it is given found configured, by a read before this one: both still so.
    if (request.from !== undefined && group.name !== request.from) throw new StructureError("renamedSince", request);
    if (request.configured && !config.groups?.some((g) => g.name === request.name)) {
      throw new StructureError(config.groups ? "notConfigured" : "noGroupList", request);
    }
    if (request.name.trim() === "" || hasLineControl(request.name)) throw new StructureError("badName", request);
    const before: GroupLook = lookOf(doc.cue_groups[request.groupIndex].group);
    const after = request.look ? { name: request.name, ...structuredClone(request.look) } : lookNamed(request, before, config);
    if (canonical(before) === canonical(after)) throw new StructureError("unchanged", request);
    // Which configured group each tie is to, where it records only a uuid.
    const nameOf = (link: GroupLink | undefined) => (link?.uuid && !link.name ? config.groups?.find((g) => sameUuid(g.uuid, link.uuid))?.name : undefined);
    const configured = { ...(nameOf(before.link) && { before: nameOf(before.link) }), ...(nameOf(after.link) && { after: nameOf(after.link) }) };
    return {
      kind: "renameGroup",
      groupIndex: request.groupIndex,
      groupUuid: group.uuid,
      slides: groupSlides(structure, request.groupIndex),
      before,
      after,
      ...(request.look && { restored: true as const }),
      ...(Object.keys(configured).length > 0 && { configured }),
    };
  },

  stale(structure, change) {
    const group = structure.groups[change.groupIndex];
    if (!group || group.uuid !== change.groupUuid) return "stale";
    const { uuid: _uuid, cues: _cues, ...look } = group;
    return fits(canonical(look) === canonical(change.before));
  },

  expect(out, change) {
    const { uuid, cues } = out.groups[change.groupIndex];
    out.groups[change.groupIndex] = { uuid, ...structuredClone(change.after), cues };
  },

  toMessage(raw, change) {
    const UUID = messageType("rv.data.UUID");
    const group = (raw as any).cue_groups[change.groupIndex].group;
    group.name = change.after.name;
    if (change.after.color && !sameColor(change.after.color, change.before.color)) group.color = messageType("rv.data.Color").fromObject(change.after.color);
    else if (!change.after.color) delete group.color;
    // A tie the rename keeps is left as the file holds it, an empty identifier and all.
    if (canonical(change.before.link) === canonical(change.after.link)) return;
    if (change.after.link) {
      group.application_group_identifier = change.after.link.uuid ? UUID.fromObject({ string: change.after.link.uuid }) : null;
      group.application_group_name = change.after.link.name ?? "";
    } else if (change.before.link) {
      delete group.application_group_identifier;
      delete group.application_group_name;
    }
  },

  toLoro(change, { root }) {
    const values: ValueEdit[] = [];
    const set = valueSetter(root, values);
    // The conversion numbers groups as the tree holds them, leaving out anything else at its top.
    const node = groupNodes(root)[change.groupIndex];
    if (typeof node?.id !== "string" || (node.meta.uuid || undefined) !== change.groupUuid) throw new FixError("documentShape");
    const meta: LoroKey[] = ["cue_group_placements", { node: node.id }];
    const group = [...meta, "Kind", "group"];
    set(group, "name", change.before.name, change.after.name);
    // A name kept beside the kind as well, as a playlist's node keeps one, follows it.
    if (typeof node.meta.name === "string") set(meta, "name", change.before.name, change.after.name);
    if (canonical(change.after.color) !== canonical(change.before.color)) {
      // One plain value, as ProPresenter keeps a colour: replaced whole, its
      // four channels and nothing else, so it must hold exactly the colour
      // the plan read and nothing beside it (none for a group without one).
      // No colour is `null`, as ProPresenter keeps it; only a revert takes
      // one away. That it is a value and not a map is for the Loro side to
      // see. The group's map is there: its name was set in it above.
      const now = valueAt(root, [...group, "color"]);
      const holds = change.before.color
        ? isObject(now) &&
          Object.entries(now).every(([k, v]) => (CHANNELS as readonly string[]).includes(k) && typeof v === "number") &&
          canonical(rgbaOf(now)) === canonical(change.before.color)
        : now === null || now === undefined;
      if (!holds) throw new FixError("documentShape");
      const after = change.after.color;
      // A colour taken away is null, as ProPresenter keeps a group with none: real ProPresenter 22 workspaces hold groups so.
      values.push(after ? { path: group, key: "color", value: { red: after.red, green: after.green, blue: after.blue, alpha: after.alpha }, doubles: true } : { path: group, key: "color", value: null, clears: true });
    }
    if (change.before.link || change.after.link) {
      // A group tied to none holds a null identifier: real ProPresenter 22 workspaces hold every untied group so, and none a name beside it.
      set(group, "application_group_identifier", change.before.link?.uuid, change.after.link?.uuid ?? null, true);
      set(group, "application_group_name", change.before.link?.name, change.after.link?.name ?? "");
    }
    return { values, ops: [] };
  },

  view: plannedRename,

  slides: (change) => change.slides,

  // Its name, and its colour and tie only where they change: one kept stays compared, -0 and all.
  footprint: (change, at) =>
    [
      "name",
      ...(sameColor(change.before.color, change.after.color) ? [] : ["color"]),
      ...(canonical(change.before.link) === canonical(change.after.link) ? [] : ["application_group_identifier", "application_group_name"]),
    ].map((field) => [...at.groupAt(change.groupIndex), "group", field]),
};

/**
 * What a group renamed to `request.name` looks like: the colour of the
 * configured group of that name, or its own; tied to that group if it was
 * tied to one, and to none if no configured group has the name.
 */
function lookNamed(request: Extract<StructureRequest, { kind: "renameGroup" }>, before: GroupLook, config: StructureConfiguration): GroupLook {
  // Without the list, a rename cannot know whether the name brings a colour or a tie, and would cut a tie it should move.
  if (!config.groups?.length) throw new StructureError("noGroupList", request);
  const named = config.groups.filter((g) => g.name === request.name);
  if (named.length > 1) throw new StructureError("ambiguousGroup", request);
  const configured = named[0];
  if (before.link && configured && !configured.uuid) throw new StructureError("groupTie", request);
  const color = configured?.rgba ?? before.color;
  const link = before.link && configured?.uuid ? { uuid: caseLike(before.link.uuid, configured.uuid), name: configured.name } : undefined;
  return { name: request.name, ...(color && { color }), ...(link && { link }) };
}
