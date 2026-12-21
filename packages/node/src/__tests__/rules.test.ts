import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { messageType } from "@presenter-garage/core/lib/decode";
import { DEFAULT_RULES, styleKey, type RuleSet } from "@presenter-garage/core/lib/rules";
import { findRules, libraryOf, loadRules, rulesConfiguration, rulesSearchDirs, saveRules, saveRulesInto, unusableStyles } from "../rules";
import { openRoots } from "../workspace";
import { librariesAbove, libraryPlace } from "../library-place";
import { styleProblem, themeStyle } from "../themes";
import { StyleError } from "@presenter-garage/core/lib/style";
import { readSource } from "../commands/source";
import { syntheticMacrosFile, syntheticTextPresentation } from "@presenter-garage/core/lib/__tests__/synthetic";
import { sha256 } from "../write";
import { sqlite, writeWorkspace } from "./songs";

const RULES = { version: 1, rules: [{ id: "ends", check: "last-group", tier: 2, group: "Pause" }], exceptions: [] };

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "rules-"));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe("finding the rules", () => {
  it("looks in the rules folder, then the working folder", () => {
    expect(rulesSearchDirs("/work", "/home/me")).toEqual([path.resolve("/home/me", "Documents", "PresenterGarage"), path.resolve("/work")]);
    expect(rulesSearchDirs("/work", "/home/me", "/team")).toEqual([path.resolve("/team"), path.resolve("/work")]);
    // Once, where the server is started in the rules folder itself.
    expect(rulesSearchDirs("/team", "/home/me", "/team")).toEqual([path.resolve("/team")]);
  });

  it("takes the first folder holding either file, and both files from it", async () => {
    const empty = path.join(dir, "empty");
    const team = path.join(dir, "team");
    fs.mkdirSync(empty);
    fs.mkdirSync(team);
    fs.writeFileSync(path.join(team, "RULES.md"), "# Our rules\n");
    fs.writeFileSync(path.join(team, "rules.json"), JSON.stringify(RULES));
    expect(await findRules(undefined, [empty, team])).toEqual({ markdown: path.join(team, "RULES.md"), json: path.join(team, "rules.json") });
    expect(await findRules(undefined, [empty])).toBeUndefined();
  });

  it("takes a named file with the other one beside it, and refuses one that is not there", async () => {
    fs.writeFileSync(path.join(dir, "RULES.md"), "# Our rules\n");
    expect(await findRules(path.join(dir, "RULES.md"))).toEqual({ markdown: path.join(dir, "RULES.md") });
    await expect(findRules(path.join(dir, "rules.json"))).rejects.toThrow("Rules file not found");
  });
});

describe("saving into the rules folder", () => {
  it("makes the folder, writes rules.json with no source, and never beside a RULES.md", async () => {
    const folder = path.join(dir, "PresenterGarage", "team");
    const saved = await saveRulesInto(folder, RULES);
    expect(saved.path).toBe(path.join(folder, "rules.json"));
    expect(JSON.parse(fs.readFileSync(saved.path, "utf8")).source).toBeUndefined();
    fs.writeFileSync(path.join(folder, "RULES.md"), "# Our rules\n");
    await expect(saveRulesInto(folder, RULES)).rejects.toThrow("holds a RULES.md");
    await expect(saveRulesInto(path.join(dir, "other"), { version: 1, rules: [{ id: "x", check: "nothing", tier: 1 }] })).rejects.toThrow("check must be one of");
    expect(fs.existsSync(path.join(dir, "other"))).toBe(false);
  });

  it("never into a ProPresenter 22 workspace, though this run never opened it", async () => {
    const workspace = path.join(dir, "Workspaces", "1ca74a0b");
    fs.mkdirSync(path.join(workspace, "DocumentStore"), { recursive: true });
    fs.writeFileSync(path.join(workspace, "DocumentStore", "workspace-v1.sqlite3"), "");
    const inside = path.join(workspace, "Rules");
    await expect(saveRulesInto(inside, RULES)).rejects.toThrow("inside a ProPresenter 22 workspace");
    expect(fs.existsSync(inside)).toBe(false);
    // Beside it is another matter.
    expect((await saveRulesInto(path.join(dir, "Workspaces", "Rules"), RULES)).path).toBe(path.join(dir, "Workspaces", "Rules", "rules.json"));
  });
});

