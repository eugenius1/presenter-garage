import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { run, type Io } from "../cli";
import { syntheticMacrosFile } from "@presenter-garage/core/lib/__tests__/synthetic";
import { writeLibrary } from "@presenter-garage/node/__tests__/songs";

/**
 * `check` and `rules` end to end, over a folder of `.pro` files and a team's
 * rules beside it. Every run names its rules folder: without `--rules-dir`
 * the command would look in Documents/PresenterGarage, which on a
 * developer's computer may hold a real team's.
 */

let tmp: string;
let library: string;
let team: string;

function capture(): Io & { stdout: string; stderr: string } {
  const io = {
    stdout: "",
    stderr: "",
    out: (text: string) => void (io.stdout += `${text}\n`),
    err: (text: string) => void (io.stderr += `${text}\n`),
  };
  return io;
}

const RULES = {
  version: 1,
  rules: [
    { id: "repeats", check: "line-marker", tier: 2, markers: ["x{n}"], means: "repeat" },
    { id: "ends-on-pause", check: "last-group", tier: 2, group: "Pause", libraries: ["Songs"] },
    { id: "praise-alone", check: "macro-alone", tier: 2, macro: "Praise" },
  ],
  exceptions: [{ rule: "ends-on-pause", song: "Reading", reason: "read, not sung" }],
};

beforeAll(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pg-check-")));
  library = path.join(tmp, "library");
  team = path.join(tmp, "team");
  writeLibrary(library, {
    "Songs/Holy.pro": {
      name: "Holy",
      groups: [
        { name: "Verse", slides: [["One"], ["Two"], { lines: ["Holy holy x3"], macros: ["Praise", "Lights"] }, ["Four"], ["Five"], ["Six"]] },
      ],
    },
    "Songs/Reading.pro": { name: "Reading", groups: [{ name: "Verse", slides: [["Words"]] }] },
    "Songs/Clean.pro": { name: "Clean", groups: [{ name: "Verse", slides: [["Words"]] }, { name: "Pause", slides: [[""]] }] },
    "Other/Elsewhere.pro": { name: "Elsewhere", groups: [{ name: "Verse", slides: [["Words"]] }] },
  });
  fs.mkdirSync(team);
  fs.writeFileSync(path.join(team, "RULES.md"), "# Our rules\n");
  fs.writeFileSync(path.join(team, "rules.json"), JSON.stringify(RULES));
});

afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** The folders runs made inside `out`, oldest first. */
const runFolders = (out: string) => fs.readdirSync(out).sort().map((name) => path.join(out, name));

