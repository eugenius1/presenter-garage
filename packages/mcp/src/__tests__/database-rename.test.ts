import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { LoroDoc, LoroMap, LoroMovableList } from "loro-crdt/base64";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ElicitRequestSchema, type ElicitRequest, type ElicitResult } from "@modelcontextprotocol/sdk/types.js";
import { playlistDocumentFromDatabase } from "@presenter-garage/core/lib/database";
import { workspacePlaylists } from "@presenter-garage/core/lib/__tests__/database-fixtures";
import { sqlite, storeOf } from "@presenter-garage/node/__tests__/database-db";
import { createWritableWorkspace, libraryPaths, presentationRoot, putLibraryData, putPlaylistLibrary, putPresentation, replacePresentation } from "@presenter-garage/node/__tests__/database-writable";
import { writePlaylists } from "@presenter-garage/node/__tests__/songs";
import { REGISTRY } from "@presenter-garage/node/database";
import { pathFormOf } from "@presenter-garage/node/renames";
import { connect } from "./connect";

/**
 * Renaming a presentation of a ProPresenter 22 workspace through the MCP
 * server (#177), or moving it to another library (#186): its row's path,
 * the library list's item and every playlist entry playing it, written
 * together in one transaction under the store's lock, the document itself
 * left as it is, as ProPresenter 22 leaves it. Synthetic workspaces only.
 */

let dir: string;
let root: string;
let asked: ElicitRequest[];
let reply: (request: ElicitRequest) => ElicitResult;
const clients: { close(): Promise<void> }[] = [];

type Form = { message: string; requestedSchema: { properties: Record<string, { title: string; description: string }> } };
const form = (request: ElicitRequest) => request.params as unknown as Form;
const tickAll = (request: ElicitRequest): ElicitResult => ({
  action: "accept",
  content: Object.fromEntries(Object.keys(form(request).requestedSchema.properties).map((k) => [k, true])),
});

/** The playlists as a `.pro` folder's, made into the workspace's playlist library: each entry by its path from ProPresenter's folder. */
function putPlaylists(playlists: Record<string, string[]>) {
  const show = fs.mkdtempSync(path.join(dir, "show-"));
  writePlaylists(show, Object.fromEntries(Object.entries(playlists).map(([name, songs]) => [name, songs.map((song) => ({ path: song }))])));
  putPlaylistLibrary(root, workspacePlaylists(new Uint8Array(fs.readFileSync(path.join(show, "Playlists", "Library")))));
}

/** Every song entry's URL in the playlist library as stored, in the form its nodes hold it. */
function storedUrls(): any[] {
  const db = new sqlite!.DatabaseSync(storeOf(root), { readOnly: true });
  const row = db.prepare("SELECT snapshot FROM workspace_streams WHERE kind = 'PlaylistLibrary'").get() as { snapshot: Uint8Array };
  db.close();
  const doc = new LoroDoc();
  doc.import(row.snapshot);
  const urls: any[] = [];
  const walk = (v: any): void => {
    if (v === null || typeof v !== "object") return;
    if (v.document_path && typeof v.document_path === "object") urls.push(v.document_path);
    Object.values(v).forEach(walk);
  };
  walk(doc.toJSON());
  doc.free();
  return urls;
}

/** Every row of the store by its kind and path, with its key and hash, as the store holds them now. */
function rows() {
  const db = new sqlite!.DatabaseSync(storeOf(root), { readOnly: true });
  const all = db.prepare("SELECT kind, core_path, core_path_key, hex(sha256) sha FROM workspace_streams ORDER BY kind, core_path").all();
  db.close();
  return all.map((row) => ({ ...row }));
}

/** The paths the workspace's playlist entries name, by playlist. */
function entryPaths(): Record<string, string[]> {
  const db = new sqlite!.DatabaseSync(storeOf(root), { readOnly: true });
  const row = db.prepare("SELECT snapshot FROM workspace_streams WHERE kind = 'PlaylistLibrary'").get() as { snapshot: Uint8Array };
  db.close();
  const doc = new LoroDoc();
  doc.import(row.snapshot);
  const message: any = playlistDocumentFromDatabase((doc.toJSON() as { root: unknown }).root).message;
  doc.free();
  return Object.fromEntries(
    message.root_node.playlists.playlists.map((p: any) => [p.name, (p.items?.items ?? []).map((item: any) => item.presentation.document_path.local.path)])
  );
}

async function server(options: { reviewsDir?: string } = {}) {
  const { client, call } = await connect(
    root,
    { backupDir: path.join(dir, "Backups"), ...(options.reviewsDir && { reviewsDir: options.reviewsDir, openUrl: async () => true }) },
    { elicitation: { form: {} } },
    (c) =>
      c.setRequestHandler(ElicitRequestSchema, (request) => {
        asked.push(request);
        return reply(request);
      })
  );
  clients.push(client);
  return call;
}

