import path from "node:path";
import { z } from "zod";
import { isPresentationFile } from "@presenter-garage/core/lib/folder";
import { readStructure, type StructureRequest } from "@presenter-garage/core/lib/structure";
import type { RequestedChange } from "../edits";
import { open } from "../presentations";
import { rulesConfiguration } from "../rules";
import { findPresentations, readFoundFile, resolveInRoots, UserError } from "../workspace";
import { whole } from "./operation";

/**
 * What `plan_edits` takes in a shorter form than one change a request,
 * turned into the ordinary requests it plans: slides named by ranges, and
 * groups named by name across the workspace. Each comes out as changes of
 * their own, one tick box each, planned and guarded as any other.
 */

const index = whole();

/** Slides, by `slideIndex` or ranges of them. */
export const SLIDES = z
  .array(z.union([index, z.object({ from: index, to: index })]))
  .min(1)
  .optional()
  .describe(
    "Instead of `slideIndex`: several slides, each a `slideIndex` or a range `{ from, to }`, both ends included, " +
      "counted from 0 as `slideIndex` is, e.g. [3, { from: 5, to: 9 }]. Each slide is its own change, kept together."
  );

export type SlideRanges = z.infer<typeof SLIDES>;

/**
 * One request a slide, for an entry naming slides by `slideIndex` or by
 * `slides`, exactly one of the two. At most `max` slides in all, counted
 * before any is made, so a range of a billion slides is refused, not built.
 */
export function bySlide<E extends { slideIndex?: number; slides?: SlideRanges }>(
  entries: readonly E[] | undefined,
  max: number
): (Omit<E, "slides" | "slideIndex"> & { slideIndex: number })[] {
  const out: (Omit<E, "slides" | "slideIndex"> & { slideIndex: number })[] = [];
  for (const { slideIndex, slides, ...rest } of entries ?? []) {
    if ((slideIndex === undefined) === (slides === undefined)) throw new UserError("Name the slides by `slideIndex` or by `slides`, one of the two.");
    const ranges = slides ?? [slideIndex!];
    let count = out.length;
    for (const range of ranges) {
      if (typeof range === "number") count++;
      else if (range.from > range.to) throw new UserError(`A range of slides runs forwards: { from: ${range.from}, to: ${range.to} } is backwards.`);
      else count += range.to - range.from + 1;
      if (count > max) throw new UserError(`At most ${max} changes in one plan; split the work into smaller plans.`);
    }
    for (const range of ranges) {
      const [from, to] = typeof range === "number" ? [range, range] : [range.from, range.to];
      for (let i = from; i <= to; i++) out.push({ ...rest, slideIndex: i });
    }
  }
  return out;
}

/**
 * One kind of `plan_edits` entry, from every file in `files` as one list,
 * each entry given its file's path: the requests planned from here on.
 */
export function inFiles<F extends { path: string }, K extends keyof F>(files: readonly F[] | undefined, key: K): (EntryOf<F, K> & { path: string })[] {
  const listed = (file: F) => (file[key] ?? []) as readonly EntryOf<F, K>[];
  return (files ?? []).flatMap((file) => listed(file).map((entry) => ({ ...(entry as object), path: file.path }) as EntryOf<F, K> & { path: string }));
}

/** What one of a `files` entry's lists holds. */
type EntryOf<F, K extends keyof F> = NonNullable<F[K]> extends readonly (infer E)[] ? E : never;

export const RENAME_GROUPS_NAMED = z
  .array(
    z.object({
      from: z.string().describe("The groups' name now, matched exactly: case, spaces and a non-breaking space all count."),
      to: z.string().describe("The name of a configured group (read_configuration), whose colour and tie each group takes too."),
      presentations: z
        .array(z.string().describe("The .pro file."))
        .min(1)
        .optional()
        .describe("Only these presentations; without it, every presentation of the workspace."),
    })
  )
  .optional();

/** What a rename by name found, said beside the plan: how many groups and presentations, and the presentations that could not be read. */
export interface RenamedByName {
  from: string;
  to: string;
  groups: number;
  presentations: number;
  unreadable: string[];
}

/**
 * A rename by name as one `renameGroup` request for every group named
 * exactly `from`, in the presentations listed or the whole workspace. `to`
 * must be the name of one configured group: the rename takes its look, as
 * any rename to a configured group's name does.
 */
export async function groupsNamed(
  roots: readonly string[],
  entries: z.infer<typeof RENAME_GROUPS_NAMED>
): Promise<{ requests: RequestedChange[]; reports: RenamedByName[] }> {
  const requests: RequestedChange[] = [];
  const reports: RenamedByName[] = [];
  if (!entries?.length) return { requests, reports };
  const { groups: configured } = await rulesConfiguration(roots);
  // Each presentation's groups read once, however many entries look in it: undefined for one that cannot be read.
  const read = new Map<string, Promise<{ name: string }[] | undefined>>();
  const groupsOf = (file: string) => {
    let groups = read.get(file);
    if (!groups) {
      groups = readFoundFile(file)
        .then((found): { name: string }[] | undefined => readStructure(open(file, found.bytes).raw).groups)
        .catch(() => undefined);
      read.set(file, groups);
    }
    return groups;
  };
  let workspace: string[] | undefined;
  for (const { from, to, presentations } of entries) {
    if (!configured) throw new UserError(`ProPresenter's configured groups could not be read, so no group can be renamed to “${to}” by name.`);
    if (!configured.some((g) => g.name === to)) throw new UserError(`No configured group is named exactly “${to}”: read_configuration lists them.`);
    let files: string[];
    if (presentations) {
      // Each file once, however it is spelled, and only presentations, as plan_edits takes any other.
      const resolved = await Promise.all(presentations.map((p) => resolveInRoots(roots, p)));
      for (const [i, file] of resolved.entries()) if (!isPresentationFile(path.basename(file))) throw new UserError(`Not a presentation (.pro) file: ${presentations[i]}`);
      files = [...new Set(resolved)];
    } else {
      if (!workspace) {
        const found = await findPresentations(roots);
        if (found.truncated) throw new UserError("The workspace holds too many presentations to look through whole: list the presentations to rename groups in.");
        workspace = found.files;
      }
      files = workspace;
    }
    const report: RenamedByName = { from, to, groups: 0, presentations: 0, unreadable: [] };
    for (const file of files) {
      const groups = await groupsOf(file);
      if (!groups) {
        report.unreadable.push(file);
        continue;
      }
      const named = groups.flatMap((g, groupIndex) => (g.name === from ? [groupIndex] : []));
      if (named.length === 0) continue;
      report.presentations++;
      report.groups += named.length;
      for (const groupIndex of named) requests.push({ path: file, kind: "renameGroup", groupIndex, name: to, from, configured: true } satisfies StructureRequest & { path: string });
    }
    if (report.groups === 0) {
      const where = presentations ? "those presentations" : "the workspace";
      // Not "no group": one may be in a presentation that could not be read.
      const unread = report.unreadable.length > 0 ? ` that could be read; these could not: ${report.unreadable.join(", ")}` : "";
      throw new UserError(`No group is named exactly “${from}” in ${where}${unread}. Nothing was planned.`);
    }
    reports.push(report);
  }
  return { requests, reports };
}
