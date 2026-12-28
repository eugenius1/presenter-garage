import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { ElicitRequestSchema, type ElicitRequest } from "@modelcontextprotocol/sdk/types.js";
import {
  SYNTHETIC,
  syntheticBridgeSong,
  syntheticGroupsFile,
  syntheticMacroSong,
  syntheticMacrosFile,
  syntheticMediaFile,
  syntheticTextPresentation,
} from "@presenter-garage/core/lib/__tests__/synthetic";
import { decodeGroupsDocument, decodeMacrosDocument } from "@presenter-garage/core/lib/configuration";
import { decodePresentation } from "@presenter-garage/core/lib/presentation";
import {
  localUrl,
  treeNode,
  workspaceDocument,
  workspacePlaylists,
  workspacePresentation,
} from "@presenter-garage/core/lib/__tests__/database-fixtures";
import { createWorkspace, putDocument, sqlite, storeOf } from "@presenter-garage/node/__tests__/database-db";
import { openRoots } from "@presenter-garage/node/workspace";
import { applyPlan as applyAcross, planSlideEdits, PlanStore } from "@presenter-garage/node/edits";
import { createWritableWorkspace, presentationRoot, putPresentation } from "@presenter-garage/node/__tests__/database-writable";
import { createI18n } from "@presenter-garage/core/i18n/core";
import { callTool, connect, byFile } from "./connect";

/**
 * The server pointed at a ProPresenter 22 workspace, end to end: the same
 * tools give the same answers as over a folder of files, and slide text is
 * written into the workspace's own database once the person confirms it.
 */

let tmp: string;
let workspace: string;
let client: Client;

const call = (name: string, args: Record<string, unknown> = {}) => callTool(client, name, args, () => [workspace]);

/** One service, whose one song is recorded the way ProPresenter records it: relative to the workspace. */
const PLAYLISTS = {
  type: 1,
  live_video_playlist_nodes: [],
  playlists: [
    treeNode("group", "PLAYLIST", {}, [
      treeNode("playlist", "Sunday", { LinkData: { __tag: null } }, [
        treeNode("item", "Amazing Grace", {
          is_hidden: false,
          ItemType: {
            __tag: "presentation",
            presentation: {
              arrangement_name: "",
              // Recorded twice, as ProPresenter does: the absolute half names
              // wherever the library was before the upgrade.
              document_path: localUrl("Libraries/Default/Amazing Grace.pro", "file:///somewhere/else/Amazing%20Grace.pro"),
            },
          },
        }),
      ]),
    ]),
  ],
};

/**
 * What a Cloud workspace's playlists were seen to hold, put back by hand
 * since no real one is at hand: a video known only by its asset id, a song
 * deleted on another computer whose entry kept its name and lost its path,
 * one whose path names a song no longer there, and two playlists of one name.
 */
const CLOUD_PLAYLISTS = {
  type: 1,
  live_video_playlist_nodes: [],
  playlists: [
    treeNode("group", "PLAYLIST", {}, [
      treeNode("playlist", "Sunday", { LinkData: { __tag: null } }, [
        treeNode("item", "", {
          ItemType: {
            __tag: "cue",
            cue: {
              uuid: "cue-1",
              name: "",
              actions: [
                {
                  type: 2,
                  name: "Countdown Loop",
                  ActionTypeData: {
                    __tag: "media",
                    media: { element: { uuid: "m-1", asset_id: "asset-1", identity_schema_version: "1", TypeProperties: { __tag: "video", video: {} } } },
                  },
                },
              ],
            },
          },
        }),
        treeNode("item", "Espérance", { ItemType: { __tag: "presentation", presentation: { arrangement_name: "" } } }),
        treeNode("item", "Gone Song", {
          ItemType: { __tag: "presentation", presentation: { arrangement_name: "", document_path: localUrl("Libraries/Default/Gone Song.pro") } },
        }),
      ]),
      { ...treeNode("playlist", "Sunday", { LinkData: { __tag: null } }), meta: { uuid: "u-Sunday-2", name: "Sunday", Kind: { __tag: "playlist", playlist: {} } } },
    ]),
  ],
};

