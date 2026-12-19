import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ElicitRequestSchema, type ElicitRequest, type ElicitResult } from "@modelcontextprotocol/sdk/types.js";
import { decodePlaylistsDocument } from "@presenter-garage/core/lib/playlists";
import { rawItems } from "@presenter-garage/core/lib/model";
import { readReview } from "@presenter-garage/node/review";
import { writeLibrary, writePlaylists } from "@presenter-garage/node/__tests__/songs";
import { reviewData } from "../review-view";
import { connect } from "./connect";

/**
 * Changing the presentation playlists through the MCP server, end to end:
 * planned with `plan_edits`' `playlists`, asked one tick box a change, and
 * written by `apply_edits` only as left ticked; or put on a review page.
 * A folder of `.pro` files, synthetic; ProPresenter is never running here.
 */

vi.mock("@presenter-garage/node/propresenter-running", () => ({ propresenterRunning: async () => false, isProPresenter: () => false }));

type Form = { message: string; requestedSchema: { properties: Record<string, { title: string; description: string }> } };
const form = (request: ElicitRequest) => request.params as unknown as Form;

let dir: string;
let show: string;
let asked: ElicitRequest[];
let reply: (request: ElicitRequest) => ElicitResult;
const clients: { close(): Promise<void> }[] = [];

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-mcp-playlists-")));
  show = path.join(dir, "ProPresenter");
  writeLibrary(show, { "Libraries/Default/Amazing Grace.pro": { name: "Amazing Grace", groups: [{ name: "Verse 1", slides: [["Amazing grace"]] }] } });
  writePlaylists(show, { "Services / Sunday": [{ path: "Libraries/Default/Amazing Grace.pro" }], Later: [] });
  asked = [];
  reply = (request) => ({ action: "accept", content: Object.fromEntries(Object.keys(form(request).requestedSchema.properties).map((k) => [k, true])) });
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
afterAll(async () => {
  for (const client of clients) await client.close();
});

async function server(reviewsDir?: string) {
  const { client, call } = await connect(
    show,
    { backupDir: path.join(dir, "Backups"), ...(reviewsDir && { reviewsDir, openUrl: async () => true }) },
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

const library = () => decodePlaylistsDocument(new Uint8Array(fs.readFileSync(path.join(show, "Playlists", "Library"))));
const entries = (name: string) => rawItems(library().root_node.playlists.playlists.find((p: any) => p.name === name)).map((item: any) => item.name);

const ASKS = {
  playlists: {
    add: [{ playlist: "Later", header: "Welcome" }],
    move: [{ playlist: "Services / Sunday", at: 0, name: "Amazing Grace", to: "Later" }],
  },
};

describe("changing playlists through the MCP server", () => {
  it("plans each change by number with a line saying it, writing nothing", async () => {
    const call = await server();
    const before = fs.readFileSync(path.join(show, "Playlists", "Library"));
    const planned = (await call("plan_edits", ASKS)).json();
    expect(planned.playlists).toEqual({
      path: "Playlists/Library",
      changes: [
        { n: 1, kind: "addEntry", summary: expect.stringMatching(/^Playlist .*Later.*Welcome/) },
        { n: 2, kind: "moveEntry", summary: expect.stringMatching(/^Playlist .*Sunday.*Amazing Grace/) },
      ],
    });
    expect(fs.readFileSync(path.join(show, "Playlists", "Library"))).toEqual(before);
  });

  it("asks one tick box a change, tells the person to quit ProPresenter, and writes only what is left ticked", async () => {
    const call = await server();
    const { planId } = (await call("plan_edits", ASKS)).json();
    reply = () => ({ action: "accept", content: { playlist1: true, playlist2: false } });
    const applied = (await call("apply_edits", { planId })).json();
    const [request] = asked;
    expect(Object.keys(form(request).requestedSchema.properties)).toEqual(["playlist1", "playlist2"]);
    expect(form(request).message).toMatch(/Quit ProPresenter first/);
    expect(applied.files).toEqual([expect.objectContaining({ name: "Playlists", written: true })]);
    expect(entries("Later")).toEqual(["Welcome"]);
  });

  it("refuses playlist changes beside a presentation renamed", async () => {
    const call = await server();
    const result = await call("plan_edits", { ...ASKS, files: [{ path: "Libraries/Default/Amazing Grace.pro", renamePresentations: [{ name: "Grace" }] }] });
    expect(result.text).toMatch(/renames or moves a presentation/);
  });

  it("refuses an entry named by a place that holds another", async () => {
    const call = await server();
    const result = await call("plan_edits", { playlists: { remove: [{ playlist: "Services / Sunday", at: 0, name: "Be Thou My Vision" }] } });
    expect(result.text).toMatch(/Nothing was planned/);
  });

  it("puts every change on a review page, each said and ticked", async () => {
    const reviews = path.join(dir, "Reviews");
    const call = await server(reviews);
    const out = path.join(dir, "review");
    const planned = (await call("plan_edits", { ...ASKS, review: out })).json();
    const data = reviewData(await readReview(planned.review, reviews));
    expect(data.files).toEqual([]);
    expect(data.playlists!.changes.map(({ n, kind }) => ({ n, kind }))).toEqual([
      { n: 1, kind: "addEntry" },
      { n: 2, kind: "moveEntry" },
    ]);
    expect(data.writing.playlists).toBe(true);
    expect(Object.keys(data.choices).sort()).toEqual(["1", "2"]);
  });
});
