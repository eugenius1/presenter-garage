import { describe, expect, it } from "vitest";
import { z } from "zod";
import { CATALOGUE } from "../operations/catalogue";
import { fieldsOf, InputError, parseInput } from "../operations/fields";
import { defineOperation } from "../operations/operation";

const operation = (name: string) => CATALOGUE.find((o) => o.name === name)!;

describe("fieldsOf", () => {
  it("says each field as a terminal takes it, in the catalogue's order", () => {
    expect(fieldsOf(operation("list_presentations")).map(({ name, kind, optional }) => [name, kind, optional])).toEqual([
      ["query", "string", true],
      ["details", "boolean", true],
      ["text", "string", true],
      ["folder", "string", true],
      ["notUsedSince", "string", true],
      ["usedSince", "string", true],
      ["sort", "choice", true],
    ]);
    expect(fieldsOf(operation("list_presentations")).find((f) => f.name === "sort")).toMatchObject({
      choices: ["name", "lastUsed"],
      description: expect.stringContaining("most recently shown first"),
    });
    const duplicates = fieldsOf(operation("find_duplicates"));
    expect(duplicates.find((f) => f.name === "out")).toMatchObject({ kind: "string", optional: false });
    expect(duplicates.find((f) => f.name === "minSimilarity")).toMatchObject({ kind: "number", optional: true });
    // Anything that is not one plain value is JSON, as the command line reads it from a file.
    expect(fieldsOf(operation("check_presentations")).find((f) => f.name === "rules")).toMatchObject({ kind: "json", optional: true });
    expect(fieldsOf(operation("read_presentation")).find((f) => f.name === "revisions")).toMatchObject({ kind: "boolean" });
  });

  it("reads through a default as through an optional", () => {
    const op = defineOperation({
      name: "probe",
      title: "Probe",
      description: "",
      input: { n: z.number().default(3).describe("A number."), pick: z.enum(["a", "b"]).nullable().optional() },
      touches: "reads",
    });
    expect(fieldsOf(op)).toEqual([
      { name: "n", kind: "number", optional: true, description: "A number." },
      { name: "pick", kind: "choice", optional: true, choices: ["a", "b"] },
    ]);
  });
});

describe("parseInput", () => {
  const said = (field: string) => `--${field}`;

  it("gives back what the operation takes, defaults and all", () => {
    expect(parseInput(operation("find_duplicates"), { out: "/tmp/x", minSimilarity: 0.9 })).toEqual({ out: "/tmp/x", minSimilarity: 0.9 });
  });

  it("refuses what it does not take, and says each problem by the caller's names", () => {
    const refused = (args: Record<string, unknown>) => {
      try {
        parseInput(operation("find_duplicates"), args, { name: "duplicates", said });
      } catch (e) {
        expect(e).toBeInstanceOf(InputError);
        return (e as Error).message;
      }
      throw new Error("not refused");
    };
    expect(refused({ out: "/tmp/x", lyrics: true })).toBe("duplicates takes no --lyrics.");
    expect(refused({})).toBe("duplicates needs --out.");
    expect(refused({ out: "/tmp/x", minSimilarity: Number("high") })).toMatch(/^--minSimilarity: /);
    // Every problem at once, not the first.
    expect(refused({ minSimilarity: "x", other: 1 }).split("\n")).toHaveLength(3);
  });
});
