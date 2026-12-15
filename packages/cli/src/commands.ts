import fs from "node:fs/promises";
import path from "node:path";
import { createI18n, detectLanguage, type Lang } from "@presenter-garage/core/i18n/core";
import { shownGroupName } from "@presenter-garage/core/lib/slide-context";
import { CATALOGUE, type AnyOperation } from "@presenter-garage/node/operations/catalogue";
import { checkFindingHeading, type CheckResult, type RulesAnswer } from "@presenter-garage/node/operations/check";
import type { ListedDetails, PresentationListing, SearchResult } from "@presenter-garage/node/operations/presentations";
import type { readPresentationOp } from "@presenter-garage/node/operations/read-ops";
import { InputError } from "@presenter-garage/node/operations/fields";
import { summaryText } from "@presenter-garage/node/commands/compare-summary";
import { foundText, type Found } from "@presenter-garage/node/commands/discover";
import { summaryLine } from "@presenter-garage/node/commands/duplicates";
import { labelKey, type CheckWritten, type CompareWritten, type DumpWritten, type DuplicatesWritten } from "@presenter-garage/node/commands/output";
import type { SourceCounts } from "@presenter-garage/node/commands/source";
import { readSyncInput } from "@presenter-garage/node/commands/sync";

/**
 * The command line's commands, each an operation of the catalogue
 * (`packages/node/src/operations/catalogue.ts`), which says what it takes,
 * touches and answers. Its options are made from the operation's input
 * (`cli.ts`); what is said here is only what is the command line's own: the
 * name typed, which arguments come before the options, the fields it fills
 * from its own options, and how the answer reads at a terminal.
 *
 * Only what reads, writes into `--out`, or makes a review folder is here. A
 * command line never applies a plan: that asks the person to choose every
 * change (AGENTS.md's guard 3), which the MCP server's form and review page
 * do, and a terminal does not yet (#137). The operations that ask the person
 * or show them a page are the MCP server's alone.
 */

/** What comes before the options. */
export interface Argument {
  /** The operation's field it fills; `source` is the workspace the command opens, which fills none. */
  field: string;
  /** How the usage line shows it. */
  shown: string;
  optional?: true;
  /** A workspace, as `label=folder`, whose folder fills `field`. */
  source?: true;
  /** A file on this computer, resolved against the folder the command runs in. */
  local?: true;
}

/** What a command has to work with once it has run. */
export interface Ran {
  /** The workspace it opened, if any. */
  root?: string;
  /** What the operation was given. */
  input: Record<string, unknown>;
  /** Each workspace named on the command line, by its folder: the labels a person gave them. */
  labels: ReadonlyMap<string, string>;
}

/** The command line's own options, beyond the operation's fields and what every command takes. */
export type OwnOption = "legacy" | "prefer" | "backup-dir";

export interface Command {
  name: string;
  operation: AnyOperation;
  args: readonly Argument[];
  own?: readonly OwnOption[];
  /** Fields it fills itself, from the labels of the workspaces named and its own options, in place of options of the same name. */
  fills?: { fields: readonly string[]; values(labels: readonly string[], options: { prefer?: string }): Record<string, unknown> };
  /** What a field is when it is not given, where the command line knows better than the operation, and that default as its help says it. */
  defaults?: Record<string, { value(): unknown; said: string }>;
  /** The workspaces it reads, where no argument names them, from its input: the first is the one it opens. */
  opens?(input: Record<string, unknown>): Promise<string[]>;
  /** Open with a backup folder, as the plan it makes is applied from one. */
  editing?: true;
  /** The answer, as a person reads it at a terminal. */
  text(result: never, ran: Ran): string | Promise<string>;
  /** With `--out`, for an operation whose answer grows: the answer then. Counts and where the file is, otherwise. */
  written?(result: never, ran: Ran): string;
}

const operation = (name: string): AnyOperation => {
  const found = CATALOGUE.find((o) => o.name === name);
  if (!found) throw new Error(`No operation ${name} in the catalogue.`);
  return found;
};

/** Defined with the type of answer each operation gives, which `never` above leaves to each. */
const command = <R, W = never>(c: Omit<Command, "text" | "written"> & { text(result: R, ran: Ran): string | Promise<string>; written?(result: W, ran: Ran): string }) => c as Command;

