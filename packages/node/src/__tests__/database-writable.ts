import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { LoroDoc, LoroMap, LoroMovableList, LoroTree, type LoroTreeNode } from "loro-crdt/base64";
import { decodeRtf, extractLines } from "@presenter-garage/core/lib/rtf";
import { syntheticTextPresentation } from "@presenter-garage/core/lib/__tests__/synthetic";
import { isDoubleField, workspacePresentation } from "@presenter-garage/core/lib/__tests__/database-fixtures";
import { encodeVersionVector } from "@presenter-garage/core/lib/database-edit";
import { DOUBLE, jsonText } from "../loro-kinds";
import { REGISTRY } from "../database";
import { VERIFIED_SCHEMA_VERSION } from "../database-write";
import { sqlite, storeOf } from "./database-db";

/**
 * A ProPresenter 22 workspace that can be written to, built for a test as a
 * real one was seen to be: a registry in the folder above it, a store in WAL
 * mode at `user_version` 9, and each document a Loro snapshot made of nested
 * containers, with its real hash and version vector beside it, every number
 * Loro's integer or its double as the message's field is one or the other.
 * No real workspace data: the documents are the synthetic presentation.
 *
 * `database-db.ts` builds the simpler kind the read path needs, whose
 * snapshots hold one value each and whose bookkeeping is made up.
 */

/**
 * A store's columns, as ProPresenter 22.0.1 makes them, in its order, with
 * the constraint a wrong `byte_count` meets. Held to the list in
 * docs/propresenter-22-workspaces.md by a test.
 */
export const SCHEMA = `CREATE TABLE workspace_streams (
  document_id BLOB NOT NULL, scope INTEGER NOT NULL, location_type INTEGER NOT NULL, kind TEXT NOT NULL,
  core_path TEXT, availability INTEGER NOT NULL, snapshot BLOB, version_vector BLOB, sha256 BLOB,
  byte_count INTEGER NOT NULL CHECK (snapshot IS NULL OR byte_count = length(snapshot)),
  updated_at_ms INTEGER NOT NULL,
  last_shared_version_vector BLOB, last_shared_version_vector_absence_reason INTEGER,
  core_path_key TEXT,
  PRIMARY KEY(document_id, scope))`;

export const REGISTRY_SCHEMA = `CREATE TABLE workspaces (
  local_uuid TEXT PRIMARY KEY NOT NULL, root_path TEXT NOT NULL UNIQUE, display_name TEXT NOT NULL,
  cloud_uuid TEXT UNIQUE, schema_version TEXT NOT NULL, availability TEXT NOT NULL);
  CREATE TABLE meta (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);`;

export const UUID = "1ca74a0b-0000-4000-8000-000000000001";
export const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest();
type Json = any;

/**
 * Messages ProPresenter 22 keeps as one plain value rather than a map of
 * their own: every key that held a plain object anywhere in the 474
 * presentations of a real workspace. `color` is a map in one place, the
 * oneof member of an effect's variable, which no fixture holds.
 */
const PLAIN = new Set([
  "background_color",
  "bounds",
  "chapter_range",
  "chord_chart",
  "color",
  "custom_image_bounds",
  "font",
  "local_url",
  "natural_size",
  "point",
  "q0",
  "q1",
  "range",
  "shape",
  "size",
  "strikethrough_color",
  "stroke_color",
  "text_solid_fill",
  "underline_color",
  "verse_range",
]);

/** Each value a document is filled with that holds a double, marked, by its container's id and key. */
type Doubles = Map<string, Map<string | number, Json>>;

/** A value with every number of a `double` or `float` field marked a double, as `isDoubleField()` says which. */
function marked(value: Json, double = false): Json {
  if (typeof value === "number") return double ? { [DOUBLE]: value } : value;
  if (Array.isArray(value)) return value.map((v) => marked(v, double));
  if (!value || typeof value !== "object" || ArrayBuffer.isView(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, marked(v, isDoubleField(value, k))]));
}

const holdsDouble = (v: Json): boolean => !!v && typeof v === "object" && (DOUBLE in v || Object.values(v).some(holdsDouble));

/**
 * Fill a Loro map as ProPresenter does: every message and list a container
 * of its own, except those in `PLAIN`, and a presentation's groups and
 * slides a tree, as its JSON shows them to be. Each value holding a double
 * is noted in `doubles`, to be written as one.
 */
