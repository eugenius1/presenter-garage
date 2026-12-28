// Kept whole: one job, an edit made on a ProPresenter 22 document and read
// back. Each kind of op is written here and checked here, side by side, so
// that what is made and what is verified cannot drift apart; split, the
// read-back of an op would live away from the write it checks.
import { isContainer, LoroDoc, LoroList, LoroMap, LoroMovableList, LoroTree, type Container, type LoroTreeNode, type TreeID } from "loro-crdt/base64";
import { FixError } from "@presenter-garage/core/lib/fixes";
import type { Edit } from "@presenter-garage/core/lib/edit";
import { isObject } from "@presenter-garage/core/lib/database";
import { checkDatabaseEdit, type CopySet, type LoroKey, type StructureOp, type ValueEdit, type DatabaseEdit } from "@presenter-garage/core/lib/database-edit";
import { keepsKind, kindsLike, kindUnknown, namesUuid, plainOf, renamed, setsKeepKinds } from "@presenter-garage/core/lib/database-structure";
import { ownedInMap, uuidsIn } from "@presenter-garage/core/lib/playlists";
import { sameUuid } from "@presenter-garage/core/lib/structure";
import { allDoubles, holdsWhole, jsonText, readKinds, readValues, scoped, track, typedSpelling, unmarked, type TypedNode } from "./loro-kinds";

/**
 * An edit made on a ProPresenter 22 presentation's Loro document itself,
 * as `database-edit.ts` in core says it: the one place this package
 * changes a document. `database-write.ts` calls it inside the store's lock,
 * and at plan time on a copy in memory, and checks what it made both times
 * (`checkEdited`).
 */

/**
 * The container at a path of keys from the document's `root`, or nothing if
 * any step is not a container. A tree node is reached by its id, and is its
 * own map, the one `toJSON()` calls `meta`.
 */
export function containerAt(doc: LoroDoc, path: readonly LoroKey[]): Container | undefined {
  let at: Container = track(doc.getMap("root"));
  for (const key of path) {
    let next: unknown;
    if (typeof key === "object") next = at instanceof LoroTree ? track(track(at.getNodeByID(key.node as TreeID))?.data) : undefined;
    else if (at instanceof LoroMap) next = track(at.get(String(key)));
    else if (at instanceof LoroMovableList || at instanceof LoroList) next = track(at.get(Number(key)));
    if (!isContainer(next)) return undefined;
    at = next;
  }
  return at;
}

/** How an edit is committed: as ProPresenter's own changes are, with a time, and a message saying whose it is. */
export interface CommitOptions {
  message?: string;
  timestamp?: boolean;
}

/** What `editDocument()` makes: a presentation's whole edit, or a playlist change's values and ops alone. */
export type LoroEdit = Pick<DatabaseEdit, "boxes" | "values" | "ops">;

/** The commit the write path makes, at plan time as when it writes. */
export const COMMIT: CommitOptions = { message: "Presenter Garage: slide edits", timestamp: true };

const isCopy = (op: StructureOp): op is Extract<StructureOp, { op: "copyMap" | "copyNode" }> => op.op === "copyMap" || op.op === "copyNode";

/** An op made through Loro's JSON form: one that writes numbers it did not read from the document it writes. */
const throughJson = (op: StructureOp) => isCopy(op) || op.op === "put" || op.op === "putNode";

/**
 * Make the edit on the Loro document itself and commit it, as one change by
 * the document's peer: values set in maps that are already there, never
 * over a container; then the boxes; then the structural ops, in order.
 *
 * A copy is the only op that creates containers, each under a key that
 * holds nothing or at the end of a list: the rule found in ProPresenter
 * 22.0.1's ProCore library forbids creating one under a key that already
 * holds one (a log message found with `strings`; see "Edit" in
 * docs/propresenter-22-writing.md). And it is the only op that writes
 * numbers it did not plan, every one a double in a ProPresenter document.
 * `loro-crdt`'s JavaScript API writes a whole number as an integer, but its
 * JSON form says which a number is, so an edit with a copy is made on a
 * fork of the document, read as JSON, every number copied written back as
 * the kind it was copied from, and imported as the peer's own change
 * (`copyThroughJson`). That form cannot hold bytes, so the bytes it would
 * set, a box's new RTF and each byte string a copy holds, are set after it
 * by the same peer.
 */
