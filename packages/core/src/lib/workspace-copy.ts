import type { RawDoc } from "./decode";
import { FixError } from "./fixes";
import { ownUuids, sameUuid, sameUuids, uuidOf, type MacroAdd, type SlideAdd, type SlideDuplicate } from "./structure";
import type { BoxWords } from "./workspace-edit";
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
 * How many times each of `uuids` (lower case) is in a value: as any string
 * in the document's JSON, or in a decoded message only as a `UUID` field.
 */
function counted(value: unknown, uuids: ReadonlySet<string>, typed: boolean, out = new Map<string, number>()): Map<string, number> {
  const add = (s: unknown) => {
    const key = typeof s === "string" ? s.toLowerCase() : "";
    if (uuids.has(key)) out.set(key, (out.get(key) ?? 0) + 1);
  };
  if (!typed) add(value);
  if (!value || typeof value !== "object" || ArrayBuffer.isView(value)) return out;
  if (typed && (value as { $type?: { fullName?: string } }).$type?.fullName === ".rv.data.UUID") {
    add((value as { string?: unknown }).string);
    return out;
  }
  for (const v of Object.values(value)) counted(v, uuids, typed, out);
  return out;
}

/**
 * The checks a copy needs of what it copies, `map` being the cue or action
 * the message reads as `message`, and `node` the cue's node: the uuids it is
 * to give new ones are exactly those the message gives things of its own
 * (`stale` otherwise, as for a `.pro` file); every uuid in the document's
 * maps is one the message reads (`lossy` otherwise); and each uuid it owns
 * is in the map only where the message has a `UUID` field holding it, and
 * in the node only as its `uuid`. A `.pro` file's copy renames those fields
 * and nothing else, so a name that reads as the cue's own uuid keeps it;
 * the document's JSON cannot tell such a name from a uuid, so a copy that
 * would have to is refused (`newContainer`) rather than renamed.
 */
function checkUuids(message: unknown, renames: readonly [string, string][], map: Json, node?: Json): void {
  if (!message || !sameUuids(ownUuids(message), renames)) throw new FixError("stale");
  const read = uuidsIn(message);
  for (const uuid of uuidsIn(map, REFERENCES)) if (!read.has(uuid)) throw new FixError("lossy");
  if (node) for (const uuid of uuidsIn({ ...node, uuid: undefined })) if (!read.has(uuid)) throw new FixError("lossy");
  const owned = new Set(renames.map(([old]) => old.toLowerCase()));
  const fields = counted(message, owned, true);
  const strings = counted(map, owned, false);
  const beside = node ? counted({ ...node, uuid: undefined }, owned, false) : new Map();
  if ([...owned].some((u) => (strings.get(u) ?? 0) !== (fields.get(u) ?? 0) || beside.has(u))) throw new FixError("newContainer");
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
 * What a new slide's box is given, in the copy of its template's cue: the
 * RTF its words make, and every attribute's range where they put it, each
 * one plain value replaced whole, as a box edit sets them. `words` is the
 * template's box as `boxEdit()` says those words leave it, found in the cue
 * under `key`.
 */
function wordsSets(key: string, words: BoxWords | undefined): CopySet[] {
  const path = words?.edit.path;
  if (!path || path[0] !== "cues" || path[1] !== key) throw new FixError("documentShape");
  const text = path.slice(2);
  return [
    { path: text, key: "rtf_data", value: words.edit.rtf },
    ...words.ranges.map(({ index, range }) => ({ path: [...text, "attributes", "custom_attributes", index], key: "range", value: range })),
  ];
}

/**
 * A slide copied or a macro added, as copies of maps the document holds:
 * each found where the conversion read it, holding what the plan read, and
 * put where nothing is. Throws `FixError("documentShape")` otherwise,
 * `FixError("stale")` where the message no longer holds what the change
 * was planned against, and `FixError("lossy")` as the file's comment says.
 */
export function copyOps(root: Json, message: RawDoc, change: SlideDuplicate | SlideAdd | MacroAdd, words?: BoxWords): StructureOp[] {
  const cues: Json[] = (message as Json).cues ?? [];
  const cueOf = (uuid: string) => cues.find((c) => uuidOf(c?.uuid) === uuid);
  const original = change.kind === "addSlide" ? change.template.cueUuid : change.cueUuid;
  const key = cueKey(root, original);
  if (key === undefined) throw new FixError("documentShape");

  if (change.kind === "duplicateSlide" || change.kind === "addSlide") {
    const node = cueNode(root, original);
    checkUuids(cueOf(original), change.uuids, root.cues[key], node.meta);
    const newKey = change.uuids[0][1];
    // Nothing under the new key, nor a node holding the new uuid: a copy goes where nothing is.
    if (cueKey(root, newKey) !== undefined || Object.keys(root.cues).some((k) => sameUuid(k, newKey))) throw new FixError("documentShape");
    return [
      { op: "copyMap", from: ["cues", key], to: ["cues"], key: newKey, renames: change.uuids, sets: change.kind === "addSlide" ? wordsSets(key, words) : [] },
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