const rename = (name: string, to: string) => ({ files: [{ path: `Libraries/Default/${name}.pro`, renamePresentations: [{ name: to }] }] });
const move = (song: string, library: string) => ({ files: [{ path: `Libraries/${song}.pro`, movePresentations: [{ library }] }] });

/** Replace the library list with one holding `libraries`, as ProPresenter would have left it, but for what `edit` changes. */
function relist(libraries: Record<string, string[]>, edit?: (doc: LoroDoc) => void) {
  const db = new sqlite!.DatabaseSync(storeOf(root));
  db.prepare("DELETE FROM workspace_streams WHERE kind = 'LibraryData'").run();
  db.close();
  putLibraryData(root, libraries, edit);
}

/** The libraries of a list as `putLibraryData()` makes it, and the items of the one at `i`. */
const librariesOf = (doc: LoroDoc) =>
  (((doc.getMap("root").get("rootLibrary") as LoroMap).get("ChildType") as LoroMap).get("libraryChildren") as LoroMap).get("libraries") as LoroMovableList;
const itemsOf = (doc: LoroDoc, i: number) =>
  (((librariesOf(doc).get(i) as LoroMap).get("ChildType") as LoroMap).get("libraryItems") as LoroMap).get("items") as LoroMovableList;

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-mcp-database-rename-")));
  root = createWritableWorkspace(dir);
  putPresentation(root, "Song", presentationRoot());
  putPresentation(root, "Other", presentationRoot());
  putPresentation(root, "Hymn", presentationRoot(), { library: "Chants" });
  putLibraryData(root, { Default: ["Default/Song", "Default/Other"], Chants: ["Chants/Hymn"] });
  asked = [];
  reply = tickAll;
});

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe.skipIf(!sqlite)("renaming a presentation of a ProPresenter 22 workspace", () => {
  it("changes its row's path, its library item and its playlist entries together, and nothing of its document", async () => {
    putPlaylists({ Sunday: ["Libraries/Default/Song.pro", "Libraries/Chants/Hymn.pro"], Later: ["Libraries/Default/Song.pro"] });
    const before = rows();
    const call = await server();
    const planned = (await call("plan_edits", rename("Song", "Grace"))).json();
    expect(planned.files).toEqual([{ path: "Libraries/Default/Song.pro", changes: [{ n: 1, kind: "renamePresentation", summary: expect.stringMatching(/“Song” → “Grace”/) }] }]);
    // A workspace keeps no file: only its name there changes, nothing the document holds, and it is said so.
    expect(planned.files[0].changes[0].summary).toMatch(
      /^Presentation renamed: “Song” → “Grace”, in the same library\. Only its name in the workspace changes: nothing it holds does, as ProPresenter leaves it\./
    );
    expect(planned.files[0].changes[0].summary).not.toMatch(/file/);
    expect(planned.playlists.changes.map((c: { kind: string; follows: number }) => [c.kind, c.follows])).toEqual([
      ["followSong", 1],
      ["followSong", 1],
    ]);

    const result = (await call("apply_edits", { planId: planned.planId })).json();
    expect(Object.keys(form(asked[0]).requestedSchema.properties)).toEqual(["change1"]);
    // Each said written under the store's exclusive lock and read back as promised.
    expect(result.files).toEqual([
      expect.objectContaining({ path: "Libraries/Default/Song.pro", written: true, renamedTo: "Libraries/Default/Grace.pro", verified: "lockedAndReadBack" }),
      expect.objectContaining({ path: "Playlists/Library", written: true, verified: "lockedAndReadBack" }),
    ]);

    const after = rows();
    const song = (all: typeof after, at: string) => all.find((row) => row.kind === "Presentation" && row.core_path === at);
    expect(song(after, "Default/Grace")).toEqual({ ...song(before, "Default/Song"), core_path: "Default/Grace", core_path_key: "default/grace" });
    expect(after.filter((row) => row.kind === "Presentation" && row.core_path !== "Default/Grace")).toEqual(
      before.filter((row) => row.kind === "Presentation" && row.core_path !== "Default/Song")
    );
    expect(libraryPaths(root)).toEqual([["Libraries/Default/Grace.pro", "Libraries/Default/Other.pro"], ["Libraries/Chants/Hymn.pro"]]);
    expect(entryPaths()).toEqual({ Sunday: ["Libraries/Default/Grace.pro", "Libraries/Chants/Hymn.pro"], Later: ["Libraries/Default/Grace.pro"] });
    // Each row it changed backed up first: the library list among them, as a snapshot and its JSON.
    const saved = fs.readdirSync(result.backupFolder, { recursive: true }).map(String);
    expect(saved.filter((f) => f.endsWith("LibraryData.loro") || f.endsWith("LibraryData.json") || f.endsWith("Song.pro.loro"))).toHaveLength(3);
  });

  it("sets only the path of a followed entry's URL, keeping every field of it the conversion does not read", async () => {
    const show = fs.mkdtempSync(path.join(dir, "show-"));
    writePlaylists(show, { Sunday: [{ path: "Libraries/Default/Song.pro" }] });
    const json = workspacePlaylists(new Uint8Array(fs.readFileSync(path.join(show, "Playlists", "Library"))));
    // Two fields no schema of ours declares, as a later ProPresenter could keep: a true and a number not zero.
    const mark = (v: any): void => {
      if (v === null || typeof v !== "object") return;
      if (v.document_path && typeof v.document_path === "object") Object.assign(v.document_path, { bookmarked: true, generation: 7 });
      Object.values(v).forEach(mark);
    };
    mark(json);
    putPlaylistLibrary(root, json);
    const call = await server();
    const { planId } = (await call("plan_edits", rename("Song", "Grace"))).json();
    const result = (await call("apply_edits", { planId })).json();
    expect(result.files.map((f: { written: boolean }) => f.written)).toEqual([true, true]);
    expect(storedUrls()).toEqual([expect.objectContaining({ bookmarked: true, generation: 7, RelativeFilePath: expect.objectContaining({ local: expect.objectContaining({ path: "Libraries/Default/Grace.pro" }) }) })]);
  });

  it("marks no copy of a song whose kept copy changed since its set was shown, as in a folder", async () => {
    const call = await server();
    const planned = (await call("plan_edits", { markDuplicates: { keep: ["Libraries/Default/Song.pro"], prefix: "zz " } })).json();
    // Every song of this workspace holds the same words: each other one is a copy of the one kept.
    expect(planned.files.map((f: { path: string }) => f.path)).toEqual(["Libraries/Chants/Hymn.pro", "Libraries/Default/Other.pro"]);
    // ProPresenter saves the kept copy after the comparison: the set the person was shown is not the set there now.
    replacePresentation(root, "Default/Song", presentationRoot(() => []));
    const before = rows();
    const result = (await call("apply_edits", { planId: planned.planId })).json();
    expect(result.files).toEqual([
      expect.objectContaining({ path: "Libraries/Chants/Hymn.pro", written: false, reason: "keptChanged" }),
      expect.objectContaining({ path: "Libraries/Default/Other.pro", written: false, reason: "keptChanged" }),
    ]);
    expect(rows()).toEqual(before);
    expect(libraryPaths(root)).toEqual([["Libraries/Default/Song.pro", "Libraries/Default/Other.pro"], ["Libraries/Chants/Hymn.pro"]]);
  });

  it("renames one no playlist plays, its library item with it", async () => {
    const call = await server();
    const { planId } = (await call("plan_edits", rename("Other", "Elsewhere"))).json();
    const result = (await call("apply_edits", { planId })).json();
    expect(result.files).toEqual([expect.objectContaining({ written: true, renamedTo: "Libraries/Default/Elsewhere.pro" })]);
    expect(libraryPaths(root)).toEqual([["Libraries/Default/Song.pro", "Libraries/Default/Elsewhere.pro"], ["Libraries/Chants/Hymn.pro"]]);
  });

  it.each([
    ["playlistsAway", "UPDATE workspace_streams SET availability = 1 WHERE kind = 'PlaylistLibrary'"],
    ["playlistsUnread", "UPDATE workspace_streams SET sha256 = zeroblob(32) WHERE kind = 'PlaylistLibrary'"],
  ])("refuses a rename as %s once the playlists cannot be read in the lock, and writes nothing of it", async (reason, sql) => {
    putPlaylists({ Sunday: ["Libraries/Default/Song.pro"] });
    const call = await server();
    const { planId } = (await call("plan_edits", rename("Other", "Elsewhere"))).json();
    const db = new sqlite!.DatabaseSync(storeOf(root));
    db.prepare(sql).run();
    db.close();
    const before = rows();
    const result = (await call("apply_edits", { planId })).json();
    expect(result.files).toEqual([expect.objectContaining({ path: "Libraries/Default/Other.pro", written: false, reason })]);
    expect(rows()).toEqual(before);
  });

  it("refuses as stale a rename whose row ProPresenter moved since the plan, and writes nothing of it", async () => {
    const call = await server();
    const { planId } = (await call("plan_edits", rename("Other", "Elsewhere"))).json();
    const db = new sqlite!.DatabaseSync(storeOf(root));
    db.prepare("UPDATE workspace_streams SET core_path = 'Default/Moved' WHERE core_path = 'Default/Other'").run();
    db.close();
    const before = rows();
    const result = (await call("apply_edits", { planId })).json();
    expect(result.files).toEqual([expect.objectContaining({ written: false, reason: "stale" })]);
    expect(rows()).toEqual(before);
    expect(libraryPaths(root)).toEqual([["Libraries/Default/Song.pro", "Libraries/Default/Other.pro"], ["Libraries/Chants/Hymn.pro"]]);
  });

  it("refuses at plan time a name the workspace holds however cased", async () => {
    const call = await server();
    const taken = await call("plan_edits", rename("Song", "OTHER"));
    expect([taken.isError, taken.text]).toEqual([true, expect.stringMatching(/Other\.pro is already in the library it would be in/)]);
  });

  // Nothing in the store says which form, so this computer's platform does: a Mac's ProPresenter 22 decomposes.
  it.runIf(process.platform !== "darwin")("refuses, off a Mac, an accented name where nothing in the workspace says which form it keeps", async () => {
    const call = await server();
    const form = await call("plan_edits", rename("Song", "Été"));
    expect([form.isError, form.text]).toEqual([true, expect.stringMatching(/its accents could be kept composed or decomposed.*Nothing was planned/)]);
  });

  it.runIf(process.platform === "darwin")("decomposes, on a Mac, an accented name where nothing in the workspace says which form it keeps", async () => {
    const call = await server();
    const { planId } = (await call("plan_edits", rename("Song", "Été"))).json();
    await call("apply_edits", { planId });
    const renamed = rows().find((row) => row.kind === "Presentation" && String(row.core_path).startsWith("Default/É".normalize("NFD")));
    expect([renamed?.core_path, renamed?.core_path_key]).toEqual([`Default/${"Été".normalize("NFD")}`, "default/été".normalize("NFC")]);
    expect(libraryPaths(root)[0][0]).toBe(`Libraries/Default/${"Été".normalize("NFD")}.pro`);
  });

  it("takes the form from the workspace's own paths, before this computer's platform, where the old name says nothing", async () => {
    // The workspace opened, as a server opens it.
    const call = await server();
    const song = path.join(root, "Libraries", "Default", "Song.pro");
    expect([await pathFormOf(song, "darwin"), await pathFormOf(song, "win32"), await pathFormOf(song, "linux")]).toEqual(["NFD", undefined, undefined]);
    // The store's listing is read again once its file changes, as it does when ProPresenter writes; marked so here.
    let tick = Date.now() / 1000;
    const touched = () => fs.utimesSync(storeOf(root), ++tick + 60, tick + 60);
    // Another song's path in the store decomposed: so are its paths, on any platform.
    putPresentation(root, "Éloge".normalize("NFD"), presentationRoot());
    touched();
    expect([await pathFormOf(song, "darwin"), await pathFormOf(song, "win32")]).toEqual(["NFD", "NFD"]);
    const db = new sqlite!.DatabaseSync(storeOf(root));
    db.prepare("DELETE FROM workspace_streams WHERE kind = 'LibraryData'").run();
    db.close();
    putLibraryData(root, { Default: ["Default/Song", "Default/Other", `Default/${"Éloge".normalize("NFD")}`], Chants: ["Chants/Hymn"] });
    touched();
    const { planId } = (await call("plan_edits", rename("Song", "Été".normalize("NFC")))).json();
    await call("apply_edits", { planId });
    const renamed = rows().find((row) => row.kind === "Presentation" && String(row.core_path).startsWith("Default/Été".normalize("NFD")));
    expect(renamed?.core_path).toBe(`Default/${"Été".normalize("NFD")}`);
    // Composed paths, or both forms, say otherwise or nothing.
    const other = path.join(root, "Libraries", "Default", "Other.pro");
    expect(await pathFormOf(other, "win32")).toBe("NFD");
    putPresentation(root, "Ça".normalize("NFC"), presentationRoot());
    touched();
    expect(await pathFormOf(other, "win32")).toBeUndefined();
  });

  it("keeps the form an accented old name shows", async () => {
    putPresentation(root, "Éloge".normalize("NFD"), presentationRoot());
    const db = new sqlite!.DatabaseSync(storeOf(root));
    db.prepare("DELETE FROM workspace_streams WHERE kind = 'LibraryData'").run();
    db.close();
    putLibraryData(root, { Default: ["Default/Song", "Default/Other", `Default/${"Éloge".normalize("NFD")}`], Chants: ["Chants/Hymn"] });
    const call = await server();
    const { planId } = (await call("plan_edits", { files: [{ path: `Libraries/Default/${"Éloge".normalize("NFD")}.pro`, renamePresentations: [{ name: "Été".normalize("NFC") }] }] })).json();
    await call("apply_edits", { planId });
    const renamed = rows().find((row) => row.kind === "Presentation" && String(row.core_path).startsWith("Default/É".normalize("NFD")));
    expect([renamed?.core_path, renamed?.core_path_key]).toEqual([`Default/${"Été".normalize("NFD")}`, "default/été".normalize("NFC")]);
    expect(libraryPaths(root)[0][2]).toBe(`Libraries/Default/${"Été".normalize("NFD")}.pro`);
  });

  it("refuses at plan time where the library list does not hold the song", async () => {
    const db = new sqlite!.DatabaseSync(storeOf(root));
    db.prepare("DELETE FROM workspace_streams WHERE kind = 'LibraryData'").run();
    db.close();
    putLibraryData(root, { Default: ["Default/Other"] });
    const call = await server();
    const refused = await call("plan_edits", rename("Song", "Grace"));
    expect([refused.isError, refused.text]).toEqual([true, expect.stringMatching(/library list does not hold it exactly once.*Nothing was planned/)]);
  });

  it("writes none of the three, inside the lock, where a playlist has come to play the song since the plan", async () => {
    putPlaylists({ Sunday: ["Libraries/Default/Song.pro"] });
    const call = await server();
    const { planId } = (await call("plan_edits", rename("Song", "Grace"))).json();
    // ProPresenter ran in between, and a new playlist plays it: its entry is not among those following it.
    const db = new sqlite!.DatabaseSync(storeOf(root));
    db.prepare("DELETE FROM workspace_streams WHERE kind = 'PlaylistLibrary'").run();
    db.close();
    putPlaylists({ Sunday: ["Libraries/Default/Song.pro"], Evening: ["Libraries/Default/Song.pro"] });
    const before = rows();
    const result = (await call("apply_edits", { planId })).json();
    expect(result.files[0]).toMatchObject({ written: false, reason: "inPlaylist", detail: expect.stringMatching(/: “Sunday”, “Evening”$/) });
    expect(result.files.every((file: { written: boolean }) => !file.written)).toBe(true);
    expect(rows()).toEqual(before);
    expect(libraryPaths(root)[0]).toEqual(["Libraries/Default/Song.pro", "Libraries/Default/Other.pro"]);
  });

  it("refuses at plan time, naming it, a rename an entry already naming the new path however cased would come to play", async () => {
    putPlaylists({ Sunday: ["Libraries/Default/Song.pro", "Libraries/Default/grace.pro"] });
    const call = await server();
    const refused = await call("plan_edits", rename("Song", "Grace"));
    expect([refused.isError, refused.text]).toEqual([true, expect.stringMatching(/its playlist entry “Sunday: grace \(2\)” cannot follow it to its new path.*Nothing was planned/)]);
  });

  it("writes none of the three, inside the lock, where an entry naming the new path has come since the plan", async () => {
    const call = await server();
    const { planId } = (await call("plan_edits", rename("Song", "Grace"))).json();
    putPlaylists({ Sunday: ["Libraries/Default/GRACE.pro"] });
    const before = rows();
    const result = (await call("apply_edits", { planId })).json();
    expect(result.files[0]).toMatchObject({ written: false, reason: "stale", detail: expect.stringMatching(/: “Sunday: GRACE \(1\)”$/) });
    expect(rows()).toEqual(before);
    expect(libraryPaths(root)[0]).toEqual(["Libraries/Default/Song.pro", "Libraries/Default/Other.pro"]);
  });

  it("writes none of the three where another document has taken the name since the plan", async () => {
    const call = await server();
    const { planId } = (await call("plan_edits", rename("Song", "Grace"))).json();
    putPresentation(root, "grace", presentationRoot());
    const before = rows();
    const result = (await call("apply_edits", { planId })).json();
    expect(result.files[0]).toMatchObject({ written: false, reason: "nameTaken" });
    expect(rows()).toEqual(before);
  });

  it("refuses a rename in a Cloud workspace before anybody is asked", async () => {
    const cloudDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-mcp-database-rename-cloud-")));
    try {
      root = createWritableWorkspace(cloudDir, { cloud: true });
      putPresentation(root, "Song", presentationRoot(), { lastShared: "synced" });
      const call = await server();
      const refused = await call("plan_edits", rename("Song", "Grace"));
      expect([refused.isError, refused.text]).toEqual([true, expect.stringMatching(/Cloud workspace cannot be renamed here yet.*Nothing was planned/)]);
      expect(asked).toEqual([]);
    } finally {
      fs.rmSync(cloudDir, { recursive: true, force: true });
    }
  });
});

