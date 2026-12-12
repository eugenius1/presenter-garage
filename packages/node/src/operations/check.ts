import path from "node:path";
import fs from "node:fs/promises";
import { createI18n, type I18n, type Lang } from "@presenter-garage/core/i18n/core";
import { describeFinding, findingTags } from "@presenter-garage/core/i18n/rules";
import { isPresentationFile } from "@presenter-garage/core/lib/folder";
import { CHECK_GUIDE, parseRules, RulesError, unknownMacros, type RuleSet } from "@presenter-garage/core/lib/rules";
import { contextWindows, shownGroupName, slideHeading } from "@presenter-garage/core/lib/slide-context";
import { isFile, isInside, UserError, resolveInRoots } from "../workspace";
import { realPath } from "../commands/out-folder";
import { sha256 } from "../write";
import { findRules, loadRules, RULES_JSON, RULES_MD, rulesConfiguration, saveRules, saveRulesInto, type LoadedRules } from "../rules";
import { labelOf, readSource, songPath, sourceMeta, type Source } from "../commands/source";
import type { Song, SongFinding } from "../commands/song";

/**
 * The team's rules: `check_presentations` runs them, `read_rules` and
 * `save_rules` read and compile them. One checker, whatever asks: every song
 * is read and checked by `readSource()`, the same read the command line's
 * `check`, its `--out` and the MCP server's `out` write from, so a model and
 * a person looking at one song are told the same thing.
 *
 * `save_rules` writes only `rules.json`, through `saveRules()` or
 * `saveRulesInto()` in `../rules.ts`.
 */

/** A song's finding, said in the reader's language. */
export type SaidFinding = SongFinding & { message: string };

export interface CheckResult {
  filesChecked: number;
  /** Which rules ran, and whether they can be trusted. */
  rules: RulesInUse;
  /** What a reader must know before trusting the findings: a list that could not be read, rules out of date. */
  notes: string[];
  /** How many breaks of each rule, across every file checked, leaving out what a person excepted. */
  totals: Record<string, number>;
  /** How many findings a person has excepted. */
  excepted: number;
  /** The walk stopped at its limit: not every file was checked. */
  truncated: boolean;
  /** The files with something to say: a break, or why the file could not be read. */
  files: {
    path: string;
    name: string;
    /** Set when the file could not be read; `findings` is then empty. */
    error?: string;
    findings: SaidFinding[];
  }[];
}

export interface RulesInUse {
  markdown?: string;
  json?: string;
  /** Given with the call rather than read from a file. */
  inline?: true;
  stale: boolean;
  /** No `rules.json` was found, so the default text checks ran. */
  defaulted: boolean;
  rules: number;
  exceptions: number;
  /** Where the rules were looked for, when none were found. */
  searched?: readonly string[];
}

/** The rules a call names, or the team's as found, or the default text checks. */
export async function rulesFor(inline: unknown, rulesDirs: readonly string[]): Promise<LoadedRules & { inline?: true }> {
  if (inline === undefined) return loadRules(await findRules(undefined, rulesDirs));
  try {
    return { set: parseRules(inline), stale: false, defaulted: false, inline: true };
  } catch (e) {
    if (e instanceof RulesError) throw new UserError(e.message);
    throw e;
  }
}

/** The rules as loaded, in counts, and where they were looked for when none were found. */
export function rulesMeta(rules: LoadedRules & { inline?: true }, searched?: readonly string[]): RulesInUse {
  return {
    ...(rules.markdown ? { markdown: rules.markdown } : {}),
    ...(rules.json ? { json: rules.json } : {}),
    ...(rules.inline ? { inline: true as const } : {}),
    stale: rules.stale,
    defaulted: rules.defaulted,
    rules: rules.set.rules.length,
    exceptions: rules.set.exceptions.length,
    ...(searched && !rules.markdown && !rules.json && !rules.inline ? { searched } : {}),
  };
}

