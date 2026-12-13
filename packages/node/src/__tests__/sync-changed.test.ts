import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { syntheticGroupsFile, syntheticMacrosFile } from "@presenter-garage/core/lib/__tests__/synthetic";
import { DEFAULT_RULES } from "@presenter-garage/core/lib/rules";
import { writeCompare } from "../commands/output";
import { readSource } from "../commands/source";
import { planSync, readSyncInput } from "../commands/sync";
import { writeLibrary, type SongSpec } from "./songs";

/**
 * A base file changed after the planner found where each line is, and
 * before it planned the changes there: the places name other lines now, so
 * nothing of the song is planned. `planFiles` is wrapped to make the change
 * in exactly that moment.
 */

const between = vi.hoisted(() => ({ change: undefined as (() => void) | undefined }));

vi.mock("../planning", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../planning")>();
  return {
    ...actual,
    planFiles: (...args: Parameters<typeof actual.planFiles>) => {
      between.change?.();
      between.change = undefined;
      return actual.planFiles(...args);
    },
  };
});

const UUID = "5a1e0000-0000-4000-8000-000000000004";
const OFFICE: SongSpec = { name: "Gloire", uuid: UUID, groups: [{ name: "Couplet", slides: [["Que ton nom", "soit glorifié"]] }] };
const STAGE: SongSpec = { name: "Gloire", uuid: UUID, groups: [{ name: "Couplet", slides: [["Que ton nom", "soit béni"]] }] };

let tmp: string;
let office: string;
let stage: string;

function library(dir: string, spec: SongSpec) {
  writeLibrary(path.join(dir, "Libraries"), { "Chants/Gloire.pro": spec });
  fs.mkdirSync(path.join(dir, "Configuration"), { recursive: true });
  fs.writeFileSync(path.join(dir, "Configuration", "Groups"), syntheticGroupsFile());
  fs.writeFileSync(path.join(dir, "Configuration", "Macros"), syntheticMacrosFile());
}

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pg-sync-changed-")));
  office = path.join(tmp, "office");
  stage = path.join(tmp, "stage");
  library(office, OFFICE);
  library(stage, STAGE);
});

afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("a plan from decisions, the base changed while planning", () => {
  it("refuses every item of the song rather than plan them on lines that moved", async () => {
    const [a, b] = await Promise.all([readSource({ label: "office", path: office }), readSource({ label: "stage", path: stage })]);
    const written = await writeCompare(path.join(tmp, "out"), a, b, { prefer: "stage", rules: { set: DEFAULT_RULES } as never });
    const compare = JSON.parse(fs.readFileSync(written.files.json, "utf8"));
    const decisions = path.join(tmp, "decisions.json");
    fs.writeFileSync(
      decisions,
      JSON.stringify({
        format: "presenter-garage/decisions",
        version: 2,
        compare: { a: { label: "office", root: compare.a.root }, b: { label: "stage", root: compare.b.root } },
        decisions: compare.pairs.map((pair: any) => ({
          id: pair.id,
          pick: "a",
          fingerprint: pair.fingerprint,
          items: Object.fromEntries(pair.differences.flatMap((d: any) => d.items.map((item: any) => [item.id, "a"]))),
        })),
      })
    );
    const input = await readSyncInput(written.files.json, decisions);

    // A line put first: the line the decision replaces is now the second, and the first is one it must not touch.
    between.change = () => library(stage, { ...STAGE, groups: [{ name: "Couplet", slides: [["Ajouté", "Que ton nom", "soit béni"]] }] });
    const result = await planSync(input, a, b);
    expect(between.change).toBeUndefined();
    expect(result.files).toEqual([]);
    expect(result.planned).toEqual([]);
    expect(result.notPlanned.map((p) => [p.item, p.reason])).toEqual([["0.0", "it has changed since it was read: compare the workspaces again"]]);
  });
});