describe.skipIf(!sqlite)("moving a presentation of a ProPresenter 22 workspace to another library", () => {
  it("changes its row's path, moves its library item to the end of the other library and its playlist entries with it, and nothing of its document", async () => {
    putPlaylists({ Sunday: ["Libraries/Default/Song.pro", "Libraries/Chants/Hymn.pro"], Later: ["Libraries/Default/Song.pro"] });
    const before = rows();
    const call = await server();
    const planned = (await call("plan_edits", move("Default/Song", "Chants"))).json();
    expect(planned.files).toEqual([{ path: "Libraries/Default/Song.pro", changes: [{ n: 1, kind: "movePresentation", summary: expect.stringMatching(/Default.*Chants/) }] }]);
    expect(planned.playlists.changes.map((c: { kind: string; follows: number }) => [c.kind, c.follows])).toEqual([
      ["followSong", 1],
      ["followSong", 1],
    ]);

    const result = (await call("apply_edits", { planId: planned.planId })).json();
    expect(result.files).toEqual([
      expect.objectContaining({ path: "Libraries/Default/Song.pro", written: true, renamedTo: "Libraries/Chants/Song.pro", verified: "lockedAndReadBack" }),
      expect.objectContaining({ path: "Playlists/Library", written: true, verified: "lockedAndReadBack" }),
    ]);

    const after = rows();
    const song = (all: typeof after, at: string) => all.find((row) => row.kind === "Presentation" && row.core_path === at);
    expect(song(after, "Chants/Song")).toEqual({ ...song(before, "Default/Song"), core_path: "Chants/Song", core_path_key: "chants/song" });
    expect(after.filter((row) => row.kind === "Presentation" && row.core_path !== "Chants/Song")).toEqual(
      before.filter((row) => row.kind === "Presentation" && row.core_path !== "Default/Song")
    );
    expect(libraryPaths(root)).toEqual([["Libraries/Default/Other.pro"], ["Libraries/Chants/Hymn.pro", "Libraries/Chants/Song.pro"]]);
    expect(entryPaths()).toEqual({ Sunday: ["Libraries/Chants/Song.pro", "Libraries/Chants/Hymn.pro"], Later: ["Libraries/Chants/Song.pro"] });
    const saved = fs.readdirSync(result.backupFolder, { recursive: true }).map(String);
    expect(saved.filter((f) => f.endsWith("LibraryData.loro") || f.endsWith("LibraryData.json") || f.endsWith("Song.pro.loro"))).toHaveLength(3);
  });

  it("lists, for a move to choose from, every library the library list holds, an empty one included, as the list spells it", async () => {
    relist({ Default: ["Default/Song", "Default/Other"], chants: ["Chants/Hymn"], Archive: [] });
    const call = await server();
    expect((await call("list_libraries")).json().libraries).toEqual([
      { name: "Archive", path: "Libraries/Archive", presentations: 0 },
      { name: "chants", path: "Libraries/chants", presentations: 1 },
      { name: "Default", path: "Libraries/Default", presentations: 2 },
    ]);
  });

  it("lists a library once however its presentations' paths case it, where the library list cannot be read", async () => {
    putPresentation(root, "Psalm", presentationRoot(), { library: "chants" });
    const db = new sqlite!.DatabaseSync(storeOf(root));
    db.prepare("DELETE FROM workspace_streams WHERE kind = 'LibraryData'").run();
    db.close();
    const call = await server();
    expect((await call("list_libraries")).json().libraries).toEqual([
      { name: "Chants", path: "Libraries/Chants", presentations: 2 },
      { name: "Default", path: "Libraries/Default", presentations: 2 },
    ]);
  });

  it("searches a library the list holds with nothing in it, named however cased, and finds nothing there", async () => {
    relist({ Default: ["Default/Song", "Default/Other"], Chants: ["Chants/Hymn"], Archive: [] });
    const call = await server();
    const search = (await call("list_presentations", { text: "anything", folder: "Libraries/archive" })).json();
    expect(search).toMatchObject({ filesSearched: 0 });
    expect(search.matches ?? []).toEqual([]);
    expect((await call("list_presentations", { text: "anything", folder: "Libraries/Nowhere" })).text).toMatch(/Not found/);
  });

  it("moves into a library the list holds with nothing in it, named however cased", async () => {
    relist({ Default: ["Default/Song", "Default/Other"], Chants: ["Chants/Hymn"], Archive: [] });
    const call = await server();
    const { planId } = (await call("plan_edits", move("Default/Other", "archive"))).json();
    const result = (await call("apply_edits", { planId })).json();
    expect(result.files).toEqual([expect.objectContaining({ written: true, renamedTo: "Libraries/Archive/Other.pro" })]);
    expect(libraryPaths(root)).toEqual([["Libraries/Default/Song.pro"], ["Libraries/Chants/Hymn.pro"], ["Libraries/Archive/Other.pro"]]);
  });

  it("moves and renames in one plan, each item where it belongs", async () => {
    const call = await server();
    const { planId } = (
      await call("plan_edits", {
        files: [
          { path: "Libraries/Default/Song.pro", movePresentations: [{ library: "Chants" }] },
          { path: "Libraries/Default/Other.pro", renamePresentations: [{ name: "Renamed" }] },
        ],
      })
    ).json();
    const result = (await call("apply_edits", { planId })).json();
    expect(result.files.map((f: { written: boolean; renamedTo: string }) => [f.written, f.renamedTo]).sort()).toEqual([
      [true, "Libraries/Chants/Song.pro"],
      [true, "Libraries/Default/Renamed.pro"],
    ]);
    expect(libraryPaths(root)).toEqual([["Libraries/Default/Renamed.pro"], ["Libraries/Chants/Hymn.pro", "Libraries/Chants/Song.pro"]]);
  });

  it("refuses at plan time a library the list does not hold, naming those it does", async () => {
    const call = await server();
    const refused = await call("plan_edits", move("Default/Song", "Elsewhere"));
    expect([refused.isError, refused.text]).toEqual([true, expect.stringMatching(/no library beside its own is named “Elsewhere” \(there are “Chants”\).*Nothing was planned/)]);
  });

  it("refuses at plan time two songs of one name moved into one library", async () => {
    putPresentation(root, "Song", presentationRoot(), { library: "Chants" });
    relist({ Default: ["Default/Song", "Default/Other"], Chants: ["Chants/Hymn", "Chants/Song"], Other: [] });
    const before = rows();
    const call = await server();
    const both = await call("plan_edits", {
      files: [
        { path: "Libraries/Default/Song.pro", movePresentations: [{ library: "Other" }] },
        { path: "Libraries/Chants/Song.pro", movePresentations: [{ library: "Other" }] },
      ],
    });
    expect([both.isError, both.text]).toEqual([true, expect.stringMatching(/would be given the same name in the same library\. Nothing was planned/)]);
    expect(rows()).toEqual(before);
  });

  it("refuses at plan time a name the library it would go to holds however cased", async () => {
    putPresentation(root, "song", presentationRoot(), { library: "Chants" });
    const call = await server();
    const taken = await call("plan_edits", move("Default/Song", "Chants"));
    expect([taken.isError, taken.text]).toEqual([true, expect.stringMatching(/song\.pro is already in the library it would be in/)]);
  });

  it("refuses a move within its own library", async () => {
    const call = await server();
    const same = await call("plan_edits", move("Default/Song", "DEFAULT"));
    expect([same.isError, same.text]).toEqual([true, expect.stringMatching(/in that library already.*Nothing was planned/)]);
  });

  it("writes none of the three, inside the lock, where the library it would go to has gone from the list since the plan", async () => {
    putPlaylists({ Sunday: ["Libraries/Default/Song.pro"] });
    const call = await server();
    const { planId } = (await call("plan_edits", move("Default/Song", "Chants"))).json();
    relist({ Default: ["Default/Song", "Default/Other"] });
    const before = rows();
    const result = (await call("apply_edits", { planId })).json();
    expect(result.files.every((file: { written: boolean }) => !file.written)).toBe(true);
    expect(result.files[0]).toMatchObject({ reason: "libraryUnwritten" });
    expect(rows()).toEqual(before);
    expect(entryPaths()).toEqual({ Sunday: ["Libraries/Default/Song.pro"] });
  });

  it("refuses at plan time a library list holding an item at the new path whose song has no row", async () => {
    relist({ Default: ["Default/Song", "Default/Other"], Chants: ["Chants/Hymn", "Chants/Song"] });
    const before = rows();
    const call = await server();
    const refused = await call("plan_edits", move("Default/Song", "Chants"));
    expect([refused.isError, refused.text]).toEqual([true, expect.stringMatching(/library list already holds Libraries\/Chants\/Song\.pro.*Nothing was planned/)]);
    expect(rows()).toEqual(before);
  });

  it("writes none of the three, inside the lock, where such an item has come to the library list since the plan", async () => {
    putPlaylists({ Sunday: ["Libraries/Default/Song.pro"] });
    const call = await server();
    const { planId } = (await call("plan_edits", move("Default/Song", "Chants"))).json();
    relist({ Default: ["Default/Song", "Default/Other"], Chants: ["Chants/Hymn", "Chants/song"] });
    const before = rows();
    const result = (await call("apply_edits", { planId })).json();
    expect(result.files[0]).toMatchObject({ reason: "libraryUnwritten", detail: expect.stringMatching(/Libraries\/Chants\/song\.pro$/) });
    expect(result.files.every((file: { written: boolean }) => !file.written)).toBe(true);
    expect(rows()).toEqual(before);
    expect(entryPaths()).toEqual({ Sunday: ["Libraries/Default/Song.pro"] });
  });

  it("writes none of the three, inside the lock, where the library it goes to is spelled otherwise since the plan", async () => {
    putPlaylists({ Sunday: ["Libraries/Default/Song.pro"] });
    const call = await server();
    const { planId } = (await call("plan_edits", move("Default/Song", "Chants"))).json();
    relist({ Default: ["Default/Song", "Default/Other"], CHANTS: ["Chants/Hymn"] });
    const before = rows();
    const result = (await call("apply_edits", { planId })).json();
    expect(result.files[0]).toMatchObject({ reason: "libraryUnwritten", detail: expect.stringMatching(/: Libraries\/CHANTS$/) });
    expect(result.files.every((file: { written: boolean }) => !file.written)).toBe(true);
    expect(rows()).toEqual(before);
    expect(entryPaths()).toEqual({ Sunday: ["Libraries/Default/Song.pro"] });
  });

  it.each<[string, Record<string, string[]>, ((doc: LoroDoc) => void) | undefined, RegExp]>([
    [
      "a library list not holding it in its library",
      { Default: ["Default/Other"], Chants: ["Chants/Hymn"] },
      undefined,
      /Default\/Song: the workspace's library list does not hold it exactly once, in its library, or the library it would go to, as ProPresenter keeps them, so its path cannot be changed there/,
    ],
    [
      "an item holding more than its url, which a move would lose",
      { Default: ["Default/Song", "Default/Other"], Chants: ["Chants/Hymn"] },
      (doc) => (itemsOf(doc, 0).get(0) as LoroMap).set("bookmark", "kept"),
      /Default\/Song: the workspace's library list .*, so its path cannot be changed there/,
    ],
    [
      "a library naming itself otherwise than as one straight under Libraries",
      { Default: ["Default/Song", "Default/Other"], Chants: ["Chants/Hymn"] },
      (doc) => (librariesOf(doc).get(1) as LoroMap).set("url", { RelativeFilePath: { local: { root: 10, path: "Elsewhere/Chants" }, __tag: "local" }, Storage: null, platform: 1 }),
      /The workspace's library list .*Nothing was planned/,
    ],
  ])("refuses at plan time %s", async (_what, libraries, edit, refusal) => {
    relist(libraries, edit);
    const call = await server();
    const refused = await call("plan_edits", move("Default/Song", "Chants"));
    expect([refused.isError, refused.text]).toEqual([true, expect.stringMatching(refusal)]);
  });

  it("writes none of the three, as stale, where the workspace has become a Cloud one since the plan", async () => {
    putPresentation(root, "Shared", presentationRoot(), { lastShared: "synced" });
    relist({ Default: ["Default/Song", "Default/Other", "Default/Shared"], Chants: ["Chants/Hymn"] });
    const call = await server();
    const { planId } = (await call("plan_edits", move("Default/Shared", "Chants"))).json();
    const registry = new sqlite!.DatabaseSync(path.join(dir, "Workspaces", REGISTRY));
    registry.prepare("UPDATE workspaces SET cloud_uuid = 'cloud-1'").run();
    registry.close();
    const before = rows();
    const result = (await call("apply_edits", { planId })).json();
    expect(result.files).toEqual([expect.objectContaining({ written: false, reason: "stale" })]);
    expect(result.files.every((file: { written: boolean }) => !file.written)).toBe(true);
    expect(rows()).toEqual(before);
  });

  it("refuses a move in a Cloud workspace before anybody is asked", async () => {
    const cloudDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-mcp-database-move-cloud-")));
    try {
      root = createWritableWorkspace(cloudDir, { cloud: true });
      putPresentation(root, "Song", presentationRoot(), { lastShared: "synced" });
      const call = await server();
      const refused = await call("plan_edits", move("Default/Song", "Chants"));
      expect([refused.isError, refused.text]).toEqual([true, expect.stringMatching(/Cloud workspace cannot be moved to another library here yet.*Nothing was planned/)]);
      expect(asked).toEqual([]);
    } finally {
      fs.rmSync(cloudDir, { recursive: true, force: true });
    }
  });
});
