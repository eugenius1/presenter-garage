import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { syntheticGroupsFile, syntheticMacrosFile } from "@presenter-garage/core/lib/__tests__/synthetic";
import { writeLibrary, type SongSpec } from "@presenter-garage/node/__tests__/songs";
import { run, type Io } from "../cli";

/**
 * `plan-sync`: from a comparison and a person's decisions to a review
 * folder, writing nothing to either workspace. The app's own folders, where
 * plans' hashes and backups are kept, are put in a temporary home so the
 * suite never writes to the real ones.
 */

const UUID = "5a1e0000-0000-4000-8000-000000000003";
let tmp: string;
let office: string;
let stage: string;
const saved = { HOME: process.env.HOME, XDG_DATA_HOME: process.env.XDG_DATA_HOME, APPDATA: process.env.APPDATA };

function capture(): Io & { stdout: string; stderr: string } {
  const io = { stdout: "", stderr: "", out: (t: string) => void (io.stdout += `${t}\n`), err: (t: string) => void (io.stderr += `${t}\n`) };
  return io;
}

function library(dir: string, spec: SongSpec) {
  writeLibrary(path.join(dir, "Libraries"), { "Chants/Gloire.pro": spec });
  fs.mkdirSync(path.join(dir, "Configuration"), { recursive: true });
  fs.writeFileSync(path.join(dir, "Configuration", "Groups"), syntheticGroupsFile());
  fs.writeFileSync(path.join(dir, "Configuration", "Macros"), syntheticMacrosFile());
}

beforeAll(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pg-plan-sync-")));
  for (const key of ["HOME", "XDG_DATA_HOME", "APPDATA"] as const) process.env[key] = path.join(tmp, "home");
  office = path.join(tmp, "office");
  stage = path.join(tmp, "stage");
  library(office, { name: "Gloire", uuid: UUID, groups: [{ name: "Refrain", slides: [["Gloire à toi", "pour toujours"]] }] });
  library(stage, { name: "Gloire", uuid: UUID, groups: [{ name: "Refrain", slides: [["Gloire à toi", "à jamais"]] }] });
});

afterAll(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

/** compare, then a decisions.json taking `pick` for every item. */
async function decided(pick: "a" | "b") {
  expect(await run(["compare", `office=${office}`, `stage=${stage}`, "--out", path.join(tmp, "compare"), "--prefer", "stage", "--json"], capture())).toBe(0);
  const folder = path.join(tmp, "compare", fs.readdirSync(path.join(tmp, "compare")).sort().at(-1)!);
  const compare = JSON.parse(fs.readFileSync(path.join(folder, "compare.json"), "utf8"));
  const decisions = path.join(tmp, `decisions-${pick}.json`);
  fs.writeFileSync(
    decisions,
    JSON.stringify({
      format: "presenter-garage/decisions",
      version: 2,
      compare: { a: { label: "office", root: compare.a.root }, b: { label: "stage", root: compare.b.root } },
      decisions: compare.pairs.map((p: any) => ({
        id: p.id,
        pick,
        fingerprint: p.fingerprint,
        items: Object.fromEntries(p.differences.flatMap((d: any) => d.items.map((i: any) => [i.id, pick]))),
      })),
    })
  );
  return { folder, decisions };
}

describe("plan-sync", () => {
  it("plans what the decisions take into a review folder, says what to do next, and writes to no workspace", async () => {
    const before = fs.readFileSync(path.join(stage, "Libraries", "Chants", "Gloire.pro"));
    const { folder, decisions } = await decided("a");
    const io = capture();
    expect(await run(["plan-sync", folder, decisions, "--review", path.join(tmp, "plans")], io)).toBe(0);
    expect(io.stdout).toContain("Planned 1 choices as 1 changes in 1 presentations");
    expect(io.stdout).toContain("ask it to open_review this folder");
    expect(io.stdout).not.toMatch(/jamais|toujours/);
    const review = io.stdout.match(/^Review: (.*)$/m)![1];
    expect(fs.readdirSync(review).sort()).toEqual(["choices.json", "plan.json", "runs.json", "sync.json", "sync.txt"]);
    expect(fs.readFileSync(path.join(stage, "Libraries", "Chants", "Gloire.pro"))).toEqual(before);
    // The plan's hash is kept in the app's own folder, here the temporary home: `Reviews`, or `reviews` on Linux.
    expect(fs.readdirSync(path.join(tmp, "home"), { recursive: true }).join("\n")).toMatch(/reviews/i);
  });

  it("writes only the report when nothing is taken, and answers in JSON", async () => {
    const { folder, decisions } = await decided("b");
    const io = capture();
    expect(await run(["plan-sync", path.join(folder, "compare.json"), decisions, "--review", path.join(tmp, "plans-b"), "--json"], io)).toBe(0);
    // As the MCP server's plan_sync answers it.
    const written = JSON.parse(io.stdout);
    expect(written.sync).toMatchObject({ planned: 0, kept: 1 });
    expect(fs.readdirSync(written.out).sort()).toEqual(["sync.json", "sync.txt"]);
  });

  it("keeps the backup folder out of the other workspace as well as the base", async () => {
    const { folder, decisions } = await decided("a");
    const inside = path.join(office, "Backups");
    const io = capture();
    expect(await run(["plan-sync", folder, decisions, "--review", path.join(tmp, "plans-c"), "--backup-dir", inside], io)).toBe(1);
    expect(io.stderr).toContain(`The backup folder ${inside} is inside a workspace`);
    // Refused before it was made.
    expect(fs.existsSync(inside)).toBe(false);
    expect(fs.existsSync(path.join(tmp, "plans-c"))).toBe(false);
  });

  it("needs both files and --review", async () => {
    expect(await run(["plan-sync", "compare.json"], capture())).toBe(2);
    expect(await run(["plan-sync", "compare.json", "decisions.json"], capture())).toBe(2);
    const missing = capture();
    expect(await run(["plan-sync", path.join(tmp, "none.json"), path.join(tmp, "none.json"), "--review", tmp], missing)).toBe(1);
    expect(missing.stderr).toContain("Could not read a compare.json");
  });
});