/** What a reader must know of the rules before trusting what they found. */
export function rulesNotes(rules: LoadedRules, searched?: readonly string[]): string[] {
  if (rules.defaulted) {
    return [
      rules.markdown
        ? `${rules.markdown} has not been compiled into ${RULES_JSON} yet: only the default text checks ran.`
        : `No ${RULES_MD} or ${RULES_JSON} found${searched?.length ? ` in ${searched.join(" or ")}` : ""}: only the default text checks ran.`,
    ];
  }
  return rules.stale ? [`${rules.markdown} has changed since ${rules.json} was compiled from it: compile it again.`] : [];
}

/** What a reader must know before trusting a check of `source`, or of the rules alone. */
export function notes(source: Source | undefined, rules: LoadedRules, searched?: readonly string[]): string[] {
  return [...rulesNotes(rules, searched), ...(source?.ruleNotes ?? []).map((note) => `${source!.label}: ${note}`)];
}

/** Whether a rule set leans on ProPresenter's configured lists, so a missing one is worth saying. */
function usesLists(set: RuleSet): boolean {
  return set.rules.some((r) => r.tier !== "off" && ((r.check === "group-names" && !r.names) || r.check === "slide-macros" || r.check === "macro-alone"));
}

export interface CheckOptions {
  /** A `.pro` file or a folder inside the workspace; the whole workspace without it. */
  path?: string;
  /** Rules to run instead of the team's, in `rules.json`'s shape. */
  rules?: unknown;
  lang?: Lang;
}

/**
 * The workspace read for a check: every song under `path` read and checked
 * by the rules, each against its whole workspace's configured groups and
 * macros. A single file that will not read is the call's error, not a
 * finding.
 */
export async function readForCheck(root: string, { path: target, rules: inline }: CheckOptions, rulesDirs: readonly string[]) {
  const within = target ? await resolveInRoots([root], target) : undefined;
  const single = within !== undefined && (await isFile(within));
  if (single && !isPresentationFile(path.basename(within))) throw new UserError(`Not a presentation (.pro) file: ${target}`);
  const loaded = await rulesFor(inline, rulesDirs);
  // No dates: a check says nothing of when a song was edited.
  const source = await readSource({ label: labelOf(root), path: root }, { rules: loaded.set, within, undated: true, history: false });
  if (single && source.failures.length > 0) throw new UserError(source.failures[0].reason);
  return { source, loaded };
}

/**
 * The team's rules, run on one file or a whole folder. Only files with
 * something to say are listed; a clean workspace comes back short.
 */
export async function checkPresentations(root: string, options: CheckOptions = {}, rulesDirs: readonly string[] = []): Promise<CheckResult> {
  const { source, loaded } = await readForCheck(root, options, rulesDirs);
  const i18n = createI18n(options.lang ?? "en");
  // No inherited keys: a rule may be called `constructor`.
  const totals = Object.create(null) as Record<string, number>;
  let excepted = 0;
  for (const song of source.songs) {
    for (const finding of song.findings) {
      if (finding.excepted !== undefined) excepted++;
      else totals[finding.rule] = (totals[finding.rule] ?? 0) + 1;
    }
  }
  return {
    filesChecked: source.songs.length + source.failures.length,
    rules: rulesMeta(loaded, rulesDirs),
    notes: [...rulesNotes(loaded, rulesDirs), ...(usesLists(loaded.set) ? source.ruleNotes : [])],
    totals,
    excepted,
    truncated: source.truncated,
    files: [
      ...source.failures.map((failure) => ({
        path: songPath(source, failure),
        name: path.basename(failure.file).replace(/\.pro$/i, ""),
        error: failure.reason,
        findings: [],
      })),
      ...source.songs
        .filter((song) => song.findings.length > 0)
        .map((song) => ({
          path: songPath(source, song),
          name: song.name,
          findings: song.findings.map((finding) => ({ ...finding, message: describeFinding(i18n, finding) })),
        })),
    ].sort((a, b) => a.path.localeCompare(b.path)),
  };
}

export interface RulesAnswer {
  /** Where `RULES.md` is, and what it says: the team's rules in their own words. */
  markdown?: { path: string; text: string; sha256: string };
  /** Where `rules.json` is, and the rules compiled into it. */
  json?: { path: string; rules: RuleSet };
  /** Why `rules.json` could not be used, when it is there and is not valid. */
  problems?: string[];
  stale: boolean;
  /** Where the rules were looked for, in order. */
  searched: readonly string[];
  /** Every check a compiled rule can use, and what it takes. */
  checks: Record<string, string>;
}

