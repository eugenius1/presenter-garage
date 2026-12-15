import { z } from "zod";
import { SWITCHED, type OpenedWorkspace, type WorkspaceSession } from "../session";
import type { Review } from "../review";
import { absoluteFolder, writeOut } from "../commands/out-folder";
import { labelOf, readSource, type ReadOptions, type Source } from "../commands/source";
import type { RecordedWorkspace } from "../recorded-workspaces";
import { UserError } from "../workspace";

/**
 * What an operation is, once, for every surface that offers it: its name,
 * what it takes, what it may touch, and whether its answer can grow with the
 * workspace. The MCP server makes a tool of each (`packages/mcp/src/tools.ts`);
 * the command line a command (`packages/cli/src/commands.ts`).
 *
 * Nothing here writes a presentation: an operation that writes one only
 * plans it, and applying a plan is a surface's own, which asks the person
 * (AGENTS.md's guard 3) before `applyPlan()` writes.
 */

/**
 * What an operation may touch, which decides where it is offered. Two
 * write only outside every workspace, and are offered even where no
 * workspace may be written (`writesWorkspace()` in `catalogue.ts`):
 *
 * - `reads`: nothing; a result that can grow may still be written to `out`.
 * - `writes`: files of its own, only into a new folder inside `out`, or the
 *   team's `rules.json` in the rules folder; refused inside a workspace.
 *
 * Two may write into a workspace, and are offered only where one may be:
 *
 * - `plans`: a plan of edits to the workspace, in memory or in a review
 *   folder, which applying writes into it.
 * - `applies`: the workspace, through `applyPlan()`, once the person chose.
 */
export type Touches = "reads" | "writes" | "plans" | "applies";

/** The person's answer to a question only they may answer. */
export type Answer = "accept" | "decline" | "cancel";

/**
 * What the person is asked to approve: reading a workspace other than the one
 * open. Never the model's to answer. A command line asks nothing: it reads
 * only the workspaces named on it, or in a file named on it (plan-sync's
 * compare.json), and naming one is the person's leave.
 */
export interface Approval {
  /** What the person is asked. */
  message: string;
  /** Said, as a refusal, by a surface that cannot ask its person anything. */
  cannotAsk: string;
  /** What is left as it was when no answer comes: "nothing was compared". */
  unchanged: string;
}

/** How a page reached the person: through their client, in the browser, or not at all. */
export type Opened = "client" | "browser" | "notOpened";

/** A page put in front of the person: where it is, and whether it reached them. */
export interface PageShown {
  url: string;
  opened: Opened;
  /** What to do next, said for whoever called. */
  next: string;
}

/** Where the workspaces on this computer are looked for; a test names its own. */
export interface SourcesDirs {
  workspaces?: string;
  folders?: string;
  documents?: string;
  /** What ProPresenter 20 or 21 records of its workspaces, in place of this system's own record. */
  recorded?: readonly RecordedWorkspace[];
}

/**
 * How a surface reads a whole workspace, beyond what the operation asks:
 * what it calls it, the `.pro` folder it was made from (for the edit dates
 * before the upgrade, where ProPresenter's registry does not say), and a
 * progress line. The command line gives all three; the MCP server none.
 */
export interface Reading {
  label?: string;
  legacy?: string;
  /** Told each file as it is read, with the label the workspace is read under. */
  progress?: (done: number, total: number, label: string) => void;
}

/** What an operation runs with: the workspace open, where things are, and what its surface can do for it. */
export interface OperationContext {
  session: WorkspaceSession;
  /** Where the team's rules are looked for, in order: the rules folder first. */
  rulesDirs: readonly string[];
  /** The rules folder: where `save_rules` writes when no `RULES.md` is found. */
  rulesDir: string;
  /** Where plans' hashes are recorded. */
  reviewsDir: string;
  sources?: SourcesDirs;
  signal: AbortSignal;
  /** Ask the person to approve something only they may: never the model's, or a script's, to answer. */
  approve(ask: Approval): Promise<Answer>;
  /** Put a review's page in front of the person. Absent where the surface has no page to show. */
  present?(review: Review): Promise<PageShown & { snapshot?: string }>;
  /** What else to say about the workspace open: how the surface chose it. */
  workspaceNotes?(): string[];
  /** How the surface reads the workspace at `root`, where it says more than the operation does. */
  reading?(root: string): Reading;
}

/**
 * A whole workspace read for an operation, as its surface reads one. A
 * `label` the operation was given wins over the surface's, which wins over
 * the folder's name.
 */
export function readWhole(ctx: Pick<OperationContext, "reading">, root: string, options: ReadOptions = {}, label?: string): Promise<Source> {
  const { label: called, legacy, progress } = ctx.reading?.(root) ?? {};
  const name = label ?? called ?? labelOf(root);
  return readSource({ label: name, path: root }, { ...options, ...(legacy && { legacy }), ...(progress && { progress: (done, total) => progress(done, total, name) }) });
}

/** An operation's input, field by field, as zod schemas. */
export type Shape = Record<string, z.ZodType>;
export type Input<S extends Shape> = z.infer<z.ZodObject<S>>;

