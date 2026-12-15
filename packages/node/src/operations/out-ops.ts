import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { MIN_SIMILARITY } from "../commands/duplicates";
import { labelKey, writeCompare, writeDump, writeDuplicates } from "../commands/output";
import { isLabel } from "../commands/source";
import { findRules, loadRules } from "../rules";
import { isProPresenterWorkspace } from "../session";
import { UserError, openRoots } from "../workspace";
import { defineOperation, OUT, outFolder, readWhole, writing } from "./operation";

/**
 * The operations that write what they find to a new folder inside `out`,
 * answering with counts and the paths they wrote: the files the command line
 * writes with `--out`, by the same code in `../commands`. An answer is read
 * by the model and sent to its provider; a workspace's lyrics have no reason
 * to go there, so they stay in the folder until the person asks for one to
 * be read. Each run's folder is never inside, nor holds, a workspace it
 * reads, and nothing already there is written over or removed.
 */

/** What to tell the person about a folder that does not look like a workspace, or nothing. */
export async function doubtAbout(root: string): Promise<string> {
  return (await isProPresenterWorkspace(root))
    ? ""
    : " It does not look like a ProPresenter workspace: it is no ProPresenter 22 workspace and holds no Libraries or Playlists folder.";
}

/** An absolute path given by a model or a person, `file:` URL or not. */
export function absolutePath(given: string, what: string): string {
  const p = given.startsWith("file:") ? fileURLToPath(given) : given;
  if (!path.isAbsolute(p)) throw new UserError(`Give the absolute path of ${what}, not ${given}.`);
  return p;
}

export const exportWorkspace = defineOperation({
  name: "export_workspace",
  title: "Write out every song",
  description:
    "Write every song in the workspace to a new folder in `out`: under songs/, one JSON file (groups, slides, lines, macros, " +
    "edit date) and one text file per song, laid out as the workspace is, and index.json listing them without " +
    "their words. Answers with how many songs were written and how many could not be read, and the paths: " +
    "no lyrics. Read a song's file only when the person asks for it.",
  input: { out: OUT },
  touches: "writes",
  async run({ out }, ctx) {
    const dir = outFolder(out);
    const { root } = await ctx.session.get();
    const source = await readWhole(ctx, root);
    return writing(() => writeDump(dir, source));
  },
});