describe("loading and saving", () => {
  it("stands the default text checks in when nothing is compiled yet, and says the prose is waiting", async () => {
    fs.writeFileSync(path.join(dir, "RULES.md"), "# Our rules\n");
    const loaded = await loadRules(await findRules(dir));
    expect(loaded).toMatchObject({ set: DEFAULT_RULES, defaulted: true, stale: true });
  });

  it("stamps the prose's hash when saving, and notices when the prose changes after", async () => {
    const markdown = path.join(dir, "RULES.md");
    fs.writeFileSync(markdown, "# Our rules\n");
    const saved = await saveRules(markdown, RULES);
    expect(saved.path).toBe(path.join(dir, "rules.json"));
    expect(saved.set.source?.file).toBe("RULES.md");

    expect(await loadRules(await findRules(dir))).toMatchObject({ stale: false, defaulted: false, set: { rules: RULES.rules } });
    fs.appendFileSync(markdown, "A new rule.\n");
    expect((await loadRules(await findRules(dir))).stale).toBe(true);
    // No temporary file is left behind.
    expect(fs.readdirSync(dir).sort()).toEqual(["RULES.md", "rules.json"]);
  });

  it("refuses to stamp rules compiled from a RULES.md that has changed since", async () => {
    const markdown = path.join(dir, "RULES.md");
    fs.writeFileSync(markdown, "# Our rules\n");
    const read = sha256(new Uint8Array(fs.readFileSync(markdown)));
    fs.appendFileSync(markdown, "A rule added while the old ones were being compiled.\n");
    await expect(saveRules(markdown, RULES, read)).rejects.toThrow("has changed since it was read");
    expect(fs.existsSync(path.join(dir, "rules.json"))).toBe(false);
    await expect(saveRules(markdown, RULES, sha256(new Uint8Array(fs.readFileSync(markdown))))).resolves.toMatchObject({ path: path.join(dir, "rules.json") });
  });

  it("writes nothing that does not parse, and only beside a RULES.md", async () => {
    const markdown = path.join(dir, "RULES.md");
    fs.writeFileSync(markdown, "# Our rules\n");
    await expect(saveRules(markdown, { version: 1, rules: [{ id: "x", check: "nothing", tier: 1 }] })).rejects.toThrow("check must be one of");
    await expect(saveRules(path.join(dir, "notes.md"), RULES)).rejects.toThrow("beside a RULES.md");
    expect(fs.readdirSync(dir)).toEqual(["RULES.md"]);
  });

  it("says where a broken rules.json is broken", async () => {
    fs.writeFileSync(path.join(dir, "rules.json"), JSON.stringify({ version: 1, rules: [{ id: "a", check: "last-group", tier: 2 }] }));
    await expect(loadRules(await findRules(dir))).rejects.toThrow("last-group needs group");
  });
});

describe("ProPresenter's lists", () => {
  it("says when a list is there but empty, since nothing could be checked against it", async () => {
    fs.mkdirSync(path.join(dir, "Libraries"));
    fs.mkdirSync(path.join(dir, "Configuration"));
    fs.writeFileSync(path.join(dir, "Configuration", "Groups"), new Uint8Array());
    fs.writeFileSync(path.join(dir, "Configuration", "Macros"), new Uint8Array());
    const config = await rulesConfiguration(await openRoots([dir]));
    expect(config.groups).toEqual([]);
    expect(config.problems).toEqual([expect.stringContaining("group list is empty"), expect.stringContaining("macro list is empty")]);
  });
});