/**
 * The team's rules, as written and as compiled, with everything needed to
 * compile them again. A `rules.json` that will not load is reported in
 * `problems` rather than refused: the model reading this is the one that
 * puts it right, and needs the prose to do it.
 */
export async function readRules(rulesDirs: readonly string[]): Promise<RulesAnswer> {
  const found = await findRules(undefined, rulesDirs);
  let loaded: LoadedRules | undefined;
  let problems: string[] | undefined;
  try {
    loaded = await loadRules(found);
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    problems = [e.message];
  }
  const markdown = loaded?.markdown ?? found?.markdown;
  const text = markdown ? await prose(markdown) : undefined;
  return {
    ...(text ? { markdown: text } : {}),
    ...(loaded?.json ? { json: { path: loaded.json, rules: loaded.set } } : {}),
    ...(problems ? { problems } : {}),
    // From the same bytes as the prose returned, so the two cannot describe different files.
    stale: text ? !loaded?.json || loaded.set.source?.sha256 !== text.sha256 : (loaded?.stale ?? true),
    searched: rulesDirs,
    checks: CHECK_GUIDE,
  };
}

/** `RULES.md` as read, with the hash `save_rules` is handed back to say this is what was compiled. */
async function prose(file: string) {
  const bytes = await fs.readFile(file);
  return { path: file, text: bytes.toString("utf8"), sha256: sha256(new Uint8Array(bytes)) };
}

/**
 * Compile the team's rules: check them, and write `rules.json` beside the
 * `RULES.md` found, or where there is none, over the `rules.json` found, or
 * into the rules folder.
 * `compiledFrom` is the hash `read_rules` gave with the prose, so rules
 * compiled from a file that has changed since are refused rather than
 * stamped as current.
 */
export async function saveRulesFile(
  { rulesDirs, rulesDir }: { rulesDirs: readonly string[]; rulesDir: string },
  rules: unknown,
  root: string,
  compiledFrom?: string
) {
  const found = await findRules(undefined, rulesDirs);
  // Where it would go, refused inside the workspace open, as every file the tools make outside one is: rules found
  // in the folder the server was started in can be in it.
  const into = found?.markdown ? path.dirname(found.markdown) : found?.json ? path.dirname(found.json) : rulesDir;
  if (isInside(await realPath(root), await realPath(into))) {
    throw new UserError(
      `${into} is inside the workspace ${root}, and rules.json is never written into a workspace. Keep the team's ` +
        `rules in the rules folder, ${rulesDir}. Nothing was written.`
    );
  }
  let set: RuleSet;
  try {
    set = parseRules(rules);
  } catch (e) {
    if (e instanceof RulesError) throw new UserError(e.message);
    throw e;
  }
  // Refused before writing: a name the workspace's list does not have would
  // make its rule find nothing, or everything. Only the rules that run
  // everywhere are held to the list of the workspace open now. A rule kept to
  // some libraries may be for another ProPresenter folder's, whose list is
  // not this one, so its macros are asked of each song it runs on, when it
  // is checked.
  const { macros } = await rulesConfiguration([root]);
  const unknown = unknownMacros(set, { macros: macros ?? [] }, { library: undefined });
  if (unknown.length) throw new UserError(`These macros are not in ProPresenter's list: ${unknown.join(", ")}. Nothing was written.`);
  let saved;
  if (found?.markdown) {
    if (compiledFrom === undefined) {
      throw new UserError(`The rules are compiled from ${found.markdown}: read it with read_rules and give its sha256 as compiledFrom. Nothing was written.`);
    }
    saved = await saveRules(found.markdown, set, compiledFrom);
  } else {
    if (compiledFrom !== undefined) {
      throw new UserError(`No ${RULES_MD} found in ${rulesDirs.join(" or ")} for compiledFrom to name. Nothing was written.`);
    }
    // Over the rules.json found, where there is one: the file read_rules showed, which one in the rules folder would hide.
    saved = await saveRulesInto(found?.json ? path.dirname(found.json) : rulesDir, set);
  }
  return { path: saved.path, rules: saved.set.rules.length, exceptions: saved.set.exceptions.length };
}