function fill(map: LoroMap, value: Record<string, Json>, doubles: Doubles): void {
  for (const [key, v] of Object.entries(value)) {
    // A presentation's groups and slides, and a playlist library's playlists and entries: each a tree.
    if ((key === "cue_group_placements" || key === "playlists") && Array.isArray(v)) {
      const tree = map.setContainer(key, new LoroTree());
      tree.enableFractionalIndex(0);
      fillTree(tree, v, doubles);
    } else if (Array.isArray(v) && !PLAIN.has(key)) fillList(map.setContainer(key, new LoroMovableList()), v, doubles);
    else if (v && typeof v === "object" && !ArrayBuffer.isView(v) && !PLAIN.has(key)) fill(map.setContainer(key, new LoroMap()), v, doubles);
    else {
      map.set(key, v);
      const typed = marked(v, isDoubleField(value, key));
      if (holdsDouble(typed)) doubles.set(map.id, (doubles.get(map.id) ?? new Map()).set(key, typed));
    }
  }
}

/** Tree nodes as `toJSON()` gives them, each node's `meta` its own map. */
function fillTree(tree: LoroTree, nodes: Json[], doubles: Doubles, parent?: LoroTreeNode): void {
  for (const node of nodes) {
    const created = parent ? parent.createNode() : tree.createNode();
    fill(created.data, node.meta ?? {}, doubles);
    fillTree(tree, node.children ?? [], doubles, created);
  }
}

function fillList(list: LoroMovableList, values: Json[], doubles: Doubles): void {
  for (const [i, v] of values.entries()) {
    if (v && typeof v === "object" && !ArrayBuffer.isView(v)) fill(list.insertContainer(i, new LoroMap()), v, doubles);
    else list.insert(i, v);
  }
}

/**
 * A document holding `root`, made as its JSON shows it and then written
 * again through Loro's JSON form, which writes a double as one: Loro's
 * JavaScript API writes every whole number as an integer.
 */
export function documentOf(root: Json): LoroDoc {
  const doc = new LoroDoc();
  doc.setPeerId(1);
  const doubles: Doubles = new Map();
  fill(doc.getMap("root"), root, doubles);
  doc.commit();
  // The bytes are the one thing Loro's JSON form cannot hold: set after it, by the same peer.
  const bytes: [string, string, Uint8Array][] = [];
  const json = doc.exportJsonUpdates(undefined, undefined, false);
  for (const change of json.changes) {
    for (const op of change.ops) {
      const content = op.content as { type: string; key?: string; value?: unknown };
      const map = doc.getContainerById(op.container);
      const value = content.type === "insert" && content.key !== undefined && map instanceof LoroMap ? map.get(content.key) : undefined;
      if (ArrayBuffer.isView(value)) {
        bytes.push([op.container, content.key!, value as Uint8Array]);
        content.value = null;
      }
    }
  }
  doc.free();
  const typed = new LoroDoc();
  typed.importJsonUpdates(jsonText(json, (cid, at) => doubles.get(cid)?.get(at)));
  typed.setPeerId(1);
  for (const [cid, key, value] of bytes) (typed.getContainerById(cid as never) as LoroMap).set(key, value);
  typed.commit();
  return typed;
}

function snapshotOf(root: Json): { snapshot: Uint8Array; vv: Uint8Array } {
  const doc = documentOf(root);
  const out = { snapshot: doc.export({ mode: "snapshot" }), vv: encodeVersionVector(doc.version().toJSON()) };
  doc.free();
  return out;
}

/**
 * The synthetic presentation as a workspace document, with an All Caps range
 * on each line of every box, as most real boxes have, or the ranges given:
 * All Caps too unless they say which attribute they are.
 */
export function presentationRoot(ranges?: (lines: string[]) => { start: number; end: number; attribute?: Json }[]): Json {
  const root = workspacePresentation(syntheticTextPresentation());
  // Every text element, found by what it holds rather than by the walk the
  // code under test makes, so a wrong walk there cannot hide in the fixture.
  const texts: Json[] = [];
  const visit = (value: Json): void => {
    if (!value || typeof value !== "object" || ArrayBuffer.isView(value)) return;
    if (ArrayBuffer.isView(value.rtf_data)) texts.push(value);
    else Object.values(value).forEach(visit);
  };
  visit(root.cues);
  for (const text of texts) {
    const lines = extractLines(decodeRtf(text.rtf_data)).map((line) => line.text);
    let at = 0;
    const perLine = (): { start: number; end: number; attribute?: Json }[] =>
      lines.map((t) => {
        const range = { start: at, end: at + t.length };
        at += t.length + 1;
        return range;
      });
    text.attributes = {
      custom_attributes: (ranges ? ranges(lines) : perLine()).map(({ attribute, ...range }) => ({
        Attribute: attribute ?? { __tag: "capitalization", capitalization: 1 },
        range,
      })),
    };
  }
  return root;
}