const suite = describe.skipIf(!sqlite);

beforeAll(async () => {
  if (!sqlite) return;
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-mcp-workspace-")));
  workspace = path.join(tmp, "Workspaces", "1ca74a0b");
  createWorkspace(workspace);
  putDocument(workspace, "Presentation", "Default/Amazing Grace", workspacePresentation(syntheticTextPresentation("Amazing Grace")));
  putDocument(workspace, "Presentation", "Chants/Sainte Cène", workspacePresentation(syntheticTextPresentation("Sainte Cène")));
  putDocument(workspace, "PlaylistMedia", null, workspacePlaylists(syntheticMediaFile()));
  putDocument(workspace, "PlaylistLibrary", null, PLAYLISTS);
  putDocument(workspace, "Groups", null, workspaceDocument("rv.data.ProGroupsDocument", decodeGroupsDocument(syntheticGroupsFile())));
  putDocument(workspace, "Macros", null, workspaceDocument("rv.data.MacrosDocument", decodeMacrosDocument(syntheticMacrosFile())));
  ({ client } = await connect(workspace));
});

afterAll(async () => {
  await client?.close();
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
});

suite("a ProPresenter 22 workspace through the server", () => {
  it("lists presentations with the library each is in", async () => {
    const { folders, total } = (await call("list_presentations")).json();
    expect(total).toBe(2);
    // Grouped by the library each is in.
    expect(folders).toEqual([
      { folder: "Libraries/Chants", presentations: ["Sainte Cène.pro"] },
      { folder: "Libraries/Default", presentations: ["Amazing Grace.pro"] },
    ]);
    const detailed = (await call("list_presentations", { details: true })).json();
    expect(detailed.folders[0].presentations[0].sizeBytes).toBeGreaterThan(0);
  });

  it("lists its libraries from the database, with how many presentations each holds", async () => {
    expect((await call("list_libraries")).json().libraries).toEqual([
      { name: "Chants", path: "Libraries/Chants", presentations: 1 },
      { name: "Default", path: "Libraries/Default", presentations: 1 },
    ]);
  });

  it("reads a presentation's slides, and says it cannot be written back", async () => {
    const read = (await call("read_presentation", { path: "Libraries/Default/Amazing Grace.pro" })).json();
    expect(read.name).toBe("Amazing Grace");
    expect(read.slides[0]).toMatchObject({ slideIndex: 0, textBoxes: [{ lines: ["A tidy line", "And another"] }] });
    expect(read.groups[0]).toMatchObject({ name: "Verse", slides: expect.arrayContaining([0]) });
    expect(read.fidelity).toBe("lossy");
  });

  it("reads each slide's group and macros", async () => {
    putDocument(workspace, "Presentation", "Chants/Macro Song", workspacePresentation(syntheticMacroSong()));
    let result;
    try {
      result = await call("read_presentation", { path: "Libraries/Chants/Macro Song.pro" });
    } finally {
      // Taken out again, so the other tests' counts stay those of the two songs.
      const db = new sqlite!.DatabaseSync(storeOf(workspace));
      db.prepare("DELETE FROM workspace_streams WHERE core_path = ?").run("Chants/Macro Song");
      db.close();
    }
    expect(result.text).toContain('"name":"Couplet\\u00a01"');
    const { slides, groups } = result.json();
    expect(groups[0]).toMatchObject({ name: "Couplet\u00a01", slides: [0, 1] });
    // By name, as an edit names it, and its uuid, which matches it to the configured list.
    expect(slides[0].macros).toEqual([{ name: "Bienvenue", uuid: "9534cc41-0000-4000-8000-000000000001" }]);
    expect(slides[3].macros.map((m: any) => [m.name, m.disabled])).toEqual([["Louange", undefined], ["Lumières", true]]);
  });

  it("finds a presentation by its name alone in a library whose own name ends in .pro", async () => {
    putDocument(workspace, "Presentation", "Archive.pro/Archived Song", workspacePresentation(syntheticTextPresentation("Archived Song")));
    let read;
    try {
      read = await call("read_presentation", { path: "Archived Song.pro" });
    } finally {
      const db = new sqlite!.DatabaseSync(storeOf(workspace));
      db.prepare("DELETE FROM workspace_streams WHERE core_path = ?").run("Archive.pro/Archived Song");
      db.close();
    }
    expect(read.json().name).toBe("Archived Song");
  });

  it("reads the configured groups and macros from the database's own documents", async () => {
    const result = await call("read_configuration");
    expect(result.text).toContain('"name":"Couplet\\u00a01"');
    const answer = result.json();
    expect(answer.root).toBe(workspace);
    expect(answer.groupsPath).toBe("Configuration/Groups");
    expect(answer.macrosPath).toBe("Configuration/Macros");
    expect(answer.macros.map((m: any) => [m.name, m.collections])).toEqual([
      ["Bienvenue", ["Default Collection"]],
      ["Louange", ["Default Collection", "Louange"]],
      ["Lumières", undefined],
    ]);
    expect(answer.unreadable).toBeUndefined();
  });

  it("searches and checks every document", async () => {
    const search = (await call("list_presentations", { text: "tidy" })).json();
    expect(search.filesSearched).toBe(2);
    expect(search.matches).toHaveLength(2);
    expect(search.matches.map((m: any) => m.path).sort()).toEqual(["Libraries/Chants/Sainte Cène.pro", "Libraries/Default/Amazing Grace.pro"]);

    const check = (await call("check_presentations")).json();
    expect(check.filesChecked).toBe(2);
    expect(check.totals["trailing-comma"].breaks).toBeGreaterThan(0);
  });

  it("reads the media bin", async () => {
    expect((await call("read_playlists", { kind: "media" })).json().itemCount).toBe(SYNTHETIC.items);
  });

  it("hands out a playlist entry's file in a form read_presentation takes back", async () => {
    const { playlists } = (await call("read_playlists")).json();
    expect(playlists).toHaveLength(1);
    const [entry] = playlists[0].items;
    expect(entry).toMatchObject({ kind: "presentation", name: "Amazing Grace" });
    // Through the workspace, not the absolute path recorded beside it, which
    // names wherever the library was before the upgrade.
    expect(entry.file).toBe("Libraries/Default/Amazing Grace.pro");
    expect((await call("read_presentation", { path: entry.file })).json().name).toBe("Amazing Grace");
    // As a person names it, its library's folder left out, or the library too.
    for (const given of ["Default/Amazing Grace.pro", "Amazing Grace.pro"]) {
      expect((await call("read_presentation", { path: given })).json().name, given).toBe("Amazing Grace");
    }
  });

  it("names an entry's arrangement, which ProPresenter 22 keeps by its uuid alone, from its song, and says one the song no longer has (#188)", async () => {
    const [, short] = (decodePresentation(syntheticBridgeSong()) as any).arrangements;
    const entry = (name: string, arrangement: string | null) =>
      treeNode("item", name, {
        is_hidden: false,
        ItemType: {
          __tag: "presentation",
          // As ProPresenter 22 records an arrangement it gave: its uuid in upper case, its name left "".
          presentation: { arrangement, arrangement_name: "", document_path: localUrl("Libraries/Chants/Bridge Song.pro", "file:///somewhere/else/Bridge%20Song.pro") },
        },
      });
    const replacePlaylists = (root: Record<string, unknown>) => {
      const db = new sqlite!.DatabaseSync(storeOf(workspace));
      db.prepare("DELETE FROM workspace_streams WHERE kind = 'PlaylistLibrary'").run();
      db.close();
      putDocument(workspace, "PlaylistLibrary", null, root);
    };
    putDocument(workspace, "Presentation", "Chants/Bridge Song", workspacePresentation(syntheticBridgeSong()));
    replacePlaylists({
      ...PLAYLISTS,
      playlists: [
        treeNode("group", "PLAYLIST", {}, [
          treeNode("playlist", "Sunday", { LinkData: { __tag: null } }, [
            entry("Short one", String(short.uuid.string).toUpperCase()),
            entry("Gone one", "DDDDDDDD-0000-4000-8000-000000000009"),
            entry("Own one", null),
          ]),
        ]),
      ],
    });
    let answer;
    try {
      answer = (await call("read_playlists")).json();
    } finally {
      replacePlaylists(PLAYLISTS);
      const db = new sqlite!.DatabaseSync(storeOf(workspace));
      db.prepare("DELETE FROM workspace_streams WHERE core_path = ?").run("Chants/Bridge Song");
      db.close();
    }
    expect(answer.playlists[0].items.map(({ name, arrangement, unknownArrangement }: any) => ({ name, arrangement, unknownArrangement }))).toEqual([
      { name: "Short one", arrangement: "Short", unknownArrangement: undefined },
      { name: "Gone one", arrangement: "DDDDDDDD-0000-4000-8000-000000000009", unknownArrangement: true },
      { name: "Own one", arrangement: undefined, unknownArrangement: undefined },
    ]);
  });

  it("reads a Cloud workspace's media cue, a gone presentation and two playlists of one name", async () => {
    const replacePlaylists = (root: Record<string, unknown>) => {
      const db = new sqlite!.DatabaseSync(storeOf(workspace));
      db.prepare("DELETE FROM workspace_streams WHERE kind = 'PlaylistLibrary'").run();
      db.close();
      putDocument(workspace, "PlaylistLibrary", null, root);
    };
    replacePlaylists(CLOUD_PLAYLISTS);
    let answer;
    try {
      answer = (await call("read_playlists")).json();
    } finally {
      replacePlaylists(PLAYLISTS);
    }
    // A workspace's documents say nothing of which ProPresenter saved them, so nothing is said.
    expect(answer).not.toHaveProperty("appVersion");
    expect(answer).not.toHaveProperty("platform");
    expect(answer.playlists.map((p: any) => [p.path, p.uuid])).toEqual([
      ["Sunday", "u-Sunday"],
      ["Sunday", "u-Sunday-2"],
    ]);
    expect(answer.playlists[0].items).toEqual([
      // Not a blank cue: a video, under its action's name, with no path to give.
      { kind: "media", name: "Countdown Loop" },
      { kind: "presentation", missing: true, lastKnownName: "Espérance" },
      { kind: "presentation", missing: true, lastKnownName: "Gone Song", file: "Libraries/Default/Gone Song.pro" },
    ]);
  });

  it("refuses to filter by when a song was last shown rather than calling every one unused", async () => {
    const refused = await call("list_presentations", { notUsedSince: "2026-01-01" });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("does not record");
    // And says where the date it does keep, the last edit, is to be had.
    expect(refused.text).toContain("read_presentation with `revisions`");
  });

  it("refuses to plan an edit in a database whose format it cannot check", async () => {
    // This one has no registry beside it, so nothing says which format it is.
    const refused = await call("plan_edits", byFile({
      edits: [{ path: "Libraries/Default/Amazing Grace.pro", slideIndex: 0, boxIndex: 0, lineIndex: 0, text: "Changed" }],
    }));
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/no registry-v1\.sqlite3 beside it/);
  });

  it("passes on what it was told about the folder it reads", async () => {
    // The registry says ProPresenter 22 made another workspace from this one.
    const registered = async () => ({
      workspaces: [
        { root: "/elsewhere/v22", name: "Church", active: true, cloud: false, schemaVersion: "22.9.0", copiedFrom: workspace },
      ],
    });
    const { client: noted, call: ask } = await connect(workspace, { workspaceReadOnly: true, registered });
    expect(noted.getInstructions()).toMatch(/Important: .* no longer reads or updates it/);
    expect((await ask("read_workspace")).json().notes[0]).toContain("/elsewhere/v22");
    await noted.close();
  });
});

