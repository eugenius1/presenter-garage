import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ElicitRequestSchema, type ElicitRequest } from "@modelcontextprotocol/sdk/types.js";
import { writeLibrary, writePlaylists } from "@presenter-garage/node/__tests__/songs";
import { connect } from "./connect";

/**
 * The tools that write their results to a folder: what each leaves there,
 * that its answer is counts and paths without a lyric, and which folders it
 * refuses. The workspaces are built for the test, and every run names its
 * rules and where workspaces are looked for, so nothing on the computer
 * running the suite is read.
 */

const LYRIC = "Holy holy x3";
const RULES = {
  version: 1,
  rules: [{ id: "repeats", check: "line-marker", tier: 2, markers: ["x{n}"], means: "repeat" }],
  exceptions: [],
};

let tmp: string;
let church: string;
let other: string;
let team: string;
let session: Awaited<ReturnType<typeof connect>>;
const asked: ElicitRequest["params"][] = [];
let reply: "accept" | "decline" = "accept";

/** Every file under a folder, relative, sorted: what a run left behind. */
function listing(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return (fs.readdirSync(dir, { recursive: true }) as string[]).map((f) => f.split(path.sep).join("/")).sort();
}

const text = (file: string) => fs.readFileSync(file, "utf8");

/** The folder a call made inside `out`, from its answer, after checking that is where it is. */
function made(out: string, answer: { out: string }, tool: string): string {
  expect(path.dirname(answer.out)).toBe(out);
  expect(path.basename(answer.out)).toMatch(new RegExp(`^${tool}-\\d{4}-\\d\\d-\\d\\dT\\d\\d-\\d\\d-\\d\\dZ(-\\d+)?$`));
  return answer.out;
}

beforeAll(async () => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pg-out-")));
  church = path.join(tmp, "church");
  other = path.join(tmp, "other");
  team = path.join(tmp, "team");
  writeLibrary(church, {
    "Libraries/Songs/Holy.pro": { name: "Holy", groups: [{ name: "Verse", slides: [["One"], [LYRIC], ["Three"]] }] },
    "Libraries/Songs/Clean.pro": { name: "Clean", groups: [{ name: "Verse", slides: [["Words"]] }] },
  });
  writeLibrary(other, {
    "Libraries/Songs/Holy.pro": { name: "Holy", groups: [{ name: "Verse", slides: [["One"], ["Holy holy"], ["Three"]] }] },
    "Libraries/Songs/Elsewhere.pro": { name: "Elsewhere", groups: [{ name: "Verse", slides: [["Only there"]] }] },
  });
  fs.mkdirSync(team);
  fs.writeFileSync(path.join(team, "rules.json"), JSON.stringify(RULES));
  fs.symlinkSync(other, path.join(tmp, "linked"), "junction");
  session = await connect(
    church,
    {
      backupDir: path.join(tmp, "backups"),
      rulesDirs: [team],
      sources: { workspaces: path.join(tmp, "no-registry"), folders: path.join(tmp, "no-folders"), documents: church, recorded: [] },
      // Both named alike, as a Cloud workspace downloaded again is; the other as ProPresenter wrote it, through a link.
      registered: async () => ({
        workspaces: [
          { root: church, name: "Church", active: true, cloud: false, schemaVersion: "22.9.0" },
          { root: path.join(tmp, "linked"), name: "Church", active: false, cloud: true, schemaVersion: "22.9.0" },
        ],
      }),
    },
    { elicitation: { form: {} } }
  );
  session.client.setRequestHandler(ElicitRequestSchema, (request) => {
    asked.push(request.params);
    return { action: reply };
  });
});