/** A path inside the workspace, as `show` takes it back. */
const inside = (ran: Ran, file: string) => (ran.root && path.isAbsolute(file) ? path.relative(ran.root, file).split(path.sep).join("/") : file);

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The files a run could not read, said by how many and where the list of them is: never left out in silence. */
const unread = (source: SourceCounts, where: string) =>
  (source.notRead ? `\n${source.label}: ${source.notRead} not read; ${where} says which, and why` : "") +
  (source.truncated ? `\n${source.label}: stopped at the walk's limit, so not every file was read` : "");

const folderLines = (out: string, files: Record<string, string>) => [`Folder: ${out}`, ...Object.entries(files).map(([what, file]) => `${what}: ${file}`)];

function listingText(result: PresentationListing | SearchResult, ran: Ran): string {
  const notes = [
    ...(result.unreadable?.length ? [`Not read: ${result.unreadable.join(", ")}`] : []),
    ...(result.truncated ? ["Stopped at the walk's limit: not every file was looked at."] : []),
  ];
  if ("filesSearched" in result) {
    const found = (result.matches ?? []).flatMap(({ path: file, lines }) =>
      lines.map((m) => `${file}: slide ${m.slideIndex + 1}${m.group !== undefined ? ` [${shownGroupName(m.group)}]` : ""}: ${m.text}`)
    );
    return [...found, `${plural(found.length, "match", "matches")} in ${plural(result.filesSearched, "presentation")} searched`, ...notes].join("\n");
  }
  // Dates are read only when asked for by use; then a presentation without `lastUsed` was never shown.
  const { sort, notUsedSince, usedSince } = ran.input;
  const dated = sort === "lastUsed" || notUsedSince !== undefined || usedSince !== undefined;
  const shown = (p: string | ListedDetails) => {
    if (!dated) return "";
    const lastUsed = typeof p === "string" ? undefined : p.lastUsed;
    return lastUsed === undefined ? "  (never shown)" : `  (last shown ${lastUsed.slice(0, 10)})`;
  };
  const listed = (result.folders ?? []).flatMap(({ folder, presentations }) =>
    presentations.map((p) => `${folder}/${typeof p === "string" ? p : p.file}${shown(p)}`)
  );
  return [...listed, plural(listed.length, "presentation"), ...notes].join("\n");
}

/** What read_presentation answers: the slides, or with `revisions`, the presentation's revisions. */
type Shown = Awaited<ReturnType<NonNullable<(typeof readPresentationOp)["run"]>>>;

function presentationText(result: Shown, ran: Ran): string {
  const lines = [`=== ${inside(ran, String(ran.input.path))}`];
  if ("revisions" in result) {
    for (const r of result.revisions) {
      const when = r.from ? `${r.from} to ${r.to}` : "undated";
      lines.push(`${r.id}  ${when}  by ${r.by}, ${plural(r.changes, "change")}${r.openedOnly ? ", opened only" : ""}${r.message ? `: ${r.message}` : ""}`);
    }
    lines.push(plural(result.revisions.length, "revision"));
    return lines.join("\n");
  }
  const dates = [result.lastModified && `last edited ${result.lastModified}`, `last shown ${result.lastUsed ?? "never"}`].filter(Boolean);
  lines.push(dates.join(" · "));
  // Each slide's group, from the groups that say which slides they hold.
  const groupOf = new Map((result.groups ?? []).flatMap((g) => (g.slides ?? []).map((slide) => [slide, g.name] as const)));
  for (const slide of result.slides ?? []) {
    const macros = (slide.macros ?? []).map((m) => (m.disabled ? `${m.name} (off)` : m.name));
    const group = groupOf.get(slide.slideIndex);
    lines.push(`${slide.slideIndex + 1}${group !== undefined ? ` [${shownGroupName(group)}]` : ""}${macros.length ? ` (${macros.join(", ")})` : ""}`);
    (slide.textBoxes ?? []).forEach((box, i) => {
      if (i > 0) lines.push("");
      for (const line of box.lines) lines.push(`    ${line}`);
    });
  }
  lines.push(plural(result.slideCount, "slide"));
  return lines.join("\n");
}