// The check as a person reads it, at a terminal or in check.txt: every
// break with two slides either side (`contextWindows()`), since whether a
// repeat marker is already sung out, or a Pause belongs where it is, is
// plain only from what is around it. An agent gets where each break is and
// what it says, and the words only when it asks: a workspace's worth of
// lyrics would fill its context and leave this computer for nothing.

interface FlatSlide {
  group: string;
  lines: string[];
  macros: string[];
}

const flatSlides = (song: Song): FlatSlide[] => song.groups.flatMap((g) => g.slides.map((s) => ({ group: g.name, ...s })));

export function checkText(source: Source, rules: LoadedRules, i18n: I18n): string {
  const out: string[] = [];
  let total = 0;
  let excepted = 0;
  for (const song of source.songs) {
    if (!song.findings.length) continue;
    const slides = flatSlides(song);
    out.push(`=== ${song.file}`);
    for (const finding of song.findings) {
      total++;
      if (finding.excepted !== undefined) excepted++;
      out.push(`  ${heading(finding, i18n)}`);
      out.push(...context(slides, finding).map((line) => `    ${line}`));
    }
    out.push("");
  }
  out.push(`${source.label}: ${total} rule breaks in ${source.songs.filter((s) => s.findings.length).length} of ${source.songs.length} songs` + (excepted ? `, ${excepted} of them excepted` : ""));
  out.push(...notes(source, rules));
  return out.join("\n");
}

function heading(finding: SongFinding, i18n: I18n): string {
  const where = `${i18n.f(i18n.t.tools.presentations.slide, { n: finding.slideIndex + 1 })}${finding.groupName ? ` [${shownGroupName(finding.groupName)}]` : ""}`;
  return `${where}: ${describeFinding(i18n, finding)} (${finding.rule}, ${findingTags(i18n, finding)})`;
}

/** The slides around a break, the one it is on marked, and its line marked where it has one. */
function context(slides: readonly FlatSlide[], finding: SongFinding): string[] {
  const lines: string[] = [];
  const [{ from, to }] = contextWindows([finding.slideIndex], slides.length);
  for (let i = from; i <= to; i++) {
    const slide = slides[i];
    const here = i === finding.slideIndex;
    lines.push(slideHeading(i, slide.group, slide.macros, here));
    for (const line of slide.lines) {
      const marked = here && finding.text !== undefined && line === finding.text;
      lines.push(`${marked ? ">" : " "}   ${line}`);
    }
  }
  return lines;
}

export function checkJson(source: Source, rules: LoadedRules, i18n: I18n, lyrics: boolean) {
  return {
    source: sourceMeta(source),
    rules: rulesMeta(rules),
    songs: source.songs
      .filter((song) => song.findings.length)
      .map((song) => ({
        file: song.file,
        breaks: song.breaks,
        findings: song.findings.map(({ text, ...finding }) => ({
          ...finding,
          message: describeFinding(i18n, finding),
          ...(lyrics && text !== undefined ? { text } : {}),
        })),
      })),
  };
}

/** The rules as loaded, as a person reads them at a terminal. */
export function rulesText(rules: LoadedRules): string {
  const tiers = { 1: 0, 2: 0, 3: 0, off: 0 } as Record<string, number>;
  for (const rule of rules.set.rules) tiers[String(rule.tier)]++;
  const lines = [
    rules.defaulted ? "Rules: the default text checks" : `Rules: ${rules.json}`,
    ...(rules.markdown ? [`From:  ${rules.markdown}`] : []),
    `${rules.set.rules.length} rules (tier 1: ${tiers[1]}, tier 2: ${tiers[2]}, tier 3: ${tiers[3]}, off: ${tiers.off}), ${rules.set.exceptions.length} exceptions`,
    ...rules.set.rules.map((r) => `  ${r.id}: ${r.check}, tier ${r.tier}${r.libraries ? `, only in ${r.libraries.join(", ")}` : ""}`),
    ...notes(undefined, rules),
  ];
  return lines.join("\n");
}
