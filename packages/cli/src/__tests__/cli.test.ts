import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { putDocument } from "@presenter-garage/node/__tests__/database-db";
import { run, type Io } from "../cli";
import { COMMANDS } from "../commands";
import { discover, foundText } from "@presenter-garage/node/commands/discover";
import { activeWorkspace } from "@presenter-garage/node/commands/source";
import { sqlite, writeLibrary, writeRegistry, writeWorkspace, type SongSpec } from "@presenter-garage/node/__tests__/songs";

/**
 * The command end to end, over a folder of `.pro` files ("annex") and a
 * ProPresenter 22 workspace ("main") built for the test, with the folder of
 * files the workspace was made from beside it for its older edit dates.
 * Home is a temporary folder, so no run reads the rules a developer keeps in
 * Documents/PresenterGarage.
 */

const VERSE = { name: "Couplet 1", slides: [["Que ton nom soit glorifié"], ["Pour toujours"]] };
const LAMB = "aaaaaaaa-0000-4000-8000-000000000001";
const EDITED = "bbbbbbbb-0000-4000-8000-000000000002";
const ONLY_MAIN = "cccccccc-0000-4000-8000-000000000003";

const spec = (name: string, lines: string[], extra: Partial<SongSpec> = {}): SongSpec => ({
  name,
  groups: [{ name: "Refrain", slides: [lines] }],
  ...extra,
});

let tmp: string;
let annex: string;
let main: string;
let registry: string;
let legacy: string;
const saved = { HOME: process.env.HOME, XDG_DATA_HOME: process.env.XDG_DATA_HOME, APPDATA: process.env.APPDATA };

function capture(): Io & { stdout: string; stderr: string } {
  const io = {
    stdout: "",
    stderr: "",
    out: (text: string) => void (io.stdout += `${text}\n`),
    err: (text: string) => void (io.stderr += `${text}\n`),
  };
  return io;
}

const listing = (dir: string) => fs.readdirSync(dir).sort();
/** Every file and folder under a folder, relative. */
const tree = (dir: string) => (fs.readdirSync(dir, { recursive: true }) as string[]).map((f) => f.split(path.sep).join("/")).sort();
/** The one folder a run made inside `out`. */
function runFolder(out: string): string {
  const made = listing(out);
  expect(made).toHaveLength(1);
  return path.join(out, made[0]);
}

