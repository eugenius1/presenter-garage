import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { syntheticGroupsFile, syntheticMacrosFile } from "@presenter-garage/core/lib/__tests__/synthetic";
import { applyPlan, changesOf, linesOf, newPlan } from "../edits";
import { compareSongs } from "../commands/compare";
import { itemsOf, lineRuns, macroSteps } from "../commands/items";
import { writeCompare } from "../commands/output";
import { DEFAULT_RULES } from "@presenter-garage/core/lib/rules";
import { planSync, readSyncInput, requestsFor, syncText, type DecisionsFile } from "../commands/sync";
import { readSource } from "../commands/source";
import { workspacePresentation } from "@presenter-garage/core/lib/__tests__/database-fixtures";
import { proFile, sqlite, writeLibrary, type SongSpec } from "./songs";
import { createWritableWorkspace, putPresentation } from "./database-writable";

/**
 * From a person's decisions on a comparison to a plan for the base workspace:
 * every item taken from the other side planned as a change to the base's
 * file, and what cannot be planned listed with why. Then the plan applied,
 * as apply_edits applies a review, to show the base ends up reading
 * as the other side wherever it was asked to.
 */

const UUID = "5a1e0000-0000-4000-8000-000000000001";

/** office: the workspace brought in. */
const OFFICE: SongSpec = {
  name: "Gloire",
  uuid: UUID,
  groups: [
    { name: "Couplet 1", slides: [["Que ton nom", "soit glorifié"], ["Pour toujours"]] },
    { name: "Refrain", slides: [{ lines: ["Gloire à toi"], macros: ["Louange"] }] },
    { name: "Pont", slides: [["Seulement ici"]] },
  ],
};

/** stage: the base, which the plan writes into. */
const STAGE: SongSpec = {
  name: "Gloire",
  uuid: UUID,
  groups: [
    { name: "Couplet 1", slides: [["Que ton nom", "soit béni", "à jamais"], ["Pour toujours"]] },
    { name: "Chorus", slides: [{ lines: ["Gloire à toi"], macros: ["Bienvenue"] }] },
    { name: "Pont", slides: [["Seulement ici"], ["De trop"]] },
    { name: "Fin", slides: [["Amen"]] },
  ],
};

let tmp: string;
let office: string;
let stage: string;

/** A ProPresenter folder: the song under Libraries, and the configured groups and macros beside it. */
function library(dir: string, spec: SongSpec) {
  writeLibrary(path.join(dir, "Libraries"), { "Chants/Gloire.pro": spec });
  fs.mkdirSync(path.join(dir, "Configuration"), { recursive: true });
  fs.writeFileSync(path.join(dir, "Configuration", "Groups"), syntheticGroupsFile());
  fs.writeFileSync(path.join(dir, "Configuration", "Macros"), syntheticMacrosFile());
}

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pg-sync-")));
  office = path.join(tmp, "office");
  stage = path.join(tmp, "stage");
  library(office, OFFICE);
  library(stage, STAGE);
});

afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const read = () => Promise.all([readSource({ label: "office", path: office }), readSource({ label: "stage", path: stage })]);

/** compare.json for the two, and a decisions.json taking `choose(itemId)` for each item. */
async function decide(choose: (item: string) => "a" | "b" | "skip" | undefined, version: 1 | 2 = 2) {
  const [a, b] = await read();
  const written = await writeCompare(path.join(tmp, "out"), a, b, { prefer: "stage", rules: { set: DEFAULT_RULES } as never });
  const compare = JSON.parse(fs.readFileSync(written.files.json, "utf8"));
  const decisions: DecisionsFile = {
    format: "presenter-garage/decisions",
    version,
    compare: { a: { label: "office", root: compare.a.root }, b: { label: "stage", root: compare.b.root } },
    decisions: compare.pairs.map((pair: any) => {
      const items = Object.fromEntries(
        (pair.differences ?? []).flatMap((d: any) => d.items.map((item: any) => [item.id, choose(item.id)]).filter(([, c]: any) => c))
      );
      // Version 1 kept a pick per song and nothing more.
      return version === 1 ? { id: pair.id, name: "Gloire", pick: "a" } : { id: pair.id, name: "Gloire", pick: "a", fingerprint: pair.fingerprint, items };
    }),
  };
  const file = path.join(tmp, "decisions.json");
  fs.writeFileSync(file, JSON.stringify(decisions));
  return readSyncInput(written.files.json, file);
}

