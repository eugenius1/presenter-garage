import { canonicalObject, messageType, wireCopy, type RawDoc } from "./decode";
import { rawChildren, rawItems } from "./model";
import { ROOT } from "./playlist-change";

/**
 * A playlist document laid out for comparing: every playlist and folder by
 * its uuid, with its own fields, the playlists or the entries it holds in
 * order, and the document's other fields apart. Guard 4 compares the one a
 * write leaves with the one the ticked changes promise
 * (`expectPlaylists()`), every field of every playlist and entry, and the
 * write-time check compares the playlists a change touches with what the
 * person saw (`fingerprint()`).
 *
 * Its own walk of the tree, not `operations.ts`'s: the writer edits through
 * that, and a read-back that walked the same way would share its bugs.
 */

const Playlist = messageType("rv.data.Playlist");
const Item = messageType("rv.data.PlaylistItem");
const Document = messageType("rv.data.PlaylistDocument");

export interface ModelEntry {
  /** Upper-cased, as the model keys it. */
  uuid: string;
  /** As the document holds it, which `operations.ts` finds it by. */
  id: string;
  /** The whole entry, as comparable text. */
  json: string;
}

export interface ModelNode {
  /** Upper-cased, as the model keys it; `ROOT` for the top node. */
  uuid: string;
  /** As the document holds it, which `operations.ts` finds it by. */
  id: string;
  /** Its own fields, without what it holds, as comparable text. */
  own: string;
  name: string;
  /** The uuid of the folder holding it, or `ROOT` for the top node's own children; unset for the top node itself. */
  parent?: string;
  /** For a folder: its playlists, by uuid, in order. */
  children?: string[];
  /** For a playlist: its entries, in order. */
  items?: ModelEntry[];
  /** Linked to a Planning Center plan or a smart folder, itself. */
  linked: boolean;
}

export interface PlaylistModel {
  /** The document's fields outside the tree, as comparable text. */
  outside: string;
  /** Every node, the top one under `ROOT`. */
  nodes: Map<string, ModelNode>;
}

/** A node's own fields, what it holds and its link taken out. */
export function ownFields(node: unknown): string {
  return canonicalObject(Playlist, node, (plain) => {
    delete plain.playlists;
    delete plain.items;
    delete plain.children;
  });
}

/**
 * An entry as its wire form says it: put through its bytes first, so an entry
 * read from a ProPresenter 22 document, whose `float` fields are Loro doubles,
 * compares equal to the same entry once encoded, which rounds each to 32 bits.
 */
export const entryJson = (item: unknown) => canonicalObject(Item, wireCopy(Item, item));

/**
 * A playlist node's uuid as a model keys it: its own, upper-cased, since a
 * ProPresenter 22 copy keeps the case of the node it copies; or where it is
 * for one with none.
 */
const keyOf = (node: any, fallback: string): string => (node?.uuid?.string ? String(node.uuid.string).toUpperCase() : fallback);

/** The model of a decoded playlist document. Two nodes with one uuid make it unusable: throws. */
export function playlistModel(doc: RawDoc): PlaylistModel {
  const nodes = new Map<string, ModelNode>();
  const outside = canonicalObject(Document, doc, (plain) => delete plain.root_node);
  const visit = (node: any, key: string, parent: string | undefined) => {
    if (nodes.has(key)) throw new Error(`two playlists with uuid ${key}`);
    const children = node.playlists ? rawChildren(node) : undefined;
    const model: ModelNode = {
      uuid: key,
      id: node.uuid?.string || key,
      own: ownFields(node),
      name: node.name ?? "",
      ...(parent !== undefined && { parent }),
      linked: Boolean(node.pco_plan || node.smart_directory),
    };
    if (children) model.children = children.map((child: any, i: number) => keyOf(child, `${key}/${i}`));
    if (node.items) model.items = rawItems(node).map((item: any, i: number) => ({ uuid: keyOf(item, `${key}#${i}`), id: item.uuid?.string || `${key}#${i}`, json: entryJson(item) }));
    nodes.set(key, model);
    children?.forEach((child: any, i: number) => visit(child, model.children![i], key));
  };
  visit((doc as any).root_node ?? {}, ROOT, undefined);
  return { outside, nodes };
}

/**
 * One playlist as comparable text: its own fields, the names of the
 * playlists a folder holds, or every entry a playlist holds. What the
 * person saw of it, and what must still hold when a change to it is written.
 */