export const compareWorkspaces = defineOperation({
  name: "compare_workspaces",
  title: "Compare two workspaces song by song",
  description:
    "Match the songs of the workspace open now with another workspace's, by uuid, then by name, then by their words (a " +
    "match by words is marked with how alike the two are, for the person to confirm), flagging songs saved more than " +
    "once within either, and for each place two versions differ propose one by the team's rules, then by which was " +
    "edited later in a ProPresenter 22 workspace's history since the upgrade (a .pro file's date never decides), then by " +
    "the preferred workspace. The person is asked, by their app, to let the other workspace be read; nothing is read " +
    "unless they do. Writes to a new folder in `out` compare.json (every pair, where they differ and what is proposed, " +
    "without the words), words.json (for each song both have, each group whose words differ once line and slide breaks, " +
    "spacing, .,;: at the end of a word and line markers are set aside: the words removed and added, as written, with " +
    "three words of context, each change small (up to 3 words out and in) or large, and caseOnly where only case " +
    "differs), report.html (opening on those words alone, small changes first, then every difference side by side with " +
    "every differing word marked, to choose from), offers.txt (the songs " +
    "the workspace that is not the base has a difference the ranking prefers in, each with what decided it) and " +
    "text/<label>/ (a text file per song, for `git diff --no-index --word-diff`). Answers with counts and " +
    "paths: no lyrics. The decisions the person saves from report.html become a review with plan_sync.",
  input: {
    other: z.string().describe("The other workspace's absolute path: a ProPresenter 7 folder or a ProPresenter 22 workspace."),
    out: OUT,
    labels: z
      .object({
        open: z.string().optional().describe("The open workspace's label (default a)."),
        other: z.string().optional().describe("The other workspace's label (default b)."),
      })
      .optional()
      .describe("What to call each workspace in the report and its text folders: a word of letters, digits, '-', '_' or '.'."),
    prefer: z.enum(["open", "other"]).optional().describe("The main workspace, kept where nothing else decides (default the open one)."),
    offers: z.boolean().optional().describe("Open report.html on its Offers filter: the songs offers.txt lists."),
    view: z
      .enum(["words", "all"])
      .optional()
      .describe("The view report.html opens on: words (default), only the songs and groups whose words differ; or all, every difference to choose from."),
  },
  touches: "writes",
  async run({ other, out, labels = {}, prefer = "open", offers, view }, ctx) {
    const dir = outFolder(out);
    const opened = await ctx.session.get();
    const [root] = await openRoots([absolutePath(other, "the other workspace")]);
    if (root === opened.root) throw new UserError(`${root} is the workspace open now: give another to compare it with.`);
    const names = { open: labels.open ?? "a", other: labels.other ?? "b" };
    for (const name of Object.values(names)) {
      if (!isLabel(name)) throw new UserError(`${name} cannot be a label: use a word of letters, digits, '-', '_' or '.'.`);
    }
    if (labelKey(names.open) === labelKey(names.other)) {
      throw new UserError(`Both workspaces would be labelled ${names.open}, one folder to the file system: give each its own in \`labels\`.`);
    }
    // The other workspace is read only once the person has let it be: it is not the one they opened.
    const answer = await ctx.approve({
      message:
        `Read ${await ctx.session.label(root)} to compare it with ${await ctx.session.label(opened.root)}? Nothing in either ` +
        `is changed; the comparison, lyrics included, is written to ${dir}.${await doubtAbout(root)}`,
      cannotAsk: "This MCP client cannot ask its user to approve reading another workspace, so nothing was compared.",
      unchanged: "nothing was compared",
    });
    if (answer !== "accept") return { answer };
    if (ctx.signal.aborted) throw new UserError("The call was cancelled before the answer came back, so nothing was compared.");
    const rules = await loadRules(await findRules(undefined, ctx.rulesDirs));
    // A rule comparing slides with a theme the other workspace lacks is left out there and said, not the comparison refused.
    const a = await readWhole(ctx, opened.root, { rules: rules.set, unusableStyles: "note" }, names.open);
    const b = await readWhole(ctx, root, { rules: rules.set, unusableStyles: "note" }, names.other);
    return { answer, ...(await writing(() => writeCompare(dir, a, b, { prefer: names[prefer], rules, offers, view }))) };
  },
});

export const findDuplicates = defineOperation({
  name: "find_duplicates",
  title: "Find songs saved more than once",
  description:
    "Find the songs in the workspace open now that are one song saved more than once, by their words rather than " +
    "their names: accents, case, punctuation, spacing, line and slide breaks and the team's line markers set aside. " +
    "Exact copies are told apart from variants (a verse added or missing, groups in another order, a line reworded), " +
    "each variant with how alike it is and which groups differ. Writes to a new folder in `out` duplicates.json " +
    "(every set; for each copy its path, uuid, edit date, group and slide counts, the playlists that play it, and " +
    "for a variant the lines that differ) and duplicates.txt (the same without lyrics). Answers with counts and " +
    "paths: no lyrics. Nothing in the workspace is changed; the person decides which copy to keep.",
  input: {
    out: OUT,
    minSimilarity: z
      .number()
      .gt(0)
      .max(1)
      .optional()
      .describe(`How alike two songs' words must be, from 0 to 1, to be reported as one song (default ${MIN_SIMILARITY}).`),
  },
  touches: "writes",
  async run({ out, minSimilarity }, ctx) {
    const dir = outFolder(out);
    const { root } = await ctx.session.get();
    const rules = await loadRules(await findRules(undefined, ctx.rulesDirs));
    const source = await readWhole(ctx, root);
    return writing(() => writeDuplicates(dir, source, { rules, minSimilarity }));
  },
});