describe("items", () => {
  it("are each run of lines, a group's name, a slide or a group only one side has, and a slide's macros", async () => {
    const [a, b] = await read();
    const [pair] = compareSongs(a.songs, b.songs, { labels: { a: "office", b: "stage" }, prefer: "stage" });
    expect(pair.differences!.flatMap((d) => d.items.map((i) => [i.id, i.kind, i.label, i.cannot ?? null]))).toEqual([
      ["0.0", "lines", "slide 1, lines 2–3", null],
      ["1.0", "name", "group name", null],
      ["1.1", "macros", "slide 1, macros", null],
      ["2.0", "slide", "slide 2, only in stage", null],
      ["3.0", "group", "the whole group", null],
    ]);
  });

  it("say what only the other side has cannot be written", () => {
    const [item] = itemsOf(4, { name: "Pont", slides: [{ lines: ["x"], macros: [] }] }, undefined, "b", { a: "office", b: "stage" });
    expect(item.cannot).toMatch(/only office has this group/);
  });

  it("run between the lines both slides share", () => {
    expect(lineRuns(["a", "b", "c"], ["a", "x", "y", "c"])).toEqual([{ a: [1, 2], b: [1, 3] }]);
    expect(lineRuns(["a", "b"], ["a", "b", "c"])).toEqual([{ a: [2, 2], b: [2, 3] }]);
  });

  it("make macros by swapping and adding, never by taking one off or switching it", () => {
    expect(macroSteps(["A", "B"], ["C", "D"])).toEqual({ swaps: [["A", "C"], ["B", "D"]], adds: [] });
    expect(macroSteps(["A"], ["A", "B"])).toEqual({ swaps: [], adds: ["B"] });
    // An added macro beside any other change to the slide's macros: the structure planner refuses it as a conflict.
    expect(macroSteps(["A"], ["B", "C"])).toMatch(/beside another change/);
    expect(macroSteps([], ["B", "C"])).toMatch(/beside another change/);
    expect(macroSteps(["A", "B"], ["A"])).toMatch(/come off/);
    expect(macroSteps(["A (off)"], ["A"])).toMatch(/switched off/);
    expect(macroSteps(["B"], ["A", "B"])).toMatch(/before one already/);
  });
});

