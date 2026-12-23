import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openPresentation } from "@presenter-garage/core/lib/presentation";
import type { RuleSet } from "@presenter-garage/core/lib/rules";
import { againstKept, findDuplicates, lyricWords, markersOf, type DuplicateSet } from "../commands/duplicates";
import { writeDuplicates } from "../commands/output";
import { songOf, type Edited, type Song } from "../commands/song";
import { readSource } from "../commands/source";
import { playlistUses, readPresentationPlaylists, type Playlist } from "../playlists";
import { proFile, sqlite, writeLibrary, writePlaylists, writeWorkspace, type SongSpec } from "./songs";

/**
 * The duplicate finder: which songs are one song saved more than once, told
 * apart as exact copies or variants, and which playlists play each copy.
 */

const V1 = { name: "Verse 1", slides: [["Amazing grace how sweet the sound", "That saved a wretch like me"], ["I once was lost but now am found", "Was blind but now I see"]] };
const V2 = { name: "Verse 2", slides: [["Twas grace that taught my heart to fear", "And grace my fears relieved"], ["How precious did that grace appear", "The hour I first believed"]] };
const V3 = { name: "Verse 3", slides: [["Through many dangers toils and snares", "I have already come"], ["Tis grace has brought me safe thus far", "And grace will lead me home"]] };
const CHORUS = { name: "Chorus", slides: [["My chains are gone I've been set free", "My God my Saviour has ransomed me"]] };

function song(spec: SongSpec, file = `Songs/${spec.name}.pro`, edited: Edited = { source: "none" }): Song {
  const opened = openPresentation(proFile(spec));
  if (opened.problem) throw new Error(opened.problem);
  return songOf(file, opened.raw, opened.doc, edited);
}

const names = (set: DuplicateSet) => set.copies.map((c) => [c.name, c.likeness]);

describe("the words compared", () => {
  it("set aside accents, case, punctuation, spacing and _ written for '", () => {
    expect(lyricWords("  Gloire à l’Agneau, ALLÉLUIA ! ")).toEqual(lyricWords("gloire a l_agneau alleluia"));
    expect(lyricWords("Que ton nom")).not.toEqual(lyricWords("Que son nom"));
  });

  it("set aside the team's line markers wherever its rules look for them", () => {
    const rules: RuleSet = {
      version: 1,
      rules: [
        { id: "repeat", check: "line-marker", tier: 2, markers: ["x{n}", "(bis)"] },
        { id: "start", check: "line-marker", tier: 3, markers: ["F:"], at: "start" },
      ],
      exceptions: [],
    };
    const markers = markersOf(rules);
    expect(lyricWords("Gloire à Dieu x2", markers)).toEqual(["gloire", "a", "dieu"]);
    expect(lyricWords("Gloire à Dieu (bis).", markers)).toEqual(["gloire", "a", "dieu"]);
    expect(lyricWords("F: Gloire à Dieu", markers)).toEqual(["gloire", "a", "dieu"]);
    // Inside a word is not a marker.
    expect(lyricWords("six2 Dieu", markers)).toEqual(["six2", "dieu"]);
    expect(markersOf(undefined)).toEqual([]);
  });
});

