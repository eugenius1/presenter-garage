import { z } from "zod";
import { UserError } from "../workspace";
import type { AnyOperation, Input, Operation, Shape } from "./operation";

/**
 * An operation's input as a surface other than a model asks for it: field by
 * field, each a plain value a command line takes as an option, or JSON. The
 * MCP server hands the zod schemas to its client as they are; the command
 * line makes its options from these (`optionFields()` in
 * `packages/cli/src/cli.ts`), so
 * what each operation takes is still said once, in the catalogue.
 */

/** What a field holds: anything that is not one plain value is JSON. */
export type FieldKind = "string" | "number" | "boolean" | "choice" | "json";

export interface Field {
  name: string;
  kind: FieldKind;
  optional: boolean;
  /** What it is, as the catalogue describes it. */
  description?: string;
  /** For a choice, what it may be. */
  choices?: readonly string[];
}

const KINDS: Partial<Record<string, FieldKind>> = { string: "string", number: "number", boolean: "boolean", enum: "choice" };

/** zod's own description of a schema: `type`, and for a wrapper the schema inside. */
interface Def {
  type: string;
  innerType?: z.ZodType;
}
const defOf = (schema: z.ZodType) => (schema as unknown as { def: Def }).def;

/** Every field an operation takes, in the order the catalogue gives them. */
export function fieldsOf(operation: AnyOperation): Field[] {
  return Object.entries(operation.input as Shape).map(([name, schema]) => {
    let inner = schema;
    while (defOf(inner).innerType && ["optional", "default", "nullable"].includes(defOf(inner).type)) inner = defOf(inner).innerType!;
    const kind = KINDS[defOf(inner).type] ?? "json";
    return {
      name,
      kind,
      optional: schema.safeParse(undefined).success,
      ...(schema.description !== undefined && { description: schema.description }),
      ...(kind === "choice" && { choices: (inner as z.ZodEnum).options as string[] }),
    };
  });
}

/** Arguments that are not what the operation takes: the caller's to put right, each said by the name the caller knows it by. */
export class InputError extends UserError {}

/**
 * Arguments a surface gathered, checked against what the operation takes,
 * and nothing else. `name` is what the caller called the operation, and
 * `said` names a field as the caller wrote it: a command, and its option
 * `--min-similarity`.
 */
export function parseInput<S extends Shape>(
  operation: Operation<S>,
  args: Record<string, unknown>,
  { name = operation.name, said = (field) => field }: { name?: string; said?: (field: string) => string } = {}
): Input<S> {
  const parsed = z.strictObject(operation.input).safeParse(args);
  if (parsed.success) return parsed.data as Input<S>;
  const problems = parsed.error.issues.map((issue) => {
    if (issue.code === "unrecognized_keys") return `${name} takes no ${issue.keys.map(said).join(", ")}.`;
    const field = issue.path.length ? String(issue.path[0]) : undefined;
    if (field === undefined) return issue.message;
    if (args[field] === undefined) return `${name} needs ${said(field)}.`;
    return `${said(field)}: ${issue.message}`;
  });
  throw new InputError(problems.join("\n"));
}