/** A workspace at `<tmp>/Workspaces/<UUID>`, listed in a registry beside it. Returns its folder. */
export function createWritableWorkspace(
  tmp: string,
  { cloud = false, schema = VERIFIED_SCHEMA_VERSION, userVersion = 9 } = {}
): string {
  const root = path.join(tmp, "Workspaces", UUID);
  fs.mkdirSync(path.join(root, "DocumentStore"), { recursive: true });
  fs.mkdirSync(path.join(root, "Libraries", "Default"), { recursive: true });
  const registry = new sqlite!.DatabaseSync(path.join(tmp, "Workspaces", REGISTRY));
  registry.exec(REGISTRY_SCHEMA);
  registry
    .prepare("INSERT INTO workspaces VALUES (?, ?, ?, ?, ?, 'local')")
    .run(UUID, root, "Church", cloud ? "cloud-1" : null, schema);
  registry.close();
  const db = new sqlite!.DatabaseSync(storeOf(root));
  db.exec("PRAGMA journal_mode = WAL");
  db.exec(`PRAGMA user_version = ${userVersion}`);
  db.exec(SCHEMA);
  db.close();
  return root;
}

let nextId = 1;

/**
 * Store a presentation as `Libraries/Default/<name>.pro`, with its real hash
 * and version vector. Returns its id. Its `last_shared_version_vector` and
 * `last_shared_version_vector_absence_reason` are a local workspace's, `NULL` and 2, unless
 * given: `"synced"` for the version vector itself, as a Cloud document all
 * of whose changes Cloud has confirmed.
 */
export function putPresentation(
  root: string,
  name: string,
  json: Json,
  {
    versionVector,
    lastShared = null,
    absenceReason = lastShared === null ? 2 : null,
    library = "Default",
  }: { versionVector?: Uint8Array; lastShared?: Uint8Array | "synced" | null; absenceReason?: number | null; library?: string } = {}
): Uint8Array {
  return putStream(root, "Presentation", `${library}/${name}`, json, { versionVector, lastShared, absenceReason });
}

/** Store a configuration document -- `Groups`, `Macros` -- as ProPresenter keeps one: no path of its own. Returns its id. */
export function putConfiguration(root: string, kind: "Groups" | "Macros", json: Json): Uint8Array {
  return putStream(root, kind, null, json, { lastShared: null, absenceReason: 2 });
}

/** Store a theme as `Themes/<name>/Theme`, as ProPresenter keeps one. Returns its id. */
export function putTheme(root: string, name: string, json: Json): Uint8Array {
  return putStream(root, "Theme", `${name}/Theme`, json, { lastShared: null, absenceReason: 2 });
}

/** Store the presentation playlists, as ProPresenter keeps them: no path of their own. Returns their id. */
export function putPlaylistLibrary(root: string, json: Json, { lastShared = null as Uint8Array | "synced" | null } = {}): Uint8Array {
  return putStream(root, "PlaylistLibrary", null, json, { lastShared, absenceReason: lastShared === null ? 2 : null });
}

/** Store the media bin, as ProPresenter keeps it: no path of its own. Returns its id. */
export function putMediaBin(root: string, json: Json): Uint8Array {
  return putStream(root, "PlaylistMedia", null, json, { lastShared: null, absenceReason: 2 });
}

/** Change the stored media bin as ProPresenter does, outside the write path: its row's snapshot, hash and version vector replaced by `json`'s. */
export function replaceMediaBin(root: string, json: Json): void {
  const { snapshot, vv } = snapshotOf(json);
  const db = new sqlite!.DatabaseSync(storeOf(root));
  db.prepare("UPDATE workspace_streams SET snapshot = ?, version_vector = ?, sha256 = ?, byte_count = ? WHERE kind = 'PlaylistMedia'").run(snapshot, vv, sha(snapshot), snapshot.length);
  db.close();
}

/** Put another presentation in a stored one's row, as ProPresenter would were it replaced at its path: the same document, by id, holding `json`. */
export function replacePresentation(root: string, corePath: string, json: Json): void {
  const { snapshot, vv } = snapshotOf(json);
  const db = new sqlite!.DatabaseSync(storeOf(root));
  db.prepare("UPDATE workspace_streams SET snapshot = ?, version_vector = ?, sha256 = ?, byte_count = ? WHERE kind = 'Presentation' AND core_path = ?").run(
    snapshot,
    vv,
    sha(snapshot),
    snapshot.length,
    corePath
  );
  db.close();
}