describe("finding the copies", () => {
  const amazing = song({ name: "Amazing Grace", groups: [V1, CHORUS, V2] });

  it("describes a set against the copy kept, as against its reference, the kept one first", () => {
    const longer = song({ name: "Amazing Grace 2", groups: [V1, CHORUS, V2, V3] }, "Songs/Amazing Grace 2.pro");
    const same = song({ name: "Amazing Grace (copy)", groups: [V1, CHORUS, V2] }, "Songs/Amazing Grace (copy).pro");
    const songs = [amazing, longer, same];
    const [set] = findDuplicates(songs).sets;
    const copies = againstKept(set, songs, "Songs/Amazing Grace 2.pro");
    expect(copies[0]).toMatchObject({ file: "Songs/Amazing Grace 2.pro", likeness: "reference" });
    expect(copies.slice(1).map((c) => c.likeness)).toEqual(["variant", "variant"]);
    // What the kept copy has and these have not, from the kept copy's side.
    expect(copies.find((c) => c.file === "Songs/Amazing Grace.pro")!.groupDifferences).toMatchObject({ extra: [], missing: ["Verse 3"] });
    expect(copies.find((c) => c.file === "Songs/Amazing Grace.pro")!.lines).toEqual({ extra: [], missing: expect.arrayContaining(["Through many dangers toils and snares"]) });
  });

  it("sets apart a copy identical on screen from one with the same words written differently", () => {
    const same = song({ name: "Amazing Grace (copy)", groups: [V1, CHORUS, V2] });
    const respelt = song({
      name: "Amazing grâce",
      groups: [
        // Punctuation, case and accents, one line broken in two, and a group renamed.
        { name: "Couplet 1", slides: [["Amazing grâce, how sweet the sound,", "that saved a wretch", "like me"], V1.slides[1]] },
        CHORUS,
        V2,
      ],
    });
    const { sets, summary } = findDuplicates([amazing, same, respelt, song({ name: "Other", groups: [V3] })]);
    expect(sets).toHaveLength(1);
    expect(sets[0].kind).toBe("exact");
    expect(sets[0].copies.map((c) => c.likeness).sort()).toEqual(["identical", "reference", "sameWords"]);
    const copy = sets[0].copies.find((c) => c.likeness === "sameWords")!;
    expect(copy.name).toBe("Amazing grâce");
    expect(copy.similarity).toBe(1);
    expect(copy.differs).toEqual(["spelling", "lineBreaks", "groupNames"]);
    expect(summary).toEqual({ songs: 4, withoutWords: 0, sets: 1, exact: 1, variants: 0, copies: 3 });
  });

  it("says when the same slides are split between the groups differently", () => {
    const moved = song({
      name: "Moved",
      groups: [{ name: "Verse 1", slides: [V1.slides[0]] }, { name: "Chorus", slides: [V1.slides[1], ...CHORUS.slides] }, V2],
    });
    const [set] = findDuplicates([amazing, moved]).sets;
    expect(set.kind).toBe("exact");
    expect(set.copies[1].differs).toEqual(["groupBreaks"]);
  });

  it("reports a copy with an extra verse as a variant, with the verse and its lines", () => {
    const longer = song({ name: "Amazing Grace long", groups: [V1, CHORUS, V2, V3] });
    const { sets } = findDuplicates([amazing, longer]);
    expect(sets).toHaveLength(1);
    expect(sets[0].kind).toBe("variants");
    const reference = sets[0].copies[0];
    expect(reference.likeness).toBe("reference");
    const other = sets[0].copies[1];
    expect(other.likeness).toBe("variant");
    expect(other.similarity).toBeGreaterThan(0.7);
    expect(other.similarity).toBeLessThan(1);
    // Whichever is the reference, the verse is on the long one's side.
    const long = reference.name === "Amazing Grace long" ? "missing" : "extra";
    expect(other.groupDifferences).toEqual({ extra: [], missing: [], changed: [], order: false, [long]: ["Verse 3"] });
    expect(other.lines?.[long]).toEqual([...V3.slides[0], ...V3.slides[1]]);
  });

  it("says when a variant's group is reworded, and when the groups come in another order", () => {
    const reworded = song({
      name: "Reworded",
      groups: [{ name: "Verse 1", slides: [["Amazing grace how sweet the sound", "That saved a soul like me"], V1.slides[1]] }, CHORUS, V2],
    });
    const reordered = song({ name: "Reordered", groups: [CHORUS, V1, V2] });
    const { sets } = findDuplicates([amazing, reworded, reordered]);
    expect(sets).toHaveLength(1);
    const byName = Object.fromEntries(sets[0].copies.map((c) => [c.name, c]));
    expect(sets[0].copies[0].name).toBe("Amazing Grace");
    expect(byName.Reworded.likeness).toBe("variant");
    expect(byName.Reworded.groupDifferences).toEqual({ extra: [], missing: [], changed: ["Verse 1"], order: false });
    expect(byName.Reworded.lines).toEqual({ extra: ["That saved a soul like me"], missing: ["That saved a wretch like me"] });
    expect(byName.Reordered.likeness).toBe("reordered");
    expect(byName.Reordered.groupDifferences).toEqual({ extra: [], missing: [], changed: [], order: true });
  });

  it("reads a chorus dropped from a song that repeats it as no change of order", () => {
    const repeated = song({ name: "Repeated", groups: [V1, CHORUS, V2, CHORUS, V3] });
    const dropped = song({ name: "Dropped", groups: [V1, V2, CHORUS, V3] });
    const [set] = findDuplicates([repeated, dropped]).sets;
    const other = set.copies[1];
    expect(other.groupDifferences?.order).toBe(false);
    expect([...(other.groupDifferences?.extra ?? []), ...(other.groupDifferences?.missing ?? [])]).toEqual(["Chorus"]);
  });

  it("does not group two songs that share a chorus line", () => {
    const shared = "My chains are gone I've been set free";
    const one = song({ name: "One", groups: [V1, { name: "Chorus", slides: [[shared, "Hallelujah to the King"]] }] });
    const two = song({
      name: "Two",
      groups: [
        { name: "Verse", slides: [["When the night is falling", "And the day is done"], ["I will lift my eyes up", "To the risen Son"]] },
        { name: "Chorus", slides: [[shared, "Forever I will sing"]] },
      ],
    });
    expect(findDuplicates([one, two]).sets).toEqual([]);
  });

  it("sets aside markers, so a line sung twice marked x2 is the same line", () => {
    const marked = song({ name: "Marked", groups: [V1, { name: "Chorus", slides: [[`${CHORUS.slides[0][0]} x2`, CHORUS.slides[0][1]]] }, V2] });
    const rules: RuleSet = { version: 1, rules: [{ id: "r", check: "line-marker", tier: 1, markers: ["x{n}"] }], exceptions: [] };
    expect(findDuplicates([amazing, marked], { markers: markersOf(rules) }).sets[0].kind).toBe("exact");
    expect(findDuplicates([amazing, marked]).sets[0].kind).toBe("variants");
  });

  it("leaves out songs with no words, and keeps a chain of versions together", () => {
    const empty = song({ name: "Blank", groups: [{ name: "", slides: [[""]] }] });
    const empty2 = song({ name: "Blank 2", groups: [{ name: "", slides: [[""]] }] });
    const mid = song({ name: "Mid", groups: [V1, CHORUS, V2, V3] });
    const far = song({ name: "Far", groups: [CHORUS, V2, V3] });
    const { sets, summary } = findDuplicates([empty, empty2, amazing, mid, far], { minSimilarity: 0.7 });
    expect(summary.withoutWords).toBe(2);
    expect(sets).toHaveLength(1);
    expect(names(sets[0]).map(([n]) => n).sort()).toEqual(["Amazing Grace", "Far", "Mid"]);
    expect(sets[0].copies[0].name).toBe("Mid");
  });

  it("asks for more alikeness when told to", () => {
    const longer = song({ name: "Long", groups: [V1, CHORUS, V2, V3] });
    expect(findDuplicates([amazing, longer], { minSimilarity: 0.95 }).sets).toEqual([]);
  });
});

