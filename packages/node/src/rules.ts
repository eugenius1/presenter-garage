import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { decodeGroupsDocument, decodeMacrosDocument, readGroups, readMacros } from "@presenter-garage/core/lib/configuration";
import {
  appliesTo,
  DEFAULT_RULES,
  libraryOfSong,
  parseRules,
  RulesError,
  styleKey,
  type RuleConfiguration,
  type RuleSet,
} from "@presenter-garage/core/lib/rules";
import type { SlideStyle } from "@presenter-garage/core/lib/style";
import { themeStyle } from "./themes";
import { findGroups, findMacros, UserError, readWorkspaceFile } from "./workspace";
import { databaseAt, isInDatabase } from "./database";
import { sha256 } from "./write";

/**
 * A team's `RULES.md`, and the `rules.json` an agent compiled from it.
 *
 * Found in the rules folder (`~/Documents/PresenterGarage` unless one is
 * named), then in the folder the agent or the command runs in. A path given
 * outright wins. Read from anywhere, but never written inside a
 * ProPresenter 22 workspace: that folder is ProPresenter's, and what its
 * Cloud sync makes of a file it did not write is not known.
 *
 * The only file written here is `rules.json`: beside the `RULES.md` it was
 * compiled from, or, with no `RULES.md` anywhere, over the `rules.json`
 * found, or into the rules folder. It
 * is not a ProPresenter file, so AGENTS.md's write guards are not what
 * protects it; what does is that it is written nowhere else, and only once
 * it parses.
 */

export const RULES_MD = "RULES.md";
export const RULES_JSON = "rules.json";

/** The rules folder when none is named: one of Presenter Garage's own, beside ProPresenter's in Documents. */
export const defaultRulesDir = (home = os.homedir()) => path.join(home, "Documents", "PresenterGarage");

/** Where a team's rules are looked for when no path is given, in order: the rules folder, then the folder this runs in. */
export function rulesSearchDirs(cwd = process.cwd(), home = os.homedir(), rulesDir = defaultRulesDir(home)): string[] {
  return [...new Set([path.resolve(rulesDir), path.resolve(cwd)])];
}

export interface FoundRules {
  /** The prose, where there is one. */
  markdown?: string;
  /** The compiled rules, where they have been compiled. */
  json?: string;
}

/**
 * Whether a file is there. Only "not there" counts as no: a folder that
 * cannot be read is said, rather than quietly passed over for the next
 * place or the default checks, which would run rules nobody chose.
 */
async function exists(p: string): Promise<boolean> {
  try {
    return (await fs.stat(p)).isFile();
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return false;
    throw new UserError(`Could not look for rules at ${p}: ${(e as Error).message}`);
  }
}

async function inFolder(dir: string): Promise<FoundRules | undefined> {
  const markdown = path.join(dir, RULES_MD);
  const json = path.join(dir, RULES_JSON);
  const [hasMarkdown, hasJson] = await Promise.all([exists(markdown), exists(json)]);
  if (!hasMarkdown && !hasJson) return undefined;
  return { ...(hasMarkdown ? { markdown } : {}), ...(hasJson ? { json } : {}) };
}

/**
 * The rules to use: those at `given` (a `RULES.md`, a `rules.json` or a
 * folder holding either), or the first found in `dirs`. Nothing when none is
 * found and none was named; an error when one was named and is not there.
 */
export async function findRules(given?: string, dirs: readonly string[] = rulesSearchDirs()): Promise<FoundRules | undefined> {
  if (given !== undefined) {
    const resolved = path.resolve(given);
    const stat = await fs.stat(resolved).catch(() => undefined);
    if (stat?.isDirectory()) {
      const found = await inFolder(resolved);
      if (!found) throw new UserError(`No ${RULES_MD} or ${RULES_JSON} in ${given}.`);
      return found;
    }
    if (!stat?.isFile()) throw new UserError(`Rules file not found: ${given}`);
    const sibling = await inFolder(path.dirname(resolved));
    return resolved.toLowerCase().endsWith(".json")
      ? { json: resolved, ...(sibling?.markdown ? { markdown: sibling.markdown } : {}) }
      : { markdown: resolved, ...(sibling?.json ? { json: sibling.json } : {}) };
  }
  for (const dir of dirs) {
    const found = await inFolder(dir);
    if (found) return found;
  }
  return undefined;
}

export interface LoadedRules extends FoundRules {
  set: RuleSet;
  /** `RULES.md` has changed since `rules.json` was compiled from it, or was never recorded. */
  stale: boolean;
  /** There is no `rules.json` yet, so the default text checks stand in. */
  defaulted: boolean;
}

/**
 * Read the compiled rules. With none compiled yet, the default text checks
 * stand in, and `defaulted` says so: a `RULES.md` an agent has not compiled
 * is not a reason to check nothing.
 */