/** The media bin entry `mediaBin()` holds, by uuid, and the file it plays. */
export const DAWN = {
  uuid: "EEEEEEEE-0000-4000-8000-000000000001",
  cue: "EEEEEEEE-0000-4000-8000-000000000002",
  action: "EEEEEEEE-0000-4000-8000-000000000003",
  element: "EEEEEEEE-0000-4000-8000-000000000004",
  url: "file:///Users/me/Movies/Dawn%2001.mov",
  // ProContent's, lower case as it gives them.
  item: "eeeeeeee-0000-4000-8000-000000000006",
};

/** The one entry of a `mediaBin()`'s playlist, its map as the document holds it. */
export const mediaEntryOf = (root: Json): Json => root.playlists[0].children[0].children[0].meta;

/**
 * A media bin as a ProPresenter 22 `PlaylistMedia` snapshot holds one: a
 * playlist "Backgrounds" with one video, its file where ProPresenter 22 keeps
 * it, under `source`, beside a `provider`, which the conversion to the old
 * message drops; `name` the entry's, and its cue's and action's uuids as
 * given, an action's none where `null`, and its file `url`.
 */
export function mediaBin(name = "Dawn 01", { cue = DAWN.cue, action = DAWN.action as string | null, url = DAWN.url } = {}): Json {
  const node = (id: string, parent: string | null, meta: Json, children: Json[] = []) => ({ id, parent, index: 0, fractional_index: "80", meta, children });
  const element = {
    uuid: DAWN.element,
    // Names the file in ProPresenter 22's media store, as every entry holding it does: a copy names it too.
    asset_id: "EEEEEEEE-0000-5000-8000-000000000005",
    TypeProperties: { __tag: "video", video: { source: { SourceType: { __tag: "file", file: { url: { absolute_string: url } } } }, frame_rate: 29.97 } },
    // As ProPresenter 22 keeps a ProContent download's: `item_id` names the item in the catalogue, the same in every entry that holds it.
    provider: { parent_id: null, rendition_id: null, provider: "procontent", item_id: DAWN.item, content_version: null },
  };
  // A label colour no 32-bit float holds exactly, as a Loro double holds it.
  const act = { ...(action !== null && { uuid: action }), name, type: 2, label: { text: "Dawn", color: { red: 0.2, green: 0.4, blue: 0.6, alpha: 1 } }, ActionTypeData: { __tag: "media", media: { element } } };
  const entry = { uuid: DAWN.uuid, name, Kind: { __tag: "item", item: { ItemType: { __tag: "cue", cue: { uuid: cue, name, actions: [act] } } } } };
  return {
    type: 2,
    playlists: [
      node("1@9", null, { uuid: "EEEEEEEE-0000-4000-8000-000000000010", name: "", Kind: { __tag: "group", group: {} } }, [
        node("2@9", "1@9", { uuid: "EEEEEEEE-0000-4000-8000-000000000011", name: "Backgrounds", Kind: { __tag: "playlist", playlist: {} } }, [node("3@9", "2@9", entry)]),
      ]),
    ],
    live_video_playlist_nodes: [],
  };
}

function putStream(
  root: string,
  kind: string,
  corePath: string | null,
  json: Json,
  { versionVector, lastShared, absenceReason }: { versionVector?: Uint8Array; lastShared: Uint8Array | "synced" | null; absenceReason: number | null }
): Uint8Array {
  const { snapshot, vv } = snapshotOf(json);
  const id = new Uint8Array(16);
  new DataView(id.buffer).setUint32(12, nextId++);
  const db = new sqlite!.DatabaseSync(storeOf(root));
  db.prepare(
    "INSERT INTO workspace_streams (document_id, scope, location_type, kind, core_path, availability, snapshot, " +
      "version_vector, sha256, byte_count, updated_at_ms, core_path_key, last_shared_version_vector, " +
      "last_shared_version_vector_absence_reason) VALUES (?, 0, 1, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?)"
  ).run(
    id,
    kind,
    corePath,
    snapshot,
    versionVector ?? vv,
    sha(snapshot),
    snapshot.length,
    1_700_000_000_000,
    corePath?.toLowerCase() ?? null,
    lastShared === "synced" ? (versionVector ?? vv) : lastShared,
    absenceReason
  );
  db.close();
  return id;
}


/**
 * Change a stored presentation as ProPresenter does, outside the write
 * path: `edit` sets what it likes on the document, committed as one change
 * by `peer` at `at` (seconds), and the row's snapshot, hash and version
 * vector replaced to match.
 */