function checkText(result: CheckResult, ran: Ran): string {
  const i18n = createI18n((ran.input.lang as Lang | undefined) ?? "en");
  const lines: string[] = [];
  let breaks = 0;
  for (const file of result.files ?? []) {
    lines.push(`=== ${file.path}`);
    if (file.error) lines.push(`  Not read: ${file.error}`);
    for (const finding of file.findings ?? []) lines.push(`  ${checkFindingHeading(finding, result.totals[finding.rule].tier, i18n)}`);
    lines.push("");
    breaks += (file.findings ?? []).filter((f) => f.excepted === undefined).length;
  }
  const songs = (result.files ?? []).filter((f) => (f.findings ?? []).some((finding) => finding.excepted === undefined)).length;
  const label = (ran.root && ran.labels.get(ran.root)) ?? "";
  lines.push(
    `${label}${label ? ": " : ""}${plural(breaks, "rule break")} in ${songs} of ${plural(result.filesChecked, "file")}` +
      (result.excepted ? `, ${result.excepted} more excepted` : "")
  );
  if (result.truncated) lines.push("Stopped at the walk's limit: not every file was checked.");
  if (breaks) lines.push("With --out, check.txt shows each break with the two slides either side of it.");
  return [...lines, ...(result.notes ?? [])].join("\n");
}

function checkWritten(result: CheckWritten): string {
  const { breaks, source } = result;
  return [
    `${source.label}: ${plural(breaks.total, "rule break")} in ${breaks.songs} of ${plural(source.songs, "song")}` +
      (breaks.excepted ? `, ${breaks.excepted} more excepted` : "") +
      unread(source, result.files.text),
    ...(result.notes ?? []),
    ...folderLines(result.out, { Text: result.files.text, Data: result.files.json }),
  ].join("\n");
}

function rulesText(answer: RulesAnswer): string {
  const lines: string[] = [];
  const set = answer.json?.rules;
  lines.push(
    set
      ? `Rules: ${answer.json!.path}`
      : answer.problems
        ? "Rules: rules.json cannot be used, so check refuses to run until it is put right:"
        : "Rules: none compiled, so a check runs the default text checks"
  );
  if (answer.markdown) lines.push(`From:  ${answer.markdown.path}`);
  if (set) {
    const tiers: Record<string, number> = { 1: 0, 2: 0, 3: 0, off: 0 };
    for (const rule of set.rules) tiers[String(rule.tier)]++;
    lines.push(
      `${set.rules.length} rules (tier 1: ${tiers[1]}, tier 2: ${tiers[2]}, tier 3: ${tiers[3]}, off: ${tiers.off}), ${set.exceptions.length} exceptions`,
      ...set.rules.map((r) => `  ${r.id}: ${r.check}, tier ${r.tier}${r.libraries ? `, only in ${r.libraries.join(", ")}` : ""}`)
    );
  }
  lines.push(...(answer.problems ?? []));
  if (answer.markdown && answer.stale) {
    lines.push(
      set
        ? `${answer.markdown.path} has changed since ${answer.json!.path} was compiled from it: compile it again.`
        : answer.problems
          ? `Compile ${answer.markdown.path} into rules.json again to put it right.`
          : `${answer.markdown.path} has not been compiled into rules.json yet.`
    );
  }
  if (!answer.markdown && !answer.json && !answer.problems) lines.push(`No RULES.md or rules.json found in ${answer.searched.join(" or ")}.`);
  return lines.join("\n");
}

const shellQuote = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;

/** The labels given the two workspaces compared, and `--prefer`, one of them, as the operation takes them. */
function compared([open, other]: readonly string[], prefer: string | undefined) {
  // Each label names a folder of text views, so two the file system takes for one would share it.
  if (labelKey(open) === labelKey(other)) throw new InputError(`The workspaces are labelled ${open} and ${other}, one name to the file system: give each its own, as annex=… main=…, or leave them a and b`);
  if (prefer !== undefined && prefer !== open && prefer !== other) throw new InputError(`--prefer takes ${open} or ${other}, the labels given, not ${prefer}.`);
  return { labels: { open, other }, ...(prefer !== undefined && { prefer: prefer === open ? "open" : "other" }) };
}

const SOURCE: Argument = { field: "source", shown: "<source>", source: true };

