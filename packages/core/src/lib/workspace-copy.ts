import type { RawDoc } from "./decode";
import { FixError } from "./fixes";
import { ownUuids, sameUuid, sameUuids, uuidOf, type MacroAdd, type SlideDuplicate } from "./structure";
import { isObject } from "./workspace";
import { cueKey, cueNode, locate, treePlace, valueAt, type CopySet, type LoroKey, type StructureOp } from "./workspace-structure";

/**
 * A slide copied and a macro added, in a ProPresenter 22 document's own
 * terms: a copy of a map the document holds, a cue or an action, put where
 * nothing is, with every uuid the copied message gives something of its own
 * a new one (`SlideDuplicate.uuids`, `MacroAdd.uuids`), as a `.pro` file's
 * copy is made in `structure-apply.ts`. A slide's node in the tree of groups
 * and slides is copied with its cue.
 *
 * Which strings are uuids a copy owns, and which name something else, is
 * told by the message the conversion makes of the document. So a copy is
 * refused (`lossy`) when the document's map holds a uuid the conversion does
 * not read in it: in a field it leaves out, nobody can say which it is,
 * unless the field is one known to name something else (`REFERENCES`).
 */

/** A value as `LoroDoc.toJSON()` gives it. */
type Json = any;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Fields the conversion leaves out that are known to name something outside
 * the slide, which a copy refers to as its original does: `asset_id`, a
 * media file in ProPresenter 22's own media store (a slide's media action,
 * or an element's media fill), found on 636 cues of a real workspace.
 */
const REFERENCES = new Set(["asset_id"]);

/** Every string in a value shaped as a uuid, in lower case, but under a key in `skip`. */
function uuidsIn(value: unknown, skip: ReadonlySet<string> = new Set(), out = new Set<string>()): Set<string> {
  if (typeof value === "string" && UUID.test(value)) out.add(value.toLowerCase());
  else if (value && typeof value === "object" && !ArrayBuffer.isView(value)) {
    for (const [key, v] of Object.entries(value)) if (!skip.has(key)) uuidsIn(v, skip, out);
  }
  return out;
}

/**
 * The checks a copy needs of what it copies: the uuids it is to give new
 * ones are exactly those the message gives things of its own (`stale`
 * otherwise, as for a `.pro` file), and every uuid in the document's maps
 * is one the message reads (`lossy` otherwise).
 */
function checkUuids(message: unknown, renames: readonly [string, string][], ...maps: Json[]): void {
  if (!message || !sameUuids(ownUuids(message), renames)) throw new FixError("stale");
  const read = uuidsIn(message);
  for (const map of maps) for (const uuid of uuidsIn(map, REFERENCES)) if (!read.has(uuid)) throw new FixError("lossy");
}

/** Values to set in a copy at `path`: each in a map the copy holds, over nothing or a plain value, never a map or a list. */
function sets(copied: Json, path: LoroKey[], values: Record<string, CopySet["value"]>): CopySet[] {
  const map = valueAt(copied, path);
  if (!isObject(map)) throw new FixError("documentShape");
  return Object.entries(values).map(([key, value]) => {
    if (isObject(map[key]) || Array.isArray(map[key])) throw new FixError("documentShape");
    return { path, key, value };
  });
}

/**
 * A slide copied or a macro added, as copies of maps the document holds:
 * each found where the conversion read it, holding what the plan read, and
 * put where nothing is. Throws `FixError("documentShape")` otherwise,
 * `FixError("stale")` where the message no longer holds what the change
 * was planned against, and `FixError("lossy")` as the file's comment says.
 */
export function copyOps(root: Json, message: RawDoc, change: SlideDuplicate | MacroAdd): StructureOp[] {
  const cues: Json[] = (message as Json).cues ?? [];
  const cueOf = (uuid: string) => cues.find((c) => uuidOf(c?.uuid) === uuid);
  const key = cueKey(root, change.cueUuid);
  if (key === undefined) throw new FixError("documentShape");

  if (change.kind === "duplicateSlide") {
    const node = cueNode(root, change.cueUuid);
    checkUuids(cueOf(change.cueUuid), change.uuids, root.cues[key], node.meta);
    const newKey = change.uuids[0][1];
    // Nothing under the new key, nor a node holding the new uuid: a copy goes where nothing is.
    if (cueKey(root, newKey) !== undefined || Object.keys(root.cues).some((k) => sameUuid(k, newKey))) throw new FixError("documentShape");
    return [
      { op: "copyMap", from: ["cues", key], to: ["cues"], key: newKey, renames: change.uuids, sets: [] },
      { op: "copyNode", node: node.id, ...treePlace(root, change.to, true), renames: change.uuids },
    ];
  }

  // After the slide's last action, as the plan read them.
  const actions = root.cues[key]?.actions;
  if (!Array.isArray(actions)) throw new FixError("documentShape");
  if (actions.length !== change.actionIndex) throw new FixError("stale");
  const templateKey = cueKey(root, change.template.cueUuid);
  const from: LoroKey[] = ["cues", templateKey ?? "", "actions", change.template.actionIndex];
  const template = valueAt(root, from);
  const toId = templateKey !== undefined && isObject(template) && locate(template, ["macro", "identification"]);
  if (!toId) throw new FixError("documentShape");
  checkUuids(cueOf(change.template.cueUuid)?.actions?.[change.template.actionIndex], change.uuids, template);

  // As `applyStructure()` makes one: the action enabled, named after its macro, and triggering it.
  const { macro } = change;
  return [
    {
      op: "copyMap",
      from,
      to: ["cues", key, "actions"],
      key: change.actionIndex,
      renames: change.uuids,
      sets: [
        // `isEnabled` as the action spells it: the snapshots use `is_enabled` too.
        ...sets(template, [], { name: macro.actionName, [template.is_enabled !== undefined ? "is_enabled" : "isEnabled"]: true }),
        ...sets(template, toId, { parameter_uuid: macro.uuid ?? null, parameter_name: macro.name }),
        ...(macro.collection
          ? sets(template, [...toId, "parent_collection"], { parameter_uuid: macro.collection.uuid ?? null, parameter_name: macro.collection.name })
          : []),
      ],
    },
  ];
}