describe("what an item asks of the base", () => {
  const labels = { a: "office", b: "stage" };
  const group = (name: string, slides: { lines: string[]; macros?: string[] }[]) => ({ name, slides: slides.map((s) => ({ macros: [], ...s })) });
  const place = (slides: number[][], groupIndexes = [0]) => ({
    groupIndexes,
    slides: slides.map((lines, i) => ({ slideIndex: i, lines: lines.map((lineIndex) => ({ boxIndex: i, lineIndex })) })),
  });

  it("says why a name, a slide's text or its macros cannot be taken, from the words alone", () => {
    const byName = (a: string, b: string) => itemsOf(0, group(a, [{ lines: ["x"] }]), group(b, [{ lines: ["x"] }]), "b", labels)[0].cannot;
    expect(byName("Refrain", "")).toMatch(/no group in stage/);
    expect(byName("", "Refrain")).toMatch(/cannot be renamed to no name/);
    const [lines] = itemsOf(0, group("V", [{ lines: ["x", "y"] }]), group("V", [{ lines: [] }]), "b", labels);
    expect(lines.cannot).toMatch(/no text in stage/);
    const [macros] = itemsOf(0, group("V", [{ lines: ["x"], macros: [] }]), group("V", [{ lines: ["x"], macros: ["Louange"] }]), "b", labels);
    expect(macros.cannot).toMatch(/come off the slide/);
    const [blank] = itemsOf(0, group("V", [{ lines: [] }, { lines: ["x"] }]), group("V", [{ lines: ["x"] }]), "b", labels);
    expect(blank.cannot).toMatch(/no text in office/);
  });

  it("asks for a slide only the other side has as a new slide, made from the nearest slide with the same macros, where the groups align", () => {
    const a = group("V", [{ lines: ["one"] }, { lines: ["two", "lines"], macros: ["Louange"] }, { lines: ["three"] }]);
    const b = group("V", [{ lines: ["one"] }, { lines: ["three"] }]);
    const item = { id: "0.0", label: "", kind: "slide", side: "a", slide: 1 } as never;
    // A group stored as two groups of one name: a slide at its end goes after the second's slides.
    const at = place([[0], [0]], [3, 4]);
    expect(requestsFor(item, { a, b }, undefined, "b", "S.pro")).toMatch(/in no group in the base workspace/);
    expect(requestsFor(item, { a, b: group("V", []) }, place([]), "b", "S.pro")).toMatch(/no slide in the base workspace/);
    const blank = { id: "0.0", label: "", kind: "slide", side: "a", slide: 0 } as never;
    expect(requestsFor(blank, { a: group("V", [{ lines: [] }]), b }, at, "b", "S.pro")).toMatch(/no text/);
    // No slide of the base's group triggers Louange, which a new slide takes from the slide it is made from.
    expect(requestsFor(item, { a, b }, at, "b", "S.pro")).toMatch(/same macros/);
    const plain = group("V", [{ lines: ["one"] }, { lines: ["two", "lines"] }, { lines: ["three"] }]);
    expect(requestsFor(item, { a: plain, b }, at, "b", "S.pro")).toEqual({
      edits: [],
      changes: [{ path: "S.pro", kind: "addSlide", like: 0, lines: ["two", "lines"], beforeSlide: 1 }],
    });
    // At the end of the group, after its last slide, when nothing of the base's follows it.
    const last = { id: "0.0", label: "", kind: "slide", side: "a", slide: 2 } as never;
    expect(requestsFor(last, { a: plain, b: group("V", [{ lines: ["one"] }, { lines: ["two", "lines"] }]) }, at, "b", "S.pro")).toEqual({
      edits: [],
      changes: [{ path: "S.pro", kind: "addSlide", like: 1, lines: ["three"], toGroup: 4 }],
    });
  });

  it("places a new slide by the alignment that found it alone, with the base on either side", () => {
    // Aligned base first, B would pair with the base's B and the new one go after it, a second B at the end.
    const other = group("V", [{ lines: ["B"] }, { lines: ["A"] }, { lines: ["A"] }]);
    const base = group("V", [{ lines: ["A"] }, { lines: ["B"] }]);
    const [alone] = itemsOf(0, other, base, "b", labels);
    expect(alone).toMatchObject({ kind: "slide", side: "a", slide: 0 });
    expect(requestsFor(alone, { a: other, b: base }, place([[0], [0]]), "b", "S.pro")).toEqual({
      edits: [],
      changes: [{ path: "S.pro", kind: "addSlide", like: 0, lines: ["B"], beforeSlide: 0 }],
    });
  });

  it("refuses what only the other side has, and what has no place in the base", () => {
    const a = group("V", [{ lines: ["x"] }]);
    const b = group("V", [{ lines: ["y"] }]);
    const item = (kind: string, more = {}) => ({ id: "0.0", label: "", kind, ...more }) as never;
    expect(requestsFor(item("group", { side: "a" }), { a }, undefined, "b", "S.pro")).toMatch(/only the other workspace has this group/);
    expect(requestsFor(item("slide", { side: "a", slide: 0 }), { a }, place([]), "b", "S.pro")).toMatch(/no slide in the base workspace to make a new one from/);
    expect(requestsFor(item("name"), { a, b }, place([[0]], []), "b", "S.pro")).toMatch(/no group to rename/);
    expect(requestsFor(item("macros", { slides: { a: 0, b: 0 } }), { b }, place([[0]]), "b", "S.pro")).toMatch(/not in both/);
    expect(requestsFor(item("lines", { slides: { a: 0, b: 0 }, lines: { a: [0, 1], b: [0, 0] } }), { a }, place([[0]]), "b", "S.pro")).toMatch(/not in both/);
    const empty = group("V", [{ lines: [] }]);
    expect(
      requestsFor(item("lines", { slides: { a: 0, b: 0 }, lines: { a: [0, 1], b: [0, 0] } }), { a, b: empty }, place([[]]), "b", "S.pro")
    ).toMatch(/no line to put the words beside/);
    expect(
      requestsFor(item("macros", { slides: { a: 0, b: 0 } }), { a: group("V", [{ lines: ["x"], macros: ["A (off)"] }]), b }, place([[0]]), "b", "S.pro")
    ).toMatch(/switched off/);
  });

  it("drops a group only the base has, slide by slide, then the group", () => {
    const b = group("Fin", [{ lines: ["x"] }, { lines: ["y"] }]);
    expect(requestsFor({ id: "0.0", label: "", kind: "group", side: "b" }, { b }, place([[0], [0]], [3]), "b", "S.pro")).toEqual({
      edits: [],
      changes: [
        { path: "S.pro", kind: "removeSlide", slideIndex: 0 },
        { path: "S.pro", kind: "removeSlide", slideIndex: 1 },
        { path: "S.pro", kind: "dropGroup", groupIndex: 3 },
      ],
    });
  });
});

