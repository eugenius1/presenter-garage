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
 * The command end to end, over a folder of `.pro` files ("office") and a
 * ProPresenter 22 workspace ("stage") built for the test, with the folder of
 * files the workspace was made from beside it for its older edit dates.
 * Home is a temporary folder, so no run reads the rules a developer keeps in
 * Documents/PresenterGarage.
 */

const VERSE = { name: "Couplet 1", slides: [["Que ton nom soit glorifié"], ["Pour toujours"]] };
const LAMB = "aaaaaaaa-0000-4000-8000-000000000001";
const EDITED = "bbbbbbbb-0000-4000-8000-000000000002";
const ONLY_STAGE = "cccccccc-0000-4000-8000-000000000003";

const spec = (name: string, lines: string[], extra: Partial<SongSpec> = {}): SongSpec => ({
  name,
  groups: [{ name: "Refrain", slides: [lines] }],
  ...extra,
});

let tmp: string;
let office: string;
let stage: string;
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
    office = path.join(tmp, "office");
    registry = path.join(tmp, "Workspaces");
    stage = path.join(registry, "ebcb5c83-0000-4000-8000-000000000000");
    legacy = path.join(tmp, "LocalWorkspaces", "ProPresenter");

    writeLibrary(office, {
      // The underscore is how one machine writes an apostrophe in a file name.
      "Chants/Gloire a l_Agneau.pro": spec("Gloire a l_Agneau", ["Digne est l'Agneau", "</script><b>pas du HTML</b>"], {
        uuid: LAMB,
        modified: "2026-11-10T09:00:00Z",
      }),
      "Chants/Same.pro": { name: "Same", groups: [VERSE], modified: "2025-05-05T00:00:00Z" },
      "Chants/Edited.pro": spec("Edited", ["Ancienne ligne"], { uuid: EDITED, modified: "2026-10-01T00:00:00Z" }),
      "Chants/Only office.pro": spec("Only office", ["Seulement ici"]),
    });
    fs.writeFileSync(path.join(office, "Chants", "Chords.pro"), "{title: Not a presentation}\n");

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
      "Libraries/Chants/Only stage.pro": spec("Only stage", ["Seulement là"], { uuid: ONLY_STAGE, modified: "2026-11-12T00:00:00Z" }),
    });
    writeWorkspace(stage, {
      "Chants/Gloire a l'Agneau": { spec: spec("Gloire a l'Agneau", ["Digne est l'Agneau de Dieu"], { uuid: LAMB }) },
      "Chants/Same": { spec: { name: "Same", groups: [VERSE] } },
      "Chants/Edited": { spec: spec("Edited", ["Nouvelle ligne"], { uuid: EDITED }), editedAt: "2026-11-15T13:55:23Z", peer: "42" },
      "Chants/Only stage": { spec: spec("Only stage", ["Seulement là"], { uuid: ONLY_STAGE }) },
    });
    // A Cloud document listed but not downloaded to this computer.
    putDocument(stage, "Presentation", "Chants/Not here", null);
    writeRegistry(registry, stage, legacy);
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
      store = listing(path.join(stage, "DocumentStore"));
      io = capture();
      expect(await run(["compare", `office=${office}`, `stage=${stage}`, "--out", path.join(tmp, "out"), "--prefer", "stage"], io)).toBe(0);
      out = runFolder(path.join(tmp, "out"));
    });

    it("prints a summary of counts and paths, and no lyrics", () => {
      expect(io.stdout).toContain("office: 4 songs, 1 unreadable · stage: 4 songs, 1 unreadable");
      expect(io.stdout).toContain("Matched 3 songs (by ID 2, by name 1, by words 0)");
      expect(io.stdout).toContain("Only in office: 1 · only in stage: 1");
      // What could not be read is said, and where the list of it is, with why.
      expect(io.stdout).toContain(`office: 1 not read; ${path.join(out, "compare.json")} says which, and why`);
      expect(io.stdout).toContain(`stage: 1 not read; ${path.join(out, "compare.json")} says which, and why`);
      const json = JSON.parse(fs.readFileSync(path.join(out, "compare.json"), "utf8"));
      expect(json.a.failures).toEqual([{ file: "Chants/Chords.pro", reason: expect.stringContaining("This is a text file") }]);
      expect(json.b.failures).toEqual([expect.objectContaining({ reason: expect.stringContaining("not downloaded to this computer yet") })]);
      expect(io.stdout).not.toMatch(/Digne|Seulement|ligne/);
      expect(io.stdout).toContain(`Folder: ${out}`);
      expect(path.basename(out)).toMatch(/^compare-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\dZ$/);
    });

    it("leaves the workspace as it found it", () => {
      expect(listing(path.join(stage, "DocumentStore"))).toEqual(store);
    });

    it("dates each side as well as it can be, and says which edited later", () => {
      const json = JSON.parse(fs.readFileSync(path.join(out, "compare.json"), "utf8"));
      const pair = (name: string) => json.pairs.find((p: any) => (p.a ?? p.b).name === name);

      const lamb = pair("Gloire a l_Agneau");
      // The underscore is the apostrophe, so this is no rename.
      // office's file says 10 Nov, but a .pro file's date moves whenever the song is shown: it decides nothing.
      expect(lamb).toMatchObject({ bucket: "different", matchedBy: "id", content: "different", later: "unknown" });
      // Untouched since the upgrade: dated by the file it was made from, found through the registry, for showing.
      expect(lamb.b.edited).toEqual({ at: "2026-01-01T00:00:00.000Z", source: "beforeUpgrade", notAfter: "2026-11-07T16:50:47.000Z" });
      expect(lamb.proposed).toEqual({ pick: "b", reason: "no edit dates since the upgrade to tell them apart; stage is the base" });

      // Edited since the upgrade in stage, but office has only a file's date to set against it.
      const edited = pair("Edited");
      expect(edited.b.edited).toEqual({ at: "2026-11-15T13:55:23.000Z", source: "history", peer: "42" });
      expect(edited).toMatchObject({ bucket: "different", later: "unknown", proposed: { pick: "b" } });

      expect(pair("Same")).toMatchObject({ bucket: "identical", matchedBy: "name" });
      // Not dated by a file whose uuid or date says it is not the one the song was made from.
      const upgrade = { source: "none", notAfter: "2026-11-07T16:50:47.000Z" };
      expect(pair("Same").b.edited).toEqual(upgrade);
      expect(pair("Only stage").b.edited).toEqual(upgrade);
      expect(json.b).toMatchObject({ kind: "database", upgradedAt: "2026-11-07T16:50:47.000Z", legacy });
      // No words in the data an agent reads.
      expect(JSON.stringify(json)).not.toMatch(/Digne|Seulement|ligne/);
    });

    it("writes each pair's two text views under one name, for git diff", () => {
      expect(fs.readFileSync(path.join(out, "text", "office", "Chants", "Gloire a l_Agneau.txt"), "utf8")).toBe(
        "[Refrain]\nDigne est l'Agneau\n</script><b>pas du HTML</b>\n"
      );
      expect(fs.readFileSync(path.join(out, "text", "stage", "Chants", "Gloire a l_Agneau.txt"), "utf8")).toBe(
        "[Refrain]\nDigne est l'Agneau de Dieu\n"
      );
      expect(fs.existsSync(path.join(out, "text", "stage", "Chants", "Only stage.txt"))).toBe(true);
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
      fs.writeFileSync(path.join(out, "text", "office", "notes.txt"), "mine too");
      const before = tree(parent);
      const again = capture();
      expect(await run(["compare", `office=${office}`, `stage=${stage}`, "--out", parent, "--prefer", "stage", "--json"], again)).toBe(0);
      const next = JSON.parse(again.stdout).out;
      expect(path.dirname(next)).toBe(parent);
      expect(next).not.toBe(out);
      expect(tree(parent).filter((f) => !f.startsWith(path.basename(next)))).toEqual(before);
      expect(fs.readFileSync(path.join(parent, "notes.txt"), "utf8")).toBe("mine");
      expect(tree(next)).toEqual(tree(out).filter((f) => f !== "text/office/notes.txt"));
    });

    it("lists what the workspace that is not the base has to offer, and what decided each, without lyrics", async () => {
      expect(io.stdout).toContain("office has something the ranking prefers in 0 songs");
      expect(io.stdout).toContain("Differences decided by rule breaks: tier 1 0, tier 2 0, tier 3 0; by edit date 0; stage by default 2; kept for you 0");
      const offers = capture();
      // stage as the one brought in: what it has the ranking prefers, by the base and nothing else, is not an offer.
      expect(await run(["compare", `office=${office}`, `stage=${stage}`, "--out", path.join(tmp, "out-offers"), "--offers", "--prefer", "office"], offers)).toBe(0);
      expect(offers.stdout).toContain("\nstage has nothing the ranking prefers.\n");
      expect(offers.stdout).not.toMatch(/Digne|Seulement|ligne/);
      const html = fs.readFileSync(path.join(runFolder(path.join(tmp, "out-offers")), "report.html"), "utf8");
      expect(html).toContain('"offersOnly":true');
    });

    it("answers in JSON for an agent", async () => {
      const json = capture();
      expect(await run(["compare", `office=${office}`, `stage=${stage}`, "--out", path.join(tmp, "out-json"), "--prefer", "stage", "--json"], json)).toBe(0);
      const parsed = JSON.parse(json.stdout);
      expect(parsed.summary.buckets).toMatchObject({ identical: 1, different: 2, renamed: 0, onlyA: 1, onlyB: 1 });
      expect(parsed.files.report).toBe(path.join(runFolder(path.join(tmp, "out-json")), "report.html"));
      expect(json.stdout).not.toMatch(/Digne|Seulement|ligne/);
    });
  });

  describe("ls and show", () => {
    it("lists the presentations, finds their words, and with --out writes the list whole", async () => {
      const io = capture();
      expect(await run(["ls", `office=${office}`], io)).toBe(0);
      expect(io.stdout).toBe(
        ["Chants/Chords.pro", "Chants/Edited.pro", "Chants/Gloire a l_Agneau.pro", "Chants/Only office.pro", "Chants/Same.pro", "5 presentations", ""].join("\n")
      );

      const found = capture();
      expect(await run(["ls", `office=${office}`, "--text", "agneau"], found)).toBe(0);
      expect(found.stdout).toContain("Chants/Gloire a l_Agneau.pro: slide 1 [Refrain]: Digne est l'Agneau\n1 match in 5 presentations searched");
      expect(found.stdout).toContain("Not read: Chants/Chords.pro");

      // Every one, never a page of them: the command line pages nothing.
      const json = capture();
      expect(await run(["ls", `stage=${stage}`, "--json"], json)).toBe(0);
      const listed = JSON.parse(json.stdout);
      expect(listed.presentations).toHaveLength(5);
      expect(listed).not.toHaveProperty("page");

      const whole = capture();
      expect(await run(["ls", `office=${office}`, "--out", path.join(tmp, "ls")], whole)).toBe(0);
      const file = path.join(runFolder(path.join(tmp, "ls")), "list_presentations.json");
      expect(whole.stdout).toBe(`5 presentations written to ${file}\n`);
      expect(JSON.parse(fs.readFileSync(file, "utf8")).presentations).toHaveLength(5);
    });

    it("reads a presentation's slides, and a ProPresenter 22 one's revisions", async () => {
      const io = capture();
      expect(await run(["show", `office=${office}`, "Chants/Edited.pro"], io)).toBe(0);
      expect(io.stdout).toBe(["=== Chants/Edited.pro", "last edited 2026-10-01T00:00:00.000Z · last shown never", "1 [Refrain]", "    Ancienne ligne", "1 slide", ""].join("\n"));

      const revisions = capture();
      expect(await run(["show", `stage=${stage}`, "Chants/Edited.pro", "--revisions"], revisions)).toBe(0);
      expect(revisions.stdout).toMatch(/^=== Libraries\/Chants\/Edited\.pro\n/);
      expect(revisions.stdout).toMatch(/by otherComputer, \d+ changes?/);
      expect(revisions.stdout).not.toContain("Nouvelle");

      const missing = capture();
      expect(await run(["show", `office=${office}`], missing)).toBe(2);
      expect(missing.stderr).toContain("show takes <source> <presentation>.");
    });
  });

  describe("dump", () => {
    it("writes every song as JSON and text, with an index that holds no words", async () => {
      const io = capture();
      expect(await run(["dump", `stage=${stage}`, "--out", path.join(tmp, "dump")], io)).toBe(0);
      const out = runFolder(path.join(tmp, "dump"));
      expect(io.stdout).toContain(`stage: 4 songs written to ${out}`);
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
      expect(await run(["dump", `stage=${stage}`, "--out", path.join(legacy, "results")], io)).toBe(1);
      expect(io.stderr).toContain("is inside the workspace");
      expect(fs.readdirSync(legacy, { recursive: true })).toEqual(before);
    });

    it("needs --out, and says what it could not read and where that is listed", async () => {
      const neither = capture();
      expect(await run(["dump", `office=${office}`], neither)).toBe(2);
      expect(neither.stderr).toContain("dump needs --out.");

      const io = capture();
      expect(await run(["dump", `office=${office}`, "--out", path.join(tmp, "dump-office")], io)).toBe(0);
      const index = path.join(runFolder(path.join(tmp, "dump-office")), "index.json");
      expect(io.stdout).toContain(`office: 1 not read; ${index} says which, and why`);
      expect(io.stdout).not.toContain("Ancienne");
      expect(JSON.parse(fs.readFileSync(index, "utf8")).source.failures).toEqual([{ file: "Chants/Chords.pro", reason: expect.stringContaining("This is a text file") }]);
      // A source with no label is called by its letter, not its folder's name, which may be a uuid.
      const unlabelled = capture();
      expect(await run(["dump", office, "--out", path.join(tmp, "dump-unlabelled")], unlabelled)).toBe(0);
      expect(unlabelled.stdout).toContain("a: 1 not read;");
    });

    it("dates a ProPresenter 22 workspace from the folder --legacy names for it, and shows its progress at a terminal", async () => {
      const io = capture();
      io.interactive = true;
      expect(await run(["dump", `stage=${stage}`, "--legacy", `stage=${office}`, "--out", path.join(tmp, "dump-legacy")], io)).toBe(0);
      const index = JSON.parse(fs.readFileSync(path.join(runFolder(path.join(tmp, "dump-legacy")), "index.json"), "utf8"));
      expect(index.source.legacy).toBe(office);
      // Redrawn in place under the workspace's label, and cleared once it is read.
      expect(io.stderr).toContain("\rReading stage: 0 of 5");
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
      const found = await discover({ workspaces: registry, folders, documents: path.join(tmp, "nowhere") });
      expect(found).toMatchObject({ active: stage, folders: [legacy], documents: undefined });
      expect(found.workspaces).toEqual([
        expect.objectContaining({ root: stage, active: true, cloud: true, present: true, copiedFrom: legacy }),
      ]);
      const text = foundText(found);
      expect(text).toContain(`* ProPresenter: ${stage} (Cloud, schema 22.9.0, active)`);
      expect(text).toContain(`made from ${legacy}`);
      expect(await activeWorkspace(registry)).toBe(stage);
      await expect(activeWorkspace(path.join(tmp, "nowhere"))).rejects.toThrow("no active workspace");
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
        ["compare", office],
        ["compare", office, stage],
        ["compare", `x=${office}`, `x=${stage}`, "--out", tmp],
        ["compare", `office=${office}`, `Office=${stage}`, "--out", tmp],
        ["compare", `office=${office}`, `stage=${stage}`, "--out", tmp, "--prefer", "neither"],
        ["ls", `office=${office}`, "--sort", "size"],
        ["show", `office=${office}`, "Chants/Same.pro", "--query", "x"],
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
      expect(await said(["compare", `office=${office}`, `stage=${stage}`, "--out", tmp, "--prefer", "neither"])).toBe("--prefer takes office or stage, the labels given, not neither.");
      expect(await said(["compare", office, stage, "--out", tmp, "--prefer", "neither"])).toBe("--prefer takes a or b, the labels given, not neither.");
      expect(await said(["ls", `office=${office}`, "--sort", "size"])).toMatch(/^--sort: /);
      expect(await said(["show", `office=${office}`, "Chants/Same.pro", "--query", "x"])).toBe("show takes no --query.");
      expect(await said(["duplicates", `office=${office}`])).toBe("duplicates needs --out.");
      const missing = capture();
      expect(await run(["dump", `x=${path.join(tmp, "missing")}`, "--out", tmp, "--json"], missing)).toBe(1);
      expect(JSON.parse(missing.stderr)).toEqual({ error: `Workspace not found: ${path.join(tmp, "missing")}` });
      const file = path.join(tmp, "a-file");
      fs.writeFileSync(file, "");
      const notFolder = capture();
      expect(await run(["dump", `office=${office}`, "--out", file], notFolder)).toBe(1);
      expect(notFolder.stderr).toContain("is not a folder");
      const underFile = capture();
      expect(await run(["dump", `office=${office}`, "--out", path.join(file, "results")], underFile)).toBe(1);
      expect(underFile.stderr).toContain("is not a folder");
    });

    it("has no command that applies a plan: guard 3 is never a flag", () => {
      for (const command of COMMANDS) expect(command.operation.touches, command.name).not.toBe("applies");
      expect(COMMANDS.filter((c) => c.operation.touches === "plans").map((c) => c.name)).toEqual(["plan-sync"]);
    });
  });
});