afterAll(async () => {
  await session.client.close();
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe("export_workspace", () => {
  it("writes every song as JSON and text, and answers with counts and paths alone", async () => {
    const before = listing(church);
    const result = await session.call("export_workspace", { out: path.join(tmp, "dump") });
    expect(result.isError).toBe(false);
    expect(result.text).not.toContain("Holy holy");
    const out = made(path.join(tmp, "dump"), result.json(), "dump");
    expect(result.json()).toMatchObject({
      files: { index: path.join(out, "index.json"), songs: path.join(out, "songs") },
      source: { label: "church", root: church, kind: "folder", songs: 2, notRead: 0, truncated: false },
    });
    expect(listing(out)).toEqual(["index.json", "songs", "songs/Songs", "songs/Songs/Clean.json", "songs/Songs/Clean.txt", "songs/Songs/Holy.json", "songs/Songs/Holy.txt"]);
    expect(text(path.join(out, "songs", "Songs", "Holy.txt"))).toBe(`[Verse]\nOne\n\n${LYRIC}\n\nThree\n`);
    expect(text(path.join(out, "index.json"))).not.toContain("Holy holy");
    expect(listing(church)).toEqual(before);
  });
});

describe("check_presentations with out", () => {
  it("writes every break with its line, and answers with counts and paths alone", async () => {
    const result = await session.call("check_presentations", { out: path.join(tmp, "check"), lang: "en" });
    expect(result.isError).toBe(false);
    expect(result.text).not.toContain(LYRIC);
    const out = made(path.join(tmp, "check"), result.json(), "check");
    expect(result.json()).toMatchObject({
      files: { json: path.join(out, "check.json"), text: path.join(out, "check.txt") },
      source: { songs: 2 },
      rules: { json: path.join(team, "rules.json"), rules: 1 },
      breaks: { total: 1, byTier: [0, 1, 0], songs: 1, excepted: 0 },
    });
    const written = JSON.parse(text(path.join(out, "check.json")));
    // The same finding shape the answer without `out` gives.
    expect(written.files).toEqual([
      expect.objectContaining({
        path: "Libraries/Songs/Holy.pro",
        findings: [expect.objectContaining({ rule: "repeats", slideIndex: 1, text: LYRIC, message: 'Repeat marker "x3": sung 3 times' })],
      }),
    ]);
    expect(text(path.join(out, "check.txt"))).toContain(`>   ${LYRIC}`);
  });

  it("checks only the file or folder it is given, against the whole workspace's lists", async () => {
    const result = (await session.call("check_presentations", { out: path.join(tmp, "check-one"), path: "Libraries/Songs/Clean.pro" })).json();
    expect(result).toMatchObject({ source: { songs: 1 }, breaks: { total: 0 } });
    expect((await session.call("check_presentations", { out: path.join(tmp, "check-two"), path: "Playlists" })).isError).toBe(true);
  });
});

describe("compare_workspaces", () => {
  it("reads the other workspace only once the person approves, and writes the comparison", async () => {
    asked.length = 0;
    reply = "accept";
    const result = await session.call("compare_workspaces", { other, out: path.join(tmp, "compare") });
    expect(result.isError).toBe(false);
    const out = made(path.join(tmp, "compare"), result.json(), "compare");
    expect(asked).toHaveLength(1);
    expect(asked[0].message).toBe(
      `Read this workspace, to compare it with the one open now?\n\nChurch (Cloud workspace)\n${other}\n\nOpen now:\nChurch (local workspace)\n${church}\n\n` +
        `Nothing in either is changed. The comparison, lyrics included, is written to:\n${path.join(tmp, "compare")}`
    );
    expect(result.text).not.toMatch(/Holy holy|Only there/);
    expect(result.json()).toMatchObject({
      answer: "accept",
      summary: { matched: 1, buckets: { onlyA: 1, onlyB: 1 } },
      a: { label: "a", songs: 2 },
      b: { label: "b", songs: 2 },
      files: { report: path.join(out, "report.html"), text: { a: path.join(out, "text", "a"), b: path.join(out, "text", "b") } },
    });
    expect(listing(out)).toEqual(
      expect.arrayContaining(["compare.json", "report.html", "text/a/Songs/Holy.txt", "text/b/Songs/Holy.txt", "text/b/Songs/Elsewhere.txt"])
    );
  });

  it("reads and writes nothing when the person declines", async () => {
    reply = "decline";
    const out = path.join(tmp, "declined");
    expect((await session.call("compare_workspaces", { other, out })).json()).toEqual({ answer: "decline" });
    expect(fs.existsSync(out)).toBe(false);
    reply = "accept";
  });

  it("refuses labels the file system would take for one, and the open workspace itself, before asking", async () => {
    asked.length = 0;
    const out = path.join(tmp, "unasked");
    const same = await session.call("compare_workspaces", { other, out, labels: { open: "A", other: "a" } });
    expect(same.text).toContain("give each its own in `labels`");
    expect((await session.call("compare_workspaces", { other: church, out })).text).toContain("is the workspace open now");
    expect(asked).toHaveLength(0);
    expect(fs.existsSync(out)).toBe(false);
  });
});

describe("find_duplicates", () => {
  let dupes: string;
  let own: Awaited<ReturnType<typeof connect>>;
  const verse = [["Holy holy holy Lord God almighty"], ["Early in the morning our song shall rise to thee"]];

  beforeAll(async () => {
    dupes = path.join(tmp, "dupes");
    writeLibrary(dupes, {
      "Libraries/Songs/Holy.pro": { name: "Holy", groups: [{ name: "Verse", slides: [...verse, [LYRIC]] }] },
      // The team's marker set aside, it is the same song.
      "Libraries/Songs/Holy (1).pro": { name: "Holy (1)", groups: [{ name: "Verse", slides: [...verse, ["Holy holy"]] }] },
      "Libraries/Songs/Other.pro": { name: "Other", groups: [{ name: "Verse", slides: [["Nothing alike in this one at all"]] }] },
    });
    writePlaylists(dupes, { Sunday: [{ path: "Libraries/Songs/Holy (1).pro" }] });
    own = await connect(dupes, { backupDir: path.join(tmp, "backups"), rulesDirs: [team] });
  });

  afterAll(async () => {
    await own.client.close();
  });

  it("writes every set of copies with the playlists using each, and answers with counts and paths alone", async () => {
    const before = listing(dupes);
    const result = await own.call("find_duplicates", { out: path.join(tmp, "duplicates") });
    expect(result.isError).toBe(false);
    expect(result.text).not.toMatch(/Holy holy|almighty/);
    const out = made(path.join(tmp, "duplicates"), result.json(), "duplicates");
    expect(result.json()).toMatchObject({
      files: { json: path.join(out, "duplicates.json"), text: path.join(out, "duplicates.txt") },
      source: { label: "dupes", songs: 3 },
      summary: { songs: 3, sets: 1, exact: 1, variants: 0, copies: 2 },
      playlists: { file: "Playlists/Library", count: 1 },
    });
    expect(result.json()).not.toHaveProperty("notes");
    const written = JSON.parse(text(path.join(out, "duplicates.json")));
    expect(written.sets[0].copies.map((c: { file: string; likeness: string }) => [c.file, c.likeness])).toEqual([
      ["Songs/Holy (1).pro", "reference"],
      ["Songs/Holy.pro", "sameWords"],
    ]);
    expect(written.sets[0].copies[0].playlists).toEqual([{ playlist: "Sunday", entries: 1 }]);
    expect(listing(dupes)).toEqual(before);
  });

  it("takes how alike two songs must be, between 0 and 1", async () => {
    expect((await own.call("find_duplicates", { out: path.join(tmp, "duplicates"), minSimilarity: 1.5 })).isError).toBe(true);
  });
});

describe("find_workspaces and the rules in use", () => {
  it("say the workspaces found, and the rules the checks run", async () => {
    const found = (await session.call("find_workspaces")).json();
    expect(found).toEqual({ documents: church, registry: expect.any(String) });
    expect(found).not.toHaveProperty("active");

    const checked = (await session.call("check_presentations")).json();
    expect(checked.rules).toMatchObject({ json: path.join(team, "rules.json"), rules: 1 });
    expect(checked.rules).not.toHaveProperty("defaulted");
  });
});

describe("the out folder", () => {
  it("is refused inside the workspace, and nothing is made there", async () => {
    const before = listing(church);
    for (const out of [path.join(church, "results"), church]) {
      const result = await session.call("export_workspace", { out });
      expect(result.isError, out).toBe(true);
      expect(result.text).toContain("is inside the workspace");
    }
    expect(listing(church)).toEqual(before);
  });

  it("may hold the workspace, since the call's own folder is new and beside it", async () => {
    const result = await session.call("export_workspace", { out: tmp });
    expect(result.isError).toBe(false);
    fs.rmSync(made(tmp, result.json(), "dump"), { recursive: true });
  });

  it("gets a new folder for every call, and what is already in it is left as it was", async () => {
    const out = path.join(tmp, "shared");
    fs.mkdirSync(out);
    fs.writeFileSync(path.join(out, "notes.txt"), "mine");
    const first = made(out, (await session.call("export_workspace", { out })).json(), "dump");
    fs.writeFileSync(path.join(first, "songs", "Songs", "Holy notes.txt"), "among the results");
    const second = made(out, (await session.call("export_workspace", { out })).json(), "dump");
    // A growing answer, written whole, and answered with its counts and where it is rather than its list.
    const whole = (await session.call("list_presentations", { out })).json();
    const listed = made(out, whole, "list_presentations");
    expect(whole).toMatchObject({ total: 2, counts: { presentations: 2 }, file: path.join(listed, "list_presentations.json") });
    expect(whole).not.toHaveProperty("folders");
    expect(JSON.parse(text(whole.file)).folders.flatMap((f: { presentations: string[] }) => f.presentations)).toHaveLength(2);
    expect(new Set([first, second, listed]).size).toBe(3);
    expect(listing(listed)).toEqual(["list_presentations.json"]);
    expect(text(path.join(out, "notes.txt"))).toBe("mine");
    expect(text(path.join(first, "songs", "Songs", "Holy notes.txt"))).toBe("among the results");
    expect(listing(second)).not.toContain("songs/Songs/Holy notes.txt");
    expect(listing(second)).toContain("songs/Songs/Holy.txt");
  });

  it("gets a folder of its own for each of several calls at once", async () => {
    const out = path.join(tmp, "together");
    const results = await Promise.all([1, 2, 3].map(() => session.call("check_presentations", { out })));
    expect(results.map((r) => r.isError)).toEqual([false, false, false]);
    const folders = results.map((r) => made(out, r.json(), "check"));
    expect(new Set(folders).size).toBe(3);
    expect(fs.readdirSync(out)).toHaveLength(3);
    for (const folder of folders) expect(listing(folder)).toEqual(["check.json", "check.txt"]);
  });

  it("is refused when it is not an absolute path", async () => {
    const result = await session.call("export_workspace", { out: "results" });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("Give an absolute folder");
  });
});
