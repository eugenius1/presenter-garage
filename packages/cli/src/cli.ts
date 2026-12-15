import fs from "node:fs/promises";
import path from "node:path";
import { parseArgs, type ParseArgsConfig } from "node:util";
import { outFolder, readIn, writeWhole, type OperationContext, type Reading } from "@presenter-garage/node/operations/catalogue";
import { fieldsOf, InputError, parseInput, type Field } from "@presenter-garage/node/operations/fields";
import { activeWorkspace, parseSource, sourceLetter } from "@presenter-garage/node/commands/source";
import { defaultReviewsDir } from "@presenter-garage/node/review";
import { defaultRulesDir, rulesSearchDirs } from "@presenter-garage/node/rules";
import { WorkspaceSession } from "@presenter-garage/node/session";
import { UserError, openRoots } from "@presenter-garage/node/workspace";
import { defaultBackupDir, openBackupDir } from "@presenter-garage/node/write";
import { COMMANDS, type Command, type OwnOption, type Ran } from "./commands";

/**
 * `presenter-garage`: the catalogue's operations at a terminal, one command
 * each (`./commands.ts`), with options made from what each operation takes.
 *
 * What goes to the terminal is what the operation answers, as a person
 * reads it: counts and paths for whatever writes files, and lyrics only
 * where the MCP tool gives them too -- `show`, the lines `ls --text` finds,
 * and with `--json`, the line each of `check`'s rule breaks is on. A list
 * that grows with the workspace is printed whole, or with `--out`, written
 * whole to a file instead.
 */

export interface Io {
  out: (text: string) => void;
  err: (text: string) => void;
  /** Whether `err` is a terminal, where a progress line can be redrawn in place. */
  interactive?: boolean;
}

/** `minSimilarity` as an option: `--min-similarity`. */
const flag = (field: string) => field.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/** Fields that name a folder on this computer, which the operations take as absolute paths: resolved against the folder the command runs in. */
const LOCAL = new Set(["out", "review"]);

/** The fields a command takes as options: every field of its operation that no argument fills, nor the command itself. */
function optionFields(command: Command): Field[] {
  const taken = new Set([...command.args.map((a) => a.field), ...(command.fills?.fields ?? [])]);
  return fieldsOf(command.operation).filter((field) => !taken.has(field.name));
}

interface OptionHelp {
  shown?: string;
  description: string;
}

const OWN: Record<OwnOption, OptionHelp & { multiple?: true }> = {
  legacy: {
    multiple: true,
    shown: "<label>=<dir>",
    description:
      "The .pro folder a ProPresenter 22 workspace was made from, for the dates songs show from before the upgrade, which " +
      "never decide (default: what ProPresenter's registry says, if present)",
  },
  prefer: { shown: "<label>", description: "The main workspace, kept when nothing else decides (default: the first)" },
  "backup-dir": { shown: "<dir>", description: "The backup folder the MCP server that applies the review uses (default: the app's own)" },
};

const EVERY: Record<"json" | "rules-dir" | "help", OptionHelp> = {
  json: { description: "Print JSON instead of text, for scripts and agents" },
  "rules-dir": {
    shown: "<dir>",
    description:
      "The rules folder, where the team's RULES.md and rules.json are looked for first, then in the folder the command " +
      "runs in (default: Documents/PresenterGarage)",
  },
  help: { description: "Say what the command does, and every option it takes" },
};

/** `--out` for a command whose answer grows with the workspace. */
const WHOLE: OptionHelp = {
  shown: "<dir>",
  description: "Write the whole answer to a new folder inside this one instead of printing it, never inside a workspace",
};

/** One parse for every command's options; each command's own are checked after. */
function allOptions(): NonNullable<ParseArgsConfig["options"]> {
  const options: NonNullable<ParseArgsConfig["options"]> = {
    help: { type: "boolean", short: "h" },
    json: { type: "boolean" },
    "rules-dir": { type: "string" },
  };
  const add = (name: string, type: "string" | "boolean", multiple?: true) => {
    const had = options[name];
    if (had && (had.type !== type || had.multiple !== multiple)) throw new Error(`--${name} is a ${had.type} for one command and a ${type} for another.`);
    options[name] = { type, ...(multiple && { multiple }) };
  };
  for (const command of COMMANDS) {
    for (const field of optionFields(command)) add(flag(field.name), field.kind === "boolean" ? "boolean" : "string");
    for (const own of command.own ?? []) add(own, "string", OWN[own].multiple);
    if (command.operation.grows) add("out", "string");
  }
  return options;
}

