import { z } from "zod";
import { createI18n, LANGUAGES, type Lang } from "@presenter-garage/core/i18n/core";
import { writeCheck } from "../commands/output";
import { defineOperation, outFolder, writing } from "./operation";
import { checkPresentations, readForCheck, readRules, saveRulesFile } from "./check";

/** The team's rules: running them, reading them, and compiling them. */

const LANG = z
  .enum(LANGUAGES as [Lang, ...Lang[]])
  .optional()
  .describe("The language of each finding's message (default en).");

export const checkPresentationsOp = defineOperation({
  name: "check_presentations",
  title: "Check presentation text",
  description:
    "Run the team's rules (their rules.json, compiled from RULES.md) on one .pro file or a folder; with neither, " +
    "on the whole workspace. With no rules.json, runs the default text checks: leading/trailing/repeated spaces, blank " +
    "lines inside a slide or around its text, and lines ending in a comma, semicolon or full stop. Each finding gives its " +
    "rule, slide, group and line, and a message; `totals` gives each rule's tier and breaks. Lists only files with " +
    "findings, or that could not be read. " +
    "`rules` says which rules ran: where RULES.md and rules.json are, how many rules and exceptions, and whether " +
    "rules.json is `stale` (older than RULES.md), or, with none found, where they were looked for (`searched`). " +
    "`notes` says what to know before trusting the findings. With `out`, every break is written to check.json, and with " +
    "the two slides either side to check.txt, in a new folder inside it, and the answer is counts and paths: prefer it " +
    "for a whole workspace.",
  input: {
    path: z.string().optional().describe("A .pro file or a folder."),
    rules: z
      .record(z.string(), z.unknown())
      .optional()
      .describe("Rules to run instead of the team's rules.json, in the same shape: to try a rule before saving it."),
    lang: LANG,
  },
  touches: "reads",
  grows: { keys: ["files"] },
  async run(args, ctx) {
    const { root } = await ctx.session.get();
    return checkPresentations(root, args, ctx.rulesDirs, ctx.reading?.(root));
  },
  async writeOut(args, ctx, out) {
    const dir = outFolder(out);
    const { root } = await ctx.session.get();
    const { source, loaded } = await readForCheck(root, args, ctx.rulesDirs, ctx.reading?.(root));
    return writing(() => writeCheck(dir, source, loaded, createI18n(args.lang ?? "en"), [], ctx.rulesDirs));
  },
});

export const readRulesOp = defineOperation({
  name: "read_rules",
  title: "Read the team's rules",
  description:
    "Read the team's RULES.md, written in their own words and language, and the rules.json compiled from it, " +
    "with every check a compiled rule can use and what it takes, and where they were looked for (`searched`: the rules " +
    "folder, then the folder the server runs in). `stale` is true when RULES.md has changed since rules.json was " +
    "compiled. To compile: one rule per rule the prose states, each { id (ASCII, the team's own " +
    "name), check, tier (1: fixes safe in bulk, 2: reviewed case by case, 3: last, or \"off\"), libraries? " +
    "(names of the libraries it applies to), and the check's parameters }; every exception the prose grants as " +
    "{ rule, song?, library?, value?, reason }. Show the person the compiled rules before saving them, and hand " +
    "save_rules the `markdown.sha256` given here as `compiledFrom`.",
  input: {},
  touches: "reads",
  run: async (_args, ctx) => readRules(ctx.rulesDirs),
});

export const saveRulesOp = defineOperation({
  name: "save_rules",
  title: "Save the team's compiled rules",
  description:
    "Write rules.json, compiled as read_rules describes, after checking it: every problem is listed and nothing is " +
    "written until there are none. Written beside the team's RULES.md, stamped with its current hash so a later change " +
    "to it shows as stale; with no RULES.md anywhere, over the rules.json found, or into the rules folder, made if " +
    "need be, for rules the person told you. Writes no ProPresenter file. Show the person the rules first.",
  input: {
    rules: z.record(z.string(), z.unknown()).describe("The whole rules.json: { version: 1, rules: [...], exceptions: [...] }."),
    compiledFrom: z
      .string()
      .optional()
      .describe("The sha256 read_rules gave with RULES.md, when there is one: the rules are refused if the file has changed since."),
  },
  touches: "writes",
  run: async ({ rules, compiledFrom }, ctx) => saveRulesFile(ctx, rules, (await ctx.session.get()).root, compiledFrom),
});