describe("a plan from decisions", () => {
  it("plans every item taken from the other side into the base, and applied, the base reads as the other side", async () => {
    const input = await decide(() => "a");
    const [a, b] = await read();
    const result = await planSync(input, a, b);
    expect(result.notPlanned).toEqual([]);
    expect(result.planned.map((p) => p.item)).toEqual(["0.0", "1.0", "1.1", "2.0", "3.0"]);
    const [file] = result.files;
    expect(file.path).toBe(path.join(stage, "Libraries", "Chants", "Gloire.pro"));
    expect(linesOf(file).map(({ fix }) => [fix.before, fix.after])).toEqual([
      ["soit béni", null],
      ["à jamais", "soit glorifié"],
    ]);
    expect(changesOf(file).map(({ change }) => change.kind).sort()).toEqual(["dropGroup", "removeSlide", "removeSlide", "renameGroup", "swapMacro"]);
    expect([...linesOf(file), ...changesOf(file)].map(({ n }) => n).sort((x, y) => x - y)).toEqual([1, 2, 3, 4, 5, 6, 7]);

    const plan = newPlan(result.files);
    const run = await applyPlan([b.root], plan, new Set([1, 2, 3, 4, 5, 6, 7]), path.join(tmp, "Backups"));
    expect(run.files.map((f) => f.written)).toEqual([true]);
    const [after] = (await readSource({ label: "stage", path: stage })).songs;
    expect(after.groups).toEqual(a.songs[0].groups);
  });

  it("leaves what keeps the base or is skipped, and counts what is undecided", async () => {
    const input = await decide((id) => (id === "1.0" ? "a" : id === "0.0" ? "b" : id === "2.0" ? "skip" : undefined));
    const [a, b] = await read();
    const result = await planSync(input, a, b);
    expect(result.planned.map((p) => p.item)).toEqual(["1.0"]);
    expect([result.kept, result.undecided]).toEqual([2, 2]);
    expect(syncText(result)).toMatch(/^Planned 1 choices as 1 changes in 1 presentations; 0 could not be planned, 2 keep/);
  });

  it("lists what the file refuses, with why, and plans the rest", async () => {
    // No configured macros: the swap cannot be planned, and nothing else waits on it.
    fs.rmSync(path.join(stage, "Configuration", "Macros"));
    const input = await decide(() => "a");
    const [a, b] = await read();
    const result = await planSync(input, a, b);
    expect(result.notPlanned.map((p) => [p.item, p.label])).toEqual([["1.1", "slide 1, macros"]]);
    expect(result.notPlanned[0].reason).not.toMatch(/Gloire\.pro|Nothing was planned/);
    expect(result.planned.map((p) => p.item)).toEqual(["0.0", "1.0", "2.0", "3.0"]);
  });

  it("refuses a song that changed since the comparison", async () => {
    const input = await decide(() => "a");
    writeLibrary(path.join(stage, "Libraries"), { "Chants/Gloire.pro": { ...STAGE, groups: STAGE.groups.slice(0, 2) } });
    const [a, b] = await read();
    const result = await planSync(input, a, b);
    expect(result.files).toEqual([]);
    expect(result.notPlanned.map((p) => p.reason)).toEqual(["it has changed since the comparison: compare the workspaces again"]);
  });

  it("refuses a decision whose comparison names other files than the ones it was decided on", async () => {
    const input = await decide(() => "a");
    // A copy of the base's song, word for word: only the file names tell them apart.
    writeLibrary(path.join(stage, "Libraries"), { "Chants/Copie.pro": STAGE });
    input.compare.pairs[0].b = { file: "Chants/Copie.pro" };
    const [a, b] = await read();
    const result = await planSync(input, a, b);
    expect(result.files).toEqual([]);
    expect(result.notPlanned.map((p) => p.reason)).toEqual(["the comparison names other files for it than the ones it was decided on"]);
  });

  it("counts a song nobody decided on as undecided when one of its files is gone", async () => {
    const input = await decide(() => undefined);
    input.decisions.decisions = [];
    fs.rmSync(path.join(office, "Libraries", "Chants", "Gloire.pro"));
    const [a, b] = await read();
    const result = await planSync(input, a, b);
    expect([result.files, result.notPlanned, result.undecided]).toEqual([[], [], 1]);
  });

  it("takes a version 1 file's pick for every item of the song", async () => {
    const input = await decide(() => undefined, 1);
    const [a, b] = await read();
    expect((await planSync(input, a, b)).planned).toHaveLength(5);
  });

  it("ranks neither side by a rule one side could not run, and says so", async () => {
    const ranking = async (notRun?: string[]) => {
      const [a, b] = await read();
      // A style rule broken in office's first verse: stage, lacking the theme, ran nothing.
      const [song] = a.songs;
      song.findings.push({ rule: "navy", check: "slide-style", tier: 2, slideIndex: 0, group: 0, groups: [0], detail: {} as never });
      song.breaks = [0, 1, 0];
      const written = await writeCompare(path.join(tmp, "out"), a, { ...b, ...(notRun && { notRun }) }, { prefer: "office", rules: { set: DEFAULT_RULES } as never });
      const compare = JSON.parse(fs.readFileSync(written.files.json, "utf8"));
      const verse = compare.pairs[0].differences.find((d: any) => d.group === "Couplet 1");
      return { decidedBy: verse.decidedBy.by, notes: written.notes };
    };
    expect((await ranking()).decidedBy).toBe("rules");
    const left = await ranking(["navy"]);
    expect(left.decidedBy).not.toBe("rules");
    expect(left.notes).toContain("navy: one workspace could not run it, so neither is ranked by it.");
  });

  it("refuses decisions made the other way round", async () => {
    const [a, b] = await read();
    const written = await writeCompare(path.join(tmp, "out"), a, b, { prefer: "stage", rules: { set: DEFAULT_RULES } as never });
    const file = path.join(tmp, "swapped.json");
    fs.writeFileSync(
      file,
      JSON.stringify({ format: "presenter-garage/decisions", version: 2, compare: { a: { label: "stage", root: stage }, b: { label: "office", root: office } }, decisions: [] })
    );
    await expect(readSyncInput(written.files.json, file)).rejects.toThrow(/the other way round/);
  });
});

