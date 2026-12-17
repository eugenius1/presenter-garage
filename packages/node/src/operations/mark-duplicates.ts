import path from "node:path";
import { z } from "zod";
import { looseName, type RuleSet } from "@presenter-garage/core/lib/rules";
import type { RequestedChange } from "../edits";
import { findDuplicates, markersOf, MIN_SIMILARITY } from "../commands/duplicates";
import { songPath } from "../commands/source";
import { findRules, libraryOf, loadRules } from "../rules";
import { resolveInRoots, UserError } from "../workspace";
import { readWhole, type OperationContext } from "./operation";

/**
 * Renaming presentations as `plan_edits` takes it: one new name to a file,
 * or every copy of a song but the one kept, marked so a person can find and
 * delete them together in ProPresenter. Each comes out as one
 * `renamePresentation` request a file, planned and guarded as any other,
 * with the team's rules whose exceptions name the song by the name it has
 * now, which the person is told of.
 */

export const MARK_DUPLICATES = z
  .object({
    keep: z
      .array(z.string().describe("The .pro file."))
      .min(1)
      .describe("One copy of each set, as the person chose."),
    prefix: z.string().min(1).optional().describe("Before each other copy's name."),
    suffix: z.string().min(1).optional().describe("After it."),
    minSimilarity: z.number().gt(0).max(1).optional().describe(`As find_duplicates had it (default ${MIN_SIMILARITY}).`),
  })
  .optional();

/**
 * What marking duplicates found, said beside the plan: how many sets and
 * copies, and which copies were left because their name already carries the
 * mark, by path in the workspace, so one merely named that way is seen.
 */
export interface MarkedDuplicates {
  sets: number;
  renamed: number;
  alreadyMarked?: string[];
}

/**
 * Every other copy of each set a kept file is in, renamed with the mark:
 * the sets found again, as find_duplicates finds them, from the workspace as
 * it reads now. A kept file in no set, or two kept files of one set, refuse
 * the lot; a set no kept file is in is left alone. A copy whose name already
 * carries the mark is left too, and named.
 */
export async function duplicatesMarked(
  ctx: Pick<OperationContext, "reading" | "rulesDirs">,
  root: string,
  entry: NonNullable<z.infer<typeof MARK_DUPLICATES>>
): Promise<{ requests: RequestedChange[]; report: MarkedDuplicates }> {
  const { prefix, suffix } = entry;
  if ((prefix === undefined) === (suffix === undefined)) throw new UserError("Mark the copies with `prefix` or `suffix`, one of the two.");
  const kept = await Promise.all(entry.keep.map((p) => resolveInRoots([root], p)));
  const source = await readWhole(ctx, root);
  const rules = await loadRules(await findRules(undefined, ctx.rulesDirs));
  const { sets } = findDuplicates(source.songs, { minSimilarity: entry.minSimilarity, markers: markersOf(rules.set) });
  const setOf = new Map(sets.flatMap((set, i) => set.copies.map((copy) => [songPath(source, copy), i] as const)));

  const keptIn = new Map<number, string>();
  for (const [i, file] of kept.entries()) {
    const set = setOf.get(file);
    if (set === undefined) throw new UserError(`${entry.keep[i]} is a copy of no other song, as find_duplicates finds them now. Nothing was planned.`);
    const other = keptIn.get(set);
    if (other !== undefined && other !== file) {
      throw new UserError(`${entry.keep[i]} and ${path.relative(root, other)} are copies of the same song: keep one copy of each set. Nothing was planned.`);
    }
    keptIn.set(set, file);
  }

  const requests: RequestedChange[] = [];
  const alreadyMarked: string[] = [];
  for (const [set, keep] of keptIn) {
    const label = sets[set].copies.find((copy) => songPath(source, copy) === keep)!.file.replace(/\.pro$/i, "");
    for (const copy of sets[set].copies) {
      const file = songPath(source, copy);
      if (file === keep) continue;
      const name = path.basename(file, path.extname(file));
      if ((prefix !== undefined && name.startsWith(prefix)) || (suffix !== undefined && name.endsWith(suffix))) {
        alreadyMarked.push(path.relative(root, file).split(path.sep).join("/"));
        continue;
      }
      requests.push({ path: file, kind: "renamePresentation", name: `${prefix ?? ""}${name}${suffix ?? ""}`, kept: label });
    }
  }
  if (requests.length === 0) throw new UserError("Every other copy of those sets already carries the mark. Nothing was planned.");
  return { requests, report: { sets: keptIn.size, renamed: requests.length, ...(alreadyMarked.length > 0 && { alreadyMarked }) } };
}

/** The rules whose exceptions name a song by the name it has, in its library or in any, each once. */
export function exceptionsNaming(set: RuleSet, song: string, library: string | undefined): string[] {
  const named = set.exceptions.filter(
    (e) =>
      e.song !== undefined &&
      looseName(e.song) === looseName(song) &&
      (e.library === undefined || (library !== undefined && looseName(e.library) === looseName(library)))
  );
  return [...new Set(named.map((e) => e.rule))];
}

/**
 * Each rename given the team's rules whose exceptions name its song by the
 * name it has now (`exceptionsNaming()`), for the person to be told: a
 * rename leaves such an exception matching nothing. The rules are read once,
 * and only for a plan renaming.
 */
export async function withExceptions(ctx: Pick<OperationContext, "rulesDirs">, root: string, requests: RequestedChange[]): Promise<RequestedChange[]> {
  if (!requests.some((r) => r.kind === "renamePresentation")) return requests;
  const { set } = await loadRules(await findRules(undefined, ctx.rulesDirs));
  if (set.exceptions.length === 0) return requests;
  return Promise.all(
    requests.map(async (request) => {
      if (request.kind !== "renamePresentation") return request;
      const file = await resolveInRoots([root], request.path);
      const exceptions = exceptionsNaming(set, path.basename(file, path.extname(file)), libraryOf(root, file));
      return exceptions.length > 0 ? { ...request, exceptions } : request;
    })
  );
}