export function editDocument(doc: LoroDoc, edit: LoroEdit, commit: CommitOptions = {}): void {
  doc.setRecordTimestamp(commit.timestamp ?? false);
  scoped(() => {
    const kept = withKindsKept(doc, edit);
    return kept.ops.some(throughJson) ? copyThroughJson(doc, kept, commit) : makeEdit(doc, kept);
  });
  doc.commit({ message: commit.message });
}

/**
 * The edit with every value holding a whole number set as a `put`, through
 * Loro's JSON form, each number of the kind of the value it replaces
 * (`kindsLike()`): Loro's JavaScript API writes a whole double, a group
 * colour's 0 or 1, as an integer, which ProPresenter never holds there.
 * What the edit makes is the same JSON; only the kinds differ.
 */
function withKindsKept(doc: LoroDoc, edit: LoroEdit): LoroEdit {
  const numeric = edit.values.filter(({ value }) => holdsWhole(value));
  if (numeric.length === 0) return edit;
  // A copy reads its original before the puts are made, so would copy a value as it was before the edit set it: none copies one.
  if (edit.ops.some((op) => isCopy(op) && numeric.some((v) => holds(copiedFrom(op), v.path)))) fail("documentShape");
  const at = numeric.map(({ path, key }) => {
    const map = containerAt(doc, path);
    return map instanceof LoroMap && !isContainer(track(map.get(key))) ? { map, key } : fail("documentShape");
  });
  // A field the edit says holds doubles takes no kind from what was there, which the bug this mends may have left mixed: only its shape.
  if (numeric.some((v, i) => v.doubles && !shapedLike(at[i].map.get(at[i].key), v.value))) fail("documentShape");
  const kinded = numeric.flatMap((v, i) => (v.doubles ? [] : [i]));
  const read = readValues(doc, kinded.map((i) => at[i]));
  const was = (i: number) => read[kinded.indexOf(i)];
  // A whole number where the document holds nothing to take its kind from is written only where the edit says its field's kind.
  if (kinded.some((i) => kindUnknown(was(i), numeric[i].value))) fail("documentShape");
  const puts = numeric.map((v, i): StructureOp => ({ op: "put", path: v.path, key: v.key, node: { type: "Value", value: v.doubles ? allDoubles(v.value) : kindsLike(was(i), v.value) } }));
  return { ...edit, values: edit.values.filter((v) => !numeric.includes(v)), ops: [...puts, ...edit.ops] };
}

/** Where a copy's original is: a map's path, or a tree node's, as a value's path names it. */
const copiedFrom = (op: Extract<StructureOp, { op: "copyMap" | "copyNode" }>): LoroKey[] =>
  op.op === "copyMap" ? op.from : [op.tree ?? PLACEMENTS, { node: op.node }];

/** Whether `path` is at or under `from`. */
const holds = (from: readonly LoroKey[], path: readonly LoroKey[]): boolean =>
  from.length <= path.length && from.every((key, i) => JSON.stringify(key) === JSON.stringify(path[i]));

/** Whether a value a `doubles` field held may be set to `value`: nothing, a number by a number, or a map whose every key `value` keeps, whatever kinds its numbers are. */
function shapedLike(held: unknown, value: unknown): boolean {
  if (held === undefined || held === null) return true;
  if (typeof held === "number") return typeof value === "number";
  return isObject(held) && isObject(value) && Object.keys(held).every((k) => k in value);
}

/** What copies copy, and what they make, in an edit made through JSON. */
interface Copying {
  /** The document as the values and boxes leave it: what a copy copies, a line edited on a slide copied included. */
  source: LoroDoc;
  /** What each copy op copies, read from `source` with every whole double marked. */
  originals: Map<StructureOp, TypedNode>;
  /** Each container a copy made, by its id, with what it holds, every whole double marked. */
  made: Map<string, TypedNode>;
  /** Bytes to set once the rest is in, which Loro's JSON cannot hold: in a map by its id, under a key. */
  bytes: { cid: string; key: string; value: Uint8Array }[];
  /** Each plain value a `put` sets in a container already there, every whole double marked, by the container's id and the key or place. */
  values: Map<string, unknown>;
}