export function editStored(root: string, name: string, edit: (doc: LoroDoc) => void, peer = 8605992135545059269n, at = 1_765_000_000): void {
  const db = new sqlite!.DatabaseSync(storeOf(root));
  try {
    const where = "WHERE kind = 'Presentation' AND core_path = ?";
    const row = db.prepare(`SELECT snapshot FROM workspace_streams ${where}`).get(`Default/${name}`) as { snapshot: Uint8Array };
    const doc = new LoroDoc();
    doc.import(row.snapshot);
    doc.setPeerId(peer);
    edit(doc);
    doc.commit({ timestamp: at });
    const snapshot = doc.export({ mode: "snapshot" });
    const vv = encodeVersionVector(doc.version().toJSON());
    doc.free();
    db.prepare(`UPDATE workspace_streams SET snapshot = ?, version_vector = ?, sha256 = ?, byte_count = ? ${where}`).run(
      snapshot,
      vv,
      sha(snapshot),
      snapshot.length,
      `Default/${name}`
    );
  } finally {
    db.close();
  }
}

/** A library list item's `url`, as ProPresenter 22.0.1 keeps one: a plain value, its path the old layout's. */
export const libraryUrl = (corePath: string) => ({
  RelativeFilePath: { local: { root: 10, path: `Libraries/${corePath}.pro` }, __tag: "local" },
  Storage: null,
  platform: 0,
});

/**
 * Store the library list (`LibraryData`), as ProPresenter keeps it: one
 * library a map in a movable list, each holding its items, one map a
 * presentation holding a plain `url`, by `libraries`' paths, `<library>/<name>`.
 * `edit`, where given, changes the list before it is stored, as no list
 * ProPresenter keeps would be. Returns its id.
 */
export function putLibraryData(root: string, libraries: Record<string, string[]>, edit?: (doc: LoroDoc) => void): Uint8Array {
  const doc = new LoroDoc();
  doc.setPeerId(1);
  const children = doc.getMap("root").setContainer("rootLibrary", new LoroMap()).setContainer("ChildType", new LoroMap());
  children.set("__tag", "libraryChildren");
  const list = children.setContainer("libraryChildren", new LoroMap()).setContainer("libraries", new LoroMovableList());
  for (const [name, paths] of Object.entries(libraries)) {
    const library = list.pushContainer(new LoroMap());
    const type = library.setContainer("ChildType", new LoroMap());
    type.set("__tag", "libraryItems");
    const items = type.setContainer("libraryItems", new LoroMap()).setContainer("items", new LoroMovableList());
    for (const p of paths) items.pushContainer(new LoroMap()).set("url", libraryUrl(p));
    // A library's own path has no extension, as ProPresenter 22.0.1 keeps it.
    library.set("url", {
      RelativeFilePath: { local: { root: 10, path: `Libraries/${name}` }, __tag: "local" },
      Storage: { __tag: "absolute_string", absolute_string: `file:///Users/me/Documents/ProPresenter/Libraries/${name}` },
      platform: 1,
    });
  }
  edit?.(doc);
  doc.commit();
  const snapshot = doc.export({ mode: "snapshot" });
  const vv = encodeVersionVector(doc.version().toJSON());
  doc.free();
  const id = new Uint8Array(16);
  new DataView(id.buffer).setUint32(12, nextId++);
  const db = new sqlite!.DatabaseSync(storeOf(root));
  db.prepare(
    "INSERT INTO workspace_streams (document_id, scope, location_type, kind, core_path, availability, snapshot, version_vector, sha256, byte_count, " +
      "updated_at_ms, core_path_key, last_shared_version_vector, last_shared_version_vector_absence_reason) VALUES (?, 0, 1, 'LibraryData', NULL, 0, ?, ?, ?, ?, ?, NULL, NULL, 2)"
  ).run(id, snapshot, vv, sha(snapshot), snapshot.length, 1_700_000_000_000);
  db.close();
  return id;
}

/** The library list as stored: each library's item paths, in order. */
export function libraryPaths(root: string): string[][] {
  const db = new sqlite!.DatabaseSync(storeOf(root));
  const row = db.prepare("SELECT snapshot FROM workspace_streams WHERE kind = 'LibraryData'").get() as { snapshot: Uint8Array };
  db.close();
  const doc = new LoroDoc();
  doc.import(row.snapshot);
  const json = doc.toJSON() as any;
  doc.free();
  return json.root.rootLibrary.ChildType.libraryChildren.libraries.map((library: any) =>
    library.ChildType.libraryItems.items.map((item: any) => item.url.RelativeFilePath.local.path)
  );
}
