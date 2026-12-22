import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The write path stays where AGENTS.md says it is. An operation is shared by
 * every surface and never writes a presentation, so it imports none of the
 * modules that do; and `applyPlan()` is reached only through the session,
 * from the surfaces that asked the person: `apply_edits` (with a plan id or a
 * review) and the desktop app. A file's path changes (a presentation
 * renamed) only inside that same path: worked out by `pathAfter()` and
 * written by `relocateOne()`, which `replaceOne()` alone calls, past the same
 * backup and checks as any other file.
 */

const SRC = path.resolve(__dirname, "..");
const REPO = path.resolve(SRC, "..", "..", "..");
const WRITERS = ["apply", "write", "database-write"];

/** Every source file under `dir`, tests left out. */
function sources(dir: string): string[] {
  return fs.readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.tsx?$/.test(file) && !file.split(path.sep).includes("__tests__") && !file.split(path.sep).includes("node_modules"))
    .map((file) => path.join(dir, file));
}

/** A file's code without its comments, so a call named in prose is not counted. */
function code(file: string): string {
  return fs.readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
}

/** Every module a file imports or re-exports from, type-only and dynamic ones included, without its extension. */
function imported(file: string): string[] {
  const text = code(file);
  return [
    ...text.matchAll(/\b(?:import|export)\b[^;]*?\bfrom\s+["']([^"']+)["']/g),
    ...text.matchAll(/\b(?:import|require)\s*\(\s*["']([^"']+)["']\s*\)/g),
  ].map(([, spec]) => spec.replace(/\.[cm]?[jt]s$/, ""));
}

/** The files, relative to the repository, whose code matches `call`. */
function calling(call: RegExp): string[] {
  const roots = ["packages", "apps"].flatMap((top) =>
    fs.readdirSync(path.join(REPO, top)).map((name) => path.join(REPO, top, name, "src")).filter((dir) => fs.existsSync(dir))
  );
  return roots
    .flatMap(sources)
    .filter((file) => call.test(code(file)))
    .map((file) => path.relative(REPO, file).split(path.sep).join("/"))
    .sort();
}

describe("the write path", () => {
  it("is imported by no operation", () => {
    const operations = sources(path.join(SRC, "operations"));
    expect(operations.length).toBeGreaterThan(10);
    for (const file of operations) {
      const writers = imported(file).filter((spec) => WRITERS.some((writer) => spec === `../${writer}` || spec === `@presenter-garage/node/${writer}`));
      expect(writers, path.basename(file)).toEqual([]);
    }
  });

  it("is reached only through the session, from apply_edits and the desktop app", () => {
    // Defined in apply.ts, called by the session alone.
    expect(calling(/\bapplyPlan\s*\(/)).toEqual(["packages/node/src/apply.ts", "packages/node/src/session.ts"]);
    // The session's two ways in: a plan the person was asked about, and the lines the desktop app's page sent.
    expect(calling(/\bsession\.apply\s*\(/)).toEqual(["packages/mcp/src/edits.ts", "packages/mcp/src/review-tools.ts"]);
    expect(calling(/\.applyChosen\s*\(/)).toEqual(["apps/desktop/src/handlers.ts"]);
  });

  it("writes playlists only from applyPlan(), past the same backup and checks as a presentation", () => {
    // A folder of `.pro` files: the playlist document is one more replacement of the run in apply.ts.
    expect(calling(/\bplaylistReplacement\s*\(/)).toEqual(["packages/node/src/apply.ts", "packages/node/src/playlist-write.ts"]);
    // ProPresenter 22: changed inside the store's lock, beside the presentations' rows, in database-write.ts alone.
    expect(calling(/\beditPlaylists\s*\(/)).toEqual(["packages/node/src/database-write.ts", "packages/node/src/playlist-loro.ts"]);
    // The planner's rehearsal, and the writer's, make the change only on a copy in memory.
    expect(calling(/\brehearsePlaylists\s*\(/)).toEqual(["packages/node/src/database-write.ts", "packages/node/src/playlist-loro.ts", "packages/node/src/playlist-planning.ts"]);
    // The playlist writers are imported by no operation either: an operation plans playlists, never writes them.
    for (const file of sources(path.join(SRC, "operations"))) {
      expect(imported(file).filter((spec) => spec.endsWith("playlist-write") || spec.endsWith("playlist-loro")), path.basename(file)).toEqual([]);
    }
  });

  it("changes a file's path only through the same backup and checks as any other write", () => {
    // Made in write.ts, past `stillPlanned()` in `replaceOne()`, and nowhere else.
    expect(calling(/\brelocateOne\s*\(/)).toEqual(["packages/node/src/write.ts"]);
    expect(code(path.join(SRC, "write.ts")).match(/\brelocateOne\s*\(/g)).toHaveLength(2);
    // The new path worked out once: for the writer in apply.ts, the planner's refusals in renames.ts, and the playlist
    // entries following it in playlist-planning.ts, so an entry is made to name the very path the file is written at.
    expect(calling(/\bpathAfter\s*\(/)).toEqual([
      "packages/node/src/apply.ts",
      "packages/node/src/path-change.ts",
      "packages/node/src/playlist-planning.ts",
      "packages/node/src/renames.ts",
    ]);
    // Nothing else removes, renames or links a file: new-file.ts only a file the write itself made (`removeMade()`), review.ts and
    // rules.ts only their own, a review folder's and a team's rules.json, file-lock.ts only its locks, outside every workspace.
    expect(calling(/\b(?:fs|fsp)\.(?:unlink|rename|link)\s*\(/)).toEqual([
      "packages/node/src/file-lock.ts",
      "packages/node/src/new-file.ts",
      "packages/node/src/review.ts",
      "packages/node/src/rules.ts",
      "packages/node/src/write.ts",
    ]);
  });
});