describe.skipIf(!sqlite)("presenter-garage", () => {
  beforeAll(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pg-cli-")));
    for (const key of ["HOME", "XDG_DATA_HOME", "APPDATA"] as const) process.env[key] = path.join(tmp, "home");
    annex = path.join(tmp, "annex");
    registry = path.join(tmp, "Workspaces");
    main = path.join(registry, "ebcb5c83-0000-4000-8000-000000000000");
    legacy = path.join(tmp, "LocalWorkspaces", "ProPresenter");

    writeLibrary(annex, {
      // The underscore is how one machine writes an apostrophe in a file name.
      "Chants/Gloire a l_Agneau.pro": spec("Gloire a l_Agneau", ["Digne est l'Agneau", "</script><b>pas du HTML</b>"], {
        uuid: LAMB,
        modified: "2026-11-10T09:00:00Z",
      }),
      "Chants/Same.pro": { name: "Same", groups: [VERSE], modified: "2025-05-05T00:00:00Z" },
      "Chants/Edited.pro": spec("Edited", ["Ancienne ligne"], { uuid: EDITED, modified: "2026-10-01T00:00:00Z" }),
      "Chants/Only annex.pro": spec("Only annex", ["Seulement ici"]),
    });
    fs.writeFileSync(path.join(annex, "Chants", "Chords.pro"), "{title: Not a presentation}\n");

    writeLibrary(legacy, {
      "Libraries/Chants/Gloire a l'Agneau.pro": spec("Gloire a l'Agneau", ["Digne est l'Agneau de Dieu"], {
        uuid: LAMB,
        modified: "2026-01-01T00:00:00Z",
      }),
      // A copy made in ProPresenter shares the uuid; the one at the same path is the song.
      "Libraries/Chants/Copie.pro": spec("Copie", ["Digne est l'Agneau"], { uuid: LAMB, modified: "2026-10-01T00:00:00Z" }),
      // Another song at the same path, its uuid not the workspace's: no date for it.
      "Libraries/Chants/Same.pro": { name: "Same", groups: [VERSE], modified: "2025-01-01T00:00:00Z" },
      // Edited after the upgrade, so not the file the workspace was made from: no date either.
      "Libraries/Chants/Only main.pro": spec("Only main", ["Seulement là"], { uuid: ONLY_MAIN, modified: "2026-11-12T00:00:00Z" }),
    });
    writeWorkspace(main, {
      "Chants/Gloire a l'Agneau": { spec: spec("Gloire a l'Agneau", ["Digne est l'Agneau de Dieu"], { uuid: LAMB }) },
      "Chants/Same": { spec: { name: "Same", groups: [VERSE] } },
      "Chants/Edited": { spec: spec("Edited", ["Nouvelle ligne"], { uuid: EDITED }), editedAt: "2026-11-15T13:55:23Z", peer: "42" },
      "Chants/Only main": { spec: spec("Only main", ["Seulement là"], { uuid: ONLY_MAIN }) },
    });
    // A Cloud document listed but not downloaded to this computer.
    putDocument(main, "Presentation", "Chants/Not here", null);
    writeRegistry(registry, main, legacy);
  });

  afterAll(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  describe("compare", () => {
    /** The folder the run made inside `--out`. */
    let out: string;
    let io: ReturnType<typeof capture>;
    let store: string[];

    beforeAll(async () => {
      store = listing(path.join(main, "DocumentStore"));
      io = capture();
      expect(await run(["compare", `annex=${annex}`, `main=${main}`, "--out", path.join(tmp, "out"), "--prefer", "main"], io)).toBe(0);
      out = runFolder(path.join(tmp, "out"));
    });

    it("prints a summary of counts and paths, and no lyrics", () => {
      expect(io.stdout).toContain("annex: 4 songs, 1 unreadable · main: 4 songs, 1 unreadable");
      expect(io.stdout).toContain("Matched 3 songs (by ID 2, by name 1, by words 0)");
      expect(io.stdout).toContain("Only in annex: 1 · only in main: 1");
      // What could not be read is said, and where the list of it is, with why.
      expect(io.stdout).toContain(`annex: 1 not read; ${path.join(out, "compare.json")} says which, and why`);
      expect(io.stdout).toContain(`main: 1 not read; ${path.join(out, "compare.json")} says which, and why`);
      const json = JSON.parse(fs.readFileSync(path.join(out, "compare.json"), "utf8"));
      expect(json.a.failures).toEqual([{ file: "Chants/Chords.pro", reason: expect.stringContaining("This is a text file") }]);
      expect(json.b.failures).toEqual([expect.objectContaining({ reason: expect.stringContaining("not downloaded to this computer yet") })]);
      expect(io.stdout).not.toMatch(/Digne|Seulement|ligne/);
      expect(io.stdout).toContain(`Folder: ${out}`);
      expect(path.basename(out)).toMatch(/^compare-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\dZ$/);
    });

    it("leaves the workspace as it found it", () => {
      expect(listing(path.join(main, "DocumentStore"))).toEqual(store);
    });

    it("dates each side as well as it can be, and says which edited later", () => {
      const json = JSON.parse(fs.readFileSync(path.join(out, "compare.json"), "utf8"));
      const pair = (name: string) => json.pairs.find((p: any) => (p.a ?? p.b).name === name);

      const lamb = pair("Gloire a l_Agneau");
      // The underscore is the apostrophe, so this is no rename.
      // annex's file says 10 Nov, but a .pro file's date moves whenever the song is shown: it decides nothing.
      expect(lamb).toMatchObject({ bucket: "different", matchedBy: "id", content: "different", later: "unknown" });
      // Untouched since the upgrade: dated by the file it was made from, found through the registry, for showing.
      expect(lamb.b.edited).toEqual({ at: "2026-01-01T00:00:00.000Z", source: "beforeUpgrade", notAfter: "2026-11-07T16:50:47.000Z" });
      expect(lamb.proposed).toEqual({ pick: "b", reason: "no edit dates since the upgrade to tell them apart; main is the base" });

      // Edited since the upgrade in main, but annex has only a file's date to set against it.
      const edited = pair("Edited");
      expect(edited.b.edited).toEqual({ at: "2026-11-15T13:55:23.000Z", source: "history", peer: "42" });
      expect(edited).toMatchObject({ bucket: "different", later: "unknown", proposed: { pick: "b" } });

      expect(pair("Same")).toMatchObject({ bucket: "identical", matchedBy: "name" });
      // Not dated by a file whose uuid or date says it is not the one the song was made from.
      const upgrade = { source: "none", notAfter: "2026-11-07T16:50:47.000Z" };
      expect(pair("Same").b.edited).toEqual(upgrade);
      expect(pair("Only main").b.edited).toEqual(upgrade);
      expect(json.b).toMatchObject({ kind: "database", upgradedAt: "2026-11-07T16:50:47.000Z", legacy });
      // No words in the data an agent reads.
      expect(JSON.stringify(json)).not.toMatch(/Digne|Seulement|ligne/);
    });

    it("writes each pair's two text views under one name, for git diff", () => {
      expect(fs.readFileSync(path.join(out, "text", "annex", "Chants", "Gloire a l_Agneau.txt"), "utf8")).toBe(
        "[Refrain]\nDigne est l'Agneau\n</script><b>pas du HTML</b>\n"
      );
      expect(fs.readFileSync(path.join(out, "text", "main", "Chants", "Gloire a l_Agneau.txt"), "utf8")).toBe(
        "[Refrain]\nDigne est l'Agneau de Dieu\n"
      );
      expect(fs.existsSync(path.join(out, "text", "main", "Chants", "Only main.txt"))).toBe(true);
    });

    it("writes a self-contained report no lyric can break out of", () => {
      const html = fs.readFileSync(path.join(out, "report.html"), "utf8");
      expect(html.match(/<\/script>/g)).toHaveLength(2);
      expect(html).toContain("\\u003c/script>\\u003cb>pas du HTML");
      expect(html).not.toMatch(/<(link|img)\b|src=|https?:\/\//);
      const data = JSON.parse(html.match(/<script type="application\/json" id="data">(.*?)<\/script>/s)![1]);
      const lamb = data.pairs.find((p: any) => p.a?.name === "Gloire a l_Agneau");
      expect(lamb.rows[0].b.slides[0].lines[0]).toEqual(["Digne est l'Agneau ", ["de Dieu"]]);
    });

    it("writes each run to a new folder, and never touches what is already there", async () => {
      // A file a person put beside the results, and one among them: neither is replaced or removed.
      const parent = path.join(tmp, "out");
      fs.writeFileSync(path.join(parent, "notes.txt"), "mine");
      fs.writeFileSync(path.join(out, "text", "annex", "notes.txt"), "mine too");
      const before = tree(parent);
      const again = capture();
      expect(await run(["compare", `annex=${annex}`, `main=${main}`, "--out", parent, "--prefer", "main", "--json"], again)).toBe(0);
      const next = JSON.parse(again.stdout).out;
      expect(path.dirname(next)).toBe(parent);
      expect(next).not.toBe(out);
      expect(tree(parent).filter((f) => !f.startsWith(path.basename(next)))).toEqual(before);
      expect(fs.readFileSync(path.join(parent, "notes.txt"), "utf8")).toBe("mine");
      expect(tree(next)).toEqual(tree(out).filter((f) => f !== "text/annex/notes.txt"));
    });

    it("lists what the workspace that is not the base has to offer, and what decided each, without lyrics", async () => {
      expect(io.stdout).toContain("annex has something the ranking prefers in 0 songs");
      expect(io.stdout).toContain("Differences decided by rule breaks: tier 1 0, tier 2 0, tier 3 0; by edit date 0; main by default 2; kept for you 0");
      const offers = capture();
      // main as the one brought in: what it has the ranking prefers, by the base and nothing else, is not an offer.
      expect(await run(["compare", `annex=${annex}`, `main=${main}`, "--out", path.join(tmp, "out-offers"), "--offers", "--prefer", "annex"], offers)).toBe(0);
      expect(offers.stdout).toContain("\nmain has nothing the ranking prefers.\n");
      expect(offers.stdout).not.toMatch(/Digne|Seulement|ligne/);
      const html = fs.readFileSync(path.join(runFolder(path.join(tmp, "out-offers")), "report.html"), "utf8");
      expect(html).toContain('"offersOnly":true');
    });

    it("counts where the words differ, writes those words to words.json alone, and opens the report on them unless asked otherwise", async () => {
      expect(io.stdout).toMatch(/Words differ in \d+ songs?, line breaks, spacing and end punctuation aside: \d+ small changes?, \d+ large/);
      expect(io.stdout).toContain(`Words: ${path.join(out, "words.json")}`);
      const words = JSON.parse(fs.readFileSync(path.join(out, "words.json"), "utf8"));
      expect(words).toMatchObject({ format: "presenter-garage/words", version: 1, labels: { a: "annex", b: "main" }, base: "b" });
      const compared = JSON.parse(fs.readFileSync(path.join(out, "compare.json"), "utf8"));
      // Every song in words.json is a pair compare.json has, by the same id; compare.json still holds no lyrics.
      for (const pair of words.pairs) expect(compared.pairs.map((p: any) => p.id)).toContain(pair.id);
      // Nothing that holds nothing, as every answer (ADR 0004): a change that only adds says no `removed`.
      expect(words.pairs.length).toBeGreaterThan(0);
      expect(JSON.stringify(words.pairs)).not.toMatch(/\[\]|null|""/);
      expect(JSON.stringify(compared)).not.toMatch(/Digne|Seulement|ligne/);
      expect(fs.readFileSync(path.join(out, "report.html"), "utf8")).toContain('"view":"words"');
      const all = capture();
      expect(await run(["compare", `annex=${annex}`, `main=${main}`, "--out", path.join(tmp, "out-all"), "--prefer", "main", "--view", "all"], all)).toBe(0);
      expect(fs.readFileSync(path.join(runFolder(path.join(tmp, "out-all")), "report.html"), "utf8")).toContain('"view":"all"');
    });

    it("answers in JSON for an agent", async () => {
      const json = capture();
      expect(await run(["compare", `annex=${annex}`, `main=${main}`, "--out", path.join(tmp, "out-json"), "--prefer", "main", "--json"], json)).toBe(0);
      const parsed = JSON.parse(json.stdout);
      expect(parsed.summary.buckets).toMatchObject({ identical: 1, different: 2, renamed: 0, onlyA: 1, onlyB: 1 });
      expect(parsed.files.report).toBe(path.join(runFolder(path.join(tmp, "out-json")), "report.html"));
      expect(json.stdout).not.toMatch(/Digne|Seulement|ligne/);
    });
  });

  describe("ls and show", () => {
    it("lists the presentations, finds their words, and with --out writes the list whole", async () => {
      const io = capture();
      expect(await run(["ls", `annex=${annex}`], io)).toBe(0);
      expect(io.stdout).toBe(
        ["Chants/Chords.pro", "Chants/Edited.pro", "Chants/Gloire a l_Agneau.pro", "Chants/Only annex.pro", "Chants/Same.pro", "5 presentations", ""].join("\n")
      );

      const found = capture();
      expect(await run(["ls", `annex=${annex}`, "--text", "agneau"], found)).toBe(0);
      expect(found.stdout).toContain("Chants/Gloire a l_Agneau.pro: slide 1 [Refrain]: Digne est l'Agneau\n1 match in 5 presentations searched");
      expect(found.stdout).toContain("Not read: Chants/Chords.pro");

      // Every one, never a page of them: the command line pages nothing.
      const json = capture();
      expect(await run(["ls", `main=${main}`, "--json"], json)).toBe(0);
      const listed = JSON.parse(json.stdout);
      expect(listed.folders.flatMap((f: { presentations: string[] }) => f.presentations)).toHaveLength(5);
      expect(listed).not.toHaveProperty("page");

      const whole = capture();
      expect(await run(["ls", `annex=${annex}`, "--out", path.join(tmp, "ls")], whole)).toBe(0);
      const file = path.join(runFolder(path.join(tmp, "ls")), "list_presentations.json");
      expect(whole.stdout).toBe(`5 presentations written to ${file}\n`);
      expect(JSON.parse(fs.readFileSync(file, "utf8")).folders.flatMap((f: { presentations: string[] }) => f.presentations)).toHaveLength(5);
    });

    it("reads a presentation's slides, and a ProPresenter 22 one's revisions", async () => {
      const io = capture();
      expect(await run(["show", `annex=${annex}`, "Chants/Edited.pro"], io)).toBe(0);
      expect(io.stdout).toBe(["=== Chants/Edited.pro", "last edited 2026-10-01T00:00:00.000Z · last shown never", "1 [Refrain]", "    Ancienne ligne", "1 slide", ""].join("\n"));

      const revisions = capture();
      expect(await run(["show", `main=${main}`, "Chants/Edited.pro", "--revisions"], revisions)).toBe(0);
      expect(revisions.stdout).toMatch(/^=== Chants\/Edited\.pro\n/);
      expect(revisions.stdout).toMatch(/by otherComputer, \d+ changes?/);
      expect(revisions.stdout).not.toContain("Nouvelle");

      const missing = capture();
      expect(await run(["show", `annex=${annex}`], missing)).toBe(2);
      expect(missing.stderr).toContain("show takes <source> <presentation>.");
    });
  });

  describe("what holds little or nothing", () => {
    it("lists by use, each never shown said so, and a slide's macros beside it", async () => {
      const used = capture();
      expect(await run(["ls", `annex=${annex}`, "--sort", "lastUsed"], used)).toBe(0);
      expect(used.stdout).toContain("Chants/Edited.pro  (never shown)\n");
      expect(used.stdout).toContain("Not read: Chants/Chords.pro");

      const lib = path.join(tmp, "macros");
      writeLibrary(lib, {
        "Chants/Macro.pro": {
          name: "Macro",
          groups: [
            { name: "Refrain", slides: [{ lines: ["Un"], macros: ["Louange"] }, { lines: [] }] },
            { name: "Vide", slides: [] },
          ],
        },
        "Chants/Empty.pro": { name: "Empty", groups: [] },
      });
      const shown = capture();
      // Named by its absolute path, it is headed as inside its source.
      expect(await run(["show", `lib=${lib}`, path.join(lib, "Chants", "Macro.pro")], shown)).toBe(0);
      expect(shown.stdout).toMatch(/^=== Chants\/Macro\.pro\n/);
      expect(shown.stdout).toContain("1 [Refrain] (Louange)\n    Un\n2 [Refrain]\n");
      const empty = capture();
      expect(await run(["show", `lib=${lib}`, "Chants/Empty.pro"], empty)).toBe(0);
      expect(empty.stdout).toMatch(/^=== Chants\/Empty\.pro\n.*\n0 slides\n$/);
    });

    it("lists, searches and checks an empty folder, each saying it found none", async () => {
      const empty = path.join(tmp, "empty");
      fs.mkdirSync(empty, { recursive: true });
      const listed = capture();
      expect(await run(["ls", `empty=${empty}`], listed)).toBe(0);
      expect(listed.stdout).toBe("0 presentations\n");
      const searched = capture();
      expect(await run(["ls", `empty=${empty}`, "--text", "agneau"], searched)).toBe(0);
      expect(searched.stdout).toBe("0 matches in 0 presentations searched\n");
      const checked = capture();
      expect(await run(["check", `empty=${empty}`], checked)).toBe(0);
      expect(checked.stdout).not.toContain("===");
    });
  });

  describe("dump", () => {
    it("writes every song as JSON and text, with an index that holds no words", async () => {
      const io = capture();
      expect(await run(["dump", `main=${main}`, "--out", path.join(tmp, "dump")], io)).toBe(0);
      const out = runFolder(path.join(tmp, "dump"));
      expect(io.stdout).toContain(`main: 4 songs written to ${out}`);
      const song = JSON.parse(fs.readFileSync(path.join(out, "songs", "Chants", "Edited.json"), "utf8"));
      expect(song).toMatchObject({ name: "Edited", id: EDITED, groups: [{ name: "Refrain", slides: [{ lines: ["Nouvelle ligne"] }] }] });
      expect(fs.readFileSync(path.join(out, "songs", "Chants", "Edited.txt"), "utf8")).toBe("[Refrain]\nNouvelle ligne\n");
      const index = fs.readFileSync(path.join(out, "index.json"), "utf8");
      expect(JSON.parse(index).songs).toHaveLength(4);
      expect(index).not.toContain("Nouvelle");
    });

    it("never writes into the .pro folder a workspace was made from, which it reads too", async () => {
      const before = fs.readdirSync(legacy, { recursive: true });
      const io = capture();
      expect(await run(["dump", `main=${main}`, "--out", path.join(legacy, "results")], io)).toBe(1);
      expect(io.stderr).toContain("is inside the workspace");
      expect(fs.readdirSync(legacy, { recursive: true })).toEqual(before);
    });

    it("needs --out, and says what it could not read and where that is listed", async () => {
      const neither = capture();
      expect(await run(["dump", `annex=${annex}`], neither)).toBe(2);
      expect(neither.stderr).toContain("dump needs --out.");

      const io = capture();
      expect(await run(["dump", `annex=${annex}`, "--out", path.join(tmp, "dump-annex")], io)).toBe(0);
      const index = path.join(runFolder(path.join(tmp, "dump-annex")), "index.json");
      expect(io.stdout).toContain(`annex: 1 not read; ${index} says which, and why`);
      expect(io.stdout).not.toContain("Ancienne");
      expect(JSON.parse(fs.readFileSync(index, "utf8")).source.failures).toEqual([{ file: "Chants/Chords.pro", reason: expect.stringContaining("This is a text file") }]);
      // A source with no label is called by its letter, not its folder's name, which may be a uuid.
      const unlabelled = capture();
      expect(await run(["dump", annex, "--out", path.join(tmp, "dump-unlabelled")], unlabelled)).toBe(0);
      expect(unlabelled.stdout).toContain("a: 1 not read;");
    });

    it("dates a ProPresenter 22 workspace from the folder --legacy names for it, and shows its progress at a terminal", async () => {
      const io = capture();
      io.interactive = true;
      expect(await run(["dump", `main=${main}`, "--legacy", `main=${annex}`, "--out", path.join(tmp, "dump-legacy")], io)).toBe(0);
      const index = JSON.parse(fs.readFileSync(path.join(runFolder(path.join(tmp, "dump-legacy")), "index.json"), "utf8"));
      expect(index.source.legacy).toBe(annex);
      // Redrawn in place under the workspace's label, and cleared once it is read.
      expect(io.stderr).toContain("\rReading main: 0 of 5");
      expect(io.stderr.endsWith("\r\x1b[K\n")).toBe(true);
    });

    it("keeps Libraries/ in a song's path where not every song is under it", async () => {
      const mixed = path.join(tmp, "mixed");
      writeLibrary(mixed, { "Chants/S.pro": spec("S", ["Ici"]), "Libraries/Chants/S.pro": spec("S", ["Là"]) });
      expect(await run(["dump", `mixed=${mixed}`, "--out", path.join(tmp, "dump-mixed")], capture())).toBe(0);
      const index = JSON.parse(fs.readFileSync(path.join(runFolder(path.join(tmp, "dump-mixed")), "index.json"), "utf8"));
      expect(index.songs.map((s: any) => s.file).sort()).toEqual(["Chants/S.pro", "Libraries/Chants/S.pro"]);
    });
  });

  describe("duplicates", () => {
    it("writes the songs saved more than once, prints counts and paths, and refuses a similarity out of range", async () => {
      const dupes = path.join(tmp, "dupes");
      const words = [["Que ton nom soit glorifié pour toujours"], ["Ton règne vienne et ta volonté soit faite"]];
      writeLibrary(dupes, {
        "Chants/Ton nom.pro": { name: "Ton nom", groups: [{ name: "Couplet", slides: words }] },
        "Chants/Ton nom (2).pro": { name: "Ton nom (2)", groups: [{ name: "Couplet", slides: [...words, ["Sur la terre comme au ciel"]] }] },
        "Chants/Autre.pro": spec("Autre", ["Rien à voir avec les autres chants"]),
      });
      const rules = path.join(tmp, "dupes-rules");
      fs.mkdirSync(rules);
      fs.writeFileSync(path.join(rules, "rules.json"), JSON.stringify({ version: 1, rules: [], exceptions: [] }));
      const out = path.join(tmp, "duplicates");
      const io = capture();
      expect(await run(["duplicates", `dupes=${dupes}`, "--out", out, "--rules-dir", rules], io)).toBe(0);
      const folder = runFolder(out);
      expect(io.stdout).toContain("dupes: 3 songs: 1 song saved more than once (0 exact, 1 with variants; 2 copies in all)");
      expect(io.stdout).toContain(`Text: ${path.join(folder, "duplicates.txt")}`);
      expect(io.stdout).toContain("No presentation playlists found");
      expect(io.stdout).not.toContain("glorifié");
      expect(tree(folder)).toEqual(["duplicates.json", "duplicates.txt"]);
      expect(fs.readFileSync(path.join(folder, "duplicates.txt"), "utf8")).toContain("reworded: Couplet");

      const strict = capture();
      expect(await run(["duplicates", `dupes=${dupes}`, "--out", out, "--rules-dir", rules, "--min-similarity", "0.95", "--json"], strict)).toBe(0);
      expect(JSON.parse(strict.stdout).summary).toMatchObject({ sets: 0 });
      for (const argv of [["duplicates", `dupes=${dupes}`], ["duplicates", `dupes=${dupes}`, "--out", out, "--min-similarity", "2"], ["duplicates", "--out", out]]) {
        expect(await run(argv, capture()), argv.join(" ")).toBe(2);
      }
    });
  });

  describe("sources", () => {
    it("lists the ProPresenter 22 workspaces, the ProPresenter 7 folders and Documents, and which is active", async () => {
      const folders = path.join(tmp, "LocalWorkspaces");
      const recorded = [
        { name: "Old", path: legacy, active: true },
        { name: "Gone", path: path.join(tmp, "gone"), active: false },
      ];
      const found = await discover({ workspaces: registry, folders, documents: path.join(tmp, "nowhere"), recorded });
      expect(found).toMatchObject({ active: main, folders: [legacy] });
      expect(found).not.toHaveProperty("documents");
      expect(found.workspaces).toEqual([
        expect.objectContaining({ root: main, active: true, cloud: true, present: true, copiedFrom: legacy }),
      ]);
      const text = foundText(found);
      expect(text).toContain(`* ProPresenter: ${main} (Cloud, schema 22.9.0, active)`);
      expect(text).toContain(`made from ${legacy}`);
      // What ProPresenter 20 or 21 recorded is listed, and said to be stale beside a registry.
      expect(text).toContain("from before the upgrade to 22 and no longer read");
      expect(text).toContain(`* Old: ${legacy}\n`);
      expect(text).toContain(`Gone: ${path.join(tmp, "gone")} (missing)`);
      expect(await activeWorkspace(registry, recorded)).toBe(main);
      await expect(activeWorkspace(path.join(tmp, "nowhere"), [])).rejects.toThrow("no active workspace");
      // With no ProPresenter 22 workspace, "active" is the one ProPresenter 20 or 21 records, as the default is.
      expect(await activeWorkspace(path.join(tmp, "nowhere"), recorded)).toBe(path.resolve(legacy));
      const older = await discover({ workspaces: path.join(tmp, "nowhere"), folders, documents: path.join(tmp, "nowhere"), recorded });
      expect(older.active).toBe(path.resolve(legacy));
      expect(foundText(older)).toContain(`Active: ${path.resolve(legacy)} (use it as the source "active")`);
      expect(foundText(older)).not.toContain("no longer read");
      // One it records whose folder has gone is no answer.
      await expect(activeWorkspace(path.join(tmp, "nowhere"), [{ name: "Gone", path: path.join(tmp, "gone"), active: true }])).rejects.toThrow(
        "records none whose folder is still there"
      );
      // It only reads: there is nothing to write to `--out`.
      const out = capture();
      expect(await run(["sources", "--out", tmp], out)).toBe(2);
      expect(out.stderr).toContain("sources takes no --out.");
    });
  });

  describe("usage", () => {
    it("explains itself, and refuses what it cannot do", async () => {
      const help = capture();
      expect(await run(["--help"], help)).toBe(0);
      expect(help.stdout).toContain("Usage: presenter-garage");
      const one = capture();
      expect(await run(["ls", "--help"], one)).toBe(0);
      // Made from the operation: its description, and an option for each of its fields.
      expect(one.stdout).toContain("Usage: presenter-garage ls <source> [options]");
      expect(one.stdout).toMatch(/--not-used-since <text> +ISO date/);
      expect(one.stdout).toMatch(/--sort <name\|lastUsed>/);
      for (const argv of [
        [],
        ["frobnicate"],
        ["compare", annex],
        ["compare", annex, main],
        ["compare", `x=${annex}`, `x=${main}`, "--out", tmp],
        ["compare", `annex=${annex}`, `Annex=${main}`, "--out", tmp],
        ["compare", `annex=${annex}`, `main=${main}`, "--out", tmp, "--prefer", "neither"],
        ["ls", `annex=${annex}`, "--sort", "size"],
        ["show", `annex=${annex}`, "Chants/Same.pro", "--query", "x"],
        ["--nope"],
      ]) {
        const io = capture();
        expect(await run(argv, io), argv.join(" ")).toBe(2);
      }
      // Each refusal says what to put right, by the names the person wrote.
      const said = async (argv: string[]) => {
        const io = capture();
        await run(argv, io);
        return io.stderr.split("\n")[0];
      };
      expect(await said(["compare", `annex=${annex}`, `main=${main}`, "--out", tmp, "--prefer", "neither"])).toBe("--prefer takes annex or main, the labels given, not neither.");
      expect(await said(["compare", annex, main, "--out", tmp, "--prefer", "neither"])).toBe("--prefer takes a or b, the labels given, not neither.");
      expect(await said(["ls", `annex=${annex}`, "--sort", "size"])).toMatch(/^--sort: /);
      expect(await said(["show", `annex=${annex}`, "Chants/Same.pro", "--query", "x"])).toBe("show takes no --query.");
      expect(await said(["duplicates", `annex=${annex}`])).toBe("duplicates needs --out.");
      const missing = capture();
      expect(await run(["dump", `x=${path.join(tmp, "missing")}`, "--out", tmp, "--json"], missing)).toBe(1);
      expect(JSON.parse(missing.stderr)).toEqual({ error: `Workspace not found: ${path.join(tmp, "missing")}` });
      const file = path.join(tmp, "a-file");
      fs.writeFileSync(file, "");
      const notFolder = capture();
      expect(await run(["dump", `annex=${annex}`, "--out", file], notFolder)).toBe(1);
      expect(notFolder.stderr).toContain("is not a folder");
      const underFile = capture();
      expect(await run(["dump", `annex=${annex}`, "--out", path.join(file, "results")], underFile)).toBe(1);
      expect(underFile.stderr).toContain("is not a folder");
    });

    it("has no command that applies a plan: guard 3 is never a flag", () => {
      for (const command of COMMANDS) expect(command.operation.touches, command.name).not.toBe("applies");
      expect(COMMANDS.filter((c) => c.operation.touches === "plans").map((c) => c.name)).toEqual(["plan-sync"]);
    });
  });
});
