import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { ElicitRequestSchema, type ElicitRequest } from "@modelcontextprotocol/sdk/types.js";
import { decodeGroupsDocument, decodeMacrosDocument } from "@presenter-garage/core/lib/configuration";
import { syntheticBridgeSong, syntheticGroupsFile, syntheticMacrosFile } from "@presenter-garage/core/lib/__tests__/synthetic";
import { workspaceDocument, workspacePresentation } from "@presenter-garage/core/lib/__tests__/workspace-fixtures";
import { sqlite } from "@presenter-garage/node/__tests__/workspace-db";
import { createWritableWorkspace, putConfiguration, putPresentation } from "@presenter-garage/node/__tests__/workspace-writable";
import { callTool, connect } from "./connect";

/**
 * A presentation in a ProPresenter 22 workspace put back as it read at an
 * earlier revision, through the server: its revisions listed, the revert
 * planned by `plan_slide_edits` as ordinary changes, the person asked to
 * confirm each, and the presentation written and read back.
 */

const suite = describe.skipIf(!sqlite);

suite("putting a presentation back through the server", () => {
  let dir: string;
  let editor: Client;
  let asked: ElicitRequest[];
  let call: (name: string, args?: Record<string, unknown>) => ReturnType<typeof callTool>;
  const song = "Libraries/Default/Song.pro";

  beforeAll(async () => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-mcp-revert-")));
    const root = createWritableWorkspace(dir);
    putPresentation(root, "Song", workspacePresentation(syntheticBridgeSong()));
    putConfiguration(root, "Groups", workspaceDocument("rv.data.ProGroupsDocument", decodeGroupsDocument(syntheticGroupsFile())));
    putConfiguration(root, "Macros", workspaceDocument("rv.data.MacrosDocument", decodeMacrosDocument(syntheticMacrosFile())));
    asked = [];
    ({ client: editor, call } = await connect(
      root,
      { backupDir: path.join(dir, "Backups"), reviewsDir: path.join(dir, "Reviews"), openUrl: async () => true },
      { elicitation: { form: {} } }
    ));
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

  it("lists the revisions, plans the revert as changes to tick, and writes it once the person confirms", async () => {
    // A slide's words edited and a group renamed, written as a person's edit would be.
    const changed = (
      await call("plan_slide_edits", {
        edits: [{ path: song, boxIndex: 0, lineIndex: 0, text: "Changed" }],
        renameGroups: [{ path: song, groupIndex: 2, name: "Pont" }],
      })
    ).json();
    expect((await call("apply_slide_edits", { planId: changed.planId })).json().files[0].written).toBe(true);

    const { revisions } = (await call("list_revisions", { path: song })).json();
    expect(revisions.map((r: { by: string }) => r.by)).toEqual(["upgrade", "presenterGarage"]);
    expect(revisions[1]).toMatchObject({ message: expect.stringMatching(/^Presenter Garage/), changes: 1 });
    expect(revisions[0]).not.toHaveProperty("version");
    expect(revisions.map((r: { openedOnly: boolean }) => r.openedOnly)).toEqual([false, false]);

    const planned = (await call("plan_slide_edits", { revert: { path: song, revision: revisions[0].id } })).json();
    expect(planned.revert).toMatchObject({ id: revisions[0].id });
    expect(planned.files[0].lines).toEqual([expect.objectContaining({ before: "Changed", after: "A tidy line" })]);
    expect(planned.files[0].changes).toEqual([expect.objectContaining({ kind: "renameGroup", after: expect.objectContaining({ name: "Bridge" }) })]);

    const result = (await call("apply_slide_edits", { planId: planned.planId })).json();
    expect(Object.keys((asked.at(-1)!.params as { requestedSchema: { properties: object } }).requestedSchema.properties)).toEqual(["line1", "change2"]);
    expect(result.files).toEqual([expect.objectContaining({ written: true })]);

    const read = (await call("read_presentation", { path: song })).json();
    expect(read.slides[0].textBoxes[0].lines[0]).toBe("A tidy line");
    expect(read.groups.map((g: { name: string }) => g.name)).toContain("Bridge");
    expect((await call("list_revisions", { path: song })).json().revisions).toHaveLength(3);
  });

  it("plans a revert into a review folder for the person to choose on its page", async () => {
    // The person's edit of the first test, which has a time, unlike the upgrade.
    const [, edited] = (await call("list_revisions", { path: song })).json().revisions;
    const changed = (await call("plan_slide_edits", { edits: [{ path: song, boxIndex: 1, lineIndex: 0, text: "Elsewhere" }] })).json();
    await call("apply_slide_edits", { planId: changed.planId });
    const out = path.join(dir, "out");
    fs.mkdirSync(out);
    const planned = (await call("plan_slide_edits", { revert: { path: song, revision: edited.id }, out })).json();
    expect(planned).toMatchObject({ revert: { id: edited.id, by: "presenterGarage", at: edited.to }, presentations: 1, chosen: 3 });
    expect(path.dirname(planned.review)).toBe(out);
  });

  it("takes a revert alone, and says what it cannot put back", async () => {
    const both = await call("plan_slide_edits", {
      revert: { path: song, revision: "1@1" },
      edits: [{ path: song, boxIndex: 0, lineIndex: 0, text: "x" }],
    });
    expect(both.isError).toBe(true);
    expect(both.text).toMatch(/Give `revert` alone/);
    expect((await call("plan_slide_edits", { revert: { path: song, revision: "1@1" } })).text).toMatch(/no revision 1@1/);
  });

  it("lists no revisions outside a workspace's presentations", async () => {
    const answer = await call("list_revisions", { path: "Libraries/Default/Nothing.pro" });
    expect(answer.isError).toBe(true);
  });
});