const OPTIONS = allOptions();

const synopsis = (command: Command) => [command.name, ...command.args.map((a) => (a.optional ? `[${a.shown}]` : a.shown))].join(" ");

/** Text wrapped to the width of a terminal, each line after the first indented by `indent`, the first starting at `start`. */
function wrap(text: string, indent: number, start = indent, width = 80): string {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line && (lines.length ? indent : start) + line.length + 1 + word.length > width) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  return lines.join(`\n${" ".repeat(indent)}`);
}

const COLUMN = 30;

/** A line of a list: its head, then what it is, in a column of its own. */
function listLine(head: string, description = ""): string {
  const padded = `  ${head}`;
  return `${padded.length < COLUMN ? padded.padEnd(COLUMN) : `${padded}\n${" ".repeat(COLUMN)}`}${wrap(description, COLUMN)}`;
}

const optionLine = (name: string, { shown, description }: OptionHelp) => listLine(`--${name}${shown ? ` ${shown}` : ""}`, description);

const shownTaking = (field: Field) =>
  field.kind === "boolean"
    ? undefined
    : field.kind === "choice"
      ? `<${field.choices!.join("|")}>`
      : field.kind === "json"
        ? "<file.json>"
        : field.kind === "number"
          ? "<n>"
          : LOCAL.has(field.name)
            ? "<dir>"
            : "<text>";

const everyOption = () => Object.entries(EVERY).map(([name, help]) => optionLine(name, help));

export const USAGE = `Usage: presenter-garage <command> [options]

Commands:
${COMMANDS.map((c) => listLine(synopsis(c), c.operation.title)).join("\n")}

presenter-garage <command> --help says what a command does and every option
it takes.

A source is a folder of .pro files, a ProPresenter 22 workspace folder, or
"active" (the workspace ProPresenter has open: version 22's, or with no
version 22 workspace, the one version 20 or 21 records). Sources are called
a and b, in the order given; to name one, put a label in front:
  annex=private/machines/annex   main=active
A presentation, file or folder after a source is a path inside it, as ls
lists it (Chants/Gloire.pro); every other path is from the folder the
command runs in.

Options every command takes:
${everyOption().join("\n")}

Whatever writes files makes a new folder of its own inside the folder it is
given, such as dump-2026-11-26T10-12-02Z, and writes only there: nothing
already in that folder is ever replaced or removed, and it is never inside a
workspace the run reads. Nothing is ever written to a workspace.`;

function commandHelp(command: Command): string {
  const fields = optionFields(command);
  const described = (field: Field) => {
    const said = command.defaults?.[field.name]?.said;
    const description = field.description ?? "";
    if (said === undefined) return description;
    return /\(default [^)]*\)/.test(description) ? description.replace(/\(default [^)]*\)/, `(default: ${said})`) : `${description} (default: ${said})`;
  };
  const options = [
    ...fields.map((field) => optionLine(flag(field.name), { shown: shownTaking(field), description: described(field) })),
    ...(command.own ?? []).map((own) => optionLine(own, OWN[own])),
    ...(command.operation.grows ? [optionLine("out", WHOLE)] : []),
    ...everyOption(),
  ];
  return [
    `Usage: presenter-garage ${synopsis(command)} [options]`,
    "",
    wrap(command.operation.description, 0),
    "",
    // Said once, for every surface: it names fields and other tools as the MCP server has them.
    wrap(
      `Said as the MCP server's ${command.operation.name} tool says it: a field it names is an argument above or an option ` +
        "below (notUsedSince is --not-used-since), and a tool it names is the server's.",
      0
    ),
    "",
    "Options:",
    ...options,
  ].join("\n");
}

class UsageError extends Error {}