describe("a plan from decisions, the cases around it", () => {
  /** Write decisions.json as given, beside a fresh compare.json, and read both back. */
  async function input(decisions: (compare: any) => unknown[], version: 1 | 2 = 2) {
    const [a, b] = await read();
    const written = await writeCompare(path.join(tmp, "out"), a, b, { prefer: "stage", rules: { set: DEFAULT_RULES } as never });
    const compare = JSON.parse(fs.readFileSync(written.files.json, "utf8"));
    const file = path.join(tmp, "decisions.json");
    const sides = { a: { label: "office", root: compare.a.root }, b: { label: "stage", root: compare.b.root } };
    fs.writeFileSync(file, JSON.stringify({ format: "presenter-garage/decisions", version, compare: sides, decisions: decisions(compare) }));
    return { files: { compare: written.files.json, decisions: file }, compare, read: () => readSyncInput(written.files.json, file) };
  }

  it("refuses a decisions file whose picks are not ones it reads", async () => {
    const bad = await input((c) => [{ id: c.pairs[0].id, pick: "a", items: { "0.0": "maybe" } }]);
    await expect(bad.read()).rejects.toThrow(/decision 1 is not one this version reads/);
    const v1 = await input((c) => [{ id: c.pairs[0].id, pick: "mixed" }], 1);
    await expect(v1.read()).rejects.toThrow(/decision 1/);
    const old = await input(() => []);
    const { base: _base, ...compare } = old.compare;
    fs.writeFileSync(old.files.compare, JSON.stringify(compare));
    await expect(old.read()).rejects.toThrow(/does not say which workspace is the base/);
    fs.writeFileSync(old.files.compare, JSON.stringify({ format: "presenter-garage/compare" }));
    await expect(old.read()).rejects.toThrow(/is not a compare.json/);
    fs.writeFileSync(old.files.decisions, "{}");
    await expect(readSyncInput(path.join(tmp, "nothing.json"), old.files.decisions)).rejects.toThrow(/Could not read a compare.json/);
  });

  it("counts a song nobody decided on as undecided, every item of it", async () => {
    const [a, b] = await read();
    const result = await planSync(await (await input(() => [])).read(), a, b);
    expect([result.planned, result.undecided]).toEqual([[], 5]);
  });

  it("lists what no plan can make: a song only the other side has, one it does not know, one decided on another comparison", async () => {
    writeLibrary(path.join(office, "Libraries"), { "Chants/Nouveau.pro": { name: "Nouveau", groups: [{ name: "V", slides: [["Neuf"]] }] } });
    const run = await input((c) => [
      { id: c.pairs.find((p: any) => p.bucket === "onlyA").id, name: "Nouveau", pick: "a", fingerprint: c.pairs.find((p: any) => p.bucket === "onlyA").fingerprint },
      { id: "a:Chants/Gone.pro", name: "Gone", pick: "a" },
      { id: c.pairs.find((p: any) => p.bucket !== "onlyA").id, name: "Gloire", pick: "a", fingerprint: "0000000000000000", items: {} },
    ]);
    const [a, b] = await read();
    const result = await planSync(await run.read(), a, b);
    expect(result.notPlanned.map((p) => [p.song, p.reason])).toEqual([
      ["Nouveau", "only office has this song: a new presentation cannot be made; copy the file in"],
      ["Gone", "this comparison has no such song"],
      ["Gloire", "it was decided on another comparison, whose versions of the song differ from this one's"],
    ]);
  });

  it("refuses a song whose file changed after the workspaces were read", async () => {
    const decided = await decide(() => "a");
    const [a, b] = await read();
    writeLibrary(path.join(stage, "Libraries"), {
      "Chants/Gloire.pro": { ...STAGE, groups: [{ name: "Couplet 1", slides: [["Que ton nom", "soit loué", "à jamais"], ["Pour toujours"]] }, ...STAGE.groups.slice(1)] },
    });
    const result = await planSync(decided, a, b);
    expect(result.files).toEqual([]);
    expect(new Set(result.notPlanned.map((p) => p.reason))).toEqual(new Set(["it has changed since it was read: compare the workspaces again"]));
  });

  it("adds lines and macros the other side has, after the ones the base has", async () => {
    const other: SongSpec = {
      name: "Gloire",
      uuid: UUID,
      groups: [{ name: "Couplet 1", slides: [{ lines: ["Que ton nom", "soit glorifié", "à jamais"], macros: ["Bienvenue", "Louange"] }, ["Seul"]] }],
    };
    const mine: SongSpec = { name: "Gloire", uuid: UUID, groups: [{ name: "Couplet 1", slides: [{ lines: ["Que ton nom"], macros: ["Bienvenue"] }, ["Seul"]] }] };
    writeLibrary(path.join(office, "Libraries"), { "Chants/Gloire.pro": other });
    writeLibrary(path.join(stage, "Libraries"), { "Chants/Gloire.pro": mine });
    const result = await planSync(await decide(() => "a"), ...(await read()));
    expect(result.notPlanned).toEqual([]);
    expect(linesOf(result.files[0]).map(({ fix }) => [fix.insert, fix.after])).toEqual([
      ["after", "soit glorifié"],
      ["after", "à jamais"],
    ]);
    const plan = newPlan(result.files);
    await applyPlan([stage], plan, new Set([1, 2, 3]), path.join(tmp, "Backups"));
    const [, b] = await read();
    expect(b.songs[0].groups).toEqual((await read())[0].songs[0].groups);
  });
});