export async function loadRules(found: FoundRules | undefined): Promise<LoadedRules> {
  if (!found?.json) return { ...found, set: DEFAULT_RULES, stale: found?.markdown !== undefined, defaulted: true };
  let value: unknown;
  try {
    value = JSON.parse(await fs.readFile(found.json, "utf8"));
  } catch (e) {
    throw new UserError(`${found.json} is not JSON: ${(e as Error).message}`);
  }
  let set: RuleSet;
  try {
    set = parseRules(value);
  } catch (e) {
    if (e instanceof RulesError) throw new UserError(`${found.json}: ${e.message}`);
    throw e;
  }
  const stale = found.markdown ? set.source?.sha256 !== (await markdownHash(found.markdown)) : false;
  return { ...found, set, stale, defaulted: false };
}

async function markdownHash(file: string): Promise<string> {
  return sha256(new Uint8Array(await fs.readFile(file)));
}

/** Write `rules.json` beside `RULES.md`, stamped with the hash `RULES.md` has now, once it parses. */
export async function saveRules(markdown: string, value: unknown, compiledFrom?: string): Promise<{ path: string; set: RuleSet }> {
  if (path.basename(markdown) !== RULES_MD || !(await exists(markdown))) {
    throw new UserError(`Rules are saved beside a ${RULES_MD}, and ${markdown} is not one.`);
  }
  if (await inDatabase(markdown)) throw new UserError(`${markdown} is inside a ProPresenter 22 workspace, which rules.json is never written into.`);
  let set: RuleSet;
  try {
    set = parseRules(value);
  } catch (e) {
    if (e instanceof RulesError) throw new UserError(e.message);
    throw e;
  }
  // The hash is of the prose the rules were compiled from. When the caller
  // says which that was and it has changed since, the rules describe an older
  // file, and stamping today's hash on them would call them current.
  const sha256 = await markdownHash(markdown);
  if (compiledFrom !== undefined && compiledFrom !== sha256) {
    throw new UserError(`${markdown} has changed since it was read: read it again and compile the rules from what it says now. Nothing was written.`);
  }
  set = { ...set, source: { file: RULES_MD, sha256 } };
  return { path: await writeRulesJson(path.dirname(markdown), set), set };
}

/**
 * Write `rules.json` into a folder, the rules folder made if need be, where
 * there is no `RULES.md` to put it beside: rules compiled from what a person
 * said rather than from a file. Refused where that folder holds a `RULES.md`, whose
 * rules these would then claim to be.
 */
export async function saveRulesInto(dir: string, value: unknown): Promise<{ path: string; set: RuleSet }> {
  const folder = path.resolve(dir);
  if (await exists(path.join(folder, RULES_MD))) throw new UserError(`${folder} holds a ${RULES_MD}: compile the rules from it.`);
  if (await inDatabase(folder)) throw new UserError(`${folder} is inside a ProPresenter 22 workspace, which rules.json is never written into.`);
  let set: RuleSet;
  try {
    set = parseRules(value);
  } catch (e) {
    if (e instanceof RulesError) throw new UserError(e.message);
    throw e;
  }
  await fs.mkdir(folder, { recursive: true });
  return { path: await writeRulesJson(folder, set), set };
}

/**
 * Whether a path is inside a ProPresenter 22 workspace: one this run has
 * opened, or any found by looking up from the path itself, so a workspace
 * never opened is not written into either.
 */
async function inDatabase(p: string): Promise<boolean> {
  if (await isInDatabase(p)) return true;
  for (let dir = path.resolve(p); ; dir = path.dirname(dir)) {
    const real = await fs.realpath(dir).catch(() => undefined);
    if (real && (await databaseAt(real))) return true;
    if (path.dirname(dir) === dir) return false;
  }
}

/** Written to a hidden file first and renamed over, so a crash leaves the old rules or the new ones, never half of either. */
async function writeRulesJson(dir: string, set: RuleSet): Promise<string> {
  const target = path.join(dir, RULES_JSON);
  const temp = path.join(dir, `.${RULES_JSON}.${randomBytes(6).toString("hex")}`);
  await fs.writeFile(temp, `${JSON.stringify(set, null, 2)}\n`, { flag: "wx" });
  try {
    await fs.rename(temp, target);
  } catch (e) {
    await fs.rm(temp, { force: true });
    throw e;
  }
  return target;
}

/**
 * ProPresenter's configured groups and macros under `roots`, as far as they
 * can be read, and the theme styles `set`'s `slide-style` rules name. A list
 * that is missing is left out rather than failing the check: `group-names`
 * then says it had nothing to check against, and macros are matched by the
 * names the slides record. A style that cannot be found is not: it is in
 * `styleProblems`, for {@link unusableStyles} to refuse the rules with.
 */
