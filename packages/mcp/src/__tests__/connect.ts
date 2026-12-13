import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { ClientCapabilities } from "@modelcontextprotocol/sdk/types.js";
import { UserError } from "@presenter-garage/node/workspace";
import { WorkspaceSession, type SessionOptions } from "@presenter-garage/node/session";
import { createServer, type ServerOptions } from "../server";

/** What a test starts a server with: the server's options, and the session's. */
export type TestOptions = ServerOptions & SessionOptions;

/** Call a tool and unwrap its one text answer. */
export async function callTool(client: Client, name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name, arguments: args });
  const text = (result.content as { type: string; text: string }[])[0].text;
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
  return { client, session, call: (name: string, args: Record<string, unknown> = {}) => callTool(client, name, args) };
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
