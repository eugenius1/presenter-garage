import { isContainer, LoroDoc, LoroList, LoroMap, LoroMovableList, LoroTree, type Container, type LoroTreeNode, type TreeID } from "loro-crdt/base64";
import { FixError } from "@presenter-garage/core/lib/fixes";
import { isObject } from "@presenter-garage/core/lib/workspace";
import { type LoroKey, type StructureOp, type ValueEdit, type WorkspaceEdit } from "@presenter-garage/core/lib/workspace-edit";
import { namesUuid } from "@presenter-garage/core/lib/workspace-structure";

/**
 * An edit made on a ProPresenter 22 presentation's Loro document itself,
 * as `workspace-edit.ts` in core says it: the one place this package
 * changes a document. `workspace-write.ts` calls it inside the store's lock,
 * and at plan time on a copy in memory, and checks what it made both times.
 */

/**
 * The container at a path of keys from the document's `root`, or nothing if
 * any step is not a container. A tree node is reached by its id, and is its
 * own map, the one `toJSON()` calls `meta`.
 */
export function containerAt(doc: LoroDoc, path: readonly LoroKey[]): Container | undefined {
  let at: Container = doc.getMap("root");
  for (const key of path) {
    let next: unknown;
    if (typeof key === "object") next = at instanceof LoroTree ? at.getNodeByID(key.node as TreeID)?.data : undefined;
    else if (at instanceof LoroMap) next = at.get(String(key));
    else if (at instanceof LoroMovableList || at instanceof LoroList) next = at.get(Number(key));
    if (!isContainer(next)) return undefined;
    at = next;
  }
  return at;
}

/**
 * Make the edit on the Loro document itself: values set in maps that are
 * already there, never over a container; then the boxes; then the
 * structural ops, in order.
 *
 * No container is created. The rule found in ProPresenter 22.0.1's ProCore
 * library forbids creating one under a key that already holds one (a log
 * message found with `strings`; see "Edit" in
 * docs/propresenter-22-writing.md); under a new key, as a slide copied
 * would need, it is untried, and `StructureOp` says why that is not done.
 */
export function editDocument(doc: LoroDoc, { boxes, values, ops }: WorkspaceEdit): void {
  for (const { path, key, value } of values) setValue(containerAt(doc, path), key, value);
  for (const box of boxes) {
    const text = containerAt(doc, box.path);
    if (!(text instanceof LoroMap)) throw new FixError("documentShape");
    text.set("rtf_data", box.rtf);
    for (const { index, start, end } of box.ranges) {
      const attribute = containerAt(doc, [...box.path, "attributes", "custom_attributes", index]);
      const range = attribute instanceof LoroMap ? attribute.get("range") : undefined;
      // A plain value, as ProPresenter keeps a range: replaced, never a container written into.
      if (!(attribute instanceof LoroMap) || !isObject(range) || isContainer(range)) throw new FixError("documentShape");
      attribute.set("range", { ...range, start, end });
    }
  }
  for (const op of ops) structureOp(doc, op);
}

/**
 * Set a value in a map, never over a container. A plain object, such as a
 * group's colour, is set as one plain value, as ProPresenter keeps one: Loro
 * makes no container of it.
 */
function setValue(map: Container | undefined, key: string, value: unknown): void {
  if (!(map instanceof LoroMap) || isContainer(map.get(key))) throw new FixError("documentShape");
  map.set(key, value as never);
}

/**
 * Guard 4's half that the JSON cannot see: every value an edit set is a
 * plain value in the document read back, not a container, which `toJSON()`
 * would give the same. Throws `FixError("verifyFailed")` otherwise. Where
 * the value is, and what it holds, is `checkWorkspaceEdit()`'s to compare.
 */
export function checkValues(doc: LoroDoc, values: readonly ValueEdit[]): void {
  for (const { path, key } of values) {
    const map = containerAt(doc, path);
    if (map instanceof LoroMap && isContainer(map.get(key))) throw new FixError("verifyFailed");
  }
}

/** The tree of a presentation's groups and slides, and a node of it by id. */
function treeOf(doc: LoroDoc): { tree: LoroTree; node: (id: string) => LoroTreeNode } {
  const tree = containerAt(doc, ["cue_group_placements"]);
  if (!(tree instanceof LoroTree)) throw new FixError("documentShape");
  return {
    tree,
    node: (id) => {
      const found = tree.getNodeByID(id as TreeID);
      if (!found || tree.isNodeDeleted(id as TreeID)) throw new FixError("documentShape");
      return found;
    },
  };
}

function structureOp(doc: LoroDoc, op: StructureOp): void {
  switch (op.op) {
    case "moveNode": {
      const { node } = treeOf(doc);
      if (op.before !== undefined) node(op.node).moveBefore(node(op.before));
      else node(op.node).move(node(op.parent));
      return;
    }
    case "deleteNode": {
      const { tree, node } = treeOf(doc);
      if ((node(op.node).children() ?? []).length > 0) throw new FixError("documentShape");
      tree.delete(op.node as TreeID);
      return;
    }
    case "deleteEntry": {
      const map = containerAt(doc, op.path);
      if (!(map instanceof LoroMap) || map.get(op.key) === undefined) throw new FixError("documentShape");
      map.delete(op.key);
      return;
    }
    case "deleteUuids": {
      const map = containerAt(doc, op.path);
      const list = map instanceof LoroMap ? map.get(op.key) : undefined;
      if (list instanceof LoroList || list instanceof LoroMovableList) {
        const at = list.toArray().flatMap((item, p) => (namesUuid(item, op.uuid) ? [p] : []));
        if (at.length !== op.count) throw new FixError("documentShape");
        for (const p of at.reverse()) list.delete(p, 1);
      } else if (Array.isArray(list)) {
        // A list kept as one value: replaced by the same list without them, as a range is.
        if (list.filter((item) => namesUuid(item, op.uuid)).length !== op.count) throw new FixError("documentShape");
        setValue(map, op.key, list.filter((item) => !namesUuid(item, op.uuid)));
      } else throw new FixError("documentShape");
      return;
    }
  }
}