/** The edit, made in order; with `copying`, a box's bytes left for later and copies made. */
function makeEdit(doc: LoroDoc, { boxes, values, ops }: LoroEdit, copying?: Copying): void {
  for (const { path, key, value } of values) setValue(containerAt(doc, path), key, value);
  for (const box of boxes) {
    const text = containerAt(doc, box.path);
    if (!(text instanceof LoroMap)) throw new FixError("documentShape");
    if (copying) copying.bytes.push({ cid: text.id, key: "rtf_data", value: box.rtf });
    else text.set("rtf_data", box.rtf);
    for (const { index, start, end } of box.ranges) {
      const attribute = containerAt(doc, [...box.path, "attributes", "custom_attributes", index]);
      const range = attribute instanceof LoroMap ? attribute.get("range") : undefined;
      // A plain value, as ProPresenter keeps a range: replaced, never a container written into.
      if (!(attribute instanceof LoroMap) || !isObject(range) || isContainer(range)) throw new FixError("documentShape");
      attribute.set("range", { ...range, start, end });
    }
  }
  // A copy, and a put, are made only through JSON (`copyThroughJson`), which passes `copying`.
  for (const op of ops) {
    if (isCopy(op)) copyOp(doc, op as CopyOp, copying!);
    else if (op.op === "put") putOp(doc, op, copying!);
    else if (op.op === "putNode") fill(newNode(doc, op), prepared(op.node, op.renames, op.sets), copying!);
    else structureOp(doc, op);
  }
}

/**
 * An edit with copies in it: made on a fork by the same peer, read as
 * Loro's JSON, every number a copy holds written as the kind it was copied
 * from, and imported into the document; then the bytes. Throws
 * `FixError("newContainer")` for a copy that cannot be made so.
 */
function copyThroughJson(doc: LoroDoc, edit: LoroEdit, commit: CommitOptions): void {
  // What the copies copy: the document as the values and boxes leave it,
  // since a slide copied keeps a line edited on it in the same plan.
  const source = doc.fork();
  const work = doc.fork();
  try {
    makeEdit(source, { ...edit, ops: [] });
    source.commit();
    const copies = edit.ops.filter(isCopy) as CopyOp[];
    const kinds = readKinds(source, copies.map((op) => originalOf(source, op) ?? fail("documentShape")));
    const copying: Copying = { source, originals: new Map(copies.map((op, i) => [op, kinds[i]])), made: new Map(), bytes: [], values: new Map() };
    work.setPeerId(doc.peerIdStr);
    work.setRecordTimestamp(commit.timestamp ?? false);
    makeEdit(work, edit, copying);
    work.commit({ message: commit.message });

    const json = work.exportJsonUpdates(doc.oplogVersion(), undefined, false);
    const status = doc.importJsonUpdates(
      jsonText(json, (cid, at) => {
        const node = copying.made.get(cid);
        const child = node?.type === "Map" ? node.value[at] : Array.isArray(node?.value) ? node.value[Number(at)] : undefined;
        return child?.type === "Value" ? child.value : copying.values.get(`${cid}\u0000${at}`);
      })
    );
    if (status.pending) throw new FixError("verifyFailed");
    for (const { cid, key, value } of copying.bytes) {
      const map = track(doc.getContainerById(cid as never));
      if (!(map instanceof LoroMap)) throw new FixError("documentShape");
      map.set(key, value);
    }
  } finally {
    source.free();
    work.free();
  }
}