export function fingerprint(model: PlaylistModel, uuid: string): string | undefined {
  const node = model.nodes.get(uuid);
  if (!node) return undefined;
  const children = node.children?.map((child) => [child, model.nodes.get(child)?.name ?? ""]);
  return JSON.stringify([node.own, node.parent ?? null, children ?? null, node.items?.map((item) => item.json) ?? null]);
}

/** A copy that can be changed without changing the model it came from. */
export function cloneModel(model: PlaylistModel): PlaylistModel {
  const nodes = new Map<string, ModelNode>();
  for (const [key, node] of model.nodes) {
    nodes.set(key, { ...node, ...(node.children && { children: [...node.children] }), ...(node.items && { items: node.items.map((item) => ({ ...item })) }) });
  }
  return { outside: model.outside, nodes };
}

/**
 * The first difference between two models, said in a few words for a
 * refusal's detail, or nothing where they are the same. `lenient` names the
 * entries and playlists compared without the empty messages either holds,
 * which a ProPresenter 22 copy can keep where the planned message has none.
 */
export function modelDifference(expected: PlaylistModel, actual: PlaylistModel, lenient: ReadonlySet<string> = new Set()): string | undefined {
  if (expected.outside !== actual.outside) return "the document's own fields";
  const same = (key: string, a: string, b: string) => a === b || (lenient.has(key) && pruned(a) === pruned(b));
  for (const key of new Set([...expected.nodes.keys(), ...actual.nodes.keys()])) {
    const a = expected.nodes.get(key);
    const b = actual.nodes.get(key);
    if (!a || !b) return `playlist ${key} ${a ? "missing" : "not expected"}`;
    if (!same(key, a.own, b.own)) return `playlist ${key}'s own fields`;
    if ((a.parent ?? null) !== (b.parent ?? null)) return `playlist ${key}'s folder`;
    if (JSON.stringify(a.children ?? null) !== JSON.stringify(b.children ?? null)) return `folder ${key}'s playlists`;
    if ((a.items === undefined) !== (b.items === undefined)) return `playlist ${key}'s kind`;
    const ai = a.items ?? [];
    const bi = b.items ?? [];
    if (ai.length !== bi.length) return `playlist ${key}'s entries`;
    for (const [i, item] of ai.entries()) {
      if (item.uuid !== bi[i].uuid || !same(item.uuid, item.json, bi[i].json)) return `playlist ${key}'s entry ${i}`;
    }
  }
  return undefined;
}

/** Every field the schema gives a uuid, by name: the only fields whose case a comparison folds. */
const UUID_FIELDS: ReadonlySet<string> = (() => {
  const names = new Set<string>();
  const walk = (ns: any) => {
    for (const nested of ns.nestedArray ?? []) {
      for (const field of nested.fieldsArray ?? []) {
        field.resolve();
        if (field.resolvedType?.fullName === ".rv.data.UUID") names.add(field.name);
      }
      walk(nested);
    }
  };
  walk(Document.root);
  return names;
})();

/**
 * A value with every uuid in one case, and nothing else changed: a name or
 * any other text that only looks like a uuid is compared as it is. A uuid is
 * a bare string, as a snapshot holds it, or a `{ string }`, as a message
 * does, in a field the schema types as one.
 */
export function foldUuids(v: unknown, key?: string): unknown {
  const uuid = key !== undefined && UUID_FIELDS.has(key);
  if (typeof v === "string") return uuid ? v.toUpperCase() : v;
  if (Array.isArray(v)) return v.map((x) => foldUuids(x, key));
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, uuid && k === "string" && typeof x === "string" ? x.toUpperCase() : foldUuids(x, k)]));
  }
  return v;
}

/** Comparable text without its empty objects and lists, at any depth, and every uuid in one case. */
function pruned(text: string): string {
  const prune = (v: unknown): unknown => {
    if (Array.isArray(v)) {
      const kept = v.map(prune).filter((x) => x !== undefined);
      return kept.length > 0 ? kept : undefined;
    }
    if (v && typeof v === "object") {
      const kept = Object.entries(v).flatMap(([k, x]) => {
        const p = prune(x);
        return p === undefined ? [] : [[k, p] as const];
      });
      return kept.length > 0 ? Object.fromEntries(kept) : undefined;
    }
    return v;
  };
  return JSON.stringify(prune(foldUuids(JSON.parse(text))) ?? null);
}

/** Whether a playlist, or a folder above it, is linked to a Planning Center plan or a smart folder. */
export function linkedAbove(model: PlaylistModel, uuid: string): boolean {
  for (let node = model.nodes.get(uuid); node; node = node.parent !== undefined ? model.nodes.get(node.parent) : undefined) {
    if (node.linked) return true;
  }
  return false;
}