export async function rulesConfiguration(
  roots: readonly string[],
  set?: RuleSet
): Promise<RuleConfiguration & { problems: string[]; styleProblems: Map<string, string> }> {
  // Each list's problem kept with it, and the two said in one order: read side by side, they finish in either.
  const read = async <T>(
    find: (roots: readonly string[]) => Promise<string | undefined>,
    decode: (bytes: Uint8Array) => T[],
    what: string
  ): Promise<{ list?: T[]; problem?: string }> => {
    const file = await find(roots);
    if (!file) return { problem: `No configured ${what} found.` };
    try {
      return { list: decode((await readWorkspaceFile(roots, file)).bytes) };
    } catch (e) {
      return { problem: `The configured ${what} could not be read: ${(e as Error).message}` };
    }
  };
  const [readGroupsList, readMacrosList] = await Promise.all([
    read(findGroups, (bytes) => readGroups(decodeGroupsDocument(bytes)), "groups"),
    read(findMacros, (bytes) => readMacros(decodeMacrosDocument(bytes)), "macros"),
  ]);
  const { list: groups } = readGroupsList;
  const { list: macros } = readMacrosList;
  const problems = [readGroupsList.problem, readMacrosList.problem].filter((p): p is string => p !== undefined);
  // An empty list is no list to check names against, and the check then says nothing: said here, so that is not mistaken for a clean workspace.
  if (groups?.length === 0) problems.push("The configured group list is empty, so group names were not checked against it.");
  if (macros?.length === 0) problems.push("The configured macro list is empty, so macro names were matched as slides recorded them and not checked against it.");
  const { styles, styleProblems } = await ruleStyles(roots, set);
  return { ...(groups ? { groups } : {}), ...(macros ? { macros } : {}), ...(styles.size ? { styles } : {}), problems, styleProblems };
}

/** Each theme style a running `slide-style` rule names, by `styleKey()`, or why it cannot be had. */
async function ruleStyles(roots: readonly string[], set: RuleSet | undefined) {
  const styles = new Map<string, SlideStyle>();
  const styleProblems = new Map<string, string>();
  for (const rule of set?.rules ?? []) {
    if (rule.check !== "slide-style" || rule.tier === "off") continue;
    const key = styleKey(rule.theme, rule.style);
    if (styles.has(key) || styleProblems.has(key)) continue;
    try {
      styles.set(key, await themeStyle(roots, rule.theme, rule.style));
    } catch (e) {
      if (!(e instanceof UserError)) throw e;
      styleProblems.set(key, e.message);
    }
  }
  return { styles, styleProblems };
}

/**
 * Why the running `slide-style` rules that apply to a song in `library`
 * cannot run: a theme or style that is not there, or is named twice. Such a
 * rule would find nothing, which reads as every slide having the look, so a
 * caller refuses the rules rather than report that. With no song given,
 * every rule kept to no library counts, as `unknownMacros()` has it.
 */
export function unusableStyles(set: RuleSet, styleProblems: ReadonlyMap<string, string>, song?: { library: string | undefined }): string[] {
  const problems = new Set<string>();
  for (const rule of set.rules) {
    if (rule.check !== "slide-style" || rule.tier === "off") continue;
    if (song ? !appliesTo(rule, song.library) : rule.libraries !== undefined) continue;
    const problem = styleProblems.get(styleKey(rule.theme, rule.style));
    if (problem) problems.add(`${rule.id}: ${problem}`);
  }
  return [...problems];
}

/**
 * `set` without the `slide-style` rules whose style `styleProblems` says
 * cannot be read: what a comparison that notes them, rather than refusing,
 * runs, so the macros such a rule would skip slides by are not asked for
 * either.
 */
export function runnableRules(set: RuleSet, styleProblems: ReadonlyMap<string, string>): RuleSet {
  return { ...set, rules: set.rules.filter((rule) => rule.check !== "slide-style" || !styleProblems.has(styleKey(rule.theme, rule.style))) };
}

/**
 * The library a song is in. Where a `Libraries` folder holds it, whichever
 * folder was read, the one directly under `Libraries`: a song in
 * `Libraries/Songs/Advent` is in Songs read from the ProPresenter folder or
 * from `Songs` itself, so rules and exceptions kept to Songs cover the same
 * songs either way. The `Libraries` taken is the last with a folder between
 * it and the song, so a folder named Libraries inside a library is not one;
 * and where the folder straight above it is also `Libraries`, inside the
 * folder read, that one, so a library itself named Libraries is in Libraries
 * (`Libraries/Libraries/Advent/Holy.pro`). Elsewhere, as `libraryOfSong` has it.
 *
 * Read as the root itself, a library named Libraries cannot be told from a
 * workspace's `Libraries` folder: a song in a folder inside it is taken as in
 * a library of that folder's name.
 */
export function libraryOf(root: string, file: string): string | undefined {
  const parts = path.resolve(file).split(path.sep);
  const top = path.resolve(root);
  // The index of the root's last component; none for a drive's or the disk's own root.
  const rootAt = top === path.parse(top).root ? 0 : top.split(path.sep).length - 1;
  let at = parts.slice(0, parts.length - 2).lastIndexOf("Libraries");
  if (at - 1 > rootAt && parts[at - 1] === "Libraries") at -= 1;
  if (at >= 0) return parts[at + 1];
  return libraryOfSong(path.basename(root), path.relative(root, file).split(path.sep));
}