/** A typed node with every string naming an old uuid naming its new one, and `sets` made in it. */
function prepared(node: TypedNode, renames: readonly [string, string][], sets: readonly CopySet[] = []): TypedNode {
  const rename = (n: TypedNode): TypedNode => {
    switch (n.type) {
      case "Value":
        return { ...n, value: renamed(n.value, renames) };
      case "Map":
        return { ...n, value: Object.fromEntries(Object.entries(n.value as Record<string, TypedNode>).map(([k, v]) => [k, rename(v)])) };
      // A tree, a text or a counter is refused as `readKinds()` reads it: nothing ProPresenter keeps in a cue or an action.
      case "List":
      case "MovableList":
        return { ...n, value: (n.value as TypedNode[]).map(rename) };
    }
  };
  const out = rename(node);
  for (const { path, key, value } of sets) {
    let map: TypedNode | undefined = out;
    for (const step of path) {
      map = map?.type === "Map" ? map.value[String(step)] : map?.type === "List" || map?.type === "MovableList" ? map.value[Number(step)] : undefined;
    }
    const now = map?.type === "Map" ? (map.value as Record<string, TypedNode>)[key] : undefined;
    if (map?.type !== "Map" || (now && (now.type !== "Value" || !keepsKind(now.value, value)))) throw new FixError("documentShape");
    (map.value as Record<string, TypedNode>)[key] = { type: "Value", value };
  }
  return out;
}

/** Fill a new map or list with what a typed node holds, every container a new one of the same kind. */
function fill(container: LoroMap | LoroList | LoroMovableList, node: TypedNode, copying: Copying): void {
  copying.made.set(container.id, node);
  const entries: [string | number, TypedNode][] =
    container instanceof LoroMap ? Object.entries(node.value as Record<string, TypedNode>) : (node.value as TypedNode[]).map((v, i) => [i, v]);
  for (const [key, child] of entries) {
    if (child.type === "Value") {
      if (ArrayBuffer.isView(child.value)) {
        // Left out of the JSON, which cannot hold bytes: set once it is in.
        if (!(container instanceof LoroMap)) throw new FixError("newContainer");
        copying.bytes.push({ cid: container.id, key: String(key), value: child.value as Uint8Array });
      } else if (container instanceof LoroMap) container.set(String(key), unmarked(child.value));
      else container.insert(Number(key), unmarked(child.value));
      continue;
    }
    const made = containerFor(child);
    const attached = track(container instanceof LoroMap ? container.setContainer(String(key), made) : container.insertContainer(Number(key), made));
    fill(attached, child, copying);
  }
}

type CopyOp = Extract<StructureOp, { op: "copyMap" | "copyNode" }>;
type PutOp = Extract<StructureOp, { op: "put" }>;

/** A new container of a typed node's kind. */
function containerFor(node: TypedNode): LoroMap | LoroList | LoroMovableList {
  if (node.type === "Map") return new LoroMap();
  if (node.type === "MovableList") return new LoroMovableList();
  if (node.type === "List") return new LoroList();
  throw new FixError("newContainer");
}

/**
 * A put: a new container filled as a copy is, under a key that holds
 * nothing or at the end of a list; or a plain value, over nothing or a plain
 * value, its doubles kept as doubles through the JSON (`Copying.values`).
 */
function putOp(doc: LoroDoc, op: PutOp, copying: Copying): void {
  const into = containerAt(doc, op.path);
  const { node } = op;
  if (into instanceof LoroMap && typeof op.key === "string") {
    const now = track(into.get(op.key));
    if (isContainer(now)) throw new FixError("documentShape");
    if (node.type !== "Value") {
      if (now !== undefined && now !== null) throw new FixError("documentShape");
      return fill(track(into.setContainer(op.key, containerFor(node))), node, copying);
    }
    if (ArrayBuffer.isView(node.value)) return void copying.bytes.push({ cid: into.id, key: op.key, value: node.value as Uint8Array });
    into.set(op.key, unmarked(node.value));
    copying.values.set(`${into.id}\u0000${op.key}`, node.value);
    return;
  }
  if ((into instanceof LoroMovableList || into instanceof LoroList) && op.key === into.length) {
    if (node.type !== "Value") return fill(track(into.insertContainer(op.key, containerFor(node))), node, copying);
    if (ArrayBuffer.isView(node.value)) throw new FixError("newContainer");
    into.insert(op.key, unmarked(node.value));
    copying.values.set(`${into.id}\u0000${op.key}`, node.value);
    return;
  }
  throw new FixError("documentShape");
}

const fail = (reason: "documentShape" | "verifyFailed"): never => {
  throw new FixError(reason);
};