describe("the theme styles slide-style rules name", () => {
  const rule = (id: string, style: string, libraries?: string[]) => ({ id, check: "slide-style" as const, tier: 2 as const, theme: "Louanges", style, ...(libraries ? { libraries } : {}) });

  beforeEach(() => {
    const Theme = messageType("rv.data.Template.Document");
    const text = { info: 3, element: { text: { rtf_data: new TextEncoder().encode("{\\rtf1 Words}") } } };
    fs.mkdirSync(path.join(dir, "Libraries"));
    fs.mkdirSync(path.join(dir, "Themes", "Louanges"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "Themes", "Louanges", "Theme"),
      Theme.encode(
        Theme.fromObject({
          slides: [
            { name: "Heavy Zoom", base_slide: { elements: [text] } },
            { name: "Titre", base_slide: { elements: [text] } },
            { name: "Titre", base_slide: { elements: [] } },
          ],
        })
      ).finish()
    );
  });

  it("are read by name, and a name two styles share is refused, not guessed at", async () => {
    const set: RuleSet = { version: 1, rules: [rule("zoom", "heavy zoom"), rule("titre", "Titre"), rule("none", "Navy")], exceptions: [] };
    const config = await rulesConfiguration(await openRoots([dir]), set);
    expect(config.styles?.get(styleKey("Louanges", "heavy zoom"))?.name).toBe("Heavy Zoom");
    expect(config.styleProblems.get(styleKey("Louanges", "Titre"))).toMatch(/2 styles named "Titre" \(styleIndex 1, 2\)/);
    expect(config.styleProblems.get(styleKey("Louanges", "Navy"))).toMatch(/No style "Navy"/);
    expect(unusableStyles(set, config.styleProblems)).toEqual([expect.stringMatching(/^titre: /), expect.stringMatching(/^none: /)]);
  });

  it("refuse a theme name two themes answer to, and say a style that cannot be read in words", async () => {
    fs.mkdirSync(path.join(dir, "Themes", "Louangès"), { recursive: true });
    fs.copyFileSync(path.join(dir, "Themes", "Louanges", "Theme"), path.join(dir, "Themes", "Louangès", "Theme"));
    await expect(themeStyle(await openRoots([dir]), "louanges", "Heavy Zoom")).rejects.toThrow(/2 themes are named "louanges".*Name one by its path/);
    expect((styleProblem(new StyleError("lossy"), "Louanges") as Error).message).toMatch(/^Louanges: carries something the schema does not declare/);
    const other = new Error("not a style's");
    expect(styleProblem(other, "Louanges")).toBe(other);
  });

  it("stop only the songs a rule kept to some libraries runs on", async () => {
    const set: RuleSet = { version: 1, rules: [rule("kept", "Navy", ["Chants"])], exceptions: [] };
    const { styleProblems } = await rulesConfiguration(await openRoots([dir]), set);
    expect(unusableStyles(set, styleProblems)).toEqual([]);
    expect(unusableStyles(set, styleProblems, { library: "DPS" })).toEqual([]);
    expect(unusableStyles(set, styleProblems, { library: "Chants" })).toHaveLength(1);
  });

  it("refuse a check, and are said and left out of a comparison's read", async () => {
    fs.mkdirSync(path.join(dir, "Libraries", "Chants"));
    fs.writeFileSync(path.join(dir, "Libraries", "Chants", "Song.pro"), syntheticTextPresentation());
    const rules: RuleSet = { version: 1, rules: [rule("navy", "Navy")], exceptions: [] };
    await expect(readSource({ label: "here", path: dir }, { rules })).rejects.toThrow(/here: the rules name theme styles .*navy: No style "Navy"/);
    const read = await readSource({ label: "other", path: dir }, { rules, unusableStyles: "note" });
    expect(read.songs).toHaveLength(1);
    expect(read.ruleNotes).toContainEqual(expect.stringMatching(/^navy: No style "Navy".* The rule was not run on this workspace\.$/));
    expect(read.notRun).toEqual(["navy"]);
  });

  it("noted rather than run, ask nothing of the macro list, which a rule that runs still does", async () => {
    fs.mkdirSync(path.join(dir, "Libraries", "Chants"));
    fs.writeFileSync(path.join(dir, "Libraries", "Chants", "Song.pro"), syntheticTextPresentation());
    fs.mkdirSync(path.join(dir, "Configuration"));
    fs.writeFileSync(path.join(dir, "Configuration", "Macros"), syntheticMacrosFile());
    const navy = { ...rule("navy", "Navy"), skipMacros: ["Nowhere"] };
    const read = await readSource({ label: "other", path: dir }, { rules: { version: 1, rules: [navy], exceptions: [] }, unusableStyles: "note" });
    expect(read.songs).toHaveLength(1);
    const zoom = { ...rule("zoom", "Heavy Zoom"), skipMacros: ["Nowhere"] };
    await expect(readSource({ label: "other", path: dir }, { rules: { version: 1, rules: [navy, zoom], exceptions: [] }, unusableStyles: "note" })).rejects.toThrow(
      /macros ProPresenter's list does not have: Nowhere/
    );
  });
});