export interface Operation<S extends Shape = Shape, R = unknown> {
  /** The tool's name, and the command's. */
  name: string;
  title: string;
  /** For whoever chooses the operation: a model, or a person reading `--help`. */
  description: string;
  input: S;
  touches: Touches;
  /**
   * Part of editing the workspace: offered only while the workspace open can
   * be edited (it has a backup folder), and never where no workspace may be
   * written.
   */
  editing?: true;
  /**
   * The lists in its answer that grow with the workspace, under these keys:
   * a surface pages them (`page` at a time, 100 by default), or writes the
   * whole answer to `out` and answers with counts. A list whose entries each
   * hold a list of their own, under the key `items` names for it -- a
   * folder's presentations, a file's matches -- is paged by those, a group
   * cut where a page ends.
   */
  grows?: { keys: readonly string[]; page?: number; items?: Readonly<Record<string, string>> };
  /** Absent for an operation only a surface can run: it asks its person, or shows them a page. */
  run?(args: Input<S>, ctx: OperationContext): Promise<R>;
  /** With `out`, what is written there in place of the answer as one JSON file, and answered with. */
  writeOut?(args: Input<S>, ctx: OperationContext, out: string): Promise<unknown>;
}

/** An operation, its input's types carried to `run`. */
export const defineOperation = <S extends Shape, R>(operation: Operation<S, R>): Operation<S, R> => operation;

/** Any operation, as a surface lists them. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyOperation = Operation<any, any>;

/** How many of a growing list a surface answers with at once, when the operation does not say. */
export const PAGE = 100;

/**
 * A whole number from 0, as an index or a count is: said to a model without
 * the `maximum` JSON Schema would give it otherwise, 2^53 - 1, which tells
 * it nothing and costs every tool that takes one. Call it last: a `max` set
 * before it would be dropped from the schema too.
 */
export const whole = () => z.number().int().min(0).meta({ maximum: undefined });

/**
 * How many entries a growing list holds: of each entry's own list, when
 * `grows.items` names one for it.
 */
export function countOf(list: readonly unknown[], items: string | undefined): number {
  if (items === undefined) return list.length;
  return list.reduce<number>((sum, entry) => sum + ((entry as Record<string, unknown[]>)[items]?.length ?? 0), 0);
}

/** `out`, as every operation that writes its results takes it. */
export const OUT = z
  .string()
  .describe(
    "An absolute folder, outside the workspace, to put the results in. Each call makes a new folder inside it, " +
      "named for the operation and the time, and writes only there; nothing already in `out` is touched. The answer's " +
      "`out` is that new folder."
  );

/** The folder named for the results, as an absolute path. */
export const outFolder = (given: string) => absoluteFolder(given, "the results");

/** A folder that cannot be made or written is the person's to put right: an answer, not a crash. */
export async function writing<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    const errno = e as NodeJS.ErrnoException;
    if (!(e instanceof UserError) && typeof errno.code === "string" && errno.syscall) throw new UserError(errno.message);
    throw e;
  }
}

/**
 * The workspace open as an answer began to be read, and whether it is open
 * still. What is read of it is kept out of it, and given to nobody once
 * another is open: the answer could be either's, and a folder checked
 * against the first could be inside the second.
 */
export interface ReadIn {
  readonly roots: readonly string[];
  stillOpen(): boolean;
  /** Run `work` with it still open, no other opened until `work` is done; refused with `SWITCHED` once another is. */
  hold<T>(work: () => Promise<T>): Promise<T>;
}

/** The workspace `session` has open now, or `at`, taken before the answer is read. */
export function readIn(session: WorkspaceSession, at: OpenedWorkspace | undefined = session.peek()): ReadIn {
  return {
    roots: at ? [at.root] : [],
    stillOpen: () => session.peek()?.serial === at?.serial,
    hold: (work) => session.whileStill(at, work),
  };
}

export { SWITCHED };

/**
 * A growing answer written whole to a new folder inside `out`, as one JSON
 * file named for the operation, and answered with what it says less its
 * lists under `keys`: their counts, and where the file is. Kept out of the
 * workspace it was read from and out of `also`, with that workspace held
 * open while it is written: written nowhere if another was opened since it
 * was read, and no other opened until it is.
 */
export async function writeWhole(
  name: string,
  keys: readonly string[],
  result: Record<string, unknown>,
  out: string,
  read: ReadIn,
  also: readonly string[] = [],
  items: Readonly<Record<string, string>> = {}
) {
  return read.hold(() =>
    writing(() =>
      writeOut(outFolder(out), name, [...new Set([...read.roots, ...also])], async (folder) => {
        const file = await folder.put(`${name}.json`, `${JSON.stringify(result, null, 1)}\n`);
        const rest = Object.fromEntries(Object.entries(result).filter(([key]) => !keys.includes(key)));
        // A list that holds nothing is left out of an answer: counted as none, so the counts never say nothing.
        const present = keys.filter((key) => Array.isArray(result[key]));
        const counts = Object.fromEntries(
          (present.length > 0 ? present : keys.slice(0, 1)).map((key) => [items[key] ?? key, countOf((result[key] as unknown[] | undefined) ?? [], items[key])])
        );
        return { ...rest, out: folder.dir, file, counts };
      })
    )
  );
}