/** The places in a list of the maps whose own `uuid` is `uuid`, in any case. */
function itemsOwning(list: LoroList | LoroMovableList, uuid: string): number[] {
  const at: number[] = [];
  for (let p = 0; p < list.length; p++) {
    const item = track(list.get(p));
    const own = item instanceof LoroMap ? item.get("uuid") : undefined;
    if (typeof own === "string" && sameUuid(own, uuid)) at.push(p);
  }
  return at;
}

/**
 * The map at `path`; for one in a list, the item there whose own uuid is
 * `uuid` wherever it now is, once an edit has taken an item out of the list
 * before it (a macro taken off the slide a macro is copied from or into).
 */
function mapAt(doc: LoroDoc, path: readonly LoroKey[], uuid: string | undefined): LoroMap | undefined {
  const list = containerAt(doc, path.slice(0, -1));
  if (uuid !== undefined && (list instanceof LoroList || list instanceof LoroMovableList)) {
    const at = itemsOwning(list, uuid);
    const found = at.length === 1 ? track(list.get(at[0])) : undefined;
    return found instanceof LoroMap ? found : undefined;
  }
  const map = containerAt(doc, path);
  return map instanceof LoroMap ? map : undefined;
}

/**
 * The map a copy op copies: the one at its path, or its node's own. In a
 * document already edited (`edited`), a map in a list is found by its own
 * uuid, the first a copy renames.
 */
function originalOf(doc: LoroDoc, op: CopyOp, edited = false): LoroMap | undefined {
  if (op.op === "copyMap") return mapAt(doc, op.from, edited ? op.renames[0]?.[0] : undefined);
  return track(treeOf(doc, op.tree).node(op.node).data);
}

/** A copy made: a map put where nothing is, or a node put in the tree, holding what its original holds. */
function copyOp(doc: LoroDoc, op: CopyOp, copying: Copying): void {
  const original = copying.originals.get(op)!;
  if (op.op === "copyMap") {
    const into = containerAt(doc, op.to);
    const node = prepared(original, op.renames, op.sets);
    let map: LoroMap;
    if (into instanceof LoroMap && typeof op.key === "string" && track(into.get(op.key)) === undefined) map = track(into.setContainer(op.key, new LoroMap()));
    else if ((into instanceof LoroMovableList || into instanceof LoroList) && op.key === into.length) map = track(into.insertContainer(op.key, new LoroMap()));
    else throw new FixError("documentShape");
    return fill(map, node, copying);
  }
  fill(newNode(doc, op), prepared(original, op.renames, op.sets), copying);
}

/** A new node's map, among node `parent`'s children: before node `before`, after node `after`, or after the last. */
function newNode(doc: LoroDoc, op: { tree?: string; parent: string; before?: string; after?: string }): LoroMap {
  const { node } = treeOf(doc, op.tree);
  const children = (node(op.parent).children() ?? []).map(track);
  const anchor = children.findIndex((child) => child.id === (op.before ?? op.after));
  if ((op.before ?? op.after) !== undefined && anchor < 0) throw new FixError("documentShape");
  const at = op.before !== undefined ? anchor : op.after !== undefined ? anchor + 1 : children.length;
  return track(track(node(op.parent).createNode(at)).data);
}

/**
 * Set a value in a map, never over a container. A plain object, such as a
 * group's colour, is set as one plain value, as ProPresenter keeps one: Loro
 * makes no container of it.
 */
function setValue(map: Container | undefined, key: string, value: unknown): void {
  if (!(map instanceof LoroMap) || isContainer(track(map.get(key)))) throw new FixError("documentShape");
  map.set(key, value as never);
}

/**
 * Guard 4's half that the JSON cannot see: every value an edit set is a
 * plain value in the document read back, not a container, which `toJSON()`
 * would give the same, and of the kind the value it replaced was in the
 * document as it was before the edit (`keepsKind()`): a number the same
 * kind of number, never null but where the edit `clears` it, an object
 * every key it held. Where that held nothing to take a number's kind from,
 * the kind is the one the edit declares (`doubles`), and a whole number it
 * declares none for is refused (`kindUnknown()`). Throws
 * `FixError("verifyFailed")` otherwise. Where the value is, and what it
 * holds, is `checkDatabaseEdit()`'s to compare. `before` gives, value by
 * value, where its map was before the edit, where an op of the edit has
 * moved it since (an item taken out of the list before it); else it is
 * looked for where it is now.
 */
