import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { connect, heldToShape } from "./connect";

/**
 * What every client is handed before it calls anything -- the tool list and
 * the server's instructions -- held to docs/adr/0004-mcp-payloads.md: a
 * budget, the sentences that keep the person's choices theirs, and the
 * shape plan_edits takes. What every answer is held to is in connect.ts's
 * `heldToShape()`, run on every call of the suite.
 */

/**
 * The tool list as JSON, the server's instructions, and plan_edits alone,
 * rounded up to the next thousand characters from their size once trimmed
 * (#153). A change that needs more raises the budget here, in the same PR,
 * saying why. Renaming presentations (#149) added two ways to ask for it,
 * a new name to a file and every copy of a song but the one kept marked,
 * and the sentence saying what refuses a rename: tools from 39,000, and
 * plan_edits from 12,000. Moving presentations to another library (#163)
 * added list_libraries, for a library that exists to be named, and a
 * sentence and an entry in plan_edits: tools from 41,000. Changing the
 * presentation playlists (#90) added `playlists` to plan_edits, seven lists
 * of one kind of change each, their fields said once, and a sentence:
 * tools from 42,000, and plan_edits from 13,000.
 */
const BUDGET = { tools: 44_000, instructions: 3_000, planEdits: 15_500 };

/** Said word for word where the model is told to plan, so no rewording can drop the person from it. */
const NEXT_FORM = "Then call apply_edits with the planId: the person is asked there, by their app, to confirm.";
const NEVER_CHOOSE = "When they say they are done, call apply_edits with `review`. Never choose for them.";

/** Each tool's sentences that keep the person's choices theirs, word for word. */
const GUARDS: Record<string, string[]> = {
  plan_edits: [NEXT_FORM, NEVER_CHOOSE],
  plan_revert: [NEXT_FORM, NEVER_CHOOSE],
  plan_sync: ["The decisions are a proposal, not the person's confirmation: never tick, untick or apply for them."],
  open_review: [
    "Never tick, untick or note anything for the person, and never edit the review folder's files: the choices are theirs.",
  ],
  apply_edits: [
    "where their client can ask, they confirm the chosen set once; where it cannot, their saved choices are taken as theirs, so never change them.",
  ],
};
const INSTRUCTIONS = [
  "the person is asked to confirm every change before anything is written, and each file is backed up first.",
  "Their choices and notes are theirs: never tick, untick or note anything for them, and never edit a review folder's files.",
];

let parent: string;
let dir: string;
let client: Client;
let call: Awaited<ReturnType<typeof connect>>["call"];
let tools: Tool[];

beforeAll(async () => {
  // The editing tools are listed only with a usable backup folder: one of its own, beside the workspace, not this computer's.
  parent = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pg-shapes-")));
  dir = path.join(parent, "Workspace");
  fs.mkdirSync(path.join(dir, "Libraries", "Default"), { recursive: true });
  ({ client, call } = await connect(dir, { backupDir: path.join(parent, "Backups") }));
  ({ tools } = await client.listTools());
});

afterAll(async () => {
  await client?.close();
  if (parent) fs.rmSync(parent, { recursive: true, force: true });
});

const tool = (name: string) => tools.find((t) => t.name === name)!;
type Schema = { properties?: Record<string, Schema>; items?: Schema; anyOf?: Schema[]; type?: string | string[] };