describe("songs matched by their words", () => {
  const words = [["Adonaï tu es saint", "tu es digne de louange"], ["Nous t'adorons Seigneur", "pour toujours"]];
  const adonai = (uuid: string, name: string, last = "pour toujours"): SongSpec => ({
    name,
    uuid,
    groups: [{ name: "Refrain", slides: [words[0], [words[1][0], last]] }],
  });

  it("are paired and flagged for a person, with copies on one side named, and plan like any pair", async () => {
    fs.rmSync(path.join(office, "Libraries"), { recursive: true });
    fs.rmSync(path.join(stage, "Libraries"), { recursive: true });
    writeLibrary(path.join(office, "Libraries"), {
      "Chants/Adonai.pro": adonai("5a1e0000-0000-4000-8000-0000000000a1", "Adonai", "à jamais"),
      "Chants/Adonai 2.pro": adonai("5a1e0000-0000-4000-8000-0000000000a2", "Adonai 2", "à jamais"),
    });
    writeLibrary(path.join(stage, "Libraries"), { "Chants/Tu es saint.pro": adonai("5a1e0000-0000-4000-8000-0000000000b1", "Tu es saint") });
    const decided = await decide(() => "a");
    const compare = JSON.parse(fs.readFileSync(path.join(tmp, "out", fs.readdirSync(path.join(tmp, "out")).at(-1)!, "compare.json"), "utf8"));
    const matched = compare.pairs.find((p: any) => p.matchedBy === "words");
    expect(matched).toMatchObject({ bucket: "renamed", a: { file: "Chants/Adonai 2.pro" }, b: { file: "Chants/Tu es saint.pro" } });
    expect(matched.similarity).toBeGreaterThan(0.5);
    expect(matched.copies).toEqual({ a: [{ name: "Adonai", file: "Chants/Adonai.pro", similarity: 1 }] });
    expect(compare.summary).toMatchObject({ byWords: 1, duplicates: { a: { sets: 1, songs: 2 }, b: { sets: 0, songs: 0 } } });

    const result = await planSync(decided, ...(await read()));
    expect(result.files.map((f) => linesOf(f).map(({ fix }) => [fix.before, fix.after]))).toEqual([[["pour toujours", "à jamais"]]]);
  });
});

describe.skipIf(!sqlite)("a plan into a ProPresenter 22 workspace", () => {
  it("plans the same items into the workspace's document, listing what a workspace cannot have with why", async () => {
    stage = createWritableWorkspace(path.join(tmp, "pp22"));
    putPresentation(stage, "Gloire", workspacePresentation(proFile(STAGE)));
    const input = await decide(() => "a");
    const [a, b] = await read();
    expect(b.kind).toBe("database");
    const result = await planSync(input, a, b);
    expect(result.files.map((f) => f.database !== undefined)).toEqual([true]);
    expect(linesOf(result.files[0]).map(({ fix }) => [fix.before, fix.after])).toEqual([
      ["soit béni", null],
      ["à jamais", "soit glorifié"],
    ]);
    // No configured lists in this workspace: the rename and the swap are refused, with why, and the rest planned.
    expect(result.planned.map((p) => p.item)).toEqual(["0.0", "2.0", "3.0"]);
    expect(result.notPlanned.map((p) => [p.item, p.reason])).toEqual([
      ["1.0", expect.stringMatching(/group/)],
      ["1.1", expect.stringMatching(/macro/)],
    ]);
  });
});