describe("which playlists play a song", () => {
  const playlists: Playlist[] = [
    {
      path: "Sunday",
      items: [
        { kind: "header", name: "Songs" },
        { kind: "presentation", name: "A", file: "/Users/me/Documents/ProPresenter/Libraries/Default/A.pro", arrangement: "Short" },
        { kind: "presentation", name: "A", file: "/Users/me/Documents/ProPresenter/Libraries/Default/A.pro" },
        // Held by a uuid the song does not name: counted, its arrangement not listed.
        { kind: "presentation", name: "A", file: "/Users/me/Documents/ProPresenter/Libraries/Default/A.pro", arrangement: "CCCCCCCC-0000-4000-8000-000000000003", unknownArrangement: true },
        // Recorded on Windows, on another computer.
        { kind: "presentation", name: "B", file: "C:\\Users\\Pat\\Documents\\ProPresenter\\Libraries\\Default\\B.pro" },
        { kind: "presentation", name: "Gone", file: "/Volumes/Old/Gone.pro" },
      ],
    },
    { path: "Archive / 2025", items: [{ kind: "presentation", name: "B", file: "/x/Libraries/Default/b.PRO" }] },
  ];

  it("matches an entry by the longest tail of its path a song has, wherever it was recorded", () => {
    const uses = playlistUses(playlists, ["Default/A.pro", "Default/B.pro", "Other/B.pro"]);
    expect(uses.get("Default/A.pro")).toEqual([{ playlist: "Sunday", entries: 3, arrangements: ["Short"] }]);
    expect(uses.get("Default/B.pro")).toEqual([
      { playlist: "Sunday", entries: 1 },
      { playlist: "Archive / 2025", entries: 1 },
    ]);
    expect(uses.has("Other/B.pro")).toBe(false);
    // Two paths a case-sensitive disk keeps apart each keep their own entries; a loose match names neither.
    const cased = playlistUses(
      [{ path: "P", items: [{ kind: "presentation", name: "g", file: "/x/Libraries/Default/Grace.pro" }, { kind: "presentation", name: "g", file: "/x/Default/GRACE.pro" }] }],
      ["Default/Grace.pro", "Default/grace.pro"]
    );
    expect(cased.get("Default/Grace.pro")).toEqual([{ playlist: "P", entries: 1 }]);
    expect(cased.has("Default/grace.pro")).toBe(false);
    expect([...uses.keys()]).not.toContain("Gone.pro");
  });
});

