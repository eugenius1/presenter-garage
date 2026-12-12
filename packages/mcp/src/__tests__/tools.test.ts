import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { syntheticTextPresentation } from "@presenter-garage/core/lib/__tests__/synthetic";
import { CATALOGUE, type OperationContext } from "@presenter-garage/node/operations/catalogue";
import { WorkspaceSession } from "@presenter-garage/node/session";
import { registerOperations, type OwnRun } from "../tools";
import { callTool } from "./connect";

/**
 * A growing answer read while the workspace is switched is neither kept for
 * its next pages nor written to `out`: it could be either workspace's.
 */

let tmp: string;
let first: string;
let second: string;

function library(name: string): string {
  const root = path.join(tmp, name);
  fs.mkdirSync(path.join(root, "Libraries", "Default"), { recursive: true });
  fs.writeFileSync(path.join(root, "Libraries", "Default", `${name} Song.pro`), syntheticTextPresentation(`${name} Song`));
  return root;
}

beforeAll(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pg-mcp-tools-")));
  first = library("First");
  second = library("Second");
});

afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** A server whose `list_presentations` answers three presentations, opening `second` as it reads while `switching`. */
async function serve() {
  const session = new WorkspaceSession({ registered: async () => [], workspaceReadOnly: true });
  await session.open(first, "default");
  const state = { switching: false, reads: 0 };
  const own: Record<string, OwnRun> = Object.fromEntries(CATALOGUE.filter((o) => !o.run).map((o) => [o.name, async () => ({})]));
  own.list_presentations = async () => {
    state.reads++;
    if (state.switching) await session.open(second, "approved");
    return { presentations: ["A", "B", "C"].map((name) => ({ name })) };
  };
  const server = new McpServer({ name: "test", version: "0" });
  registerOperations(server, session, () => ({ session }) as unknown as OperationContext, own);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  return { state, call: (args: Record<string, unknown>) => callTool(client, "list_presentations", args) };
}

describe("a growing answer read while the workspace is switched", () => {
  it("is not kept for the pages after it, nor answered", async () => {
    const { state, call } = await serve();
    state.switching = true;
    const switched = await call({});
    expect([switched.isError, switched.text]).toEqual([true, expect.stringMatching(/switched while it was being read/)]);
    state.switching = false;
    // The next page is read afresh, from the workspace open now: nothing was kept to answer it from.
    const next = (await call({ offset: 1 })).json();
    expect(next.page).toMatchObject({ offset: 1, total: 3 });
    expect(state.reads).toBe(2);
  });

  it("is not written to `out`", async () => {
    const { state, call } = await serve();
    const out = path.join(tmp, "out");
    state.switching = true;
    const switched = await call({ out });
    expect([switched.isError, switched.text]).toEqual([true, expect.stringMatching(/switched while it was being read/)]);
    expect(fs.existsSync(out) ? fs.readdirSync(out) : []).toEqual([]);
  });
});
