import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { ElicitRequestSchema, type ElicitRequest } from "@modelcontextprotocol/sdk/types.js";
import { syntheticGroupsFile, syntheticMacrosFile } from "@presenter-garage/core/lib/__tests__/synthetic";
import { readSource } from "@presenter-garage/node/commands/source";
import { writeLibrary, type SongSpec } from "@presenter-garage/node/__tests__/songs";
import { connect } from "./connect";

/**
 * From a comparison to the base workspace reading as the person chose, end to
 * end through the server: compare_workspaces, a decisions.json as the report
 * saves one, plan_sync making a review the page shows, and
 * apply_edits writing what was left ticked there.
 */

const UUID = "5a1e0000-0000-4000-8000-000000000002";
const ANNEX: SongSpec = {
  name: "Gloire",
  uuid: UUID,
  groups: [{ name: "Refrain", slides: [{ lines: ["Gloire à toi", "pour toujours"], macros: ["Louange"] }] }],
};
const MAIN: SongSpec = {
  name: "Gloire",
  uuid: UUID,
  groups: [{ name: "Chorus", slides: [{ lines: ["Gloire à toi", "à jamais"], macros: ["Bienvenue"] }] }, { name: "Fin", slides: [["Amen"]] }],
};

let dir: string;
let main: string;
let annex: string;
let asked: ElicitRequest[];
let opened: string[];
const clients: { close(): Promise<void> }[] = [];

function library(root: string, spec: SongSpec) {
  writeLibrary(path.join(root, "Libraries"), { "Chants/Gloire.pro": spec });
  fs.mkdirSync(path.join(root, "Configuration"), { recursive: true });
  fs.writeFileSync(path.join(root, "Configuration", "Groups"), syntheticGroupsFile());
  fs.writeFileSync(path.join(root, "Configuration", "Macros"), syntheticMacrosFile());
}

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pp-sync-")));
  main = path.join(dir, "main");
  annex = path.join(dir, "annex");
  library(main, MAIN);
  library(annex, ANNEX);
  asked = [];
  opened = [];
});

afterAll(async () => {
  for (const client of clients) await client.close();
});

async function server() {
  const { client, call } = await connect(
    main,
    {
      backupDir: path.join(dir, "Backups"),
      reviewsDir: path.join(dir, "Reviews"),
      openUrl: async (url) => (opened.push(url), true),
      registered: async () => ({ workspaces: [{ root: main, name: "Main", active: true, cloud: false, schemaVersion: "22.9.0" }] }),
    },
    { elicitation: { form: {} } },
    (c) =>
      c.setRequestHandler(ElicitRequestSchema, (request) => {
        asked.push(request);
        return { action: "accept", content: {} };
      })
  );
  clients.push(client);
  return call;
}

const get = (url: string) =>
  new Promise<number>((resolve, reject) => http.get(url, (res) => (res.resume(), resolve(res.statusCode!))).on("error", reject));

/** compare_workspaces, then a decisions.json choosing `choose(item)` for every item of every pair. */
async function compared(call: Awaited<ReturnType<typeof server>>, choose: (item: string) => "a" | "b" | "skip") {
  const result = (await call("compare_workspaces", { other: annex, out: path.join(dir, "compare") })).json();
  const compare = JSON.parse(fs.readFileSync(result.files.json, "utf8"));
  const decisions = path.join(dir, "decisions.json");
  fs.writeFileSync(
    decisions,
    JSON.stringify({
      format: "presenter-garage/decisions",
      version: 2,
      compare: { a: { label: compare.a.label, root: compare.a.root }, b: { label: compare.b.label, root: compare.b.root } },
      decisions: compare.pairs.map((pair: any) => ({
        id: pair.id,
        pick: "mixed",
        fingerprint: pair.fingerprint,
        items: Object.fromEntries(pair.differences.flatMap((d: any) => d.items.map((item: any) => [item.id, choose(item.id)]))),
      })),
    })
  );
  return { compare: path.dirname(result.files.json), decisions };
}

describe("plan_sync", () => {
  it("plans what the decisions take into a review, writes nothing, and apply_edits writes what was ticked", async () => {
    const call = await server();
    const { compare, decisions } = await compared(call, () => "b");
    const before = fs.readFileSync(path.join(main, "Libraries", "Chants", "Gloire.pro"));
    asked = [];
    const result = await call("plan_sync", { compare, decisions, review: path.join(dir, "out") });
    expect(result.isError, result.text).toBe(false);
    expect(result.text).not.toMatch(/jamais|toujours/);
    const planned = result.json();
    expect(asked.map((a) => (a.params as { message: string }).message)).toEqual([expect.stringContaining(`Read this workspace again, to plan the changes your decisions take from it?\n\n${annex}\n\nThey would go into:\nMain (local workspace)\n${main}\n\n`)]);
    expect(planned).toMatchObject({ answer: "accept", presentations: 1, opened: "browser", sync: { planned: 4, notPlanned: 0 } });
    expect(fs.readdirSync(planned.review).sort()).toEqual(["choices.json", "plan.json", "review.html", "runs.json", "sync.json", "sync.txt"]);
    expect(fs.readFileSync(path.join(main, "Libraries", "Chants", "Gloire.pro"))).toEqual(before);

    expect(await get(`${planned.url}review.json`)).toBe(200);
    const applied = (await call("apply_edits", { review: planned.review })).json();
    expect(applied.files.map((f: { written: boolean }) => f.written)).toEqual([true]);
    const [song] = (await readSource({ label: "main", path: main })).songs;
    expect(song.groups).toEqual((await readSource({ label: "annex", path: annex })).songs[0].groups);
  });

  it("refuses a comparison whose base is not the workspace open", async () => {
    const call = await server();
    const { compare, decisions } = await compared(call, () => "b");
    const json = path.join(compare, "compare.json");
    const doc = JSON.parse(fs.readFileSync(json, "utf8"));
    fs.writeFileSync(json, JSON.stringify({ ...doc, base: "b" }));
    const result = await call("plan_sync", { compare, decisions, review: path.join(dir, "out") });
    expect(result.text).toContain("Open the base with switch_workspace first");
  });

  it("makes no review when nothing is taken, only the report", async () => {
    const call = await server();
    const { compare, decisions } = await compared(call, () => "a");
    const planned = (await call("plan_sync", { compare, decisions, review: path.join(dir, "out") })).json();
    expect(planned).toMatchObject({ answer: "accept", sync: { planned: 0, kept: 4 } });
    expect(fs.readdirSync(planned.out).sort()).toEqual(["sync.json", "sync.txt"]);
    expect(opened).toEqual([]);
  });
});