describe("written out", () => {
  let tmp: string;
  let show: string;

  beforeAll(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pg-dupes-")));
    show = path.join(tmp, "ProPresenter");
    writeLibrary(show, {
      "Libraries/Default/Amazing Grace.pro": { name: "Amazing Grace", groups: [V1, CHORUS, V2], modified: "2025-01-05T10:00:00Z" },
      "Libraries/Default/Amazing Grace 2.pro": { name: "Amazing Grace 2", groups: [V1, CHORUS, V2, V3], modified: "2026-03-01T10:00:00Z" },
      "Libraries/Default/Grace copy.pro": { name: "Grace copy", groups: [V1, CHORUS, V2] },
      "Libraries/Default/Other.pro": { name: "Other", groups: [{ name: "Verse", slides: [["Nothing like the others at all here"]] }] },
    });
    writePlaylists(show, {
      "Sunday 5 Jan": [{ path: "Libraries/Default/Amazing Grace.pro", recordedAt: show }, { path: "Libraries/Default/Other.pro" }],
      "Services / Easter": [
        { path: "Libraries/Default/Amazing Grace 2.pro", recordedAt: "/Users/someone/Documents/ProPresenter", absoluteOnly: true, arrangement: "Full" },
      ],
    });
  });

  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it("reads the presentation playlists, folders and all", async () => {
    const read = await readPresentationPlaylists(show);
    expect(read?.path).toBe(path.join(show, "Playlists", "Library"));
    expect(read?.playlists.map((p) => p.path)).toEqual(["Sunday 5 Jan", "Services / Easter"]);
    expect(await readPresentationPlaylists(path.join(show, "Libraries"))).toBeUndefined();
  });

  it("keeps each song's hash, of the bytes it was read from, only when asked", async () => {
    expect((await readSource({ label: "church", path: show })).hashes).toBeUndefined();
    const { songs, hashes } = await readSource({ label: "church", path: show }, { hashes: true });
    expect(hashes?.size).toBe(songs.length);
    const file = path.join(show, "Libraries", "Default", "Grace copy.pro");
    expect(hashes?.get("Default/Grace copy.pro")).toBe(createHash("sha256").update(fs.readFileSync(file)).digest("hex"));
  });

  it("writes duplicates.json and duplicates.txt, and answers with counts and paths", async () => {
    const before = fs.readdirSync(show, { recursive: true });
    const source = await readSource({ label: "church", path: show });
    const out = path.join(tmp, "out");
    const written = await writeDuplicates(out, source);
    expect(path.dirname(written.out)).toBe(out);
    expect(path.basename(written.out)).toMatch(/^duplicates-/);
    expect(written).toMatchObject({
      files: { json: path.join(written.out, "duplicates.json"), text: path.join(written.out, "duplicates.txt") },
      source: { songs: 4, notRead: 0 },
      summary: { songs: 4, sets: 1, exact: 0, variants: 1, copies: 3 },
      playlists: { file: "Playlists/Library", count: 2 },
    });
    expect(written).not.toHaveProperty("notes");
    expect(JSON.stringify(written)).not.toContain("wretch");

    const document = JSON.parse(fs.readFileSync(written.files.json, "utf8"));
    expect(document).toMatchObject({ format: "presenter-garage/duplicates", version: 1, minSimilarity: 0.5 });
    const [set] = document.sets;
    expect(set.copies.map((c: any) => [c.file, c.likeness])).toEqual([
      ["Default/Amazing Grace.pro", "reference"],
      ["Default/Grace copy.pro", "identical"],
      ["Default/Amazing Grace 2.pro", "variant"],
    ]);
    expect(set.copies[0]).toMatchObject({
      groups: 3,
      slides: 5,
      edited: { at: "2025-01-05T10:00:00.000Z", source: "file" },
      playlists: [{ playlist: "Sunday 5 Jan", entries: 1 }],
    });
    expect(set.copies[1].playlists).toEqual([]);
    expect(set.copies[2].playlists).toEqual([{ playlist: "Services / Easter", entries: 1, arrangements: ["Full"] }]);
    expect(set.copies[2].lines.extra).toContain("Through many dangers toils and snares");

    const text = fs.readFileSync(written.files.text, "utf8");
    expect(text).toContain("4 songs: 1 song saved more than once (0 exact, 1 with variants; 3 copies in all)");
    expect(text).toContain("Amazing Grace: 3 copies, with variants");
    expect(text).toContain("playlists: Services / Easter");
    expect(text).toContain("only here: Verse 3");
    expect(text).not.toContain("wretch");
    expect(fs.readdirSync(show, { recursive: true })).toEqual(before);
  });

  it("says so when the workspace has no playlists", async () => {
    const plain = path.join(tmp, "plain");
    writeLibrary(plain, { "A.pro": { name: "A", groups: [V1] }, "B.pro": { name: "B", groups: [V1] } });
    const written = await writeDuplicates(path.join(tmp, "out-plain"), await readSource({ label: "plain", path: plain }));
    expect(written.summary).toMatchObject({ sets: 1, exact: 1 });
    expect(written.playlists).toEqual({ count: 0 });
    expect(written.notes).toEqual(["No presentation playlists found in this workspace, so no copy lists any."]);
  });

  it.skipIf(!sqlite)("names each copy in a database by its path and uuid", async () => {
    const workspace = path.join(tmp, "Workspaces", "ebcb5c83-0000-4000-8000-000000000000");
    writeWorkspace(workspace, {
      "Default/Grace.pro": { spec: { name: "Grace", uuid: "AAAAAAAA-0000-4000-8000-000000000001", groups: [V1, CHORUS] } },
      "Default/Grace again.pro": { spec: { name: "Grace again", uuid: "AAAAAAAA-0000-4000-8000-000000000002", groups: [V1, CHORUS] } },
    });
    const written = await writeDuplicates(path.join(tmp, "out-ws"), await readSource({ label: "ws", path: workspace }));
    const document = JSON.parse(fs.readFileSync(written.files.json, "utf8"));
    expect(document.sets[0].copies.map((c: any) => [c.file, c.id])).toEqual([
      ["Default/Grace again.pro", "aaaaaaaa-0000-4000-8000-000000000002"],
      ["Default/Grace.pro", "aaaaaaaa-0000-4000-8000-000000000001"],
    ]);
    expect(fs.readFileSync(written.files.text, "utf8")).toContain("Default/Grace.pro [aaaaaaaa-0000-4000-8000-000000000001]");
  });
});