describe("check", () => {
  it("lists each break where it is, in the language asked for", async () => {
    const io = capture();
    expect(await run(["check", `lib=${library}`, "--rules-dir", team, "--lang", "en"], io)).toBe(0);
    const out = io.stdout;
    expect(out).toContain("=== Songs/Holy.pro");
    expect(out).toContain('slide 3 [Verse]: Repeat marker "x3": sung 3 times (repeats, tier 2)');
    expect(out).toContain('slide 3 [Verse]: "Praise" together with "Lights" (praise-alone, tier 2)');
    // The library rule runs in Songs only, and the exception is shown as one.
    expect(out).not.toContain("Elsewhere");
    expect(out).toContain('Ends on "Verse", not "Pause" (ends-on-pause, tier 2, excepted: read, not sung)');
    expect(out).toContain("lib: 3 rule breaks in 1 of 4 files, 1 more excepted");
    // The slides around each break are for check.txt, which --out writes.
    expect(out).not.toContain("Holy holy");
    expect(out).toContain("With --out, check.txt shows each break with the two slides either side of it.");
    // RULES.md was written after rules.json was compiled without a hash: it is said to be stale.
    expect(out).toContain("has changed since");
  });

  it("speaks French when asked", async () => {
    const io = capture();
    await run(["check", `lib=${library}`, "--rules-dir", team, "--lang", "fr"], io);
    expect(io.stdout).toContain("diapositive 3 [Verse]: Marqueur de répétition « x3 » : chanté 3 fois (repeats, niveau 2)");
  });

  it("gives an agent the answer the MCP server's check_presentations gives: where each break is, what it says, and its line", async () => {
    const io = capture();
    await run(["check", `lib=${library}`, "--rules-dir", team, "--json", "--lang", "en"], io);
    const result = JSON.parse(io.stdout);
    expect(result.rules).toMatchObject({ json: path.join(team, "rules.json"), rules: 3, exceptions: 1, stale: true });
    expect(result.rules).not.toHaveProperty("defaulted");
    // Its repeat marker, its macros, and its last group.
    expect(result).toMatchObject({
      root: library,
      filesChecked: 4,
      totals: { repeats: { breaks: 1 }, "praise-alone": { breaks: 1 }, "ends-on-pause": { breaks: 1 } },
      excepted: 1,
    });
    const holy = result.files.find((f: { path: string }) => f.path === "Songs/Holy.pro");
    expect(holy.findings.find((f: { rule: string }) => f.rule === "repeats")).toMatchObject({ slideIndex: 2, message: 'Repeat marker "x3": sung 3 times', text: "Holy holy x3" });
    expect(result).not.toHaveProperty("page");

    // One file, as a path inside the workspace.
    const one = capture();
    await run(["check", `lib=${library}`, "Songs/Reading.pro", "--rules-dir", team, "--json"], one);
    expect(JSON.parse(one.stdout)).toMatchObject({ filesChecked: 1, excepted: 1 });
  });

  it("tries rules given as a file before they are saved", async () => {
    const trial = path.join(tmp, "trial.json");
    fs.writeFileSync(trial, JSON.stringify({ version: 1, rules: [RULES.rules[0]], exceptions: [] }));
    const io = capture();
    expect(await run(["check", `lib=${library}`, "--rules-dir", team, "--rules", trial, "--json"], io)).toBe(0);
    expect(JSON.parse(io.stdout)).toMatchObject({ rules: { inline: true, rules: 1 }, totals: { repeats: { tier: 2, breaks: 1 } } });
    const broken = capture();
    expect(await run(["check", `lib=${library}`, "--rules", path.join(tmp, "absent.json")], broken)).toBe(2);
    expect(broken.stderr).toContain("--rules takes a JSON file");
  });

  it("with --out, writes every break and its words there, and prints counts and paths alone", async () => {
    const parent = path.join(tmp, "check-out");
    const io = capture();
    expect(await run(["check", `lib=${library}`, "--rules-dir", team, "--lang", "en", "--out", parent], io)).toBe(0);
    const [out] = runFolders(parent);
    expect(io.stdout).toContain("lib: 3 rule breaks in 1 of 4 songs, 1 more excepted");
    expect(io.stdout).toContain(`Folder: ${out}`);
    expect(io.stdout).toContain(`Text: ${path.join(out, "check.txt")}`);
    expect(io.stdout).not.toContain("Holy holy");
    // Each break with two slides before and after the one it is on, and not a third.
    const text = fs.readFileSync(path.join(out, "check.txt"), "utf8");
    expect(text).toContain('slide 3 [Verse]: Repeat marker "x3": sung 3 times (repeats, tier 2)');
    expect(text).toContain("  1 [Verse]");
    expect(text).toContain("> 3 [Verse] (Praise, Lights)");
    expect(text).toContain(">   Holy holy x3");
    expect(text).toContain("  5 [Verse]");
    expect(text).not.toContain("  6 [Verse]");
    // The same shape as the answer without --out.
    const holy = JSON.parse(fs.readFileSync(path.join(out, "check.json"), "utf8")).files.find((f: { path: string }) => f.path === "Songs/Holy.pro");
    expect(holy.findings.filter((f: { excepted?: unknown }) => f.excepted === undefined)).toHaveLength(3);

    const json = capture();
    expect(await run(["check", `lib=${library}`, "--rules-dir", team, "--out", parent, "--json"], json)).toBe(0);
    // A folder of its own, beside the first run's.
    const second = runFolders(parent).filter((dir) => dir !== out);
    expect(second).toHaveLength(1);
    expect(JSON.parse(json.stdout)).toMatchObject({ out: second[0], breaks: { total: 3, byTier: [0, 3, 0], songs: 1, excepted: 1 }, source: { songs: 4 } });
  });

  it("never writes inside the workspace it reads", async () => {
    const before = fs.readdirSync(library, { recursive: true });
    const io = capture();
    expect(await run(["check", `lib=${library}`, "--rules-dir", team, "--out", path.join(library, "Songs", "results")], io)).toBe(1);
    expect(io.stderr).toContain("is inside the workspace");
    expect(fs.readdirSync(library, { recursive: true })).toEqual(before);
  });

  it("refuses an empty folder name rather than taking it for the one it runs in", async () => {
    for (const args of [
      ["check", `lib=${library}`, "--rules-dir", team, "--out", ""],
      ["check", `lib=${library}`, "--rules-dir", ""],
      ["check", "lib=", "--rules-dir", team],
      ["compare", `annex=${library}`, `main=${team}`, "--out", ""],
    ]) {
      const io = capture();
      expect(await run(args, io)).toBe(2);
      expect(io.stderr).toContain("takes a path, not an empty name");
    }
  });

  it("refuses rules it cannot read, saying where", async () => {
    const broken = path.join(tmp, "broken");
    fs.mkdirSync(broken);
    fs.writeFileSync(path.join(broken, "rules.json"), JSON.stringify({ version: 1, rules: [{ id: "a", check: "last-group", tier: 2 }] }));
    const io = capture();
    expect(await run(["check", `lib=${library}`, "--rules-dir", broken], io)).toBe(1);
    expect(io.stderr).toContain("last-group needs group");
  });
});