export async function run(argv: readonly string[], io: Io): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({ args: [...argv], allowPositionals: true, tokens: true, options: OPTIONS });
  } catch (e) {
    io.err(`${(e as Error).message}\n\n${USAGE}`);
    return 2;
  }
  const { values, positionals, tokens } = parsed;
  const [name, ...args] = positionals;
  const command = COMMANDS.find((c) => c.name === name);
  if (!command) {
    if (values.help || name === "help") {
      io.out(USAGE);
      return 0;
    }
    io.err(name ? `Unknown command: ${name}\n\n${USAGE}` : USAGE);
    return 2;
  }
  if (values.help) {
    io.out(commandHelp(command));
    return 0;
  }

  try {
    const given = new Set(tokens.flatMap((t) => (t.kind === "option" ? [t.name] : [])));
    const ran = await prepare(command, args, values, given, io);
    const { answer, whole } = await perform(command, ran, values);
    if (values.json) io.out(JSON.stringify(answer, null, 2));
    else if (!whole) io.out(await command.text(answer as never, ran));
    else io.out(command.written ? command.written(answer as never, ran) : wholeText(answer));
    return 0;
  } catch (e) {
    if (e instanceof UsageError || e instanceof InputError) {
      io.err(`${e.message}\n\n${commandHelp(command)}`);
      return 2;
    }
    // A folder that cannot be written, or a path that is a file: the person's to put right, not a crash.
    const fsError = typeof (e as NodeJS.ErrnoException).code === "string" && (e as NodeJS.ErrnoException).syscall;
    if (e instanceof UserError || fsError) {
      const message = (e as Error).message;
      io.err(values.json ? JSON.stringify({ error: message }) : message);
      return 1;
    }
    throw e;
  }
}

type Values = Record<string, string | boolean | (string | boolean)[] | undefined>;

interface Prepared extends Ran {
  context: OperationContext;
}

/** The command's arguments and options as its operation's input, checked, and the workspace it reads opened. */
async function prepare(command: Command, args: readonly string[], values: Values, given: ReadonlySet<string>, io: Io): Promise<Prepared> {
  const fields = optionFields(command);
  const allowed = new Set([
    ...fields.map((f) => flag(f.name)),
    ...(command.own ?? []),
    ...(command.operation.grows ? ["out"] : []),
    ...Object.keys(EVERY),
  ]);
  const stray = [...given].filter((option) => !allowed.has(option));
  if (stray.length) throw new UsageError(`${command.name} takes no ${stray.map((o) => `--${o}`).join(", ")}.`);
  const required = command.args.filter((a) => !a.optional).length;
  if (args.length < required || args.length > command.args.length) {
    throw new UsageError(`${command.name} takes ${command.args.map((a) => (a.optional ? `[${a.shown}]` : a.shown)).join(" ") || "no arguments"}.`);
  }

  const input: Record<string, unknown> = {};
  const labels: string[] = [];
  const named: { label: string; dir: string }[] = [];
  for (const [i, value] of args.entries()) {
    const arg = command.args[i];
    if (arg.source) {
      const spec = parseSource(value, sourceLetter(named.length));
      const dir = spec.path === "active" ? path.resolve(await activeWorkspace()) : localPath(spec.path, arg.shown);
      labels.push(spec.label);
      named.push({ label: spec.label, dir });
      if (arg.field !== "source") input[arg.field] = dir;
    } else input[arg.field] = arg.local ? localPath(value, arg.shown) : value;
  }
  for (const field of fields) {
    const value = values[flag(field.name)];
    if (value !== undefined) input[field.name] = await asField(field, value);
  }
  Object.assign(input, command.fills?.values(labels, { prefer: typeof values.prefer === "string" ? values.prefer : undefined }));
  for (const [field, { value }] of Object.entries(command.defaults ?? {})) input[field] ??= value();
  for (const [field, value] of Object.entries(input)) if (value === undefined) delete input[field];
  const said = (field: string) => command.args.find((a) => a.field === field)?.shown ?? `--${flag(field)}`;
  const checked = parseInput(command.operation, input, { name: command.name, said }) as Record<string, unknown>;
  const legacy = legacyFolders(values.legacy);

  const backupDir = typeof values["backup-dir"] === "string" ? localPath(values["backup-dir"], "--backup-dir") : undefined;
  const session = new WorkspaceSession({ workspaceReadOnly: !command.editing, ...(backupDir !== undefined && { backupDir }) });
  const reads = named.length ? named.map((n) => n.dir) : ((await command.opens?.(checked)) ?? []);
  // Refused before the session makes it, inside the other workspace a plan reads as much as the one it opens.
  if (command.editing && reads.length) {
    await openBackupDir(backupDir ?? defaultBackupDir(), await openRoots(reads));
  }
  const root = reads.length ? (await session.open(reads[0], "named")).root : undefined;
  // Each workspace named, by its real folder, as the operation reads it.
  const byRoot = new Map<string, string>();
  for (const [i, { label, dir }] of named.entries()) byRoot.set(i === 0 && root ? root : (await openRoots([dir]))[0], label);
  const rulesDir = typeof values["rules-dir"] === "string" ? localPath(values["rules-dir"], "--rules-dir") : path.resolve(defaultRulesDir());
  const context: OperationContext = {
    session,
    rulesDirs: rulesSearchDirs(process.cwd(), undefined, rulesDir),
    rulesDir,
    reviewsDir: defaultReviewsDir(),
    signal: new AbortController().signal,
    // Only the workspaces named on the command line, or in a file named on it, are read: naming one is the person's leave.
    approve: async () => "accept" as const,
    reading: (at) => reading(byRoot.get(at), legacy, io),
  };
  return { root, input: checked, labels: byRoot, context };
}

