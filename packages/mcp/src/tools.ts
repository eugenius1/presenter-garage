import type { McpServer, RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  CATALOGUE,
  countOf,
  OUT,
  outFolder,
  PAGE,
  readIn,
  SWITCHED,
  writesWorkspace,
  writeWhole,
  whole,
  type OperationContext,
} from "@presenter-garage/node/operations/catalogue";
import type { WorkspaceSession } from "@presenter-garage/node/session";
import { UserError } from "@presenter-garage/node/workspace";
import { answer } from "./answer";

/**
 * The catalogue's operations as MCP tools (`packages/node/src/operations/`):
 * each its name, description and input as the catalogue says them, and what
 * only this surface adds -- the hints a client reads, a long answer paged,
 * and, for the operations that ask the person or show them a page, the
 * server's own run (`own`).
 *
 * With `workspaceReadOnly`, nothing that may write into a workspace is
 * offered (`writesWorkspace()`); what writes only outside every workspace,
 * `out` included, still is.
 */

/** The server's own run of an operation, by name: it asks the person, or shows them a page. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type OwnRun = (args: any, signal: AbortSignal) => Promise<unknown>;

const READS = { readOnlyHint: true, idempotentHint: true, openWorldHint: false } as const;
/** Each call makes a folder or a plan of its own, so calling again adds one: not idempotent, though nothing there before changes. */
const WRITES = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;
const APPLIES = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false } as const;

const OFFSET = whole().optional().describe("Where in the list to start: 0, or a page's `page.next`.");

/**
 * How long the pages after the first are answered from the reading the first
 * was: one reading of a whole workspace can take seconds, and each page read
 * afresh would repeat it all, and could shift under the model between pages.
 */
const PAGES_KEPT_MS = 10 * 60 * 1000;

/**
 * How a growing answer is paged, and with `out` written whole: said once,
 * in the server's instructions, rather than on every tool that grows. Each
 * such tool's `offset` and `out` say where to look.
 */
export const PAGING =
  "A tool that takes `offset` answers its list a page at a time, from `offset`, a list grouped by folder or file " +
  "paged by the entries in each; `page` says how many there are, " +
  "and its `next`, when there are more, is the offset to read on from. The first page is read afresh; the ones after " +
  "it, asked with the same arguments, come from that same reading for a few minutes. With `out` instead, nothing is " +
  "paged: the whole answer is written to a new folder inside it, and the answer says where, with counts. Prefer it " +
  "for a whole workspace: the lyrics stay on disk.";

/**
 * One page of the first list `keys` names in `result`, and where the list
 * goes on. A list whose entries hold their own lists, under the key `items`
 * names for it, is paged by those: an entry cut by a page is answered with
 * the part of its list on that page.
 */
function paged(result: unknown, keys: readonly string[], offset: number, size: number, items: Readonly<Record<string, string>> = {}): unknown {
  if (typeof result !== "object" || result === null) return result;
  const record = result as Record<string, unknown>;
  const key = keys.find((k) => Array.isArray(record[k]));
  // A list that holds nothing is left out of an answer: past its end all the same.
  if (!key) {
    if (offset > 0) throw new UserError(`There are only 0: offset ${offset} is past the end.`);
    return result;
  }
  const all = record[key] as unknown[];
  const inner = items[key];
  const total = countOf(all, inner);
  if (offset > 0 && offset >= total) throw new UserError(`There are only ${total}: offset ${offset} is past the end.`);
  let page: unknown[];
  if (inner === undefined) page = all.slice(offset, offset + size);
  else {
    page = [];
    let at = 0;
    for (const entry of all as Record<string, unknown[]>[]) {
      const own = entry[inner] ?? [];
      const from = Math.max(offset - at, 0);
      const to = Math.min(offset + size - at, own.length);
      if (from < to) page.push({ ...entry, [inner]: own.slice(from, to) });
      at += own.length;
      if (at >= offset + size) break;
    }
  }
  const shown = Math.min(size, total - offset);
  const next = offset + shown < total ? offset + shown : undefined;
  return { ...record, [key]: page, page: { offset, shown, total, ...(next !== undefined && { next }) } };
}

/**
 * Register every operation the server offers, each running in the context
 * `context` gives a call. Answers the tools that edit, for the server to
 * offer only while the workspace open can be backed up.
 */
export function registerOperations(
  server: McpServer,
  session: WorkspaceSession,
  context: (signal: AbortSignal) => OperationContext,
  own: Record<string, OwnRun>
): RegisteredTool[] {
  const workspaceReadOnly = session.workspaceReadOnly;
  const editing: RegisteredTool[] = [];
  /**
   * Each growing answer read whole, by operation, workspace and what it was
   * asked, for the pages after the first: a model reading two lists in turn
   * reads on in each from the reading its first page was.
   */
  const kept = new Map<string, { at: number; result: unknown }>();
  for (const operation of CATALOGUE) {
    if (workspaceReadOnly && writesWorkspace(operation)) continue;
    const run: OwnRun | undefined =
      own[operation.name] ?? (operation.run && ((args, signal) => operation.run!(args, context(signal))));
    if (!run) throw new Error(`${operation.name} has no run on this server.`);
    const tool = server.registerTool(
      operation.name,
      {
        title: operation.title,
        description: operation.description,
        inputSchema: {
          ...operation.input,
          ...(operation.grows && { offset: OFFSET, out: OUT.optional() }),
        },
        // A growing answer can be written to `out`, so its tool is said to write, outside the workspace.
        annotations: operation.touches === "applies" ? APPLIES : operation.touches === "reads" && !operation.grows ? READS : WRITES,
      },
      (args: Record<string, unknown>, { signal }: { signal: AbortSignal }) =>
        answer(async () => {
          if (!operation.grows) return run(args, signal);
          const { offset = 0, out: given, ...rest } = args as { offset?: number; out?: string };
          if (given === undefined) {
            const now = Date.now();
            for (const [k, { at }] of kept) if (now - at >= PAGES_KEPT_MS) kept.delete(k);
            const at = await session.get();
            const key = `${operation.name}:${at.serial}:${JSON.stringify(rest)}`;
            const last = offset > 0 ? kept.get(key) : undefined;
            if (last) return paged(last.result, operation.grows.keys, offset, operation.grows.page ?? PAGE, operation.grows.items);
            const result = await run(rest, signal);
            // Switched while it was read, it could be either workspace's: kept under neither, nor given.
            if (!readIn(session, at).stillOpen()) throw new UserError(SWITCHED);
            kept.set(key, { at: now, result });
            return paged(result, operation.grows.keys, offset, operation.grows.page ?? PAGE, operation.grows.items);
          }
          if (operation.writeOut) return operation.writeOut(rest, context(signal), given);
          // Refused before the whole workspace is read for it, and kept out of the workspace that was read: one
          // switched to while it was read could be another, so then nothing is written.
          outFolder(given);
          const read = readIn(session, await session.get());
          const result = (await run(rest, signal)) as Record<string, unknown>;
          return writeWhole(operation.name, operation.grows.keys, result, given, read, [], operation.grows.items);
        })
    );
    if (operation.editing) editing.push(tool);
  }
  return editing;
}