describe("check, with ProPresenter's macro list", () => {
  it("reports a file that will not open and checks the rest, though a rule kept to its library names a macro the list lacks", async () => {
    const church = path.join(tmp, "church");
    writeLibrary(church, { "Songs/Holy.pro": { name: "Holy", groups: [{ name: "Verse", slides: [["Words"]] }] } });
    fs.mkdirSync(path.join(church, "Readings"));
    fs.writeFileSync(path.join(church, "Readings", "Chords.pro"), "{title: Not a presentation}\n");
    fs.mkdirSync(path.join(church, "Configuration"));
    fs.writeFileSync(path.join(church, "Configuration", "Macros"), syntheticMacrosFile());
    const rules = path.join(tmp, "kept");
    fs.mkdirSync(rules);
    fs.writeFileSync(
      path.join(rules, "rules.json"),
      JSON.stringify({ version: 1, rules: [{ id: "absent", check: "macro-alone", tier: 2, macro: "Absent", libraries: ["Readings"] }], exceptions: [] })
    );
    const io = capture();
    expect(await run(["check", `church=${church}`, "--rules-dir", rules, "--lang", "en"], io)).toBe(0);
    expect(io.stdout).toContain("=== Readings/Chords.pro\n  Not read:");
    expect(io.stdout).toContain("church: 0 rule breaks in 0 of 2 files");
  });
});

describe("rules", () => {
  it("lists the rules and says when RULES.md is newer", async () => {
    const io = capture();
    expect(await run(["rules", "--rules-dir", team], io)).toBe(0);
    expect(io.stdout).toContain(`Rules: ${path.join(team, "rules.json")}\nFrom:  ${path.join(team, "RULES.md")}`);
    expect(io.stdout).toContain("3 rules (tier 1: 0, tier 2: 3, tier 3: 0, off: 0), 1 exceptions");
    expect(io.stdout).toContain("ends-on-pause: last-group, tier 2, only in Songs");
    expect(io.stdout).toContain("compile it again");
    // As read_rules answers it: the prose, the compiled rules and every check they can use.
    const json = capture();
    expect(await run(["rules", "--rules-dir", team, "--json"], json)).toBe(0);
    expect(JSON.parse(json.stdout)).toMatchObject({ markdown: { text: "# Our rules\n" }, stale: true, checks: expect.any(Object) });
  });

  it("says a rules.json that cannot be used is the reason check refuses", async () => {
    const broken = path.join(tmp, "broken-rules");
    fs.mkdirSync(broken);
    fs.writeFileSync(path.join(broken, "rules.json"), JSON.stringify({ version: 1, rules: [{ id: "x" }], exceptions: [] }));
    const io = capture();
    expect(await run(["rules", "--rules-dir", broken], io)).toBe(0);
    expect(io.stdout).toMatch(/^Rules: rules\.json cannot be used, so check refuses to run until it is put right:\n[^]*check must be one of/);
    expect(io.stdout).not.toContain("No RULES.md or rules.json found");
    expect(io.stdout).not.toContain("default text checks");
    expect(await run(["check", `lib=${library}`, "--rules-dir", broken], capture())).toBe(1);
  });

  it("says where it looked when there are none, and writes nothing", async () => {
    const empty = path.join(tmp, "no-rules");
    // The folder the command runs in is searched too, and a checkout may hold rules of its own.
    const here = path.join(tmp, "no-rules-here");
    fs.mkdirSync(empty);
    fs.mkdirSync(here);
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(here);
    try {
      const io = capture();
      expect(await run(["rules", "--rules-dir", empty], io)).toBe(0);
      expect(io.stdout).toContain(`No RULES.md or rules.json found in ${empty} or ${here}`);
      expect(await run(["rules", "--rules-dir", empty, "--out", tmp], capture())).toBe(2);
    } finally {
      cwd.mockRestore();
    }
  });

  it("stops the whole read with exit 1, a clean error and nothing printed as findings, when a song opens and its rules name a macro the list lacks", async () => {
    const church = path.join(tmp, "church2");
    writeLibrary(church, { "Songs/Holy.pro": { name: "Holy", groups: [{ name: "Verse", slides: [["Words"]] }] } });
    fs.mkdirSync(path.join(church, "Configuration"));
    fs.writeFileSync(path.join(church, "Configuration", "Macros"), syntheticMacrosFile());
    const rules = path.join(tmp, "kept2");
    fs.mkdirSync(rules);
    fs.writeFileSync(
      path.join(rules, "rules.json"),
      JSON.stringify({ version: 1, rules: [{ id: "absent", check: "macro-alone", tier: 2, macro: "Absent" }], exceptions: [] })
    );
    const io = capture();
    expect(await run(["check", `church=${church}`, "--rules-dir", rules, "--lang", "en"], io)).toBe(1);
    expect(io.stderr).toContain("the rules name macros ProPresenter's list does not have: Absent");
    expect(io.stdout).toBe("");
  });
});