/** An option's text as its field takes it: a number, a JSON file read, a folder made absolute, or as it is. */
async function asField(field: Field, value: string | boolean | (string | boolean)[]): Promise<unknown> {
  if (typeof value !== "string") return value;
  if (field.kind === "number") return value.trim() === "" ? value : Number(value);
  if (field.kind === "json") {
    try {
      return JSON.parse(await fs.readFile(path.resolve(value), "utf8"));
    } catch (e) {
      throw new InputError(`--${flag(field.name)} takes a JSON file: ${value} could not be read as one (${(e as Error).message}).`);
    }
  }
  return LOCAL.has(field.name) ? localPath(value, `--${flag(field.name)}`) : value;
}

/**
 * A file or folder named on the command line, made absolute. An empty name is refused rather than
 * taken, as `path.resolve()` takes it, for the folder the command was run in: `.` says that.
 */
function localPath(value: string, said: string): string {
  if (value === "") throw new UsageError(`${said} takes a path, not an empty name; give . for the folder you are in.`);
  return path.resolve(value);
}

/** How a workspace is read here: by the label it was given, with a legacy folder named for it, and a progress line at a terminal. */
function reading(label: string | undefined, legacy: ReadonlyMap<string, string>, io: Io): Reading {
  const folder = label === undefined ? undefined : legacy.get(label);
  return {
    ...(label !== undefined && { label }),
    ...(folder !== undefined && { legacy: folder }),
    ...(io.interactive && {
      progress: (done: number, total: number, name: string) => {
        if (done === total) io.err("\r\x1b[K");
        else if (done === 0 || done % 25 === 0) io.err(`\rReading ${name}: ${done} of ${total}`);
      },
    }),
  };
}

function legacyFolders(specs: Values[string]): Map<string, string> {
  const map = new Map<string, string>();
  for (const spec of Array.isArray(specs) ? specs : []) {
    const at = typeof spec === "string" ? spec.indexOf("=") : -1;
    if (at <= 0) throw new UsageError(`--legacy takes label=folder, not ${spec}`);
    map.set((spec as string).slice(0, at), localPath((spec as string).slice(at + 1), "--legacy"));
  }
  return map;
}

/** Run the operation: its answer, or with `--out` for one whose answer grows, the whole of it written to a file. */
async function perform(command: Command, ran: Prepared, values: Values): Promise<{ answer: unknown; whole: boolean }> {
  const { operation } = command;
  if (!operation.run) throw new Error(`${operation.name} has no run for the command line.`);
  if (!operation.grows || typeof values.out !== "string") return { answer: await operation.run(ran.input, ran.context), whole: false };
  // Refused before the workspace is read for it.
  const out = outFolder(localPath(values.out, "--out"));
  if (operation.writeOut) return { answer: await operation.writeOut(ran.input, ran.context, out), whole: true };
  const answer = (await operation.run(ran.input, ran.context)) as Record<string, unknown>;
  return { answer: await writeWhole(operation.name, operation.grows.keys, answer, out, readIn(ran.context.session), [], operation.grows.items), whole: true };
}

/** A growing answer written whole: how many of each list, and where. */
function wholeText(written: unknown): string {
  const { file, counts } = written as { file: string; counts: Record<string, number> };
  const said = Object.entries(counts).map(([key, n]) => `${n} ${key}`);
  return `${said.join(", ")} written to ${file}`;
}