export const COMMANDS: readonly Command[] = [
  command<Found>({ name: "sources", operation: operation("find_workspaces"), args: [], text: (found) => foundText(found) }),
  command<PresentationListing | SearchResult>({ name: "ls", operation: operation("list_presentations"), args: [SOURCE], text: listingText }),
  command<Shown>({
    name: "show",
    operation: operation("read_presentation"),
    args: [SOURCE, { field: "path", shown: "<presentation>" }],
    text: presentationText,
  }),
  command<CheckResult, CheckWritten>({
    name: "check",
    operation: operation("check_presentations"),
    args: [SOURCE, { field: "path", shown: "<file-or-folder>", optional: true }],
    defaults: { lang: { value: systemLanguage, said: "this computer's language, if the tools speak it, else en" } },
    text: checkText,
    written: checkWritten,
  }),
  command<RulesAnswer>({ name: "rules", operation: operation("read_rules"), args: [], text: rulesText }),
  command<DumpWritten>({
    name: "dump",
    operation: operation("export_workspace"),
    args: [SOURCE],
    own: ["legacy"],
    text: (r) => `${r.source.label}: ${plural(r.source.songs, "song")} written to ${r.out}${unread(r.source, r.files.index)}`,
  }),
  command<CompareWritten>({
    name: "compare",
    operation: operation("compare_workspaces"),
    args: [{ ...SOURCE, shown: "<a>" }, { field: "other", shown: "<b>", source: true }],
    own: ["legacy", "prefer"],
    fills: { fields: ["labels", "prefer"], values: (labels, { prefer }) => compared(labels, prefer) },
    async text(r, ran) {
      return [
        summaryText(r.summary) + unread(r.a, r.files.json) + unread(r.b, r.files.json),
        ...(ran.input.offers ? ["", (await fs.readFile(r.files.offers, "utf8")).trimEnd(), ""] : []),
        ...(r.notes ?? []),
        ...folderLines(r.out, { Report: r.files.report, Data: r.files.json, Words: r.files.words, Offers: r.files.offers }),
        `Text: git diff --no-index --word-diff ${shellQuote(r.files.text.a)} ${shellQuote(r.files.text.b)}`,
      ].join("\n");
    },
  }),
  command<DuplicatesWritten>({
    name: "duplicates",
    operation: operation("find_duplicates"),
    args: [SOURCE],
    own: ["legacy"],
    text: (r) =>
      [
        `${r.source.label}: ${summaryLine(r.summary)}${unread(r.source, r.files.text)}`,
        ...(r.notes ?? []),
        ...folderLines(r.out, { Text: r.files.text, Data: r.files.json }),
      ].join("\n"),
  }),
  command<PlanSynced>({
    name: "plan-sync",
    operation: operation("plan_sync"),
    args: [
      { field: "compare", shown: "<compare>", local: true },
      { field: "decisions", shown: "<decisions>", local: true },
    ],
    own: ["backup-dir"],
    editing: true,
    // The base, which the plan is made for and its review applied in, then the other.
    async opens(input) {
      const given = input.compare as string;
      const file = (await fs.stat(given).catch(() => undefined))?.isDirectory() ? path.join(given, "compare.json") : given;
      const { compare } = await readSyncInput(file, input.decisions as string);
      return [compare[compare.base].root, compare[compare.base === "a" ? "b" : "a"].root];
    },
    async text(r, ran) {
      const report = (await fs.readFile(r.report.text, "utf8")).trimEnd();
      return r.review
        ? `${report}\nReview: ${r.review}\nNothing is written yet. With ${ran.root} open in the MCP server, ask it to open_review this ` +
            "folder; tick there what to write, then apply_edits writes it."
        : `${report}\nNothing to review. Report: ${r.out}`;
    },
  }),
];

/** What plan_sync answers: a review made, or only the report where nothing could be planned. */
type PlanSynced = { review?: string; out?: string; report: { json: string; text: string } };

/** The language of the person running the command, from the locale the shell gives. */
export function systemLanguage(): Lang {
  const env = process.env;
  const tags = [env.LC_ALL, env.LC_MESSAGES, env.LANG, Intl.DateTimeFormat().resolvedOptions().locale];
  // `fr_FR.UTF-8` is how a shell writes what a browser writes `fr-FR`.
  return detectLanguage(tags.filter((t): t is string => !!t && t !== "C" && t !== "POSIX").map((t) => t.replace("_", "-")));
}
