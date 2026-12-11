import { FixError } from "../fixes";
import { canonical, groupIndexOf, groupSlides, referencedElsewhere, sameUuid, StaleChange, StructureError, type GroupDrop } from "../structure";
import { groupNode, mentions, namesUuid, placements, type StructureOp } from "../database-structure";
import { isObject } from "../database";
import { uuidOf } from "../structure";
import type { StructureKind } from "../edit";
import { groupIn, reorder } from "./shared";

/** A group taken out, once the plan's other changes leave it empty, and out of every arrangement naming it. */
export const dropGroup: StructureKind<GroupDrop> = {
  phase: 2,

  resolve(request, { raw, structure, once, moving }) {
    // Planned once the rest are, against what they leave.
    moving(request);
    const group = structure.groups[request.groupIndex];
    if (!group) throw new StructureError("noSuchGroup", request);
    if (!group.uuid) throw new StructureError("noUuid", request);
    once(`drop:${request.groupIndex}`, request);
    const doc = raw as any;
    // Named anywhere but its own entry and the arrangements, which the drop takes it out of: left naming nothing.
    if (referencedElsewhere(raw, group.uuid, [doc.cue_groups[request.groupIndex], ...(doc.arrangements ?? []).map((a: any) => a.group_identifiers)])) {
      throw new StructureError("referenced", request);
    }
    return (left) => {
      if (left.groups[groupIndexOf(left, group.uuid!)].cues.length > 0) throw new StructureError("notEmpty", request);
      return {
        kind: "dropGroup",
        groupIndex: request.groupIndex,
        groupUuid: group.uuid!,
        name: group.name,
        leftBy: group.cues.filter((c): c is string => c !== undefined),
        slides: groupSlides(structure, request.groupIndex),
        arrangements: structure.arrangements.flatMap((arrangement, index) => {
          const positions = arrangement.groups.flatMap((g, p) => (sameUuid(g, group.uuid) ? [p] : []));
          return positions.length ? [{ index, name: arrangement.name, positions }] : [];
        }),
      };
    };
  },

  stale(structure, change) {
    const group = structure.groups[groupIndexOf(structure, change.groupUuid)];
    if (!group) return "stale";
    if (group.cues.length === 0) return undefined;
    // Still holding only slides the plan took out: one of those changes was left out.
    return group.cues.every((c) => c !== undefined && change.leftBy.includes(c)) ? "needsChange" : "stale";
  },

  expect(out, change) {
    out.groups.splice(groupIndexOf(out, change.groupUuid), 1);
    for (const arrangement of out.arrangements) arrangement.groups = arrangement.groups.filter((g) => !sameUuid(g, change.groupUuid));
    reorder(out);
  },

  toMessage(raw, change) {
    const doc = raw as any;
    if (referencedElsewhere(raw, change.groupUuid, [groupIn(raw, change.groupUuid), ...(doc.arrangements ?? []).map((a: any) => a.group_identifiers)])) {
      throw new StaleChange("stale");
    }
    doc.cue_groups.splice(doc.cue_groups.indexOf(groupIn(raw, change.groupUuid)), 1);
    for (const arrangement of doc.arrangements ?? []) {
      arrangement.group_identifiers = (arrangement.group_identifiers ?? []).filter((id: any) => !sameUuid(uuidOf(id), change.groupUuid));
    }
  },

  toLoro(change, { root }) {
    const node = groupNode(root, change.groupUuid);
    if (Array.isArray(node.children) && node.children.length > 0 && change.leftBy.length === 0) throw new FixError("documentShape");
    const arrangements: any[] = Array.isArray(root.arrangements) ? root.arrangements : [];
    const ops: StructureOp[] = [{ op: "deleteNode", node: node.id }];
    for (const { index, positions } of change.arrangements) {
      const arrangement = arrangements[index];
      const keys = ["group_identifiers_v2", "group_identifiers"].filter((k) => isObject(arrangement) && Array.isArray(arrangement[k]));
      // One list to read it by, as the conversion does; holding the group exactly where the plan read it, and nowhere else.
      if (keys.length !== 1) throw new FixError("documentShape");
      const list: any[] = arrangement[keys[0]];
      const holds = list.flatMap((g, p) => (namesUuid(g, change.groupUuid) ? [p] : []));
      if (canonical(holds) !== canonical(positions)) throw new FixError("documentShape");
      ops.push({ op: "deleteUuids", path: ["arrangements", index], key: keys[0], uuid: change.groupUuid, count: positions.length });
    }
    // Named nowhere else, an arrangement the plan did not read it in included: taken out, it would leave that naming nothing.
    const { cue_group_placements: tree, arrangements: _arrangements, ...rest } = root;
    const otherGroups = placements(root).filter((n) => n !== node);
    const otherArrangements = arrangements.map((a: any, index: number) => {
      if (!change.arrangements.some((planned) => planned.index === index) || !isObject(a)) return a;
      const { group_identifiers_v2: _v2, group_identifiers: _v1, ...others } = a;
      return others;
    });
    if (mentions(rest, change.groupUuid) || mentions(otherGroups, change.groupUuid) || mentions(otherArrangements, change.groupUuid) || !Array.isArray(tree)) {
      throw new FixError("lossy");
    }
    return { values: [], ops };
  },

  view: (n, change) => ({
    n,
    kind: "dropGroup",
    groupIndex: change.groupIndex,
    name: change.name,
    slides: change.slides,
    arrangements: change.arrangements.map(({ name, positions }) => ({ name, positions })),
  }),

  slides: (change) => change.slides,

  footprint: (change, at) => [at.group(change.groupUuid), ...change.arrangements.map(({ index }) => ["arrangements", index, "group_identifiers"])],
};