describe("the tool list", () => {
  it("stays within its budget, the instructions and plan_edits within their own", () => {
    expect(JSON.stringify(tools).length).toBeLessThanOrEqual(BUDGET.tools);
    expect(client.getInstructions()!.length).toBeLessThanOrEqual(BUDGET.instructions);
    expect(JSON.stringify(tool("plan_edits")).length).toBeLessThanOrEqual(BUDGET.planEdits);
  });

  it("keeps the person's choices theirs, word for word, in every tool that plans, applies or shows a review", () => {
    for (const [name, sentences] of Object.entries(GUARDS)) {
      for (const sentence of sentences) expect(tool(name).description, name).toContain(sentence);
    }
    for (const sentence of INSTRUCTIONS) expect(client.getInstructions()).toContain(sentence);
  });

  it("says how paging works once, in the instructions, not in each tool", () => {
    expect(client.getInstructions()).toContain("`page` says how many there are");
    for (const t of tools) expect(t.description, t.name).not.toContain("`page` says how many there are");
  });

  it("names no bound that is only JavaScript's largest safe integer", () => {
    expect(JSON.stringify(tools)).not.toContain(String(Number.MAX_SAFE_INTEGER));
  });
});

describe("plan_edits' schema", () => {
  const schema = () => tool("plan_edits").inputSchema as Schema;
  const perFile = () => schema().properties!.files.items!.properties!;

  it("takes every change under its file in `files`, beside only what spans files, the playlists, or says how to ask", () => {
    expect(Object.keys(schema().properties!).sort()).toEqual(["contextSlides", "files", "lang", "markDuplicates", "playlists", "renameGroupsNamed", "review"]);
  });

  it("gives no change a `path` of its own: the file's is said once", () => {
    const lists = Object.entries(perFile()).filter(([key]) => key !== "path");
    expect(lists.length).toBeGreaterThan(5);
    for (const [key, list] of lists) expect(Object.keys(list.items!.properties!), key).not.toContain("path");
  });

  it("takes several slides, or ranges of them, for a macro change", () => {
    for (const key of ["swapMacros", "addMacros", "removeMacros"]) {
      const slides = perFile()[key].items!.properties!.slides;
      expect(slides.items!.anyOf!.map((s) => s.type), key).toEqual(["integer", "object"]);
      expect(Object.keys(slides.items!.anyOf![1].properties!), key).toEqual(["from", "to"]);
    }
  });
});

describe("an answer about a workspace with nothing in it", () => {
  // `call` holds each answer to `heldToShape()`, so an empty list said would fail it.
  it("lists no folders, and finds no matches, rather than empty lists", async () => {
    expect((await call("list_presentations")).json()).toEqual({ root: dir, total: 0 });
    expect((await call("list_presentations", { text: "grace" })).json()).toEqual({ root: dir, filesSearched: 0 });
  });
});

describe("what every answer of the suite is held to", () => {
  const root = path.join(path.sep, "church");
  const said = (args: Record<string, unknown>, answer: unknown) => heldToShape("read_presentation", args, answer, [root]);

  it("finds nothing wrong with a lean answer", () => {
    const song = path.join(root, "Libraries", "Default", "Song.pro");
    expect(said({ path: song }, { root, name: "Song", slides: [{ slideIndex: 0, textBoxes: [{ lines: ["", "A line"] }] }] })).toEqual([]);
  });

  it("names what holds nothing, an absolute path inside the workspace, and what the call sent said back", () => {
    expect(said({ query: "Grace" }, { label: "", macros: [], group: null, file: path.join(root, "Song.pro"), query: "Grace" })).toEqual([
      "read_presentation.label is an empty string",
      "read_presentation.macros is an empty list",
      "read_presentation.group is null",
      `read_presentation.file is an absolute path inside the workspace: ${path.join(root, "Song.pro")}`,
      "read_presentation.query says back what the call sent: Grace",
    ]);
  });

  it("lets an added line say its words, and no other line", () => {
    const args = { files: [{ path: "Song.pro", edits: [{ text: "Added" }, { text: "Changed" }] }] };
    const lines = [{ n: 1, insert: "after", after: "Added" }, { n: 2, before: "Was", after: "Changed" }];
    expect(heldToShape("plan_edits", args, { root, files: [{ path: "Song.pro", lines }] }, [root])).toEqual([
      "plan_edits.files[0].lines[1].after says back what the call sent: Changed",
    ]);
  });
});