suite("editing slide text in a ProPresenter 22 workspace through the server", () => {
  let dir: string;
  let root: string;
  let editor: Client;
  let asked: ElicitRequest[];
  let edit: (name: string, args?: Record<string, unknown>) => ReturnType<typeof callTool>;

  beforeAll(async () => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-mcp-database-edit-")));
    root = createWritableWorkspace(dir);
    putPresentation(root, "Song", presentationRoot());
    // The box that opens "Que ton nom,": All Caps on "ton nom," alone, and a range past the end of the text.
    const opening = (lines: string[]) => lines[0] === "Que ton nom,";
    putPresentation(
      root,
      "Styled",
      presentationRoot((lines) => (opening(lines) ? [{ start: 4, end: 12 }, { start: 0, end: 50 }] : []))
    );
    // And All Caps on "ton" alone.
    putPresentation(root, "Partial", presentationRoot((lines) => (opening(lines) ? [{ start: 4, end: 7 }] : [])));
    asked = [];
    ({ client: editor, call: edit } = await connect(root, { backupDir: path.join(dir, "Backups") }, { elicitation: { form: {} } }));
    editor.setRequestHandler(ElicitRequestSchema, (request) => {
      asked.push(request);
      const { properties } = (request.params as { requestedSchema: { properties: Record<string, unknown> } }).requestedSchema;
      return { action: "accept", content: Object.fromEntries(Object.keys(properties).map((k) => [k, true])) };
    });
  });

  afterAll(async () => {
    await editor?.close();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  it("plans, asks the person, writes, and reads back what was promised", async () => {
    const song = "Libraries/Default/Song.pro";
    const planned = (await edit("plan_edits", byFile({ edits: [{ path: song, boxIndex: 6, lineIndex: 0, text: "Que ton nom" }] }))).json();
    expect(planned.files[0].lines[0]).toEqual({ n: 1, slideIndex: 6, before: "Que ton nom," });

    const result = (await edit("apply_edits", { planId: planned.planId })).json();
    expect((asked[0].params as { message: string }).message).toContain("Quit ProPresenter first");
    expect(result.files).toEqual([expect.objectContaining({ written: true, lines: 1 })]);
    expect(result.files[0].reason).toBeUndefined();
    expect(fs.existsSync(`${result.files[0].backup}.loro`)).toBe(true);

    const read = (await edit("read_presentation", { path: song })).json();
    expect(read.slides[6].textBoxes[0].lines).toEqual(["Que ton nom", "pour toujours ,", "sois glorifie"]);
  });

  it("adds a line, widening the All Caps range of the line it copies", async () => {
    const song = "Libraries/Default/Song.pro";
    const planned = (
      await edit("plan_edits", byFile({ edits: [{ path: song, boxIndex: 6, lineIndex: 2, text: "sois glorifie", insert: "after" }] }))
    ).json();
    expect(planned.files[0].lines[0]).toEqual({
      n: 1,
      slideIndex: 6,
      insert: "after",
      after: "sois glorifie",
      styling: ["All Caps on the whole line, taken from the line beside it"],
    });

    const result = (await edit("apply_edits", { planId: planned.planId })).json();
    expect(result.files).toEqual([expect.objectContaining({ written: true, lines: 1 })]);
    const { properties } = (asked.at(-1)!.params as { requestedSchema: { properties: Record<string, { description: string }> } }).requestedSchema;
    // What the field says of its change, before the slides around it.
    expect(properties.line1.description.split("\n\n")[0]).toBe(
      "Added after “sois glorifie”: “sois glorifie”. Styling: All Caps on the whole line, taken from the line beside it."
    );
    const read = (await edit("read_presentation", { path: song })).json();
    expect(read.slides[6].textBoxes[0].lines.slice(-2)).toEqual(["sois glorifie", "sois glorifie"]);
  });

  it("refuses before anybody is asked a line added beside formatting it would have to guess at", async () => {
    // An original font size over the whole of a one-line box, which ProPresenter drops from a box a line is typed in.
    const size = { __tag: "original_font_size", original_font_size: 55 };
    putPresentation(root, "Sized", presentationRoot((lines) => [{ start: 0, end: lines.join("\n").length, attribute: size }]));
    const before = asked.length;
    const refused = await edit("plan_edits", byFile({
      edits: [{ path: "Libraries/Default/Sized.pro", boxIndex: 4, lineIndex: 0, text: "x2", insert: "after" }],
    }));
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/box 4 line 0: a text box has formatting that cannot be moved .*: a line would be added where it takes formatting ProPresenter was not seen carrying over/);
    expect(asked.length).toBe(before);
  });

  it("refuses before anybody is asked to move a presentation where the workspace has no library list to find the library in", async () => {
    // This workspace has no library list at all: database-rename.test.ts moves in one that has.
    const before = asked.length;
    const refused = await edit("plan_edits", { files: [{ path: "Libraries/Default/Song.pro", movePresentations: [{ library: "Chants" }] }] });
    expect([refused.isError, refused.text]).toEqual([true, expect.stringMatching(/library list is not there exactly once.*Nothing was planned/)]);
    expect(asked.length).toBe(before);
  });

  it("refuses before anybody is asked to mark the copies of a presentation where the workspace's library list does not list them", async () => {
    const before = asked.length;
    const refused = await edit("plan_edits", { markDuplicates: { keep: ["Libraries/Default/Song.pro"], prefix: "zz " } });
    expect([refused.isError, refused.text]).toEqual([true, expect.stringMatching(/library list does not hold it exactly once.*Nothing was planned/)]);
    expect(asked.length).toBe(before);
  });

  it("refuses before anybody is asked to rename a presentation the workspace's library list does not list", async () => {
    // This workspace has no library list at all: database-rename.test.ts renames in one that has.
    const before = asked.length;
    const refused = await edit("plan_edits", { files: [{ path: "Libraries/Default/Song.pro", renamePresentations: [{ name: "Renamed" }] }] });
    expect([refused.isError, refused.text]).toEqual([true, expect.stringMatching(/Default\/Song: the workspace's library list does not hold it exactly once.*Nothing was planned/)]);
    expect(asked.length).toBe(before);
  });

  it("shows the person what each change does to the styling on its line, and writes it", async () => {
    const styled = "Libraries/Default/Styled.pro";
    const planned = (await edit("plan_edits", byFile({ edits: [{ path: styled, boxIndex: 6, lineIndex: 0, text: "Que ton nom" }] }))).json();
    const styling = [
      "All Caps on “ton nom,” → on “ton nom”",
      // A range on the whole line before and after is not said: nothing about it changes.
      "formatting that ran past the end of the text box is cut back to its end, which changes nothing visible",
    ];
    expect(planned.files[0].lines[0].styling).toEqual(styling);

    const result = (await edit("apply_edits", { planId: planned.planId })).json();
    const { properties } = (asked.at(-1)!.params as { requestedSchema: { properties: Record<string, { description: string }> } })
      .requestedSchema;
    expect(properties.line1.description.split("\n\n")[0]).toBe(`“Que ton nom,” → “Que ton nom”. Styling: ${styling.join("; ")}.\nQue ton nom[-,-]`);
    // A database's song is shown among its slides like any other.
    expect(properties.line1.description).toMatch(/\n\nSlides \d+–\d+:\n/);
    expect(result.files).toEqual([expect.objectContaining({ written: true, lines: 1 })]);
  });

  it("refuses, before anybody is asked, a change that would leave a range's place to a guess", async () => {
    const asks = asked.length;
    const refused = await edit("plan_edits", byFile({
      edits: [{ path: "Libraries/Default/Partial.pro", boxIndex: 6, lineIndex: 0, text: "Que notre Dieu," }],
    }));
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/box 6 line 0: a text box has formatting that cannot be moved .* where it starts or ends in the new text is a guess\. Nothing was planned\.$/);
    expect(asked).toHaveLength(asks);
  });

  it("writes to a Cloud workspace, telling the person it is Cloud first", async () => {
    const cloudDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-mcp-database-cloud-")));
    const cloud = createWritableWorkspace(cloudDir, { cloud: true });
    fs.writeFileSync(path.join(cloud, "imprint.cloud"), "{}");
    putPresentation(cloud, "Song", presentationRoot(), { lastShared: "synced" });
    const asks: ElicitRequest[] = [];
    const { client, call: cloudCall } = await connect(cloud, { backupDir: path.join(cloudDir, "Backups") }, { elicitation: { form: {} } });
    client.setRequestHandler(ElicitRequestSchema, (request) => {
      asks.push(request);
      return { action: "accept", content: { line1: true } };
    });
    try {
      const song = "Libraries/Default/Song.pro";
      const planned = (await cloudCall("plan_edits", byFile({ edits: [{ path: song, boxIndex: 6, lineIndex: 0, text: "Que ton nom" }] }))).json();
      const result = (await cloudCall("apply_edits", { planId: planned.planId })).json();
      const { message } = asks[0].params as { message: string };
      // What it writes into, by name and as a Cloud workspace, then the Cloud warning before anything else, saying Cloud only once.
      expect(message).toMatch(/^Writing to [^(/]+ \(Cloud workspace\)\. /);
      expect(message).toContain(`(Cloud workspace). ${createI18n("en").t.tools.presentations.cloudWrite}`);
      expect(message).not.toContain(createI18n("en").t.tools.presentations.cloudIntro);
      expect(message).toMatch(/only one of the two changes survives the next sync/);
      expect(result.files).toEqual([expect.objectContaining({ written: true, lines: 1 })]);
      const read = (await cloudCall("read_presentation", { path: song })).json();
      expect(read.slides[6].textBoxes[0].lines[0]).toBe("Que ton nom");
    } finally {
      await client.close();
      fs.rmSync(cloudDir, { recursive: true, force: true });
    }
  });
});

/** Every snapshot in a database's store, for telling whether a run changed it. */
function snapshots(root: string): Uint8Array[] {
  const db = new sqlite!.DatabaseSync(storeOf(root), { readOnly: true });
  const all = db.prepare("SELECT snapshot FROM workspace_streams ORDER BY document_id").all() as { snapshot: Uint8Array }[];
  db.close();
  return all.map((row) => row.snapshot);
}

// The server opens one workspace at a time, but the apply it shares with the
// desktop app still takes a plan across several, and keeps its guards there.
suite("a plan across two databases", () => {
  it("refuses the whole call, writing in neither, when ProPresenter has a later database open", async () => {
    const dirs = [0, 1].map(() => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-mcp-two-workspaces-"))));
    const workspaces = dirs.map((dir) => createWritableWorkspace(dir));
    for (const root of workspaces) putPresentation(root, "Song", presentationRoot());
    const roots = await openRoots(workspaces);
    const store = new PlanStore();
    const planned = await planSlideEdits(
      roots,
      store,
      roots.map((root) => ({ path: path.join(root, "Libraries", "Default", "Song.pro"), boxIndex: 6, lineIndex: 0, text: "Que ton nom" }))
    );
    const plan = store.take(planned.planId)!;
    const before = roots.map(snapshots);
    // ProPresenter has the second database open.
    const open = new sqlite!.DatabaseSync(storeOf(roots[1]));
    open.prepare("SELECT count(*) FROM workspace_streams").get();
    try {
      // Every database is taken before any is written, so the first is
      // not written either, and the call is refused while nothing has been.
      await expect(applyAcross(roots, plan, new Set([1, 2]), path.join(dirs[0], "Backups"))).rejects.toThrow(/Quit ProPresenter/);
      expect(roots.map(snapshots)).toEqual(before);
      // And the first database was let go: ProPresenter can take it again.
      const after = new sqlite!.DatabaseSync(storeOf(roots[0]));
      after.exec("BEGIN IMMEDIATE");
      after.exec("ROLLBACK");
      after.close();
    } finally {
      open.close();
      for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
