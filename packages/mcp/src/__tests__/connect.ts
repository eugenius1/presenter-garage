import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { ClientCapabilities } from "@modelcontextprotocol/sdk/types.js";
import { UserError } from "@presenter-garage/node/workspace";
import { WorkspaceSession, type SessionOptions } from "@presenter-garage/node/session";
import { createServer, type ServerOptions } from "../server";

/** What a test starts a server with: the server's options, and the session's. */
export type TestOptions = ServerOptions & SessionOptions;

/**
 * Where an answer may say back a string the call sent: the workspace's
 * root, said once, and a `path` naming the file an entry is about.
 * `insert` is one of two words, which a line added says it was; and that
 * line's `after`, its words, so two added beside one line can be told apart.
 */
const SAID_AGAIN = new Set(["root", "path", "insert"]);

/** Where an answer names a folder of its own outside the workspace, though a test may put one inside another workspace. */
const ITS_OWN = new Set(["backupDir", "backupFolder", "backup"]);

/**
 * What every answer in the suite is held to (docs/adr/0004-mcp-payloads.md):
 * nothing that holds nothing (an empty string, an empty list or null; an
 * empty line in a list of lines is a line), no absolute path inside the
 * workspace (said relative to its `root`), and no string the call sent in
 * said back, but where `SAID_AGAIN` allows it or as an added line's `after`. The rules the call tried are
 * its own data, so what a finding names of them is not counted.
 */
export function heldToShape(name: string, args: Record<string, unknown>, answer: unknown, roots: readonly string[]): string[] {
  // A team's rules.json is handed over whole, for the model to compile anew, and its files are where the team keeps them.
  if (name === "read_rules" || name === "save_rules") return [];
  const wrong: string[] = [];
  const sent = new Set<string>();
  const collect = (value: unknown, key?: string) => {
    if (key === "rules") return;
    if (typeof value === "string") sent.add(value);
    else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) collect(v, Array.isArray(value) ? key : k);
  };
  collect(args);
  const inside = (text: string) => roots.some((root) => text.startsWith(`${root}${path.sep}`));
  const walk = (value: unknown, at: string, key: string | undefined, inList: boolean, again = false) => {
    if (value === null) wrong.push(`${at} is null`);
    else if (value === "" && !inList) wrong.push(`${at} is an empty string`);
    else if (Array.isArray(value)) {
      if (value.length === 0) wrong.push(`${at} is an empty list`);
      value.forEach((item, i) => walk(item, `${at}[${i}]`, key, true));
    } else if (typeof value === "object") {
      const added = "insert" in value;
      for (const [k, v] of Object.entries(value)) walk(v, `${at}.${k}`, k, false, added && k === "after");
    }
    else if (typeof value === "string") {
      if (inside(value) && !ITS_OWN.has(key ?? "")) wrong.push(`${at} is an absolute path inside the workspace: ${value}`);
      if (sent.has(value) && !again && !SAID_AGAIN.has(key ?? "") && !roots.includes(value)) wrong.push(`${at} says back what the call sent: ${value}`);
    }
  };
  walk(answer, name, undefined, false);
  return wrong;
}

/**
 * Call a tool and unwrap its one text answer, held to `heldToShape()` on
 * the way: the roots of the workspaces open as the call began and ended,
 * when `roots` gives them.
 */
export async function callTool(client: Client, name: string, args: Record<string, unknown> = {}, roots?: () => (string | undefined)[]) {
  const before = roots?.() ?? [];
  const result = await client.callTool({ name, arguments: args });
  const text = (result.content as { type: string; text: string }[])[0].text;
  if (!result.isError && roots) {
    const open = [...before, ...roots()].filter((root): root is string => root !== undefined);
    const wrong = heldToShape(name, args, JSON.parse(text), open);
    if (wrong.length > 0) throw new Error(`${name}'s answer is not lean:\n${wrong.join("\n")}`);
  }
  return { isError: !!result.isError, text, json: () => JSON.parse(text) };
}

/**
 * A server on the given workspace, and a client talking to it over an
 * in-memory pipe. ProPresenter 22's registry is this computer's only when a
 * test says so, so nothing on the machine running the tests can change them.
 */
export async function connect(
  /** The workspace to start on, as though it were ProPresenter's own, or why there is none. */
  folder: string | { problem: string },
  options: TestOptions = {},
  capabilities: ClientCapabilities = {},
  /** Handlers the client needs before it connects: the server asks for its roots as soon as it has. */
  setUp?: (client: Client) => void
) {
  const session = new WorkspaceSession({
    registered: async () => [],
    // Beside the test's backups, never this computer's own.
    ...(options.backupDir !== undefined && { journalsDir: path.join(path.dirname(options.backupDir), "Journals") }),
    findDefault: async () => {
      if (typeof folder === "string") return folder;
      throw new UserError(folder.problem);
    },
    ...options,
  });
  // A folder that cannot be read fails the test here, as it would have stopped a server started on it.
  if (typeof folder === "string") await session.open(folder, "default");
  else await session.openDefault();
  const server = createServer(session, options);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" }, { capabilities });
  setUp?.(client);
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  const roots = () => [session.peek()?.root];
  return { client, session, call: (name: string, args: Record<string, unknown> = {}) => callTool(client, name, args, roots) };
}

/** The lists of changes `plan_edits` takes under each file in `files`. */
const PER_FILE = new Set([
  "edits",
  "renameGroups",
  "swapMacros",
  "addMacros",
  "removeMacros",
  "moveSlides",
  "duplicateSlides",
  "addSlides",
  "removeSlides",
  "dropGroups",
  "applyStyles",
]);

/**
 * `plan_edits`' arguments from changes each written with its file beside
 * it, as a test reads most plainly: grouped by file into `files`, the only
 * form the tool takes, in the order each file is first named. Anything
 * else (`review`, `lang`, `renameGroupsNamed`) is passed as it is.
 */
export function byFile(args: Record<string, unknown>): Record<string, unknown> {
  const files = new Map<string, Record<string, unknown[]>>();
  const rest: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (!PER_FILE.has(key) || !Array.isArray(value)) {
      rest[key] = value;
      continue;
    }
    for (const { path, ...entry } of value as { path: string }[]) {
      const lists = files.get(path) ?? {};
      files.set(path, lists);
      (lists[key] ??= []).push(entry);
    }
  }
  return { ...rest, ...(files.size > 0 && { files: [...files].map(([path, lists]) => ({ path, ...lists })) }) };
}

/** Every presentation a `list_presentations` answer lists, its folder beside each: as a test reads them most plainly. */
type Listed = { file: string } & Record<string, unknown>;

export function listedIn(answer: { folders?: { folder: string; presentations: (string | Listed)[] }[] }): ({ folder: string } & Listed)[] {
  return (answer.folders ?? []).flatMap(({ folder, presentations }) =>
    presentations.map((p) => (typeof p === "string" ? { folder, file: p } : { folder, ...p }))
  );
}