export function checkValues(doc: LoroDoc, values: readonly ValueEdit[], before?: readonly (readonly LoroKey[])[]): void {
  if (values.length === 0) return;
  const was = values.some(({ path }) => containerAt(doc, path) instanceof LoroMap) ? track(beforeEdit(doc)) : undefined;
  const read: { at: { map: LoroMap; key: string }; prior?: { map: LoroMap; key: string }; doubles: boolean }[] = [];
  for (const [i, { path, key, value, clears, doubles }] of values.entries()) {
    const map = containerAt(doc, path);
    if (map instanceof LoroMap && isContainer(track(map.get(key)))) throw new FixError("verifyFailed");
    if (!(map instanceof LoroMap)) continue;
    // A field cleared holds null, its key kept, as ProPresenter keeps a field that holds nothing: never taken out of its map.
    if (clears && value === null) {
      if (map.get(key) !== null) throw new FixError("verifyFailed");
      continue;
    }
    const prior = was && containerAt(was, before?.[i] ?? path);
    const held = prior instanceof LoroMap ? track(prior.get(key)) : undefined;
    if (isContainer(held)) throw new FixError("verifyFailed");
    // A field holding doubles is read back as all doubles, whatever kinds the value it replaced held: only its shape is compared.
    if (doubles && !shapedLike(held, value)) throw new FixError("verifyFailed");
    read.push({ at: { map, key }, prior: !doubles && prior instanceof LoroMap && held !== undefined ? { map: prior, key } : undefined, doubles: doubles === true });
  }
  if (read.length === 0) return;
  try {
    const now = readValues(doc, read.map(({ at }) => at));
    const before = read.filter(({ prior }) => prior);
    const held = readValues(was!, before.map(({ prior }) => prior!));
    const then = read.map((r) => (r.prior ? held[before.indexOf(r)] : undefined));
    for (const [i, value] of now.entries()) {
      // A value its field holds as doubles, every number one whatever was there before: a colour given to a group with none.
      if (read[i].doubles ? JSON.stringify(value) !== JSON.stringify(allDoubles(unmarked(value as never))) : kindUnknown(then[i] as never, value as never)) {
        throw new FixError("verifyFailed");
      }
      if (!keepsKind(then[i] as never, value as never)) throw new FixError("verifyFailed");
    }
  } catch (e) {
    // A value holding both kinds of number, which no value ProPresenter writes does.
    throw e instanceof FixError ? new FixError("verifyFailed") : e;
  }
}

/** The document as it was before the edit it was read back with: the edit's one new peer's first change's dependencies. */
function beforeEdit(doc: LoroDoc): LoroDoc {
  const head = doc.frontiers();
  if (head.length !== 1) throw new FixError("verifyFailed");
  return doc.forkAt(doc.getChangeAt({ peer: head[0].peer, counter: 0 }).deps);
}

/**
 * Guard 4's half for copies, which the JSON cannot see: every copy, read
 * back, holds what its original holds as the plan has it copied, renamed
 * and set, in containers of the same kinds, a plain value wherever that
 * holds one, and every number of the same kind, integer or double. Throws
 * `FixError("verifyFailed")` otherwise, or `newContainer` for an original
 * whose kinds cannot be told.
 */