describe("a song's library", () => {
  /** A ProPresenter folder at `show`, with its own folders beside `Libraries`, and an empty file at each of `songs`. */
  function workspace(show: string, songs: string[]): string[] {
    for (const name of ["Libraries", "Playlists", "Configuration"]) fs.mkdirSync(path.join(dir, show, name), { recursive: true });
    return songs.map((song) => {
      const file = path.join(dir, song);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, "");
      return file;
    });
  }

  /** Every folder from `top` down to the one holding `file`: each a folder that could be the one read. */
  function rootsDown(top: string, file: string): string[] {
    const roots = [];
    for (let folder = path.dirname(file); folder !== path.dirname(top); folder = path.dirname(folder)) roots.push(folder);
    return roots;
  }

  // Issue #178's cases, each read from every folder above it in turn: the library is the workspace's, whatever the folders are named.
  const CASES: { show: string; song: string; library: string | undefined }[] = [
    // A library named Libraries.
    { show: "pp", song: "pp/Libraries/Libraries/Holy.pro", library: "Libraries" },
    { show: "pp", song: "pp/Libraries/Libraries/Advent/Holy.pro", library: "Libraries" },
    // A folder named Libraries inside a library.
    { show: "pp", song: "pp/Libraries/Songs/Libraries/Song.pro", library: "Songs" },
    { show: "pp", song: "pp/Libraries/Songs/Libraries/Advent/Holy.pro", library: "Songs" },
    // A workspace named Libraries, and one inside a folder named Libraries.
    { show: "archive/Libraries", song: "archive/Libraries/Libraries/Songs/Holy.pro", library: "Songs" },
    { show: "x/Libraries/pp", song: "x/Libraries/pp/Libraries/Songs/a.pro", library: "Songs" },
    // A song straight inside Libraries is in none, whichever folder is read.
    { show: "pp", song: "pp/Libraries/Holy.pro", library: undefined },
  ];

  it.each(CASES)("is $library for $song, whichever folder is read", async ({ show, song, library }) => {
    const [file] = workspace(show, [song]);
    for (const root of [dir, ...rootsDown(dir, file)]) expect([root, await libraryOf(root, file)]).toEqual([root, library]);
  });

  it("is the outermost workspace's, though a library holds a folder named as one of ProPresenter's own, or is named so", async () => {
    // A library holding a Themes folder of a person's, and its own Libraries: still a library, whichever folder is read.
    const [song, themed] = workspace("pp", ["pp/Libraries/L/Libraries/Song.pro", "pp/Libraries/Themes/x.pro"]);
    fs.mkdirSync(path.join(dir, "pp", "Libraries", "L", "Themes"));
    for (const root of [dir, ...rootsDown(dir, song)]) expect([root, await libraryOf(root, song)]).toEqual([root, "L"]);
    expect(await libraryPlace(song)).toEqual({ show: path.join(dir, "pp"), library: path.join(dir, "pp", "Libraries", "L") });
    // A library named Themes.
    expect(await libraryPlace(themed)).toEqual({ show: path.join(dir, "pp"), library: path.join(dir, "pp", "Libraries", "Themes") });
    expect(await libraryOf(path.join(dir, "pp"), themed)).toBe("Themes");
  });

  it("is the folder under its workspace's Libraries, at any depth, or under the root when there is no Libraries, or the root itself", async () => {
    const [holy, advent] = workspace("pp", ["pp/Libraries/Songs/Holy.pro", "pp/Libraries/Songs/Advent/Holy.pro"]);
    expect(await libraryOf(path.join(dir, "pp"), holy)).toBe("Songs");
    for (const root of rootsDown(dir, advent)) expect(await libraryOf(root, advent)).toBe("Songs");
    // A folder of songs that is no workspace: by the folders under the one read.
    const [copy, loose] = ["copy/Songs/Holy.pro", "copy/Holy.pro"].map((song) => {
      const file = path.join(dir, song);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, "");
      return file;
    });
    expect(await libraryOf(path.join(dir, "copy"), copy)).toBe("Songs");
    // A library read on its own keeps its name, so rules kept to it still run.
    expect(await libraryOf(path.join(dir, "copy", "Songs"), copy)).toBe("Songs");
    expect(await libraryOf(path.join(dir, "copy"), loose)).toBe("copy");
  });

  it("is read from the nearest Libraries where no folder above says it is ProPresenter's, as a copy of Libraries alone", async () => {
    const song = path.join(dir, "copy", "Libraries", "Songs", "Advent", "Holy.pro");
    fs.mkdirSync(path.dirname(song), { recursive: true });
    fs.writeFileSync(song, "");
    for (const root of rootsDown(dir, song)) expect(await libraryOf(root, song)).toBe("Songs");
    expect(await libraryOf(dir, path.join(dir, "copy", "Libraries", "Holy.pro"))).toBeUndefined();
  });

  it("looks at a root too, as a Windows share named Libraries is one", () => {
    const share = "\\\\server\\Libraries\\";
    expect(librariesAbove("\\\\server\\Libraries\\Songs\\Advent\\Holy.pro", path.win32)).toEqual([{ show: share, library: `${share}Songs` }]);
    expect(librariesAbove("C:\\pp\\Libraries\\Songs\\Holy.pro", path.win32)).toEqual([{ show: "C:\\pp", library: "C:\\pp\\Libraries\\Songs" }]);
    expect(librariesAbove("/Libraries/Holy.pro", path.posix)).toEqual([{ show: "/" }]);
    expect(librariesAbove("/pp/Songs/Holy.pro", path.posix)).toEqual([]);
  });

  it.skipIf(!sqlite)("is the folder under a ProPresenter 22 workspace's Libraries, whatever the folders above it are named", async () => {
    // A database under a folder named Libraries, holding a library named Libraries.
    const root = path.join(fs.realpathSync(dir), "Libraries", "Workspaces", "ebcb5c83-0000-4000-8000-000000000000");
    writeWorkspace(root, {
      "Libraries/Holy.pro": { spec: { name: "Holy", groups: [] } },
      "Songs/Libraries/Advent/Holy.pro": { spec: { name: "Holy", groups: [] } },
    });
    await openRoots([root]);
    const libraries = path.join(root, "Libraries");
    expect(await libraryOf(root, path.join(libraries, "Libraries", "Holy.pro"))).toBe("Libraries");
    for (const from of [root, path.join(libraries, "Songs"), path.join(libraries, "Songs", "Libraries", "Advent")]) {
      expect(await libraryOf(from, path.join(libraries, "Songs", "Libraries", "Advent", "Holy.pro"))).toBe("Songs");
    }
    // A document of the workspace outside Libraries is in no library of it.
    expect(await libraryPlace(path.join(root, "Playlists", "Library"))).toBeUndefined();
  });
});

describe("the repository's sample", () => {
  // The sample is what a team copies: it must load, and its rules.json must be compiled from the RULES.md beside it.
  it("loads, and is compiled from the RULES.md beside it", async () => {
    const sample = path.join(__dirname, "..", "..", "..", "..", "docs", "rules");
    const loaded = await loadRules(await findRules(sample));
    expect(loaded).toMatchObject({ stale: false, defaulted: false });
    expect(loaded.set.rules.length).toBeGreaterThan(0);
  });
});
