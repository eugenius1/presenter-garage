import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { syntheticTextPresentation } from "@presenter-garage/core/lib/__tests__/synthetic";
import { CATALOGUE, readIn, writeWhole, type OperationContext } from "@presenter-garage/node/operations/catalogue";
import { WorkspaceSession } from "@presenter-garage/node/session";
import { registerOperations, type OwnRun } from "../tools";
import { callTool } from "./connect";

/**
 * A growing answer read while the workspace is switched is neither kept for
 * its next pages nor written to `out`: it could be either workspace's. And
 * no workspace is opened while one is written to `out`, which was checked
 * against the workspace open, not the one opened next.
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

/**
 * A server whose `list_presentations` answers three presentations, or what
 * `answer` holds in place of its `folders`, opening `second` as it reads
 * while `switching`.
 */
async function serve(answer: { folders?: unknown[] } = { folders: [{ folder: "Libraries/Default", presentations: ["A.pro", "B.pro", "C.pro"] }] }) {
  const session = new WorkspaceSession({ registered: async () => ({ workspaces: [] }), workspaceReadOnly: true });
  await session.open(first, "default");
  const state = { switching: false, reads: 0 };
  const own: Record<string, OwnRun> = Object.fromEntries(CATALOGUE.filter((o) => !o.run).map((o) => [o.name, async () => ({})]));
  own.list_presentations = async () => {
    state.reads++;
    if (state.switching) await session.open(second, "approved");
    // An empty list is left out of an answer, as the operations leave it.
    return answer.folders?.length ? answer : {};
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

describe("a growing list left out for holding nothing", () => {
  it("is answered without a page, and any offset into it is past its end", async () => {
    const { call } = await serve({ folders: [] });
    const first = (await call({})).json();
    expect(first).not.toHaveProperty("page");
    const past = await call({ offset: 1 });
    expect([past.isError, past.text]).toEqual([true, expect.stringMatching(/There are only 0: offset 1 is past the end/)]);
  });
});

describe("a list grouped by folder", () => {
  it("is paged by the presentations in each, a folder cut by a page going on in the next", async () => {
    const names = (n: number, prefix: string) => Array.from({ length: n }, (_, i) => `${prefix}${i}.pro`);
    const { call } = await serve({ folders: [{ folder: "A", presentations: names(70, "a") }, { folder: "B", presentations: names(80, "b") }] });
    const first = (await call({})).json();
    expect(first.folders.map((f: { folder: string; presentations: string[] }) => [f.folder, f.presentations.length])).toEqual([["A", 70], ["B", 30]]);
    expect(first.page).toEqual({ offset: 0, shown: 100, total: 150, next: 100 });
    const last = (await call({ offset: 100 })).json();
    expect(last.folders).toEqual([{ folder: "B", presentations: names(80, "b").slice(30) }]);
    expect(last.page).toEqual({ offset: 100, shown: 50, total: 150 });
  });
});

describe("an answer written whole to `out`", () => {
  const whole = { notes: [1, 2], said: "yes" };
  /** A session with `first` open. */
  async function opened() {
    const session = new WorkspaceSession({ registered: async () => ({ workspaces: [] }), workspaceReadOnly: true });
    await session.open(first, "default");
    return session;
  }
  const listing = (dir: string) => (fs.existsSync(dir) ? fs.readdirSync(dir) : []);

  it("is written whole, and answered with its counts", async () => {
    const session = await opened();
    const answer = await writeWhole("read_review", ["notes"], whole, path.join(tmp, "whole"), readIn(session));
    expect(answer).toMatchObject({ said: "yes", counts: { notes: 2 } });
    expect(JSON.parse(fs.readFileSync(answer.file, "utf8"))).toEqual(whole);
  });

  it("counts a list left out for holding nothing as none", async () => {
    const session = await opened();
    const answer = await writeWhole("check_presentations", ["files"], { filesChecked: 3 }, path.join(tmp, "empty"), readIn(session));
    expect(answer.counts).toEqual({ files: 0 });
  });

  it("is written nowhere once another workspace is open, though `out` is outside the one it was read from", async () => {
    const session = await opened();
    const read = readIn(session);
    await session.open(second, "approved");
    const out = path.join(second, "results");
    await expect(writeWhole("read_review", ["notes"], whole, out, read)).rejects.toThrow("switched while it was being read");
    expect(listing(out)).toEqual([]);
  });

  it("is written before a workspace asked for while it is written opens, never into it once it has", async () => {
    const session = await opened();
    const out = path.join(second, "held");
    const seen: string[][] = [];
    session.onChange(() => seen.push(listing(out)));
    // Read and ready before the write begins, so only the session's hold keeps it from opening first.
    const pending = await session.prepare(second, "approved");
    const writing = writeWhole("read_review", ["notes"], whole, out, readIn(session));
    const [answer] = await Promise.all([writing, pending.commit()]);
    // The switch waited for the write: by the time it opened, the file was there, whole.
    expect(seen).toEqual([[path.basename(answer.out)]]);
    expect(session.peek()?.root).toBe(second);
  });
});