export function checkCopies(doc: LoroDoc, ops: readonly StructureOp[]): void {
  checkPuts(doc, ops);
  const copies = ops.filter(isCopy) as CopyOp[];
  if (copies.length === 0) return;
  const pairs = copies.map((op): [LoroMap, LoroMap] => {
    const original = originalOf(doc, op, true) ?? fail("verifyFailed");
    if (op.op === "copyMap") {
      // Into a list, found by the uuid it was given: an item taken out of the list after it moves it.
      return [mapAt(doc, [...op.to, op.key], op.renames[0]?.[1]) ?? fail("verifyFailed"), original];
    }
    const tree = containerAt(doc, [op.tree ?? PLACEMENTS]) as LoroTree;
    const uuid = renamed(original.get("uuid"), op.renames);
    const found = tree
      .getNodes()
      .map(track)
      .filter((n) => !tree.isNodeDeleted(n.id) && n.id !== op.node && track(n.data).get("uuid") === uuid);
    return [found.length === 1 ? track(found[0].data) : fail("verifyFailed"), original];
  });
  const kinds = readKinds(doc, pairs.flat());
  for (const [i, op] of copies.entries()) {
    const sets = op.sets ?? [];
    // Every value set of the kind its original's was, read back against the original rather than the plan.
    if (!setsKeepKinds(kinds[2 * i + 1], kinds[2 * i], sets)) throw new FixError("verifyFailed");
    if (typedSpelling(kinds[2 * i]) !== typedSpelling(prepared(kinds[2 * i + 1], op.renames, sets))) throw new FixError("verifyFailed");
  }
}

/**
 * Guard 4's half for puts, which the JSON cannot see: what each put, read
 * back, holds exactly what it was to, in containers of the same kinds, a
 * plain value where it put one, and every number of the same kind. Throws
 * `FixError("verifyFailed")` otherwise. A put into a list is read where it
 * was put: no op after it in the same edit moves what a list holds.
 */
function checkPuts(doc: LoroDoc, ops: readonly StructureOp[]): void {
  checkNodePuts(doc, ops);
  const puts = ops.filter((op): op is PutOp => op.op === "put");
  if (puts.length === 0) return;
  const read = puts.map((op) => {
    if (op.node.type === "Value") {
      const map = containerAt(doc, op.path);
      return map ?? fail("verifyFailed");
    }
    return containerAt(doc, [...op.path, op.key]) ?? fail("verifyFailed");
  });
  const kinds = readKinds(doc, read);
  for (const [i, op] of puts.entries()) {
    const got = op.node.type === "Value" ? (kinds[i].type === "Map" ? kinds[i].value[String(op.key)] : Array.isArray(kinds[i].value) ? kinds[i].value[Number(op.key)] : undefined) : kinds[i];
    if (!got || typedSpelling(got) !== typedSpelling(op.node)) throw new FixError("verifyFailed");
  }
}

/**
 * Guard 4's half for a node put in from another document, which the JSON cannot
 * see: the one node holding the uuid it was given holds exactly the map put in,
 * renamed, every container and number of the same kind, sharing no uuid with
 * it but those naming something else (`ownedInMap()`), and none of its own
 * anywhere else in the document (`uuidsIn()`). Throws `verifyFailed`.
 */
function checkNodePuts(doc: LoroDoc, ops: readonly StructureOp[]): void {
  const puts = ops.filter((op): op is Extract<StructureOp, { op: "putNode" }> => op.op === "putNode");
  if (puts.length === 0) return;
  const read = puts.map((op) => {
    const want = prepared(op.node, op.renames, op.sets);
    const uuid = want.type === "Map" ? (want.value as Record<string, TypedNode>).uuid?.value : undefined;
    const tree = containerAt(doc, [op.tree ?? PLACEMENTS]);
    if (typeof uuid !== "string" || !(tree instanceof LoroTree)) throw new FixError("verifyFailed");
    const found = tree.getNodes().map(track).filter((n) => !tree.isNodeDeleted(n.id) && track(n.data).get("uuid") === uuid);
    return { op, uuid, want, map: found.length === 1 ? track(found[0].data) : fail("verifyFailed"), source: ownedInMap(plainOf(op.node)) };
  });
  const kinds = readKinds(doc, read.map(({ map }) => map));
  const root = (doc.toJSON() as { root?: unknown }).root;
  for (const [i, { op, uuid, want, source }] of read.entries()) {
    const elsewhere = uuidsIn(root, uuid);
    if (!setsKeepKinds(op.node, kinds[i], op.sets ?? []) || typedSpelling(kinds[i]) !== typedSpelling(want)) throw new FixError("verifyFailed");
    if ([...ownedInMap(plainOf(kinds[i]))].some((u) => source.has(u) || elsewhere.has(u))) throw new FixError("verifyFailed");
  }
}

/**
 * Guard 4 on an edited document, decoded afresh: `checkDatabaseEdit()` on
 * its JSON, given the document's `root` as it was (`before`); every value
 * set a plain value (`checkValues`); every copy made as its original, every
 * number of the same kind (`checkCopies`). Throws `FixError("verifyFailed")`.
 */
export function checkEdited(doc: LoroDoc, before: unknown, edit: DatabaseEdit, edits: readonly Edit[]): void {
  checkDatabaseEdit(before, (doc.toJSON() as { root?: unknown }).root, edit, edits);
  scoped(() => {
    checkValues(doc, edit.values);
    checkCopies(doc, edit.ops);
  });
}

/** Where a presentation keeps its groups and slides: the tree a tree op is in unless it names another (the playlists). */
const PLACEMENTS = "cue_group_placements";

/** The tree at `key` of the document's `root`, a presentation's groups and slides unless another is named, and a node of it by id. */
export function treeOf(doc: LoroDoc, key = PLACEMENTS): { tree: LoroTree; node: (id: string) => LoroTreeNode } {
  const tree = containerAt(doc, [key]);
  if (!(tree instanceof LoroTree)) throw new FixError("documentShape");
  return {
    tree,
    node: (id) => {
      const found = track(tree.getNodeByID(id as TreeID));
      if (!found || tree.isNodeDeleted(id as TreeID)) throw new FixError("documentShape");
      return found;
    },
  };
}

/** What a plain value holds at `keys`, read through its objects; undefined where a step is not one. */
const valueAtKeys = (value: unknown, keys: readonly string[]): unknown => keys.reduce<unknown>((v, key) => (isObject(v) ? (v as Record<string, unknown>)[key] : undefined), value);

function structureOp(doc: LoroDoc, op: StructureOp): void {
  switch (op.op) {
    case "moveNode": {
      const { node } = treeOf(doc, op.tree);
      if (op.before !== undefined) node(op.node).moveBefore(node(op.before));
      else node(op.node).move(node(op.parent));
      return;
    }
    case "deleteNode": {
      const { tree, node } = treeOf(doc, op.tree);
      if ((node(op.node).children() ?? []).map(track).length > 0) throw new FixError("documentShape");
      tree.delete(op.node as TreeID);
      return;
    }
    case "emptyList": {
      const map = containerAt(doc, op.path);
      const list = map instanceof LoroMap ? track(map.get(op.key)) : undefined;
      if (!(list instanceof LoroList || list instanceof LoroMovableList) || list.length !== op.count) throw new FixError("documentShape");
      list.delete(0, op.count);
      return;
    }
    case "deleteEntry": {
      const map = containerAt(doc, op.path);
      if (!(map instanceof LoroMap) || track(map.get(op.key)) === undefined) throw new FixError("documentShape");
      map.delete(op.key);
      return;
    }
    case "deleteItem": {
      const map = containerAt(doc, op.path);
      const list = map instanceof LoroMap ? track(map.get(op.key)) : undefined;
      if (!(list instanceof LoroList || list instanceof LoroMovableList)) throw new FixError("documentShape");
      const at = itemsOwning(list, op.uuid);
      if (at.length !== 1) throw new FixError("documentShape");
      list.delete(at[0], 1);
      return;
    }
    case "deleteHolding": {
      const map = containerAt(doc, op.path);
      const list = map instanceof LoroMap ? track(map.get(op.key)) : undefined;
      if (!(list instanceof LoroList || list instanceof LoroMovableList)) throw new FixError("documentShape");
      // Each item a map holding a plain value under the first key, never a container, read on through the rest.
      const at: number[] = [];
      for (let p = 0; p < list.length; p++) {
        const item = track(list.get(p));
        const first = item instanceof LoroMap ? track(item.get(op.holding[0])) : undefined;
        if (!isContainer(first) && valueAtKeys(first, op.holding.slice(1)) === op.value) at.push(p);
      }
      if (at.length !== 1) throw new FixError("documentShape");
      list.delete(at[0], 1);
      return;
    }
    case "deleteUuids": {
      const map = containerAt(doc, op.path);
      const list = map instanceof LoroMap ? track(map.get(op.key)) : undefined;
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
